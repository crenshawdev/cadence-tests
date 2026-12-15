// Test cleanup and the gate over adjudication records and unruled reviews.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, openSync, closeSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEAM = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'land-cleanup.mjs');
// Hermetic global config (never read the dev's real ~/.claude one).
const NO_GLOBAL_ROOT = mkdtempSync(join(tmpdir(), 'cad-lc-'));
const NO_GLOBAL = join(NO_GLOBAL_ROOT, 'no-global.json');

/** A mkdtemp root that goes when test `t` ends. */
function tmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A .planning fixture with the given git config block. */
function fixture(t, gitConfig) {
  const dir = tmp(t, 'cad-lc-repo-');
  mkdirSync(join(dir, '.planning'), { recursive: true });
  writeFileSync(join(dir, '.planning', 'config.json'), JSON.stringify({ git: gitConfig }));
  return dir;
}

/** A real git repo (over a .planning fixture) with cadence/<v> merged into main,
 *  so `git branch --merged main` lists it and the reap target resolves for real. */
function gitFixture(t, gitConfig) {
  const dir = fixture(t, gitConfig);
  const g = (...a) => execFileSync('git', ['-C', dir, ...a],
    { stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  g('init', '-q');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'test');
  g('config', 'commit.gpgsign', 'false');
  g('add', '-A');
  g('commit', '-q', '-m', 'init');
  g('branch', '-M', 'main');
  g('checkout', '-q', '-b', 'cadence/v1.1.0-rc.2');
  writeFileSync(join(dir, 'work.txt'), 'x');
  g('add', '-A');
  g('commit', '-q', '-m', 'work');
  g('checkout', '-q', 'main');
  g('merge', '-q', '--no-ff', '-m', 'merge', 'cadence/v1.1.0-rc.2');
  return dir;
}

/** A user-global config layer holding `cfg`; returns its path. Without a `t`
 *  the caller owns its root, as GLOBAL_ON's file-level `after()` does. */
function globalLayer(cfg, t) {
  const root = t ? tmp(t, 'cad-lc-global-') : mkdtempSync(join(tmpdir(), 'cad-lc-global-'));
  const file = join(root, 'global.json');
  writeFileSync(file, JSON.stringify(cfg));
  return file;
}

/**
 * Run a land-cleanup subcommand against a fixture; optional stdin string and an
 * optional user-global layer (default: none, so the dev's real one is never read).
 */
function seam(args, stdin = '', globalFile = NO_GLOBAL) {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: globalFile };
  try {
    return JSON.parse(execFileSync('node', [SEAM, ...args],
      { encoding: 'utf8', env, input: stdin }));
  } catch (e) {
    return JSON.parse(e.stdout);
  }
}

// The user-global half of the opt-in (D-02). The gate halts only when BOTH
// layers set git.auto_close, so every arm that is about what halts an
// unattended close runs with this beside the repo's `true`.
const GLOBAL_ON = globalLayer({ git: { auto_close: true } });
after(() => {
  rmSync(NO_GLOBAL_ROOT, { recursive: true, force: true });
  rmSync(dirname(GLOBAL_ON), { recursive: true, force: true });
});

/** `gate` over `dir` with both layers opted in. */
const gateOn = (dir, stdin) => seam(['gate', '--dir', dir], stdin, GLOBAL_ON);

// --- cleanup ----------------------------------------------------------------

test('cleanup on a repo with the branch merged into base: reap true, return to base', (t) => {
  const dir = gitFixture(t, { base_branch: 'main' });
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2']);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'cleanup');
  assert.equal(r.returnToBase, true);
  assert.equal(r.pull, true);
  assert.equal(r.reap, true);
  assert.equal(r.branch, 'cadence/v1.1.0-rc.2');
  assert.equal(r.base, 'main');
});

test('cleanup on a 4.5.1 agile project skips and reaps nothing, even with a merged branch', (t) => {
  const dir = gitFixture(t, { base_branch: 'main' });
  mkdirSync(join(dir, '.planning', 'records'), { recursive: true });
  writeFileSync(join(dir, '.planning', 'records', 'state.json'), '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  const r = seam(['cleanup', '--dir', dir]);
  assert.deepEqual([r.ok, r.action, r.reap, r.returnToBase, r.branch], [true, 'skip', false, false, null], JSON.stringify(r));
  assert.match(r.reason, /needs converting/);
});

test('cleanup --merged true forced but branch not in merged list (deleted at merge): reap false, branch null', (t) => {
  // The GitHub auto_close path: gh pr merge --delete-branch removes the branch,
  // so `git branch --merged` no longer lists it and the reap target resolves
  // null, yet the seam forces --merged true. Reap must not fire on a null branch.
  const dir = gitFixture(t, { base_branch: 'main' });
  // `main` names a commit only in a real repository, so the fixture is one; the
  // merge-time branch deletion is then done for real.
  execFileSync('git', ['-C', dir, 'branch', '-D', 'cadence/v1.1.0-rc.2'], { stdio: 'ignore' });
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.equal(r.action, 'cleanup');
  assert.equal(r.reap, false);
  assert.equal(r.branch, null);
  assert.equal(r.returnToBase, true);
  assert.equal(r.pull, true);
});

test('cleanup --merged false: cleanup but reap false (never reap an unmerged branch)', (t) => {
  const dir = gitFixture(t, { base_branch: 'main' });
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'false']);
  assert.equal(r.action, 'cleanup');
  assert.equal(r.reap, false);
});

/** A real repo with `branch` merged into main, and `.planning/config.json` holding `gitConfig` as written. */
function themedFixture(t, gitConfig, branch) {
  const dir = fixture(t, gitConfig);
  const g = (...a) => execFileSync('git', ['-C', dir, ...a],
    { stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  g('init', '-q');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'test');
  g('config', 'commit.gpgsign', 'false');
  g('add', '-A');
  g('commit', '-q', '-m', 'init');
  g('branch', '-M', 'main');
  g('checkout', '-q', '-b', branch);
  writeFileSync(join(dir, 'work.txt'), 'x');
  g('add', '-A');
  g('commit', '-q', '-m', 'work');
  g('checkout', '-q', 'main');
  g('merge', '-q', '--no-ff', '-m', 'merge', branch);
  return dir;
}

const PUBLISH = join(dirname(SEAM), 'git-publish.mjs');
const branchesOf = (dir) => execFileSync('git', ['-C', dir, 'branch', '--format=%(refname:short)'],
  { encoding: 'utf8' }).split('\n').filter(Boolean);

test('cleanup identifies a merged release branch and git-publish reap deletes it', (t) => {
  const dir = themedFixture(t, { base_branch: 'main', release_branch_name: 'cadence/hardin' }, 'cadence/hardin');
  assert.equal(seam(['cleanup', '--dir', dir]).reap, false);
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/hardin']);
  assert.equal(r.reap, true);
  assert.equal(r.branch, 'cadence/hardin');
  const out = JSON.parse(execFileSync('node', [PUBLISH, 'reap', '--dir', dir, '--branch', r.branch],
    { encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL } }));
  assert.equal(out.action, 'reaped');
  assert.ok(!branchesOf(dir).includes('cadence/hardin'));
});

test('cleanup --sync halts on failed checkout or pull before any tag or reap', (t) => {
  const dir = gitFixture(t, { base_branch: 'main' });
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const source = 'cadence/v1.1.0-rc.2';
  const sync = () => seam(['cleanup', '--dir', dir, '--branch', source, '--merged', 'true', '--sync']);
  assert.equal(sync().remote, null);
  git('remote', 'add', 'origin', join(dir, 'absent'));
  git('switch', '-q', source);
  git('branch', 'missing-content', 'main~1');
  writeFileSync(join(dir, 'work.txt'), 'unsaved');
  const checkout = seam(['cleanup', '--dir', dir, '--branch', source, '--base', 'missing-content', '--merged', 'true', '--sync']);
  assert.deepEqual([checkout.action, checkout.reap, git('branch', '--show-current')], ['halt', false, source]);
  assert.match(checkout.reason, /checkout/);
  const pull = sync();
  assert.deepEqual([pull.action, pull.reap, git('tag'), git('branch', '--show-current')], ['halt', false, '', 'main']);
  assert.match(pull.reason, /pull/);
  assert.ok(branchesOf(dir).includes(source));
  git('remote', 'set-url', 'origin', dir);
  const done = sync();
  assert.deepEqual([done.synced, done.reap, done.branch], [true, true, source]);
});

test('cleanup --sync halts, naming why, on a torn layer, a missing --merged true, a bad base or a checkout that lands elsewhere', (t) => {
  const dir = gitFixture(t, { base_branch: 'main' });
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git('remote', 'add', 'origin', dir);
  git('tag', 'v1');
  const torn = globalText(t, '{"git":');
  const cases = [
    ['torn layer', ['--merged', 'true'], torn, /failed to parse/],
    ['no --merged', [], NO_GLOBAL, /requires --merged true/],
    ['--merged false', ['--merged', 'false'], NO_GLOBAL, /requires --merged true/],
    ['a base that is a tag, so checkout detaches', ['--merged', 'true', '--base', 'v1'], NO_GLOBAL, /did not reach the base branch/],
  ];
  for (const [name, extra, layer, reason] of cases) {
    const r = seam(['cleanup', '--dir', dir, '--sync', ...extra], '', layer);
    assert.deepEqual([r.ok, r.action, r.reap, r.pull, r.returnToBase], [false, 'halt', false, false, false], `${name}: ${JSON.stringify(r)}`);
    assert.match(r.reason, reason, name);
  }
});

test('cleanup with a merged branch outside cadence/: reaps nothing', (t) => {
  const dir = themedFixture(t, { base_branch: 'main' }, 'seldon/hardin');
  const r = seam(['cleanup', '--dir', dir]);
  assert.equal(r.reap, false);
  assert.equal(r.branch, null);
});

test('cleanup --merged true with the cadence branch already deleted by the host: reaps nothing', (t) => {
  const dir = themedFixture(t, { base_branch: 'main', release_branch_name: 'cadence/hardin' }, 'cadence/hardin');
  execFileSync('git', ['-C', dir, 'branch', '-D', 'cadence/hardin'], { stdio: 'ignore' });
  const r = seam(['cleanup', '--dir', dir, '--merged', 'true']);
  assert.equal(r.reap, false);
  assert.equal(r.branch, null);
});

test('a STRING protected_branches resolves base to that branch (#38, COR-01, D-07)', (t) => {
  // This seam's own per-consumer proof of the shared coercion
  // (lib/protected-branches.mjs). `base` falls back to protectedBranches[0],
  // so honoring the string form MOVES the base here: "release" resolves base to
  // `release` and `git branch --merged release` becomes the reap query, where
  // the pre-fix code dropped the string and reaped against `main`. That is the
  // accepted consequence of one grammar across the four readers (D-07), stated
  // rather than worked around.
  const dir = fixture(t, { protected_branches: 'release' });
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.equal(r.ok, true);
  assert.equal(r.base, 'release');
  // An explicit --base still wins over the fallback.
  const forced = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true', '--base', 'main']);
  assert.equal(forced.base, 'main');
});

test('a protected_branches naming NO branch resolves base to main (GRD-01, D-02)', (t) => {
  // The same fallback path as the row above, on the value that used to break
  // it: `""` resolved to [""], so `base` became the empty string and the reap
  // query became `git branch --merged ""` - a query that answers emptily and
  // successfully rather than failing. A value naming no branch is a typo, so
  // the default list applies and base lands on `main` (D-02).
  const dir = fixture(t, { protected_branches: '' });
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.equal(r.ok, true);
  assert.equal(r.base, 'main');
});

test('cleanup with git.on_land_cleanup=false: skip, all flags false', (t) => {
  const dir = fixture(t, { base_branch: 'main', on_land_cleanup: false });
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.equal(r.action, 'skip');
  assert.equal(r.returnToBase, false);
  assert.equal(r.reap, false);
});

// An invalid base tells the caller to leave HEAD and the branch in place.
for (const [label, gitConfig, extra, named] of [
  ['git.base_branch shaped like a flag', { base_branch: '--output=x' }, [], '--output=x'],
  ['--base shaped like a flag falls to git.base_branch, which names no commit', { base_branch: 'no-such-branch' }, ['--base', '--output=x'], 'no-such-branch'],
  ['--base naming no commit', { base_branch: 'main' }, ['--base', 'no-such-branch'], 'no-such-branch'],
]) {
  for (const merged of [[], ['--merged', 'true']]) {
    test(`cleanup refuses a bad base as a skip: ${label}${merged.length ? ' (--merged true)' : ''}`, (t) => {
      const dir = gitFixture(t, gitConfig);
      const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', ...extra, ...merged]);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.action, 'skip', JSON.stringify(r));
      assert.equal(r.returnToBase, false);
      assert.equal(r.pull, false);
      assert.equal(r.reap, false);
      assert.equal(r.base, named);
      assert.ok(r.reason.includes(JSON.stringify(named)), r.reason);
    });
  }
}

// A refusal says so in a field of its own: /cad-land step 1 asks this seam about
// the base BEFORE any git command spells it, and `on_land_cleanup: false` is a
// skip too, so the field is what tells the two apart (a refused base withholds
// every git command that takes the base; a switched-off cleanup withholds none).
test('cleanup: a refused base carries baseRefused:true, a switched-off cleanup does not', (t) => {
  const refused = seam(['cleanup', '--dir', gitFixture(t, { base_branch: '--output=x' }), '--merged', 'true']);
  assert.equal(refused.baseRefused, true, JSON.stringify(refused));
  const off = seam(['cleanup', '--dir', gitFixture(t, { base_branch: 'main', on_land_cleanup: false }), '--merged', 'true']);
  assert.equal(off.action, 'skip', JSON.stringify(off));
  assert.notEqual(off.baseRefused, true, JSON.stringify(off));
  const fine = seam(['cleanup', '--dir', gitFixture(t, { base_branch: 'main' }), '--merged', 'true']);
  assert.notEqual(fine.baseRefused, true, JSON.stringify(fine));
});

// A base that exists ONLY as origin/<base> is usable: step 4 now asks this seam
// before `git checkout <base>`, and that checkout creates the local branch from
// origin/<base>, so refusing it as unresolvable skips a land that used to finish.
test('cleanup does not refuse a base that resolves only as origin/<base>', (t) => {
  const dir = gitFixture(t, { base_branch: 'trunk' });
  const sha = execFileSync('git', ['-C', dir, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', dir, 'update-ref', 'refs/remotes/origin/trunk', sha]);
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.action, 'cleanup', JSON.stringify(r));
  assert.equal(r.returnToBase, true, JSON.stringify(r));
  assert.equal(r.base, 'trunk');
});

test('cleanup still refuses a flag-shaped base even when origin/<base> exists', (t) => {
  const dir = gitFixture(t, { base_branch: '--output=x' });
  const sha = execFileSync('git', ['-C', dir, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', dir, 'update-ref', 'refs/remotes/origin/--output=x', sha]);
  const r = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.equal(r.action, 'skip', JSON.stringify(r));
  assert.equal(r.returnToBase, false);
});

// --- gate -------------------------------------------------------------------

test('gate --base reads only the current branch and ignores advisory records', (t) => {
  const dir = gitFixture(t, { auto_close: true });
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const other = git('rev-parse', 'main');
  git('switch', '-q', '-c', 'topic');
  git('commit', '-q', '--allow-empty', '-m', 'work');
  const head = git('rev-parse', 'HEAD');
  const folder = join(dir, '.planning', 'agile', 'stories', 'ST-1.json.records');
  mkdirSync(folder, { recursive: true });
  const gate = () => seam(['gate', '--dir', dir, '--base', 'main'], '', GLOBAL_ON);
  const entries = [{ ruling: 'survived', severity: 'blocker' }];
  writeFileSync(join(folder, 'ADJUDICATION-risk_surface-' + other + '.json'), JSON.stringify({ head_id: other, entries }));
  const review = join(folder, 'REVIEW-risk_surface-' + head + '.md');
  writeFileSync(review, JSON.stringify({ findings: entries }));
  assert.equal(gate().action, 'proceed');
  writeFileSync(review, 'Range: ' + other + '..' + head);
  assert.equal(gate().action, 'halt');
  const ruling = join(folder, 'ADJUDICATION-risk_surface-' + head + '.json');
  writeFileSync(ruling, JSON.stringify({ head_id: head, entries }));
  const result = gate();
  assert.equal(result.action, 'halt');
  assert.ok(result.reason);
  assert.equal(result.findings.length, 1);
  writeFileSync(ruling, '{');
  assert.equal(gate().action, 'halt');
});

/** A repo on `topic` one commit past main, with a records folder for ST-1; returns what the gate cases need. */
function branchGateFixture(t) {
  const dir = gitFixture(t, { auto_close: true });
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const other = git('rev-parse', 'main');
  git('switch', '-q', '-c', 'topic');
  git('commit', '-q', '--allow-empty', '-m', 'work');
  const head = git('rev-parse', 'HEAD');
  const folder = join(dir, '.planning', 'agile', 'stories', 'ST-1.json.records');
  mkdirSync(folder, { recursive: true });
  const gate = (base = 'main') => seam(['gate', '--dir', dir, '--base', base], '', GLOBAL_ON);
  return { dir, git, other, head, folder, gate };
}

test('gate --base halts, naming the file or the base, when it cannot read the branch honestly', (t) => {
  const { dir, git, head, folder, gate } = branchGateFixture(t);
  const ruling = join(folder, `ADJUDICATION-risk_surface-${head}.json`);
  const bad = [
    ['a damaged record', '{'],
    ['an empty record', ''],
    ['a null record', 'null'],
    ['a record without entries', JSON.stringify({ head_id: head })],
    ['entries that are not a list', JSON.stringify({ head_id: head, entries: {} })],
  ];
  for (const [name, text] of bad) {
    writeFileSync(ruling, text);
    const r = gate();
    assert.equal(r.action, 'halt', name);
    assert.match(r.reason, /could not be read/, name);
    assert.ok(JSON.stringify(r).includes(ruling), `${name} names the file: ${JSON.stringify(r)}`);
  }
  rmSync(ruling);
  // the arg contract stops a flag-shaped base before the gate reads anything
  const refused = gate('--output=x');
  assert.deepEqual([refused.ok, refused.reason, refused.detail], [false, 'missing-flag-value', '--base']);
  const unknown = gate('nowhere');
  assert.equal(unknown.action, 'halt');
  assert.match(JSON.stringify(unknown), /names no commit/);
  // a base that exists only as origin/<base> is still read
  git('update-ref', 'refs/remotes/origin/trunk', git('rev-parse', 'main'));
  assert.equal(gate('trunk').action, 'proceed');
  // a file where a records folder belongs is a fault, named
  const fileFolder = join(dir, '.planning', 'agile', 'stories', 'ST-2.json.records');
  writeFileSync(fileFolder, 'x');
  const faulty = gate();
  assert.equal(faulty.action, 'halt');
  assert.ok(JSON.stringify(faulty).includes(fileFolder), JSON.stringify(faulty));
});

test('gate --base skips advisory, nested-repo and off-branch records, but halts on an empty or damaged review', (t) => {
  const { other, head, folder, gate } = branchGateFixture(t);
  const entries = [{ ruling: 'survived', severity: 'blocker' }];
  const ruling = join(folder, `ADJUDICATION-risk_surface-${head}.json`);
  const review = join(folder, `REVIEW-risk_surface-${head}.md`);
  const skipped = [
    ['an advisory record', { head_id: head, gate: 'advisory', entries }],
    ['a nested repo record', { head_id: head, repo: 'sub', entries }],
    ['a record whose head_id is off the branch', { head_id: other, entries }],
  ];
  for (const [name, record] of skipped) {
    writeFileSync(ruling, JSON.stringify(record));
    assert.equal(gate().action, 'proceed', name);
  }
  rmSync(ruling);
  for (const [name, text] of [['an empty review', ''], ['a damaged JSON review', '{ nope']]) {
    writeFileSync(review, text);
    const r = gate();
    assert.equal(r.action, 'halt', name);
    assert.ok(JSON.stringify(r).includes(review), `${name} names the file: ${JSON.stringify(r)}`);
  }
  // a review whose head is not on the branch is another branch's, so it stops nothing
  rmSync(review);
  writeFileSync(join(folder, `REVIEW-risk_surface-${other}.md`), `Range: ${other}..${other}`);
  assert.equal(gate().action, 'proceed');
  // the same review at a head on the branch is unruled and halts
  writeFileSync(review, `Range: ${other}..${head}`);
  const unruled = gate();
  assert.equal(unruled.action, 'halt');
  assert.ok(JSON.stringify(unruled).includes(review), JSON.stringify(unruled));
});

test('gate --base takes a record without head_id from its file name, and a ruling only covers rounds up to its own', (t) => {
  const { head, folder, gate } = branchGateFixture(t);
  const entries = [{ ruling: 'survived', severity: 'blocker' }];
  const ruling = join(folder, `ADJUDICATION-risk_surface-${head}.json`);
  const review2 = join(folder, `REVIEW-risk_surface-${head}-r2.md`);
  writeFileSync(ruling, JSON.stringify({ entries }));
  writeFileSync(join(folder, `REVIEW-risk_surface-${head}.md`), `Range: ${head}..${head}`);
  const ruled = gate();
  assert.equal(ruled.action, 'halt');
  assert.equal(ruled.findings.length, 1, 'the record is read by the head in its name');
  // round 2 postdates the round-1 ruling, so it is unruled and named
  writeFileSync(review2, `Range: ${head}..${head}`);
  const later = gate();
  assert.ok(JSON.stringify(later).includes(review2), JSON.stringify(later));
  // a round-2 ruling covers both reviews
  writeFileSync(join(folder, `ADJUDICATION-risk_surface-${head}-r2.json`), JSON.stringify({ entries: [] }));
  assert.ok(!JSON.stringify(gate()).includes('REVIEW-risk_surface'));
});

test('gate --base halts, naming the folder, when a records folder is a link out of .planning', (t) => {
  const { dir, head, folder, gate } = branchGateFixture(t);
  const outside = tmp(t, 'cad-lc-outside-');
  writeFileSync(join(outside, `REVIEW-risk_surface-${head}.md`), `Range: ${head}..${head}`);
  const link = join(dir, '.planning', 'agile', 'stories', 'ST-3.json.records');
  symlinkSync(outside, link);
  const r = gate();
  assert.equal(r.action, 'halt');
  assert.ok(JSON.stringify(r).includes(link), JSON.stringify(r));
  assert.ok(folder);
});

test('gate with no --dir reads the current directory', (t) => {
  const dir = fixture(t, { auto_close: true });
  const out = execFileSync('node', [SEAM, 'gate'], { encoding: 'utf8', cwd: dir, input: '{"findings":[{"ruling":"survived","severity":"blocker"}]}',
    env: { ...process.env, CADENCE_GLOBAL_CONFIG: GLOBAL_ON } });
  assert.equal(JSON.parse(out).action, 'halt');
});

test('gate with a blocker on stdin + git.auto_close=true: halt', (t) => {
  const dir = fixture(t, { auto_close: true });
  const r = gateOn(dir, '{"findings":[{"ruling":"survived","severity":"blocker"}]}');
  assert.equal(r.ok, true);
  assert.equal(r.action, 'halt');
  assert.equal(r.findings.length, 1);
});

test('gate with only a medium finding: proceed', (t) => {
  // A survivor BELOW the halting pair: `unfixedFromEntries` puts it on `filing`,
  // never on `halting`, so it reaches the user's ask and stops no close.
  const dir = fixture(t, { auto_close: true });
  const r = gateOn(dir, '{"findings":[{"ruling":"survived","severity":"medium"}]}');
  assert.equal(r.action, 'proceed');
});

test('gate with git.auto_close=false + a blocker: proceed (chain not running)', (t) => {
  const dir = fixture(t, { auto_close: false });
  const r = seam(['gate', '--dir', dir], '{"findings":[{"ruling":"survived","severity":"blocker"}]}');
  assert.equal(r.action, 'proceed');
});

test('gate: auto_close in BOTH layers -> halt', (t) => {
  // The one configuration that switches the human off (D-02), so the one where
  // this halt has to stand in for them.
  const dir = fixture(t, { auto_close: true });
  const r = gateOn(dir, '{"findings":[{"ruling":"survived","severity":"blocker"}]}');
  assert.equal(r.ok, true);
  assert.equal(r.action, 'halt');
});

test('gate: auto_close ONLY in the global layer (repo omits) -> proceed', (t) => {
  // A user-global value alone authorizes nothing (D-08), so /cad-land's step 3
  // gets ok:false from `git-publish.mjs authorized` and puts the publish ask to
  // a human. The halt replaces only a human who was switched off, and here
  // nobody was. 0b1c322's failure needed the ask and this gate to read two
  // different values; both read lib/repo-auto-close.mjs now.
  const dir = fixture(t, { on_land_cleanup: true });
  const r = seam(['gate', '--dir', dir], '{"findings":[{"ruling":"survived","severity":"blocker"}]}',
    globalLayer({ git: { auto_close: true } }, t));
  assert.equal(r.ok, true);
  assert.equal(r.action, 'proceed');
});

test('gate: repo auto_close:true over a global false -> proceed (repo alone authorizes nothing)', (t) => {
  // The converse (D-02): a committed repo value cannot switch the human off on
  // a machine whose user never opted in, so the ask is live and this proceeds.
  const dir = fixture(t, { auto_close: true });
  const r = seam(['gate', '--dir', dir], '{"findings":[{"ruling":"survived","severity":"blocker"}]}',
    globalLayer({ git: { auto_close: false } }, t));
  assert.equal(r.action, 'proceed');
});

test('gate: global auto_close:true with repo false -> proceed', (t) => {
  // Neither half alone switches the human off, so the blocker is the user's
  // call at the publish ask rather than a halt.
  const dir = fixture(t, { auto_close: false });
  const r = seam(['gate', '--dir', dir], '{"findings":[{"ruling":"survived","severity":"blocker"}]}',
    globalLayer({ git: { auto_close: true } }, t));
  assert.equal(r.action, 'proceed');
});

// --- gate: the four states the seam used to collapse to [] -------------------

// Each entry is [name, stdin]. `undefined` stdin means the process is handed
// closed stdin rather than an empty string, so the read itself can fail.
const UNREADABLE_INPUTS = [
  ['stdin-empty', ''],
  ['malformed-json', '{"findings":[{"ruling":"survived","severity":"blocker"}'],
  ['not-a-findings-payload', '{"ok":false,"reason":"dispatch-failed"}'],
];

for (const [name, stdin] of UNREADABLE_INPUTS) {
  test(`gate under auto_close: ${name} halts with a reason naming it, never "no surviving finding"`, (t) => {
    const dir = fixture(t, { auto_close: true });
    const r = gateOn(dir, stdin);
    assert.equal(r.ok, true, 'the advisory envelope is preserved - ok:true with one action');
    assert.equal(r.action, 'halt');
    assert.deepEqual(r.findings, []);
    assert.ok(r.reason.includes(name), `reason must name the failure: ${r.reason}`);
  });

  test(`gate with auto_close absent: ${name} still proceeds (no unattended chain)`, (t) => {
    const dir = fixture(t, { on_land_cleanup: true });
    const r = seam(['gate', '--dir', dir], stdin);
    assert.equal(r.ok, true);
    assert.equal(r.action, 'proceed');
  });
}

test('gate under auto_close: an EXPLICIT {"findings":[]} is the one spelling that proceeds', (t) => {
  const dir = fixture(t, { auto_close: true });
  const r = gateOn(dir, '{"findings":[]}');
  assert.equal(r.action, 'proceed');
  assert.match(r.reason, /no surviving blocker\/high finding/);
});

test('gate: a bare JSON array on stdin still reads as the findings list', (t) => {
  const dir = fixture(t, { auto_close: true });
  assert.equal(gateOn(dir, '[]').action, 'proceed');
  assert.equal(gateOn(dir, '[{"ruling":"survived","severity":"blocker"}]').action, 'halt');
});

// --- the seam classifies: what the record says, not what the review claimed ---

test('gate: a usable fix_commit on the same entry flips halt to proceed (LND-02)', (t) => {
  // The regression LND-02 exists to close, in its smallest form. The two
  // payloads differ by exactly one key; `unfixedFromEntries` asks for a usable
  // fix commit FIRST and a fixed entry is in none of its three sets, so the
  // work-already-landed entry stops no close.
  const dir = fixture(t, { auto_close: true });
  const halts = gateOn(dir, '{"findings":[{"ruling":"survived","severity":"blocker"}]}');
  assert.equal(halts.action, 'halt');
  assert.equal(halts.findings.length, 1);
  const fixed = gateOn(dir,
    '{"findings":[{"ruling":"survived","severity":"blocker","fix_commit":"3341ffb0"}]}');
  assert.equal(fixed.action, 'proceed');
  assert.deepEqual(fixed.findings, []);
  assert.deepEqual(fixed.overridden, [], 'a fixed entry is not a cleared one either (D-05)');
});

test('gate: a refuted or downgraded ruling stops no close, at any severity', (t) => {
  // The other two dispositions the raw-findings union could not see. Both are
  // filed, neither halts - the gate reads the RULING, and the raised severity
  // on a killed finding is not a live one.
  const dir = fixture(t, { auto_close: true });
  for (const ruling of ['refuted', 'downgraded']) {
    const r = gateOn(dir,
      `{"findings":[{"ruling":"${ruling}","severity":"blocker"}]}`);
    assert.equal(r.action, 'proceed', `${ruling} must not halt: ${r.reason}`);
  }
});

test('gate: `unruled` is read off the same stdin object, and a malformed one fails CLOSED', (t) => {
  const dir = fixture(t, { auto_close: true });
  const named = gateOn(dir,
    '{"findings":[],"unruled":[".planning/tasks/auth/REVIEW-risk_surface-task-3341ffb0.md"]}');
  assert.equal(named.action, 'halt');
  assert.ok(named.reason.includes('unruled-review'), named.reason);
  assert.ok(named.reason.includes('.planning/tasks/auth/REVIEW-risk_surface-task-3341ffb0.md'), named.reason);
  // Additive on the way in: an ABSENT key is not an error, and `null` is how
  // JSON spells absent, so an old caller that names nothing still proceeds.
  assert.equal(gateOn(dir, '{"findings":[]}').action, 'proceed');
  assert.equal(gateOn(dir, '{"findings":[],"unruled":null}').action, 'proceed');
  // A PRESENT one that is not a list is the opposite case and used to give the
  // same answer, which was a fail-open: the payload names a review nothing
  // ruled, one producer serialization bug (or one hostile line) turns the list
  // into a bare string, and the fifth-state halt was thrown away silently while
  // the unattended merge ran. It halts now, and the reason names the value's
  // TYPE rather than quoting an untrusted, unparseable payload onto stdout.
  const bare = gateOn(dir,
    '{"findings":[],"unruled":".planning/tasks/auth/REVIEW-risk_surface-task-3341ffb0.md"}');
  assert.equal(bare.action, 'halt', bare.reason);
  assert.ok(bare.reason.includes('unruled-review'), bare.reason);
  assert.ok(!bare.reason.includes('tasks/auth'),
    `the payload's own bytes must not ride the reason: ${bare.reason}`);
  const object = gateOn(dir, '{"findings":[],"unruled":{"0":"R.md"}}');
  assert.equal(object.action, 'halt', object.reason);
  assert.ok(object.reason.includes('unruled-review'), object.reason);
  // ...but a payload carrying ONLY `unruled` is still the fourth unreadable
  // state: the explicit findings list is what the four-name contract requires.
  const noList = gateOn(dir, '{"unruled":["R.md"]}');
  assert.equal(noList.action, 'halt');
  assert.ok(noList.reason.includes('not-a-findings-payload'), noList.reason);
});

test('gate: no stdin piped at all halts under auto_close, whatever the platform calls it', (t) => {
  // `input` is not passed, and stdin is 'ignore' - the child gets /dev/null on
  // Linux, so the read succeeds and yields "", the stdin-empty arm. The name
  // differs by platform; what must hold on every one of them is that the gate
  // does NOT claim there were no surviving findings.
  const dir = fixture(t, { auto_close: true });
  let out;
  try {
    out = execFileSync('node', [SEAM, 'gate', '--dir', dir], {
      encoding: 'utf8',
      env: { ...process.env, CADENCE_GLOBAL_CONFIG: GLOBAL_ON },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (e) { out = e.stdout; }
  const r = JSON.parse(out);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'halt');
  assert.ok(/stdin-empty|stdin-unreadable/.test(r.reason), r.reason);
});

test('gate: a genuinely unreadable stdin is the fourth halting state, named', (t) => {
  // A directory handed in as fd 0: the open succeeds, the read throws EISDIR.
  // This is the one arm `input: ''` and `stdio: 'ignore'` cannot reach - both
  // of those read successfully and land on stdin-empty - so without it the
  // catch that mints `stdin-unreadable` has no seam-level test at all.
  const dir = fixture(t, { auto_close: true });
  const fd = openSync(tmpdir(), 'r');
  let out;
  try {
    out = execFileSync('node', [SEAM, 'gate', '--dir', dir], {
      encoding: 'utf8',
      env: { ...process.env, CADENCE_GLOBAL_CONFIG: GLOBAL_ON },
      stdio: [fd, 'pipe', 'ignore'],
    });
  } catch (e) { out = e.stdout; } finally { closeSync(fd); }
  const r = JSON.parse(out);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'halt');
  assert.ok(r.reason.includes('stdin-unreadable'), r.reason);
  assert.deepEqual(r.findings, []);
});

// --- the v3.7.7 close, reproduced from this repository's own history ---------

// The second round rules a high finding with a fix commit.

const V377_REVIEW = JSON.parse([
  '{ "findings": [',
  '  { "file": "cadence-core/bin/lib/adjudication-record.mjs",',
  '    "line": 460,',
  '    "severity": "high",',
  '    "claim": "The new override arm makes a survived-and-UNFIXED blocker/high storable, but `unfixedFindings` in lib/filing-decision.mjs:77-79 still excludes every `survived` blocker/high on the premise that it is being fixed, so an overridden blocker is dropped from the filing set entirely - and the drop is silent where it was previously a loud refusal.",',
  '    "failure_scenario": "Payload: one voice, one finding `{file:\'src/secrets/vault.ts\', line:1, severity:\'blocker\', claim, failure_scenario}`, ruling `{finding:0, ruling:\'survived\', claim, failure_scenario, overridden:true}`. Measured against the two modules at 154ef5fb: BEFORE this diff `buildEntries` answered `ok:false` (`voices[0].rulings[0] carries an unknown key: overridden`, and without the marker, the fix_commit refusal), so `unfixedFindings` returned `{ok:false, detail:...}` and `issue-filing unfixed` stopped the step. AFTER this diff the same payload gives `unfixedFindings -> {ok:true, detail:\'\', findings:[]}` (run and confirmed), i.e. `issue-filing unfixed` reports `raised:0`. The overridden blocker is then never fixed, never filed, never declined and never put to the user - exactly the collapse of \\"nothing to ask about\\" into \\"this payload is unreadable\\" that lib/filing-decision.mjs:61-66 states must never happen. No test in the diff covers the marker past `buildEntries`." },',
  '',
  '  { "file": "cadence-core/bin/lib/adjudication-record.mjs",',
  '    "line": 461,',
  '    "severity": "medium",',
  '    "claim": "`overridden: true` is an unverifiable self-assertion that discharges the module\'s strongest refusal, and nothing anywhere requires the corresponding `override` trace receipt - which is the only artifact whose reason is mandatory - so a blocking fire holding an unfixed blocker can settle as a clean `gate_pass` with no reason on file.",',
  '    "failure_scenario": "Sequence, all local seams: (1) `planning.mjs adjudication --phase 0 --task auth --trigger risk_surface --discriminator task-3341ffb0 --payload p.json` where p.json holds a `survived` blocker with `overridden:true` and no fix_commit - accepted, record written (planning/adjudication.mjs never checks `fix_commit` or `overridden` against git or the trace; `groundCitations` grounds only `entries[i].file`). (2) `trace append --phase 0 --family outcome --event gate_pass --trigger risk_surface --plan auth --base <base> --sha <head> --survivors 1 --downgraded 0 --refuted 0` - `recountReceipt` (planning/trace.mjs:1211-1246) compares only the three derived counts, and 1 survivor matches, so it appends. (3) `risk-check status` accepts `gate_pass` from FIRE_RECEIPTS and applies the mandatory-reason check only to `event === \'override\'` (planning/risk-check.mjs:718-721), so the range reports `state: recorded`, `ok: true`. Net: a blocker documented at :359 as `gate_pass` = \\"nothing blocker/high survived\\" clears with a blocker that survived unfixed and no user reason recorded anywhere." },',
  '',
  '  { "file": "cadence-core/bin/lib/adjudication-record.mjs",',
  '    "line": 450,',
  '    "severity": "medium",',
  '    "claim": "The rewritten fix_commit VALUE check is still scoped inside the `ruling === \'survived\'` branch, so a `downgraded` or `refuted` ruling stores an arbitrary unspendable string as `fix_commit` - and the comment this diff adds at :183-185 asserts the opposite (\\"the fix_commit VALUE check is not scoped to survived\\"), as does :147-149\'s \\"runs wherever a `survived` ruling SETS fix_commit ... at every severity\\".",',
  '    "failure_scenario": "Run and confirmed at 154ef5fb: ruling `{finding:0, ruling:\'downgraded\', claim, failure_scenario, fix_commit:\'not-a-sha\'}` -> `ok:true` and the stored entry carries `fix_commit: \\"not-a-sha\\"`; `{ruling:\'refuted\', counter_evidence:{file:\'b.mjs\',line:2}, fix_commit:\'zzz\'}` -> `ok:true`, stores `\\"zzz\\"`; `{ruling:\'downgraded\', fix_commit:\'   \'}` -> `ok:true`, stores `\\"   \\"`. An auditor runs `git show` on that value and it fails them, which is the exact outcome FIX_COMMIT at :162 exists to prevent, and the entry simultaneously claims a commit fixed a finding that was downgraded or refuted. The same value also survives into lib/filing-decision.mjs\'s answer, where PLAN-2 Task 1 will remove `fix_commit`-carrying entries from the user\'s ask - so a junk id on a downgraded finding will silently delete it from the filing set." }',
  '] }',
].join('\n'));

const V377_RECORD = JSON.parse([
  '{',
  '  "phase": "0",',
  '  "trigger": "risk_surface",',
  '  "discriminator": "task-3341ffb0",',
  '  "round": 2,',
  '  "base": "51a61b82",',
  '  "head": "3341ffb0",',
  '  "base_id": "51a61b8236183fa50c90132a2b1bb9ab80652da6",',
  '  "head_id": "3341ffb06630b77df95ab3f915982604f88ab681",',
  '  "voices": [',
  '    {',
  '      "voice": "claude-subagent",',
  '      "model": "opus"',
  '    },',
  '    {',
  '      "voice": "openai",',
  '      "model": "gpt-5.4-mini"',
  '    }',
  '  ],',
  '  "citations": {',
  '    "checked": true',
  '  },',
  '  "entries": [',
  '    {',
  '      "voice": "claude-subagent",',
  '      "model": "opus",',
  '      "file": "cadence-core/bin/lib/adjudication-record.mjs",',
  '      "line": 460,',
  '      "severity": "high",',
  '      "claim": "The new override arm makes a survived-and-UNFIXED blocker/high storable, but `unfixedFindings` in lib/filing-decision.mjs:77-79 still excludes every `survived` blocker/high on the premise that it is being fixed, so an overridden blocker is dropped from the filing set entirely - and the drop is silent where it was previously a loud refusal.",',
  '      "failure_scenario": "Payload: one voice, one finding `{file:\'src/secrets/vault.ts\', line:1, severity:\'blocker\', claim, failure_scenario}`, ruling `{finding:0, ruling:\'survived\', claim, failure_scenario, overridden:true}`. Measured against the two modules at 154ef5fb: BEFORE this diff `buildEntries` answered `ok:false` (`voices[0].rulings[0] carries an unknown key: overridden`, and without the marker, the fix_commit refusal), so `unfixedFindings` returned `{ok:false, detail:...}` and `issue-filing unfixed` stopped the step. AFTER this diff the same payload gives `unfixedFindings -> {ok:true, detail:\'\', findings:[]}` (run and confirmed), i.e. `issue-filing unfixed` reports `raised:0`. The overridden blocker is then never fixed, never filed, never declined and never put to the user - exactly the collapse of \\"nothing to ask about\\" into \\"this payload is unreadable\\" that lib/filing-decision.mjs:61-66 states must never happen. No test in the diff covers the marker past `buildEntries`.",',
  '      "ruling": "survived",',
  '      "convergent": false,',
  '      "fix_commit": "3341ffb0",',
  '      "base_id": "51a61b8236183fa50c90132a2b1bb9ab80652da6",',
  '      "head_id": "3341ffb06630b77df95ab3f915982604f88ab681"',
  '    },',
  '    {',
  '      "voice": "claude-subagent",',
  '      "model": "opus",',
  '      "file": "cadence-core/bin/lib/adjudication-record.mjs",',
  '      "line": 461,',
  '      "severity": "medium",',
  '      "claim": "`overridden: true` is an unverifiable self-assertion that discharges the module\'s strongest refusal, and nothing anywhere requires the corresponding `override` trace receipt - which is the only artifact whose reason is mandatory - so a blocking fire holding an unfixed blocker can settle as a clean `gate_pass` with no reason on file.",',
  '      "failure_scenario": "Sequence, all local seams: (1) `planning.mjs adjudication --phase 0 --task auth --trigger risk_surface --discriminator task-3341ffb0 --payload p.json` where p.json holds a `survived` blocker with `overridden:true` and no fix_commit - accepted, record written (planning/adjudication.mjs never checks `fix_commit` or `overridden` against git or the trace; `groundCitations` grounds only `entries[i].file`). (2) `trace append --phase 0 --family outcome --event gate_pass --trigger risk_surface --plan auth --base <base> --sha <head> --survivors 1 --downgraded 0 --refuted 0` - `recountReceipt` (planning/trace.mjs:1211-1246) compares only the three derived counts, and 1 survivor matches, so it appends. (3) `risk-check status` accepts `gate_pass` from FIRE_RECEIPTS and applies the mandatory-reason check only to `event === \'override\'` (planning/risk-check.mjs:718-721), so the range reports `state: recorded`, `ok: true`. Net: a blocker documented at :359 as `gate_pass` = \\"nothing blocker/high survived\\" clears with a blocker that survived unfixed and no user reason recorded anywhere.",',
  '      "ruling": "survived",',
  '      "convergent": false,',
  '      "base_id": "51a61b8236183fa50c90132a2b1bb9ab80652da6",',
  '      "head_id": "3341ffb06630b77df95ab3f915982604f88ab681"',
  '    },',
  '    {',
  '      "voice": "claude-subagent",',
  '      "model": "opus",',
  '      "file": "cadence-core/bin/lib/adjudication-record.mjs",',
  '      "line": 450,',
  '      "severity": "medium",',
  '      "claim": "The rewritten fix_commit VALUE check is still scoped inside the `ruling === \'survived\'` branch, so a `downgraded` or `refuted` ruling stores an arbitrary unspendable string as `fix_commit` - and the comment this diff adds at :183-185 asserts the opposite (\\"the fix_commit VALUE check is not scoped to survived\\"), as does :147-149\'s \\"runs wherever a `survived` ruling SETS fix_commit ... at every severity\\".",',
  '      "failure_scenario": "Run and confirmed at 154ef5fb: ruling `{finding:0, ruling:\'downgraded\', claim, failure_scenario, fix_commit:\'not-a-sha\'}` -> `ok:true` and the stored entry carries `fix_commit: \\"not-a-sha\\"`; `{ruling:\'refuted\', counter_evidence:{file:\'b.mjs\',line:2}, fix_commit:\'zzz\'}` -> `ok:true`, stores `\\"zzz\\"`; `{ruling:\'downgraded\', fix_commit:\'   \'}` -> `ok:true`, stores `\\"   \\"`. An auditor runs `git show` on that value and it fails them, which is the exact outcome FIX_COMMIT at :162 exists to prevent, and the entry simultaneously claims a commit fixed a finding that was downgraded or refuted. The same value also survives into lib/filing-decision.mjs\'s answer, where PLAN-2 Task 1 will remove `fix_commit`-carrying entries from the user\'s ask - so a junk id on a downgraded finding will silently delete it from the filing set.",',
  '      "ruling": "survived",',
  '      "convergent": false,',
  '      "base_id": "51a61b8236183fa50c90132a2b1bb9ab80652da6",',
  '      "head_id": "3341ffb06630b77df95ab3f915982604f88ab681"',
  '    }',
  '  ]',
  '}',
].join('\n'));

/** The entry the v3.7.7 close actually stopped on. */
const V377_HIGH = V377_RECORD.entries.find(
  (e) => e.file === 'cadence-core/bin/lib/adjudication-record.mjs' && e.line === 460);

test('v3.7.7 (a): the ruled record PROCEEDS - the regression LND-02 closes', (t) => {
  // The whole requirement in one arm. Under the old gate this exact set halted
  // the close, because the union was of REVIEW findings and a `high` was in it.
  // Read through the RULINGS it is a fixed finding, and a fixed finding stops
  // nothing.
  const dir = fixture(t, { auto_close: true });
  const r = gateOn(dir, JSON.stringify({ findings: V377_RECORD.entries }));
  assert.equal(r.action, 'proceed', r.reason);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.overridden, [], 'it is FIXED, not cleared - no override to surface');
  // The input really is that finding, so this arm is not a tautology: it is a
  // survived high naming a commit, which is the one shape that has to proceed.
  assert.ok(V377_HIGH, 'the fixture must carry the finding raised at :460');
  assert.equal(V377_HIGH.severity, 'high');
  assert.equal(V377_HIGH.ruling, 'survived');
  assert.equal(V377_HIGH.fix_commit, '3341ffb0');
  assert.equal(V377_RECORD.round, 2);
});

test('v3.7.7 (b): delete that ONE key and the same set halts, on that entry alone', (t) => {
  // The pair is the falsifier. Stripping `ruling` would not be one:
  // lib/filing-decision.mjs gates the halting set on `ruling === 'survived'`,
  // so a ruling-less entry is not a survivor and the gate proceeds either way -
  // that check passes under both the fixed and the broken predicate.
  const dir = fixture(t, { auto_close: true });
  const broken = V377_RECORD.entries.map((e) => {
    if (e !== V377_HIGH) return e;
    const copy = { ...e };
    delete copy.fix_commit;
    return copy;
  });
  // ...and the two arrays differ by exactly that one deleted key.
  assert.equal(broken.length, V377_RECORD.entries.length);
  broken.forEach((entry, i) => {
    const original = V377_RECORD.entries[i];
    assert.deepEqual(Object.keys(original).filter((k) => !(k in entry)),
      original === V377_HIGH ? ['fix_commit'] : [],
      'only the high loses a key, and only fix_commit');
    for (const k of Object.keys(entry)) assert.deepEqual(entry[k], original[k]);
  });

  const r = gateOn(dir, JSON.stringify({ findings: broken }));
  assert.equal(r.action, 'halt', r.reason);
  assert.equal(r.findings.length, 1, 'the two mediums stood too, and neither halts');
  assert.equal(r.findings[0].line, 460);
  assert.equal(r.findings[0].fix_commit, undefined);
});

test('v3.7.7 (c): the same review with nothing ruling it halts as unruled-review', (t) => {
  // The fifth state (D-03). Ten of the fifteen REVIEW-risk_surface files in
  // this repo's .planning/ have no sibling record at all, and a deferred fire
  // writes none by design, so the caller names them and the gate stops.
  const dir = fixture(t, { auto_close: true });
  const r = gateOn(dir, JSON.stringify({
    findings: V377_REVIEW.findings,
    unruled: ['.planning/tasks/auth/REVIEW-risk_surface-task-3341ffb0.md'],
  }));
  assert.equal(r.action, 'halt', r.reason);
  assert.ok(r.reason.includes('unruled-review'), r.reason);
  assert.ok(r.reason.includes('.planning/tasks/auth/REVIEW-risk_surface-task-3341ffb0.md'), r.reason);
  assert.equal(V377_REVIEW.findings.length, 3);
  assert.equal(V377_REVIEW.findings[0].severity, 'high');

  // The accepted residue, pinned rather than left to be rediscovered: those raw
  // findings carry no `ruling`, so on their own they are not survivors and the
  // gate proceeds. `unruled` is what makes an unadjudicated fire stop a close;
  // a caller that pipes raw findings and names nothing gets no halt from them.
  const unnamed = gateOn(dir, JSON.stringify({ findings: V377_REVIEW.findings }));
  assert.equal(unnamed.action, 'proceed', unnamed.reason);
});

test('v3.7.7 (d): the same high, overridden - named on `overridden`, `action` unmoved', (t) => {
  // D-09: an override is a halt a person already cleared, so it is surfaced
  // additively and never folded into `findings`, which would re-add the false
  // halt for the one case somebody already decided.
  const dir = fixture(t, { auto_close: true });
  const cleared = { ...V377_HIGH, overridden: true };
  delete cleared.fix_commit;
  const r = gateOn(dir, JSON.stringify({ findings: [cleared] }));
  assert.equal(r.action, 'proceed', r.reason);
  assert.deepEqual(r.findings, []);
  assert.equal(r.overridden.length, 1);
  assert.equal(r.overridden[0].line, 460);
  assert.equal(r.overridden[0].overridden, true);

  // D-05: `fix_commit` WINS. One entry carrying both markers is FIXED - it does
  // not halt and it is not an unfixed override, so it appears nowhere in the
  // surfacing. Leaving that to filter order is how one entry becomes a
  // permanent unfixed override at every close.
  const both = gateOn(dir,
    JSON.stringify({ findings: [{ ...V377_HIGH, overridden: true }] }));
  assert.equal(both.action, 'proceed', both.reason);
  assert.deepEqual(both.overridden, []);
  assert.deepEqual(both.findings, []);
});

// --- the config warnings both subcommands carry -----------------------------

/** A user-global layer holding raw TEXT, so a truncated body can be written
 *  verbatim and the merge reports the parse failure. */
function globalText(t, text) {
  const file = join(tmp(t, 'cad-lc-torn-'), 'g.json');
  writeFileSync(file, text);
  return file;
}

test('warnings[] rides BOTH land-cleanup envelopes, empty and torn', (t) => {
  // Pins the emission itself: stripping `, warnings })` off either emit fails
  // here. The gate arm is the sharper one - a torn layer reads auto_close as
  // absent, which is `false`, which is the arm that does NOT halt on a surviving
  // blocker, so the caller has to be able to tell "no chain is running" from
  // "the file that says so did not parse".
  const dir = fixture(t, { base_branch: 'main', auto_close: true });
  const cleanCleanup = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true']);
  assert.deepEqual(cleanCleanup.warnings, [], 'present as an empty array, not omitted');
  const cleanGate = seam(['gate', '--dir', dir], '{"findings":[{"ruling":"survived","severity":"blocker"}]}');
  assert.deepEqual(cleanGate.warnings, []);

  const torn = globalText(t, '{"git":{"auto_close":true}');
  const tornCleanup = seam(['cleanup', '--dir', dir, '--branch', 'cadence/v1.1.0-rc.2', '--merged', 'true'], '', torn);
  assert.equal(tornCleanup.ok, true, 'advisory seam: a torn layer never blocks the advice');
  assert.match(tornCleanup.warnings[0], /failed to parse/);
  const tornGate = seam(['gate', '--dir', dir], '{"findings":[{"ruling":"survived","severity":"blocker"}]}', torn);
  assert.equal(tornGate.ok, true);
  assert.match(tornGate.warnings[0], /failed to parse/);
});

test('unknown subcommand: usage, ok false', () => {
  const r = seam(['frobnicate']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
});

// --- --dir refuses rather than advising about the process cwd (D-01) --------

/** Run the seam raw, keeping the JSON line AND the exit status: a refusal's
 * whole contract is ok:false mirrored into exit 1 (lib/seam-io.mjs). */
function seamStatus(args, stdin = '') {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  const r = spawnSync('node', [SEAM, ...args], { encoding: 'utf8', env, input: stdin });
  return { json: JSON.parse(r.stdout), status: r.status };
}

// Advisory, and in scope for the same reason as git-branch: cad-land ACTS on
// this advice, so advice about a tree the caller never named is not harmless.
// `gate` is the interesting arm - it reads findings from stdin, and the refusal
// must still be exactly one JSON line and exit 1 whatever stdin carries,
// because the throw happens while the argument is built.
for (const [sub, rest, stdinLabel, stdin] of [
  ['cleanup', ['--branch', 'cadence/v1.1.0-rc.2'], 'no stdin', ''],
  ['gate', [], 'a blocking findings payload on stdin',
    '{"findings":[{"ruling":"survived","severity":"high","trigger":"risk_surface"}]}'],
  ['gate', [], 'unparseable stdin', 'not json at all']]) {
  for (const [label, dirArgs] of [['an EMPTY', ['--dir', '']], ['a VALUELESS', ['--dir']]]) {
    test(`${sub}: ${label} --dir refuses by name, exit 1 - ${stdinLabel}`, () => {
      const { json, status } = seamStatus([sub, ...dirArgs, ...rest], stdin);
      assert.equal(json.ok, false);
      // The e.seam catch arm, not the generic one: the thrown refusal object
      // carries no `message`, so without it this reads internal/"[object Object]".
      assert.equal(json.reason, 'missing-flag-value', JSON.stringify(json));
      assert.equal(json.detail, '--dir');
      assert.equal(status, 1);
      assert.equal(json.action, undefined, 'no advice rides a refusal');
    });
  }
}
