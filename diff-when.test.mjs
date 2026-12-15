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

test('only phase_end skips story diffs, including fixes and resumed reviews', () => {
  assert.match(workflow('build'), /config\.mjs" get [^\n]*review\.triggers\.diff\.when/);
  const diff = slice(buildReview, '<step name="diff-review">', '</step>');
  assert.match(diff, /`review\.triggers\.diff\.when` is `phase_end`, skip.*Otherwise fire `diff`.*REVIEW-diff-/);
  for (const [file, step] of [['build-check', 'fix'], ['build-unfinished', 'reviews-owed'], ['build-wave', 'reviews']]) {
    assert.match(slice(workflow(file), `<step name="${step}">`, '</step>'), /build-review\.md/, file);
  }
  const risk = slice(buildReview, '<step name="risk">', '</step>');
  assert.doesNotMatch(risk, /diff\.when|phase_end/);
  assert.match(risk, /`risk_surface`.*`blocking`/);
});

test('the sprint diff uses sprint records and runs before showing the sprint', () => {
  const review = workflow('review');
  assert.ok(review.indexOf('<step name="sprint-diff">') < review.indexOf('<step name="show">'));
  assert.match(sprintDiff, /config\.mjs" get review\.triggers\.diff\.when review\.triggers\.diff\.gate/);
  assert.match(sprintDiff, /gate `off`, no.*`phase_end`, yes/);
  assert.match(sprintDiff, /git merge-base .*sprint's tip.*--repo <dir>/);
  assert.match(sprintDiff, /sprint\.json\.records\/.*ADJUDICATION-diff-<base>-<head>\.json.*REVIEW-diff-<base>-<head>\.md.*fire `diff`/);
  const row = TRIGGERS.split('\n').find((line) => line.startsWith('| a sprint |'));
  assert.match(row, /--sprint <sprint file>/);
  assert.doesNotMatch(row, /--story/);
});
