// Zero-dep tests for the agile path's fix calls: a fix's branch made off main, and main pulled into the release branch.
// Run: node --test tests/agile-fix.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { WHO, agileCli, answerSetup, scratch, startedAgile } from './planning.test.mjs';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const tip = (dir, branch) => git(dir, 'rev-parse', `refs/heads/${branch}`);
const heads = (dir) => git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads');
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
const lines = (mid) => `one\n${mid}\nthree\n`;
/** One commit that writes `files` on the branch HEAD is on; .planning stays out of it. */
function save(dir, files, msg) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dirname(dir), name)), { recursive: true });
    writeFileSync(join(dirname(dir), name), text);
  }
  git(dir, 'add', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', msg);
}

/** A started agile project in a repository on main with f1.txt, the release branch made at main and moved two commits ahead; HEAD on the release branch. */
function project(t, { release_branch_name } = {}) {
  const dir = startedAgile('cad-fix-', t);
  if (release_branch_name === null) {
    const file = join(dir, 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    delete cfg.git.release_branch_name;
    writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  }
  git(dir, 'init', '-q', '-b', 'main');
  save(dir, { 'f1.txt': lines('base') }, 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, release_branch_name !== null);
  if (release_branch_name === null) return dir;
  git(dir, 'switch', '-q', 'release/5.0');
  save(dir, { 'r1.txt': 'one' }, 'release one');
  save(dir, { 'r2.txt': 'two' }, 'release two');
  return dir;
}

test('a fix\'s branch is made at main\'s commit, not the release branch\'s, and HEAD stays', (t) => {
  const dir = project(t);
  const r = agileCli(dir, 'fix-branch', '--slug', 'login-timeout');
  assert.deepEqual([r.ok, r.branch, r.from], [true, 'cadence/fix-login-timeout', 'main'], JSON.stringify(r));
  assert.equal(tip(dir, 'cadence/fix-login-timeout'), tip(dir, 'main'));
  assert.notEqual(tip(dir, 'cadence/fix-login-timeout'), tip(dir, 'release/5.0'));
  assert.equal(head(dir), 'release/5.0');
});

test('a second call with the same slug refuses, and the branch stays where it was', (t) => {
  const dir = project(t);
  assert.equal(agileCli(dir, 'fix-branch', '--slug', 'login-timeout').ok, true);
  git(dir, 'switch', '-q', 'cadence/fix-login-timeout');
  save(dir, { 'fix.txt': 'fix' }, 'the fix');
  git(dir, 'switch', '-q', 'release/5.0');
  const at = tip(dir, 'cadence/fix-login-timeout');
  const r = agileCli(dir, 'fix-branch', '--slug', 'login-timeout');
  assert.deepEqual([r.ok, r.reason], [false, 'branch-taken']);
  assert.ok(r.detail && r.hint);
  assert.equal(tip(dir, 'cadence/fix-login-timeout'), at);
});

test('a slug that is not lowercase letters and digits with single dashes is refused and nothing is made', (t) => {
  const dir = project(t);
  const before = heads(dir);
  for (const slug of ['-x', 'a..b', 'A b', '', 'a--b', 'x-']) {
    const r = agileCli(dir, 'fix-branch', '--slug', slug);
    assert.equal(r.ok, false, JSON.stringify(slug));
    assert.equal(heads(dir), before, JSON.stringify(slug));
  }
});

test('the fix-branch call refuses with no release branch name answered and on an old-path project', (t) => {
  const bare = project(t, { release_branch_name: null });
  const before = heads(bare);
  const r = agileCli(bare, 'fix-branch', '--slug', 'x');
  assert.deepEqual([r.ok, r.reason], [false, 'release-branch-unanswered']);
  assert.equal(heads(bare), before);
  const old = answerSetup(join(scratch('cad-fix-old-', t), '.planning'));
  git(old, 'init', '-q', '-b', 'main');
  save(old, { 'f1.txt': 'x' }, 'root');
  assert.deepEqual([agileCli(old, 'fix-branch', '--slug', 'x').ok, heads(old).includes('cadence/fix-')], [false, false]);
});

/** A fix made on its branch with `files`, merged into main by the test with git merge, HEAD back on the release branch. */
function fixedMain(dir, files) {
  assert.equal(agileCli(dir, 'fix-branch', '--slug', 'login-timeout').ok, true);
  git(dir, 'switch', '-q', 'cadence/fix-login-timeout');
  save(dir, files, 'the fix');
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'merge the fix', 'cadence/fix-login-timeout');
  git(dir, 'switch', '-q', 'release/5.0');
}

test('the pull-in merges main, with its fix, into the release branch, and a second call has nothing to merge', (t) => {
  const dir = project(t);
  fixedMain(dir, { 'fix.txt': 'fix' });
  const r = agileCli(dir, 'pull-in');
  assert.deepEqual([r.ok, r.merged, r.branch, r.from], [true, true, 'release/5.0', 'main'], JSON.stringify(r));
  git(dir, 'merge-base', '--is-ancestor', tip(dir, 'cadence/fix-login-timeout'), 'release/5.0');
  git(dir, 'merge-base', '--is-ancestor', tip(dir, 'main'), 'release/5.0');
  const at = tip(dir, 'release/5.0');
  const again = agileCli(dir, 'pull-in');
  assert.deepEqual([again.ok, again.merged], [true, false]);
  assert.equal(tip(dir, 'release/5.0'), at);
});

test('the pull-in answers a collision with exactly the conflicted path and leaves the release branch as it was', (t) => {
  const dir = project(t);
  save(dir, { 'f1.txt': lines('sprint work') }, 'sprint work on the same lines');
  fixedMain(dir, { 'f1.txt': lines('fix'), 'fix.txt': 'second file' });
  const before = tip(dir, 'release/5.0');
  const r = agileCli(dir, 'pull-in');
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']], JSON.stringify(r));
  assert.equal(tip(dir, 'release/5.0'), before);
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(existsSync(join(dirname(dir), '.git', 'MERGE_HEAD')), false);
  assert.equal(existsSync(join(dirname(dir), 'fix.txt')), false);
});

test('the pull-in refuses and merges nothing with the release branch gone, and with HEAD on main', (t) => {
  const dir = project(t);
  fixedMain(dir, { 'fix.txt': 'fix' });
  git(dir, 'switch', '-q', 'main');
  const away = agileCli(dir, 'pull-in');
  assert.deepEqual([away.ok, away.reason], [false, 'wrong-branch']);
  assert.match(away.hint, /git switch release\/5\.0/);
  const before = tip(dir, 'main');
  git(dir, 'branch', '-q', '-D', 'release/5.0');
  const gone = agileCli(dir, 'pull-in');
  assert.deepEqual([gone.ok, gone.reason], [false, 'no-release-branch']);
  assert.equal(tip(dir, 'main'), before);
  assert.equal(head(dir), 'main');
});
