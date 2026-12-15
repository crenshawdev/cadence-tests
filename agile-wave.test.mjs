// Zero-dep tests for agile.mjs sprint wave: the stories a sprint builds now, the unfinished ones a stopped run left, and each story left out with why (D-19, D-20, D-31).
// Run: node --test tests/agile-wave.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGILE_BIN, agileCli, agileEnv, answerSetup, fileTree, payloadFile, scratch, startedAgile } from './planning.test.mjs';
import { agileDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { waveShapeWhy } from '../cadence-core/bin/lib/agile-wave-run.mjs';

const PLANNING = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'planning.mjs');

/** A story made by `story add` and moved to ready; its ID. */
function ready(dir, files, builds_on = []) {
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: files.join(','), acceptance: ['it works'], files, builds_on, size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  return made.record.id;
}

/** A started project whose sprint 1 lists A (a.mjs), B (b.mjs, builds on A), C (a.mjs) and D (d.mjs), all ready: ST-1 to ST-4. */
function world(t, files = [['a.mjs'], ['b.mjs'], ['a.mjs'], ['d.mjs']]) {
  const dir = startedAgile('cad-wave-', t);
  const ids = files.map((f, i) => ready(dir, f, i === 1 ? ['ST-1'] : []));
  const sprint = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  return dir;
}

/** The wave call, after checking it changed no byte under the agile folder. */
function wave(dir, id = '1') {
  const before = fileTree(agileDir(dir));
  const got = agileCli(dir, 'sprint', 'wave', '--id', id);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}
const ids = (list) => list.map((s) => s.id);
const out = (got, id) => got.left_out.find((s) => s.id === id);

/** The verifier's pass for a story in review: the only call that moves a story to done. */
function done(dir, id) {
  for (const to of ['in-progress', 'review']) assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', to).ok, true, `${id} to ${to}`);
  const { acceptance, range } = agileCli(dir, 'story', 'show', '--id', id).record;
  const got = agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'checked' })) }));
  assert.equal(got.ok, true, JSON.stringify(got));
}

test('the wave takes A and D, and leaves B out naming A and C out naming a.mjs and A', (t) => {
  const dir = world(t);
  const got = wave(dir);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.kind, got.sprint, got.sprint_status], ['wave', 1, 'planned']);
  assert.deepEqual(ids(got.stories), ['ST-1', 'ST-4']);
  assert.deepEqual(got.stories[0], { id: 'ST-1', status: 'ready', files: ['a.mjs'], file: storyRecord(agileDir(dir), 'ST-1'), planned: false, main_tree: false });
  assert.equal(got.sprint_file, sprintFile(agileDir(dir), 1));
  assert.deepEqual(ids(got.left_out), ['ST-2', 'ST-3']);
  assert.deepEqual([out(got, 'ST-2').waits_on, out(got, 'ST-2').held], [['ST-1'], false]);
  assert.match(out(got, 'ST-2').reason, /builds on ST-1 \(ready\)/);
  assert.deepEqual(out(got, 'ST-3').shares, [{ with: 'ST-1', path: 'a.mjs', theirs: 'a.mjs' }]);
  assert.match(out(got, 'ST-3').reason, /shares a\.mjs with ST-1/);
});

test('a story with a file under an ignored nested clone reads main_tree true, and its wave-mate reads false', (t) => {
  const dir = world(t, [['tests/x.test.mjs'], ['b.mjs'], ['a.mjs']]);
  const root = dirname(dir);
  mkdirSync(join(root, 'tests'));
  writeFileSync(join(root, '.gitignore'), '/tests/\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['init', '-q'], { cwd: join(root, 'tests') });
  const got = wave(dir);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.stories.map((s) => [s.id, s.main_tree]), [['ST-1', true], ['ST-3', false]]);
});

test('a story whose plan sets main_tree: true reads main_tree true, and its wave keeps out of worktrees', (t) => {
  const dir = world(t, [['a.mjs'], ['b.mjs'], ['c.mjs']]);
  const plan = (text) => agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: text }));
  assert.equal(plan('---\nfiles: [a.mjs]\nmain_tree: false\n---\n\n## Tasks\n').ok, true);
  assert.deepEqual(wave(dir).stories.map((s) => [s.id, s.main_tree]), [['ST-1', false], ['ST-3', false]]);
  assert.equal(plan('---\nfiles: [a.mjs]\nmain_tree: true\n---\n\n## Tasks\n').ok, true);
  const got = wave(dir);
  assert.deepEqual(got.stories.map((s) => [s.id, s.main_tree]), [['ST-1', true], ['ST-3', false]]);
  assert.match(waveShapeWhy(got.stories.map((s) => ({ ...s, status: 'ready' }))), /plan sets main_tree/);
});

test("build.md step 5a keeps a wave out of worktrees when a story's main_tree is true", () => {
  const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'workflows', 'build.md'), 'utf8');
  const step = text.match(/<step name="wave-mode">[\s\S]*?<\/step>/)[0];
  assert.match(step, /- no story of the answer has `main_tree` true/);
  assert.match(step, /only when the other four hold/);
});

test('a directory entry and a path inside it are never in one wave', (t) => {
  const dir = world(t, [['src/'], ['src/x.mjs']]);
  const got = wave(dir);
  assert.deepEqual(ids(got.stories), ['ST-1']);
  assert.deepEqual(out(got, 'ST-2').shares, [{ with: 'ST-1', path: 'src/x.mjs', theirs: 'src/' }]);
});

test('with A done through the result call the wave is B, C and D', (t) => {
  const dir = world(t);
  done(dir, 'ST-1');
  const got = wave(dir);
  assert.equal(got.kind, 'wave');
  assert.deepEqual(ids(got.stories), ['ST-2', 'ST-3', 'ST-4']);
  assert.deepEqual(got.left_out, []);
});

test('a story left in-progress or in review is the whole answer, as unfinished work, and no ready story joins it', (t) => {
  const dir = world(t);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-4', '--to', 'in-progress').ok, true);
  const got = wave(dir);
  assert.equal(got.kind, 'unfinished');
  assert.deepEqual(got.stories.map((s) => [s.id, s.status]), [['ST-4', 'in-progress']]);
  assert.deepEqual(ids(got.left_out), ['ST-1', 'ST-2', 'ST-3']);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-4', '--to', 'review').ok, true);
  const again = wave(dir);
  assert.deepEqual([again.kind, again.stories.map((s) => [s.id, s.status])], ['unfinished', [['ST-4', 'review']]]);
});

test('a resume run names the held story with its reason and each other ready story as waiting for the unfinished one', (t) => {
  const dir = world(t);
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-3', '--why', 'its plan is too big').ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-4', '--to', 'in-progress').ok, true);
  const got = wave(dir);
  assert.deepEqual([got.kind, ids(got.stories)], ['unfinished', ['ST-4']]);
  assert.deepEqual(ids(got.left_out), ['ST-1', 'ST-2', 'ST-3']);
  assert.deepEqual([out(got, 'ST-3').held, out(got, 'ST-1').held, out(got, 'ST-2').held], [true, false, false]);
  assert.match(out(got, 'ST-3').reason, /held for the sprint's review: its plan is too big/);
  assert.deepEqual([out(got, 'ST-1').waits_on, out(got, 'ST-2').waits_on, out(got, 'ST-3').waits_on], [['ST-4'], ['ST-4'], []]);
  assert.match(out(got, 'ST-1').reason, /ST-1 waits for ST-4 to finish/);
});

test('with every story done the answer holds no story and leaves none out', (t) => {
  const dir = world(t, [['a.mjs']]);
  done(dir, 'ST-1');
  const got = wave(dir);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.stories, got.left_out], [[], []]);
});

test('a held story is left out as held with its reason, and the story that builds on it names it as held', (t) => {
  const dir = world(t);
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why', 'its plan is too big').ok, true);
  const got = wave(dir);
  assert.deepEqual(ids(got.stories), ['ST-3', 'ST-4']);
  assert.deepEqual([out(got, 'ST-1').held, out(got, 'ST-2').held], [true, false]);
  assert.match(out(got, 'ST-1').reason, /held for the sprint's review: its plan is too big/);
  assert.deepEqual([out(got, 'ST-2').waits_on, out(got, 'ST-2').held_on], [['ST-1'], ['ST-1']]);
  assert.match(out(got, 'ST-2').reason, /builds on ST-1 \(ready\), which is held/);
});

test('a sprint of one held story and the story that builds on it answers ok with no story and names both', (t) => {
  const dir = world(t, [['a.mjs'], ['b.mjs']]);
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why', 'too big').ok, true);
  const got = wave(dir);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.stories, []);
  assert.deepEqual(ids(got.left_out), ['ST-1', 'ST-2']);
  assert.deepEqual([out(got, 'ST-1').held, out(got, 'ST-2').held_on], [true, ['ST-1']]);
});

test('a project not on the agile path, a closed sprint, a missing sprint and a broken story record are refused', (t) => {
  const bare = answerSetup(join(scratch('cad-wave-', t), '.planning'));
  const none = agileCli(bare, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([none.ok, none.reason], [false, 'not-agile']);
  assert.equal(existsSync(agileDir(bare)), false);

  const dir = world(t);
  assert.equal(wave(dir, '9').ok, false);
  assert.equal(wave(dir, '9').reason, 'no-record');
  assert.equal(agileCli(dir, 'sprint', 'wave').reason, 'missing-flag');

  const broken = storyRecord(agileDir(dir), 'ST-3');
  const text = readFileSync(broken, 'utf8');
  writeFileSync(broken, text.replace('"ready"', '"nonsense"'));
  assert.equal(wave(dir).reason, 'invalid-record');
  writeFileSync(broken, text);

  const file = sprintFile(agileDir(dir), 1);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/"status": "planned"/, '"status": "closed"'));
  const closed = wave(dir);
  assert.deepEqual([closed.ok, closed.reason], [false, 'sprint-not-open']);
});

test('the paths the answer gives are the ones lease-check takes as --sprint and --story, from the project root', (t) => {
  const dir = world(t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', args, { cwd: root, env: agileEnv(dir) });
  git('init', '-q');
  const call = spawnSync('node', [AGILE_BIN, 'sprint', 'wave', '--id', '1', '--dir', '.planning'], { cwd: root, encoding: 'utf8', env: agileEnv(dir) });
  const got = JSON.parse(call.stdout);
  assert.equal(got.ok, true, call.stdout);
  assert.deepEqual(ids(got.stories), ['ST-1', 'ST-4']);
  for (const s of got.stories) {
    const [file] = s.files;
    writeFileSync(join(root, file), 'export {};\n');
    git('add', '--', file);
    const r = JSON.parse(spawnSync('node', [PLANNING, 'lease-check', '--sprint', got.sprint_file, '--story', s.file], { cwd: root, encoding: 'utf8', env: agileEnv(dir) }).stdout);
    assert.deepEqual([r.ok, r.plan_file, r.declared, r.staged], [true, s.file, 1, 1], JSON.stringify(r));
    git('rm', '--cached', '-q', '--', file);
  }
});
