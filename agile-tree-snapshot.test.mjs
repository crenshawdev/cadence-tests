// Zero-dep tests for the verifier's clean-tree rule against a story's build-start snapshot (BL-51): story move --to in-progress takes it once, under the git common folder,
// and story tree-check reads it.
// Run: node --test tests/agile-tree-snapshot.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileDir, sprintFile, storyRecord, storyRecordsDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { AGILE_BIN, WHO, agileEnv, startedAgile } from './planning.test.mjs';

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO });

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const cli = (dir, ...args) => {
  const r = spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: agileEnv(dir), cwd: dirname(dir) });
  try { return JSON.parse(r.stdout); } catch { throw new Error(`agile.mjs ${args.join(' ')} printed no JSON (status ${r.status}): ${r.stderr}`); }
};
const write = (file, rec) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`); };
const snapshotOf = (dir, id) => join(dirname(dir), '.git', 'cadence', `${id}-tree.snapshot`);
const move = (dir, id) => cli(dir, 'story', 'move', '--id', id, '--to', 'in-progress');
const check = (dir, id) => cli(dir, 'story', 'tree-check', '--id', id);
const recordsFolder = (dir, id) => storyRecordsDir(storyRecord(agileDir(dir), id));

/** A started agile project in git with a committed tracked.txt, sprint 1 building and listing ST-1 ready. */
function world(t) {
  const dir = startedAgile('cad-tree-', t);
  const root = dirname(dir);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'tracked.txt'), 'one\n');
  writeFileSync(join(root, 'gone.txt'), 'here\n');
  writeFileSync(join(root, '.gitignore'), 'ignored/\n');
  git(root, 'add', '-A', '--', '.', ':(exclude).planning');
  git(root, 'commit', '-q', '-m', 'base');
  write(storyRecord(agileDir(dir), 'ST-1'), { id: 'ST-1', delivers: 'd', acceptance: ['a'], files: [], builds_on: [], epic: '', size: '', item: '', plan: '', result: '',
    status: 'ready', range: [], no_commit: false });
  write(sprintFile(agileDir(dir), 1), { number: 1, epic: '', stories: ['ST-1'], status: 'building', review: '', branch: '', done_when: [] });
  return { dir, root };
}

test('the user\'s own changes from before the build pass, and the snapshot is taken once', (t) => {
  const { dir, root } = world(t);
  writeFileSync(join(root, 'tracked.txt'), 'user edit\n');
  mkdirSync(join(root, '.idea'));
  writeFileSync(join(root, '.idea', 'workspace.xml'), '<x/>\n');
  rmSync(join(root, 'gone.txt'));
  const moved = move(dir, 'ST-1');
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.warnings, undefined);
  const first = readFileSync(snapshotOf(dir, 'ST-1'), 'utf8');
  assert.deepEqual(JSON.parse(first).paths.map((p) => p.path).sort(), ['.idea/workspace.xml', 'gone.txt', 'tracked.txt']);
  assert.equal(JSON.parse(first).paths.find((p) => p.path === 'gone.txt').hash, 'deleted');
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: true, tracked: [], untracked: [] });
  // nothing of it lands in the records, which a project may commit
  assert.equal(existsSync(recordsFolder(dir, 'ST-1')) && readdirSync(recordsFolder(dir, 'ST-1')).some((f) => f.includes('snapshot')), false);

  // a resume never takes it again: what the build left since stays out of it
  writeFileSync(join(root, 'left.txt'), 'executor\n');
  write(storyRecord(agileDir(dir), 'ST-1'), { ...JSON.parse(readFileSync(storyRecord(agileDir(dir), 'ST-1'), 'utf8')), status: 'ready' });
  assert.equal(move(dir, 'ST-1').ok, true);
  assert.equal(readFileSync(snapshotOf(dir, 'ST-1'), 'utf8'), first);
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: true, tracked: [], untracked: ['left.txt'] });
});

test('a pre-existing path the build changed blocks, and so do a new file and a deleted file brought back', (t) => {
  const { dir, root } = world(t);
  writeFileSync(join(root, 'tracked.txt'), 'user edit\n');
  writeFileSync(join(root, 'mine.txt'), 'user\n');
  rmSync(join(root, 'gone.txt'));
  assert.equal(move(dir, 'ST-1').ok, true);
  writeFileSync(join(root, 'tracked.txt'), 'build edit\n');
  writeFileSync(join(root, 'mine.txt'), 'build\n');
  writeFileSync(join(root, 'gone.txt'), 'back\n');
  writeFileSync(join(root, 'new.txt'), 'new\n');
  mkdirSync(join(root, 'ignored'));
  writeFileSync(join(root, 'ignored', 'x'), 'x\n');
  mkdirSync(join(dir, 'agile', 'notes'), { recursive: true });
  writeFileSync(join(dir, 'agile', 'notes', 'n.txt'), 'n\n');
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: true, tracked: ['gone.txt', 'tracked.txt'], untracked: ['mine.txt', 'new.txt'] });
});

test('a tracked file the build deleted blocks; one deleted before the build and still gone passes', (t) => {
  const { dir, root } = world(t);
  rmSync(join(root, 'gone.txt'));
  assert.equal(move(dir, 'ST-1').ok, true);
  rmSync(join(root, 'tracked.txt'));
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: true, tracked: ['tracked.txt'], untracked: [] });
});

test('with no snapshot every change outside the planning folder blocks, as before', (t) => {
  const { dir, root } = world(t);
  writeFileSync(join(root, 'tracked.txt'), 'user edit\n');
  writeFileSync(join(root, 'mine.txt'), 'user\n');
  mkdirSync(join(root, '.claude', 'worktrees', 'w'), { recursive: true });
  writeFileSync(join(root, '.claude', 'worktrees', 'w', 'f'), 'host\n');
  assert.equal(existsSync(snapshotOf(dir, 'ST-1')), false);
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: false, tracked: ['tracked.txt'], untracked: ['mine.txt'] });
  assert.equal(check(dir, 'nope').reason, 'bad-id');
});

test('a worktree of the repository reads the same snapshot', (t) => {
  const { dir, root } = world(t);
  writeFileSync(join(root, 'mine.txt'), 'user\n');
  assert.equal(move(dir, 'ST-1').ok, true);
  const wt = join(root, '..', `${root.split('/').pop()}-wt`);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  git(root, 'worktree', 'add', '-q', wt);
  writeFileSync(join(wt, 'mine.txt'), 'user\n');
  writeFileSync(join(wt, 'new.txt'), 'new\n');
  const r = spawnSync('node', [AGILE_BIN, 'story', 'tree-check', '--id', 'ST-1', '--dir', join(wt, '.planning')], { encoding: 'utf8', env: agileEnv(dir), cwd: wt });
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, snapshot: true, tracked: [], untracked: ['new.txt'] });
});

test('tree-check compares every reached clone to its own starting files and skips unrelated clones', (t) => {
  const { dir, root } = world(t);
  const file = storyRecord(agileDir(dir), 'ST-1');
  write(file, { ...JSON.parse(readFileSync(file, 'utf8')), files: ['tests/a', 'docs/'] });
  writeFileSync(join(root, '.gitignore'), 'tests/\ndocs/\nother/\n');
  for (const folder of ['tests', 'docs', 'other']) {
    const clone = join(root, folder);
    git(root, 'init', '-q', clone);
    writeFileSync(join(clone, 'a'), 'base');
    git(clone, 'add', 'a');
    git(clone, 'commit', '-qm', 'base');
    writeFileSync(join(clone, 'mine'), 'user');
  }
  assert.equal(move(dir, 'ST-1').ok, true);
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: true, tracked: [], untracked: [] });
  writeFileSync(join(root, 'tests', 'a'), 'changed');
  writeFileSync(join(root, 'docs', 'mine'), 'also changed');
  writeFileSync(join(root, 'other', 'a'), 'unrelated');
  assert.deepEqual(check(dir, 'ST-1'), { ok: true, snapshot: true, tracked: ['tests/a'], untracked: ['docs/mine'] });
});
