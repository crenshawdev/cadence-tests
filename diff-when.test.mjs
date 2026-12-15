import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(REPO, ...p), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
// the text from one marker up to the next one, flattened; a missing marker fails here and not as a silent empty slice
const slice = (text, from, to) => {
  const a = text.indexOf(from);
  assert.notEqual(a, -1, `no ${from}`);
  const b = to === undefined ? text.length : text.indexOf(to, a + from.length);
  assert.notEqual(b, -1, `no ${to}`);
  return flat(text.slice(a, b));
};

const KEY = 'review.triggers.diff.when';
const SCHEMA = JSON.parse(read('cadence-core', 'config.schema.json'));
const TRIGGERS = read('cadence-core', 'references', 'review-triggers.md');

const workflow = (name) => read('cadence-core', 'workflows', name + '.md');
const buildReview = flat(workflow('build-review'));
const sprintDiff = slice(workflow('review'), '<step name="sprint-diff">', '</step>');

test('the key takes per_plan or phase_end, defaults to per_plan, and is Advanced: no question and no position', () => {
  const k = SCHEMA.keys[KEY];
  assert.ok(k, 'the schema carries the key');
  assert.equal(k.type, 'enum');
  assert.deepEqual(k.values, ['per_plan', 'phase_end']);
  assert.equal(k.default, 'per_plan');
  assert.equal(k.question, undefined);
  assert.equal(k.position, undefined);
});

test('config.mjs accepts phase_end and refuses any other string', () => {
  const dir = mkdtempSync(join(tmpdir(), 'diff-when-'));
  try {
    const check = (v) => JSON.parse(spawnSync(process.execPath, [join(REPO, 'cadence-core', 'bin', 'config.mjs'), 'check', `${KEY}=${v}`],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(dir, 'none.json') } }).stdout);
    assert.equal(check('phase_end').ok, true);
    assert.equal(check('per_plan').ok, true);
    assert.equal(check('sometimes').ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the build reads diff.when and only phase_end postpones the review', () => {
  assert.match(workflow('build'), /config\.mjs" get [^\n]*review\.triggers\.diff\.when/);
  assert.match(buildReview, /`review\.triggers\.diff\.when` at `phase_end`.*no story's diff review fires in a build/);
  assert.match(buildReview, /Any other value, `null` included, means `per_plan`, and the review fires for every story/);
});

test('phase_end fires once before showing the sprint and uses the sprint range and records', () => {
  assert.match(buildReview, /A build never fires the sprint's review itself/);
  assert.match(sprintDiff, /At `phase_end` the run fires one `diff` review over the sprint's branch now, before the sprint is shown/);
  assert.match(sprintDiff, /At any other value, `null` included, it fires nothing/);
  assert.match(sprintDiff, /The range\*\* is the sprint's start to its tip/);
  assert.match(sprintDiff, /`--sprint <the sprint's file>` alone.*with no `--story`/);
  assert.match(sprintDiff, /Its records go to the sprint's own records folder/);
});

test('under phase_end a wave still runs blocking risk checks and omits the story diff reviews', () => {
  const after = slice(workflow('build-wave'), '<step name="after-merge">', '</step>');
  assert.match(after, /Each `risk_surface` fire a run called for is blocking/);
  assert.match(after, /each story's `diff` review is .*sent only when `review\.triggers\.diff\.when` isn't `phase_end`/);
  assert.match(after, /Then each story's `risk-check status`/);
});

test('the diff trigger names both the per-story and sprint-wide fires and their ranges', () => {
  const row = TRIGGERS.split('\n').find((line) => line.startsWith('| `diff` |'));
  assert.match(row, /per story in a build at `per_plan`, one at the sprint's review over the sprint's branch at `review\.triggers\.diff\.when: phase_end`/);
  assert.match(row, /the story's range, or the sprint's start to its tip/);
});

test('unfinished builds and fix rounds also honor phase_end', () => {
  assert.match(flat(workflow('build-unfinished')), /unless `review\.triggers\.diff\.when` is `phase_end`: then no range owes one, no settled record is tested for it/);
  assert.match(flat(workflow('build-check')), /`review\.triggers\.diff\.when` isn't `phase_end`, and at `phase_end` the risk step alone/);
});
