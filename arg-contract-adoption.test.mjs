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

// What a string flag is refused with, and a value it takes: the earlier occurrence in the repeat arm below, so
// the refusal can only be coming from the later one.
const MALFORMED = '   ';
const WELL_FORMED = 'x';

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
  const earlier = repeat ? [entry.flag, WELL_FORMED] : [];
  return [...entry.words, ...prefix, ...earlier, entry.flag, ...(axis === 'value' ? [MALFORMED] : [])];
}

test('every flag that takes a value is refused by the shipped CLI without one and with a wrong one', () => {
  const rows = census();
  let exercised = 0;
  const failures = [];

  // presence is a boolean flag's whole grammar: there is no value to be wrong and none to be missing
  const valued = rows.filter((r) => r.spec.type !== 'boolean');
  for (const entry of valued) {
    for (const axis of ['bare', 'value']) {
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

  // asserted, so an entry silently skipped reddens here instead of passing vacuously
  assert.equal(exercised, valued.length * 2, 'every value flag was exercised on both axes');
  assert.ok(valued.length < rows.length, 'the table holds booleans too, and they were left out on purpose');
  assert.ok(exercised > 30, `only ${exercised} refusals exercised - the walk has gone quiet`);
});
