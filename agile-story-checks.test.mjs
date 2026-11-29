// Zero-dep tests for the risk check on the agile path: a sprint and a story stand where it takes a phase and a plan.
// Run: node --test tests/agile-story-checks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const planning = (cwd, ...args) => {
  const r = spawnSync('node', [join(BIN, 'planning.mjs'), ...args], { cwd, encoding: 'utf8' });
  return JSON.parse(r.stdout);
};
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();

// assembled, so this file doesn't carry a line the secrets detector reads
const SECRET_BODY = `export const FIXTURE_${'API'}_${'KEY'} = read();\n`;
const SPRINT = '.planning/agile/s1.md';
const SPRINT_REL = 'agile/s1.md';
const STORY = '.planning/agile/s1/t-1.md';
const STORY_REL = 'agile/s1/t-1.md';
const STORY2 = '.planning/agile/s1/t-2.md';

/** A repository with a clean base commit and a head that touches a secrets file; `agile` picks the path. */
function repo(t, agile) {
  const root = scratch('cad-story-checks-', t);
  git(root, 'init', '-q', '-b', 'work');
  const dir = answerSetup(join(root, '.planning'));
  if (agile) {
    assert.equal(markAgile(dir).ok, true);
    mkdirSync(join(agileDir(dir), 's1'), { recursive: true });
    writeFileSync(join(agileDir(dir), 's1.md'), '# Sprint\n');
    writeFileSync(join(agileDir(dir), 's1', 't-1.md'), '# Story\n');
    writeFileSync(join(agileDir(dir), 's1', 't-2.md'), '# Story\n');
  }
  writeFileSync(join(root, 'README.md'), 'start\n');
  git(root, 'add', 'README.md');
  git(root, 'commit', '-q', '-m', 'start');
  const base = git(root, 'rev-parse', 'HEAD');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'key.mjs'), SECRET_BODY);
  git(root, 'add', 'src/key.mjs');
  git(root, 'commit', '-q', '-m', 'key');
  return { root, dir, base, head: git(root, 'rev-parse', 'HEAD') };
}

const traceFile = (dir) => join(recordsDir(dir), 'trace.jsonl');
const events = (dir) => (existsSync(traceFile(dir))
  ? readFileSync(traceFile(dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const riskRecords = (dir) => events(dir).filter((e) => e.event === 'risk_check');

test("a story's risk-check run records under its sprint and story, and status with the same two finds it", (t) => {
  const { root, dir, base, head } = repo(t, true);
  const run = planning(root, 'risk-check', 'run', '--sprint', SPRINT, '--story', STORY, '--base', base, '--head', head);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.trace.written, true);
  assert.ok(run.matches.some((m) => m.category === 'secrets'), JSON.stringify(run.matches));
  const [rec, ...rest] = riskRecords(dir);
  assert.equal(rest.length, 0);
  assert.deepEqual([rec.phase, rec.plan], [SPRINT_REL, STORY_REL]);

  // the record is there and a match owes its fire, so the gate says so for this story and no other
  const status = planning(root, 'risk-check', 'status', '--sprint', SPRINT, '--story', STORY, '--base', base, '--head', head);
  assert.equal(status.reason, 'risk-fire-missing', JSON.stringify(status));
  assert.deepEqual(status.plans.map((p) => [p.plan, p.state]), [[STORY_REL, 'unfired']]);
});

test("a second story's status does not find the first story's record", (t) => {
  const { root, base, head } = repo(t, true);
  assert.equal(planning(root, 'risk-check', 'run', '--sprint', SPRINT, '--story', STORY, '--base', base, '--head', head).ok, true);
  const other = planning(root, 'risk-check', 'status', '--sprint', SPRINT, '--story', STORY2, '--base', base, '--head', head);
  assert.equal(other.reason, 'risk-record-missing', JSON.stringify(other));
  assert.deepEqual(other.plans.map((p) => [p.plan, p.state]), [[`agile/s1/t-2.md`, 'missing']]);
});

test("a sprint-scoped status that finds a story's return with no record names the sprint and story flags", (t) => {
  const { root } = repo(t, true);
  const args = ['--sprint', SPRINT, '--story', STORY, '--role', 'cad-executor'];
  planning(root, 'trace', 'append', ...args, '--family', 'lifecycle', '--event', 'dispatch');
  assert.equal(planning(root, 'trace', 'close', ...args).written, true);
  const r = planning(root, 'risk-check', 'status', '--sprint', SPRINT);
  assert.equal(r.reason, 'risk-record-missing', JSON.stringify(r));
  assert.deepEqual(r.missing, [STORY_REL]);
  assert.match(r.hint, new RegExp(`risk-check run --sprint ${SPRINT} --story <file> --base <ref> --head <ref>`));
  assert.match(r.hint, new RegExp(`trace append --sprint ${SPRINT} --story <file> .*risk_check_skipped`));
  assert.doesNotMatch(r.hint, /--phase|--plan/);
});

test('a refused scope appends nothing, one sentence each', (t) => {
  const { root, dir, base, head } = repo(t, true);
  const scope = ['--base', base, '--head', head];
  const outside = join(root, 'README.md');
  const cases = [
    [['--story', STORY], /risk-check run --story needs --sprint/],
    [['--sprint', SPRINT, '--story', STORY, '--phase', '1'], /--sprint and --story take the place of --phase and --plan, so --phase can't be given/],
    [['--sprint', SPRINT, '--story', STORY, '--plan', '1'], /so --plan can't be given/],
    [['--sprint', outside], /risk-check run --sprint .* is not inside/],
    [['--sprint', SPRINT, '--story', join(root, '.planning', 'agile', 's1', 'gone.md')], /risk-check run --story .* is not a file/],
  ];
  for (const [flags, said] of cases) {
    const r = planning(root, 'risk-check', 'run', ...flags, ...scope);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.reason, 'bad-args');
    assert.match(r.detail, said);
  }
  const status = planning(root, 'risk-check', 'status', '--sprint', SPRINT, '--phase', '1');
  assert.match(status.detail, /risk-check status --sprint and --story take the place/);
  assert.equal(existsSync(traceFile(dir)), false, 'a refusal wrote a trace');
});

test("an old-path project refuses a sprint, and its --phase and --plan run is the one it always was", (t) => {
  const { root, dir, base, head } = repo(t, false);
  const refused = planning(root, 'risk-check', 'run', '--sprint', SPRINT, '--base', base, '--head', head);
  assert.equal(refused.reason, 'bad-args');
  assert.match(refused.detail, /is not on the agile path/);
  assert.equal(existsSync(traceFile(dir)), false);

  const run = planning(root, 'risk-check', 'run', '--phase', '1', '--plan', '2', '--base', base, '--head', head);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.deepEqual([String(run.phase), run.plan], ['1', '2']);
  const [rec] = riskRecords(dir);
  assert.deepEqual([String(rec.phase), rec.plan], ['1', '2']);
  const bare = planning(root, 'risk-check', 'run', '--base', base, '--head', head);
  assert.equal(bare.detail, 'risk-check run needs --phase <N>');
});
