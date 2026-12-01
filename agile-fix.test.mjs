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
