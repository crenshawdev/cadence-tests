// Zero-dep tests for lib/reference-routers.mjs - the cold-branch register and
// its three arms as a pure function. Run:
//   node --test tests/reference-routers.test.mjs
// Only node: builtins, per the repo's zero-dep ethos.
//
// self-verify.test.mjs owns the LIVE tree - that the shipped routers really do
// carry every registered branch's Read - the same split deferred-reads.test.mjs
// and self-verify.test.mjs already keep for check 13. This file owns the RULE:
// what counts as a Read, what counts as a branch, and the falsifiers proving
// each arm fires on the tree it exists to catch and stays quiet on the tree it
// does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceRouterIssues, ROUTERS, CODES } from '../cadence-core/bin/lib/reference-routers.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A temp root carrying `cadence-core/references/`, so the rule engages; gone when `t`'s test ends. */
function fixtureRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'cad-routers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'cadence-core', 'references'), { recursive: true });
  return root;
}

/** Write a file at a root-relative POSIX path. */
function put(root, rel, text) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** A Read line in the shape a branch index entry has to take. */
const readLine = (rel) => `Read \`\${CLAUDE_PLUGIN_ROOT}/${rel}\`.`;

const ROUTER = 'cadence-core/references/router.md';
const COLD = 'cadence-core/references/cold.md';
/** One synthetic row, so no test asserts the shipped register against itself. */
const ROW = [{ router: ROUTER, branch: 'the branch', cold: COLD }];

const kinds = (issues) => issues.map((i) => i.kind).sort();

// --- the register itself ------------------------------------------------------

// CADENCE-CENSUS: reference-router-branches | asserts: the register is 9 rows over 5 routers
test('the register pins its row count and its router count', () => {
  assert.equal(ROUTERS.length, 9);
  assert.equal(new Set(ROUTERS.map((r) => r.router)).size, 5);
});

test('the live tree registers each triage-gate arm file and files no router problem', () => {
  // Each reference needs its own row so a missing read is reported.
  const TRIAGE = 'cadence-core/references/triage-gate.md';
  const routed = ROUTERS.filter((r) => r.router === TRIAGE).map((r) => r.cold).sort();
  assert.deepEqual(routed, ['cadence-core/references/review-record.md',
    'cadence-core/references/triage-gate-unfixed.md']);
  assert.deepEqual(referenceRouterIssues(REPO), []);
});

test('the live tree registers review-inline.md under review-triggers.md', () => {
  // step 4's by-hand reviewer dispatch is one Read from the router, off the workflow path
  assert.ok(ROUTERS.some((r) => r.router === 'cadence-core/references/review-triggers.md'
    && r.cold === 'cadence-core/references/review-inline.md'));
  assert.deepEqual(referenceRouterIssues(REPO), []);
});

test('the register is frozen, rows and all', () => {
  assert.ok(Object.isFrozen(ROUTERS));
  for (const row of ROUTERS) assert.ok(Object.isFrozen(row), `${row.cold} row is not frozen`);
});

test('every row states a router, a branch and a cold path, all root-relative POSIX', () => {
  for (const row of ROUTERS) {
    for (const field of ['router', 'branch', 'cold']) {
      assert.equal(typeof row[field], 'string', `a row's ${field} is not a string`);
      assert.ok(row[field].length, `a row's ${field} is empty`);
    }
    for (const field of ['router', 'cold']) {
      assert.doesNotMatch(row[field], /\\|^\/|^\.\//,
        `${row[field]} is not a root-relative POSIX path`);
    }
    assert.notEqual(row.router, row.cold, `${row.router} is registered as its own cold branch`);
  }
});

// --- arm 1: the cold file is on disk ------------------------------------------

test('a cold file the tree does not have is reported against the COLD path', (t) => {
  const root = fixtureRoot(t);
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n`);
  const issues = referenceRouterIssues(root, ROW);
  assert.deepEqual(kinds(issues), [CODES.missingCold]);
  // Against the cold path, because that is the file a reader has to restore.
  assert.equal(issues[0].file, COLD);
  assert.match(issues[0].detail, /the branch/);
});

test('a missing cold file is reported ONCE, not also as an unread branch', (t) => {
  // The two arms would otherwise both fire on one deletion and a reader would
  // go looking for a deleted Read line that is still right there.
  const root = fixtureRoot(t);
  put(root, ROUTER, '# router\n\nno path here at all\n');
  assert.deepEqual(kinds(referenceRouterIssues(root, ROW)), [CODES.missingCold]);
});

// --- arm 2: the router still Reads it -----------------------------------------

test('a router carrying no plugin-root path for its cold file is an unread branch', (t) => {
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, '# router\n\nthe branch is described and never loaded\n');
  const issues = referenceRouterIssues(root, ROW);
  assert.deepEqual(kinds(issues), [CODES.unread]);
  assert.equal(issues[0].file, ROUTER);
  assert.match(issues[0].detail, /the branch/);
});

test('a bare `references/<file>` citation is NOT a Read', (t) => {
  // The whole point of the plugin-root spelling: a citation tells a reader where
  // a rule lives, a `${CLAUDE_PLUGIN_ROOT}` path is what a model can open. Only
  // the second one makes a branch loadable.
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, '# router\n\nThe branch lives in `references/cold.md`.\n');
  assert.deepEqual(kinds(referenceRouterIssues(root, ROW)), [CODES.unread]);
});

test('a plugin-root path inside a FENCE is not a Read', (t) => {
  // The gap this closes: arm 3 read the prose and arm 2 read the raw text, so a
  // cold file whose only mention was a fenced command argument satisfied the
  // Read check with no branch a reader could follow.
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, [
    '# router',
    '',
    'The branch is named and never Read in prose.',
    '',
    '```',
    'node "${CLAUDE_PLUGIN_ROOT}/cadence-core/references/cold.md"',
    '```',
    '',
  ].join('\n'));
  assert.deepEqual(kinds(referenceRouterIssues(root, ROW)), [CODES.unread]);
});

test('an unreadable ROUTER reports one unread branch per row, and never throws', (t) => {
  // Skipped as root, where the mode bits do not deny the read at all and the
  // fixture would silently test nothing.
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('running as root: chmod 000 does not deny a read');
    return;
  }
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  const second = 'cadence-core/references/cold2.md';
  put(root, second, '# cold 2\n');
  const file = put(root, ROUTER, '# router\n');
  chmodSync(file, 0o000);
  const rows = [...ROW, { router: ROUTER, branch: 'the other branch', cold: second }];
  const issues = referenceRouterIssues(root, rows);
  chmodSync(file, 0o644);
  assert.deepEqual(kinds(issues), [CODES.unread, CODES.unread]);
  assert.match(issues.map((i) => i.detail).join('\n'), /absent or unreadable/);
});

// --- arm 3: the register's own completeness -----------------------------------

test('a references path the router names that no row declares is an unregistered branch', (t) => {
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, 'cadence-core/references/stowaway.md', '# stowaway\n');
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n\n${readLine('cadence-core/references/stowaway.md')}\n`);
  const issues = referenceRouterIssues(root, ROW);
  assert.deepEqual(kinds(issues), [CODES.unregistered]);
  assert.equal(issues[0].file, ROUTER);
  assert.match(issues[0].detail, /stowaway\.md/);
});

test('an unregistered branch named twice is reported once', (t) => {
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  const stow = 'cadence-core/references/stowaway.md';
  put(root, ROUTER,
    `# router\n\n${readLine(COLD)}\n\n${readLine(stow)}\n\nand again: ${readLine(stow)}\n`);
  assert.equal(referenceRouterIssues(root, ROW).length, 1);
});

test('a router naming ITSELF is not an unregistered branch', (t) => {
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, `# router\n\n${readLine(ROUTER)}\n\n${readLine(COLD)}\n`);
  assert.deepEqual(referenceRouterIssues(root, ROW), []);
});

test('a path inside a FENCED block is an argument, not a branch', (t) => {
  // `references/review-triggers.md` really does pass
  // `${CLAUDE_PLUGIN_ROOT}/cadence-core/references/reviewer-brief.md` to a
  // `node -e` composer. That is a path handed to a subprocess, not a file the
  // router loads, and counting it would force a register row for a branch that
  // does not exist.
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  const body = `# router\n\n${readLine(COLD)}\n\n`
    + '```\n'
    + 'node -e \'...\' "${CLAUDE_PLUGIN_ROOT}/cadence-core/references/reviewer-brief.md"\n'
    + '```\n';
  put(root, ROUTER, body);
  assert.deepEqual(referenceRouterIssues(root, ROW), []);
});

test('an INDENTED fence still hides its contents', (t) => {
  // review-triggers.md's composer block is indented under a bullet. A
  // column-0-only fence matcher reads that whole block as prose, which is the
  // exact tree this exclusion exists for.
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n\n`
    + '  ```\n'
    + '  node -e \'...\' "${CLAUDE_PLUGIN_ROOT}/cadence-core/references/reviewer-brief.md"\n'
    + '  ```\n');
  assert.deepEqual(referenceRouterIssues(root, ROW), []);
});

test('a path AFTER a fence closes is prose again', (t) => {
  // The falsifier for the exclusion above: a fence that swallowed the rest of
  // the file would make arm 3 vacuous from its first code block on.
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n\n`
    + '```\n'
    + 'echo hello\n'
    + '```\n\n'
    + `${readLine('cadence-core/references/stowaway.md')}\n`);
  assert.deepEqual(kinds(referenceRouterIssues(root, ROW)), [CODES.unregistered]);
});

test('a path outside cadence-core/references is not a branch', (t) => {
  // Workflows, templates and scripts are named by routers all the time; only a
  // reference can be a cold branch of one.
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n\n`
    + `${readLine('cadence-core/workflows/verify-deep.md')}\n`
    + '`${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/route.mjs` resolve\n');
  assert.deepEqual(referenceRouterIssues(root, ROW), []);
});

test('arm 3 reads the ROUTER a row names, never every router at once', (t) => {
  // Two routers, each declaring its own cold file. Neither may be reported for
  // the other's branch, or splitting a second reference would redden the first.
  const root = fixtureRoot(t);
  const routerB = 'cadence-core/references/router-b.md';
  const coldB = 'cadence-core/references/cold-b.md';
  put(root, COLD, '# cold\n');
  put(root, coldB, '# cold b\n');
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n`);
  put(root, routerB, `# router b\n\n${readLine(coldB)}\n`);
  assert.deepEqual(referenceRouterIssues(root, [
    ...ROW,
    { router: routerB, branch: 'b', cold: coldB },
  ]), []);
});

// --- scope --------------------------------------------------------------------

test('a root with no cadence-core/references contributes nothing', (t) => {
  // A `--root` fixture supplying its own tiny surface set is not an install
  // with a deleted reference, the same degradation deferredReadIssues makes on
  // an absent skills/.
  const root = mkdtempSync(join(tmpdir(), 'cad-routers-bare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(referenceRouterIssues(root, ROW), []);
});

test('a clean fixture reports nothing', (t) => {
  const root = fixtureRoot(t);
  put(root, COLD, '# cold\n');
  put(root, ROUTER, `# router\n\n${readLine(COLD)}\n`);
  assert.deepEqual(referenceRouterIssues(root, ROW), []);
});

test('the first review fits its reference budget, including fallback and unfixed findings', () => {
  const dir = 'cadence-core/references/';
  const reads = (from, to) => {
    assert.ok(ROUTERS.some((r) => r.router === dir + from && r.cold === dir + to), `${from} -> ${to}`);
  };
  const entry = 'review-triggers.md';
  const inline = 'review-inline.md';
  const workflow = 'review-workflow.md';
  const gate = 'triage-gate.md';
  const record = 'review-record.md';
  const unfixed = 'triage-gate-unfixed.md';
  for (const file of [inline, workflow, gate, record]) reads(entry, file);
  reads(workflow, inline);
  reads(gate, record);
  reads(gate, unfixed);
  const { budgets } = JSON.parse(readFileSync(join(REPO, 'cadence-core/bin/weight-budgets.json'), 'utf8'));
  // A refused workflow also loads the inline instructions.
  for (const files of [[entry, inline], [entry, workflow, inline, record, gate, unfixed, 'risk-surface.md']]) {
    const size = files.reduce((n, file) => n + statSync(join(REPO, dir, file)).size, 0);
    const limit = files.reduce((n, file) => n + budgets[dir + file], 0);
    assert.ok(size <= limit && size <= 95000, `${size} bytes exceeds ${Math.min(limit, 95000)} for ${files.join(', ')}`);
  }
});

test('a fix to an ignored plan records its file without requiring a commit', () => {
  const record = readFileSync(join(REPO, 'cadence-core/references/review-record.md'), 'utf8');
  assert.match(record, /`fix_file`:[^:]+no commit/);
  const plan = readFileSync(join(REPO, 'cadence-core/workflows/build-plan.md'), 'utf8');
  assert.match(plan, /no commit[^.]+`fix_file`/);
});
