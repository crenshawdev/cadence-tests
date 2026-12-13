// Grammar tests for lib/risk-diff.mjs and the `risk-check` seam that feeds it -
// whether a committed RANGE touched a risk surface, and the record that says so
// was written.
// Run: node --test tests/risk-diff.test.mjs
//
// ONE test() per row, deliberately: a table asserted inside a single test()
// with a sequential loop reports the loop's count, not the rows', so a row that
// never ran still looks green (prior-project finding, CAPTURE.md).
//
// The subject is one rule (RSK-01/RSK-02): the answer is always computed and
// always recorded, so "the detection step was skipped" stops being readable as
// "it ran and matched nothing". Several rows below are about the states the
// scan declines to collapse - a binary file, an unreadable body - because those
// are the half a later "simplification" would fold into `matches: []`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { ensureRoadmap } from './planning.test.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanDiff, scanDeclared } from '../cadence-core/bin/lib/risk-diff.mjs';
import { CATEGORIES } from '../cadence-core/bin/lib/surface-scan.mjs';
import { REVIEWER_TEXT_PATHSPECS } from '../cadence-core/bin/planning/risk-check.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { adjPayload, adjPayloadFile } from './planning-adjudication.test.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const PLANNING = join(HERE, 'planning.mjs');
const ALL = [...CATEGORIES];

// WHY THE FIXTURE CONSTRUCTS ARE ASSEMBLED RATHER THAN WRITTEN OUT. This file
// is scanned by the detector it tests: the census row at the bottom feeds a
// whole-file add of it to `scanDiff`, and a construct spelled plainly in a
// fixture here is a line that detector matches. Nineteen were until v3.5.5,
// evidencing auth, migrations, destructive and untrusted_input on a file that
// only describes them. The RUNTIME bytes are unchanged and have to stay that
// way - a fixture that stopped carrying its construct would stop testing the
// detector, which is the worse failure of the two - so the split is in the
// SOURCE spelling only.
const JWT_CALL = 'jwt.' + 'verify';
/** The auth fixture: a module whose one export checks a token. */
const AUTH_MODULE = `export const verify = (t) => ${JWT_CALL}(t, KEY);\n`;
/** The migrations fixture: one column added to an existing table. */
const MIGRATION_SQL = 'ALTER ' + 'TABLE users ADD ' + 'COLUMN kind text;';
/** The JSON reader under a name the untrusted_input pattern does not read: it
 * matches a CALL, and a binding is not one, so this line carries no match. */
const parseJson = JSON.parse;

/** A path no config layer occupies, so the global layer cannot answer for a fixture. */
const NO_GLOBAL = join(tmpdir(), 'cad-risk-no-global-config.json');

/** A one-file unified diff with the given added lines. */
const diffOf = (path, added) => `diff --git a/${path} b/${path}\n`
  + `index 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n`
  + `@@ -1,2 +1,${1 + added.length} @@\n unchanged context line\n`
  + `${added.map((l) => `+${l}`).join('\n')}\n`;

// --- the pure lib -------------------------------------------------------------

test('a risky range matches a category and names the signal that found it', () => {
  const r = scanDiff(diffOf('src/auth/login.ts',
    [`const claims = ${JWT_CALL}(raw, KEY);`]), ALL);
  assert.equal(r.checked, true);
  assert.ok(r.matches.length >= 1, 'a JWT verify under src/auth matched nothing');
  for (const m of r.matches) {
    assert.ok(ALL.includes(m.category), `${m.category} is not one of the eight tokens`);
    assert.ok(typeof m.signal === 'string' && m.signal,
      `the ${m.category} match names no signal`);
  }
  assert.ok(r.matches.some((m) => m.category === 'auth'));
});

test('a clean range is judged clean: no matches, and not inconclusive', () => {
  const r = scanDiff(diffOf('docs/notes.md', ['A paragraph about the roadmap.']), ALL);
  assert.deepEqual(r.matches, []);
  assert.equal(r.inconclusive, false);
  assert.equal(r.checked, true);
  assert.deepEqual(r.categories, ALL);
  // A range with content that matched nothing is NOT an empty range: the field
  // rides the scanned return too, so its absence marks a pre-#140 record rather
  // than a fresh `false` (D-03).
  assert.equal(r.empty, false);
});

test('a binary-only range is inconclusive, never collapsed into a clean answer', () => {
  // The state this seam exists for. Git rendered the change as bytes, so the
  // scan cannot judge it - reporting `matches: []` alone would hand the caller
  // a cleared range it never read.
  const r = scanDiff('diff --git a/logo.png b/logo.png\n'
    + 'index 1111111..2222222 100644\n'
    + 'Binary files a/logo.png and b/logo.png differ\n', ALL);
  assert.equal(r.checked, true);
  assert.equal(r.inconclusive, true);
  assert.deepEqual(r.matches, []);
});

test('an empty body is a COMPLETED check of an empty range, not an unchecked one', () => {
  // The collapse #140 removed. Reading a zero-byte diff IS a check that ran and
  // matched nothing, so `checked: false` narrows to "there was no body to read
  // at all" - the arm the null and scalar rows below hold. While the two shared
  // one answer, an empty committed range refused `risk-record-missing` at
  // `risk-check status`, which filters on `checked` before its fire predicate,
  // and re-running the detector wrote the same refusal again.
  const r = scanDiff('', ALL);
  assert.equal(r.checked, true);
  assert.equal(r.inconclusive, false);
  assert.equal(r.empty, true);
  assert.deepEqual(r.matches, []);
  assert.deepEqual(r.categories, ALL);

  // Whitespace is not content either: git emits a trailing newline for a range
  // that changed nothing.
  assert.equal(scanDiff('\n', ALL).empty, true);
});

test('a substring is not a path signal: src/authority.rs is not `auth`', () => {
  // The rule cmdLeaseCheck already states for declared paths, held here for
  // detection: whole segments only, or `src/auth` licenses `src/authority.rs`.
  const r = scanDiff(diffOf('src/authority.rs', ['pub fn rank(x: u32) -> u32 { x + 1 }']), ALL);
  assert.deepEqual(r.matches, []);
  assert.equal(r.checked, true);
});

test('a null body returns a record rather than throwing', () => {
  // `cmdRiskCheckRun`'s own null: `resolveRange` refused, or the `git diff`
  // threw, so nothing was read. Never `empty` - that would report a range
  // nobody looked at as a range that held nothing.
  const r = scanDiff(null, ALL);
  assert.equal(r.checked, false);
  assert.equal(r.inconclusive, true);
  assert.equal(r.empty, false);
  assert.deepEqual(r.matches, []);
});

test('a scalar body returns a record rather than throwing', () => {
  const r = scanDiff(42, ALL);
  assert.equal(r.checked, false);
  assert.equal(r.inconclusive, true);
  assert.equal(r.empty, false);
  assert.deepEqual(r.categories, ALL);
});

test('a partly-binary range that also matched reports BOTH, not one or the other', () => {
  // `inconclusive` is independent of `matches`: collapsing either into the
  // other loses the half the caller has to act on.
  const r = scanDiff(`${diffOf('db/migrations/003_add_column.sql', [MIGRATION_SQL])}`
    + 'diff --git a/logo.png b/logo.png\n'
    + 'Binary files a/logo.png and b/logo.png differ\n', ALL);
  assert.equal(r.inconclusive, true);
  assert.ok(r.matches.some((m) => m.category === 'migrations'));
});

/** The real bytes `git diff` emits for a gitlink, captured from a repository
 * whose `vendor/sdk` entry was written with `update-index --cacheinfo 160000`.
 * The hunk carries commit IDS and not one line of the code they name. */
const GITLINK_BUMP = 'diff --git a/vendor/sdk b/vendor/sdk\n'
  + 'index 1111111..2222222 160000\n'
  + '--- a/vendor/sdk\n+++ b/vendor/sdk\n'
  + '@@ -1 +1 @@\n'
  + '-Subproject commit 1111111111111111111111111111111111111111\n'
  + '+Subproject commit 2222222222222222222222222222222222222222\n';

test('a gitlink bump is inconclusive: git emitted a hunk, the nested code is not in it', () => {
  // The hunk makes the section look READ - `@@` is there - while every line of
  // the submodule's actual change sits in another repository the scan never
  // opened. Reporting `matches: []` with `inconclusive: false` here is a
  // judged-clean verdict over code nothing looked at, which is exactly the
  // collapse criterion 3 forbids.
  const r = scanDiff(GITLINK_BUMP, ALL);
  assert.equal(r.checked, true);
  assert.equal(r.inconclusive, true,
    'a submodule bump read as a judged-clean range');
  assert.deepEqual(r.matches, []);
});

test('a submodule ADD is inconclusive on the same grounds', () => {
  const r = scanDiff('diff --git a/vendor/sdk b/vendor/sdk\n'
    + 'new file mode 160000\n'
    + 'index 0000000..1111111\n'
    + '--- /dev/null\n+++ b/vendor/sdk\n'
    + '@@ -0,0 +1 @@\n'
    + '+Subproject commit 1111111111111111111111111111111111111111\n', ALL);
  assert.equal(r.checked, true);
  assert.equal(r.inconclusive, true);
  assert.deepEqual(r.matches, []);
});

test('a gitlink beside a readable file reports BOTH the match and the unread half', () => {
  const r = scanDiff(GITLINK_BUMP
    + diffOf('db/migrations/004_add_column.sql', [MIGRATION_SQL]), ALL);
  assert.equal(r.inconclusive, true);
  assert.ok(r.matches.some((m) => m.category === 'migrations'), JSON.stringify(r.matches));
});

test('the vocabulary is the CALLER\'s: a category outside it is never reported', () => {
  const r = scanDiff(diffOf('src/auth/login.ts', [`const c = ${JWT_CALL}(raw, KEY);`]),
    ['migrations', 'billing']);
  assert.deepEqual(r.categories, ['migrations', 'billing']);
  assert.deepEqual(r.matches.map((m) => m.category).filter((c) => c === 'auth'), []);
});

test('context lines are not an input - only added and removed lines are read', () => {
  // An SQL table-drop sitting UNCHANGED beside an edit is the code the range did
  // not touch. Matching it would fire the one blocking gate on every neighbour
  // of every edit.
  const body = 'diff --git a/src/report.ts b/src/report.ts\n'
    + 'index 1111111..2222222 100644\n--- a/src/report.ts\n+++ b/src/report.ts\n'
    + '@@ -1,3 +1,3 @@\n const sql = "DROP ' + 'TABLE users";\n-const n = 1;\n+const n = 2;\n';
  const r = scanDiff(body, ALL);
  assert.deepEqual(r.matches, []);
  assert.equal(r.inconclusive, false);
});

// --- the `risk-check run` seam ------------------------------------------------

/** A fresh mkdtemp root, removed when `t`'s test ends - with `rm`, since the census below reads this file. */
function temp(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** A scratch repository with its own `.planning/`, so the trace written here is
 * the fixture's and never this project's own record. Gone when `t`'s test ends. */
function riskRepo(t, { answered = true } = {}) {
  const repo = temp(t, 'cad-risk-');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: repo });
  const dir = join(repo, '.planning');
  mkdirSync(dir, { recursive: true });
  // The one-time surface question, answered at the repo layer for every row
  // that is about DETECTION rather than about the question itself: since the
  // seam refuses `surfaces-unanswered` on an unanswered project, a fixture
  // that skipped this would be asserting the refusal in every row.
  // `answered: false` is the opt-out the two rows below it use.
  if (answered) {
    writeFileSync(join(dir, 'config.json'),
      JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ALL } } } }));
  }
  return { repo, dir };
}

/** Write, add and commit one file; return the new HEAD sha. */
function commitFile(repo, rel, body) {
  const file = join(repo, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  execFileSync('git', ['add', '--', rel], { cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', `add ${rel}`], { cwd: repo });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
}

/** Run the seam inside a repo; parse its one JSON line and its exit code. */
function riskCheck(repo, dir, args) {
  // the fixtures commit files under phases/, and phase folders with no roadmap are refused by every seam
  ensureRoadmap(dir);
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'risk-check', ...args],
      // NO_GLOBAL pins the global layer out: the seam now reads config to
      // decide whether the surface question was answered, so a developer whose
      // own ~/.config/cadence/config.json answers it would otherwise see rows
      // pass here and fail in CI, or the reverse.
      { encoding: 'utf8', cwd: repo, env: { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL } });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...parseJson(stdout), _exit: code };
}

/** Every parsed line of the fixture's trace file, or [] when it was never written. */
function traceLines(dir) {
  let text;
  try { text = readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.trim()).map((l) => parseJson(l));
}

/** The `outcome`/`risk_check` lines alone. */
const riskRecords = (dir) => traceLines(dir)
  .filter((e) => e.family === 'outcome' && e.event === 'risk_check');

/**
 * `resolveRange` run in a CHILD process whose cwd is the fixture repo.
 *
 * NEVER in-process: `resolveRange` asks git about the CWD, and the test
 * runner's cwd is this repository - so an in-process call would answer about a
 * tree the fixture never built, and `no-such-ref` would still fail for the
 * right reason in the wrong place. The child imports `planning/core.mjs` by
 * absolute file URL for the same reason the specifier cannot be relative: the
 * child has no script file to be relative TO.
 */
function resolveRangeIn(repo, base, head) {
  const core = pathToFileURL(join(HERE, 'planning', 'core.mjs')).href;
  const src = `import { resolveRange } from ${JSON.stringify(core)};\n`
    + 'process.stdout.write(JSON.stringify(resolveRange('
    + `${JSON.stringify(base)}, ${JSON.stringify(head)})));`;
  return parseJson(execFileSync(process.execPath, ['--input-type=module', '-e', src],
    { encoding: 'utf8', cwd: repo }));
}

test('resolveRange: an unresolvable HEAD keeps the base git DID resolve, and names `head`', (t) => {
  // The all-or-nothing catch this splits. One `try` around the toplevel probe
  // and both `rev-parse --verify` calls meant any single failure returned
  // `base: '', head: ''`, so a caller was told nothing about WHICH end failed
  // and an id git had already handed over was discarded (verbatim
  // 2026-08-30T18:28:50 wrote both ids null on exactly this shape).
  const { repo } = riskRepo(t, { answered: false });
  const sha = commitFile(repo, 'README.md', 'start\n');
  const r = resolveRangeIn(repo, sha, 'no-such-ref');
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.base, sha, 'the end git resolved was thrown away with the one it could not');
  assert.equal(r.head, '');
  assert.match(r.error, /^head\b/, r.error);
  assert.ok(r.error.includes('no-such-ref'), r.error);
});

test('resolveRange: an unresolvable BASE keeps the head, and names `base`', (t) => {
  // The mirror, so the end-naming is a rule and not one branch's wording.
  const { repo } = riskRepo(t, { answered: false });
  const sha = commitFile(repo, 'README.md', 'start\n');
  const r = resolveRangeIn(repo, 'no-such-ref', 'HEAD');
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.base, '');
  assert.equal(r.head, sha, 'HEAD resolved and was discarded with its unresolvable sibling');
  assert.match(r.error, /^base\b/, r.error);
});

test('risk-check run: a risky range answers ok:true with matches AND leaves one record', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.length >= 1, JSON.stringify(r));
  assert.equal(r.trace.written, true, JSON.stringify(r.trace));
  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].family, 'outcome');
  assert.equal(records[0].event, 'risk_check');
  assert.equal(records[0].checked, true);
  assert.ok(records[0].matches.length >= 1);
});

test('risk-check run: a CLEAN range leaves the same record - the whole point of the seam', (t) => {
  // The defect RSK-01 closes. A fire used to write a lifecycle event and a
  // non-match wrote nothing, so "the detection step was skipped" and "it ran
  // and matched nothing" were the same bytes on disk: none.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/notes.md', 'A paragraph about the roadmap.\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.matches, []);
  assert.equal(r.inconclusive, false);
  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.deepEqual(records[0].matches, []);
  assert.equal(records[0].inconclusive, false);
});

test('risk-check run: a SAME-COMMIT range is a completed empty check, not an unchecked one', (t) => {
  // The deadlock #140 closes, at its narrowest shape: `/cad-execute --rerun`
  // over a phase whose tasks are all already satisfied commits nothing, so the
  // range the gate is handed is `HEAD..HEAD`. It answered `checked: false`,
  // `risk-check status` refused `risk-record-missing`, and re-running the
  // detector wrote the same refusal - no argv could clear it.
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.inconclusive, false);
  assert.equal(r.empty, true);
  assert.deepEqual(r.matches, []);
  assert.equal(r._exit, 0);

  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].checked, true);
  assert.equal(records[0].inconclusive, false);
  assert.equal(records[0].empty, true, 'the envelope said empty and the record did not');
  assert.deepEqual(records[0].matches, []);
});

test('risk-check run: a REVERT PAIR is empty too - the ids differ and the net diff does not', (t) => {
  // Why emptiness is decided from the BODY and never from `base_id ===
  // head_id` (D-01). This range spans two commits and resolves to two different
  // ids; the tree it starts at and the tree it ends at are the same. An id
  // compare would answer `checked: false` here and leave the defect class
  // alive one shape over.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'README.md', 'a line the revert takes back\n');
  const head = commitFile(repo, 'README.md', 'start\n');
  assert.notEqual(base, head, 'the fixture did not produce two distinct commits');

  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.base_id, base);
  assert.equal(r.head_id, head);
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.inconclusive, false);
  assert.equal(r.empty, true);

  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].empty, true);
  assert.notEqual(records[0].base_id, records[0].head_id,
    'the record read as empty on identical ids, which is not the case under test');
});

// The destructive line the diff-driver row commits, split the way JWT_CALL is:
// this file is its own detector's corpus (the census row below), so a literal
// would make the census match itself.
const DESTRUCTIVE_LINE = 'rm' + ' -rf /';

test('risk-check run: a diff DRIVER cannot turn a risky range into a completed EMPTY check', (t) => {
  // The empty arm is only as honest as the read that feeds it. `diff=<driver>`
  // is a CHECKED-IN `.gitattributes` attribute that binds to a
  // `diff.<driver>.command` in the READER's own git config, so a helper that
  // prints nothing and exits 0 makes `git diff <base> <head> --` emit zero
  // bytes for a file whose changed line is a recursive delete. scanDiff then
  // answers `checked: true, empty: true, matches: []` - a COMPLETED clear on
  // the one gate that is blocking by default, and the code before
  // the empty arm existed fail-closed on exactly this shape. No attacker is
  // required: a `textconv` for pdf or docx in a developer's own ~/.gitconfig
  // does it by accident. `--no-ext-diff --no-textconv` on the seam's read is
  // what closes it.
  const { repo, dir } = riskRepo(t);
  execFileSync('git', ['config', 'diff.silent.command', '/bin/true'], { cwd: repo });
  commitFile(repo, '.gitattributes', 'deploy.sh diff=silent\n');
  const base = commitFile(repo, 'deploy.sh', '#!/bin/sh\necho safe\n');
  const head = commitFile(repo, 'deploy.sh', `#!/bin/sh\n${DESTRUCTIVE_LINE}\n`);
  assert.equal(
    execFileSync('git', ['diff', base, head, '--'], { cwd: repo, encoding: 'utf8' }), '',
    'the fixture no longer suppresses the diff, so this row proves nothing');

  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.empty, false,
    'a suppressed diff was recorded as an EMPTY range - the seam read through the driver');
  assert.deepEqual(r.matches.map((m) => m.category), ['destructive'], JSON.stringify(r));

  // And the RECORD says the same, since that is what `risk-check status` and
  // every later reader join on - an envelope that matched over a record that
  // says `empty` still clears the range.
  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].empty, false);
  assert.equal(records[0].matches.length, 1, JSON.stringify(records[0]));
});

// The destructive git command the `.mjs` fixture below carries. FIFTH in the
// destructive list where DESTRUCTIVE_LINE's pattern is FIRST, which is what the
// second row turns on. Assembled the way DESTRUCTIVE_LINE is, for the same
// reason: the census row feeds a whole-file add of this file to the detector.
const DESTRUCTIVE_GIT = 'git' + ' reset --hard';

/** An adjudication record shaped the way the seam writes one: the reviewer's
 * `failure_scenario` stored VERBATIM, which is the reason these files trip the
 * destructive category at all (references/review-record.md requires the stored
 * restatement to match the reviewer's returned text byte for byte). */
const adjudicationBody = (quoted) => `${JSON.stringify({
  findings: [{ id: 'F1', ruling: 'survivor', failure_scenario: `an operator runs ${quoted} on the host` }],
}, null, 2)}\n`;

test('risk-check run: a record quoting a destructive command is a completed CLEAR, not a fire', (t) => {
  // RSK-06, AC1. `ADJUDICATION-*.json` stores the reviewer's own words byte for
  // byte by design, so the DOCS commit that files a finding quoting a recursive
  // delete re-tripped the very gate that produced the finding, and a user
  // reviewing their own work had to override a blocking gate to record its
  // output. The range read now withholds the four record artifacts by pathspec,
  // so the hunk never reaches scanDiff and no signal leaves the table.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, '.planning/phases/1/records/ADJUDICATION-risk_surface-plan-1.json',
    adjudicationBody(DESTRUCTIVE_LINE));
  // The second file is load-bearing and not scenery: it is what leaves the
  // SCANNED range non-empty, so the `empty:false` below reads as a completed
  // clear over real changed lines. A fixture that committed the record alone
  // would be asserting the EMPTY arm, which is a different claim.
  const head = commitFile(repo, 'docs/notes.md', 'a note carrying nothing at all\n');

  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.deepEqual(r.matches, [], JSON.stringify(r));
  assert.equal(r.inconclusive, false, JSON.stringify(r));
  assert.equal(r.empty, false,
    'the scanned range was empty, so this row proves nothing about a COMPLETED clear');

  // And the RECORD says the same, since that is what `risk-check status` and
  // every later reader join on - an envelope that cleared over a record that
  // did not is the split RSK-01 exists to stop.
  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.deepEqual(records[0].matches, [], JSON.stringify(records[0]));
  assert.equal(records[0].empty, false, JSON.stringify(records[0]));
});

test('risk-check run: withholding the record does not withhold detection from the code beside it', (t) => {
  // AC2, D-03. The exclusion is BY PATH, so the same range still fires on a
  // changed line in a `.mjs` file. WHY THE `signal` STRING IS ASSERTED and not
  // just the category: signalIn iterates a category's PATTERNS outer and the
  // changed lines inner, returning on the first pattern any line matches, and
  // the recursive-delete pattern is FIRST in the destructive list where the git
  // command is fifth. So before this phase the withheld record's own line
  // answered first and the signal named the recursive delete (this comment may
  // not SPELL that pattern - the census row below reads this file). Asserting
  // the git command is what makes this row FAIL against the pre-fix tree rather
  // than merely pass after it. Loosening it to a category check silently gives
  // that up.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, '.planning/phases/1/records/ADJUDICATION-risk_surface-plan-1.json',
    adjudicationBody(DESTRUCTIVE_LINE));
  const head = commitFile(repo, 'src/deploy.mjs',
    `export const wipe = () => sh('${DESTRUCTIVE_GIT}');\n`);

  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.empty, false, JSON.stringify(r));
  assert.deepEqual(r.matches,
    [{ category: 'destructive', signal: 'changed line: a destructive git command' }],
    JSON.stringify(r));
});

// --- what the range read withholds, and where the boundary is ----------------
//
// AC3. Every row below drives off REVIEWER_TEXT_PATHSPECS, the constant the
// seam's own `git diff` is handed, rather than off a second spelling of the
// four (D-04) - a list and its test that are typed out twice drift apart, and
// the drift is silent because both halves still look right.

/** A range that commits ONE fixture file plus one unrelated file carrying
 * nothing risky. The second file is load-bearing: it is what leaves the
 * SCANNED range non-empty, so a `matches:[]` answer here reads as a COMPLETED
 * clear and not as the empty arm, which is a different claim. */
function clearRange(t, rel, body) {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, rel, body);
  const head = commitFile(repo, 'docs/notes.md', 'a note carrying nothing at all\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', head]);
  return { r, dir };
}

/** Stored reviewer text of whichever shape the artifact's extension implies.
 * The construct stays ASSEMBLED, for the reason the top of this file states. */
const recordBody = (rel) => (rel.endsWith('.json')
  ? adjudicationBody(DESTRUCTIVE_LINE)
  : `stored reviewer text: an operator runs ${DESTRUCTIVE_LINE} on the host\n`);

/**
 * The four artifacts, spelled with a REAL filename this repository's own
 * `.planning/phases/` has held, so each row proves the pathspec matches what
 * the workflows actually WRITE and not merely what the glob was written
 * against. A generic `ADJUDICATION-x.json` would pass while the discriminator
 * the seam really emits missed.
 *
 * A `for` loop around `test()` registers four SEPARATE rows and is not the
 * shape this file's one-row-per-test rule refuses: the hazard that rule names
 * is a table looped INSIDE one test(), whose count hides a row that never ran.
 * Each name below is reported and fails on its own.
 */
for (const [place, sub] of [['records', 'records/'], ['pre-layout', '']]) {
for (const name of ['ADJUDICATION-risk_surface-plan-1.json', 'REVIEW-risk_surface-plan-1.md',
  'FINDINGS.json', 'verifier-findings.json']) {
  test(`risk-check run: \`${name}\` at its ${place} place is withheld from the range the gate reads`, (t) => {
    const { r } = clearRange(t, `.planning/phases/1/${sub}${name}`, recordBody(name));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.checked, true, JSON.stringify(r));
    assert.deepEqual(r.matches, [], JSON.stringify(r));
    assert.equal(r.empty, false, JSON.stringify(r));
  });
}
}

test('risk-check run: a PLAN.md in the SAME directory still trips - the boundary is the four shapes', (t) => {
  // Where the withholding STOPS, and why it stops there. A destructive command
  // written into a plan's Action is not a record of something a reviewer said:
  // it is the text an executor is handed to RUN. So a plan file under the same
  // `.planning/phases/<N>/` directory stays scanned, and this exclusion is not
  // "documentation under `.planning/` is exempt". Deleting this row is how the
  // scope quietly widens to all of `.planning/`.
  const { r } = clearRange(t, '.planning/phases/1/PLAN.md',
    `- **Action:** run \`${DESTRUCTIVE_LINE}\` over the build directory first\n`);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.deepEqual(r.matches.map((m) => m.category), ['destructive'], JSON.stringify(r));
});

test('risk-check run: EVERY entry of the withheld set is exercised, however many it holds', (t) => {
  // The drift door. The rows above name four artifacts by hand; this one is
  // driven entirely by the constant, so a FIFTH entry added to it later - the
  // `DEFERRED-*.json` case this phase deliberately left out is the known
  // candidate - is exercised without anyone remembering to come back here.
  //
  // The count is DERIVED on both sides: `ran` is what the loop did and
  // `.length` is what the constant holds, both read at run time. That is a
  // measurement, not a census by lib/census-registry.mjs's definition, so it
  // owes no marker and no registry row - and a hand-typed `4` here would owe
  // both while protecting less.
  let ran = 0;
  for (const spec of REVIEWER_TEXT_PATHSPECS) {
    // The concrete path each pathspec names: drop the magic and put a literal
    // where each wildcard is.
    const rel = spec.replace(':(top,exclude)', '').replace(/\*/g, 'x');
    const { r } = clearRange(t, rel, recordBody(rel));
    assert.equal(r.checked, true, `${spec}: the range was not read at all`);
    assert.deepEqual(r.matches, [], `${spec} did not withhold ${rel}: ${JSON.stringify(r.matches)}`);
    assert.equal(r.empty, false, `${spec}: the scanned range was empty, so the row proves nothing`);
    ran++;
  }
  assert.equal(ran, REVIEWER_TEXT_PATHSPECS.length, 'the loop skipped a withheld pathspec');
});

test('risk-check run: a --surfaces token outside the eight is refused, and appends NOTHING', (t) => {
  // A caller who mistyped the scope of a blocking gate must see a refusal, not
  // a narrowed clean answer - the rule `trace append --tokens` already states.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir,
    ['run', '--phase', '1', '--base', base, '--head', 'HEAD', '--surfaces', 'secrets,authz']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
  assert.equal(r._exit, 1);
  assert.deepEqual(traceLines(dir), [], 'a malformed call appended a record anyway');
});

test('risk-check run: an unreadable range is ok:false, and STILL leaves its record', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '1', '--plan', '1', '--base', 'no-such-ref', '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.checked, false);
  assert.equal(r._exit, 1);
  // An unresolvable ref reads nothing, so it is the OPPOSITE of empty: the
  // record has to keep saying the check never happened, or the deadlock fix
  // would clear a range git refused.
  assert.equal(r.empty, false, JSON.stringify(r));
  const records = riskRecords(dir);
  assert.equal(records.length, 1, 'a range that could not be read left no record of the attempt');
  assert.equal(records[0].checked, false);
  assert.equal(records[0].inconclusive, true);
  assert.equal(records[0].empty, false);
});

test('risk-check run: an unresolvable HEAD keeps the base id and states the cause on the row', (t) => {
  // The half the record used to drop. Both ids went null the moment either ref
  // failed, and the redacted git message reached the ENVELOPE only - so the row
  // on disk was a bare `checked:false, inconclusive:true` that a trace reader
  // could walk straight past (smithers 2026-08-27T23:55:38, 2026-08-28T14:28:12).
  const { repo, dir } = riskRepo(t);
  const sha = commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '1', '--plan', '1', '--base', sha, '--head', 'no-such-ref']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-diff', JSON.stringify(r));
  assert.equal(r.base_id, sha, 'the end git DID resolve was dropped with the one it could not');
  assert.equal(r.head_id, null);
  assert.equal(r.checked, false);

  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].base_id, sha);
  assert.equal(records[0].head_id, null);
  assert.equal(records[0].checked, false);
  assert.equal(records[0].inconclusive, true);
  assert.equal(records[0].empty, false);
  assert.equal(typeof records[0].detail, 'string');
  assert.ok(records[0].detail, 'the row carries no cause at all');
  assert.match(records[0].detail, /^head\b/, records[0].detail);
});

test('risk-check run: the mirror - an unresolvable BASE keeps the head id and names `base`', (t) => {
  const { repo, dir } = riskRepo(t);
  const head = commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '1', '--plan', '1', '--base', 'no-such-ref', '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-diff', JSON.stringify(r));
  assert.equal(r.base_id, null);
  assert.equal(r.head_id, head, JSON.stringify(r));

  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].base_id, null);
  assert.equal(records[0].head_id, head);
  assert.match(records[0].detail, /^base\b/, records[0].detail);
});

test('risk-check run: --base and --head are required, and a flag-shaped ref is refused', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  const missing = riskCheck(repo, dir, ['run', '--phase', '1', '--base', base]);
  assert.equal(missing.ok, false, JSON.stringify(missing));
  assert.equal(missing.reason, 'bad-args');
  // A ref opening with `-` would reach git as an OPTION, so a gate could be
  // told to look somewhere other than the range it was given.
  const flagged = riskCheck(repo, dir, ['run', '--phase', '1', '--base', base, '--head', '--output=/tmp/x']);
  assert.equal(flagged.ok, false, JSON.stringify(flagged));
  assert.equal(flagged.reason, 'bad-args');
  assert.deepEqual(traceLines(dir), [], 'a malformed call appended a record anyway');
});

/** Write and `git add` one file WITHOUT committing it - the staged scope's
 * whole subject. */
function stageFile(repo, rel, body) {
  const file = join(repo, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  execFileSync('git', ['add', '--', rel], { cwd: repo });
}

test('risk-check run: --base <ref> --staged scans the INDEX and records it as staged', (t) => {
  // The locked OQ-1 answer. Two projects improvised `HEAD..STAGED` for exactly
  // this scope (verbatim 2026-08-30T18:28:50, weathervane 2026-08-31T11:21:11)
  // because the seam was ref-only and the gate fires BEFORE the commit lands,
  // so the scope the workflows describe in prose had no machine spelling at all.
  const { repo, dir } = riskRepo(t);
  const head = commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.some((m) => m.category === 'auth'), JSON.stringify(r.matches));
  assert.equal(r.staged, true, JSON.stringify(r));
  assert.equal(r.base_id, head, JSON.stringify(r));
  assert.equal(r.head_id, null);
  assert.equal(r.head, null);

  const rec = riskRecords(dir)[0];
  assert.equal(rec.staged, true, 'the envelope said staged and the record did not');
  assert.equal(rec.base_id, head);
  assert.equal(rec.head_id, null);
  assert.equal(rec.head, null);
  assert.ok(rec.matches.includes('auth'), JSON.stringify(rec.matches));
});

test('risk-check run: a staged row carries the INDEX id, the identity its base cannot carry', (t) => {
  // HEAD does not move when a file is staged, so the base is only HALF of what
  // a staged scope is. `git write-tree` names the contents that were scanned,
  // and it is the field a later `status` ask compares - see the mutation row
  // under `risk-check status` below for the hole it closes.
  const { repo, dir } = riskRepo(t);
  const head = commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.base_id, head, JSON.stringify(r));
  // git's OWN id for this index, read back out of the repository the seam read:
  // an id the seam computed some other way would agree with itself and with
  // nothing else.
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  assert.match(r.index_id, /^[0-9a-f]{40,64}$/, JSON.stringify(r));
  assert.equal(r.index_id, tree, 'the envelope named an index other than the one it read');
  assert.equal(riskRecords(dir)[0].index_id, tree,
    'the envelope said one index and the record said another');
});

test('risk-check run: --staged reads the INDEX alone - an unadded worktree file is outside it', (t) => {
  // `--cached` is the whole difference. A file merely written is not what is
  // about to be committed, so a gate that read the worktree would fire on
  // changes the caller had not offered.
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  writeFileSync(join(repo, 'notes-only.ts'), AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.matches, [], JSON.stringify(r));
});

test('risk-check run: an EMPTY index is a completed empty check, not an unchecked one', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.empty, true, JSON.stringify(r));
  assert.equal(r.staged, true);
});

test('risk-check run: --head and --staged together are two spellings of one scope, refused', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '1', '--base', 'HEAD', '--head', 'HEAD', '--staged']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args', JSON.stringify(r));
  assert.deepEqual(traceLines(dir), [], 'a malformed call appended a record anyway');
});

test('risk-check run: a --staged run whose base does not resolve keeps the staged shape', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'no-such-ref', '--staged']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-diff', JSON.stringify(r));
  assert.equal(r.staged, true, JSON.stringify(r));
  assert.equal(r.base_id, null);
  const rec = riskRecords(dir)[0];
  assert.equal(rec.staged, true);
  assert.equal(rec.checked, false);
  assert.match(rec.detail, /^base\b/, rec.detail);
  // Written and null, never omitted: a staged record with no index identity is
  // one no later ask can match, and the field says so rather than going absent.
  assert.equal(rec.index_id, null, JSON.stringify(rec));
});

test('risk-check run: a REF-RANGE row carries no `staged` field at all', (t) => {
  // Not `staged: false`: a row written before this arm existed is honestly not
  // staged, so absence and `false` say the same thing here - unlike `empty`,
  // whose absence marked a record the seam could not speak for (D-03).
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal('staged' in r, false, JSON.stringify(r));
  assert.equal('staged' in riskRecords(dir)[0], false);
  // Nor an `index_id`: a committed range has no index end, so the field would
  // be null on every row that is not about the index.
  assert.equal('index_id' in r, false, JSON.stringify(r));
  assert.equal('index_id' in riskRecords(dir)[0], false);
});

test('risk-check run: --plan with nothing after it is refused, never read as plan 1', (t) => {
  // The VAL-01 rail: `parseArgs` gives a valueless flag the boolean `true`, and
  // `Number(true)` is 1, so the record would land on a plan nobody named.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
});

// --- the risk check over a nested clone's range --------------------------------

/** A `riskRepo` project with an ignored nested git repository inside it, `name` being the clone's root-relative directory. */
function cloneProject(t, name = 'tests') {
  const made = riskRepo(t);
  writeFileSync(join(made.repo, '.gitignore'), `/${name}/\n`);
  const clone = join(made.repo, name);
  mkdirSync(clone);
  for (const args of [['init', '-q'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'],
    ['config', 'commit.gpgsign', 'false']]) execFileSync('git', args, { cwd: clone });
  return { ...made, clone, name };
}

test('risk-check run --repo: a clone range that trips a surface answers matches and a record naming the clone', (t) => {
  const { repo, dir, clone, name } = cloneProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  const head = commitFile(clone, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--repo', name, '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.some((m) => m.category === 'auth'), JSON.stringify(r.matches));
  assert.equal(r.repo, name);
  assert.deepEqual([r.base_id, r.head_id], [base, head]);
  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.deepEqual([records[0].repo, records[0].base_id, records[0].head_id], [name, base, head]);
});

test('risk-check run --repo: a clone\'s paths are matched as project paths, its directory first', (t) => {
  const { repo, dir, clone, name } = cloneProject(t, 'migrations');
  const base = commitFile(clone, 'README.md', 'start\n');
  const head = commitFile(clone, 'notes.txt', 'plain text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--repo', name, '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.some((m) => m.category === 'migrations'), JSON.stringify(r.matches));

  // the same file in the project's own repository under a neutral path says nothing
  const rootBase = commitFile(repo, 'README.md', 'start\n');
  const rootHead = commitFile(repo, 'docs/notes.txt', 'plain text\n');
  const plain = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '2', '--base', rootBase, '--head', rootHead]);
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.deepEqual(plain.matches, []);
});

test('risk-check run --repo: a directory that is not an ignored nested repository is refused and leaves no record', (t) => {
  const { repo, dir, clone } = cloneProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  mkdirSync(join(repo, 'docs'));
  for (const bad of ['docs', 'tests/', '../tests', 'nowhere']) {
    const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--repo', bad, '--base', base, '--head', base]);
    assert.equal(r.ok, false, `${bad}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'bad-args', bad);
  }
  assert.deepEqual(riskRecords(dir), []);
});

test('risk-check run --repo: --staged scans the clone\'s index against its base', (t) => {
  const { repo, dir, clone, name } = cloneProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  stageFile(clone, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--repo', name, '--base', base, '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.some((m) => m.category === 'auth'), JSON.stringify(r.matches));
  assert.deepEqual([r.staged, r.repo, r.base_id], [true, name, base]);
  assert.equal(riskRecords(dir)[0].repo, name);
});

test('risk-check run: a call with no --repo leaves a record and an envelope with no `repo` field', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  const head = commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', head]);
  assert.equal('repo' in r, false, JSON.stringify(r));
  assert.equal('repo' in riskRecords(dir)[0], false);
});

// --- the `risk-check status` gate ---------------------------------------------

/**
 * FROZEN LITERALS, not a read of `.planning/trace.jsonl`, and that is the point
 * of them. These are the real bytes this repository's record held for phase 1 on
 * 2026-08-15 - one `cad-executor` dispatch closed by a CHECKPOINT, a second
 * closed by a RETURN, under one `phase_start` anchor - at a commit where no
 * `risk_check` event existed anywhere, because the seam did not exist. Reading
 * them from disk would make the evidence arm ("this check reports the omission
 * that was actually there") evaporate the moment task 4's wiring starts writing
 * records, which is exactly what it must survive.
 */
const FROZEN_PHASE_1 = [
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:13:18.573Z","family":"lifecycle","event":"phase_start","sha":"ae5ca09"}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:13:21.869Z","family":"lifecycle","event":"dispatch","plan":"1","role":"cad-executor","read":["CLAUDE.md",".planning/PROJECT.md",".planning/phases/1/CONTEXT.md",".planning/phases/1/PLAN.md"]}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:13:21.873Z","family":"routing","event":"resolve","role":"cad-executor","stakes":"shipped","agent":"cad-executor","model":"opus","effort":"high","escalated":false,"pinned":false,"attempt":1,"warning_count":1}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:22:22.335Z","family":"lifecycle","event":"checkpoint","plan":"1","detail":"structural checkpoint at task 2: verify clauses mutually exclusive","role":"cad-executor","tokens":133860}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:34:27.371Z","family":"lifecycle","event":"dispatch","plan":"1","role":"cad-executor","read":[".planning/PROJECT.md",".planning/phases/1/CONTEXT.md",".planning/phases/1/PLAN.md",".planning/phases/1/reports/plan-1.md"]}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:34:27.372Z","family":"routing","event":"resolve","role":"cad-executor","stakes":"shipped","agent":"cad-executor","model":"opus","effort":"high","escalated":false,"pinned":false,"attempt":1,"warning_count":1}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:45:06.939Z","family":"lifecycle","event":"return","plan":"1","role":"cad-executor","tokens":136898}',
];

/** The two ends of the range a fixture owes for a plan, as full ids, so a record matches without a git read. */
const ID_A = 'a'.repeat(40);
const ID_B = 'b'.repeat(40);

/**
 * The phase ranges file a fixture's plans owe, written where `plan-range` writes it. A fixture's frozen trace says
 * which plans ran by their executor's closes, and each such plan owes the one range ID_A..ID_B, so the frozen bytes
 * keep naming the plans the gate holds to a record.
 * @param {string} dir @param {string[]} lines @param {{plan: string, first: string, last: string}[]} [owed]
 */
function oweRanges(dir, lines, owed) {
  // read by pattern, not parsed: the census below holds this file to matching nothing the detector reads
  const closes = lines.filter((l) => l.includes('"family":"lifecycle"') && l.includes('"role":"cad-executor"')
    && /"event":"(return|checkpoint)"/.test(l));
  const ran = [...new Set(closes.map((l) => (/"plan":"([^"]+)"/.exec(l) || [])[1]).filter(Boolean))];
  const ranges = owed ?? ran.map((plan) => ({ plan, first: ID_A, last: ID_B }));
  if (!ranges.length) return;
  mkdirSync(join(dir, 'phases', '1', 'records'), { recursive: true });
  writeFileSync(join(dir, 'phases', '1', 'records', 'ranges.json'), `${JSON.stringify({ ranges }, null, 2)}\n`);
  ensureRoadmap(dir);
}

/** A `.planning` fixture holding the given trace lines. No git repo: `status`
 * reads the record and the phase's ranges file and nothing else. */
function traceFixture(t, lines, owed) {
  const dir = join(temp(t, 'cad-risk-status-'), '.planning');
  mkdirSync(dir, { recursive: true });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${lines.join('\n')}\n`);
  oweRanges(dir, lines, owed);
  return dir;
}

/** One `outcome`/`risk_check` line, as `risk-check run` writes it. `extra`
 * overrides the VERDICT fields, because a record is not the same thing as a
 * check: `run` appends on every path past argument validation, so a
 * `checked:false` line is on disk whenever a git read failed. */
const recordLine = (plan, base, head, extra = {}) => JSON.stringify({
  corr: '1-ae5ca09', phase: '1', ts: '2026-08-15T18:46:00.000Z',
  family: 'outcome', event: 'risk_check', plan, base, head, base_id: ID_A, head_id: ID_B,
  checked: true, categories: ['secrets'], matches: [], inconclusive: false,
  ...extra,
});

/**
 * One `outcome` RECEIPT for the blocking `risk_surface` fire, as
 * references/triage-gate.md and references/review-triggers.md write it: the
 * event NAME is the outcome the fire settled at, and the trigger rides the
 * STRUCTURED field a reader can join on rather than the free-text `detail`
 * (D-12). `extra` overrides the identity fields, which is how the wrong-corr
 * and wrong-trigger rows below are built.
 */
const receiptLine = (event, plan, extra = {}) => JSON.stringify({
  corr: '1-ae5ca09', phase: '1', ts: '2026-08-15T18:47:00.000Z',
  family: 'outcome', event, plan, trigger: 'risk_surface', base: ID_A, sha: ID_B,
  ...extra,
});

/**
 * The four outcome names a blocking fire can settle at, copied here as a
 * LITERAL rather than imported from the seam. The rows below exist to pin this
 * vocabulary; a test that read it out of the implementation would agree with
 * whatever the implementation currently says, including a version that honours
 * `adjudication` alone.
 */
const RECEIPTS = ['adjudication', 'rearm', 'gate_pass', 'override'];

/** `risk-check status` against a fixture; its one JSON line and its exit code.
 * `cwd` matters on the RANGE arm alone: identity is the resolved commit pair,
 * so that arm resolves its refs against the repository it runs in. */
function riskStatus(dir, args, cwd) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'risk-check', 'status', ...args],
      { encoding: 'utf8', ...(cwd ? { cwd } : {}) });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...parseJson(stdout), _exit: code };
}

/** A `.planning` fixture inside a REAL git repo, holding the given trace lines.
 * The range arm of `status` resolves refs to commit ids, so any row naming a
 * range needs commits to resolve against - a fixture with no repo can only
 * exercise the phase-wide arm. */
function repoFixture(t, lines) {
  const { repo, dir } = riskRepo(t);
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${lines.join('\n')}\n`);
  return { repo, dir };
}

test('risk-check status: a completed range with no record refuses, naming the plan', (t) => {
  // The evidence arm. These are the bytes the record actually held, and the
  // omission this check reports is the one that was actually there.
  const dir = traceFixture(t, FROZEN_PHASE_1);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.equal(r._exit, 1);
  assert.deepEqual(r.missing, ['1']);
  assert.match(r.hint, /risk-check run/);
});

test('risk-check status: appending the plan-1 record makes the identical call pass', (t) => {
  const dir = traceFixture(t, [...FROZEN_PHASE_1, recordLine('1', 'ae5ca09', 'HEAD')]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans.length, 1);
  assert.equal(r.plans[0].state, 'recorded');
  // The record's own refs ride the row, so a stale one is visible rather than
  // silently counted on the phase-wide arm. `staged: false` is the reader's
  // NORMALIZED reading of a row that carries no such field - the same
  // absence-is-not-a-verdict rule `empty: false` above it already states - and
  // it rides the reported shape because the scope a row was written over is
  // what decides whether a staged ask may match it. `index_id: null` is that
  // same normalization for the staged scope's OTHER end: a ref range has no
  // index end at all, so null here reads as "not an index", and on a staged row
  // it reads as "no identity", which is a row no staged ask can match.
  assert.deepEqual(r.plans[0].records,
    [{
      base: 'ae5ca09', head: 'HEAD', base_id: ID_A, head_id: ID_B, staged: false, index_id: null,
      checked: true, inconclusive: false, matches: [], empty: false,
    }]);
});

test('risk-check status: an EMPTY committed range is `recorded`, not `risk-record-missing`', (t) => {
  // AC2, end to end: the record is written by the SEAM rather than by hand, so
  // reverting the run-side split reddens this row. The deadlock it pins:
  // `/cad-execute --rerun` over a phase whose tasks are all already satisfied
  // commits nothing, the range is `HEAD..HEAD`, and the gate refused
  // `risk-record-missing` on a check that had in fact run - with no argv that
  // could clear it, because re-running the detector wrote the same record.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  commitFile(repo, 'README.md', 'start\n');
  const run = riskCheck(repo, dir,
    ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--head', 'HEAD']);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.empty, true, JSON.stringify(run));

  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', 'HEAD', '--head', 'HEAD'], repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans.length, 1, JSON.stringify(r.plans));
  assert.equal(r.plans[0].state, 'recorded', JSON.stringify(r.plans[0]));
  // The row says WHY it is recorded with nothing matched, which is the whole
  // reason the flag is reported rather than only consumed.
  assert.equal(r.plans[0].records[0].empty, true, JSON.stringify(r.plans[0].records));
  assert.equal(r.plans[0].records[0].checked, true);
  assert.equal(r.plans[0].records[0].inconclusive, false);
  // An empty range is not a FIRED range, so no receipt is required for it and
  // none was written: the pass is by not firing, never by inheriting a receipt.
  assert.equal(r.missing, undefined);
});

test('risk-check status: a PRE-FIX empty-range record still refuses - an absent flag is not empty', (t) => {
  // D-03. The 69 `outcome/risk_check` events already on this repository's trace
  // carry the old shape, and a reader that treated an absent flag as empty
  // would retroactively clear every one of them.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked');
  assert.equal(r.plans[0].records[0].empty, false,
    'a record written before the split read as an empty range');
  assert.deepEqual(r.missing, ['1']);
});

test('risk-check status: a checkpoint AND a return for one plan report it once, not twice', (t) => {
  const dir = traceFixture(t, [...FROZEN_PHASE_1, recordLine('1', 'ae5ca09', 'HEAD')]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.plans.length, 1, JSON.stringify(r.plans));
  assert.equal(r.plans[0].plan, '1');
  assert.equal(r.plans[0].state, 'recorded');
});

test('risk-check status: a record from an earlier, narrower range is STALE, not satisfaction', (t) => {
  // execute.md's "re-dispatch the remainder" arm is exactly the case: the plan
  // number matches, the range does not, and passing on it would clear a range
  // nothing ever checked.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, recordLine('1', a, b, { base_id: a, head_id: b })].join('\n')}\n`);

  const stale = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', c], repo);
  assert.equal(stale.ok, false, JSON.stringify(stale));
  assert.equal(stale._exit, 1);
  assert.equal(stale.plans[0].state, 'stale');
  assert.deepEqual(stale.plans[0].wanted, { base: a, head: c, base_id: a, head_id: c });

  const matched = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(matched.ok, true, JSON.stringify(matched));
  assert.equal(matched._exit, 0);
});

test('risk-check status: a record left under `--head HEAD` does not satisfy a LATER HEAD', (t) => {
  // Range identity is the resolved COMMIT PAIR, never the ref spelling.
  // workflows/execute.md documents `--head HEAD` for both the run and the
  // status call, so this is the live path: a gate fix or a continuation commit
  // landing between them was never scanned, and a spelling compare would still
  // report `recorded`.
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/one.md', 'one\n');
  const run = riskCheck(repo, dir,
    ['run', '--phase', '1', '--plan', '1', '--base', a, '--head', 'HEAD']);
  assert.equal(run.ok, true, JSON.stringify(run));

  const before = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', 'HEAD'], repo);
  assert.equal(before.ok, true, JSON.stringify(before));

  // The commit the record never saw.
  commitFile(repo, 'src/auth/login.ts', `const c = ${JWT_CALL}(raw, KEY);\n`);
  const after = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', 'HEAD'], repo);
  assert.equal(after.ok, false,
    `a record left under an earlier HEAD satisfied a wider one: ${JSON.stringify(after)}`);
  assert.equal(after._exit, 1);
  assert.equal(after.plans[0].state, 'stale');
});

test('risk-check status: a ref that cannot be resolved is a refusal, never a match', (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/one.md', 'one\n');
  riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', a, '--head', 'HEAD']);
  const r = riskStatus(dir,
    ['--phase', '1', '--plan', '1', '--base', a, '--head', 'no-such-ref'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unresolved-range', JSON.stringify(r));
  assert.equal(r._exit, 1);
});

test('risk-check status: a STAGED run is the record a staged ask finds', (t) => {
  // The other half of the locked OQ-1 answer. `run` can record a staged scope,
  // so the gate that reports on records has to be able to ask about one - a
  // staged run nothing could find would be written and then demanded again.
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const run = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(run.ok, true, JSON.stringify(run));
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'recorded', JSON.stringify(r.plans[0]));
  assert.equal(r.plans[0].wanted.staged, true, JSON.stringify(r.plans[0].wanted));
  assert.equal(r.plans[0].wanted.head_id, null);
  // The index the ask was ABOUT rides `wanted` beside the base, so a reader of
  // a refusal can see which two ends were asked for.
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  assert.equal(r.plans[0].wanted.index_id, tree, JSON.stringify(r.plans[0].wanted));
});

test('risk-check status: a staged record does not answer for a LATER index', (t) => {
  // THE MUTABLE END. HEAD does not move when a file is staged, so a record
  // identified by its base and the word `staged` alone was satisfied by every
  // later index over that same base: run the detector over a benign index, then
  // stage the risky change, and the gate answered `recorded` for contents
  // nothing had ever read - the widened-range bypass, in the one scope whose
  // second end is not a commit.
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'docs/notes.md', 'text\n');
  const run = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.deepEqual(run.matches, [], JSON.stringify(run.matches));
  const ask = ['--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged'];
  const before = riskStatus(dir, ask, repo);
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.equal(before.plans[0].state, 'recorded', JSON.stringify(before.plans[0]));

  // The index moves and HEAD does not - no commit, so the base id is unchanged.
  stageFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const after = riskStatus(dir, ask, repo);
  assert.equal(after.ok, false, JSON.stringify(after));
  assert.equal(after.reason, 'risk-record-missing', JSON.stringify(after));
  assert.equal(after.plans[0].state, 'stale', JSON.stringify(after.plans[0]));

  // And the answer the refusal sends the caller to: re-running the detector
  // over the index that actually exists finds what the stale record never saw.
  const again = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.ok(again.matches.some((m) => m.category === 'auth'), JSON.stringify(again.matches));
});

test('risk-check status: a staged record carrying NO index id is never a match', (t) => {
  // The legacy arm, and the same safe direction the resolved commit ids take:
  // a record that cannot say which index it read has no identity to bind to, so
  // it reports `stale` and the range is re-run rather than passing on a base
  // that any number of indexes share. The row is written by the SEAM and then
  // stripped, so it is otherwise exactly what a run leaves.
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'docs/notes.md', 'text\n');
  const run = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(run.ok, true, JSON.stringify(run));
  const stripped = traceLines(dir).map((e) => {
    if (e.family === 'outcome' && e.event === 'risk_check') delete e.index_id;
    return JSON.stringify(e);
  });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${stripped.join('\n')}\n`);
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing', JSON.stringify(r));
  assert.equal(r.plans[0].state, 'stale', JSON.stringify(r.plans[0]));
});

test('risk-check status: a REF-RANGE record does not satisfy a STAGED ask', (t) => {
  // Two different scopes over the same base are two different diffs. Letting
  // the committed one answer for the index would clear a staged change nothing
  // ever read - the widened-range bypass in another spelling.
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/one.md', 'one\n');
  riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', base, '--head', 'HEAD']);
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing', JSON.stringify(r));
});

test('risk-check status: both scopes together, and a staged ask with no --plan, are refused', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const both = riskStatus(dir,
    ['--phase', '1', '--plan', '1', '--base', 'HEAD', '--head', 'HEAD', '--staged'], repo);
  assert.equal(both.ok, false, JSON.stringify(both));
  assert.equal(both.reason, 'bad-args', JSON.stringify(both));
  // A half-named scope reads as the phase-wide arm if it is let through, and
  // then passes on a record some other range left.
  const planless = riskStatus(dir, ['--phase', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(planless.ok, false, JSON.stringify(planless));
  assert.equal(planless.reason, 'bad-args', JSON.stringify(planless));
});

test('risk-check status: a staged ask whose base does not resolve refuses, naming `base`', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', 'no-such-ref', '--staged'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unresolved-range', JSON.stringify(r));
  assert.equal(r.staged, true, JSON.stringify(r));
  assert.match(r.detail, /^base\b/, r.detail);
});

test('risk-check run: the record carries the resolved commit ids beside the spellings', (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', a, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  // The caller's spelling stays, for the reader; the id is what identity is.
  assert.equal(r.head, 'HEAD');
  assert.equal(r.base_id, a, JSON.stringify(r));
  assert.equal(r.head_id, b, JSON.stringify(r));
  const rec = riskRecords(dir)[0];
  assert.equal(rec.head, 'HEAD');
  assert.equal(rec.base_id, a);
  assert.equal(rec.head_id, b);
});

test('risk-check status: a record whose git read FAILED is not a check, and does not satisfy', (t) => {
  // The record `risk-check run` leaves on its git-failure path: `ok:false`,
  // `checked:false`, and the line on disk saying the check was ATTEMPTED. A
  // status that found the ref pair and reported `recorded` would pass
  // completion on a check that never read a diff - the exact state RSK-02
  // exists to refuse.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked');
  assert.equal(r.plans[0].records[0].checked, false,
    'the verdict fields were dropped off the row, so a reader cannot see why');
  assert.deepEqual(r.missing, ['1']);
});

test('risk-check status: a NAMED range whose only record is unchecked is refused too', (t) => {
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FROZEN_PHASE_1,
    recordLine('1', a, b, { base_id: a, head_id: b, checked: false, inconclusive: true })].join('\n')}\n`);
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked',
    'a matching ref pair on an unchecked record read as satisfaction');
});

test('risk-check status: an INCONCLUSIVE record satisfies the RECORD half, with the flag on the row', (t) => {
  // The deliberate other half, and the opposite call from `checked:false`. A
  // `checked:true, inconclusive:true` record is a COMPLETED check - the seam
  // read the range and honestly reported that part of it cannot be judged - so
  // it satisfies the record half of this gate and rides the row with the flag
  // visible. Refusing it as `unchecked` would make a range holding a binary
  // file or a submodule bump permanently unrecordable.
  // What it does NOT do since GAT-04 is clear the gate on its own: an
  // unjudged range is a FIRED range, so the fire's own receipt is required
  // beside the record and is supplied here. The row below
  // ('an INCONCLUSIVE range still needs the fire receipt') is the same fixture
  // without it.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { inconclusive: true }),
    receiptLine('adjudication', '1')]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans[0].state, 'recorded');
  assert.equal(r.plans[0].records[0].inconclusive, true,
    'the row hides that the range was never judged');
});

test('risk-check status: a phase with no completed executor range is ok:true and empty', (t) => {
  // Nothing to require is not a failure - a gate that refused here would block
  // the first plan of every phase.
  const dir = traceFixture(t, [FROZEN_PHASE_1[0]]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.plans, []);
});

test('risk-check status: the range triple is all three or none', (t) => {
  const dir = traceFixture(t, [...FROZEN_PHASE_1, recordLine('1', 'refA', 'refB')]);
  const half = riskStatus(dir, ['--phase', '1', '--plan', '1']);
  assert.equal(half.ok, false, JSON.stringify(half));
  assert.equal(half.reason, 'bad-args');
});

/** A clone project whose trace holds the phase-1 start, so a `run` and a `status` here share one corr. */
function cloneStatusProject(t) {
  const made = cloneProject(t);
  mkdirSync(recordsDir(made.dir), { recursive: true });
  writeFileSync(join(recordsDir(made.dir), 'trace.jsonl'), `${FROZEN_PHASE_1[0]}\n`);
  return made;
}

test('risk-check status --repo: a matched clone range is refused until its fire receipt is recorded, then passes', (t) => {
  const { repo, dir, clone, name } = cloneStatusProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  const head = commitFile(clone, 'src/auth/login.ts', AUTH_MODULE);
  const ran = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--repo', name, '--base', base, '--head', head]);
  assert.equal(ran.ok, true, JSON.stringify(ran));
  const ask = ['--phase', '1', '--plan', '1', '--repo', name, '--base', base, '--head', head];

  const before = riskStatus(dir, ask, repo);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.reason, 'risk-fire-missing');
  assert.equal(before.plans[0].state, 'unfired');
  assert.equal(before.plans[0].wanted.repo, name);
  assert.equal(before.plans[0].records[0].repo, name);

  appendFileSync(join(recordsDir(dir), 'trace.jsonl'), `${receiptLine('adjudication', '1', { sha: head, base })}\n`);
  const after = riskStatus(dir, ask, repo);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after.plans[0].state, 'recorded');
});

test('risk-check status --repo: a record of the other repository never answers the ask, either way round', (t) => {
  const { repo, dir, clone, name } = cloneStatusProject(t);
  const a = commitFile(clone, 'README.md', 'start\n');
  const b = commitFile(clone, 'docs/one.md', 'one\n');
  // other bytes than the clone's commits, or the two repositories would hold the same ids
  const pa = commitFile(repo, 'README.md', 'project start\n');
  const pb = commitFile(repo, 'docs/one.md', 'project one\n');
  appendFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[
    recordLine('1', a, b, { base_id: a, head_id: b }),
    recordLine('1', pa, pb, { base_id: pa, head_id: pb, repo: name }),
  ].join('\n')}\n`);

  // the project's record holds the clone's ids and names no repository
  const clones = riskStatus(dir, ['--phase', '1', '--plan', '1', '--repo', name, '--base', a, '--head', b], repo);
  assert.equal(clones.ok, false, JSON.stringify(clones));
  assert.equal(clones.plans[0].state, 'stale');
  // the clone's record holds the project's ids and names the clone
  const project = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', pa, '--head', pb], repo);
  assert.equal(project.ok, false, JSON.stringify(project));
  assert.equal(project.plans[0].state, 'stale');
});

test('risk-check status --repo: with no named range it is refused, since the phase-wide answer names no repository', (t) => {
  const { repo, dir, name } = cloneStatusProject(t);
  const r = riskStatus(dir, ['--phase', '1', '--repo', name], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
});

// --- a clone fire settles: adjudication takes the repository too ---------------

const FIRE_SPRINT = '.planning/agile/sprints/1/sprint.json';
const FIRE_STORY = '.planning/agile/stories/ST-9.json';
const FIRE_HOME = 'agile/stories/ST-9.json.records';

/** A clone project on the agile path, holding the sprint and story files a story's fire names. */
function cloneStoryProject(t) {
  const made = cloneProject(t);
  assert.equal(markAgile(made.dir).ok, true);
  mkdirSync(join(made.dir, 'agile', 'sprints', '1'), { recursive: true });
  mkdirSync(join(made.dir, 'agile', 'stories'), { recursive: true });
  writeFileSync(join(made.repo, FIRE_SPRINT), `${JSON.stringify({ number: 1, epic: '', stories: [], status: 'building', review: '' })}\n`);
  writeFileSync(join(made.repo, FIRE_STORY), '{}\n');
  return made;
}

/** One planning call inside the project, answered as the JSON line it prints. */
function planningIn(repo, args) {
  let stdout;
  try {
    stdout = execFileSync('node', [PLANNING, ...args],
      { encoding: 'utf8', cwd: repo, env: { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL } });
  } catch (e) { stdout = e.stdout; }
  return parseJson(stdout);
}

/** The clone's range: a base, `src.js` the payload cites, then an auth module that trips a surface. */
function cloneFireRange(clone) {
  const base = commitFile(clone, 'README.md', 'start\n');
  commitFile(clone, 'src.js', 'let x = 2;\n');
  const head = commitFile(clone, 'src/auth/login.ts', AUTH_MODULE);
  return { base, head, range: `${base.slice(0, 7)}-${head.slice(0, 7)}` };
}

const adjudicateArgs = (r, name, payload) => ['adjudication', '--sprint', FIRE_SPRINT, '--story', FIRE_STORY,
  '--trigger', 'risk_surface', '--discriminator', r.range, '--repo', name, '--base', r.base, '--head', r.head, '--payload', payload];

test('adjudication --repo: a clone fire leaves its record in the project, naming the clone, citations checked there', (t) => {
  const { repo, clone, name } = cloneStoryProject(t);
  const r = cloneFireRange(clone);
  const adj = planningIn(repo, adjudicateArgs(r, name, adjPayloadFile(repo, adjPayload())));
  assert.equal(adj.ok, true, JSON.stringify(adj));
  assert.deepEqual([adj.repo, adj.base_id, adj.head_id], [name, r.base, r.head]);
  assert.deepEqual(adj.citations, { checked: true, missing: 0 });
  assert.equal(adj.record, `${FIRE_HOME}/ADJUDICATION-risk_surface-${r.range}.json`);
  const rec = parseJson(readFileSync(join(repo, '.planning', adj.record), 'utf8'));
  assert.deepEqual([rec.repo, rec.citations.checked], [name, true]);
  assert.equal(rec.entries.some((e) => e.citation_missing), false);
});

test('adjudication --repo: the fire settles, so risk-check status --repo passes over the clone range', (t) => {
  const { repo, clone, name } = cloneStoryProject(t);
  const r = cloneFireRange(clone);
  const scope = ['--sprint', FIRE_SPRINT, '--story', FIRE_STORY];
  const ran = planningIn(repo, ['risk-check', 'run', ...scope, '--repo', name, '--base', r.base, '--head', r.head]);
  assert.ok(ran.ok && ran.matches.length > 0, JSON.stringify(ran));
  const ask = ['risk-check', 'status', ...scope, '--repo', name, '--base', r.base, '--head', r.head];
  assert.equal(planningIn(repo, ask).ok, false);

  assert.equal(planningIn(repo, adjudicateArgs(r, name, adjPayloadFile(repo, adjPayload()))).ok, true);
  const detail = join(repo, 'detail.txt');
  writeFileSync(detail, 'risk_surface: 1 survivors; voices openai\n');
  const receipt = planningIn(repo, ['trace', 'append', ...scope, '--family', 'outcome', '--event', 'adjudication',
    '--trigger', 'risk_surface', '--base', r.base, '--sha', r.head, '--raised', '1', '--survivors', '1',
    '--downgraded', '0', '--refuted', '0', '--detail-file', detail]);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  const after = planningIn(repo, ask);
  assert.equal(after.ok, true, JSON.stringify(after));
});

test('adjudication --repo: a directory that is no ignored clone is refused with no record, and a tracked fix_file is refused', (t) => {
  const { repo, clone, name } = cloneStoryProject(t);
  const r = cloneFireRange(clone);
  const refused = planningIn(repo, adjudicateArgs(r, 'docs', adjPayloadFile(repo, adjPayload())));
  assert.deepEqual([refused.ok, refused.reason], [false, 'bad-args'], JSON.stringify(refused));

  const payload = adjPayload();
  const ruling = payload.voices[0].rulings[0];
  delete ruling.fix_commit;
  ruling.fix_file = 'src.js';
  const tracked = planningIn(repo, adjudicateArgs(r, name, adjPayloadFile(repo, payload)));
  assert.deepEqual([tracked.ok, tracked.reason], [false, 'fix-file-tracked'], JSON.stringify(tracked));
  assert.equal(existsSync(join(repo, '.planning', FIRE_HOME)), false);
});

// --- build.md runs the risk step for every entry of a story's range -------------

test('build.md makes the risk step for a clone\'s entry with its --repo, and leaves the diff review to the project\'s entries', () => {
  const file = (name) => ({ build: 'build.md', risk: 'build-review.md', unfinished: 'build-unfinished.md' })[name];
  const step = (name) => readFileSync(join(HERE, '..', 'workflows', file(name)), 'utf8').match(new RegExp(`<step name="${name}">[\\s\\S]*?</step>`))[0];
  const risk = step('risk');
  // 1: a run and a status call form for a clone, each carrying the flag
  assert.match(risk, /risk-check run [^\n]*--repo <dir>[^\n]*--base <that clone's base> --head <that clone's head>/);
  assert.match(risk, /risk-check status [^\n]*--repo <dir>[^\n]*--base <that clone's base> --head <that clone's head>/);
  // 2: the unfinished-story gate asks its status for a clone's entry the same way
  assert.match(step('unfinished'), /risk-check status [^\n]*--repo <dir>[^\n]*--base <first> --head <last>/);
  // 3: the risk step takes every entry now, and the diff review still only the project's
  const build = step('build');
  assert.doesNotMatch(build, /The risk step and the `diff` review,[^.]*take the entries with no `repo`/);
  assert.match(build, /The risk step, in steps 5e, 5f and 9a,\s+takes every entry, a clone's with `--repo <dir>` naming its `repo`/);
  assert.match(build, /The `diff` review,\s+in steps 5e, 5f, 9b and 11, takes the entries with no `repo`/);
  // 4: a clone fire's record is written with the flag, a clean settle included
  assert.match(risk, /adjudication\s+record is written with `--repo <dir>`, at every settle, a clean one included/);
  // 5: the clone's diff names both ends
  assert.match(risk, /git -C <dir> diff <that clone's base> <that clone's head>/);
});

test('risk-check status: a named range is required even when its return never landed', (t) => {
  const { repo, dir } = repoFixture(t, [FROZEN_PHASE_1[0]]);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const r = riskStatus(dir, ['--phase', '1', '--plan', '2', '--base', a, '--head', b], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.missing, ['2']);
});

/**
 * FROZEN LITERALS from a PREVIOUS milestone's phase 1, the same way
 * FROZEN_PHASE_1 is frozen. These are the real bytes this repository's record
 * held on 2026-08-14, under the v3.4.x cycle's own `phase_start` anchor
 * (`3a24ad9`): a `cad-executor` bracket for a plan 2 that closed months of
 * commits before the `risk_check` event existed at all, and which no record can
 * ever be written for. `.planning/trace.jsonl` is append-only for the life of
 * the project and phase numbers restart every milestone, so these lines answer
 * to `--phase 1` forever.
 */
const PRIOR_CYCLE_PHASE_1 = [
  '{"corr":"1-3a24ad9","phase":"1","ts":"2026-08-14T18:00:17.706Z","family":"lifecycle","event":"phase_start","sha":"3a24ad9"}',
  '{"corr":"1-3a24ad9","phase":"1","ts":"2026-08-14T18:47:43.071Z","family":"lifecycle","event":"dispatch","plan":"2","role":"cad-executor","read":[".planning/PROJECT.md",".planning/phases/1/CONTEXT.md",".planning/phases/1/PLAN-2.md"]}',
  '{"corr":"1-3a24ad9","phase":"1","ts":"2026-08-14T19:01:45.310Z","family":"lifecycle","event":"return","plan":"2","role":"cad-executor","tokens":164326}',
];

/**
 * The line that CLOSES the prior cycle, frozen from the same record: phase 1's
 * `uat_verdict` `complete` under the v3.4.x anchor. It is a separate const
 * rather than a fourth entry in PRIOR_CYCLE_PHASE_1 because the blanket-pass
 * row below re-stamps that array with `.slice(1)`, and a sign-off carried into
 * THIS run's id would bound the cycle at its own timestamp.
 */
const PRIOR_CYCLE_SIGNOFF =
  '{"corr":"1-3a24ad9","phase":"1","ts":"2026-08-14T20:09:19.374Z","family":"outcome","event":"uat_verdict","detail":"complete"}';

/** A second `/cad-execute` invocation of the SAME cycle: a fresh anchor, taken
 * at whatever HEAD the first invocation's commits left behind, and one
 * completed plan under it. */
const SECOND_INVOCATION = [
  '{"corr":"1-bbbbbbb","phase":"1","ts":"2026-08-15T19:00:00.000Z","family":"lifecycle","event":"phase_start","sha":"bbbbbbb"}',
  '{"corr":"1-bbbbbbb","phase":"1","ts":"2026-08-15T19:02:00.000Z","family":"lifecycle","event":"dispatch","plan":"2","role":"cad-executor","read":[".planning/phases/1/PLAN-2.md"]}',
  '{"corr":"1-bbbbbbb","phase":"1","ts":"2026-08-15T19:10:00.000Z","family":"lifecycle","event":"return","plan":"2","role":"cad-executor","tokens":40000}',
];

test('risk-check status: an EARLIER invocation of the same cycle is still required', (t) => {
  // The regression the newest-anchor scope introduced. execute.md re-anchors at
  // `git rev-parse --short HEAD` on every invocation, so a phase resumed after
  // a checkpoint or a session death takes a second id once its first commits
  // land. Scoped to that newest id alone, everything the FIRST invocation
  // completed silently stopped being required - the same silence this gate
  // exists to break, arriving as an exemption rather than an absence.
  const dir = traceFixture(t, [
    ...FROZEN_PHASE_1,                              // invocation 1 completed plan 1
    ...SECOND_INVOCATION,                           // invocation 2 completed plan 2
    recordLine('2', 'bbbbbbb', 'HEAD', { corr: '1-bbbbbbb', ts: '2026-08-15T19:11:00.000Z' }),
  ]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.reason, 'risk-record-missing');
  // Plan 1, completed under the SUPERSEDED anchor, and unrecorded. Plan 2 is
  // recorded and is not in the list.
  assert.deepEqual(r.missing, ['1']);
  const late = r.plans.find((/** @type {any} */ p) => p.plan === '2');
  assert.equal(late.state, 'recorded', JSON.stringify(late));
});

test('risk-check status: a PARTIAL verdict is not a bound', (t) => {
  // A partial UAT session is the MIDDLE of a cycle, not its close. Bounding on
  // one would exempt every range completed before the session that failed -
  // precisely the work a partial verdict says is unfinished.
  const partial =
    '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:58:40.563Z","family":"outcome","event":"uat_verdict","detail":"partial"}';
  const dir = traceFixture(t, [
    ...FROZEN_PHASE_1, partial,
    ...SECOND_INVOCATION,
    recordLine('2', 'bbbbbbb', 'HEAD', { corr: '1-bbbbbbb', ts: '2026-08-15T19:11:00.000Z' }),
  ]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.missing, ['1']);
});

test('risk-check status: an UNREADABLE sign-off is not a bound', (t) => {
  // The fail-OPEN direction, which is the only one that matters on a gate.
  // Comparing raw `ts` strings let a sign-off stamped 'zzzz' sort above every
  // real ISO timestamp, so every completed range in the file fell before the
  // bound and the phase reported clean with no rows at all - the gate answering
  // "nothing to require" because it could not read one line.
  const junk =
    '{"corr":"1-ae5ca09","phase":"1","ts":"zzzz","family":"outcome","event":"uat_verdict","detail":"complete"}';
  const dir = traceFixture(t, [...FROZEN_PHASE_1, junk]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.deepEqual(r.missing, ['1']);
});

test('risk-check status: scoping to this run is not a blanket pass - the CURRENT corr still refuses', (t) => {
  // The same two bracket lines, re-stamped under this run's id and nothing
  // else changed, so the correlation id is the only thing between the row
  // above and this refusal. Without this row the scope could be widened to
  // "ignore every bracket" and the suite above would stay green.
  const thisRun = PRIOR_CYCLE_PHASE_1.slice(1).map((l) => l.replaceAll('1-3a24ad9', '1-ae5ca09'));
  const dir = traceFixture(t, [...FROZEN_PHASE_1, ...thisRun, recordLine('1', 'ae5ca09', 'HEAD')]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.reason, 'risk-record-missing');
  assert.deepEqual(r.missing, ['2']);
});

test('risk-check status: a record left under a PREVIOUS cycle does not satisfy this run', (t) => {
  // The records are scoped to the cycle: a plan-1 record written before the last
  // sign-off would otherwise clear this run's plan 1 - a forgeable gate.
  const stale = recordLine('1', 'ae5ca09', 'HEAD', { corr: '1-3a24ad9', ts: '2026-08-14T19:30:00.000Z' });
  const dir = traceFixture(t, [...PRIOR_CYCLE_PHASE_1, PRIOR_CYCLE_SIGNOFF, stale, ...FROZEN_PHASE_1], [{ plan: '1', first: ID_A, last: ID_B }]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.deepEqual(r.missing, ['1']);
});

// --- the fire's own receipt (GAT-04) -----------------------------------------
//
// WATCHED FAILING AT d30ed50, this plan's unpatched baseline. Observed there:
// a fixture holding one completed `cad-executor` bracket for plan 1 and one
// `risk_check` record with `checked: true` and `matches: ["secrets",
// "migrations"]`, and no outcome event of any kind, answered
// `{"ok":true,...,"state":"recorded"}` with exit 0. The detector had matched a
// risk surface, nothing said the blocking `risk_surface` fire ever happened,
// and the gate reported success.
//
// The rule these rows pin: proving the range was READ and RECORDED is not
// proving the fire HAPPENED. A coordinator can run the detector, read the
// match, skip the fire and still be cleared - which is the whole of GAT-04.
// So a FIRED range (non-empty `matches`, or `inconclusive: true`) needs a
// second receipt under the same correlation id and plan, naming
// `risk_surface` in the structured `trigger` field.

test('risk-check status: a MATCHED range with no fire receipt is refused', (t) => {
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.deepEqual(r.missing, ['1']);
  assert.equal(r.plans[0].state, 'unfired');
  // The tokens ride the row, so a reader can see WHY a receipt was demanded
  // rather than only that one was.
  assert.deepEqual(r.plans[0].records[0].matches, ['secrets']);
  // The hint names the FIRE, not `risk-check run`: the record is already there,
  // and sending this caller back to the detector would have it redo the half it
  // did and refuse identically a second time.
  assert.match(r.hint, /risk_surface/);
  assert.doesNotMatch(r.hint, /risk-check run/);
});

// ONE test() per receipt name, generated rather than looped inside a single
// test(): a sequential loop reports the LOOP's count, so a name that never ran
// would still look green - and "an implementation that honours `adjudication`
// alone" is exactly the shape these rows exist to redden.
for (const name of RECEIPTS) {
  test(`risk-check status: an outcome \`${name}\` clears a matched range`, (t) => {
    // `override` is the one receipt written on the coordinator's own say-so, so
    // it is the one that must carry a reason; the other three are a review's
    // settled outcome and need none.
    const dir = traceFixture(t, [...FROZEN_PHASE_1,
      recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
      receiptLine(name, '1', name === 'override' ? { detail: 'the user cleared it' } : {})]);
    const r = riskStatus(dir, ['--phase', '1']);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r._exit, 0);
    assert.equal(r.plans[0].state, 'recorded');
  });

  test(`risk-check status: an outcome \`${name}\` for ANOTHER trigger clears nothing`, (t) => {
    // The join is on the trigger, not on the event name: a `diff` fire's
    // adjudication says nothing about whether the blocking `risk_surface` one
    // ever ran, and the two land in the same file minutes apart.
    const dir = traceFixture(t, [...FROZEN_PHASE_1,
      recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
      receiptLine(name, '1', { trigger: 'diff' })]);
    const r = riskStatus(dir, ['--phase', '1']);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r._exit, 1);
    assert.equal(r.plans[0].state, 'unfired');
  });
}

test('risk-check status: a range the detector CLEARED needs no receipt at all', (t) => {
  // The over-refusal rail. A clean range never obliged anyone to fire the
  // blocking gate, so demanding its receipt would refuse every phase that
  // touched nothing risky - and a gate that cannot be cleared is one that gets
  // bypassed.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: [], inconclusive: false })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans[0].state, 'recorded');
});

test('risk-check status: an INCONCLUSIVE range still needs the fire receipt', (t) => {
  // workflows/execute-review.md fires `risk_surface` on `inconclusive: true` exactly
  // as it does on a match, so the receipt is owed on both - or a range the seam
  // could not judge clears itself by being unjudgeable.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { inconclusive: true })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check status: a checked:false record reports `unchecked`, never the new state', (t) => {
  // The new rule sits ON TOP of the four states, never in place of one. A
  // record that never read its range is still not a check, and reporting it as
  // a missing FIRE would send the caller to fire a gate on a range nothing has
  // read.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked');
  assert.equal(r.reason, 'risk-record-missing');
  assert.match(r.hint, /risk-check run/);
});

test('risk-check status: a NAMED range that matched is refused until its fire is recorded', (t) => {
  // The named-range arm, which is the one workflows/execute.md and
  // references/execute-parallel.md actually call. Identity is the resolved
  // commit pair for the record and `rowKey(corr, plan)` for the receipt, so
  // both halves have to be there for THIS range.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const matched = recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FROZEN_PHASE_1, matched].join('\n')}\n`);
  const before = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.plans[0].state, 'unfired');

  // A receipt that does not name the range settles nothing: the record carries a
  // resolved `head_id`, so there IS a range identity to bind to.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, matched, receiptLine('gate_pass', '1')].join('\n')}\n`);
  const unbound = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(unbound.ok, false, JSON.stringify(unbound));
  assert.equal(unbound.plans[0].state, 'unfired');

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, matched, receiptLine('gate_pass', '1', { sha: b, base: a })].join('\n')}\n`);
  const after = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');
});

test('risk-check status: an explicit user OVERRIDE written through the seam clears the range', (t) => {
  // AC5 end to end, through the CLI the prose actually runs rather than a
  // hand-written fixture line: the reason is the user's own words, so it rides
  // `--detail-file` under the v3.5.2 transport rule (D-13), and the trigger
  // rides the structured `--trigger` flag. A deliberately cleared range is
  // clear - that is what keeps this gate from being an unclearable one.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets', 'migrations'] })]);
  const refused = riskStatus(dir, ['--phase', '1']);
  assert.equal(refused.ok, false, JSON.stringify(refused));

  const reasonFile = join(dir, 'override-reason.txt');
  writeFileSync(reasonFile, 'the secrets hit is a fixture key in a test file; accepted\n');
  const appended = parseJson(execFileSync('node', [PLANNING, '--dir', dir,
    'trace', 'append', '--phase', '1', '--family', 'outcome', '--event', 'override',
    '--plan', '1', '--trigger', 'risk_surface', '--base', ID_A, '--sha', ID_B,
    '--survivors', '1', '--downgraded', '0', '--refuted', '0',
    '--detail-file', reasonFile],
  { encoding: 'utf8' }));
  assert.equal(appended.ok, true, JSON.stringify(appended));
  assert.equal(appended.written, true, JSON.stringify(appended));

  const cleared = riskStatus(dir, ['--phase', '1']);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared._exit, 0);
  assert.equal(cleared.plans[0].state, 'recorded');
  // The user's reason is ON the receipt, so the record says why the range was
  // cleared and not only that it was.
  const receipt = traceLines(dir).find((e) => e.event === 'override');
  assert.equal(receipt.trigger, 'risk_surface');
  assert.match(receipt.detail, /fixture key/);
});

// --- the three the blocking risk_surface gate found on plan 2's own range ----

test('risk-check status: an earlier fire\'s receipt does not clear a LATER matched range', (t) => {
  // The blocker, and it is GAT-04's own defect one level up: keyed on the run
  // and the plan alone, one fire cleared every later matched range for that
  // plan. Run the detector, fire, fix something, re-run on the widened range,
  // skip the second fire - and status still said ok:true.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const first = recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] });
  const widened = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  const fired = receiptLine('gate_pass', '1', { sha: b, base: a });

  // The first range is settled by its own receipt.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FROZEN_PHASE_1, first, fired].join('\n')}\n`);
  const one = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(one.ok, true, JSON.stringify(one));

  // The widened one is NOT, on the strength of that same receipt.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, first, fired, widened].join('\n')}\n`);
  const two = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', c], repo);
  assert.equal(two.ok, false, JSON.stringify(two));
  assert.equal(two.plans[0].state, 'unfired');

  // ...until its own fire is recorded against it.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, first, fired, widened, receiptLine('gate_pass', '1', { sha: c, base: a })].join('\n')}\n`);
  const three = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', c], repo);
  assert.equal(three.ok, true, JSON.stringify(three));
});

test('risk-check status: a non-empty matches nothing can name still reads as FIRED', (t) => {
  // Filtering the array to the strings it could name turned a matched range
  // into a clean one. Widening is the only safe direction on a gate that is
  // blocking by default.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: [null] })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
  // And the reported record still shows only what the trace held.
  assert.deepEqual(r.plans[0].records[0].matches, []);
  assert.ok(!('matched_unnamed' in r.plans[0].records[0]), 'the internal flag stays internal');
});

test('risk-check status: a reasonless override is not a receipt', (t) => {
  // The one receipt a coordinator writes on its own say-so. With no reason it
  // is indistinguishable from a manufactured clear for a fire nobody made.
  const bare = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
    receiptLine('override', '1')]);
  const r = riskStatus(bare, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');

  const blank = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
    receiptLine('override', '1', { detail: '   ' })]);
  assert.equal(riskStatus(blank, ['--phase', '1']).ok, false, 'whitespace is not a reason');
});

test('risk-check status: the PHASE-WIDE arm needs a receipt per fired range too', (t) => {
  // The blocker's second half. The named arm bound the receipt to its range;
  // the unscoped arm still cleared the plan on any one satisfying record, so a
  // later matched range rode in on an earlier fire's receipt.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const first = recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] });
  const widened = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  const fired = receiptLine('gate_pass', '1', { sha: b, base: a });
  oweRanges(dir, [], [{ plan: '1', first: a, last: c }]);

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, first, fired, widened].join('\n')}\n`);
  const r = riskStatus(dir, ['--phase', '1'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, first, fired, widened,
      receiptLine('gate_pass', '1', { sha: c, base: a })].join('\n')}\n`);
  assert.equal(riskStatus(dir, ['--phase', '1'], repo).ok, true);
});

test('risk-check status: the NAMED arm holds the plan\'s other fired ranges to a receipt too', (t) => {
  // Demerzel's ST-8: a fix fired a narrowed review over b..c that never recorded an
  // outcome, the whole-range a..c review passed, and the named ask over a..c said
  // recorded. The phase-wide read then refused the plan when the next story moved.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const lines = [...FROZEN_PHASE_1,
    recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] }),
    receiptLine('gate_pass', '1', { sha: b, base: a }),
    recordLine('1', b, c, { base_id: b, head_id: c, matches: ['secrets'] }),
    recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] }),
    receiptLine('gate_pass', '1', { sha: c, base: a })];
  const named = ['--phase', '1', '--plan', '1', '--base', a, '--head', c];
  // each dispatch recorded its own range: the build's a..b and the fix's b..c
  oweRanges(dir, [], [{ plan: '1', first: a, last: b }, { plan: '1', first: b, last: c }]);

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${lines.join('\n')}\n`);
  const orphan = riskStatus(dir, named, repo);
  assert.equal(orphan.ok, false, JSON.stringify(orphan));
  assert.deepEqual(orphan.plans.map((p) => p.state), ['recorded', 'unfired', 'recorded']);
  assert.equal(riskStatus(dir, ['--phase', '1'], repo).reason, 'risk-fire-missing', 'the two arms agree');

  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...lines, receiptLine('gate_pass', '1', { sha: c, base: b })].join('\n')}\n`);
  assert.equal(riskStatus(dir, named, repo).ok, true);
  assert.equal(riskStatus(dir, ['--phase', '1'], repo).ok, true);
});

test('risk-check status: a receipt for another BASE over the same head settles nothing', (t) => {
  // Two records can share a head and differ at the base; they are different
  // diffs over different surfaces, so one's fire says nothing about the other.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const wide = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  // The fire judged the NARROW range b..c only.
  const narrowFire = receiptLine('gate_pass', '1', { sha: c, base: b });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FROZEN_PHASE_1, wide, narrowFire].join('\n')}\n`);
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', c], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check status: a receipt with no --base settles nothing when the record has ids', (t) => {
  // "Matched if supplied" reopened the widened-range bypass under another name:
  // a fire over B..C would settle A..C on the head alone.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  assert.ok(b);
  const wide = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, wide, receiptLine('gate_pass', '1', { sha: c })].join('\n')}\n`);
  const r = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', c], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check status: a receipt written with no --plan joins nothing', (t) => {
  // The documented adjudication command in review-triggers.md omitted `--plan`,
  // so a per-plan fire's receipt keyed to no plan and the range stayed unfired.
  // The defect was in the PROSE and the fix is there; this row pins the
  // behaviour that fix relies on, so a later reader cannot decide a plan-less
  // receipt should join loosely and quietly reopen it.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
    JSON.stringify({
      corr: '1-ae5ca09', phase: '1', ts: '2026-08-15T18:47:00.000Z',
      family: 'outcome', event: 'adjudication', trigger: 'risk_surface',
    })]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check run: an UNANSWERED project is refused rather than detected on a defaulted scope', (t) => {
  // The teeth on the one-time surface question. references/review-triggers.md
  // says a fire whose resolve reports `surfaces_answered: false` "does not
  // proceed to detection until the project has answered" - and nothing enforced
  // it: route.mjs emitted the flag, every consumer read the surfaces array
  // beside it, and an unanswered project was byte-identical to an answered one
  // at every point after the resolve. Measured on a sibling project 2026-08-19:
  // seven blocking risk_surface fires across three phases, the question never
  // put to the user.
  const { repo, dir } = riskRepo(t, { answered: false });
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'surfaces-unanswered');
  assert.equal(r._exit, 1);
  assert.match(r.detail, /detect-surfaces/, 'the refusal does not name what settles it');
  // D-20: the surface question lives in risk-surface.md, so the hint can't send the caller to review-triggers.md
  assert.match(r.detail, /references\/risk-surface\.md/, 'the refusal does not name the file that holds the question');
  assert.doesNotMatch(r.detail, /references\/review-triggers\.md/, 'the refusal still points at the old file');
  assert.deepEqual(traceLines(dir), [],
    'a refused call recorded a detection that never happened');
});

test('risk-check run: an unanswered project with --surfaces named is NOT refused', (t) => {
  // The refusal is precisely for the caller that let the default stand. A
  // caller that named the scope has already resolved it, and refusing there
  // would break every fire site that passes the resolved set through.
  const { repo, dir } = riskRepo(t, { answered: false });
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir,
    ['run', '--phase', '1', '--base', base, '--head', 'HEAD', '--surfaces', 'auth,secrets']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.categories, ['auth', 'secrets']);
  assert.equal(riskRecords(dir).length, 1);
});

test('risk-check run: a half-answered list fails SAFE - refused, not narrowed to its valid subset', (t) => {
  // `["auth", "secret"]` is a typo for `secrets`, not a decision to stop
  // reviewing secret handling. The shared predicate in lib/surface-scan.mjs
  // reads that as unanswered, which is what keeps a mistyped entry from
  // suppressing the question forever while shrinking the only blocking gate.
  const { repo, dir } = riskRepo(t, { answered: false });
  writeFileSync(join(dir, 'config.json'),
    JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ['auth', 'secret'] } } } }));
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'surfaces-unanswered');
});

test('risk-check run: the ANSWERED set scopes detection, rather than being resolved and dropped', (t) => {
  // route.mjs:172 states the key IS "the categories the one blocking trigger is
  // scoped to". Before this, `risk-check run` defaulted to all eight whatever
  // the project had answered, so the answer reached the resolve and died there.
  const { repo, dir } = riskRepo(t, { answered: false });
  writeFileSync(join(dir, 'config.json'),
    JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ['secrets'] } } } }));
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.categories, ['secrets'],
    'detection ran on a scope the project did not choose');
  assert.deepEqual(r.matches, [],
    'an auth-only diff matched under a secrets-only scope');
});

test('risk-check run: a TORN config layer is refused even when --surfaces was named', (t) => {
  // The torn-layer rule is fail-closed or it is not a rule. Placed inside the
  // no-flag arm it would have been a guard an explicit flag stepped around,
  // which the blocking risk_surface gate cannot afford: a syntax error in a
  // config layer must not be readable past on the way to scoping that gate.
  const { repo, dir } = riskRepo(t, { answered: false });
  writeFileSync(join(dir, 'config.json'), '{"review": {"triggers":');
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  for (const args of [[], ['--surfaces', 'auth']]) {
    const r = riskCheck(repo, dir,
      ['run', '--phase', '1', '--base', base, '--head', 'HEAD', ...args]);
    assert.equal(r.ok, false, `${JSON.stringify(args)}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'surfaces-unanswered', JSON.stringify(args));
  }
  assert.deepEqual(traceLines(dir), [], 'a torn layer recorded a detection anyway');
});

test('risk-check run: the answer is judged against the schema enum, not a local list', () => {
  // The divergence the shared predicate exists to prevent, at its one remaining
  // seam: route.mjs judges the configured list against config.schema.json's
  // `review.triggers.risk_surface.surfaces` values, so a token outside THAT
  // list is unanswered to the resolve. Reading the module's own CATEGORIES here
  // instead would let this seam accept the same value and narrow a blocking
  // gate to a scope the routing authority rejected. The leg used to be
  // route-table.json's `risk_surface_categories`; that file is gone, and the
  // schema enum route.mjs now reads is the same statement in the surviving one.
  const schema = parseJson(readFileSync(join(HERE, '..', 'config.schema.json'), 'utf8'));
  const spec = schema.keys['review.triggers.risk_surface.surfaces'];
  assert.ok(spec, 'config.schema.json defines no review.triggers.risk_surface.surfaces');
  assert.deepEqual(spec.values, ALL,
    'config.schema.json and lib/surface-scan.mjs disagree on the eight categories');
});

// --- the census: neither file matches the detector ----------------------------

/**
 * WATCHED FAILING at 0e7844b, the commit this phase forked from. A whole-file
 * add of `lib/risk-diff.mjs` evidenced SIX categories there - auth, migrations,
 * billing, concurrency, destructive and untrusted_input - and a whole-file add
 * of this file evidenced FOUR - auth, migrations, destructive and
 * untrusted_input. Every one came from a pattern's own source text or from a
 * fixture that has to carry the construct it tests, never from anything either
 * file DOES. The gate fed by that answer is `blocking` by default,
 * so the cost was a phase editing the detector spending its one re-arm on a
 * self-match, on a range where nothing risky happened.
 *
 * This row is the standing guard, and is load-bearing on its own: the fix is a
 * spelling discipline in two files, and a discipline nothing tests is undone by
 * the next edit under a green suite (phase 1's D-07). It asserts the CATEGORY
 * SET and never a line number, so an unrelated edit to either file cannot
 * redden it, and it reads both files with no try/catch - a file this cannot
 * read is a failed guard, not a skipped one.
 *
 * One test() rather than four, against this file's own one-row-per-test rule,
 * because the hazard that rule names is a loop whose count hides a row that
 * never ran: `ran` is asserted at the end, so a skipped pair fails here.
 */
const wholeFileAdd = (rel, body) => {
  const lines = body.split('\n');
  return `diff --git a/${rel} b/${rel}\nnew file mode 100644\n`
    + `index 0000000..1111111\n--- /dev/null\n+++ b/${rel}\n`
    + `@@ -0,0 +1,${lines.length} @@\n`
    + `${lines.map((l) => `+${l}`).join('\n')}\n`;
};

/** The answered surfaces this repository's gate fires under (`.planning`'s
 * config layer), then all eight. The eight-category pass dominates the three -
 * `scanDiff` only ever filters by the vocabulary it is handed - so a later
 * change to the answer cannot make this row wrong; the three are here because
 * they are what actually fires on this repository. */
const CENSUS_SCOPES = [['secrets', 'destructive', 'untrusted_input'], ALL];

test('the census: neither this file nor the detector matches the detector', () => {
  let ran = 0;
  const files = [
    ['lib/risk-diff.mjs', join(HERE, 'lib', 'risk-diff.mjs'), 'cadence-core/bin/lib/risk-diff.mjs'],
    ['risk-diff.test.mjs', fileURLToPath(import.meta.url), 'tests/risk-diff.test.mjs'],
  ];
  for (const [rel, file, label] of files) {
    const body = readFileSync(file, 'utf8');
    for (const scope of CENSUS_SCOPES) {
      const r = scanDiff(wholeFileAdd(label, body), scope);
      assert.equal(r.checked, true, `${rel} was not read as a diff at all`);
      assert.deepEqual(r.matches, [],
        `${rel} matched itself under ${scope.length} categories: ${JSON.stringify(r.matches)}`);
      ran++;
    }
  }
  assert.equal(ran, 4, 'the census skipped a file or a scope');
});

// --- scanDeclared: the plan-time face over a DECLARED file set ----------------
//
// Same table, same ordering, no diff: the input is what a plan says it will
// touch plus whatever body each of those files currently has. Fixtures keep the
// assembly device the rest of this file uses, for the reason stated at the top -
// the census below feeds a whole-file add of THIS file to the detector.
const PARSE_CALL = 'JSON.' + 'parse';
/** A body whose one line reads a request payload. */
const PARSE_BODY = `export const read = (s) => ${PARSE_CALL}(s);\n`;
/** One body carrying every assembled construct this file already keeps, so the
 * CONTENT pass has to answer for four categories at once rather than one. */
const SIGNAL_CORPUS = [AUTH_MODULE, MIGRATION_SQL, DESTRUCTIVE_LINE, PARSE_BODY].join('\n');

test('scanDeclared: a declared path with NO body still matches by path segment', () => {
  // The create-a-file case: at plan time the file frequently does not exist, so
  // an absent body may never be the raise-tax arm - the path is still evidence.
  const r = scanDeclared([{ path: 'src/auth/session.rs' }], ALL);
  assert.deepEqual(r.matches, [{ category: 'auth', signal: 'path segment auth' }]);
  assert.deepEqual(r.categories, ALL);
});

test('scanDeclared: a body matches only when its category is in the vocabulary', () => {
  const files = [{ path: 'src/read.mjs', body: PARSE_BODY }];
  const inScope = scanDeclared(files, ['untrusted_input']);
  assert.deepEqual(inScope.matches,
    [{ category: 'untrusted_input', signal: 'body line: a ' + PARSE_CALL + ' call' }]);
  // The same bytes, scoped to the surfaces a project actually answered: not
  // looked for, so not reported. This is D-10 in one row.
  const outOfScope = scanDeclared(files, ['secrets', 'destructive']);
  assert.deepEqual(outOfScope.matches, []);
  assert.deepEqual(outOfScope.categories, ['secrets', 'destructive']);
});

test('scanDeclared: a signal-table file is exempt from the CONTENT pass, by path', () => {
  // lib/surface-scan.mjs is the file that PROVES the exemption: its own table
  // matches three of the eight categories by construction. Under its own path
  // that is self-reference and reports nothing; under any other path the
  // identical bytes are ordinary evidence and report.
  const rel = 'cadence-core/bin/lib/surface-scan.mjs';
  const body = readFileSync(join(HERE, 'lib', 'surface-scan.mjs'), 'utf8');
  assert.deepEqual(scanDeclared([{ path: rel, body }], ALL).matches, []);
  const elsewhere = scanDeclared([{ path: 'vendor/copied.mjs', body }], ALL).matches;
  assert.ok(elsewhere.length >= 1,
    `the exemption is only meaningful if these bytes DO match elsewhere: ${JSON.stringify(elsewhere)}`);
  // ...and a checkout nested under another tree keeps the exemption, since the
  // match is on the path SUFFIX rather than on an exact repo-relative string.
  assert.deepEqual(scanDeclared([{ path: `vendor/cadence/${rel}`, body }], ALL).matches, []);
});

test('scanDeclared: the OTHER signal-table file matches nothing under either path', () => {
  // lib/risk-diff.mjs was hardened at the MENTION in v3.5.5 - every pattern that
  // matched its own source was respelled - so it self-matches nothing today and
  // its exemption is belt beside braces. Pinned so a pattern added plainly later
  // reddens HERE as well as in the census, where a reader would have to know the
  // exemption exists to read the silence correctly.
  const body = readFileSync(join(HERE, 'lib', 'risk-diff.mjs'), 'utf8');
  assert.deepEqual(scanDeclared([{ path: 'cadence-core/bin/lib/risk-diff.mjs', body }], ALL).matches, []);
  assert.deepEqual(scanDeclared([{ path: 'vendor/copied.mjs', body }], ALL).matches, []);
});

test('scanDeclared: a content match says `body line`, and never that a line CHANGED', () => {
  // At plan time no diff exists: the whole current body was scanned, so the
  // diff-time vocabulary would be a claim about an edit nobody made.
  const declared = scanDeclared([{ path: 'src/read.mjs', body: PARSE_BODY }],
    ['untrusted_input']).matches[0].signal;
  const diffed = scanDiff(diffOf('src/read.mjs', [PARSE_BODY.trim()]),
    ['untrusted_input']).matches[0].signal;
  assert.equal(declared, 'body line: a ' + PARSE_CALL + ' call');
  assert.equal(diffed, 'changed line: a ' + PARSE_CALL + ' call');
  // The LABEL bytes after the prefix are byte-identical, which is the whole
  // reason the walk is one function: a reader comparing a plan-time reason with
  // a commit-time finding has to see the same construct named the same way.
  assert.equal(declared.slice('body line: '.length),
    diffed.slice('changed line: '.length));
});

test('scanDeclared: no signal this face returns anywhere contains "changed line"', () => {
  // The census for the vocabulary. Every content pattern of every category is
  // driven through the declared face, and the diff-time prefix may appear on
  // none of them - a prefix left behind on one alternative is exactly the drift
  // a single spot-check would miss.
  let content = 0;
  for (const category of ALL) {
    // A path that evidences NOTHING by segment, base name or extension, so the
    // content pass is what has to answer.
    const r = scanDeclared([{ path: 'zz/plain.mjs', body: SIGNAL_CORPUS }], [category]);
    for (const m of r.matches) {
      assert.ok(!m.signal.includes('changed line'),
        `${category} returned a diff-time signal at plan time: ${m.signal}`);
      if (m.signal.startsWith('body line: ')) content++;
    }
  }
  assert.equal(content, 4,
    `the corpus stopped exercising the content pass (${content} content matches)`);
});

test('scanDeclared: a DOCUMENT body is prose - the same bytes are code under a source path', () => {
  // The mention-level raise, in one row. This body carries two real constructs;
  // under a documentation extension it is a file DESCRIBING them, which is what
  // docs/METHOD.md does and what raised five of this repository's phases.
  const body = `${DESTRUCTIVE_LINE}\nconst read = (s) => ${PARSE_CALL}(s);\n`;
  const scope = ['destructive', 'untrusted_input'];
  for (const doc of ['docs/METHOD.md', 'docs/guide.markdown', 'notes.mdx',
    'CHANGELOG.txt', 'docs/index.rst', 'docs/index.adoc', 'DOCS/UPPER.MD']) {
    assert.deepEqual(scanDeclared([{ path: doc, body }], scope).matches, [], doc);
  }
  // The identical bytes under a source extension are ordinary evidence: the rule
  // is about what the declared file IS, never about what the text says.
  for (const src of ['cadence-core/bin/lib/run.mjs', 'scripts/deploy.sh']) {
    assert.deepEqual(scanDeclared([{ path: src, body }], scope).matches
      .map((m) => m.category), ['destructive', 'untrusted_input'], src);
  }
});

test('scanDeclared: a document still evidences by PATH, and no extension is not a document', () => {
  // The body is skipped, never the declaration: a document under a signalling
  // path segment reports exactly as it did before, with no body at all.
  assert.deepEqual(scanDeclared([{ path: 'docs/auth/note.md' }], ALL).matches,
    [{ category: 'auth', signal: 'path segment auth' }]);
  // ...and a body it does have changes nothing about that path signal.
  assert.deepEqual(scanDeclared([{ path: 'docs/auth/note.md', body: PARSE_BODY }],
    ['auth', 'untrusted_input']).matches,
    [{ category: 'auth', signal: 'path segment auth' }]);
  // An extensionless path is NOT a document. A `Makefile` or a shebang script
  // is exactly that shape, so this arm fails toward raising - the safe way.
  assert.deepEqual(scanDeclared([{ path: 'scripts/deploy', body: PARSE_BODY }],
    ['untrusted_input']).matches.map((m) => m.category), ['untrusted_input']);
  assert.deepEqual(scanDeclared([{ path: 'Makefile', body: PARSE_BODY }],
    ['untrusted_input']).matches.map((m) => m.category), ['untrusted_input']);
});

test('scanDeclared: the document rule is scoped to THIS face - scanDiff still reads a .md hunk', () => {
  // A line ADDED to a document is a change someone actually made in the range,
  // so the commit-time face keeps matching it and its header's rule - fix at the
  // MENTION, never a path exemption - stays in force. The two faces are given
  // the same construct in the same file, and only the plan-time one is silent.
  const scope = ['destructive'];
  assert.deepEqual(scanDiff(diffOf('docs/METHOD.md', [DESTRUCTIVE_LINE]), scope).matches
    .map((m) => m.category), ['destructive']);
  assert.deepEqual(scanDeclared([{ path: 'docs/METHOD.md', body: `${DESTRUCTIVE_LINE}\n` }],
    scope).matches, []);
});

// --- the LINE-KIND exemption (RSK-05, D-03) ----------------------------------
//
// A declared file's body is mostly lines the plan will never touch, and an
// import or a literal constant NAMES a construct without doing it. Every
// fixture below is assembled for the reason the rest of this file's are: the
// census row above feeds a whole-file add of this file to the detector.
const RM_CALL = 'rm' + 'Sync';
/** The measured false positive: an `fs` teardown import that names a recursive
 * delete and calls nothing (self-verify.test.mjs:6 raised five phases on it). */
const IMPORT_ONLY = `import { ${RM_CALL} } from 'node:fs';\n`;
/** The same name, invoked. This is the line the floor exists for. */
const DELETE_CALL = `${RM_CALL}(dir, { recursive: true });\n`;
/** A constant whose NAME carries a credential word and whose value is a string
 * literal - three of this repository's four `secrets` raises are this shape. */
const CONST_LITERAL = `const ${'DEBT'}_${'TOKEN'} = 'CADENCE-DEBT';\n`;

test('scanDeclared: an IMPORT of a risky name is not evidence, and calling it still is', () => {
  const scope = ['destructive'];
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: IMPORT_ONLY }],
    scope).matches, [], 'an import brings a name into scope and does nothing with it');
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: DELETE_CALL }],
    scope).matches.map((m) => m.category), ['destructive']);
});

test('scanDeclared: a literal CONSTANT is not evidence, and a call that uses one still is', () => {
  const scope = ['secrets'];
  assert.deepEqual(scanDeclared([{ path: 'src/markers.mjs', body: CONST_LITERAL }],
    scope).matches, [], 'a credential-shaped NAME bound to a string is a name, not a secret');
  // The same category, evidenced by a line that DOES something with a credential.
  const call = `writeFileSync(f, '${'OPENAI_API'}_${'KEY'}=x');\n`;
  assert.deepEqual(scanDeclared([{ path: 'src/markers.mjs', body: call }],
    scope).matches.map((m) => m.category), ['secrets']);
});

test('scanDeclared: a constant initialized by a CALL still counts - the literal rule is load-bearing', () => {
  // `const rows = <parse>(readFileSync(path))` is syntactically a constant
  // declaration and is a real untrusted-input call site. Exempting every
  // `const` would buy the discount by weakening the floor, and would make the
  // floor fire or not on assignment style.
  const body = `const rows = ${PARSE_CALL}(readFileSync(p));\n`;
  assert.deepEqual(scanDeclared([{ path: 'src/read.mjs', body }],
    ['untrusted_input']).matches.map((m) => m.category), ['untrusted_input']);
});

test('scanDeclared: a MIXED line is never withheld - the exemption ends at the statement', () => {
  // A line-kind exemption withholds the WHOLE line, so a line that both
  // declares and calls must not be withheld: dropping it would lose a genuine
  // call site. The dynamic form is the second half - `import(` is a call
  // expression, not an import statement.
  const scope = ['destructive'];
  const mixed = `import { ${RM_CALL} } from 'node:fs'; ${RM_CALL}(dir, { recursive: true });\n`;
  const dynamic = `import('node:fs').then(({ ${RM_CALL} }) => ${RM_CALL}(d));\n`;
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: mixed }],
    scope).matches.map((m) => m.category), ['destructive']);
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: dynamic }],
    scope).matches.map((m) => m.category), ['destructive']);
});

test('scanDeclared: the line-kind rule is scoped to THIS face - scanDiff still reads an added import', () => {
  // The commit-time face reads a HUNK, where an import someone actually ADDED
  // is a change in the range, and the gate it feeds is `blocking` at every
  // stakes level. The two faces are given the same line and only the plan-time
  // one is silent.
  const scope = ['destructive'];
  assert.deepEqual(scanDiff(diffOf('src/teardown.mjs', [IMPORT_ONLY.trimEnd()]), scope)
    .matches.map((m) => m.category), ['destructive']);
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: IMPORT_ONLY }],
    scope).matches, []);
});

test('scanDeclared: `withheld` names the file and the category whose only evidence was withheld', () => {
  // The cost of the narrowing, stated rather than left to be inferred: this is
  // what lets a raise that used to rest on an import say so instead of moving
  // its cited file silently.
  const r = scanDeclared([{ path: 'src/teardown.mjs', body: IMPORT_ONLY }], ALL);
  assert.deepEqual(r.matches, []);
  assert.deepEqual(r.withheld, [{ path: 'src/teardown.mjs', category: 'destructive' }]);
});

test('scanDeclared: a category that SURVIVES on a kept line is not named as withheld', () => {
  // The half that makes the list readable: a file holding both an exempt line
  // and a genuine call site lost nothing, so naming it would be false. The
  // exemption still ran - the import is withheld - and the category answers
  // anyway.
  const body = IMPORT_ONLY + DELETE_CALL;
  const r = scanDeclared([{ path: 'src/teardown.mjs', body }], ALL);
  assert.deepEqual(r.matches.map((m) => m.category), ['destructive']);
  assert.deepEqual(r.withheld, [], JSON.stringify(r.withheld));
});

test('scanDeclared: PATH evidence is never reported as withheld - the exemption did not cost it', () => {
  // The exemption withholds BODY lines only, so a file whose path or extension
  // evidences the category kept its evidence whole. Both `signalIn` calls see
  // the same path signals, which is what makes that fall out rather than be
  // special-cased.
  const r = scanDeclared([{ path: 'deploy/host.pem', body: CONST_LITERAL }], ['secrets']);
  assert.deepEqual(r.matches, [{ category: 'secrets', signal: '.pem file' }]);
  assert.deepEqual(r.withheld, [], JSON.stringify(r.withheld));
});

test('scanDeclared: a null, a scalar and an absent body each report rather than throw', () => {
  const bodies = [null, 7, undefined, true, {}, []];
  for (const body of bodies) {
    const r = scanDeclared([{ path: 'src/auth/session.rs', body }], ALL);
    // The path still evidences; only the unreadable body contributes nothing.
    assert.deepEqual(r.matches, [{ category: 'auth', signal: 'path segment auth' }],
      `body ${JSON.stringify(body)}`);
  }
  // And the same at the OUTER shapes: a non-list, a list of junk, a junk
  // vocabulary. Every one answers with the empty set it can prove.
  for (const files of [null, 7, 'src/a.mjs', {}, [null, 7, {}, { path: 5 }, '']]) {
    assert.deepEqual(scanDeclared(files, ALL).matches, [], JSON.stringify(files));
  }
  assert.deepEqual(scanDeclared([{ path: 'src/auth/session.rs' }], null),
    { categories: [], matches: [], withheld: [] });
  // A bare string entry is a path with no body - the shape a caller that read
  // nothing at all hands over.
  assert.deepEqual(scanDeclared(['src/auth/session.rs'], ALL).matches,
    [{ category: 'auth', signal: 'path segment auth' }]);
});

test('scanDeclared: one signal ORDER serves both faces - path evidence wins over content', () => {
  // The two faces must not answer the same question in two wordings, which is
  // the whole reason the walk was extracted rather than copied. A file that
  // evidences `secrets` by BOTH its extension and its body reports the path
  // signal on either face.
  // Assembled, like every other fixture here: spelled plainly this line is one
  // the census below would match on a whole-file add of this very file.
  const body = `-----BEGIN RSA PRIVATE ${'KEY'}-----\n`;
  const declared = scanDeclared([{ path: 'deploy/host.pem', body }], ['secrets']);
  const diffed = scanDiff(wholeFileAdd('deploy/host.pem', body), ['secrets']);
  assert.deepEqual(declared.matches, [{ category: 'secrets', signal: '.pem file' }]);
  assert.deepEqual(diffed.matches, declared.matches);
});

// --- RSK-10, the reader's half: a skipped plan is `skipped`, not `missing` ------

/** One `outcome`/`risk_check_skipped` line, as the three RSK-10 sites append
 * it in place of a `run` for a plan that landed no commits. `sha` is the one
 * commit at both ends of the range the caller did not ask about. */
const skipLine = (plan, sha, extra = {}) => JSON.stringify({
  corr: '1-ae5ca09', phase: '1', ts: '2026-08-15T18:46:00.000Z',
  family: 'outcome', event: 'risk_check_skipped', plan, sha,
  ...extra,
});

/** A second completed plan under FROZEN_PHASE_1's anchor, so a fixture can hold
 * one plan that landed nothing beside one that landed a range. */
const PLAN_2_RETURN = [
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:50:00.000Z","family":"lifecycle","event":"dispatch","plan":"2","role":"cad-executor","read":[".planning/phases/1/PLAN-2.md"]}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:55:00.000Z","family":"lifecycle","event":"return","plan":"2","role":"cad-executor","tokens":40000}',
];

test('risk-check status: a skipped EARLIER plan does not refuse a LATER plan\'s named range', (t) => {
  // The defect the deep verify of phase 1 (v3.7.11) found after RSK-10's
  // workflow half landed: execute.md, task.md and execute-parallel.md append
  // `risk_check_skipped` in place of the run for a plan that landed no commits,
  // and this reader knew only `risk_check`. Every executor return in the cycle
  // is a row, so the skipped plan stayed `missing` and every later plan's own
  // gating `status` call answered `risk-record-missing` - a blocking gate with
  // no exit but an override. Real binary, real repo: plan 1 skipped at the
  // pre-plan HEAD, plan 2 committed and checked.
  const { repo, dir } = repoFixture(t, FROZEN_PHASE_1);
  const a = commitFile(repo, 'README.md', 'start\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FROZEN_PHASE_1, skipLine('1', a), ...PLAN_2_RETURN].join('\n')}\n`);
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const run = riskCheck(repo, dir,
    ['run', '--phase', '1', '--plan', '2', '--base', a, '--head', b]);
  assert.equal(run.ok, true, JSON.stringify(run));

  const r = riskStatus(dir, ['--phase', '1', '--plan', '2', '--base', a, '--head', b], repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.missing, undefined);
  // a plan that landed nothing records no range, so it owes nothing and holds no later plan
  assert.deepEqual(r.plans.map((/** @type {any} */ p) => [p.plan, p.state]), [['2', 'recorded']]);
  assert.equal(r.plans[0].skips, undefined, 'a row with no skip keeps the shape it had');
});

/** A third completed plan under FROZEN_PHASE_1's anchor, for the narrowed --plan print. */
const PLAN_3_RETURN = [
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:56:00.000Z","family":"lifecycle","event":"dispatch","plan":"3","role":"cad-executor","read":[".planning/phases/1/PLAN-3.md"]}',
  '{"corr":"1-ae5ca09","phase":"1","ts":"2026-08-15T18:58:00.000Z","family":"lifecycle","event":"return","plan":"3","role":"cad-executor","tokens":40000}',
];

/** Three completed plans, each recorded over its own range unless `record3` is false; plan 2's range is b..c. */
function threePlanRecord(t, { record3 = true } = {}) {
  const { repo, dir } = repoFixture(t, [...FROZEN_PHASE_1, ...PLAN_2_RETURN, ...PLAN_3_RETURN]);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const d = commitFile(repo, 'docs/three.md', 'three\n');
  oweRanges(dir, [], [['1', a, b], ['2', b, c], ['3', c, d]].map(([plan, first, last]) => ({ plan, first, last })));
  const ranges = [['1', a, b], ['2', b, c], ...(record3 ? [['3', c, d]] : [])];
  for (const [plan, base, head] of ranges) {
    const run = riskCheck(repo, dir, ['run', '--phase', '1', '--plan', plan, '--base', base, '--head', head]);
    assert.equal(run.ok, true, JSON.stringify(run));
  }
  return { repo, dir, b, c };
}

/** Plan 2's row whole, the others down to plan and state - D-05's narrowed print. */
function assertNarrowed(/** @type {any} */ r) {
  const two = r.plans.find((/** @type {any} */ p) => p.plan === '2');
  assert.ok(Array.isArray(two.records) && two.records.length === 1, JSON.stringify(two));
  assert.ok('wanted' in two, JSON.stringify(two));
  for (const plan of ['1', '3']) {
    const row = r.plans.find((/** @type {any} */ p) => p.plan === plan);
    assert.deepEqual(Object.keys(row).sort(), ['plan', 'state'], JSON.stringify(row));
  }
}

test('risk-check status --plan prints records on the asked plan\'s row only, and the verdict is the one it was', (t) => {
  // the verdicts below were typed in from this same call on the code before the narrowing
  const all = threePlanRecord(t);
  const pass = riskStatus(all.dir, ['--phase', '1', '--plan', '2', '--base', all.b, '--head', all.c], all.repo);
  assert.equal(pass.ok, true, JSON.stringify(pass));
  assertNarrowed(pass);
  const wide = riskStatus(all.dir, ['--phase', '1'], all.repo);
  assert.equal(wide.plans.length, 3);
  for (const row of wide.plans) assert.equal(row.records.length, 1, JSON.stringify(row));

  const gap = threePlanRecord(t, { record3: false });
  const refused = riskStatus(gap.dir, ['--phase', '1', '--plan', '2', '--base', gap.b, '--head', gap.c], gap.repo);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.reason, 'risk-record-missing');
  assert.deepEqual(refused.missing, ['3']);
  assert.equal(refused.hint, 'run risk-check run --phase 1 --plan <k> --base <ref> --head <ref> for each plan'
    + ' listed (or, for a plan that landed no commits, trace append --family outcome --event risk_check_skipped'
    + ' --plan <k> --sha <that end>), then re-run this check');
  assertNarrowed(refused);
  assert.equal(refused.plans.find((/** @type {any} */ p) => p.plan === '3').state, 'missing');
});

test('risk-check status: a skip carrying NO sha satisfies nothing', (t) => {
  // The rule fire receipts already follow: a skip that cannot name the commit
  // it stood at cannot say which range it stood in for.
  const dir = traceFixture(t, [...FROZEN_PHASE_1, skipLine('1', undefined)]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.equal(r.plans[0].state, 'missing');
  assert.equal(r.plans[0].skips, undefined);
  assert.match(r.hint, /risk_check_skipped/);
});

test('risk-check status: a skip answers only for the self-comparing range it describes', (t) => {
  // The named-range arm. A skip at commit `a` stands in for `a..a` and for
  // nothing else: a real range `a..b` is a diff the skip did not read, and a
  // staged ask over `a` names an index with bytes in it.
  const { repo, dir } = repoFixture(t, [FROZEN_PHASE_1[0]]);
  const a = commitFile(repo, 'README.md', 'start\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FROZEN_PHASE_1, skipLine('1', a)].join('\n')}\n`);
  const same = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', a], repo);
  assert.equal(same.ok, true, JSON.stringify(same));
  assert.equal(same.plans.find((/** @type {any} */ p) => p.plan === '1').state, 'skipped');
  assert.deepEqual(same.plans.find((/** @type {any} */ p) => p.plan === '1').skips, [a]);

  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const real = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--head', b], repo);
  assert.equal(real.ok, false, JSON.stringify(real));
  assert.equal(real.plans.find((/** @type {any} */ p) => p.plan === '1').state, 'missing');

  const staged = riskStatus(dir, ['--phase', '1', '--plan', '1', '--base', a, '--staged'], repo);
  assert.equal(staged.ok, false, JSON.stringify(staged));
  assert.equal(staged.plans.find((/** @type {any} */ p) => p.plan === '1').state, 'missing');
});

test('risk-check status: a record outranks a skip for the same plan', (t) => {
  // A record the detector wrote is the stronger claim. A skip beside an
  // unchecked record does not turn `unchecked` into `skipped`.
  const dir = traceFixture(t, [...FROZEN_PHASE_1,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true }),
    skipLine('1', 'ae5ca09ae5ca09')]);
  const r = riskStatus(dir, ['--phase', '1']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unchecked');
});

// --- the old path's plan ranges: what `plan-range` records and the gate owes ---------

/** `planning.mjs plan-range` inside a repo, answered as its JSON line. */
function planRange(repo, dir, args) {
  ensureRoadmap(dir);
  let stdout;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'plan-range', ...args],
      { encoding: 'utf8', cwd: repo, env: { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL } });
  } catch (e) { stdout = e.stdout; }
  return parseJson(stdout);
}

test('plan-range records a plan\'s range as full ids, once, and owes nothing for a range with no commit', (t) => {
  const { repo, dir } = riskRepo(t);
  mkdirSync(join(dir, 'phases', '1'), { recursive: true });
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  // read as text: the census below holds this file to matching nothing the detector reads
  const ranges = () => readFileSync(join(dir, 'phases', '1', 'records', 'ranges.json'), 'utf8');
  const first = planRange(repo, dir, ['--phase', '1', '--plan', '1', '--first', a.slice(0, 7), '--last', 'HEAD']);
  assert.deepEqual([first.ok, first.recorded, first.first, first.last], [true, true, a, b], JSON.stringify(first));
  assert.match(ranges(), new RegExp(`"plan": "1",\\s+"first": "${a}",\\s+"last": "${b}",\\s+"at": "\\d{4}-\\d\\d-\\d\\dT[^"]+Z"`));
  assert.equal(planRange(repo, dir, ['--phase', '1', '--plan', '1', '--first', a, '--last', b]).why, 'already');
  const empty = planRange(repo, dir, ['--phase', '1', '--plan', '2', '--first', 'HEAD', '--last', 'HEAD']);
  assert.deepEqual([empty.ok, empty.recorded, empty.why], [true, false, 'empty']);
  assert.equal(ranges().split('"plan"').length - 1, 1);
  assert.equal(planRange(repo, dir, ['--phase', '7', '--plan', '1', '--first', a, '--last', b]).reason, 'bad-args');
});

test('risk-check status owes a recorded plan range until its record is written, and a sign-off, not SUMMARY.md, ends what the phase owes', (t) => {
  const { repo, dir } = riskRepo(t);
  mkdirSync(join(dir, 'phases', '1'), { recursive: true });
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  assert.equal(planRange(repo, dir, ['--phase', '1', '--plan', '1', '--first', a, '--last', b]).recorded, true);
  const owed = riskStatus(dir, ['--phase', '1'], repo);
  assert.deepEqual([owed.ok, owed.reason, owed.missing], [false, 'risk-record-missing', ['1']], JSON.stringify(owed));
  assert.deepEqual([owed.plans[0].base, owed.plans[0].head], [a, b]);
  // a later plan's own named status is held by the wave-mate's range too
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  assert.equal(riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '2', '--base', b, '--head', c]).ok, true);
  assert.equal(riskStatus(dir, ['--phase', '1', '--plan', '2', '--base', b, '--head', c], repo).reason, 'risk-record-missing');
  // the range's ends are on disk, so the missing record can always be run
  assert.equal(riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '1', '--base', a, '--head', b]).ok, true);
  assert.equal(riskStatus(dir, ['--phase', '1', '--plan', '2', '--base', b, '--head', c], repo).ok, true);
  assert.equal(riskStatus(dir, ['--phase', '1'], repo).ok, true);
  // a fresh record file, as on a second machine: the range is owed again, and SUMMARY.md doesn't end that
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), '');
  writeFileSync(join(dir, 'phases', '1', 'SUMMARY.md'), '# Summary\n');
  assert.equal(riskStatus(dir, ['--phase', '1'], repo).ok, false);
  // the phase's sign-off does: a range written before it is the last cycle's
  appendFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${JSON.stringify({ corr: '1-x', phase: '1', ts: new Date(Date.now() + 1000).toISOString(), family: 'outcome', event: 'uat_verdict', detail: 'complete' })}\n`);
  assert.equal(riskStatus(dir, ['--phase', '1'], repo).ok, true);
});

test('a gap plan run after SUMMARY.md owes its range, and its wave-mate\'s missing record holds the other\'s status', (t) => {
  const { repo, dir } = riskRepo(t);
  mkdirSync(join(dir, 'phases', '1'), { recursive: true });
  writeFileSync(join(dir, 'phases', '1', 'SUMMARY.md'), '# Summary\n');
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/four.md', 'four\n');
  const c = commitFile(repo, 'docs/five.md', 'five\n');
  assert.equal(planRange(repo, dir, ['--phase', '1', '--plan', '4', '--first', a, '--last', b]).recorded, true);
  assert.equal(planRange(repo, dir, ['--phase', '1', '--plan', '5', '--first', b, '--last', c]).recorded, true);
  assert.equal(riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '5', '--base', b, '--head', c]).ok, true);
  // plan 4's run was skipped: plan 5's own status refuses on it, SUMMARY.md or not
  const held = riskStatus(dir, ['--phase', '1', '--plan', '5', '--base', b, '--head', c], repo);
  assert.deepEqual([held.ok, held.reason], [false, 'risk-record-missing'], JSON.stringify(held));
  assert.equal(riskCheck(repo, dir, ['run', '--phase', '1', '--plan', '4', '--base', a, '--head', b]).ok, true);
  assert.equal(riskStatus(dir, ['--phase', '1', '--plan', '5', '--base', b, '--head', c], repo).ok, true);
});
