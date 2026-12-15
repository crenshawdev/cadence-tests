import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { writeSprint } from './planning.test.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanDiff, scanDeclared } from '../cadence-core/bin/lib/risk-diff.mjs';
import { CATEGORIES } from '../cadence-core/bin/lib/surface-scan.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { adjPayload, adjPayloadFile } from './planning-adjudication.test.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const PLANNING = join(HERE, 'planning.mjs');
const ALL = [...CATEGORIES];

const JWT_CALL = 'jwt.' + 'verify';
/** The auth fixture: a module whose one export checks a token. */
const AUTH_MODULE = `export const verify = (t) => ${JWT_CALL}(t, KEY);\n`;
/** The migrations fixture: one column added to an existing table. */
const MIGRATION_SQL = 'ALTER ' + 'TABLE users ADD ' + 'COLUMN kind text;';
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
  assert.equal(r.empty, false);
});

test('a binary-only range is inconclusive, never collapsed into a clean answer', () => {
  const r = scanDiff('diff --git a/logo.png b/logo.png\n'
    + 'index 1111111..2222222 100644\n'
    + 'Binary files a/logo.png and b/logo.png differ\n', ALL);
  assert.equal(r.checked, true);
  assert.equal(r.inconclusive, true);
  assert.deepEqual(r.matches, []);
});

test('an empty body is a COMPLETED check of an empty range, not an unchecked one', () => {
  const r = scanDiff('', ALL);
  assert.equal(r.checked, true);
  assert.equal(r.inconclusive, false);
  assert.equal(r.empty, true);
  assert.deepEqual(r.matches, []);
  assert.deepEqual(r.categories, ALL);

  assert.equal(scanDiff('\n', ALL).empty, true);
});

test('a substring is not a path signal: src/authority.rs is not `auth`', () => {
  const r = scanDiff(diffOf('src/authority.rs', ['pub fn rank(x: u32) -> u32 { x + 1 }']), ALL);
  assert.deepEqual(r.matches, []);
  assert.equal(r.checked, true);
});

test('a null body returns a record rather than throwing', () => {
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
  const r = scanDiff(`${diffOf('db/migrations/003_add_column.sql', [MIGRATION_SQL])}`
    + 'diff --git a/logo.png b/logo.png\n'
    + 'Binary files a/logo.png and b/logo.png differ\n', ALL);
  assert.equal(r.inconclusive, true);
  assert.ok(r.matches.some((m) => m.category === 'migrations'));
});

const GITLINK_BUMP = 'diff --git a/vendor/sdk b/vendor/sdk\n'
  + 'index 1111111..2222222 160000\n'
  + '--- a/vendor/sdk\n+++ b/vendor/sdk\n'
  + '@@ -1 +1 @@\n'
  + '-Subproject commit 1111111111111111111111111111111111111111\n'
  + '+Subproject commit 2222222222222222222222222222222222222222\n';

test('a gitlink bump is inconclusive: git emitted a hunk, the nested code is not in it', () => {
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

function riskRepo(t, { answered = true } = {}) {
  const repo = temp(t, 'cad-risk-');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: repo });
  const dir = join(repo, '.planning');
  mkdirSync(dir, { recursive: true });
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
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'risk-check', ...args],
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

function resolveRangeIn(repo, base, head) {
  const core = pathToFileURL(join(HERE, 'planning', 'core.mjs')).href;
  const src = `import { resolveRange } from ${JSON.stringify(core)};\n`
    + 'process.stdout.write(JSON.stringify(resolveRange('
    + `${JSON.stringify(base)}, ${JSON.stringify(head)})));`;
  return parseJson(execFileSync(process.execPath, ['--input-type=module', '-e', src],
    { encoding: 'utf8', cwd: repo }));
}

test('resolveRange: an unresolvable HEAD keeps the base git DID resolve, and names `head`', (t) => {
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
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', 'HEAD']);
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
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/notes.md', 'A paragraph about the roadmap.\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.matches, []);
  assert.equal(r.inconclusive, false);
  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.deepEqual(records[0].matches, []);
  assert.equal(records[0].inconclusive, false);
});

test('risk-check run: a SAME-COMMIT range is a completed empty check, not an unchecked one', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--head', 'HEAD']);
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
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'README.md', 'a line the revert takes back\n');
  const head = commitFile(repo, 'README.md', 'start\n');
  assert.notEqual(base, head, 'the fixture did not produce two distinct commits');

  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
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

const DESTRUCTIVE_LINE = 'rm' + ' -rf /';

test('risk-check run: a diff DRIVER cannot turn a risky range into a completed EMPTY check', (t) => {
  const { repo, dir } = riskRepo(t);
  execFileSync('git', ['config', 'diff.silent.command', '/bin/true'], { cwd: repo });
  commitFile(repo, '.gitattributes', 'deploy.sh diff=silent\n');
  const base = commitFile(repo, 'deploy.sh', '#!/bin/sh\necho safe\n');
  const head = commitFile(repo, 'deploy.sh', `#!/bin/sh\n${DESTRUCTIVE_LINE}\n`);
  assert.equal(
    execFileSync('git', ['diff', base, head, '--'], { cwd: repo, encoding: 'utf8' }), '',
    'the fixture no longer suppresses the diff, so this row proves nothing');

  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.empty, false,
    'a suppressed diff was recorded as an EMPTY range - the seam read through the driver');
  assert.deepEqual(r.matches.map((m) => m.category), ['destructive'], JSON.stringify(r));

  const records = riskRecords(dir);
  assert.equal(records.length, 1, `expected exactly one risk_check line, got ${records.length}`);
  assert.equal(records[0].empty, false);
  assert.equal(records[0].matches.length, 1, JSON.stringify(records[0]));
});
const DESTRUCTIVE_GIT = 'git' + ' reset --hard';

test('risk-check run: a destructive command beside a task review still trips the detector', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, '.planning/tasks/deploy/REVIEW-diff-plan-1.md', 'Check the deployment step.\n');
  const head = commitFile(repo, 'src/deploy.mjs',
    `export const wipe = () => sh('${DESTRUCTIVE_GIT}');\n`);

  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.empty, false, JSON.stringify(r));
  assert.deepEqual(r.matches,
    [{ category: 'destructive', signal: 'changed line: a destructive git command' }],
    JSON.stringify(r));
});
function clearRange(t, rel, body) {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, rel, body);
  const head = commitFile(repo, 'docs/notes.md', 'a note carrying nothing at all\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
  return { r, dir };
}

test('risk-check run: a destructive action in a task plan is detected', (t) => {
  const { r } = clearRange(t, '.planning/tasks/deploy/PLAN.md',
    `- **Action:** run \`${DESTRUCTIVE_LINE}\` over the build directory first\n`);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.deepEqual(r.matches.map((m) => m.category), ['destructive'], JSON.stringify(r));
});

test('risk-check run: a --surfaces token outside the eight is refused, and appends NOTHING', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir,
    ['run', '--phase', '0', '--base', base, '--head', 'HEAD', '--surfaces', 'secrets,authz']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
  assert.equal(r._exit, 1);
  assert.deepEqual(traceLines(dir), [], 'a malformed call appended a record anyway');
});

test('risk-check run: an unreadable range is ok:false, and STILL leaves its record', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '0', '--plan', '1', '--base', 'no-such-ref', '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.checked, false);
  assert.equal(r._exit, 1);
  assert.equal(r.empty, false, JSON.stringify(r));
  const records = riskRecords(dir);
  assert.equal(records.length, 1, 'a range that could not be read left no record of the attempt');
  assert.equal(records[0].checked, false);
  assert.equal(records[0].inconclusive, true);
  assert.equal(records[0].empty, false);
});

test('risk-check run: an unresolvable HEAD keeps the base id and states the cause on the row', (t) => {
  const { repo, dir } = riskRepo(t);
  const sha = commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '0', '--plan', '1', '--base', sha, '--head', 'no-such-ref']);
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
    ['run', '--phase', '0', '--plan', '1', '--base', 'no-such-ref', '--head', 'HEAD']);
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
  const missing = riskCheck(repo, dir, ['run', '--phase', '0', '--base', base]);
  assert.equal(missing.ok, false, JSON.stringify(missing));
  assert.equal(missing.reason, 'bad-args');
  const flagged = riskCheck(repo, dir, ['run', '--phase', '0', '--base', base, '--head', '--output=/tmp/x']);
  assert.equal(flagged.ok, false, JSON.stringify(flagged));
  assert.equal(flagged.reason, 'bad-args');
  assert.deepEqual(traceLines(dir), [], 'a malformed call appended a record anyway');
});

function stageFile(repo, rel, body) {
  const file = join(repo, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  execFileSync('git', ['add', '--', rel], { cwd: repo });
}

test('risk-check run: --base <ref> --staged scans the INDEX and records it as staged', (t) => {
  const { repo, dir } = riskRepo(t);
  const head = commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged']);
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
  const { repo, dir } = riskRepo(t);
  const head = commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.base_id, head, JSON.stringify(r));
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  assert.match(r.index_id, /^[0-9a-f]{40,64}$/, JSON.stringify(r));
  assert.equal(r.index_id, tree, 'the envelope named an index other than the one it read');
  assert.equal(riskRecords(dir)[0].index_id, tree,
    'the envelope said one index and the record said another');
});

test('risk-check run: --staged reads the INDEX alone - an unadded worktree file is outside it', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  writeFileSync(join(repo, 'notes-only.ts'), AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.matches, [], JSON.stringify(r));
});

test('risk-check run: an EMPTY index is a completed empty check, not an unchecked one', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--base', 'HEAD', '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.checked, true, JSON.stringify(r));
  assert.equal(r.empty, true, JSON.stringify(r));
  assert.equal(r.staged, true);
});

test('risk-check run: --head and --staged together are two spellings of one scope, refused', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir,
    ['run', '--phase', '0', '--base', 'HEAD', '--head', 'HEAD', '--staged']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args', JSON.stringify(r));
  assert.deepEqual(traceLines(dir), [], 'a malformed call appended a record anyway');
});

test('risk-check run: a --staged run whose base does not resolve keeps the staged shape', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'no-such-ref', '--staged']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-diff', JSON.stringify(r));
  assert.equal(r.staged, true, JSON.stringify(r));
  assert.equal(r.base_id, null);
  const rec = riskRecords(dir)[0];
  assert.equal(rec.staged, true);
  assert.equal(rec.checked, false);
  assert.match(rec.detail, /^base\b/, rec.detail);
  assert.equal(rec.index_id, null, JSON.stringify(rec));
});

test('risk-check run: a REF-RANGE row carries no `staged` field at all', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal('staged' in r, false, JSON.stringify(r));
  assert.equal('staged' in riskRecords(dir)[0], false);
  assert.equal('index_id' in r, false, JSON.stringify(r));
  assert.equal('index_id' in riskRecords(dir)[0], false);
});

test('risk-check run: --plan with nothing after it is refused, never read as plan 1', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '--base', base, '--head', 'HEAD']);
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
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--repo', name, '--base', base, '--head', head]);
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
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--repo', name, '--base', base, '--head', head]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.some((m) => m.category === 'migrations'), JSON.stringify(r.matches));

  // the same file in the project's own repository under a neutral path says nothing
  const rootBase = commitFile(repo, 'README.md', 'start\n');
  const rootHead = commitFile(repo, 'docs/notes.txt', 'plain text\n');
  const plain = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '2', '--base', rootBase, '--head', rootHead]);
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.deepEqual(plain.matches, []);
});

test('risk-check run --repo: a directory that is not an ignored nested repository is refused and leaves no record', (t) => {
  const { repo, dir, clone } = cloneProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  mkdirSync(join(repo, 'docs'));
  for (const bad of ['docs', 'tests/', '../tests', 'nowhere']) {
    const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--repo', bad, '--base', base, '--head', base]);
    assert.equal(r.ok, false, `${bad}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'bad-args', bad);
  }
  assert.deepEqual(riskRecords(dir), []);
});

test('risk-check run --repo: --staged scans the clone\'s index against its base', (t) => {
  const { repo, dir, clone, name } = cloneProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  stageFile(clone, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--repo', name, '--base', base, '--staged']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.matches.some((m) => m.category === 'auth'), JSON.stringify(r.matches));
  assert.deepEqual([r.staged, r.repo, r.base_id], [true, name, base]);
  assert.equal(riskRecords(dir)[0].repo, name);
});

test('risk-check run: a call with no --repo leaves a record and an envelope with no `repo` field', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  const head = commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
  assert.equal('repo' in r, false, JSON.stringify(r));
  assert.equal('repo' in riskRecords(dir)[0], false);
});

const SPRINT = 'agile/sprints/1/sprint.json';
const storyFile = (number) => 'agile/stories/ST-' + number + '.json';
const sprintArgs = (dir) => ['--sprint', join(dir, SPRINT)];
const storyArgs = (dir, number) => [...sprintArgs(dir), '--story', join(dir, storyFile(number))];

function lifecycle(number, event, ts, sha = 'ae5ca09') {
  return JSON.stringify({ corr: SPRINT + '-' + sha, phase: SPRINT, ts, family: 'lifecycle', event,
    ...(event === 'phase_start' ? { sha } : { plan: storyFile(number), role: 'cad-executor' }) });
}

const FIRST_RUN = [
  lifecycle(1, 'phase_start', '2026-08-15T18:13:18.573Z'),
  lifecycle(1, 'dispatch', '2026-08-15T18:13:21.869Z'),
  lifecycle(1, 'checkpoint', '2026-08-15T18:22:22.335Z'),
  lifecycle(1, 'dispatch', '2026-08-15T18:34:27.371Z'),
  lifecycle(1, 'return', '2026-08-15T18:45:06.939Z'),
];

const ID_A = 'a'.repeat(40);
const ID_B = 'b'.repeat(40);

function oweRanges(dir, ranges) {
  const stories = new Map();
  for (const { plan, first, last } of ranges) {
    if (!stories.has(plan)) stories.set(plan, { id: 'ST-' + plan, range: [] });
    stories.get(plan).range.push({ first, last });
  }
  writeSprint(dir, [...stories.values()]);
}

function traceFixture(t, lines, owed = [{ plan: '1', first: ID_A, last: ID_B }]) {
  const dir = join(temp(t, 'cad-risk-status-'), '.planning');
  oweRanges(dir, owed);
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), lines.join('\n') + '\n');
  return dir;
}

const recordLine = (plan, base, head, extra = {}) => JSON.stringify({
  corr: SPRINT + '-ae5ca09', phase: SPRINT, ts: '2026-08-15T18:46:00.000Z',
  family: 'outcome', event: 'risk_check', plan: storyFile(plan), base, head, base_id: ID_A, head_id: ID_B,
  checked: true, categories: ['secrets'], matches: [], inconclusive: false,
  ...extra,
});

const receiptLine = (event, plan, extra = {}) => JSON.stringify({
  corr: SPRINT + '-ae5ca09', phase: SPRINT, ts: '2026-08-15T18:47:00.000Z',
  family: 'outcome', event, plan: storyFile(plan), trigger: 'risk_surface', base: ID_A, sha: ID_B,
  ...extra,
});

const RECEIPTS = ['adjudication', 'rearm', 'gate_pass', 'override'];

function riskStatus(dir, args, cwd) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'risk-check', 'status', ...args],
      { encoding: 'utf8', ...(cwd ? { cwd } : {}) });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...parseJson(stdout), _exit: code };
}

function repoFixture(t, lines) {
  const { repo, dir } = riskRepo(t);
  writeSprint(dir, [{}, {}]);
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${lines.join('\n')}\n`);
  return { repo, dir };
}

test('risk-check status: a completed range with no record refuses, naming the plan', (t) => {
  const dir = traceFixture(t, FIRST_RUN);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.equal(r._exit, 1);
  assert.deepEqual(r.missing, [storyFile('1')]);
  assert.match(r.hint, /risk-check run/);
});

test('risk-check status: appending the plan-1 record makes the identical call pass', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN, recordLine('1', 'ae5ca09', 'HEAD')]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans.length, 1);
  assert.equal(r.plans[0].state, 'recorded');
  assert.deepEqual(r.plans[0].records,
    [{
      base: 'ae5ca09', head: 'HEAD', base_id: ID_A, head_id: ID_B, staged: false, index_id: null,
      checked: true, inconclusive: false, matches: [], empty: false,
    }]);
});

test('risk-check status: an EMPTY committed range is `recorded`, not `risk-record-missing`', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  commitFile(repo, 'README.md', 'start\n');
  const run = riskCheck(repo, dir,
    ['run', ...storyArgs(dir, '1'), '--base', 'HEAD', '--head', 'HEAD']);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.empty, true, JSON.stringify(run));

  const r = riskStatus(dir, [...storyArgs(dir, '1'), '--base', 'HEAD', '--head', 'HEAD'], repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans.length, 1, JSON.stringify(r.plans));
  assert.equal(r.plans[0].state, 'recorded', JSON.stringify(r.plans[0]));
  assert.equal(r.plans[0].records[0].empty, true, JSON.stringify(r.plans[0].records));
  assert.equal(r.plans[0].records[0].checked, true);
  assert.equal(r.plans[0].records[0].inconclusive, false);
  assert.equal(r.missing, undefined);
});

test('risk-check status: a PRE-FIX empty-range record still refuses - an absent flag is not empty', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked');
  assert.equal(r.plans[0].records[0].empty, false,
    'a record written before the split read as an empty range');
  assert.deepEqual(r.missing, [storyFile('1')]);
});

test('risk-check status: a checkpoint AND a return for one plan report it once, not twice', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN, recordLine('1', 'ae5ca09', 'HEAD')]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.plans.length, 1, JSON.stringify(r.plans));
  assert.equal(r.plans[0].plan, storyFile('1'));
  assert.equal(r.plans[0].state, 'recorded');
});

test('risk-check status: a record from an earlier, narrower range is STALE, not satisfaction', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, recordLine('1', a, b, { base_id: a, head_id: b })].join('\n')}\n`);

  const stale = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', c], repo);
  assert.equal(stale.ok, false, JSON.stringify(stale));
  assert.equal(stale._exit, 1);
  assert.equal(stale.plans[0].state, 'stale');
  assert.deepEqual(stale.plans[0].wanted, { base: a, head: c, base_id: a, head_id: c });

  const matched = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(matched.ok, true, JSON.stringify(matched));
  assert.equal(matched._exit, 0);
});

test('risk-check status: a record left under `--head HEAD` does not satisfy a LATER HEAD', (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/one.md', 'one\n');
  const run = riskCheck(repo, dir,
    ['run', '--phase', '0', '--plan', '1', '--base', a, '--head', 'HEAD']);
  assert.equal(run.ok, true, JSON.stringify(run));

  const before = riskStatus(dir, ['--phase', '0', '--plan', '1', '--base', a, '--head', 'HEAD'], repo);
  assert.equal(before.ok, true, JSON.stringify(before));

  // The commit the record never saw.
  commitFile(repo, 'src/auth/login.ts', `const c = ${JWT_CALL}(raw, KEY);\n`);
  const after = riskStatus(dir, ['--phase', '0', '--plan', '1', '--base', a, '--head', 'HEAD'], repo);
  assert.equal(after.ok, false,
    `a record left under an earlier HEAD satisfied a wider one: ${JSON.stringify(after)}`);
  assert.equal(after._exit, 1);
  assert.equal(after.plans[0].state, 'stale');
});

test('risk-check status: a ref that cannot be resolved is a refusal, never a match', (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/one.md', 'one\n');
  riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', a, '--head', 'HEAD']);
  const r = riskStatus(dir,
    ['--phase', '0', '--plan', '1', '--base', a, '--head', 'no-such-ref'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unresolved-range', JSON.stringify(r));
  assert.equal(r._exit, 1);
});

test('risk-check status: a STAGED run is the record a staged ask finds', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const run = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(run.ok, true, JSON.stringify(run));
  const r = riskStatus(dir, ['--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'recorded', JSON.stringify(r.plans[0]));
  assert.equal(r.plans[0].wanted.staged, true, JSON.stringify(r.plans[0].wanted));
  assert.equal(r.plans[0].wanted.head_id, null);
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  assert.equal(r.plans[0].wanted.index_id, tree, JSON.stringify(r.plans[0].wanted));
});

test('risk-check status: a staged record does not answer for a LATER index', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'docs/notes.md', 'text\n');
  const run = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.deepEqual(run.matches, [], JSON.stringify(run.matches));
  const ask = ['--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged'];
  const before = riskStatus(dir, ask, repo);
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.equal(before.plans[0].state, 'recorded', JSON.stringify(before.plans[0]));

  // The index moves and HEAD does not - no commit, so the base id is unchanged.
  stageFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const after = riskStatus(dir, ask, repo);
  assert.equal(after.ok, false, JSON.stringify(after));
  assert.equal(after.reason, 'risk-record-missing', JSON.stringify(after));
  assert.equal(after.plans[0].state, 'stale', JSON.stringify(after.plans[0]));

  const again = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.ok(again.matches.some((m) => m.category === 'auth'), JSON.stringify(again.matches));
});

test('risk-check status: a staged record carrying NO index id is never a match', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  stageFile(repo, 'docs/notes.md', 'text\n');
  const run = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged']);
  assert.equal(run.ok, true, JSON.stringify(run));
  const stripped = traceLines(dir).map((e) => {
    if (e.family === 'outcome' && e.event === 'risk_check') delete e.index_id;
    return JSON.stringify(e);
  });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${stripped.join('\n')}\n`);
  const r = riskStatus(dir, ['--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing', JSON.stringify(r));
  assert.equal(r.plans[0].state, 'stale', JSON.stringify(r.plans[0]));
});

test('risk-check status: a REF-RANGE record does not satisfy a STAGED ask', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'docs/one.md', 'one\n');
  riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', base, '--head', 'HEAD']);
  const r = riskStatus(dir, ['--phase', '0', '--plan', '1', '--base', 'HEAD', '--staged'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing', JSON.stringify(r));
});

test('risk-check status: both scopes together, and a staged ask with no --plan, are refused', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const both = riskStatus(dir,
    ['--phase', '0', '--plan', '1', '--base', 'HEAD', '--head', 'HEAD', '--staged'], repo);
  assert.equal(both.ok, false, JSON.stringify(both));
  assert.equal(both.reason, 'bad-args', JSON.stringify(both));
  const planless = riskStatus(dir, ['--phase', '0', '--base', 'HEAD', '--staged'], repo);
  assert.equal(planless.ok, false, JSON.stringify(planless));
  assert.equal(planless.reason, 'bad-args', JSON.stringify(planless));
});

test('risk-check status: a staged ask whose base does not resolve refuses, naming `base`', (t) => {
  const { repo, dir } = riskRepo(t);
  commitFile(repo, 'README.md', 'start\n');
  const r = riskStatus(dir, ['--phase', '0', '--plan', '1', '--base', 'no-such-ref', '--staged'], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unresolved-range', JSON.stringify(r));
  assert.equal(r.staged, true, JSON.stringify(r));
  assert.match(r.detail, /^base\b/, r.detail);
});

test('risk-check run: the record carries the resolved commit ids beside the spellings', (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/notes.md', 'text\n');
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--plan', '1', '--base', a, '--head', 'HEAD']);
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
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked');
  assert.equal(r.plans[0].records[0].checked, false,
    'the verdict fields were dropped off the row, so a reader cannot see why');
  assert.deepEqual(r.missing, [storyFile('1')]);
});

test('risk-check status: a NAMED range whose only record is unchecked is refused too', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FIRST_RUN,
    recordLine('1', a, b, { base_id: a, head_id: b, checked: false, inconclusive: true })].join('\n')}\n`);
  const r = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked',
    'a matching ref pair on an unchecked record read as satisfaction');
});

test('risk-check status: an INCONCLUSIVE record satisfies the RECORD half, with the flag on the row', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { inconclusive: true }),
    receiptLine('adjudication', '1')]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans[0].state, 'recorded');
  assert.equal(r.plans[0].records[0].inconclusive, true,
    'the row hides that the range was never judged');
});

test('risk-check status: a sprint with no closed story range is ok:true and empty', (t) => {
  const dir = traceFixture(t, [FIRST_RUN[0]], []);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.plans, []);
});

test('risk-check status: the range triple is all three or none', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN, recordLine('1', 'refA', 'refB')]);
  const half = riskStatus(dir, [...storyArgs(dir, '1')]);
  assert.equal(half.ok, false, JSON.stringify(half));
  assert.equal(half.reason, 'bad-args');
});

/** The clone shares its sprint anchor across the run and status calls. */
function cloneStatusProject(t) {
  const made = cloneProject(t);
  writeSprint(made.dir);
  mkdirSync(recordsDir(made.dir), { recursive: true });
  writeFileSync(join(recordsDir(made.dir), 'trace.jsonl'), `${FIRST_RUN[0]}\n`);
  return made;
}

test('risk-check status --repo: a matched clone range is refused until its fire receipt is recorded, then passes', (t) => {
  const { repo, dir, clone, name } = cloneStatusProject(t);
  const base = commitFile(clone, 'README.md', 'start\n');
  const head = commitFile(clone, 'src/auth/login.ts', AUTH_MODULE);
  const ran = riskCheck(repo, dir, ['run', ...storyArgs(dir, '1'), '--repo', name, '--base', base, '--head', head]);
  assert.equal(ran.ok, true, JSON.stringify(ran));
  const ask = [...storyArgs(dir, '1'), '--repo', name, '--base', base, '--head', head];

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
  const clones = riskStatus(dir, [...storyArgs(dir, '1'), '--repo', name, '--base', a, '--head', b], repo);
  assert.equal(clones.ok, false, JSON.stringify(clones));
  assert.equal(clones.plans[0].state, 'stale');
  // the clone's record holds the project's ids and names the clone
  const project = riskStatus(dir, [...storyArgs(dir, '1'), '--base', pa, '--head', pb], repo);
  assert.equal(project.ok, false, JSON.stringify(project));
  assert.equal(project.plans[0].state, 'stale');
});

test('risk-check status --repo: with no named range it is refused, since the sprint-wide answer names no repository', (t) => {
  const { repo, dir, name } = cloneStatusProject(t);
  const r = riskStatus(dir, [...sprintArgs(dir), '--repo', name], repo);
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
  const { repo, dir } = repoFixture(t, [FIRST_RUN[0]]);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const r = riskStatus(dir, [...storyArgs(dir, '2'), '--base', a, '--head', b], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.missing, [storyFile('2')]);
});

const SECOND_INVOCATION = [
  lifecycle(2, 'phase_start', '2026-08-15T19:00:00.000Z', 'bbbbbbb'),
  lifecycle(2, 'dispatch', '2026-08-15T19:02:00.000Z', 'bbbbbbb'),
  lifecycle(2, 'return', '2026-08-15T19:10:00.000Z', 'bbbbbbb'),
];

const TWO_STORIES = ['1', '2'].map((plan) => ({ plan, first: ID_A, last: ID_B }));

test('risk-check status: an EARLIER invocation of the same cycle is still required', (t) => {
  const dir = traceFixture(t, [
    ...FIRST_RUN,                              // invocation 1 completed plan 1
    ...SECOND_INVOCATION,                           // invocation 2 completed plan 2
    recordLine('2', 'bbbbbbb', 'HEAD', { corr: SPRINT + '-bbbbbbb', ts: '2026-08-15T19:11:00.000Z' }),
  ], TWO_STORIES);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.reason, 'risk-record-missing');
  assert.deepEqual(r.missing, [storyFile('1')]);
  const late = r.plans.find((/** @type {any} */ p) => p.plan === storyFile('2'));
  assert.equal(late.state, 'recorded', JSON.stringify(late));
});

test('risk-check status: the current sprint still owes a second story under the same anchor', (t) => {
  const thisRun = [lifecycle(2, 'dispatch', '2026-08-15T19:00:00.000Z'), lifecycle(2, 'return', '2026-08-15T19:02:00.000Z')];
  const dir = traceFixture(t, [...FIRST_RUN, ...thisRun, recordLine('1', 'ae5ca09', 'HEAD')], TWO_STORIES);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.reason, 'risk-record-missing');
  assert.deepEqual(r.missing, [storyFile('2')]);
});

test('risk-check status: a record before a cycle boundary does not satisfy this run', (t) => {
  const stale = recordLine('1', 'ae5ca09', 'HEAD', { corr: SPRINT + '-3a24ad9', ts: '2026-08-14T19:30:00.000Z' });
  const boundary = JSON.stringify({ family: 'lifecycle', event: 'cycle_boundary', ts: '2026-08-15T18:00:00.000Z' });
  const dir = traceFixture(t, [lifecycle(1, 'phase_start', '2026-08-14T18:00:00.000Z', '3a24ad9'), stale, boundary, ...FIRST_RUN]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.deepEqual(r.missing, [storyFile('1')]);
});
test('risk-check status: a MATCHED range with no fire receipt is refused', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.deepEqual(r.missing, [storyFile('1')]);
  assert.equal(r.plans[0].state, 'unfired');
  assert.deepEqual(r.plans[0].records[0].matches, ['secrets']);
  assert.match(r.hint, /risk_surface/);
  assert.doesNotMatch(r.hint, /risk-check run/);
});

for (const name of RECEIPTS) {
  test(`risk-check status: an outcome \`${name}\` clears a matched range`, (t) => {
    const dir = traceFixture(t, [...FIRST_RUN,
      recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
      receiptLine(name, '1', name === 'override' ? { detail: 'the user cleared it' } : {})]);
    const r = riskStatus(dir, sprintArgs(dir));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r._exit, 0);
    assert.equal(r.plans[0].state, 'recorded');
  });

  test(`risk-check status: an outcome \`${name}\` for ANOTHER trigger clears nothing`, (t) => {
    const dir = traceFixture(t, [...FIRST_RUN,
      recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
      receiptLine(name, '1', { trigger: 'diff' })]);
    const r = riskStatus(dir, sprintArgs(dir));
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r._exit, 1);
    assert.equal(r.plans[0].state, 'unfired');
  });
}

test('risk-check status: a range the detector CLEARED needs no receipt at all', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: [], inconclusive: false })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.plans[0].state, 'recorded');
});

test('risk-check status: an INCONCLUSIVE range still needs the fire receipt', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { inconclusive: true })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check status: a checked:false record reports `unchecked`, never the new state', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r._exit, 1);
  assert.equal(r.plans[0].state, 'unchecked');
  assert.equal(r.reason, 'risk-record-missing');
  assert.match(r.hint, /risk-check run/);
});

test('risk-check status: a NAMED range that matched is refused until its fire is recorded', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const matched = recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FIRST_RUN, matched].join('\n')}\n`);
  const before = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.plans[0].state, 'unfired');

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, matched, receiptLine('gate_pass', '1')].join('\n')}\n`);
  const unbound = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(unbound.ok, false, JSON.stringify(unbound));
  assert.equal(unbound.plans[0].state, 'unfired');

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, matched, receiptLine('gate_pass', '1', { sha: b, base: a })].join('\n')}\n`);
  const after = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');
});

test('risk-check status: an explicit user OVERRIDE written through the seam clears the range', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets', 'migrations'] })]);
  const refused = riskStatus(dir, sprintArgs(dir));
  assert.equal(refused.ok, false, JSON.stringify(refused));

  const reasonFile = join(dir, 'override-reason.txt');
  writeFileSync(reasonFile, 'the secrets hit is a fixture key in a test file; accepted\n');
  const appended = parseJson(execFileSync('node', [PLANNING, '--dir', dir,
    'trace', 'append', ...storyArgs(dir, '1'), '--family', 'outcome', '--event', 'override',
    '--trigger', 'risk_surface', '--base', ID_A, '--sha', ID_B,
    '--survivors', '1', '--downgraded', '0', '--refuted', '0',
    '--detail-file', reasonFile],
  { encoding: 'utf8' }));
  assert.equal(appended.ok, true, JSON.stringify(appended));
  assert.equal(appended.written, true, JSON.stringify(appended));

  const cleared = riskStatus(dir, sprintArgs(dir));
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared._exit, 0);
  assert.equal(cleared.plans[0].state, 'recorded');
  const receipt = traceLines(dir).find((e) => e.event === 'override');
  assert.equal(receipt.trigger, 'risk_surface');
  assert.match(receipt.detail, /fixture key/);
});

// --- the three the blocking risk_surface gate found on plan 2's own range ----

test('risk-check status: an earlier fire\'s receipt does not clear a LATER matched range', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const first = recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] });
  const widened = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  const fired = receiptLine('gate_pass', '1', { sha: b, base: a });

  // The first range is settled by its own receipt.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FIRST_RUN, first, fired].join('\n')}\n`);
  const one = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(one.ok, true, JSON.stringify(one));

  // The widened one is NOT, on the strength of that same receipt.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, first, fired, widened].join('\n')}\n`);
  const two = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', c], repo);
  assert.equal(two.ok, false, JSON.stringify(two));
  assert.equal(two.plans[0].state, 'unfired');

  // ...until its own fire is recorded against it.
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, first, fired, widened, receiptLine('gate_pass', '1', { sha: c, base: a })].join('\n')}\n`);
  const three = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', c], repo);
  assert.equal(three.ok, true, JSON.stringify(three));
});

test('risk-check status: a non-empty matches nothing can name still reads as FIRED', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: [null] })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
  // And the reported record still shows only what the trace held.
  assert.deepEqual(r.plans[0].records[0].matches, []);
  assert.ok(!('matched_unnamed' in r.plans[0].records[0]), 'the internal flag stays internal');
});

test('risk-check status: a reasonless override is not a receipt', (t) => {
  const bare = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
    receiptLine('override', '1')]);
  const r = riskStatus(bare, sprintArgs(bare));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');

  const blank = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
    receiptLine('override', '1', { detail: '   ' })]);
  assert.equal(riskStatus(blank, sprintArgs(blank)).ok, false, 'whitespace is not a reason');
});

test('risk-check status: the SPRINT-WIDE arm needs a receipt per fired range too', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const first = recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] });
  const widened = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  const fired = receiptLine('gate_pass', '1', { sha: b, base: a });
  oweRanges(dir, [{ plan: '1', first: a, last: c }]);

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, first, fired, widened].join('\n')}\n`);
  const r = riskStatus(dir, sprintArgs(dir), repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, first, fired, widened,
      receiptLine('gate_pass', '1', { sha: c, base: a })].join('\n')}\n`);
  assert.equal(riskStatus(dir, sprintArgs(dir), repo).ok, true);
});

test('risk-check status: the NAMED arm holds the plan\'s other fired ranges to a receipt too', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const lines = [...FIRST_RUN,
    recordLine('1', a, b, { base_id: a, head_id: b, matches: ['secrets'] }),
    receiptLine('gate_pass', '1', { sha: b, base: a }),
    recordLine('1', b, c, { base_id: b, head_id: c, matches: ['secrets'] }),
    recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] }),
    receiptLine('gate_pass', '1', { sha: c, base: a })];
  const named = [...storyArgs(dir, '1'), '--base', a, '--head', c];
  // each dispatch recorded its own range: the build's a..b and the fix's b..c
  oweRanges(dir, [{ plan: '1', first: a, last: b }, { plan: '1', first: b, last: c }]);

  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${lines.join('\n')}\n`);
  const orphan = riskStatus(dir, named, repo);
  assert.equal(orphan.ok, false, JSON.stringify(orphan));
  assert.deepEqual(orphan.plans.map((p) => p.state), ['recorded', 'unfired', 'recorded']);
  assert.equal(riskStatus(dir, sprintArgs(dir), repo).reason, 'risk-fire-missing', 'the two arms agree');

  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...lines, receiptLine('gate_pass', '1', { sha: c, base: b })].join('\n')}\n`);
  assert.equal(riskStatus(dir, named, repo).ok, true);
  assert.equal(riskStatus(dir, sprintArgs(dir), repo).ok, true);
});

test('risk-check status: a receipt for another BASE over the same head settles nothing', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const wide = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  // The fire judged the NARROW range b..c only.
  const narrowFire = receiptLine('gate_pass', '1', { sha: c, base: b });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FIRST_RUN, wide, narrowFire].join('\n')}\n`);
  const r = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', c], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check status: a receipt with no --base settles nothing when the record has ids', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  assert.ok(b);
  const wide = recordLine('1', a, c, { base_id: a, head_id: c, matches: ['secrets'] });
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, wide, receiptLine('gate_pass', '1', { sha: c })].join('\n')}\n`);
  const r = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', c], repo);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check status: a receipt written with no --story joins nothing', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { matches: ['secrets'] }),
    JSON.stringify({
      corr: SPRINT + '-ae5ca09', phase: SPRINT, ts: '2026-08-15T18:47:00.000Z',
      family: 'outcome', event: 'adjudication', trigger: 'risk_surface',
    })]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unfired');
});

test('risk-check run: an UNANSWERED project is refused rather than detected on a defaulted scope', (t) => {
  const { repo, dir } = riskRepo(t, { answered: false });
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--base', base, '--head', 'HEAD']);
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
  const { repo, dir } = riskRepo(t, { answered: false });
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir,
    ['run', '--phase', '0', '--base', base, '--head', 'HEAD', '--surfaces', 'auth,secrets']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.categories, ['auth', 'secrets']);
  assert.equal(riskRecords(dir).length, 1);
});

test('risk-check run: a half-answered list fails SAFE - refused, not narrowed to its valid subset', (t) => {
  const { repo, dir } = riskRepo(t, { answered: false });
  writeFileSync(join(dir, 'config.json'),
    JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ['auth', 'secret'] } } } }));
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'surfaces-unanswered');
});

test('risk-check run: the ANSWERED set scopes detection, rather than being resolved and dropped', (t) => {
  const { repo, dir } = riskRepo(t, { answered: false });
  writeFileSync(join(dir, 'config.json'),
    JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ['secrets'] } } } }));
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  const r = riskCheck(repo, dir, ['run', '--phase', '0', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.categories, ['secrets'],
    'detection ran on a scope the project did not choose');
  assert.deepEqual(r.matches, [],
    'an auth-only diff matched under a secrets-only scope');
});

test('risk-check run: a TORN config layer is refused even when --surfaces was named', (t) => {
  const { repo, dir } = riskRepo(t, { answered: false });
  writeFileSync(join(dir, 'config.json'), '{"review": {"triggers":');
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth/login.ts', AUTH_MODULE);
  for (const args of [[], ['--surfaces', 'auth']]) {
    const r = riskCheck(repo, dir,
      ['run', '--phase', '0', '--base', base, '--head', 'HEAD', ...args]);
    assert.equal(r.ok, false, `${JSON.stringify(args)}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'surfaces-unanswered', JSON.stringify(args));
  }
  assert.deepEqual(traceLines(dir), [], 'a torn layer recorded a detection anyway');
});

test('risk-check run: the answer is judged against the schema enum, not a local list', () => {
  const schema = parseJson(readFileSync(join(HERE, '..', 'config.schema.json'), 'utf8'));
  const spec = schema.keys['review.triggers.risk_surface.surfaces'];
  assert.ok(spec, 'config.schema.json defines no review.triggers.risk_surface.surfaces');
  assert.deepEqual(spec.values, ALL,
    'config.schema.json and lib/surface-scan.mjs disagree on the eight categories');
});

// --- the census: neither file matches the detector ----------------------------

const wholeFileAdd = (rel, body) => {
  const lines = body.split('\n');
  return `diff --git a/${rel} b/${rel}\nnew file mode 100644\n`
    + `index 0000000..1111111\n--- /dev/null\n+++ b/${rel}\n`
    + `@@ -0,0 +1,${lines.length} @@\n`
    + `${lines.map((l) => `+${l}`).join('\n')}\n`;
};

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

const PARSE_CALL = 'JSON.' + 'parse';
/** A body whose one line reads a request payload. */
const PARSE_BODY = `export const read = (s) => ${PARSE_CALL}(s);\n`;
const SIGNAL_CORPUS = [AUTH_MODULE, MIGRATION_SQL, DESTRUCTIVE_LINE, PARSE_BODY].join('\n');

test('scanDeclared: a declared path with NO body still matches by path segment', () => {
  const r = scanDeclared([{ path: 'src/auth/session.rs' }], ALL);
  assert.deepEqual(r.matches, [{ category: 'auth', signal: 'path segment auth' }]);
  assert.deepEqual(r.categories, ALL);
});

test('scanDeclared: a body matches only when its category is in the vocabulary', () => {
  const files = [{ path: 'src/read.mjs', body: PARSE_BODY }];
  const inScope = scanDeclared(files, ['untrusted_input']);
  assert.deepEqual(inScope.matches,
    [{ category: 'untrusted_input', signal: 'body line: a ' + PARSE_CALL + ' call' }]);
  const outOfScope = scanDeclared(files, ['secrets', 'destructive']);
  assert.deepEqual(outOfScope.matches, []);
  assert.deepEqual(outOfScope.categories, ['secrets', 'destructive']);
});

test('scanDeclared: a signal-table file is exempt from the CONTENT pass, by path', () => {
  const rel = 'cadence-core/bin/lib/surface-scan.mjs';
  const body = readFileSync(join(HERE, 'lib', 'surface-scan.mjs'), 'utf8');
  assert.deepEqual(scanDeclared([{ path: rel, body }], ALL).matches, []);
  const elsewhere = scanDeclared([{ path: 'vendor/copied.mjs', body }], ALL).matches;
  assert.ok(elsewhere.length >= 1,
    `the exemption is only meaningful if these bytes DO match elsewhere: ${JSON.stringify(elsewhere)}`);
  assert.deepEqual(scanDeclared([{ path: `vendor/cadence/${rel}`, body }], ALL).matches, []);
});

test('scanDeclared: the OTHER signal-table file matches nothing under either path', () => {
  const body = readFileSync(join(HERE, 'lib', 'risk-diff.mjs'), 'utf8');
  assert.deepEqual(scanDeclared([{ path: 'cadence-core/bin/lib/risk-diff.mjs', body }], ALL).matches, []);
  assert.deepEqual(scanDeclared([{ path: 'vendor/copied.mjs', body }], ALL).matches, []);
});

test('scanDeclared: a content match says `body line`, and never that a line CHANGED', () => {
  const declared = scanDeclared([{ path: 'src/read.mjs', body: PARSE_BODY }],
    ['untrusted_input']).matches[0].signal;
  const diffed = scanDiff(diffOf('src/read.mjs', [PARSE_BODY.trim()]),
    ['untrusted_input']).matches[0].signal;
  assert.equal(declared, 'body line: a ' + PARSE_CALL + ' call');
  assert.equal(diffed, 'changed line: a ' + PARSE_CALL + ' call');
  assert.equal(declared.slice('body line: '.length),
    diffed.slice('changed line: '.length));
});

test('scanDeclared: no signal this face returns anywhere contains "changed line"', () => {
  let content = 0;
  for (const category of ALL) {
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
  const body = `${DESTRUCTIVE_LINE}\nconst read = (s) => ${PARSE_CALL}(s);\n`;
  const scope = ['destructive', 'untrusted_input'];
  for (const doc of ['docs/METHOD.md', 'docs/guide.markdown', 'notes.mdx',
    'CHANGELOG.txt', 'docs/index.rst', 'docs/index.adoc', 'DOCS/UPPER.MD']) {
    assert.deepEqual(scanDeclared([{ path: doc, body }], scope).matches, [], doc);
  }
  for (const src of ['cadence-core/bin/lib/run.mjs', 'scripts/deploy.sh']) {
    assert.deepEqual(scanDeclared([{ path: src, body }], scope).matches
      .map((m) => m.category), ['destructive', 'untrusted_input'], src);
  }
});

test('scanDeclared: a document still evidences by PATH, and no extension is not a document', () => {
  assert.deepEqual(scanDeclared([{ path: 'docs/auth/note.md' }], ALL).matches,
    [{ category: 'auth', signal: 'path segment auth' }]);
  // ...and a body it does have changes nothing about that path signal.
  assert.deepEqual(scanDeclared([{ path: 'docs/auth/note.md', body: PARSE_BODY }],
    ['auth', 'untrusted_input']).matches,
    [{ category: 'auth', signal: 'path segment auth' }]);
  assert.deepEqual(scanDeclared([{ path: 'scripts/deploy', body: PARSE_BODY }],
    ['untrusted_input']).matches.map((m) => m.category), ['untrusted_input']);
  assert.deepEqual(scanDeclared([{ path: 'Makefile', body: PARSE_BODY }],
    ['untrusted_input']).matches.map((m) => m.category), ['untrusted_input']);
});

test('scanDeclared: the document rule is scoped to THIS face - scanDiff still reads a .md hunk', () => {
  const scope = ['destructive'];
  assert.deepEqual(scanDiff(diffOf('docs/METHOD.md', [DESTRUCTIVE_LINE]), scope).matches
    .map((m) => m.category), ['destructive']);
  assert.deepEqual(scanDeclared([{ path: 'docs/METHOD.md', body: `${DESTRUCTIVE_LINE}\n` }],
    scope).matches, []);
});

const RM_CALL = 'rm' + 'Sync';
const IMPORT_ONLY = `import { ${RM_CALL} } from 'node:fs';\n`;
/** The same name, invoked. This is the line the floor exists for. */
const DELETE_CALL = `${RM_CALL}(dir, { recursive: true });\n`;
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
  const body = `const rows = ${PARSE_CALL}(readFileSync(p));\n`;
  assert.deepEqual(scanDeclared([{ path: 'src/read.mjs', body }],
    ['untrusted_input']).matches.map((m) => m.category), ['untrusted_input']);
});

test('scanDeclared: a MIXED line is never withheld - the exemption ends at the statement', () => {
  const scope = ['destructive'];
  const mixed = `import { ${RM_CALL} } from 'node:fs'; ${RM_CALL}(dir, { recursive: true });\n`;
  const dynamic = `import('node:fs').then(({ ${RM_CALL} }) => ${RM_CALL}(d));\n`;
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: mixed }],
    scope).matches.map((m) => m.category), ['destructive']);
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: dynamic }],
    scope).matches.map((m) => m.category), ['destructive']);
});

test('scanDeclared: the line-kind rule is scoped to THIS face - scanDiff still reads an added import', () => {
  const scope = ['destructive'];
  assert.deepEqual(scanDiff(diffOf('src/teardown.mjs', [IMPORT_ONLY.trimEnd()]), scope)
    .matches.map((m) => m.category), ['destructive']);
  assert.deepEqual(scanDeclared([{ path: 'src/teardown.mjs', body: IMPORT_ONLY }],
    scope).matches, []);
});

test('scanDeclared: `withheld` names the file and the category whose only evidence was withheld', () => {
  const r = scanDeclared([{ path: 'src/teardown.mjs', body: IMPORT_ONLY }], ALL);
  assert.deepEqual(r.matches, []);
  assert.deepEqual(r.withheld, [{ path: 'src/teardown.mjs', category: 'destructive' }]);
});

test('scanDeclared: a category that SURVIVES on a kept line is not named as withheld', () => {
  const body = IMPORT_ONLY + DELETE_CALL;
  const r = scanDeclared([{ path: 'src/teardown.mjs', body }], ALL);
  assert.deepEqual(r.matches.map((m) => m.category), ['destructive']);
  assert.deepEqual(r.withheld, [], JSON.stringify(r.withheld));
});

test('scanDeclared: PATH evidence is never reported as withheld - the exemption did not cost it', () => {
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
  for (const files of [null, 7, 'src/a.mjs', {}, [null, 7, {}, { path: 5 }, '']]) {
    assert.deepEqual(scanDeclared(files, ALL).matches, [], JSON.stringify(files));
  }
  assert.deepEqual(scanDeclared([{ path: 'src/auth/session.rs' }], null),
    { categories: [], matches: [], withheld: [] });
  assert.deepEqual(scanDeclared(['src/auth/session.rs'], ALL).matches,
    [{ category: 'auth', signal: 'path segment auth' }]);
});

test('scanDeclared: one signal ORDER serves both faces - path evidence wins over content', () => {
  const body = `-----BEGIN RSA PRIVATE ${'KEY'}-----\n`;
  const declared = scanDeclared([{ path: 'deploy/host.pem', body }], ['secrets']);
  const diffed = scanDiff(wholeFileAdd('deploy/host.pem', body), ['secrets']);
  assert.deepEqual(declared.matches, [{ category: 'secrets', signal: '.pem file' }]);
  assert.deepEqual(diffed.matches, declared.matches);
});
const skipLine = (plan, sha, extra = {}) => JSON.stringify({
  corr: SPRINT + '-ae5ca09', phase: SPRINT, ts: '2026-08-15T18:46:00.000Z',
  family: 'outcome', event: 'risk_check_skipped', plan: storyFile(plan), sha,
  ...extra,
});

const STORY_2_RETURN = [
  lifecycle(2, 'dispatch', '2026-08-15T18:50:00.000Z'),
  lifecycle(2, 'return', '2026-08-15T18:55:00.000Z'),
];
test('risk-check status: a skipped EARLIER plan does not refuse a LATER plan\'s named range', (t) => {
  const { repo, dir } = repoFixture(t, FIRST_RUN);
  const a = commitFile(repo, 'README.md', 'start\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'),
    `${[...FIRST_RUN, skipLine('1', a), ...STORY_2_RETURN].join('\n')}\n`);
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const run = riskCheck(repo, dir,
    ['run', ...storyArgs(dir, '2'), '--base', a, '--head', b]);
  assert.equal(run.ok, true, JSON.stringify(run));

  const r = riskStatus(dir, [...storyArgs(dir, '2'), '--base', a, '--head', b], repo);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r._exit, 0);
  assert.equal(r.missing, undefined);
  // a plan that landed nothing records no range, so it owes nothing and holds no later plan
  assert.deepEqual(r.plans.map((/** @type {any} */ p) => [p.plan, p.state]), [[storyFile('2'), 'recorded']]);
  assert.equal(r.plans[0].skips, undefined, 'a row with no skip keeps the shape it had');
});

const STORY_3_RETURN = [
  lifecycle(3, 'dispatch', '2026-08-15T18:56:00.000Z'),
  lifecycle(3, 'return', '2026-08-15T18:58:00.000Z'),
];
function threePlanRecord(t, { record3 = true } = {}) {
  const { repo, dir } = repoFixture(t, [...FIRST_RUN, ...STORY_2_RETURN, ...STORY_3_RETURN]);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  const d = commitFile(repo, 'docs/three.md', 'three\n');
  oweRanges(dir, [['1', a, b], ['2', b, c], ['3', c, d]].map(([plan, first, last]) => ({ plan, first, last })));
  const ranges = [['1', a, b], ['2', b, c], ...(record3 ? [['3', c, d]] : [])];
  for (const [plan, base, head] of ranges) {
    const run = riskCheck(repo, dir, ['run', ...storyArgs(dir, plan), '--base', base, '--head', head]);
    assert.equal(run.ok, true, JSON.stringify(run));
  }
  return { repo, dir, b, c };
}

/** Plan 2's row whole, the others down to plan and state - D-05's narrowed print. */
function assertNarrowed(/** @type {any} */ r) {
  const two = r.plans.find((/** @type {any} */ p) => p.plan === storyFile('2'));
  assert.ok(Array.isArray(two.records) && two.records.length === 1, JSON.stringify(two));
  assert.ok('wanted' in two, JSON.stringify(two));
  for (const plan of ['1', '3']) {
    const row = r.plans.find((/** @type {any} */ p) => p.plan === storyFile(plan));
    assert.deepEqual(Object.keys(row).sort(), ['plan', 'state'], JSON.stringify(row));
  }
}

test('risk-check status --story prints records on the named story\'s row only, and the verdict is the one it was', (t) => {
  // the verdicts below were typed in from this same call on the code before the narrowing
  const all = threePlanRecord(t);
  const pass = riskStatus(all.dir, [...storyArgs(all.dir, '2'), '--base', all.b, '--head', all.c], all.repo);
  assert.equal(pass.ok, true, JSON.stringify(pass));
  assertNarrowed(pass);
  const wide = riskStatus(all.dir, sprintArgs(all.dir), all.repo);
  assert.equal(wide.plans.length, 3);
  for (const row of wide.plans) assert.equal(row.records.length, 1, JSON.stringify(row));

  const gap = threePlanRecord(t, { record3: false });
  const refused = riskStatus(gap.dir, [...storyArgs(gap.dir, '2'), '--base', gap.b, '--head', gap.c], gap.repo);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.reason, 'risk-record-missing');
  assert.deepEqual(refused.missing, [storyFile('3')]);
  const sprint = join(gap.dir, SPRINT);
  assert.equal(refused.hint, 'run risk-check run --sprint ' + sprint + ' --story <file> --base <ref> --head <ref> for each story'
    + ' listed (or, for a story that landed no commits, trace append --sprint ' + sprint + ' --story <file>'
    + ' --family outcome --event risk_check_skipped --sha <that end>), then re-run this check');
  assertNarrowed(refused);
  assert.equal(refused.plans.find((/** @type {any} */ p) => p.plan === storyFile('3')).state, 'missing');
});

test('risk-check status: a skip carrying NO sha satisfies nothing', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN, skipLine('1', undefined)]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-record-missing');
  assert.equal(r.plans[0].state, 'missing');
  assert.equal(r.plans[0].skips, undefined);
  assert.match(r.hint, /risk_check_skipped/);
});

test('risk-check status: a skip answers only for the self-comparing range it describes', (t) => {
  const { repo, dir } = repoFixture(t, [FIRST_RUN[0]]);
  const a = commitFile(repo, 'README.md', 'start\n');
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), `${[...FIRST_RUN, skipLine('1', a)].join('\n')}\n`);
  const same = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', a], repo);
  assert.equal(same.ok, true, JSON.stringify(same));
  assert.equal(same.plans.find((/** @type {any} */ p) => p.plan === storyFile('1')).state, 'skipped');
  assert.deepEqual(same.plans.find((/** @type {any} */ p) => p.plan === storyFile('1')).skips, [a]);

  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const real = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--head', b], repo);
  assert.equal(real.ok, false, JSON.stringify(real));
  assert.equal(real.plans.find((/** @type {any} */ p) => p.plan === storyFile('1')).state, 'missing');

  const staged = riskStatus(dir, [...storyArgs(dir, '1'), '--base', a, '--staged'], repo);
  assert.equal(staged.ok, false, JSON.stringify(staged));
  assert.equal(staged.plans.find((/** @type {any} */ p) => p.plan === storyFile('1')).state, 'missing');
});

test('risk-check status: a record outranks a skip for the same plan', (t) => {
  const dir = traceFixture(t, [...FIRST_RUN,
    recordLine('1', 'ae5ca09', 'HEAD', { checked: false, inconclusive: true }),
    skipLine('1', 'ae5ca09ae5ca09')]);
  const r = riskStatus(dir, sprintArgs(dir));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.plans[0].state, 'unchecked');
});

test('risk-check status holds a story range through review and releases it when done', (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/one.md', 'one\n');
  const range = [{ first: a, last: b }];
  writeSprint(dir, [{ range }, {}]);
  const owed = riskStatus(dir, sprintArgs(dir), repo);
  assert.deepEqual([owed.ok, owed.reason, owed.missing], [false, 'risk-record-missing', [storyFile('1')]], JSON.stringify(owed));
  assert.deepEqual([owed.plans[0].base, owed.plans[0].head], [a, b]);
  // a later plan's own named status is held by the wave-mate's range too
  const c = commitFile(repo, 'docs/two.md', 'two\n');
  assert.equal(riskCheck(repo, dir, ['run', ...storyArgs(dir, '2'), '--base', b, '--head', c]).ok, true);
  assert.equal(riskStatus(dir, [...storyArgs(dir, '2'), '--base', b, '--head', c], repo).reason, 'risk-record-missing');
  // the range's ends are on disk, so the missing record can always be run
  assert.equal(riskCheck(repo, dir, ['run', ...storyArgs(dir, '1'), '--base', a, '--head', b]).ok, true);
  assert.equal(riskStatus(dir, [...storyArgs(dir, '2'), '--base', b, '--head', c], repo).ok, true);
  assert.equal(riskStatus(dir, sprintArgs(dir), repo).ok, true);
  // A story in review still needs a record on a fresh checkout.
  writeFileSync(join(recordsDir(dir), 'trace.jsonl'), '');
  writeSprint(dir, [{ range, status: 'review' }, {}]);
  assert.equal(riskStatus(dir, sprintArgs(dir), repo).ok, false);
  writeSprint(dir, [{ range, status: 'done' }, {}]);
  assert.equal(riskStatus(dir, sprintArgs(dir), repo).ok, true);
});

test("risk-check status: one story's missing record holds the other story's status", (t) => {
  const { repo, dir } = riskRepo(t);
  const a = commitFile(repo, 'README.md', 'start\n');
  const b = commitFile(repo, 'docs/four.md', 'four\n');
  const c = commitFile(repo, 'docs/five.md', 'five\n');
  oweRanges(dir, [{ plan: '4', first: a, last: b }, { plan: '5', first: b, last: c }]);
  assert.equal(riskCheck(repo, dir, ['run', ...storyArgs(dir, '5'), '--base', b, '--head', c]).ok, true);
  // ST-4's missing record also holds ST-5.
  const held = riskStatus(dir, [...storyArgs(dir, '5'), '--base', b, '--head', c], repo);
  assert.deepEqual([held.ok, held.reason], [false, 'risk-record-missing'], JSON.stringify(held));
  assert.equal(riskCheck(repo, dir, ['run', ...storyArgs(dir, '4'), '--base', a, '--head', b]).ok, true);
  assert.equal(riskStatus(dir, [...storyArgs(dir, '5'), '--base', b, '--head', c], repo).ok, true);
});
