// The stated table for the argument contract in lib/arg-contract.mjs (ARG-06).
// Run: node --test tests/arg-contract.test.mjs
//
// This tree's convention for a stated grammar is a unit table beside the seam
// cases (plan-key.test.mjs, lease-grammar.test.mjs and planning-files.test.mjs
// each say so in their own headers): the rows below ARE the grammar, one per
// spelling, each carrying the reason it exists. Only node: builtins.
//
// The six DISPOSITION rows are the load-bearing ones. Each of the three words
// is exercised on BOTH axes - a malformed value and a bare flag - because the
// two axes are declared separately (D-05) and a table that only proved one of
// them would leave the other free to be wired to the wrong arm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  evaluateFlag, evaluateRow, evaluatePresence, subcommandKey,
  CONTRACTS, PRESENCE_RULES, flagNames,
} from '../cadence-core/bin/lib/arg-contract.mjs';

// Three words, all positions already shipped; making every typed flag refuse would reverse two of them.
//   refuse    ok:false naming the flag, which lib/seam-input.mjs's `flagValue` does by hand.
//   warn      the value is kept raw and the caller records a warning. No row declares it today, but the arm stays
//             so the next such flag is a decision.
//   fallback  the flag reads as absent so the caller's own `|| default` answers. A dropped bare flag is fallback too.
const DISPOSITIONS = Object.freeze(['refuse', 'warn', 'fallback']);

// Each type is an existing classifier, never a re-derived predicate: `int` is requireInt, `cursor` requireCursorNumber,
// `phase` requirePhaseArg, `plan-key` requirePlanKey. `string` is the non-blank rule planning.mjs hand-writes at its
// two `--root` guards. `boolean` is for flags whose bare form is the value (`--dry-run`, `--global`); without it a door
// would call the only spelling the flag has malformed.
const TYPES = Object.freeze(['string', 'boolean', 'int', 'cursor', 'phase', 'plan-key']);

const MODULE_URL = new URL('../cadence-core/bin/lib/arg-contract.mjs', import.meta.url).href;

/** A complete spec, so each row below states only the field it is about. */
const spec = (over) => ({ required: false, type: 'string', value: 'refuse', bare: 'refuse', ...over });

// [name, argv, flag, spec, expected {ok, value, detail}, why]
const ROWS = [
  // --- the three dispositions on the VALUE axis -----------------------------
  ['value/refuse', ['--attempt', 'x'], '--attempt', spec({ type: 'int', value: 'refuse' }),
    { ok: false, value: undefined, detail: '--attempt' },
    'route.mjs refuses a non-integer --attempt with usage; a NaN reaching a routing decision is the #45 defect'],
  // A SYNTHETIC row: no shipped declaration says `warn` since route.mjs's
  // `--phase` flipped to `refuse` (CER-01 D-09). The arm is pinned here anyway -
  // the word stays in the vocabulary because it is a reasoned position, and an
  // unexercised branch is how the next flag that needs it would get `refuse` by
  // default instead of by decision.
  ['value/warn', ['--phase', '1.x'], '--phase', spec({ type: 'phase', value: 'warn' }),
    { ok: true, value: '1.x', detail: '--phase' },
    'the warn arm keeps the raw value and names the flag, so the caller can word the diagnostic and still resolve'],
  ['value/fallback', ['--timeout-ms', 'abc'], '--timeout-ms', spec({ type: 'int', value: 'fallback' }),
    { ok: true, value: undefined, detail: '' },
    "issue-check.mjs falls back to its constant: that seam's whole contract is that it never fails a land"],

  // --- the same three on the BARE axis --------------------------------------
  ['bare/refuse', ['status', '--dir'], '--dir', spec({ bare: 'refuse' }),
    { ok: false, value: undefined, detail: '--dir' },
    'a valueless --dir used to answer ok:true about a tree the caller never named (phase 2 D-01)'],
  ['bare/warn', ['resolve', '--phase'], '--phase', spec({ type: 'phase', bare: 'warn' }),
    { ok: true, value: undefined, detail: '--phase' },
    'the warn arm keeps resolving and says so, on the bare axis as on the value axis'],
  ['bare/fallback', ['close', '--base'], '--base', spec({ bare: 'fallback' }),
    { ok: true, value: undefined, detail: '' },
    "the drop-on-bare spread in planning.mjs's trace close body: the bare form reads as absent and the caller's default answers"],

  // --- what counts as BARE: three spellings, one answer ---------------------
  ['bare: nothing after it', ['--dir'], '--dir', spec({ bare: 'refuse' }),
    { ok: false, value: undefined, detail: '--dir' },
    'the trailing spelling a caller produces with an unset $TREE'],
  ['bare: an empty value', ['--dir', ''], '--dir', spec({ bare: 'refuse' }),
    { ok: false, value: undefined, detail: '--dir' },
    'quoted "$VAR" on an unset variable passes an EMPTY token, and it is the same refusal'],
  ['bare: a flag-shaped value', ['--role', '--attempt', '2'], '--role', spec({ bare: 'refuse' }),
    { ok: false, value: undefined, detail: '--role' },
    'route.mjs resolve --role --attempt 2 swallowed --attempt and answered unknown-role about it (D-13)'],

  // --- absent is NOT bare ---------------------------------------------------
  ['absent + optional', ['status'], '--dir', spec({ bare: 'refuse' }),
    { ok: true, value: undefined, detail: '' },
    "a genuinely absent flag lets the caller's own default answer - flagValue's line, consulted not re-spelled"],
  ['absent + required', ['run', '--phase', '2'], '--head', spec({ required: true }),
    { ok: false, value: undefined, detail: '--head' },
    'risk-check run requires --base and --head: a defaulted head is a range the caller never stated'],

  // --- a REPEATED flag: every occurrence is judged, not just the first ------
  // The bins disagree about which occurrence wins - planning.mjs's `parseArgs`
  // keeps the LAST, `flagValue` answers about the first - so a door reading one
  // position leaves the declaration bypassable by typing the flag twice.
  ['repeated: a later bare occurrence refuses', ['--name', 'valid', '--name'], '--name', spec({ bare: 'refuse' }),
    { ok: false, value: undefined, detail: '--name' },
    'cursor set --name valid --name passed on `valid` and wrote boolean `true` into STATE.md as the phase name'],
  ['repeated: a later malformed value refuses', ['--total', '5', '--total', 'abc'], '--total', spec({ type: 'cursor' }),
    { ok: false, value: undefined, detail: '--total' },
    'the value axis has the same hole as the bare one, and one fix closes both'],
  ['repeated: an EARLIER bare occurrence still refuses', ['--dir', '--dir', '.planning'], '--dir', spec({ bare: 'refuse' }),
    { ok: false, value: undefined, detail: '--dir' },
    'the refusing occurrence wins wherever it sits - a reader keeping the last one is not the only reader'],
  ['repeated: two well-formed values yield the FIRST', ['--dir', 'a', '--dir', 'b'], '--dir', spec({}),
    { ok: true, value: 'a', detail: '' },
    "no refusal fired, so flagValue's shipped answer stands rather than being re-picked"],
  ['repeated: a warning occurrence wins over a clean one', ['--phase', '1', '--phase', '1.x'], '--phase', spec({ type: 'phase', value: 'warn' }),
    { ok: true, value: '1.x', detail: '--phase' },
    'a declared warn that fires at the second spelling and is dropped is a rule the row states and nothing carries out'],

  // --- the type vocabulary, one accepted and one refused spelling each -------
  ['string accepts', ['--dir', '.planning'], '--dir', spec({}),
    { ok: true, value: '.planning', detail: '' }, 'the ordinary path value'],
  ['string refuses whitespace-only', ['--root', '   '], '--root', spec({}),
    { ok: false, value: undefined, detail: '--root' },
    'planning.mjs\'s --root guards carry a trim clause: --root "   " fell through to a no-root ENOENT'],
  ['int accepts', ['--tokens', '5'], '--tokens', spec({ type: 'int' }),
    { ok: true, value: 5, detail: '' }, 'requireInt returns the NUMBER, not the string'],
  ['int refuses an unsafe integer', ['--total', '9007199254740993'], '--total', spec({ type: 'int' }),
    { ok: false, value: undefined, detail: '--total' },
    'requireInt bounds range: this parses to a DIFFERENT number than the caller typed'],
  ['cursor accepts a whole number', ['--total', '5'], '--total', spec({ type: 'cursor' }),
    { ok: true, value: 5, detail: '' }, 'a total is a whole number STATE.md can hold'],
  ['cursor refuses a decimal', ['--total', '2.1'], '--total', spec({ type: 'cursor' }),
    { ok: false, value: undefined, detail: '--total' },
    'requireCursorNumber\'s plain form: totals are whole numbers only'],
  ['phase accepts a sub-phase', ['--phase', '2.1'], '--phase', spec({ type: 'phase' }),
    { ok: true, value: '2.1', detail: '' }, 'phase insertions are legitimate'],
  ['phase yields the CALLER\'s spelling', ['--phase', '1.10'], '--phase', spec({ type: 'phase' }),
    { ok: true, value: '1.10', detail: '' },
    'normalized to 1.1 it READ A DIFFERENT PHASE\'S DIRECTORY, silently, with ok:true'],
  ['phase refuses a non-number', ['--phase', 'two'], '--phase', spec({ type: 'phase' }),
    { ok: false, value: undefined, detail: '--phase' }, 'a directory component that names no phase'],
  ['plan-key accepts a worker key', ['--plan', '1-fix'], '--plan', spec({ type: 'plan-key' }),
    { ok: true, value: '1-fix', detail: '' },
    'the fix-pass key a coordinator actually bracketed (RSK-03)'],
  ['plan-key refuses outer whitespace', ['--plan', ' 1'], '--plan', spec({ type: 'plan-key' }),
    { ok: false, value: undefined, detail: '--plan' },
    '" 1" and "1" would reach the join as two rows'],
  ['boolean: present is true', ['insert', '--at', '3', '--dry-run'], '--dry-run', spec({ type: 'boolean' }),
    { ok: true, value: true, detail: '' }, 'the bare form IS the value'],
  ['boolean: absent is false', ['insert', '--at', '3'], '--dry-run', spec({ type: 'boolean' }),
    { ok: true, value: false, detail: '' }, 'not undefined: a boolean flag has no absent state to default'],
  ['boolean: a following flag is not its value', ['--undo', '--dir', 'x'], '--undo', spec({ type: 'boolean' }),
    { ok: true, value: true, detail: '' },
    'without a boolean type a door reading --undo would call its only spelling malformed'],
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
    [['cursor', 'set'], 'cursor set', 'a two-word key the table declares consumes its second word'],
    [['deferred', 'record'], 'deferred record', 'the sixth family: the deferred queue takes three operations'],
    [['trace', 'append'], 'trace append', 'the same, on the family with the most rows'],
    [['uat', 'record'], 'uat record', 'the same'],
    [['risk-check', 'run'], 'risk-check run', 'a hyphenated first word is still one word'],
    [['renumber', 'insert'], 'renumber insert', 'the same'],
    [['status'], 'status', 'a one-word subcommand takes no second word'],
    [['state-rebuild'], 'state-rebuild', 'the rebuild of a state file that does not parse is one hyphenated word'],
    [['phase-entry', 'add'], 'phase-entry add', 'a phase list entry is added and edited, two words like cursor get|set'],
    [['phase-entry', 'edit'], 'phase-entry edit', 'the same'],
    [['req-row'], 'req-row', 'one change to one requirement row is one hyphenated word'],
    [['recall', 'some', 'query'], 'recall', "recall's trailing words are its QUERY, not a sub-subcommand"],
    [['status', '--dir'], 'status', 'a flag after a one-word subcommand is a flag, not a key'],
    [[], '', 'no words at all is the bare form'],
    [['--root', 'x'], '', "the bare form's first token is a FLAG: reading it as a subcommand "
      + 'reported unknown-subcommand on correct prose like weight.mjs --root <path>'],
    [['trace', 'bogus'], 'trace', 'a second word the table does not declare is not consumed'],
  ];
  for (const [words, key, why] of ROWS) {
    assert.equal(subcommandKey(words, CONTRACTS['planning.mjs']), key, `${JSON.stringify(words)} - ${why}`);
  }
});

test('evaluateRow: the first refusal, over the flags actually present', () => {
  const table = {
    '*': { '--dir': spec({}) },
    'cursor set': {
      '--phase': spec({ required: true, type: 'phase' }),
      '--name': spec({}),
      '--total': spec({ type: 'cursor' }),
    },
    'trace close': { '--plan': spec({ value: 'fallback', bare: 'fallback' }) },
    'trace render': { '--phase': spec({ type: 'phase', value: 'warn', bare: 'warn' }) },
  };
  const row = (argv, key) => evaluateRow(argv, table, key);

  // A declared flag that is ABSENT is not judged, even declared `required`:
  // the door is a VALUE door and the bin owns the absent-flag wording.
  const secondBare = row(['cursor', 'set', '--name'], 'cursor set');
  assert.equal(secondBare.ok, false);
  assert.equal(secondBare.detail, '--name',
    'the refusal names the flag that failed, not the first flag the row declares');

  // The accepted values come back keyed by flag, which is what lets the
  // dispatch read `--dir` off the door instead of off its own parse.
  const accepted = row(['cursor', 'set', '--phase', '1.10', '--total', '5'], 'cursor set');
  assert.deepEqual(accepted, { ok: true, detail: '',
    values: { '--phase': '1.10', '--total': 5 }, warned: [] });

  // A `fallback` bare flag is NOT refused and reads as absent, so every
  // shipped `trace close` written without a --plan keeps answering ok:true.
  assert.deepEqual(row(['trace', 'close', '--plan'], 'trace close'),
    { ok: true, detail: '', values: {}, warned: [] });

  // A `warn` row keeps its raw value and is NAMED, so the disposition cannot
  // be silently swallowed by a door that only knows refuse and accept.
  assert.deepEqual(row(['trace', 'render', '--phase', '1.x'], 'trace render'),
    { ok: true, detail: '', values: { '--phase': '1.x' }, warned: ['--phase'] });

  // The '*' row is evaluated FIRST: a script-global flag is what answers today,
  // and the first failing flag is the one the refusal names.
  assert.equal(row(['cursor', 'set', '--dir', '--name'], 'cursor set').detail, '--dir',
    'a refusing global flag wins over a refusing subcommand flag');

  // A key the table does not declare leaves only the '*' row, so an unknown
  // subcommand still falls through to the caller's own usage refusal.
  assert.equal(row(['bogus', '--name'], 'bogus').ok, true);
  assert.equal(row(['bogus', '--dir'], 'bogus').detail, '--dir');
});

test('state-rebuild: no flags of its own, and the global --dir rail still applies to it', () => {
  const table = CONTRACTS['planning.mjs'];
  assert.deepEqual(table['state-rebuild'], {});
  assert.deepEqual(evaluateRow(['state-rebuild', '--dir', '/p/.planning'], table, 'state-rebuild'),
    { ok: true, detail: '', values: { '--dir': '/p/.planning' }, warned: [] });
  assert.deepEqual([evaluateRow(['state-rebuild', '--dir'], table, 'state-rebuild').ok,
    evaluateRow(['state-rebuild', '--dir'], table, 'state-rebuild').detail], [false, '--dir']);
});

test('phase-entry add|edit: a phase number, and name and description each inline or by file, refused bare or malformed', () => {
  const table = CONTRACTS['planning.mjs'];
  for (const key of ['phase-entry add', 'phase-entry edit']) {
    assert.deepEqual(flagNames(table[key]).sort(),
      ['--description', '--description-file', '--name', '--name-file', '--phase'], key);
    assert.equal(table[key]['--phase'].type, 'phase', `${key}: the state stores a phase number`);
    const words = key.split(' ');
    assert.deepEqual(evaluateRow([...words, '--phase', '2.1', '--name-file', '/t/n'], table, key),
      { ok: true, detail: '', values: { '--phase': '2.1', '--name-file': '/t/n' }, warned: [] });
    for (const [argv, flag] of [[['--phase', 'two'], '--phase'], [['--phase', '2', '--name'], '--name'],
      [['--phase', '2', '--description', '  '], '--description'], [['--phase', '2', '--name-file'], '--name-file']]) {
      const r = evaluateRow([...words, ...argv], table, key);
      assert.deepEqual([r.ok, r.detail], [false, flag], `${key} ${argv.join(' ')}`);
    }
  }
});

test('req-row: an id, then a phase number or a bare --defer, the id and phase refused bare or malformed', () => {
  const table = CONTRACTS['planning.mjs'];
  assert.deepEqual(flagNames(table['req-row']).sort(), ['--defer', '--id', '--phase']);
  assert.equal(table['req-row']['--defer'].type, 'boolean', 'presence is the defer flag\'s whole grammar');
  assert.deepEqual(evaluateRow(['req-row', '--id', 'REQ-1', '--defer'], table, 'req-row'),
    { ok: true, detail: '', values: { '--id': 'REQ-1', '--defer': true }, warned: [] });
  for (const [argv, flag] of [[['--id'], '--id'], [['--id', '  '], '--id'], [['--id', 'R', '--phase', 'two'], '--phase'],
    [['--id', 'R', '--phase'], '--phase']]) {
    const r = evaluateRow(['req-row', ...argv], table, 'req-row');
    assert.deepEqual([r.ok, r.detail], [false, flag], argv.join(' '));
  }
});

// --- the conditional PRESENCE rule: a value that obliges another flag --------
//
// `evaluateRow` above answers nothing about an absent flag and that carve-out
// stands. This is the one presence question a row CANNOT state - does a flag's
// value oblige one of these other flags - declared in `PRESENCE_RULES` rather
// than written out at a dispatch. The rule today is the settle receipt: a
// `trace append` whose `--event` settles a review fire owes at least one of the
// figures it settles on. Without it, the exact call the first row below spells
// was appended over a record holding a survived blocker marked
// `overridden: true`, and `risk-check status` then reported the range
// `recorded` - a blocking range cleared by a receipt asserting nothing
// (RSK-08, UAT item 3).
//
// Same idiom as `ROWS` above: argv in, the whole answer out, one row per
// spelling, each carrying the reason it exists.

/** The shipped rules for the one script that declares any. */
const PRESENCE_TABLE = PRESENCE_RULES['planning.mjs'];

/** A `trace append` receipt with its fixed words and join keys already spelled. */
const receipt = (...tail) => ['trace', 'append', '--phase', '1', '--family', 'outcome',
  '--trigger', 'risk_surface', '--plan', '1', '--base', 'aaaaaaa', '--sha', 'bbbbbbb', ...tail];

/** The accepted answer: three empty fields, so no caller tests for undefined. */
const CLEAR = { ok: true, flag: '', value: '', requires: [] };

/** The refusal, naming the event that armed the rule and the flags owed. */
const owed = (value) => ({
  ok: false, flag: '--event', value, requires: ['--survivors', '--downgraded', '--refuted'],
});

// [name, argv, subcommand key, expected {ok, flag, value, requires}, why]
const PRESENCE_ROWS = [
  // --- each of the three settle events, carrying nothing --------------------
  ['gate_pass with no figure', receipt('--event', 'gate_pass'), 'trace append', owed('gate_pass'),
    'the measured hole: this exact call was appended and risk-check status then read the range `recorded`'],
  ['adjudication with no figure', receipt('--event', 'adjudication'), 'trace append', owed('adjudication'),
    'the record-writing receipt settles on the same three figures'],
  ['override with no figure', receipt('--event', 'override'), 'trace append', owed('override'),
    'the receipt that clears a halt is the one this rule most needs to bind'],

  // --- ANY ONE of the three satisfies it, never all three -------------------
  ['adjudication + --survivors', receipt('--event', 'adjudication', '--survivors', '0'), 'trace append', CLEAR,
    'this door recounts nothing - recountReceipt is what needs a complete triple, and it states its own refusal'],
  ['gate_pass + --downgraded', receipt('--event', 'gate_pass', '--downgraded', '0'), 'trace append', CLEAR,
    'the same answer off the second flag: demanding the full set here would refuse a shape the seam accepts'],
  ['override + --refuted', receipt('--event', 'override', '--refuted', '0'), 'trace append', CLEAR,
    'and off the third, so no one flag is secretly the only one that counts'],

  // --- the two receipt names that settle nothing ----------------------------
  ['rearm is unbound', receipt('--event', 'rearm'), 'trace append', CLEAR,
    "references/triage-gate.md's fenced re-arm receipt carries no figures by contract; binding it would refuse a documented line"],
  ['deferral is unbound', receipt('--event', 'deferral'), 'trace append', CLEAR,
    'the same, on the fifth receipt name: a deferral queues its findings and settles none of them'],

  // --- EVERY occurrence of the conditioning flag is judged ------------------
  ['a settle event in the LAST --event', receipt('--event', 'rearm', '--event', 'gate_pass'), 'trace append',
    owed('gate_pass'),
    "planning.mjs's parseArgs keeps the LAST occurrence, so a door reading only the first would store a figureless gate_pass"],
  ['a settle event in the FIRST --event', receipt('--event', 'gate_pass', '--event', 'rearm'), 'trace append',
    owed('gate_pass'),
    'the other order is judged too: the first CONDITIONED occurrence wins wherever it sits'],

  // --- the value is compared AS GIVEN, and only against the stated set ------
  ['a padded spelling is not this rule\'s business', receipt('--event', ' gate_pass '), 'trace append', CLEAR,
    'trace append stores --event verbatim and risk-check.mjs joins FIRE_RECEIPTS by exact string, so this settles nothing downstream'],
  ['an event outside the set', receipt('--event', 'phase_start'), 'trace append', CLEAR,
    'a lifecycle event settles no fire and owes no figure'],
  ['a bare --event at the end of argv', ['trace', 'append', '--event'], 'trace append', CLEAR,
    'the value door already refused this one; reading past the end of argv must not throw here'],

  // --- a subcommand no rule names ------------------------------------------
  ['a subcommand with no rule', ['trace', 'close', '--phase', '1', '--event', 'gate_pass'], 'trace close', CLEAR,
    'trace close fixes its own family and event and declares none of the three figures'],
];

test('evaluatePresence: the stated table', () => {
  for (const [name, argv, key, expected, why] of PRESENCE_ROWS) {
    assert.deepEqual(evaluatePresence(argv, PRESENCE_TABLE, key), expected, `${name} - ${why}`);
  }
  // A script the structure names no rules for at all, which is every script but
  // one: the answer is the same clear one, and reading it must not throw.
  assert.deepEqual(evaluatePresence(receipt('--event', 'gate_pass'), PRESENCE_RULES['route.mjs'], 'trace append'),
    CLEAR, 'an absent script table is no rules, not a crash');
});

test('the settle-receipt presence rule is declared, and every flag it names is on the same row', () => {
  // The `PINNED` idiom below, for the second structure: the reasons bind THESE
  // values, so a rule that quietly stopped arming on one of the three events
  // would be a guard nobody removed and nothing enforces.
  const rule = PRESENCE_TABLE['trace append'];
  assert.equal(rule.when, '--event');
  assert.deepEqual(rule.is, ['adjudication', 'gate_pass', 'override'],
    'the three receipts that SETTLE a fire - their figures are what trace.mjs recounts against the record');
  assert.deepEqual(rule.requires, ['--survivors', '--downgraded', '--refuted'],
    'the settled figures of that fire, any ONE of which arms the recount this door leaves to the seam');
  for (const settlesNothing of ['rearm', 'deferral']) {
    assert.equal(rule.is.includes(settlesNothing), false,
      `${settlesNothing} settles nothing and its fenced command in references/triage-gate.md carries no `
      + 'figures by contract, so arming on it would refuse a documented line');
  }

  // Every flag every rule names is declared on that same subcommand's own
  // CONTRACTS row. A misspelled one is a rule that silently never fires, and a
  // flag no row declares is a requirement self-verify check 2 reports the prose
  // for spelling.
  for (const [script, rules] of Object.entries(PRESENCE_RULES)) {
    for (const [sub, r] of Object.entries(rules)) {
      const row = (CONTRACTS[script] || {})[sub];
      assert.ok(row, `${script} ${sub}: a presence rule on a subcommand the table declares no row for`);
      for (const flag of [r.when, ...r.requires]) {
        assert.ok(row[flag], `${script} ${sub} ${flag}: named by a presence rule and declared by no row`);
      }
    }
  }
});

test('every disposition and every type in the table is one of the stated words', () => {
  for (const [name, , , s] of ROWS) {
    assert.ok(DISPOSITIONS.includes(s.value), `${name}: value disposition`);
    assert.ok(DISPOSITIONS.includes(s.bare), `${name}: bare disposition`);
    assert.ok(TYPES.includes(s.type), `${name}: type`);
  }
  assert.deepEqual([...DISPOSITIONS], ['refuse', 'warn', 'fallback'],
    'the vocabulary is exactly three words (D-04); a fourth is a rule some seam is about to restate');
});

test('ONE FLAT shape on both paths: ok, value and detail, never a discriminated union', () => {
  // D-11. tsconfig.ci.json runs checkJs with strict:false, where narrowing a
  // JSDoc union by its boolean literal does not happen, so a union costs every
  // adopting call site a cast - measured as a TS2339 at lib/text-flag-file.mjs's
  // first call site.
  const accepted = evaluateFlag(['--dir', '.planning'], '--dir', spec({}));
  const refused = evaluateFlag(['--dir'], '--dir', spec({}));
  const warned = evaluateFlag(['--phase', 'x'], '--phase', spec({ type: 'phase', value: 'warn' }));
  for (const [name, r] of [['accepted', accepted], ['refused', refused], ['warned', warned]]) {
    assert.deepEqual(Object.keys(r).sort(), ['detail', 'ok', 'value'], `${name} path`);
  }
  // The three answers are read off two fields, which is what makes the flat
  // shape sufficient: no caller needs a fourth key to tell them apart.
  assert.equal(refused.ok, false);
  assert.equal(accepted.ok === true && accepted.detail === '', true);
  assert.equal(warned.ok === true && warned.detail !== '', true);
});

test('the evaluator emits nothing: not one byte on stdout or stderr', () => {
  // The caller owns its envelope (D-10). lib/seam-io.mjs states stdout is the
  // single channel the seam layer parses, so a helper that wrote anything at
  // all would corrupt the one JSON line of whichever seam adopted it.
  const probe = `const m = await import(${JSON.stringify(MODULE_URL)});
    for (const s of [{ required: true, type: 'string', value: 'refuse', bare: 'refuse' },
                     { required: false, type: 'int', value: 'warn', bare: 'fallback' },
                     { required: false, type: 'boolean', value: 'refuse', bare: 'refuse' }]) {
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
  for (const disposition of DISPOSITIONS) {
    for (const argv of [[], ['--x'], ['--x', ''], ['--x', '--y'], ['--x', 'v']]) {
      const r = evaluateFlag(argv, '--x', spec({ bare: disposition, value: disposition }));
      assert.equal(typeof r.ok, 'boolean', `${disposition} on ${JSON.stringify(argv)}`);
    }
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
  // A row added later WITHOUT one must redden here rather than picking up a
  // silent default: a defaulted disposition is the same species of hole as a
  // deleted CONTRACTS row, which self-verify check 14 exists to catch from the
  // tree side. This is that check for the value grammar.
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
        assert.ok(DISPOSITIONS.includes(spec.value),
          `${at}: value disposition "${spec.value}" is outside ${DISPOSITIONS.join(' | ')}`);
        assert.ok(DISPOSITIONS.includes(spec.bare),
          `${at}: bare-flag disposition "${spec.bare}" is outside ${DISPOSITIONS.join(' | ')}`);
        assert.deepEqual(Object.keys(spec).sort(), ['bare', 'required', 'type', 'value'],
          `${at}: a fifth field is a rule this table states in two places`);
        entries += 1;
      }
    }
  }
  // The walk reached the whole table, so no arm above is vacuous.
  // CADENCE-CENSUS: arg-contract-flag-entries | asserts: the CONTRACTS table declares 361 flag entries across 22 top-level rows
  // 203 since `route.mjs agent-type`; 202 since `config.mjs unset` joined the table with the same two rows its
  // `set` sibling carries (D-06). 201 and 19 since `test.mjs` left Cadence for the tests repository, taking its
  // row (two `--list` entries) with it. 202 since `test-policy render` joined with `--root`; 203 with `test-policy check`; 204 with its `--base`; 206 with `uat record --job` and `--commit`; 210 with `test-policy ci-status`; 211 with `git-publish.mjs verify-publish --remote`; 212 with `config.mjs keys --walk`; 220 with `planning.mjs review-file`, whose eight flags are the record's and the queue member's; 224 with `planning.mjs workflow-run`; 228 with its `--payload-ref` and three notice totals; 229 with its `--analyzer`; 231 with `planning.mjs workflow-claim take|release`, one `--fire` each; 233 with `workflow-claim release --id` and `--stale`; 234 with `review-file --mark`; 233 without `workflow-run --analyzer`, which left with the analyzer script (Phase 2, D-01); 236 with `config.mjs layers`' `--group`, `--advanced` and `--key`; 238 with `route.mjs resolve`'s `--no-record` and `--planning-root`, which the config preview resolves through; 241 with `codemap slice`'s `--files`, `--symbols` and `--terms`; 243 with `codemap write`'s `--run-file` and `--launch-file`; 246 with its three `--notice-*` totals; 247 with `codemap status --out-dir`; 250 with `planning.mjs brief`'s `--phase`, `--plan` and `--out-dir`; 251 with its `--main-root`; 252 with `workflow-run --plans`; 253 with `planning.mjs records-dir`; 263 with `planning.mjs phase-entry add|edit`, five each: `--phase` and the inline and `-file` forms of `--name` and `--description`; 266 with `planning.mjs req-row`'s `--id`, `--phase` and `--defer`; 267 and 20 rows with `skill-preload-proof.mjs --out`; 268 and 21 rows with `agent-files.mjs --root`; 270 and 22 rows with `executor-counts.mjs --transcript` and `--trace`; 271 with `planning.mjs brief --role`, which names the narrowed input to compose; 272 with `workflow-run --plan-reads`, each per-plan reviewer's read set; 268 without `workflow-claim take|release` and their four flags, which went with the claim; 271 with `planning.mjs design-read --add`, which checks a design against the project it joins. 272 with `planning.mjs spine-decisions --phase`, which reads the phase whose spine decisions /cad-context locks. 274 and 23 rows with `agile.mjs`'s `--dir` and `start --design`. 275 with its `check --design`. 276 with its `refine --payload`; 278 with `answer` and `propose`, the same flag; 279 with `check-commands --payload`, and `run-checks` takes none; 281 with `move --to` and `note --payload`; 282 with `size --payload`; 283 with `deferred record --task`, a story's deferred fire on the agile path; 284 with `agile.mjs start --commit-here`, the start's "Commit here anyway" kept; 285 with `not-yet --payload`, what the user says is missing at acceptance. 286 with `accept --payload`, the retrospective the user approved. 287 with `close --payload`, the version and the deferred requirements a close takes. 288 with `design-folder --title`, the title a design without one is filed under. 293 with `git-publish.mjs open`'s `--forge` and `--base` and `merge`'s `--forge`, `--sha` and `--index`, the unattended land's request calls. 283 without the ten flag entries of `agile.mjs`'s `answer`, `propose`, `refine`, `size`, `check-commands`, `note`, `move`, `accept`, `close` and `not-yet`, which left with 4.5.1's release flow (Phase 1, D-14). 282 without `design-folder --title`, which left with the `next` reader and the interview (Phase 1, D-14). 280 with `agile.mjs start --expect`, the digest a start must still find. 282 with `route.mjs resolve`'s `--sprint` and `--story`, the agile path's phase and plan. 286 with `review-provider.mjs review` and `consult`'s `--sprint` and `--story`, the same two files. 290 with `planning.mjs trace append` and `trace close`'s `--sprint` and `--story`, the same two files again. 294 with `planning.mjs risk-check run` and `risk-check status`'s `--sprint` and `--story`, the same two files for the risk check. 298 with `adjudication` and `deferred record`'s `--sprint` and `--story`, the same two files for a review fire's record. 300 with `review-file`'s `--sprint` and `--story`, the same two files for a fire's REVIEW file. 301 with `workflow-run`'s `--sprint`, the sprint a panel run or a wave is billed under. 303 with `lease-check`'s `--sprint` and `--story`, the story file a lease is read from. 309 with `agile.mjs`'s `epic add --payload`, `epic show --id`, `story add --payload`, `story edit --id` and `--payload`, and `story show --id`, the epic and story records (Phase 2). 313 with `sprint add --payload`, `sprint add-story --id` and `--story`, and `sprint show --id`, the sprint records. 316 with `agile.mjs story move --id`, `--to` and `--sprint`, the story's status move (Phase 2, Plan 2). 318 with `agile.mjs sprint move --id` and `--to`, the sprint's state move. 319 with `agile.mjs epic close --id`, the user's close of an epic. 324 with `agile.mjs backlog add --payload` and `backlog move`'s `--id`, `--to`, `--before` and `--after`, the ordered backlog's add and move (Phase 3). 326 with `agile.mjs backlog cut --id` and `--payload`, the cut of an item into stories (Phase 3). 328 with `agile.mjs story split --id` and `--payload`, the split of a backlog story in place (Phase 3). 329 with `agile.mjs epic intake --payload`, the epic and its rough items added from a payload of Cadence's own questions (Phase 4). 330 with `epic intake --brief`, the same call given a Seldon design folder (Phase 4). 331 with `agile.mjs sprint branch --id`, the sprint whose branch the call makes (Phase 5). 332 with `sprint merge-back --id`, the sprint whose branch merges into the release branch. 333 with `fix-branch --slug`, the task a fix's branch is made for. 335 with `agile.mjs sprint landing-start --id` and `--back`, the sent-back sprint's landing starts (Phase 5, Plan 4). 336 with `sprint landing-pick --id`, its cherry-pick. 337 with `sprint landing-suite --id`, its run of the project's test command. 338 with `sprint landing-finish --id`, its merge into the release branch. 343 with `agile.mjs story range`'s `--id`, `--first`, `--last` and `--start`, the commits a story's build made (Phase 7). 345 with `agile.mjs story result`'s `--id` and `--payload`, the verifier's result for a story (Phase 7, Plan 2). 347 with `agile.mjs story hold`'s `--id` and `--why`, a story held for its sprint's review (Phase 7, Plan 3). 348 with `agile.mjs sprint wave --id`, the sprint whose wave the call answers. 353 with `agile.mjs story brief`'s `--id`, `--sprint`, `--role`, `--out-dir` and `--main-root`, what a role reads for a story. 356 with `agile.mjs story size`'s `--id`, `--max-tasks` and `--max-bytes`, a story's plan sized against the ceilings given. 357 with `agile.mjs story hold --why-file`, the hold's reason read from a file when the planner wrote it. 358 with `agile.mjs sprint review --id`, the sprint whose review the call shows (Phase 8). 360 with `agile.mjs sprint outcome`'s `--id` and `--to`, the review's outcome written to the sprint's file (Phase 8, Plan 2). 361 with `agile.mjs sprint landing-pick --settled`, the landing branch whose collided picks were settled by hand (Phase 8, Plan 3). 362 with `agile.mjs sprint standing --id`, the sprint whose review's standing the call answers (Phase 8, Plan 7). 363 with `agile.mjs sprint landing-drop --id`, the sprint whose started landing the call drops (Phase 8, Plan 9). 364 with `agile.mjs sprint catch-up --id`, the accepted sprint whose branch the call brings the release branch into (Phase 8, Plan 10). 366 with `agile.mjs sprint fix-story`'s `--id` and `--payload`, the sprint a fix story joins in one write and the story's payload (Phase 8, Plan 11). 367 with `agile.mjs sprint retro --id`, the sprint whose retrospective's Evidence the call answers (Phase 9, Plan 1). 369 with `agile.mjs sprint retro-write`'s `--id` and `--payload`, the sprint whose retrospective is written and the three lists the model supplies (Phase 9, Plan 1). 370 with `agile.mjs sprint lessons --id`, the sprint whose retrospective is being written, which is left out of the lessons shown (Phase 9, Plan 3). 373 with `agile.mjs sprint promote`'s `--id`, `--lesson` and `--commit`, the sprint, the lesson's position in its retrospective and the commit that shows it in a diff (Phase 9, Plan 3). 374 with `agile.mjs story range --expect-first`, the open range a recovery close was asked about (Phase 9.1, Plan 2). 376 with `agile.mjs release write --version`, the version a release's record is written under (Phase 10, Plan 2). 377 with `release notes --version`, the release whose notes the call renders. 378 with `agile.mjs release merge --version`, the version a written release is merged under (Phase 10, Plan 3). 379 with `release tag --version`, the version it is tagged under. 380 with `release forward --version`, the version whose tag the release branch moves to. `clear-point.mjs` joins as a 24th row with no flag: 4.6.0's `--agile` waits for `/cad-next`. 381 with `clear-point.mjs --agile`, back to mark the safe point before the next `/cad-next`. 382 with `agile.mjs backlog drop --id`, the item a drop takes out of the order. 383 with `agile.mjs story unhold --id`, the held story whose hold is lifted. 384 with `agile.mjs story range --repo`, the ignored nested clone a story's commits were made in. 385 with `planning.mjs risk-check run --repo`, the ignored nested clone whose range the check reads. 386 with `risk-check status --repo`, the clone the named range is asked in. 387 with `adjudication --repo`, the clone a fire's range is read in. 388 with `deferred record --repo`, the clone a queued fire's range is read in. 348 and 21 rows without the per-agent record: `trace close` and its thirteen flags, `trace append`'s `--role`, `--tokens`, `--read`, `--read-file`, `--step` and `--reviewer`, `trace suggest` and `trace window`, `reads --join`, `route.mjs resolve`'s `--bracket-read`, `--bracket-plan` and `--no-record`, `workflow-run`'s `--payload-ref`, three notice totals and `--plan-reads`, `codemap write`'s three notice totals, `review-provider.mjs`'s `--trigger`, `--sprint` and `--story`, and the `read-trace.mjs`, `subagent-trace.mjs` and `executor-counts.mjs` rows; 352 with `plan-range`'s `--phase`, `--plan`, `--first` and `--last`, the old path's committed plan range. 361 with `agile.mjs sprint wave-prep`'s `--id` and `--main-root`, `sprint wave-settle`'s `--id`, `--pre`, `--stories` and `--out-dir`, and `sprint wave-check`'s `--id`, `--story` and `--out-dir`, the build-wave workflow's three calls. 363 with `sprint wave-state`'s `--id` and `--stories`, the statuses main routes on after the workflow. 364 with `agile.mjs story edit --plan-file`, the planner's own plan file, so main never retypes the plan. 373 with `agile.mjs sprint plan-prep`'s `--id`, `--main-root`, `--out-dir`, `--story` and `--from`, and `sprint plan-step`'s `--id`, `--story`, `--out-dir` and `--step`, the plan-wave workflow's prep and its clerk's steps. 386 with `planning.mjs plan-prep`'s `--phase`, `--out-dir`, `--from`, `--too-big`, `--gaps-file` and `--skip-check`, and `plan-step`'s `--phase`, `--out-dir`, `--step`, `--point`, `--gaps`, `--commit` and `--commit-here`, the plan-phase workflow's prep and its clerk's steps. 387 with `agile.mjs story tree-check --id`, the story whose build-start snapshot the verifier's clean-tree rule reads (BL-51). 388 with `agile.mjs epic intake --at`, the top or bottom of the backlog for the new epic's items (BL-44). 390 with `agile.mjs backlog edit`'s `--id` and `--payload`, an item's done-when lines and their sprint copies (BL-46). 391 with `agile.mjs release-branch --version`, the next release's version when none is open; `release forward --version` became `release close --version`, the same count. 392 with `agile.mjs sprint wave-check --round`, step 11's second check, whose result file is `<story>-result-2.json`. 395 with `agile.mjs sprint exec-prompt`'s `--id`, `--story` and `--out-dir`, the executor's brief, resolve and prompt file for a story built in the main tree. `welcome.mjs` joins as a 22nd row with no flag.
  assert.equal(entries, 395, `the table declares ${entries} flag entries`);
  assert.equal(Object.keys(CONTRACTS).length, 22, 'one row per top-level bin script');
});

test('the declarations the CONTEXT decisions bind are the ones in the table', () => {
  // Not tidiness: each of these reverses a documented decision if it flips, and
  // the flip would be invisible - the contract is declarative, so a wrong word
  // here is a wrong REFUSAL at whichever seam adopts the row.
  const PINNED = [
    ['planning.mjs', '*', '--dir', { value: 'refuse', bare: 'refuse' },
      'AC1: --dir "" answered ok:true about a tree the caller never named'],
    ['self-verify.mjs', '*', '--root', { value: 'refuse', bare: 'refuse' },
      'the same rail on the linter that reports about a tree'],
    // REVERSED by CER-01 D-09, and pinned in its new direction for the same
    // reason it was pinned in the old one: the declaration IS the contract, so a
    // flip back would be a silently different refusal at route.mjs's door.
    ['route.mjs', 'resolve', '--phase', { value: 'refuse', bare: 'refuse' },
      'CER-01 D-09: --phase decides a risk FLOOR, and warn-and-continue answers a typo with a floor computed off another phase\'s declared files'],
    ['route.mjs', 'resolve', '--plan', { value: 'refuse', bare: 'refuse' },
      'CER-01 D-06: a valueless plan flag silently takes the phase UNION for a caller that asked about one plan'],
    ['issue-check.mjs', 'check', '--timeout-ms', { value: 'fallback', bare: 'fallback' },
      "D-04: this seam's whole contract is that it never fails a land"],
    ['land-cleanup.mjs', 'cleanup', '--merged', { value: 'fallback', bare: 'fallback' },
      "D-12: its seam's || fallback absorbs the valueless spelling today"],
    ['release-bump.mjs', 'bump', '--version', { bare: 'fallback' }, 'D-12'],
    ['release-bump.mjs', 'bump', '--date', { bare: 'refuse' },
      'a valueless --date must refuse rather than silently date today'],
    // The three UAT item 8 reproduced: each declared `refuse` while the CLI
    // wrote the boolean `true` through. Pinned here as well as exercised live
    // by arg-contract-adoption.test.mjs, because the census SKIPS an axis that
    // stops saying `refuse` - so without these rows the whole defect could be
    // re-opened by loosening the declaration rather than by loosening the door.
    ['planning.mjs', 'cursor set', '--name', { value: 'refuse', bare: 'refuse' },
      'UAT 8: the bare form wrote `Phase: 1 of 5 (true)` into STATE.md'],
    ['planning.mjs', 'uat init', '--sources', { value: 'refuse', bare: 'refuse' },
      'UAT 8: the bare form wrote `sources: true` into the UAT front-matter'],
    ['planning.mjs', 'uat record', '--reason', { value: 'refuse', bare: 'refuse' },
      'UAT 8: the bare form wrote `reason: true` into the file the gate merges onto'],
    ['planning.mjs', 'trace append', '--trigger', { bare: 'refuse' }, 'D-05: a receipt with a blank trigger joins no fire'],
    ['planning.mjs', 'trace append', '--sha', { bare: 'fallback' }, 'D-05, the drop arm'],
    ['planning.mjs', 'trace append', '--base', { bare: 'fallback' }, 'D-05, the drop arm'],
  ];
  for (const [script, sub, flag, want, why] of PINNED) {
    const spec = CONTRACTS[script][sub][flag];
    for (const [field, value] of Object.entries(want)) {
      assert.equal(spec[field], value, `${script} ${sub} ${flag} ${field} - ${why}`);
    }
  }
  // Required-ness is per subcommand, and this pair is the case that proves it.
  // `run`'s `--head` is optional NOT because a head is - `--base` still is not -
  // but because exactly one of `--head <ref>` and `--staged` names the scope,
  // and an either-or is not one of the four fields a row can state. Declaring
  // it required would refuse the staged spelling at the door, before the seam's
  // own both-or-neither check is ever reached.
  assert.equal(CONTRACTS['planning.mjs']['risk-check run']['--base'].required, true,
    'a defaulted base is a scope the caller never stated');
  assert.equal(CONTRACTS['planning.mjs']['risk-check run']['--head'].required, false,
    'exactly one of --head/--staged is the seam\'s own check, not a bound this table can state');
  assert.equal(CONTRACTS['planning.mjs']['risk-check run']['--staged'].type, 'boolean',
    'presence is the staged flag\'s whole grammar - it names no value');
  assert.equal(CONTRACTS['planning.mjs']['risk-check status']['--head'].required, false,
    "status takes its named range all-or-none, so requiring --head would state a bound that face does not hold");
});

test('every declared spec is one the evaluator can actually apply', () => {
  // The table and the evaluator are two halves of one file, and this is the
  // seam between them: a type or disposition the evaluator has no arm for would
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
