// @ts-check
// Tests for bin/clear-point.mjs, the safe-point mark a host that clears on its own (Headroom) reads.
// The script is spawned, never imported: it reads process.argv and the environment at top level.
// Run: node --test tests/clear-point.test.mjs
'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileCli, agileEnv, answerSetup, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', 'cadence-core', 'bin', 'clear-point.mjs');

const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();

/** Runs the script in `cwd`, with HEADROOM_CLEAR_POINT set to `point` or left out. */
function run(cwd, args, point) {
  const env = { ...process.env };
  delete env.HEADROOM_CLEAR_POINT;
  if (point !== undefined) env.HEADROOM_CLEAR_POINT = point;
  const r = spawnSync('node', [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

/** A repository with one commit, and where its clear point goes: beside the scratch folder, as a transcript's is. */
function repo(t) {
  const root = scratch('cad-clear-point-', t);
  git(root, 'init', '-q', '-b', 'work');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init');
  const point = join(root, '..', `${root.split('/').pop()}.clear-point.json`);
  // outside the scratch folder, so its own cleanup misses it
  t.after(() => rmSync(point, { force: true }));
  return { root, point };
}

test('with HEADROOM_CLEAR_POINT unset it writes nothing and says no host asked', (t) => {
  const { root, point } = repo(t);
  const r = run(root, ['/cadence:cad-execute 3']);
  assert.deepEqual([r.ok, r.marked, r.reason], [true, false, 'off']);
  assert.equal(existsSync(point), false);
});

test('it writes the next command where the session asked', (t) => {
  const { root, point } = repo(t);
  const r = run(root, ['/cadence:cad-execute 3'], point);
  assert.deepEqual([r.ok, r.marked, r.next], [true, true, '/cadence:cad-execute 3']);
  assert.deepEqual(JSON.parse(readFileSync(point, 'utf8')), { next: '/cadence:cad-execute 3' });
});

test('a second mark with nothing changed is refused, and a change earns the next one', (t) => {
  const { root, point } = repo(t);
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  const again = run(root, ['/cadence:cad-plan 2'], point);
  assert.deepEqual([again.ok, again.marked, again.reason], [true, false, 'no-progress']);
  writeFileSync(join(root, 'f.txt'), 'x\n');
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'f');
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true, 'a commit moves HEAD, and that is progress');
});

test("Cadence's own logs in .planning and the transient risk carry are not progress", (t) => {
  const { root, point } = repo(t);
  mkdirSync(join(root, '.planning', 'records', 'risk-carry'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), '.planning/\n');
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  for (const log of ['reads.jsonl', 'trace.jsonl', 'reads.1.jsonl.claim.123']) appendFileSync(join(root, '.planning', 'records', log), '{}\n');
  writeFileSync(join(root, '.planning', 'records', 'risk-carry', 'r.json'), '{}\n');
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).reason, 'no-progress', 'the hooks write these on every tool call');
});

test('a .planning in a subfolder of the repository counts, run from that subfolder', (t) => {
  const { root, point } = repo(t);
  const sub = join(root, 'app');
  mkdirSync(join(sub, '.planning'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), '.planning/\n');
  writeFileSync(join(sub, '.planning', 'STATE.md'), 'one\n');
  assert.equal(run(sub, ['/cadence:cad-plan 2'], point).marked, true);
  writeFileSync(join(sub, '.planning', 'STATE.md'), 'two, longer\n');
  assert.equal(run(sub, ['/cadence:cad-plan 2'], point).marked, true);
});

test('a mark reads no file and writes nothing into .git', (t) => {
  const { root, point } = repo(t);
  writeFileSync(join(root, 'big.bin'), Buffer.alloc(4 * 1024 * 1024));
  const objects = () => git(root, 'count-objects', '-v');
  const before = objects();
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  assert.equal(objects(), before, 'no blob was stored for the untracked file');
});

test('an edit to a file already modified, and a new file in an untracked folder, are progress', (t) => {
  const { root, point } = repo(t);
  writeFileSync(join(root, 'f'), 'one\n');
  git(root, 'add', 'f');
  git(root, 'commit', '-q', '-m', 'f');
  writeFileSync(join(root, 'f'), 'two\n');
  mkdirSync(join(root, '.planning'));
  writeFileSync(join(root, '.planning', 'x'), 'x\n');
  assert.equal(run(root, ['/cadence:cad-verify 3'], point).marked, true);
  appendFileSync(join(root, 'f'), 'three\n');
  assert.equal(run(root, ['/cadence:cad-verify 3'], point).marked, true, 'git status still says M f');
  writeFileSync(join(root, '.planning', 'y'), 'y\n');
  assert.equal(run(root, ['/cadence:cad-verify 3'], point).marked, true, 'git status still says ?? .planning/');
});

test('a change inside an ignored .planning is progress', (t) => {
  const { root, point } = repo(t);
  writeFileSync(join(root, '.gitignore'), '.planning/\n');
  mkdirSync(join(root, '.planning'));
  writeFileSync(join(root, '.planning', 'STATE.md'), 'one\n');
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  writeFileSync(join(root, '.planning', 'STATE.md'), 'two\n');
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  assert.equal(git(root, 'status', '--porcelain'), '?? .gitignore', 'the real index is untouched');
});

test('a different next command on the same tree is a new safe point', (t) => {
  const { root, point } = repo(t);
  assert.equal(run(root, ['/cadence:cad-plan 2'], point).marked, true);
  assert.equal(run(root, ['/cadence:cad-execute 2'], point).marked, true);
});

test('a repository with no commit still marks', (t) => {
  const root = scratch('cad-clear-point-bare-', t);
  git(root, 'init', '-q', '-b', 'work');
  const point = join(root, 'p.json');
  assert.equal(run(root, ['/cadence:cad-agile'], point).marked, true);
});

test('anything but one slash command is refused', (t) => {
  const { root, point } = repo(t);
  for (const bad of ['rm -rf /', '/a:b:c', '/x\nrm -rf /', 'cad-plan 2', ' /cad-plan 2', '/x' + ':a'.repeat(25000)]) {
    const r = run(root, [bad], point);
    assert.deepEqual([r.ok, r.marked, r.reason], [false, false, 'usage'], bad);
  }
  assert.equal(existsSync(point), false);
});

test('arguments after a tab or many spaces are taken whole', (t) => {
  const { root, point } = repo(t);
  const next = '/cadence:cad-execute\t3' + ' '.repeat(5000) + 'x';
  assert.equal(run(root, [next], point).marked, true);
  assert.deepEqual(JSON.parse(readFileSync(point, 'utf8')), { next });
});

test('no argument, or two, is a usage refusal', (t) => {
  const { root, point } = repo(t);
  assert.equal(run(root, [], point).reason, 'usage');
  assert.equal(run(root, ['/a', '/b'], point).reason, 'usage');
  const both = run(root, ['/cadence:cad-plan 2', '--agile'], point);
  assert.deepEqual([both.ok, both.reason], [false, 'usage'], '--agile and a command are one or the other');
  assert.equal(existsSync(point), false);
});

test('a relative HEADROOM_CLEAR_POINT is refused', (t) => {
  const { root } = repo(t);
  const r = run(root, ['/cadence:cad-agile'], 'rel.json');
  assert.deepEqual([r.ok, r.marked, r.reason], [false, false, 'path']);
});

test('outside a git repository it marks nothing', (t) => {
  const root = scratch('cad-clear-point-nogit-', t);
  const point = join(root, 'p.json');
  const r = spawnSync('node', [SCRIPT, '/cadence:cad-agile'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, HEADROOM_CLEAR_POINT: point, GIT_CEILING_DIRECTORIES: dirname(root) },
  });
  const out = JSON.parse(r.stdout);
  assert.deepEqual([out.ok, out.marked, out.reason], [true, false, 'no-git']);
  assert.equal(existsSync(point), false);
});

/** An agile project with one commit, its setup answered or not, and where its clear point goes. */
function agileRepo(t, { answered = true } = {}) {
  const { root, point } = repo(t);
  const dir = join(root, '.planning');
  if (answered) answerSetup(dir);
  else mkdirSync(dir);
  assert.equal(agileCli(dir, 'start').ok, true);
  return { root, dir, point };
}

/** --agile run in `root` with the agile harness's environment, so agile.mjs reads no user config. */
function runAgile(root, dir, point) {
  const env = { ...agileEnv(dir) };
  delete env.HEADROOM_CLEAR_POINT;
  if (point !== undefined) env.HEADROOM_CLEAR_POINT = point;
  return JSON.parse(spawnSync('node', [SCRIPT, '--agile'], { cwd: root, env, encoding: 'utf8' }).stdout);
}

const addItem = (dir) => {
  const file = join(dirname(dir), 'item.json');
  writeFileSync(file, JSON.stringify({ name: 'one', done_when: ['it works'] }));
  assert.equal(agileCli(dir, 'backlog', 'add', '--payload', file).ok, true);
};

test('--agile marks /cadence:cad-next while agile.mjs step names a step', (t) => {
  const { root, dir, point } = agileRepo(t);
  addItem(dir);
  const r = runAgile(root, dir, point);
  assert.deepEqual([r.ok, r.marked, r.next], [true, true, '/cadence:cad-next']);
  assert.deepEqual(JSON.parse(readFileSync(point, 'utf8')), { next: '/cadence:cad-next' });
});

test('--agile marks a step once, and a commit on the same step earns the next mark', (t) => {
  const { root, dir, point } = agileRepo(t);
  addItem(dir);
  assert.equal(runAgile(root, dir, point).marked, true);
  const again = runAgile(root, dir, point);
  assert.deepEqual([again.ok, again.marked, again.reason], [true, false, 'no-progress']);
  // a build answers build for every wave of its sprint, so a landed commit has to count on its own
  git(root, 'commit', '-q', '--allow-empty', '-m', 'a wave');
  assert.equal(runAgile(root, dir, point).marked, true);
});

test('--agile counts a changed story record as progress, so a run that saves plans and commits nothing is marked again', (t) => {
  const { root, dir, point } = agileRepo(t);
  addItem(dir);
  assert.equal(runAgile(root, dir, point).marked, true);
  assert.equal(runAgile(root, dir, point).reason, 'no-progress');
  const stories = join(dir, 'agile', 'stories');
  mkdirSync(stories, { recursive: true });
  writeFileSync(join(stories, 'ST-1.json'), '{}\n');
  assert.equal(runAgile(root, dir, point).marked, true);
});

test('--agile marks nothing when nothing is waiting', (t) => {
  const { root, dir, point } = agileRepo(t);
  const r = runAgile(root, dir, point);
  assert.deepEqual([r.ok, r.marked, r.reason], [true, false, 'agile']);
  assert.equal(existsSync(point), false);
});

test('--agile marks nothing when agile.mjs step refuses, and says why', (t) => {
  const { root, dir, point } = agileRepo(t, { answered: false });
  const r = runAgile(root, dir, point);
  assert.deepEqual([r.ok, r.marked, r.reason], [true, false, 'agile']);
  assert.match(r.detail, /^agile\.mjs step refused: setup-open/, 'the real refusal, not "gave no answer"');
  assert.equal(existsSync(point), false);
});

test('--agile with HEADROOM_CLEAR_POINT unset says no host asked', (t) => {
  const { root, dir, point } = agileRepo(t);
  addItem(dir);
  const r = runAgile(root, dir);
  assert.deepEqual([r.ok, r.marked, r.reason], [true, false, 'off']);
  assert.equal(existsSync(point), false);
});

