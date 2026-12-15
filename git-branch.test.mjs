// Branch advice for an explicit current branch.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, releaseFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

const SEAM = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'git-branch.mjs');
// Hermetic global config (never read the dev's real ~/.claude one).
const NO_GLOBAL_ROOT = mkdtempSync(join(tmpdir(), 'cad-gb-'));
const NO_GLOBAL = join(NO_GLOBAL_ROOT, 'no-global.json');
after(() => rmSync(NO_GLOBAL_ROOT, { recursive: true, force: true }));

/** A mkdtemp root that goes when test `t` ends. */
function tmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'cad', GIT_AUTHOR_EMAIL: 'cad@example.invalid',
  GIT_COMMITTER_NAME: 'cad', GIT_COMMITTER_EMAIL: 'cad@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};

/** Run `git-branch.mjs decide` against a fixture with an explicit branch. */
function decide(dir, branch, globalFile = NO_GLOBAL) {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: globalFile };
  try {
    return JSON.parse(execFileSync('node',
      [SEAM, 'decide', '--dir', dir, '--branch', branch], { encoding: 'utf8', env }));
  } catch (e) {
    return JSON.parse(e.stdout);
  }
}

test('a STRING protected_branches is honored here too, not dropped (#38, COR-01)', (t) => {
  const cfg = { ...RB, auto_branch: 'ask', protected_branches: 'release' };
  const onProtected = decide(agileFixture(t, cfg), 'release');
  assert.equal(onProtected.action, 'ask');
  assert.equal(onProtected.branch, RB.release_branch_name);
  // and the swapped-in default is gone: main is now an ordinary branch.
  assert.equal(decide(agileFixture(t, cfg), 'main').action, 'stay');
});

/** A marked project whose release.md holds `release`, or which has no release at all. */
function agileFixture(t, gitConfig, release = '# Release: Tool Shed\n\n## Goal\n\nLend tools.\n\n## Epics\n\n- E-01: Catalog\n') {
  const dir = tmp(t, 'cad-gb-agile-');
  const planning = join(dir, '.planning');
  mkdirSync(planning);
  writeFileSync(join(planning, 'config.json'), JSON.stringify({ git: gitConfig }));
  assert.equal(markAgile(planning).ok, true);
  if (release !== null) {
    mkdirSync(agileDir(planning));
    writeFileSync(releaseFile(agileDir(planning)), release);
  }
  return dir;
}

/** An existing project's saved release branch. */
const RB = { release_branch_name: 'release/v5.0' };

test('branch advice recognizes the open release and tells a refused switch to stop', (t) => {
  const dir = agileFixture(t, RB);
  execFileSync('git', ['init', '-q', dir], { env: GIT_ENV });
  execFileSync('git', ['-C', dir, 'config', '--local', 'cadence.releaseBranch', 'release/v6.0'], { env: GIT_ENV });
  const r = decide(dir, 'main');
  assert.equal(r.branch, 'release/v6.0');
  assert.match(r.switch_refused, /stop before staging or committing/i);
});

test('agile: on a protected base the release branch name names the branch, and only auto changes what is done about it', (t) => {
  for (const [gitConfig, action, branch] of [
    [{}, 'ask', 'release/v5.0'],
    [{ auto_branch: 'auto' }, 'create', 'release/v5.0'],
    [{ auto_branch: 'off' }, 'ask', 'release/v5.0'],
  ]) {
    const r = decide(agileFixture(t, { ...RB, ...gitConfig }), 'main');
    assert.deepEqual([r.ok, r.action, r.branch], [true, action, branch], JSON.stringify([gitConfig, r]));
  }
  const off = decide(agileFixture(t, { ...RB, auto_branch: 'auto' }), 'feat/thing');
  assert.deepEqual([off.action, off.branch], ['stay', 'feat/thing']);
});

test('allowing commits on main still asks about the release branch', (t) => {
  const agile = decide(agileFixture(t, { ...RB, auto_branch: 'off', on_protected: 'allow' }), 'main');
  assert.equal(agile.ok, true, JSON.stringify(agile));
  assert.equal(agile.action, 'ask', JSON.stringify(agile));
  assert.equal(agile.branch, 'release/v5.0');
});

test('agile: on the branch the start was told to commit on anyway nothing is asked, and every other answer keeps its shape', (t) => {
  const kept = '# Release: Tool Shed\n\n## Goal\n\nLend tools.\n\n## Epics\n\n- E-01: Catalog\n\n## Branch\n\n- Commit here anyway: main\n';
  for (const gitConfig of [{}, { auto_branch: 'auto' }, { auto_branch: 'off' }]) {
    assert.deepEqual(decide(agileFixture(t, { ...RB, ...gitConfig }, kept), 'main'), { ok: true, action: 'stay', branch: 'main',
      currentBranch: 'main', reason: 'commit-here: the start was told to commit this release on main', kept: true, warnings: [] }, JSON.stringify(gitConfig));
  }
  const other = decide(agileFixture(t, RB, kept), 'master');
  assert.deepEqual([other.action, other.branch, 'kept' in other], ['ask', 'release/v5.0', false]);
  const plain = decide(agileFixture(t, RB), 'main');
  assert.deepEqual([plain.action, plain.branch, 'kept' in plain], ['ask', 'release/v5.0', false]);
  const edited = decide(agileFixture(t, RB, kept.replace('anyway: main', 'anyway: main\n- Commit here anyway: dev')), 'main');
  assert.deepEqual([edited.action, 'kept' in edited], ['ask', false]);
});

test('agile: through a linked .planning the release branch name still names the branch', (t) => {
  const real = agileFixture(t, RB);
  const dir = tmp(t, 'cad-gb-link-');
  symlinkSync(join(real, '.planning'), join(dir, '.planning'));
  assert.equal(decide(dir, 'main').branch, 'release/v5.0');
});

test('agile: no release branch name asks without a branch, points to /cad-next, and names nothing else', (t) => {
  const userGlobal = join(tmp(t, 'cad-gb-ug-'), 'global.json');
  writeFileSync(userGlobal, JSON.stringify({ git: RB }));
  for (const [name, release, gitConfig, globalFile] of [
    ['a release titled Tool Shed and no name', undefined, {}],
    ['no release at all', null, {}],
    ['a name failing the grammar', undefined, { release_branch_name: '-D' }],
    ['a number', undefined, { release_branch_name: 5 }],
    ['a name set only in the user-global layer', undefined, {}, userGlobal],
  ]) {
    const dir = agileFixture(t, { auto_branch: 'auto', ...gitConfig }, release);
    const r = decide(dir, 'main', globalFile);
    assert.deepEqual([r.action, r.branch], ['ask', null], name);
    assert.match(r.reason, /^no release is open yet.*\/cad-next.*stay on this branch \/ abort$/, name);
  }
});

test('agile: a release branch name that is protected or one of Cadence\'s own names no branch, and a near name still does', (t) => {
  for (const gitConfig of [
    { release_branch_name: 'main' },
    { release_branch_name: 'develop', protected_branches: ['main', 'develop'] },
    { release_branch_name: 'cadence/sprint-1' },
    { release_branch_name: 'cadence/fix-login' },
  ]) {
    const r = decide(agileFixture(t, { auto_branch: 'auto', ...gitConfig }), 'main');
    assert.deepEqual([r.action, r.branch], ['ask', null], JSON.stringify(gitConfig));
    assert.match(r.reason, /^no release is open yet/, JSON.stringify(gitConfig));
  }
  const near = decide(agileFixture(t, { auto_branch: 'auto', release_branch_name: 'cadence/5.0' }), 'main');
  assert.deepEqual([near.action, near.branch], ['create', 'cadence/5.0']);
});

test('agile: a tag for the version a leftover PROJECT.md names says nothing about the release', (t) => {
  const dir = agileFixture(t, { ...RB, auto_branch: 'auto' });
  writeFileSync(join(dir, '.planning', 'PROJECT.md'), '### Active\n\n`v1.0.0` - the round\n');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore', env: GIT_ENV });
  git('init', '-q');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  git('tag', 'v1.0.0');
  const r = decide(dir, 'main');
  assert.deepEqual([r.action, r.branch], ['create', 'release/v5.0']);
});

test('an unknown subcommand names decide in the usage line', () => {
  // `ok:false` mirrors into exit 1 (lib/seam-io.mjs), so the usage line comes
  // back on the thrown error's stdout exactly as `decide` above reads it.
  let out;
  try { out = execFileSync('node', [SEAM, 'nope'], { encoding: 'utf8' }); }
  catch (e) { out = e.stdout; }
  const r = JSON.parse(out);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.equal(r.detail, 'subcommand: decide [--dir <path>] [--branch <name>]');
});

test('warnings[] rides the envelope, and a torn layer puts the parse failure on it', (t) => {
  const clean = decide(agileFixture(t, { ...RB, auto_branch: 'auto' }), 'main');
  assert.deepEqual(clean.warnings, [], 'present as an empty array, not omitted');

  const dir = agileFixture(t, { ...RB, auto_branch: 'auto' });
  const torn = join(tmp(t, 'cad-gb-torn-'), 'g.json');
  writeFileSync(torn, '{"git":{"auto_branch":"off"');
  const r = JSON.parse(execFileSync('node', [SEAM, 'decide', '--dir', dir, '--branch', 'main'],
    { encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: torn } }));
  assert.equal(r.ok, true, 'advisory seam: a torn layer never blocks the advice');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /failed to parse/);
});

// --- --dir refuses rather than answering about the process cwd (D-01) --------

/** Run the seam raw, keeping the JSON line AND the exit status: a refusal's
 * whole contract is ok:false mirrored into exit 1 (lib/seam-io.mjs). */
function seamStatus(args) {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  const r = spawnSync('node', [SEAM, ...args], { encoding: 'utf8', env });
  return { json: JSON.parse(r.stdout), status: r.status };
}

for (const [label, dirArgs] of [['an EMPTY', ['--dir', '']], ['a VALUELESS', ['--dir']]]) {
  test(`decide: ${label} --dir refuses by name, exit 1, no tree read`, () => {
    const { json, status } = seamStatus(['decide', ...dirArgs, '--branch', 'main']);
    assert.equal(json.ok, false);
    // A missing value must identify the flag in the refusal.
    assert.equal(json.reason, 'missing-flag-value', JSON.stringify(json));
    assert.equal(json.detail, '--dir');
    assert.equal(status, 1);
    assert.equal(json.branch, undefined, 'no branch advice rides a refusal');
  });
}
