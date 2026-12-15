import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requirePlanKey } from '../cadence-core/bin/lib/plan-key.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';

/** [value, accepted, why] - the grammar, stated once. */
export const PLAN_KEYS = [
  ['1', true, 'a numeric worker key'],
  ['2', true, 'any plan number, not just the first'],
  ['10', true, 'more than one digit'],
  ['1-fix', true,
    'a fix pass has its own worker key'],
  ['1-cut-b', true, 'the second continuation of one plan - measured on this repo\'s own trace'],
  ['cad-verifier', true, 'a worker key can be a role name'],
  [true, false,
    'a valueless --plan: parseArgs gives it the boolean true and Number(true) is 1, so the '
    + 'answer would be recorded against plan 1 (the VAL-01 rail)'],
  [undefined, false, 'an absent value is not a key'],
  [42, false, 'a non-string of any kind, so no caller can hand this a number and be trusted'],
  ['', false, 'the empty key identifies nothing, and status groups completed ranges by it'],
  ['   ', false, 'whitespace-only is the empty key with cover'],
  [' 1', false,
    'leading whitespace: trace append stores the caller\'s string untrimmed, so " 1" and "1" '
    + 'would reach the join as two rows'],
  ['1 ', false, 'trailing whitespace, the same argument from the other end'],
  ['1\u00002', false,
    'a NUL: rowKey joins the correlation id and the plan with one, so this key can be spelled '
    + 'to collide with another row\'s identity'],
  ['1\nfix', false, 'a newline: the record and the receipt both live in append-only JSONL'],
  ['1\rfix', false, 'and the other line break, which is the same class'],
];

test('requirePlanKey: the stated table', () => {
  for (const [value, accepted, why] of PLAN_KEYS) {
    const r = requirePlanKey(value);
    assert.equal(r.ok, accepted, `requirePlanKey(${JSON.stringify(value)}) - ${why}`);
  }
});

test('an accepted key comes back VERBATIM, never normalized', () => {
  for (const [value, accepted] of PLAN_KEYS) {
    if (!accepted) continue;
    const r = requirePlanKey(value);
    assert.equal(r.key, value, JSON.stringify(value));
  }
});

test('a refusal carries no value at all', () => {
  for (const [value, accepted] of PLAN_KEYS) {
    if (accepted) continue;
    assert.deepEqual(requirePlanKey(value), { ok: false }, JSON.stringify(value));
  }
});

// --- both `risk-check` faces reach that grammar (RSK-03) --------------------

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const PLANNING = join(HERE, 'planning.mjs');
const NO_GLOBAL_DIR = mkdtempSync(join(tmpdir(), 'cad-plankey-'));
after(() => rmSync(NO_GLOBAL_DIR, { recursive: true, force: true }));
const NO_GLOBAL = join(NO_GLOBAL_DIR, 'no-global.json');

function riskRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), 'cad-plankey-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: repo });
  const dir = join(repo, '.planning');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    review: { triggers: { risk_surface: { surfaces: ['secrets', 'destructive', 'untrusted_input'] } } },
  }));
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

/** Any planning.mjs argv inside the fixture repo; its one JSON line and exit code. */
function planning(repo, dir, args) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, ...args],
      { encoding: 'utf8', cwd: repo, env: { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL } });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

/** Every parsed line of the fixture's trace, or [] when it was never written. */
function traceLines(dir) {
  let text;
  try { text = readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

const CREDENTIAL_LINE = `const SERVICE_${'API'}_${'KEY'} = "not-a-real-value";\n`;

test('risk-check run: a fix-pass key is recorded verbatim', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  commitFile(repo, 'src/auth.js', CREDENTIAL_LINE);
  const r = planning(repo, dir, ['risk-check', 'run', '--phase', '0', '--plan', '1-fix',
    '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.plan, '1-fix');
  const records = traceLines(dir).filter((e) => e.family === 'outcome' && e.event === 'risk_check');
  assert.equal(records.length, 1, JSON.stringify(records));
  assert.equal(records[0].plan, '1-fix', 'the key is recorded as the caller spelled it');
  assert.ok(records[0].matches.includes('secrets'), JSON.stringify(records[0]));
});

test('risk-check status: a 1-fix range is satisfiable - record, then fire receipt', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  const head = commitFile(repo, 'src/auth.js', CREDENTIAL_LINE);

  const before = planning(repo, dir, ['risk-check', 'status', '--phase', '0', '--plan', '1-fix', '--base', base, '--head', head]);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.reason, 'risk-record-missing');
  assert.deepEqual(before.missing, ['1-fix']);

  const run = planning(repo, dir, ['risk-check', 'run', '--phase', '0', '--plan', '1-fix',
    '--base', base, '--head', head]);
  assert.equal(run.ok, true, JSON.stringify(run));

  const recorded = planning(repo, dir, ['risk-check', 'status', '--phase', '0', '--plan', '1-fix', '--base', base, '--head', head]);
  assert.equal(recorded.ok, false, JSON.stringify(recorded));
  assert.equal(recorded.reason, 'risk-fire-missing',
    'the record is there; the blocking fire it obliges is not');

  planning(repo, dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'gate_pass', '--trigger', 'risk_surface', '--plan', '1-fix',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0',
    '--base', base, '--sha', head]);
  const settled = planning(repo, dir, ['risk-check', 'status', '--phase', '0', '--plan', '1-fix', '--base', base, '--head', head]);
  assert.equal(settled.ok, true, JSON.stringify(settled));
  assert.equal(settled.plans.length, 1);
  assert.equal(settled.plans[0].plan, '1-fix');
});

test('every spelling in the table is accepted by BOTH faces or refused by BOTH', (t) => {
  const { repo, dir } = riskRepo(t);
  const base = commitFile(repo, 'README.md', 'start\n');
  const head = commitFile(repo, 'docs/notes.md', 'text\n');
  for (const [value, accepted, why] of PLAN_KEYS) {
    if (typeof value !== 'string' || value.includes('\u0000')) continue;
    const run = planning(repo, dir, ['risk-check', 'run', '--phase', '0', '--plan', value,
      '--base', base, '--head', head]);
    const status = planning(repo, dir, ['risk-check', 'status', '--phase', '0', '--plan', value,
      '--base', base, '--head', head]);
    const runRefused = run.ok === false && run.reason === 'bad-args';
    const statusRefused = status.ok === false && status.reason === 'bad-args';
    assert.equal(runRefused, !accepted, `run(${JSON.stringify(value)}) - ${why}`);
    assert.equal(statusRefused, !accepted, `status(${JSON.stringify(value)}) - ${why}`);
    assert.equal(runRefused, statusRefused,
      `the two faces disagree about ${JSON.stringify(value)} - ${why}`);
  }
});
