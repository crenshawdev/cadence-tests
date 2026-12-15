// Zero-dep tests for the agile path's branch calls: the release branch made from main or reused, refused without a name, and the race to make it; a sprint's branch off it.
// Run: node --test tests/agile-branches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { AGILE_BIN, WHO, agileCli, agileEnv, answerSetup, payloadFile, scratch, startedAgile } from './planning.test.mjs';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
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
  assert.deepEqual(first, { ok: true, branch: 'release/v5.0', version: 'v5.0', from: 'main', created: true, on_branch: false, warnings: [] });
  assert.equal(tip(dir, 'release/v5.0'), root);
  assert.equal(head(dir), 'main');
  commit(dir, 'main moves on');
  const second = agileCli(dir, 'release-branch');
  assert.equal(second.ok, true);
  assert.deepEqual([second.branch, second.created], ['release/v5.0', false]);
  assert.equal(tip(dir, 'release/v5.0'), root);
  assert.notEqual(tip(dir, 'main'), root);
  git(dir, 'switch', '-q', 'release/v5.0');
  assert.equal(agileCli(dir, 'release-branch').on_branch, true);
});

test('with automatic branching off or at its default, a release needs a version and starts at main', (t) => {
  for (const keys of [{}, { auto_branch: 'off' }]) {
    const dir = repoProject(t, { release_branch_name: undefined, ...keys });
    const before = heads(dir);
    const r = agileCli(dir, 'release-branch');
    assert.deepEqual([r.ok, r.reason], [false, 'release-version-unanswered'], JSON.stringify(keys));
    assert.match(r.hint, /--version/);
    assert.equal(heads(dir), before);
    const answered = repoProject(t, keys);
    assert.equal(agileCli(answered, 'release-branch').ok, true, JSON.stringify(keys));
    assert.equal(tip(answered, 'release/v5.0'), tip(answered, 'main'));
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

test('a release branch name that is protected, at any place in the list, or one of Cadence\'s own counts as unanswered, and the call says which', (t) => {
  for (const [keys, why] of [
    [{ release_branch_name: 'main' }, /"main".*protected/],
    [{ release_branch_name: 'develop', protected_branches: ['main', 'develop'] }, /"develop".*protected/],
    [{ release_branch_name: 'cadence/sprint-1' }, /"cadence\/sprint-1".*Cadence's own/],
    [{ release_branch_name: 'cadence/fix-login' }, /"cadence\/fix-login".*Cadence's own/],
    [{ release_branch_name: 'cadence' }, /"cadence".*Cadence's own/],
  ]) {
    const dir = repoProject(t, keys);
    const before = heads(dir);
    const r = agileCli(dir, 'release-branch');
    assert.deepEqual([r.ok, r.reason], [false, 'release-branch-unusable'], JSON.stringify(r));
    assert.match(r.detail, why);
    assert.match(r.hint, /cad-next/);
    assert.equal(heads(dir), before);
  }
  const old = repoProject(t, { release_branch_name: 'cadence/5.0' });
  const before = heads(old);
  const r = agileCli(old, 'release-branch');
  assert.deepEqual([r.ok, r.reason], [false, 'release-branch-old-name'], JSON.stringify(r));
  assert.match(r.hint, /cad-next/);
  assert.equal(heads(old), before);
});

test('with no release open, --version makes release/<version> from main and records its name; a bad or tagged version makes nothing', (t) => {
  const dir = repoProject(t, { release_branch_name: undefined });
  const cfg = join(dir, 'config.json');
  const before = heads(dir);
  for (const bad of ['1.2.0', 'v', 'vx.1', 'v1..2', '-v1']) {
    const r = agileCli(dir, 'release-branch', '--version', bad);
    assert.deepEqual([r.ok, r.reason], [false, 'bad-version'], bad);
  }
  git(dir, 'tag', '-a', '-m', 'old', 'v1.0.0');
  const taken = agileCli(dir, 'release-branch', '--version', 'v1.0.0');
  assert.deepEqual([taken.ok, taken.reason, taken.version], [false, 'release-branch-released', 'v1.0.0'], JSON.stringify(taken));
  assert.equal(heads(dir), before);
  assert.equal(JSON.parse(readFileSync(cfg, 'utf8')).git.release_branch_name, undefined);
  const made = agileCli(dir, 'release-branch', '--version', 'v1.1.0');
  assert.deepEqual([made.ok, made.branch, made.version, made.created], [true, 'release/v1.1.0', 'v1.1.0', true], JSON.stringify(made));
  assert.equal(tip(dir, 'release/v1.1.0'), tip(dir, 'main'));
  assert.equal(JSON.parse(readFileSync(cfg, 'utf8')).git.release_branch_name, undefined);
  assert.equal(git(dir, 'config', '--local', '--get', 'cadence.releaseBranch'), 'release/v1.1.0');
  assert.deepEqual([agileCli(dir, 'release-branch').branch, agileCli(dir, 'release-branch', '--version', 'v1.1.0').ok], ['release/v1.1.0', true]);
  const other = agileCli(dir, 'release-branch', '--version', 'v1.2.0');
  assert.deepEqual([other.ok, other.reason], [false, 'release-open'], JSON.stringify(other));
});

test('opening a release on master leaves tracked config clean and shares the name across worktrees', (t) => {
  const dir = repoProject(t, { release_branch_name: undefined, base_branch: 'master' });
  git(dir, 'branch', '-m', 'master');
  writeFileSync(join(dir, 'agile', 'backlog.json'), JSON.stringify({ order: [], items: [] }));
  git(dir, 'add', '.planning');
  commit(dir, 'track the setup');
  const opened = agileCli(dir, 'release-branch', '--version', 'v2');
  assert.deepEqual([opened.ok, opened.from], [true, 'master'], JSON.stringify(opened));
  assert.equal(git(dir, 'status', '--porcelain'), '');
  git(dir, 'branch', 'release/v3');
  const other = join(scratch('cad-linked-', t), 'tree');
  git(dir, 'worktree', 'add', '-q', '--detach', other);
  assert.equal(agileCli(join(other, '.planning'), 'release-branch').branch, 'release/v2');
  setGit(dir, { release_branch_name: 'release/v3' });
  assert.equal(agileCli(dir, 'release-branch').branch, 'release/v2');
  git(dir, 'config', '--local', '--unset', 'cadence.releaseBranch');
  assert.equal(agileCli(dir, 'release-branch').branch, 'release/v3');
  setGit(dir, { release_branch_name: undefined });
  assert.equal(agileCli(dir, 'release-branch').reason, 'release-version-unanswered');
  git(dir, 'tag', 'v3');
  assert.equal(agileCli(dir, 'release-branch').branch, 'release/v2');
});

test('a release branch whose version is already tagged is a finished release and is never made again', (t) => {
  const dir = repoProject(t);
  git(dir, 'tag', '-a', '-m', 'released', 'v5.0');
  const before = heads(dir);
  const r = agileCli(dir, 'release-branch');
  assert.deepEqual([r.ok, r.reason, r.version, r.branch], [false, 'release-branch-released', 'v5.0', 'release/v5.0'], JSON.stringify(r));
  assert.match(r.hint, /cad-release/);
  assert.equal(heads(dir), before);
});

test('a new release branch is refused while HEAD tracks the agile records and main does not, and made once main holds them', (t) => {
  const dir = repoProject(t);
  git(dir, 'switch', '-q', '-c', 'feature');
  git(dir, 'add', '-f', '--', basename(dir));
  git(dir, 'commit', '-q', '-m', 'agile setup');
  const before = heads(dir);
  const r = agileCli(dir, 'release-branch');
  assert.deepEqual([r.ok, r.reason], [false, 'setup-not-on-main'], JSON.stringify(r));
  assert.match(r.hint, /merge the agile setup into main/);
  assert.equal(heads(dir), before);
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--ff-only', 'feature');
  assert.deepEqual([agileCli(dir, 'release-branch').ok, tip(dir, 'release/v5.0') === tip(dir, 'main')], [true, true]);
});

test('an existing release branch that lacks the agile records HEAD tracks is refused and left where it is, and reused once the setup is merged into it', (t) => {
  const dir = repoProject(t);
  git(dir, 'branch', 'release/v5.0');
  const old = tip(dir, 'release/v5.0');
  git(dir, 'add', '-f', '--', basename(dir));
  git(dir, 'commit', '-q', '-m', 'agile setup');
  const before = heads(dir);
  const r = agileCli(dir, 'release-branch');
  assert.deepEqual([r.ok, r.reason], [false, 'setup-not-on-branch'], JSON.stringify(r));
  assert.match(r.hint, /merge the agile setup into release\/v5\.0/);
  assert.equal(tip(dir, 'release/v5.0'), old);
  assert.equal(heads(dir), before);
  git(dir, 'switch', '-q', 'release/v5.0');
  git(dir, 'merge', '-q', '--no-edit', 'main');
  git(dir, 'switch', '-q', 'main');
  const again = agileCli(dir, 'release-branch');
  assert.deepEqual([again.ok, again.created], [true, false], JSON.stringify(again));
});

test('a branch that is already there is reused even when git.protected_branches names no main', (t) => {
  const dir = repoProject(t, { protected_branches: [] });
  git(dir, 'branch', 'release/v5.0');
  assert.deepEqual([agileCli(dir, 'release-branch').ok, agileCli(dir, 'release-branch').created], [true, false]);
});

test('an unmarked project and a project outside git have distinct refusals', (t) => {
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
  assert.deepEqual([a.ok, a.branch, b.ok, b.branch], [true, 'release/v5.0', true, 'release/v5.0'], JSON.stringify([a, b]));
  assert.equal([a.created, b.created].filter(Boolean).length, 1);
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads/release').split('\n').length, 1);
});

/** A project with the release branch made and a planned sprint 1 of an epic with no stories yet; its planning folder. */
function sprintProject(t) {
  const dir = repoProject(t);
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  assert.equal(agileCli(dir, 'epic', 'add', '--payload', payloadFile(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-02', stories: [] })).ok, true);
  return dir;
}
const sprintBytes = (dir) => readFileSync(sprintFile(join(dir, 'agile'), 1), 'utf8');
/** One commit on `branch`, made without leaving main for good. */
function commitOn(dir, branch, msg) {
  git(dir, 'switch', '-q', branch);
  commit(dir, msg);
  git(dir, 'switch', '-q', 'main');
}

test('a sprint\'s branch is made at the release branch\'s commit and recorded, HEAD stays, and the branch can be switched to', (t) => {
  const dir = sprintProject(t);
  const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual(r, { ok: true, sprint: 1, branch: 'cadence/sprint-1', release_branch: 'release/v5.0', created: true, on_branch: false, warnings: [] });
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.branch, 'cadence/sprint-1');
  assert.equal(tip(dir, 'cadence/sprint-1'), tip(dir, 'release/v5.0'));
  assert.equal(head(dir), 'main');
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(head(dir), 'cadence/sprint-1');
});

test('a second call answers the same branch and moves and writes nothing', (t) => {
  const dir = sprintProject(t);
  agileCli(dir, 'sprint', 'branch', '--id', '1');
  commitOn(dir, 'cadence/sprint-1', 'sprint work');
  const [bytes, at] = [sprintBytes(dir), tip(dir, 'cadence/sprint-1')];
  const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([r.ok, r.branch, r.created], [true, 'cadence/sprint-1', false]);
  assert.equal(tip(dir, 'cadence/sprint-1'), at);
  assert.equal(sprintBytes(dir), bytes);
});

test('a branch of the sprint\'s name already at the release branch\'s commit is recorded, and no second branch is made', (t) => {
  const dir = sprintProject(t);
  git(dir, 'branch', 'cadence/sprint-1', 'release/v5.0');
  const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([r.ok, r.branch, r.created], [true, 'cadence/sprint-1', false], JSON.stringify(r));
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.branch, 'cadence/sprint-1');
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads/cadence').split('\n').length, 1);
});

test('the sprint branch call refuses and writes nothing: no release branch, a closed sprint, no record, a deleted recorded branch, a branch with its own commit, a branch behind', (t) => {
  const cases = [
    ['no release branch', (dir) => git(dir, 'branch', '-D', 'release/v5.0'), 'no-release-branch'],
    ['a closed sprint', (dir) => writeFileSync(sprintFile(join(dir, 'agile'), 1), sprintBytes(dir).replace('"planned"', '"closed"')), 'sprint-status'],
    ['no sprint record', () => {}, 'no-record', '9'],
    ['a recorded branch that was deleted', (dir) => { agileCli(dir, 'sprint', 'branch', '--id', '1'); git(dir, 'branch', '-D', 'cadence/sprint-1'); }, 'branch-gone'],
    ['a branch with its own commit', (dir) => { git(dir, 'branch', 'cadence/sprint-1', 'release/v5.0'); commitOn(dir, 'cadence/sprint-1', 'not ours'); }, 'branch-taken'],
    ['a branch one commit behind the release branch', (dir) => { git(dir, 'branch', 'cadence/sprint-1', 'release/v5.0'); commitOn(dir, 'release/v5.0', 'release moved'); }, 'branch-taken'],
  ];
  for (const [name, arrange, reason, id = '1'] of cases) {
    const dir = sprintProject(t);
    arrange(dir);
    const [bytes, refs] = [sprintBytes(dir), git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')];
    const r = agileCli(dir, 'sprint', 'branch', '--id', id);
    assert.deepEqual([r.ok, r.reason], [false, reason], `${name}: ${JSON.stringify(r)}`);
    assert.ok(r.detail && r.hint, name);
    assert.equal(sprintBytes(dir), bytes, name);
    assert.equal(git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'), refs, name);
    assert.equal(head(dir), 'main', name);
  }
});

// Tracking the sprint on the release branch exposes stale reads after switching.
function trackedProject(t) {
  const dir = repoProject(t);
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  assert.equal(agileCli(dir, 'epic', 'add', '--payload', payloadFile(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-02', stories: [] })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  return dir;
}
/** The first build as /cad-next makes it: the branch, a switch to it, the sprint building, the records committed there, one more commit, and back to the release branch. */
function firstBuild(dir) {
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').created, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 building');
  commit(dir, 'one story built');
  git(dir, 'switch', '-q', 'release/v5.0');
}
const trackedClean = (dir) => git(dir, 'status', '--porcelain', '--untracked-files=no');

test('the sprint\'s own branch is recognised from the release branch, writes nothing, and the switch that follows is clean', (t) => {
  const dir = trackedProject(t);
  firstBuild(dir);
  assert.deepEqual([agileCli(dir, 'sprint', 'show', '--id', '1').record.status, agileCli(dir, 'sprint', 'show', '--id', '1').record.branch], ['planned', '']);
  const bytes = sprintBytes(dir);
  const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual(r, { ok: true, sprint: 1, branch: 'cadence/sprint-1', release_branch: 'release/v5.0', created: false, on_branch: false, warnings: [] });
  assert.equal(trackedClean(dir), '');
  assert.equal(sprintBytes(dir), bytes);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  const shown = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([shown.status, shown.branch], ['building', 'cadence/sprint-1']);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').on_branch, true);
});

test('the sprint\'s own branch is recognised after the release branch takes a commit of its own', (t) => {
  const dir = trackedProject(t);
  firstBuild(dir);
  commit(dir, 'a fix pulled in');
  const bytes = sprintBytes(dir);
  const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([r.ok, r.branch, r.created, r.on_branch], [true, 'cadence/sprint-1', false, false], JSON.stringify(r));
  assert.equal(sprintBytes(dir), bytes);
  assert.equal(trackedClean(dir), '');
});

test('a branch of the sprint\'s name whose own copy of the record names no branch, or another one, is still taken, with its hint and nothing written', (t) => {
  const names = {
    'no branch': (text) => text,
    'another branch': (text) => text.replace('"branch": ""', '"branch": "cadence/elsewhere"'),
  };
  for (const [name, change] of Object.entries(names)) {
    const dir = trackedProject(t);
    git(dir, 'switch', '-q', '-c', 'cadence/sprint-1');
    writeFileSync(sprintFile(join(dir, 'agile'), 1), change(sprintBytes(dir)));
    assert.equal(sprintBytes(dir).includes('cadence/elsewhere'), name === 'another branch');
    git(dir, 'add', '--', join(dir, 'agile'));
    commit(dir, 'its own commit');
    git(dir, 'switch', '-q', 'release/v5.0');
    const [bytes, refs] = [sprintBytes(dir), git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')];
    const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
    assert.deepEqual([r.ok, r.reason], [false, 'branch-taken'], `${name}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /delete or rename the branch cadence\/sprint-1/);
    assert.equal(sprintBytes(dir), bytes, name);
    assert.equal(git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'), refs, name);
  }
});

test('the sprint\'s own branch is recognised from its own checkout when only the release branch committed the record that names it', (t) => {
  const dir = trackedProject(t);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').created, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 branch recorded');
  commit(dir, 'release moves on');
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.branch, '');
  assert.notEqual(tip(dir, 'cadence/sprint-1'), tip(dir, 'release/v5.0'));
  const r = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([r.ok, r.branch, r.created, r.on_branch], [true, 'cadence/sprint-1', false, true], JSON.stringify(r));
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.branch, 'cadence/sprint-1');
});

const guardSection1 = () => {
  const text = readFileSync(new URL('../cadence-core/references/git-guard.md', import.meta.url), 'utf8');
  return text.slice(text.indexOf('## 1.'), text.indexOf('## 2.')).replace(/\s+/g, ' ');
};

test('the guard offers only an open release and stops on a refused switch or call', () => {
  const guard = guardSection1();
  assert.match(guard, /null[^.]*leave the first option out/);
  assert.match(guard, /never `git checkout -b`[^]*agile\.mjs" release-branch[^]*on_branch` false[^]*git switch --no-overwrite-ignore '<branch>'[^]*git refuses, or the call does[^.]*stop/);
});

test('the call git-guard.md names, then its switch, puts HEAD on a release branch made at the first protected branch, not the one HEAD was on', (t) => {
  const dir = repoProject(t, { protected_branches: ['main', 'staging'] });
  git(dir, 'switch', '-q', '-c', 'staging');
  commit(dir, 'staging is ahead');
  assert.notEqual(tip(dir, 'staging'), tip(dir, 'main'));
  const r = agileCli(dir, 'release-branch');
  assert.deepEqual([r.ok, r.on_branch], [true, false], JSON.stringify(r));
  git(dir, 'switch', '-q', '--no-overwrite-ignore', r.branch);
  assert.equal(head(dir), 'release/v5.0');
  assert.equal(tip(dir, 'release/v5.0'), tip(dir, 'main'));
  assert.notEqual(tip(dir, 'release/v5.0'), tip(dir, 'staging'));
});

test('git switch --no-overwrite-ignore is refused over an ignored local file the target branch tracks and the file keeps its bytes, where a plain switch replaces them', (t) => {
  const dir = repoProject(t);
  const top = dirname(dir);
  writeFileSync(join(top, '.gitignore'), 'local.cfg\n');
  git(dir, 'add', '--', '.gitignore');
  git(dir, 'commit', '-q', '-m', 'ignore local.cfg');
  git(dir, 'switch', '-q', '-c', 'release/v5.0');
  writeFileSync(join(top, 'local.cfg'), 'tracked there\n');
  git(dir, 'add', '-f', '--', 'local.cfg');
  git(dir, 'commit', '-q', '-m', 'track local.cfg');
  git(dir, 'switch', '-q', 'main');
  writeFileSync(join(top, 'local.cfg'), 'mine\n');
  assert.throws(() => git(dir, 'switch', '-q', '--no-overwrite-ignore', 'release/v5.0'));
  assert.equal([head(dir), readFileSync(join(top, 'local.cfg'), 'utf8')].join('|'), 'main|mine\n');
  git(dir, 'switch', '-q', 'release/v5.0');
  assert.equal(readFileSync(join(top, 'local.cfg'), 'utf8'), 'tracked there\n');
});
