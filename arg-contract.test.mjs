// The stated table for the argument contract in lib/arg-contract.mjs (ARG-06).
// Run: node --test tests/arg-contract.test.mjs
//
// This tree's convention for a stated grammar is a unit table beside the seam cases: the rows below ARE the grammar,
// one per spelling, each carrying the reason it exists. Only node: builtins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluateFlag, evaluateRow, subcommandKey, CONTRACTS, flagNames } from '../cadence-core/bin/lib/arg-contract.mjs';

const TYPES = Object.freeze(['string', 'count', 'boolean']);

const MODULE_URL = new URL('../cadence-core/bin/lib/arg-contract.mjs', import.meta.url).href;

/** A complete spec, so each row below states only the field it is about. */
const spec = (over) => ({ required: false, type: 'string', ...over });

/** The answer to a refused flag. @param {string} flag */
const refused = (flag) => ({ ok: false, value: undefined, detail: flag });

// [name, argv, flag, spec, expected {ok, value, detail}, why]
const ROWS = [
  // --- what counts as BARE: three spellings, one answer ---------------------
  ['bare: nothing after it', ['--dir'], '--dir', spec({}), refused('--dir'),
    'the trailing spelling a caller produces with an unset $TREE'],
  ['bare: an empty value', ['--dir', ''], '--dir', spec({}), refused('--dir'),
    'quoted "$VAR" on an unset variable passes an EMPTY token, and it is the same refusal'],
  ['bare: a flag-shaped value', ['--role', '--file', 'x'], '--role', spec({}), refused('--role'),
    'a reader that took the next word swallowed --file and blamed the role (D-13)'],

  // --- absent is NOT bare ---------------------------------------------------
  ['absent + optional', ['resolve'], '--dir', spec({}), { ok: true, value: undefined, detail: '' },
    "a genuinely absent flag lets the caller's own default answer - flagValue's line, consulted not re-spelled"],
  ['absent + required', ['resolve'], '--role', spec({ required: true }), refused('--role'),
    'a required flag has to be named by the caller'],

  // --- a REPEATED flag: every occurrence is judged, not just the first ------
  ['repeated: a later bare occurrence refuses', ['--role', 'valid', '--role'], '--role', spec({}), refused('--role'),
    'a valid role must not hide a later bare flag'],
  ['repeated: a later blank value refuses', ['--root', 'a', '--root', '   '], '--root', spec({}), refused('--root'),
    'the value has the same hole as the bare flag, and one fix closes both'],
  ['repeated: an EARLIER bare occurrence still refuses', ['--dir', '--dir', '.planning'], '--dir', spec({}), refused('--dir'),
    'the refusing occurrence wins wherever it sits - a reader keeping the last one is not the only reader'],
  ['repeated: two well-formed values yield the FIRST', ['--dir', 'a', '--dir', 'b'], '--dir', spec({}),
    { ok: true, value: 'a', detail: '' },
    "no refusal fired, so flagValue's shipped answer stands rather than being re-picked"],

  // --- the type vocabulary, one accepted and one refused spelling each -------
  ['string accepts', ['--dir', '.planning'], '--dir', spec({}), { ok: true, value: '.planning', detail: '' },
    'the ordinary path value'],
  ['string refuses whitespace-only', ['--root', '   '], '--root', spec({}), refused('--root'),
    'planning.mjs\'s --root guards carry a trim clause: --root "   " fell through to a no-root ENOENT'],
  ['count accepts a whole number from 1 up, as a number', ['--timeout-ms', '25'], '--timeout-ms', spec({ type: 'count' }),
    { ok: true, value: 25, detail: '' }, 'a limit is compared, so it comes back as what it is'],
  ['count refuses 0', ['--timeout-ms', '0'], '--timeout-ms', spec({ type: 'count' }), refused('--timeout-ms'),
    'a limit of nothing would refuse every review'],
  ['boolean: present is true', ['check', '--dry-run'], '--dry-run', spec({ type: 'boolean' }),
    { ok: true, value: true, detail: '' }, 'the bare form IS the value'],
  ['boolean: absent is false', ['check'], '--dry-run', spec({ type: 'boolean' }),
    { ok: true, value: false, detail: '' }, 'not undefined: a boolean flag has no absent state to default'],
  ['boolean: a following flag is not its value', ['--global', '--dir', 'x'], '--global', spec({ type: 'boolean' }),
    { ok: true, value: true, detail: '' },
    'without a boolean type a door reading --global would call its only spelling malformed'],
];

test('evaluateFlag: the stated table', () => {
  for (const [name, argv, flag, s, expected, why] of ROWS) {
    assert.deepEqual(evaluateFlag(argv, flag, s), expected, `${name} - ${why}`);
  }
});

// --- the row door, and the key it resolves a row by --------------------------

test('subcommandKey: the words a script was invoked with, resolved to its table key', () => {
  // A MOVE out of self-verify.mjs, not a second copy: the prose lint resolves
  // the same key for a spelling it finds in a workflow, and an adopting
  // dispatch has to reach the same row for the same words.
  const ROWS = [
    [['detect-commands'], 'detect-commands', 'a hyphenated word is one key'],
    [['resolve', 'some', 'words'], 'resolve', 'the words after the first are its arguments'],
    [['validate', '--file'], 'validate', 'a flag after a subcommand is a flag, not a key'],
    [[], '', 'no words at all is the bare form'],
    [['--root', 'x'], '', "the bare form's first token is a FLAG: reading it as a subcommand "
      + 'reported unknown-subcommand on correct prose like weight.mjs --root <path>'],
  ];
  for (const [words, key, why] of ROWS) {
    assert.equal(subcommandKey(words), key, `${JSON.stringify(words)} - ${why}`);
  }
});

test('evaluateRow: the first refusal, over the flags actually present', () => {
  const table = {
    '*': { '--dir': spec({}) },
    'resolve': {
      '--sprint': spec({ required: true }),
      '--role': spec({}),
    },
  };
  const row = (argv, key) => evaluateRow(argv, table, key);

  // A declared flag that is ABSENT is not judged, even declared `required`:
  // the door is a VALUE door and the bin owns the absent-flag wording.
  const secondBare = row(['resolve', '--role'], 'resolve');
  assert.equal(secondBare.ok, false);
  assert.equal(secondBare.detail, '--role',
    'the refusal names the flag that failed, not the first flag the row declares');

  // Accepted flags pass.
  assert.deepEqual(row(['resolve', '--sprint', 's.json'], 'resolve'), { ok: true, detail: '' });

  // The '*' row is evaluated FIRST: a script-global flag is what answers today,
  // and the first failing flag is the one the refusal names.
  assert.equal(row(['resolve', '--dir', '--role'], 'resolve').detail, '--dir',
    'a refusing global flag wins over a refusing subcommand flag');

  // A key the table does not declare leaves only the '*' row, so an unknown
  // subcommand still falls through to the caller's own usage refusal.
  assert.equal(row(['bogus', '--role'], 'bogus').ok, true);
  assert.equal(row(['bogus', '--dir'], 'bogus').detail, '--dir');
});

test('ONE FLAT shape on both paths: ok, value and detail, never a discriminated union', () => {
  // D-11. tsconfig.ci.json runs checkJs with strict:false, where narrowing a
  // JSDoc union by its boolean literal does not happen, so a union costs every
  // adopting call site a cast.
  const accepted = evaluateFlag(['--dir', '.planning'], '--dir', spec({}));
  const refusal = evaluateFlag(['--dir'], '--dir', spec({}));
  for (const [name, r] of [['accepted', accepted], ['refused', refusal]]) {
    assert.deepEqual(Object.keys(r).sort(), ['detail', 'ok', 'value'], `${name} path`);
  }
});

test('the evaluator emits nothing: not one byte on stdout or stderr', () => {
  // The caller owns its envelope (D-10). lib/seam-io.mjs states stdout is the
  // single channel the seam layer parses, so a helper that wrote anything at
  // all would corrupt the one JSON line of whichever seam adopted it.
  const probe = `const m = await import(${JSON.stringify(MODULE_URL)});
    for (const s of [{ required: true, type: 'string' }, { required: false, type: 'boolean' }]) {
      for (const argv of [[], ['--x'], ['--x', ''], ['--x', '--y'], ['--x', 'v'], ['--x', '3']]) {
        m.evaluateFlag(argv, '--x', s);
      }
    }`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(out, '', `the evaluator wrote to stdout: ${JSON.stringify(out)}`);
});

test('it never throws at its caller, whatever argv holds', () => {
  // flagValue THROWS for the missing, empty and flag-shaped spellings; this
  // module catches that and answers with a classification instead, because a
  // throwing contract in a file with no e.seam arm surfaces every argument
  // refusal as {"ok":false,"reason":"internal","detail":"[object Object]"}.
  for (const argv of [[], ['--x'], ['--x', ''], ['--x', '--y'], ['--x', 'v']]) {
    assert.equal(typeof evaluateFlag(argv, '--x', spec({})).ok, 'boolean', JSON.stringify(argv));
  }
});

test('the module file itself is pure: no emit, no process, no filesystem', () => {
  const src = readFileSync(fileURLToPath(MODULE_URL), 'utf8');
  const body = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  for (const token of ['process.', 'readFileSync(', 'writeFileSync(', 'console.', 'emit(']) {
    assert.ok(!body.includes(token), `lib/arg-contract.mjs must stay pure; found ${token}`);
  }
});

// --- the table itself: every row carries a complete grammar ------------------

test('every flag in every row declares a complete grammar', () => {
  // A row added later WITHOUT one must redden here: a half-declared flag is the same species of hole as a
  // deleted CONTRACTS row, which self-verify check 14 exists to catch from the tree side.
  let entries = 0;
  for (const [script, row] of Object.entries(CONTRACTS)) {
    for (const [sub, flags] of Object.entries(row)) {
      for (const flag of flagNames(flags)) {
        const at = `${script} ${sub || '(bare form)'} ${flag}`;
        const spec = flags[flag];
        assert.equal(typeof spec, 'object', `${at}: no grammar at all`);
        assert.equal(typeof spec.required, 'boolean',
          `${at}: required-ness is per SUBCOMMAND and must be stated, true or false`);
        assert.ok(TYPES.includes(spec.type), `${at}: type "${spec.type}" is outside ${TYPES.join(' | ')}`);
        assert.deepEqual(Object.keys(spec).sort(), ['required', 'type'],
          `${at}: a third field is a rule this table states in two places`);
        entries += 1;
      }
    }
  }
  // The walk reached the whole table, so no arm above is vacuous.
  // CADENCE-CENSUS: arg-contract-flag-entries | asserts: the CONTRACTS table declares 19 flag entries across 10 top-level rows
  assert.equal(entries, 19, `the table declares ${entries} flag entries`);
  assert.equal(Object.keys(CONTRACTS).length, 10, 'one row per top-level bin script');
});

test('every declared spec is one the evaluator can actually apply', () => {
  // The table and the evaluator are two halves of one file, and this is the
  // seam between them: a type the evaluator has no arm for would
  // otherwise surface at whichever seam adopts the row, not here.
  for (const [script, row] of Object.entries(CONTRACTS)) {
    for (const [sub, flags] of Object.entries(row)) {
      for (const flag of flagNames(flags)) {
        for (const argv of [[], [flag], [flag, ''], [flag, '--other'], [flag, '1']]) {
          const r = evaluateFlag(argv, flag, flags[flag]);
          assert.deepEqual(Object.keys(r).sort(), ['detail', 'ok', 'value'],
            `${script} ${sub} ${flag} on ${JSON.stringify(argv)}`);
        }
      }
    }
  }
});
