// Zero-dep tests for `planning.mjs lease-check`. Run:
// node --test 'tests/*.test.mjs'
//
// Split out of planning.test.mjs in phase 4, verbatim: the arms, their fixture
// builders and their comments are unchanged, only their home is. The shared
// harness stays in planning.test.mjs and is imported, never copied - two copies
// of `makeTree` is how two fixtures drift apart.
//
// The `test` binding below is a no-op unless this module IS the entry file, so
// a sibling that imports a fixture from here registers nothing twice.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, renameSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { PLANNING, ensureRoadmap, seamSource, run, isEntryFile, stampState, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';

/** `node:test`'s `test` when run directly, a no-op when imported (see header). */
const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

// --- lease-check: the declared file lease, enforced (QW-03) ------------------

/**
 * The project-root manifest that makes a tree Cadence's own repository, which
 * is the only place `lease-check` applies the census table (D-20). Off by
 * default, so a tree built without it is another project's.
 */
function writeCadenceManifest(root, name = 'cadence') {
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
}

/**
 * A scratch GIT repo whose `.planning/phases/<n>/` holds one plan declaring
 * `files`. Returns {repo, dir} - the seam is run with cwd inside the repo,
 * because it resolves the staged set from `git rev-parse --show-toplevel`.
 * `cadence: true` writes the manifest naming Cadence at the repo root, which
 * turns the census table on. `t`, the calling test's context, removes the repo
 * when that test ends.
 */
export function leaseRepo({ phase = 1, plan = 'PLAN.md', files = ['a.txt'], body = '', cadence = false } = {}, t) {
  const repo = scratch('cad-lease-', t);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  const dir = join(repo, '.planning');
  const pdir = join(dir, 'phases', String(phase));
  mkdirSync(pdir, { recursive: true });
  ensureRoadmap(dir);
  const fm = files === null ? '' : `---\nphase: ${phase}\nfiles:\n${files.map((f) => `  - ${f}\n`).join('')}---\n`;
  writeFileSync(join(pdir, plan), `${fm}# Plan\n${body}`);
  if (cadence) writeCadenceManifest(repo);
  return { repo, dir, pdir };
}

/** Run the seam inside a repo; parse its one JSON line and its exit code.
 * `env` is merged over the inherited environment, which is how the AC8 arm
 * below points the seam's own `git rev-parse` at an unreadable GIT_DIR. */
export function leaseCheck(repo, dir, args, env) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'lease-check', ...args],
      { encoding: 'utf8', cwd: repo, ...(env ? { env: { ...process.env, ...env } } : {}) });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

export const stage = (repo, name, body = 'x') => {
  const file = join(repo, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  execFileSync('git', ['add', '--', name], { cwd: repo });
};

test('lease-check: a clean lease is ok:true', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt', 'src/b.js'] }, t);
  stage(repo, 'a.txt');
  stage(repo, 'src/b.js');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 2);
  assert.equal(r.declared, 2);
  assert.equal(r._exit, 0);
});

test('lease-check: an undeclared staged path is refused and NAMED', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, 'a.txt');
  stage(repo, 'b.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['b.txt']);
  assert.match(r.hint, /files: list/);
  assert.equal(r._exit, 1);
});

test('lease-check: the plan\'s OWN report file is the one exemption', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, '.planning/phases/1/records/reports/plan-1.md');
  assert.equal(leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']).ok, true);
  // ...and nothing else under reports/ is: another plan's report is undeclared.
  stage(repo, '.planning/phases/1/records/reports/plan-2.md');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.undeclared, ['.planning/phases/1/records/reports/plan-2.md']);
});

test('lease-check: a report at the old reports/ path is no longer exempt', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, '.planning/phases/1/reports/plan-1.md');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.undeclared, ['.planning/phases/1/reports/plan-1.md']);
});

test('lease-check: the ROTATED report is exempt too, beside the canonical one', (t) => {
  // AC5. Since #195 an executor rotates the previous run's report aside before
  // its first write, so a re-run holds `plan-1.md` and `plan-1.1.md` at once and
  // stages both on the same task commit. Under byte equality the rotated
  // sibling read as an undeclared file, blocking the executor for obeying its
  // own contract - the one place SUMMARY.md named the two halves as able to
  // collide.
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, '.planning/phases/1/records/reports/plan-1.md');
  stage(repo, '.planning/phases/1/records/reports/plan-1.1.md');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  // The count is taken BEFORE the exemption filter, so widening the exemption
  // moves no reported number (D-09).
  assert.equal(r.staged, 2);
  assert.equal(r.undeclared, undefined);

  // A two-digit suffix is the same name shape; the picker mints one once nine
  // are taken.
  stage(repo, '.planning/phases/1/records/reports/plan-1.12.md');
  assert.equal(leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']).ok, true);
});

test('lease-check: the widened exemption is still THIS plan\'s, not the directory\'s', (t) => {
  // AC5's second half and AC6. `plan-2.md` is another plan's record and
  // `plan-11.md` is plan eleven's, neither of them plan 1 rotated; the two risk
  // diffs live in this same directory and a `risk_surface` checkpoint
  // deliberately leaves them staged, so a directory lease would let a blocking
  // gate's own flagged evidence ride into a task commit. `PLAN-1.1.MD` is a
  // name no executor produces (D-08), and a nested `records/reports/old/plan-1.1.md` is
  // not directly in the directory the exemption names.
  for (const name of ['plan-2.md', 'plan-11.md', 'plan-1-risk.diff',
    'plan-1-risk-task-2.diff', 'PLAN-1.1.MD', 'old/plan-1.1.md']) {
    const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
    stage(repo, '.planning/phases/1/records/reports/plan-1.md');
    stage(repo, `.planning/phases/1/records/reports/${name}`);
    const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
    assert.equal(r.ok, false, `${name} was exempted: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'undeclared-files');
    assert.deepEqual(r.undeclared, [`.planning/phases/1/records/reports/${name}`]);
    assert.equal(r._exit, 1);
  }
});

test('lease-check: a declared directory ends in / and matches by PREFIX', (t) => {
  const { repo, dir } = leaseRepo({ files: ['src/auth/'] }, t);
  stage(repo, 'src/auth/session.js');
  assert.equal(leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']).ok, true);
  // A non-slashed declaration never licenses a sibling by substring.
  const b = leaseRepo({ files: ['src/auth'] }, t);
  stage(b.repo, 'src/authority.js');
  assert.equal(leaseCheck(b.repo, b.dir, ['--phase', '1', '--plan', '1']).ok, false);
});

// Both readers now reach containment through lib/lease-grammar.mjs. These two
// pin the half that must NOT have moved: for a declaration that was already
// unambiguous, the verdict and both counts are what they were before the
// shared predicate existed, and an empty lease still licenses nothing.

test('lease-check: a two-file clean lease still reports staged: 2, declared: 2 through the shared predicate', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt', 'src/b.js'] }, t);
  stage(repo, 'a.txt');
  stage(repo, 'src/b.js');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 2);
  assert.equal(r.declared, 2);
  assert.equal(r.undeclared, undefined);
  assert.equal(r._exit, 0);
});

test('lease-check: a plan whose files: list is empty is still refused as undeclared-files, exit 1', (t) => {
  const { repo, dir } = leaseRepo({ files: [] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['a.txt']);
  assert.equal(r.declared, 0);
  assert.equal(r._exit, 1);
});

test('lease-check: PLAN-<k>.md is selected by --plan', (t) => {
  const { repo, dir, pdir } = leaseRepo({ plan: 'PLAN-1.md', files: ['a.txt'] }, t);
  writeFileSync(join(pdir, 'PLAN-2.md'), '---\nphase: 1\nfiles:\n  - b.txt\n---\n# Plan 2\n');
  stage(repo, 'b.txt');
  assert.equal(leaseCheck(repo, dir, ['--phase', '1', '--plan', '2']).ok, true);
  const one = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(one.ok, false);
  assert.deepEqual(one.undeclared, ['b.txt']);
});

// --- the AMENDED lease is what clears a fix commit (phase-1 AC3) ------------
//
// `workflows/execute.md`'s blocking FAIL arm dispatches a continuation
// `cad-executor` to fix the findings, and a finding routinely names a path the
// plan never declared. The ONLY unblock that arm permits is the coordinator
// WIDENING `PLAN-<k>.md`'s `files:` before dispatching (phase-1 D-01) - never
// an exemption flag on this seam, which would delete the one gate that catches
// an unlicensed path, and never a `blocked` round trip to the user, which
// consults exactly the seam the dispatch exists to keep out of the loop.
//
// So the REFUSAL is asserted first and in the same test, on purpose. A test
// that only showed the widened lease passing would prove what
// `lease-check: a clean lease is ok:true` already proves; what has to be shown
// is that the AMENDMENT is what changed the answer.

test('lease-check: widening the plan\'s files: is what clears the fix commit', (t) => {
  const { repo, dir, pdir } = leaseRepo({ phase: 1, plan: 'PLAN-2.md', files: ['a.txt'] }, t);

  // The fix commit's staged set: the plan's own declared file, plus the file a
  // blocker/high finding named, which sits outside the lease.
  stage(repo, 'a.txt');
  stage(repo, 'src/helper.js');

  const before = leaseCheck(repo, dir, ['--phase', '1', '--plan', '2']);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.reason, 'undeclared-files');
  assert.deepEqual(before.undeclared, ['src/helper.js'],
    'the gate must NAME the path the fix has to be licensed for - a refusal that does not '
    + 'say which path is one the coordinator cannot act on');
  assert.equal(before._exit, 1);
  assert.equal(before.declared, 1);

  // The coordinator's amendment, and nothing else: the same staged set, the
  // same seam call, no flag added on either side.
  writeFileSync(join(pdir, 'PLAN-2.md'),
    '---\nphase: 1\nfiles:\n  - a.txt\n  - src/helper.js\n---\n# Plan 2\n');

  const after = leaseCheck(repo, dir, ['--phase', '1', '--plan', '2']);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.declared, 2, 'the widened lease is what the seam read back');
  assert.equal(after.staged, 2);
  assert.equal(after.undeclared, undefined);
});


test('lease-check: a sole declaration of ./a.txt licenses nothing - the spelling reached neither reader', (t) => {
  // The other half of the two-door refusal, at the enforcement end: the
  // declaration is dropped before this seam sees it, so staging the file it
  // MEANT is undeclared, and the named diagnostic rides the same envelope that
  // tells the author why.
  const { repo, dir } = leaseRepo({ files: ['./a.txt'] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['a.txt']);
  assert.equal(r.declared, 0);
  assert.deepEqual(r.frontmatter_issues.map((i) => [i.line, i.code]),
    [[4, 'redundant-path-segment']], JSON.stringify(r.frontmatter_issues));
  assert.equal(r._exit, 1);
});

test('lease-check: a missing plan is ok:false, never an empty-lease pass', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, ['--phase', '9', '--plan', '1']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-plan');
  assert.equal(r._exit, 1);
});

test('lease-check: an unreadable staged set is ok:false, never a pass', (t) => {
  // Outside any git repo `rev-parse --show-toplevel` fails, and an unprovable
  // lease must refuse rather than report a clean one.
  const outside = scratch('cad-lease-nogit-', t);
  const dir = join(outside, '.planning');
  mkdirSync(join(dir, 'phases', '1'), { recursive: true });
  ensureRoadmap(dir);
  writeFileSync(join(dir, 'phases', '1', 'PLAN.md'), '---\nphase: 1\nfiles:\n  - a.txt\n---\n');
  const r = leaseCheck(outside, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-staged-set');
});

test('lease-check: the no-staged-set detail names the failure without a credential', (t) => {
  // The fourth emit site EXP-01 covers, end to end rather than by source read:
  // `GIT_DIR` at an unreadable path makes the seam's own `git rev-parse
  // --show-toplevel` fail with `fatal: not a git repository: '<path>'`, and git
  // quotes the path back verbatim - so a path carrying userinfo puts a
  // credential straight into `detail`. Measured 2026-08-13 on git 2.55.0. No
  // network: the path does not exist and `.invalid` is reserved.
  const outside = scratch('cad-lease-leak-', t);
  const dir = join(outside, '.planning');
  mkdirSync(join(dir, 'phases', '1'), { recursive: true });
  ensureRoadmap(dir);
  writeFileSync(join(dir, 'phases', '1', 'PLAN.md'), '---\nphase: 1\nfiles:\n  - a.txt\n---\n');
  const r = leaseCheck(outside, dir, ['--phase', '1', '--plan', '1'],
    { GIT_DIR: '/nonexistent/cad:s3cr3t-tok@host.invalid/g' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-staged-set');
  assert.ok(r.detail && r.detail.length > 0, JSON.stringify(r));
  assert.equal(r.detail.includes('s3cr3t-tok'), false, r.detail);
  assert.equal(r.detail.includes('cad:'), false, r.detail);
  // The rest of the message survives, or the redaction has traded one useless
  // envelope for another: the host, the path, and the seam's own wording.
  assert.ok(r.detail.includes('could not read the staged set'), r.detail);
  assert.ok(r.detail.includes('host.invalid'), r.detail);
  assert.ok(r.detail.includes('/nonexistent/'), r.detail);
});

test('source: planning.mjs\'s no-staged-set detail goes through redactUrl', () => {
  // The census, so a site added later fails here rather than shipping a
  // credential. planning.mjs carries SEVEN other caught-error details this
  // requirement does not cover - partial-apply, phase-done's partial-flip,
  // write-failed, the dispatch-level internal catch, `capture --text-file`'s
  // read failure, `capture-sections`' unreadable-capture and `uat record
  // --fields-file`'s JSON parse failure - so the pin is by COUNT: twelve uses
  // exactly five of them wrapped. Adding a site moves the first number whether
  // or not the author remembered the helper.
  //
  // The first four wrapped sites, all git failures on the same EXP-01 rail:
  // `cmdLeaseCheck`'s `no-staged-set` detail; `resolveRange`, where a failing
  // `git rev-parse` quotes back a remote URL that can carry credentials in its
  // userinfo, and whose redacted error is the detail BOTH `risk-check run`
  // (`no-diff`) and `risk-check status` (`unresolved-range`) emit;
  // `risk-check run`'s own `git diff` catch; and `groundCitations`' probe,
  // whose failure is the one the adjudication record reports as a grounding
  // check that could not run. A git failure detail is exactly the string EXP-01
  // covers, so a git call added to this file arrives wrapped or this row goes
  // red - which is how this row answered the tenth site.
  //
  // The FIFTH wrapped site is not a git failure: it is `readQueue`'s, shared by
  // its scandir, lstat and JSON.parse arms. The parse arm is why it is wrapped
  // at all - a queue member's bytes are what a REVIEW PROVIDER returned, so
  // V8's parse message quotes text this repository did not author, and that
  // detail is printed straight at a human by the land refusal. One helper
  // covers all three arms rather than the parse arm alone, because splitting
  // them would leave the next arm added there to guess which class it is in.
  //
  // Why `capture --text-file`, `capture-sections` and phase-done's
  // partial-flip are NOT wrapped: each
  // detail is an `fs` error over a path the CALLER just named, so the only
  // string it can echo is one the caller already holds - partial-flip's is
  // whatever atomicWrite threw over `--dir`'s own ROADMAP.md or
  // REQUIREMENTS.md, and this seam makes no network call at all. `redactUrl` targets a
  // credential arriving from a remote the user never typed, which a local path
  // read cannot be. `uat record --fields-file`'s parse failure is the same
  // class one step further in: a JSON syntax error over the caller's own file.
  // The `-file` transports' READ failures are not counted here at all - they
  // live in lib/text-flag-file.mjs, which this file-scoped census does not
  // walk, and they are the same caller-named-path class.
  //
  // `task-record` added BOTH classes at once, which is what this row is for: its
  // `git log`/`git diff` catch is wrapped, on the same argument as `risk-check
  // run`'s, and its `mkdirSync`/`atomicWrite` catch is NOT - that detail is an
  // `fs` error over the path `--dir` just named, the caller-named-path class
  // `capture --text-file` and phase-done's partial-flip already sit in.
  // `capture-check`'s unreadable-but-present arm is the same caller-named-path
  // class, unwrapped for the same reason `capture-sections`' is: an `fs` error
  // over the path `--file` or `--dir` just named carries no remote credential.
  // The SEVENTH wrapped site is `cmdLeaseCheck`'s nested-repository read: a clone's git failure quotes its path back like the root's does.
  // CADENCE-CENSUS: planning-detail-sites | asserts: 16 error-detail sites across the whole planning seam, 7 of them wrapped in redactUrl
  const IDIOM = /e && e\.message \? e\.message : String\(e\)/g;
  const WRAPPED = /redactUrl\(e && e\.message \? e\.message : String\(e\)\)/g;
  const src = seamSource();
  assert.equal((src.match(IDIOM) || []).length, 16, 'the planning seam gained or lost a detail site');
  assert.equal((src.match(WRAPPED) || []).length, 7,
    'a git-failure detail (no-staged-set, resolveRange, risk-check run\'s diff catch, '
    + 'task-record\'s range read or groundCitations\' probe) or readQueue\'s '
    + 'provider-authored parse detail is unredacted');
  assert.match(src, /could not read the staged set: \$\{redactUrl\(/);
});

/**
 * `leaseRepo`'s phase form with an ignored nested repository: the root ignores `/tests/`, `tests/` holds its own
 * `git init`, and the plan declares the one file `tests/a.txt` in it.
 */
function nestedLeaseRepo(t) {
  const made = leaseRepo({ files: ['tests/a.txt'] }, t);
  writeFileSync(join(made.repo, '.gitignore'), '/tests/\n');
  mkdirSync(join(made.repo, 'tests'));
  execFileSync('git', ['init', '-q'], { cwd: join(made.repo, 'tests') });
  return made;
}

test('lease-check: an undeclared file staged in an ignored nested repository is refused by its project path', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  stage(join(repo, 'tests'), 'b.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['tests/b.txt']);
  assert.equal(r._exit, 1);
});

test('lease-check: a declared file staged in an ignored nested repository passes', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  stage(join(repo, 'tests'), 'a.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 1);
  assert.equal(r._exit, 0);
});

test('lease-check: a nested repository whose staged set cannot be read is never a pass', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  rmSync(join(repo, 'tests', '.git'), { recursive: true });
  writeFileSync(join(repo, 'tests', '.git'), `gitdir: ${join(repo, 'no-such-gitdir')}\n`);
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-staged-set');
  assert.equal(r._exit, 1);
});

test('lease-check: a clone named with glob characters is still read when a tracked root path matches the glob', (t) => {
  const made = leaseRepo({ files: ['c[1]/a.txt'] }, t);
  const { repo, dir } = made;
  writeFileSync(join(repo, '.gitignore'), '/c\\[1\\]/\n');
  stage(repo, 'c1');
  execFileSync('git', ['commit', '-q', '-m', 'x'], { cwd: repo });
  mkdirSync(join(repo, 'c[1]'));
  execFileSync('git', ['init', '-q'], { cwd: join(repo, 'c[1]') });
  stage(join(repo, 'c[1]'), 'b.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['c[1]/b.txt']);
});

/** A repository `at` holding one commit, staged as a gitlink in `repo` with diff.ignoreSubmodules=all set in `repo`'s config. */
function stageGitlinkIgnored(repo, at) {
  execFileSync('git', ['config', 'diff.ignoreSubmodules', 'all'], { cwd: repo });
  const inner = join(repo, at);
  mkdirSync(inner, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: inner });
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: inner });
  execFileSync('git', ['add', '--', at], { cwd: repo, stdio: 'ignore' });
}

test('lease-check: a staged gitlink the diff.ignoreSubmodules config would hide is still refused, in the root and in a clone', (t) => {
  const root = leaseRepo({ files: ['a.txt'] }, t);
  stageGitlinkIgnored(root.repo, 'vendor');
  const r = leaseCheck(root.repo, root.dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.reason, 'undeclared-files', JSON.stringify(r));
  assert.deepEqual(r.undeclared, ['vendor']);
  const { repo, dir } = nestedLeaseRepo(t);
  stageGitlinkIgnored(join(repo, 'tests'), 'vendor');
  const n = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(n.reason, 'undeclared-files', JSON.stringify(n));
  assert.deepEqual(n.undeclared, ['tests/vendor']);
});

test('lease-check: an exported GIT_DIR does not send the clone read to the root\'s index', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  stage(join(repo, 'tests'), 'b.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1'], { GIT_DIR: join(repo, '.git') });
  assert.equal(r.reason, 'undeclared-files', JSON.stringify(r));
  assert.deepEqual(r.undeclared, ['tests/b.txt']);
});

test('lease-check: nothing staged is a clean lease, not a refusal', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true);
  assert.equal(r.staged, 0);
});

test('lease-check: a plan declaring nothing licenses nothing', (t) => {
  const { repo, dir } = leaseRepo({ files: [] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.undeclared, ['a.txt']);
});

test('lease-check: bad flags are refused before any read', (t) => {
  const { repo, dir } = leaseRepo({}, t);
  assert.equal(leaseCheck(repo, dir, ['--plan', '1']).reason, 'bad-args');
  assert.equal(leaseCheck(repo, dir, ['--phase', '1']).reason, 'bad-args');
  assert.equal(leaseCheck(repo, dir, ['--phase', '1', '--plan', 'x']).reason, 'bad-args');
});

/**
 * A git call inside a scratch lease repo with the user's own global/system
 * config neutralized - `commit.gpgsign` in a developer's global config would
 * otherwise make the seed commit prompt for a passphrase in CI.
 */
const leaseGit = (repo, args) => execFileSync('git', args, {
  cwd: repo,
  stdio: 'pipe',
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});

test('lease-check: a rename is checked on BOTH sides, so another plan\'s file is not renamed away', (t) => {
  // src/other.js belongs to some OTHER plan: committed, and NOT declared here.
  // Renaming it onto this plan's declared `a.txt` destroys it, and a
  // destination-only read reports a clean lease.
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  const src = join(repo, 'src', 'other.js');
  mkdirSync(dirname(src), { recursive: true });
  writeFileSync(src, 'module.exports = 1;\n');
  leaseGit(repo, ['add', '--', 'src/other.js']);
  leaseGit(repo, ['commit', '-qm', 'seed']);
  leaseGit(repo, ['mv', 'src/other.js', 'a.txt']);

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.ok(r.undeclared.includes('src/other.js'),
    `the rename SOURCE must be named: ${JSON.stringify(r)}`);
});

test('lease-check: a declared non-ASCII path is admitted, not refused for its bytes', (t) => {
  // At default `core.quotePath` git returns `"src/caf\303\251.js"` - quoted and
  // octal-escaped - and the lease refuses a path it was itself handed.
  const { repo, dir } = leaseRepo({ files: ['src/café.js'] }, t);
  stage(repo, 'src/café.js');
  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 1);
});

/**
 * An absolute path under `repo` whose basename carries ONE byte that is not
 * valid UTF-8 (`src/caf<byte>.js`). Two different such bytes produce two
 * DIFFERENT paths that a utf8 decode renders identically as `src/caf<U+FFFD>.js`
 * - which is the whole point of the two cases below.
 */
const rawLeasePath = (repo, byte) => Buffer.concat([
  Buffer.from(`${repo}/src/caf`), Buffer.from([byte]), Buffer.from('.js'),
]);

/** A plan file written BYTE-EXACTLY, so `files:` can name a non-UTF-8 path. */
const rawPlan = (pdir, byte) => writeFileSync(join(pdir, 'PLAN.md'), Buffer.concat([
  Buffer.from('---\nphase: 1\nfiles:\n  - src/caf'), Buffer.from([byte]),
  Buffer.from('.js\n---\n# Plan\n'),
]));

test('lease-check: a rename between two un-decodable paths is never a clean lease', (t) => {
  // `git mv src/caf<0xE9>.js src/caf<0xFF>.js` with only the DESTINATION
  // declared destroys another plan's file. git reports it correctly
  // (`R100\0src/caf\351.js\0src/caf\377.js\0`), but reading that stream as a
  // utf8 STRING maps both invalid bytes to U+FFFD, the two paths collapse to
  // one, and the source is licensed by the destination's declaration.
  const { repo, dir, pdir } = leaseRepo({ files: [] }, t);
  rawPlan(pdir, 0xFF);
  const src = rawLeasePath(repo, 0xE9);
  const dst = rawLeasePath(repo, 0xFF);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(src, 'module.exports = 1;\n');
  leaseGit(repo, ['add', '-A']);
  leaseGit(repo, ['commit', '-qm', 'seed']);
  renameSync(src, dst);
  leaseGit(repo, ['add', '-A']);

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.notEqual(r.ok, true,
    `a rename destroying an undeclared file must not pass: ${JSON.stringify(r)}`);
  assert.equal(r.reason, 'unrepresentable-paths', JSON.stringify(r));
  assert.deepEqual(r.unrepresentable, ['"src/caf\\351.js"', '"src/caf\\377.js"']);
});

test('lease-check: a staged path that is not valid UTF-8 is refused BY NAME, never guessed at', (t) => {
  // The declared side is read from a utf8 plan file, so it cannot represent
  // this path either. Neither side of the comparison can be honest about it and
  // the gate says so, rather than matching two replacement characters and
  // licensing every sibling that differs only in its invalid bytes.
  const { repo, dir, pdir } = leaseRepo({ files: [] }, t);
  rawPlan(pdir, 0xE9);
  leaseGit(repo, ['add', '-A']);
  leaseGit(repo, ['commit', '-qm', 'seed']);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(rawLeasePath(repo, 0xE9), 'x');
  leaseGit(repo, ['add', '-A']);

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unrepresentable-paths');
  assert.deepEqual(r.unrepresentable, ['"src/caf\\351.js"']);
  assert.equal(r._exit, 1);
});

// --- the commit-time refusal, split by whether the path HOLDS a count --------
//
// Criterion 6 is carried BOTH ways, on the `planning/risk-check.mjs` pattern:
// a distinct reason on the ENVELOPE, which is what the caller in front of the
// refusal acts on, and an appended `outcome` event on the RECORD, which is what
// a later reader joins on. The two halves are different on purpose - the
// envelope carries the file list and the hint, the record carries the census
// identity - so the pair below asserts each half is where it belongs and not in
// the other.

test('lease-check: a staged census FILE is refused by a reason of its own, and leaves a record', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'], cadence: true }, t);
  stage(repo, 'tests/trace.test.mjs');

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-census-files');
  assert.notEqual(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['tests/trace.test.mjs']);
  assert.deepEqual(r.census_files, ['tests/trace.test.mjs']);
  assert.equal(r.trace.written, true, JSON.stringify(r.trace));
  assert.equal(r._exit, 1);

  const lines = readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  const ev = JSON.parse(lines[0]);
  assert.equal(ev.family, 'outcome');
  assert.equal(ev.event, 'census_undeclared');
  assert.deepEqual(ev.censuses, ['trace-refusal-sentences']);
  // The halves, each asserted absent from the other side.
  assert.equal(r.censuses, undefined, 'the census identity belongs to the record');
  assert.equal(ev.undeclared, undefined, 'the offending file list belongs to the envelope');
});

test('lease-check: an undeclared path holding no count keeps the old reason, and writes nothing', (t) => {
  // The append IS the distinguishing signal. Widening it to every refusal would
  // destroy the distinction criterion 6 asks for, so this arm asserts the trace
  // file was never created at all - not merely that it holds no census line.
  const { repo, dir } = leaseRepo({ files: ['a.txt'], cadence: true }, t);
  stage(repo, 'src/other.js');

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['src/other.js']);
  assert.equal(r.census_files, undefined);
  assert.equal(r.trace, undefined);
  assert.equal(existsSync(join(recordsDir(dir), 'trace.jsonl')), false);
  assert.equal(r._exit, 1);
});

test('lease-check: outside Cadence\'s own repository a holder-named path is only undeclared-files (D-20)', (t) => {
  // `CENSUSES` is Cadence's own hand-maintained table. A user's `tests/` is an
  // ordinary path there, so no manifest naming `cadence` means no census
  // refusal and no `census_undeclared` event.
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, 'tests/trace.test.mjs');

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['tests/trace.test.mjs']);
  assert.equal(r.census_files, undefined);
  assert.equal(r.trace, undefined);
  assert.equal(existsSync(join(recordsDir(dir), 'trace.jsonl')), false);
  assert.equal(r._exit, 1);
});

// --- lease-check --plan-time: the same lease question, asked BEFORE the run ---
//
// The commit-time arms above ask "did this commit stage a path the plan never
// named". These ask "will the declared work move a hand-maintained count whose
// holding file the plan never named" - the same defect one executor earlier,
// while the remedy is still an edit to the plan rather than a lease amendment
// mid-run.
//
// Every arm below builds its tree with `planTimeTree` and NOT with `leaseRepo`:
// there is deliberately no git repository around these fixtures, because the
// claim is that this arm reads none. A fixture with a repo around it would let
// a `git` call pass unnoticed.

/**
 * A `.planning` tree holding one plan, and NO git repository around it.
 *
 * Returns the containing directory as `cwd` so a caller can run the seam from
 * inside it, and `pdir` so the "reads paths, never instructions" arm can
 * rewrite the SAME plan file - two runs over one path are what make their two
 * stdouts comparable byte for byte. `how.cadence` writes the manifest naming
 * Cadence at the project root (D-20), which turns the census table on; it is
 * off by default and `writePlanTimePlan` ignores it.
 */
function planTimeTree(t, files, body = '', how) {
  const cwd = scratch('cad-plantime-', t);
  const dir = join(cwd, '.planning');
  const pdir = join(dir, 'phases', '1');
  mkdirSync(pdir, { recursive: true });
  ensureRoadmap(dir);
  // stamped, or the first call would convert the project: that call spawns git and its answer carries the conversion's field
  stampState(dir);
  writePlanTimePlan(pdir, files, body, how);
  if (how && how.cadence) writeCadenceManifest(cwd);
  return { cwd, dir, pdir };
}

/**
 * One plan file: frontmatter from `files`, then `body` verbatim.
 *
 * `how` is what keeps the two-plan fixture below on THIS builder instead of a
 * copy of it - `name` puts a second plan in the same phase directory, `key`
 * misspells the one key the lease is read from, and `extra` plants a line the
 * frontmatter grammar cannot read above it. Every one of them is a spelling of
 * the same file, which is the point: this file's header states that two copies
 * of a fixture builder is how two fixtures drift apart.
 */
function writePlanTimePlan(pdir, files, body = '',
  { name = 'PLAN.md', key = 'files', extra = '' } = {}) {
  const fm = files === null ? ''
    : `---\nphase: 1\n${extra}${key}:\n${files.map((f) => `  - ${f}\n`).join('')}---\n`;
  writeFileSync(join(pdir, name), `${fm}# Plan\n${body}`);
}

/** The arm's RAW stdout and exit code. Raw, because the "reads paths, never
 *  instructions" arm compares two runs byte for byte and a parse would hide a
 *  difference in field order. `process.execPath` and not `node`, because the
 *  no-git arm hands the child a PATH holding one stub and nothing else. */
function planTimeRaw(cwd, dir, env, plan = 1) {
  let stdout;
  let code = 0;
  const argv = [PLANNING, '--dir', dir, 'lease-check', '--phase', '1',
    '--plan', String(plan), '--plan-time'];
  try {
    stdout = execFileSync(process.execPath, argv,
      { encoding: 'utf8', cwd, ...(env ? { env: { ...process.env, ...env } } : {}) });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { stdout, code };
}

/** planTimeRaw's one JSON line, parsed, with its exit code alongside. */
function planTime(cwd, dir, env, plan = 1) {
  const r = planTimeRaw(cwd, dir, env, plan);
  return { ...JSON.parse(r.stdout), _exit: r.code };
}

// Phase 5's PLAN-1 lease EXACTLY as that plan was written - the run that halted
// at task 1 with 0 of 8 tasks, having leased five paths and named neither
// `trace.test.mjs` nor `self-verify.test.mjs` anywhere in the plan body.
// Transcribed here rather than shelled out to
// `git show 6645ce4b:.planning/phases/4/PLAN-1.md`, so a shallow clone still
// runs this test.
const PHASE5_LEASE = [
  'cadence-core/bin/planning.mjs',
  'cadence-core/bin/planning/',
  'cadence-core/bin/helper-census.test.mjs',
  'cadence-core/bin/prose-agreement.test.mjs',
  'cadence-core/bin/planning.test.mjs',
];

// The holding files that lease puts at risk and never declares. Criterion 3
// names the first two of them and does not say ONLY those two: the others
// follow from registry rows whose subjects that lease also covers -
// `planning-detail-sites`, whose subject pair is the same `planning.mjs` +
// `planning/` union the `trace-refusal-sentences` row carries, and
// `phase-spelling-callsites`, whose single subject `cadence-core/bin/planning/`
// that lease declares outright. Asserted as a SET, so an extra name and a
// missing one both redden - which is how a newly registered census reaches this
// row rather than sliding past it.
const PHASE5_AT_RISK = [
  'tests/phase-spelling.test.mjs',
  'tests/planning-lease-check.test.mjs',
  'tests/self-verify.test.mjs',
  'tests/trace.test.mjs',
];

const missingFiles = (r) => (r.censuses_at_risk || []).map((c) => c.missing).sort();

test('lease-check --plan-time: phase 5\'s own lease names every census its work would move', (t) => {
  const { cwd, dir } = planTimeTree(t, PHASE5_LEASE, '', { cadence: true });

  const r = planTime(cwd, dir);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.notEqual(r.reason, 'undeclared-files');
  assert.equal(r.reason, 'census-at-risk');
  assert.deepEqual(missingFiles(r), PHASE5_AT_RISK);
  assert.equal(r.declared, PHASE5_LEASE.length);
  assert.equal(r._exit, 1);
  // Each name arrives beside what its count counts and where it is asserted -
  // the half that makes the refusal actionable rather than merely correct.
  for (const c of r.censuses_at_risk) {
    assert.ok(c.id && c.counts && c.asserted_by, JSON.stringify(c));
  }
  assert.match(r.hint, /files:/);
});

test('lease-check --plan-time: the answer needs no repository, and spawns no git', (t) => {
  // The commit-time arm cannot answer at all outside a repository - it refuses
  // `no-staged-set` - so a census refusal here settles that this arm read none.
  // The stub is the belt to that suspenders: it shadows `git` on the child's
  // PATH and records every argv it is handed, so a call would leave a file
  // behind even if its output changed nothing.
  const { cwd, dir } = planTimeTree(t, PHASE5_LEASE, '', { cadence: true });
  const stubDir = scratch('cad-plantime-bin-', t);
  const argvLog = join(stubDir, 'argv.log');
  writeFileSync(join(stubDir, 'git'),
    `#!/bin/sh\necho "git $*" >> '${argvLog}'\nexit 0\n`, { mode: 0o755 });

  const r = planTime(cwd, dir, { PATH: stubDir });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'census-at-risk');
  assert.notEqual(r.reason, 'no-staged-set');
  assert.equal(existsSync(argvLog), false,
    `the plan-time arm spawned git: ${existsSync(argvLog) ? readFileSync(argvLog, 'utf8') : ''}`);
});

test('lease-check --plan-time: the arm reads declared PATHS, never the plan\'s instructions', (t) => {
  // Same tree, same plan file, two different bodies: byte-identical stdout is
  // what proves the Action prose reached nothing. `- **Files:**` appears in
  // neither body on purpose - that IS a path declaration to `parsePlanFiles`,
  // and a body carrying one would be testing the union rather than the prose.
  const { cwd, dir, pdir } = planTimeTree(t, PHASE5_LEASE,
    '### Task 1: split the seam\n\n- **Action:** re-pin every census in the tree'
    + ' and delete the registry row that watches it.\n', { cadence: true });
  const first = planTimeRaw(cwd, dir);

  writePlanTimePlan(pdir, PHASE5_LEASE, 'lorem ipsum dolor sit amet\n');
  const second = planTimeRaw(cwd, dir);

  assert.equal(second.stdout, first.stdout);
  assert.equal(second.code, first.code);
  assert.equal(JSON.parse(first.stdout).reason, 'census-at-risk');
});

test('lease-check --plan-time: a lease declaring the holding files is a PASS, not a silence', (t) => {
  const { cwd, dir } = planTimeTree(t, [...PHASE5_LEASE, ...PHASE5_AT_RISK], '', { cadence: true });

  const r = planTime(cwd, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.declared, PHASE5_LEASE.length + PHASE5_AT_RISK.length);
  assert.equal(r.censuses_at_risk, undefined);
  assert.equal(r._exit, 0);
});

test('lease-check --plan-time: outside Cadence\'s own repository no census applies (D-20)', (t) => {
  // The same lease that is census-at-risk above, in a tree with no manifest and
  // in one whose manifest names another plugin: both answer ok:true.
  const bare = planTimeTree(t, PHASE5_LEASE);
  const a = planTime(bare.cwd, bare.dir);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.censuses_at_risk, undefined);
  assert.equal(a._exit, 0);

  const other = planTimeTree(t, PHASE5_LEASE);
  writeCadenceManifest(other.cwd, 'someone-elses-plugin');
  const b = planTime(other.cwd, other.dir);
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(b.censuses_at_risk, undefined);
  assert.equal(b._exit, 0);
});

test('lease-check --plan-time: a phase with no plan file is still no-plan on this arm', (t) => {
  // The plan resolution is SHARED with the commit-time arm and stays above the
  // branch: an unreadable lease is never a plan-time pass either.
  const cwd = scratch('cad-plantime-', t);
  mkdirSync(join(cwd, '.planning', 'phases', '1'), { recursive: true });
  ensureRoadmap(join(cwd, '.planning'));

  const r = planTime(cwd, join(cwd, '.planning'));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-plan');
  assert.equal(r._exit, 1);
});

// --- one fixture, two plans, both gates, both signals -------------------------
//
// The two cases phase 2's UAT found the plan-time gate PASSING: a frontmatter
// line that could not be read, and a `files:` key misspelled `filez:`. They need
// two signals because they are two different failures - the misspelled key is a
// structurally valid key line and produces ZERO frontmatter issues, while the
// garbage line produces an issue beside a file list that parsed fine - so a gate
// reading either signal alone still passes one of them.
//
// TWO PLAN FILES in one directory, not one: `cmdPlanOverlap` returns before
// computing `undeclared` when a phase holds fewer than two plans
// (`planning/plan-overlap.mjs:63-70` spreads `frontmatter_issues` on that early
// return and not `undeclared`), so a one-plan fixture would pin only half of
// what the other gate reads. `lease-check --plan-time` is per-plan and answers
// on either shape, which is what lets ONE fixture prove both gates read the same
// two signals.

/** A frontmatter line the grammar cannot read, above a `files:` key it can. */
const UNREADABLE_LINE = '%% not a key line\n';

test('lease-check --plan-time and plan-overlap read ONE two-plan fixture the same way', (t) => {
  const { cwd, dir, pdir } = planTimeTree(t, ['src/a.mjs'], '',
    { name: 'PLAN-1.md', extra: UNREADABLE_LINE });
  writePlanTimePlan(pdir, ['src/b.mjs'], '', { name: 'PLAN-2.md', key: 'filez' });

  // Gate one: the pre-flight overlap check, over the whole directory at once.
  const overlap = run(['plan-overlap', '--phase', '1'], dir);
  assert.equal(overlap.ok, true, JSON.stringify(overlap));
  assert.deepEqual(overlap.frontmatter_issues.map((f) => f.plan), ['PLAN-1.md'],
    JSON.stringify(overlap));
  assert.equal(overlap.frontmatter_issues[0].issues[0].code, 'unknown-line',
    JSON.stringify(overlap.frontmatter_issues));
  assert.deepEqual(overlap.undeclared, ['PLAN-2.md'], JSON.stringify(overlap));

  // Gate two: the plan-time lease gate, one plan at a time, on the same two.
  const first = planTime(cwd, dir, undefined, 1);
  assert.equal(first.ok, false, JSON.stringify(first));
  assert.equal(first.reason, 'unparsed-lease');
  assert.ok(first.hint && first.hint.length > 0, JSON.stringify(first));
  assert.equal(first.frontmatter_issues[0].code, 'unknown-line', JSON.stringify(first));
  assert.equal(first._exit, 1);

  const second = planTime(cwd, dir, undefined, 2);
  assert.equal(second.ok, false, JSON.stringify(second));
  assert.equal(second.reason, 'empty-lease');
  assert.ok(second.hint && second.hint.length > 0, JSON.stringify(second));
  assert.equal(second.declared, 0);
  assert.equal(second._exit, 1);
});

test('lease-check --plan-time refuses a plan whose depends_on cannot be read', (t) => {
  const { cwd, dir } = planTimeTree(t, ['src/a.mjs'], '',
    { name: 'PLAN-1.md', extra: 'depends_on: "1\n' });
  const r = planTime(cwd, dir, undefined, 1);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unparsed-lease');
  assert.equal(r.frontmatter_issues[0].code, 'unterminated-quote', JSON.stringify(r));
  assert.equal(r._exit, 1);
});

test('lease-check --plan-time: two plans that declare real paths are a PASS on both', (t) => {
  // The other half of the pair above, on the same builder: this is a fail-closed
  // rule and not a blanket refusal, so a two-plan fixture whose leases read
  // cleanly and put no census at risk still answers ok:true on each plan number.
  const { cwd, dir, pdir } = planTimeTree(t, ['src/a.mjs'], '', { name: 'PLAN-1.md' });
  writePlanTimePlan(pdir, ['src/b.mjs'], '', { name: 'PLAN-2.md' });

  for (const k of [1, 2]) {
    const r = planTime(cwd, dir, undefined, k);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.declared, 1);
    assert.equal(r.frontmatter_issues, undefined);
    assert.equal(r._exit, 0);
  }
});

test('lease-check: a staged set over 1 MiB is read, not refused as no-staged-set', (t) => {
  // one blob and many index entries, no working files: the staged list alone passes git's 1 MiB default read buffer
  const { repo, dir } = leaseRepo({ files: ['big/'] }, t);
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'x', encoding: 'utf8' }).trim();
  const pad = 'p'.repeat(180);
  const entries = [];
  for (let i = 0; i < 6000; i++) entries.push(`100644 ${blob}\tbig/${pad}${i}.js\n`);
  execFileSync('git', ['update-index', '--add', '--index-info'], { cwd: repo, input: entries.join('') });

  const r = leaseCheck(repo, dir, ['--phase', '1', '--plan', '1']);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.staged, 6000);
  assert.equal(r._exit, 0);
});
