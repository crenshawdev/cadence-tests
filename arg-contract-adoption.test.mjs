// Exercise each declared refusal through the CLI, including repeated flags.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS, flagNames } from '../cadence-core/bin/lib/arg-contract.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');

// Each malformed sample exercises the value rule.
const MALFORMED = Object.freeze({
  string: '   ',
  int: 'abc',
  'plan-key': ' 1',
});

/**
 * One WELL-FORMED sample per declared type, for the repeat arm below. Each is
 * a value its type's classifier accepts, so an earlier occurrence of the flag
 * under test reads as a clean one and the refusal the arm asserts can only be
 * coming from the LATER, malformed occurrence.
 */
const WELL_FORMED = Object.freeze({
  string: 'x',
  int: '1',
  'plan-key': '1',
});

/** A scratch tree, so no invocation can reach this repository's own .planning. */
const SCRATCH = mkdtempSync(join(tmpdir(), 'cad-adoption-'));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));
mkdirSync(join(SCRATCH, '.planning'), { recursive: true });
const SCRATCH_DIR = join(SCRATCH, '.planning');

/**
 * The words a `'*'`-row entry is exercised through. A script-global flag has
 * no invocation of its own, so it rides one of that script's own subcommands -
 * its BARE form where it declares a `''` row (`weight.mjs --root`), and
 * otherwise its first declared subcommand.
 * @param {string} script @returns {string[]}
 */
function hostWords(script) {
  const keys = Object.keys(CONTRACTS[script]).filter((k) => k !== '*');
  if (keys.includes('')) return [];
  return keys[0] === undefined ? [] : keys[0].split(' ');
}

/**
 * Spawn a script and return its exit status and its one stdout line.
 * @param {string} script @param {string[]} argv
 */
function run(script, argv) {
  try {
    const out = execFileSync(process.execPath, [join(BIN, script), ...argv],
      { encoding: 'utf8', cwd: SCRATCH, stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, out };
  } catch (e) {
    return { status: e.status, out: e.stdout || '' };
  }
}

/**
 * Every entry of the table, as the invocation that exercises it. `words` is
 * the subcommand the entry is filed under; `dir` says whether the script's own
 * `--dir` may be prefixed, which it may not when `--dir` is the flag under
 * test.
 */
function census() {
  /** @type {{script: string, sub: string, flag: string, spec: any, words: string[]}[]} */
  const rows = [];
  for (const [script, table] of Object.entries(CONTRACTS)) {
    for (const [sub, flags] of Object.entries(table)) {
      for (const flag of flagNames(flags)) {
        const words = sub === '*' ? hostWords(script) : (sub === '' ? [] : sub.split(' '));
        rows.push({ script, sub, flag, spec: flags[flag], words });
      }
    }
  }
  return rows;
}

// A valid first occurrence must not hide a later refusal.
function argvFor(entry, axis, repeat) {
  const globalRow = CONTRACTS[entry.script]['*'];
  const prefix = globalRow['--dir'] && entry.flag !== '--dir' ? ['--dir', SCRATCH_DIR] : [];
  const earlier = repeat ? [entry.flag, WELL_FORMED[entry.spec.type]] : [];
  return [...entry.words, ...prefix, ...earlier, entry.flag,
    ...(axis === 'value' ? [MALFORMED[entry.spec.type]] : [])];
}

test('every declared REFUSAL is one the shipped CLI actually carries out', () => {
  const rows = census();
  let exercised = 0;
  let skippedBoolean = 0;
  let skippedDisposition = 0;
  const failures = [];

  for (const entry of rows) {
    if (entry.spec.type === 'boolean') {
      // Presence is a boolean flag's whole grammar, so neither axis can fire:
      // there is no value to be malformed and no bare form to be missing one.
      skippedBoolean += 1;
      continue;
    }
    for (const axis of ['bare', 'value']) {
      if (entry.spec[axis] !== 'refuse') { skippedDisposition += 1; continue; }
      for (const repeat of [false, true]) {
        const argv = argvFor(entry, axis, repeat);
        const where = `${entry.script} ${entry.sub || '(bare form)'} ${entry.flag} `
          + `[${axis}${repeat ? ', repeated' : ''}]`;
        const { status, out } = run(entry.script, argv);
        const lines = out.trim() === '' ? [] : out.trim().split('\n');
        let parsed;
        try { parsed = JSON.parse(lines[0] || ''); } catch { parsed = null; }
        if (status !== 1 || lines.length !== 1 || !parsed || parsed.ok !== false
          || !lines[0].includes(entry.flag)) {
          failures.push(`${where}: \`${argv.join(' ')}\` -> exit ${status}, `
            + `${lines.length} stdout line(s): ${JSON.stringify(out.slice(0, 200))}`);
        }
      }
      exercised += 1;
    }
  }

  assert.deepEqual(failures, [],
    `${failures.length} declared refusal(s) the shipped CLI does not carry out. A row `
    + 'that states a rule its own bin never applies is the ARG-06 defect written into '
    + 'the fix:\n' + failures.join('\n'));

  // The counts, asserted rather than reported, so an entry silently skipped
  // reddens here instead of passing vacuously. Two axes per non-boolean entry;
  // the pair below is that product split by whether the axis said `refuse`.
  const nonBoolean = rows.filter((r) => r.spec.type !== 'boolean').length;
  assert.equal(exercised + skippedDisposition, nonBoolean * 2,
    'every axis of every non-boolean entry is either exercised or counted as a skip');
  assert.equal(skippedBoolean + nonBoolean, rows.length,
    'the walk reached every entry of the table');
  assert.ok(exercised > 200,
    `only ${exercised} refusals exercised - the walk has gone quiet`);
});

test('the census reports what it exercised and what it skipped, and why', () => {
  // A census whose skips are invisible is a census that can be emptied without
  // anyone noticing. These are the same three counts the arm above asserts,
  // named so a reader knows what the green tick covers.
  const rows = census();
  const boolean = rows.filter((r) => r.spec.type === 'boolean');
  const nonBoolean = rows.filter((r) => r.spec.type !== 'boolean');
  const axes = nonBoolean.flatMap((r) => [r.spec.bare, r.spec.value]);
  const refusing = axes.filter((d) => d === 'refuse').length;
  const notRefusing = axes.length - refusing;
  console.log(`adoption census: ${refusing} declared refusals exercised against the `
    + `shipped CLI across ${rows.length} table entries; ${notRefusing} axes skipped as `
    + `fallback or warn (proving either means the command RUNS, and can mutate files); ${boolean.length} boolean entries skipped on both axes `
    + `(presence is their whole grammar).`);
  assert.ok(refusing > 200 && boolean.length > 0 && notRefusing > 0,
    'the three populations are all non-empty, so no count above is a vacuous zero');
});
