// Zero-dep tests for the agile path's branch calls: the release branch made from main or reused, refused without a name, and the race to make it.
// Run: node --test tests/agile-branches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AGILE_BIN, WHO, agileCli, agileEnv, answerSetup, scratch, startedAgile } from './planning.test.mjs';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const head = (dir) => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
const tip = (dir, branch) => git(dir, 'rev-parse', `refs/heads/${branch}`);
const heads = (dir) => git(dir, 'for-each-ref', 'refs/heads');
const commit = (dir, msg) => git(dir, 'commit', '--allow-empty', '-q', '-m', msg);

/** Replaces the setup answers' git block keys in a project's config.json with `gitKeys`. */
function setGit(dir, gitKeys) {
  const file = join(dir, 'config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  cfg.git = { ...cfg.git, ...gitKeys };
  for (const k of Object.keys(cfg.git)) if (cfg.git[k] === undefined) delete cfg.git[k];
  writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
}

/** A started agile project at the top of a git repository on main with one commit, `gitKeys` laid over its git answers; its planning folder. */
function repoProject(t, gitKeys = {}) {
  const dir = startedAgile('cad-branches-', t);
  setGit(dir, gitKeys);
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'root');
  return dir;
}

test('the release branch is made at main without a checkout, and a second call reuses it where it is', (t) => {
  const dir = repoProject(t);
  const root = tip(dir, 'main');
  const first = agileCli(dir, 'release-branch');
  assert.deepEqual(first, { ok: true, branch: 'release/5.0', from: 'main', created: true, on_branch: false, warnings: [] });
  assert.equal(tip(dir, 'release/5.0'), root);
  assert.equal(head(dir), 'main');
  commit(dir, 'main moves on');
  const second = agileCli(dir, 'release-branch');
  assert.equal(second.ok, true);
  assert.deepEqual([second.branch, second.created], ['release/5.0', false]);
  assert.equal(tip(dir, 'release/5.0'), root);
  assert.notEqual(tip(dir, 'main'), root);
  git(dir, 'switch', '-q', 'release/5.0');
  assert.equal(agileCli(dir, 'release-branch').on_branch, true);
});

test('an unanswered name is refused whatever integration_branch and auto_branch hold, and an answered one is made under both', (t) => {
  for (const keys of [{}, { integration_branch: 'trunk' }, { auto_branch: 'off' }]) {
    const dir = repoProject(t, { release_branch_name: undefined, ...keys });
    const before = heads(dir);
    const r = agileCli(dir, 'release-branch');
    assert.equal(r.ok, false, JSON.stringify(keys));
    assert.ok(r.reason && r.detail && /cad-agile/.test(r.hint), JSON.stringify(r));
    assert.equal(heads(dir), before);
  }
  for (const keys of [{ integration_branch: 'trunk' }, { auto_branch: 'off' }]) {
    const dir = repoProject(t, keys);
    assert.deepEqual([agileCli(dir, 'release-branch').ok, tip(dir, 'release/5.0') === tip(dir, 'main')], [true, true], JSON.stringify(keys));
  }
});

test('a first protected branch that is no local branch, or an empty protected list, makes nothing', (t) => {
  for (const protectedBranches of [['trunk-line'], []]) {
    const dir = repoProject(t, { protected_branches: protectedBranches });
    const before = heads(dir);
    const r = agileCli(dir, 'release-branch');
    assert.deepEqual([r.ok, r.reason], [false, 'no-main'], JSON.stringify(r));
    assert.match(r.detail, /protected_branches/);
    assert.equal(heads(dir), before);
  }
});

test('a branch that is already there is reused even when git.protected_branches names no main', (t) => {
  const dir = repoProject(t, { protected_branches: [] });
  git(dir, 'branch', 'release/5.0');
  assert.deepEqual([agileCli(dir, 'release-branch').ok, agileCli(dir, 'release-branch').created], [true, false]);
});

test('an old-path project and a folder that is no git repository are refused with a reason of their own', (t) => {
  const old = answerSetup(join(scratch('cad-branches-old-', t), '.planning'));
  git(old, 'init', '-q', '-b', 'main');
  commit(old, 'root');
  const a = agileCli(old, 'release-branch');
  assert.deepEqual([a.ok, a.reason], [false, 'not-agile']);
  const bare = startedAgile('cad-branches-bare-', t);
  const b = agileCli(bare, 'release-branch');
  assert.deepEqual([b.ok, b.reason], [false, 'not-git']);
  assert.ok(b.detail && b.hint);
});

const run = (dir) => new Promise((resolve) => {
  const child = spawn('node', [AGILE_BIN, 'release-branch', '--dir', dir], { env: agileEnv(dir) });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', () => resolve(JSON.parse(out)));
});

test('two calls started together both answer the branch, and it exists once', async (t) => {
  const dir = repoProject(t);
  const [a, b] = await Promise.all([run(dir), run(dir)]);
  assert.deepEqual([a.ok, a.branch, b.ok, b.branch], [true, 'release/5.0', true, 'release/5.0'], JSON.stringify([a, b]));
  assert.equal([a.created, b.created].filter(Boolean).length, 1);
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads/release').split('\n').length, 1);
});
