// Each shared helper has one definition across the bin tree and the tests.
// It matches DEFINITIONS, never call sites (D-16). The bins keep reading flags
// after importing the contract, and each bridges with a one-line adapter
// binding over lib/arg-contract.mjs's reader, which is not a definition either
// - a call-site census would redden on every legitimate use, so the patterns
// below are the BODY IDIOM of each contract. Matching the body rather than the
// name is also what makes a paste-back under a new name fail here: a copy is a
// copy of the body. Two rows are the exceptions and are still keyed by name:
// `regexHere` and `dirents`, which match their function declaration, so a
// renamed copy of either is not caught.
//
// The rules are LEXICAL, which means a rule can match its own source - the
// discipline lib/merge-warnings.mjs states, where the fix belongs at the
// mention or in the pattern and never in a second exclusion list. Every pattern
// below is therefore built from an escaped string: the text a rule matches does
// not appear verbatim anywhere in this file, so this file is censused by the
// same walk as every other and needs no exemption.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const TESTS = dirname(fileURLToPath(import.meta.url));

/** Every .mjs file under `dir`, recursively, as paths relative to `base`. */
function everyModule(dir, base) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...everyModule(full, base));
    else if (entry.name.endsWith('.mjs')) out.push(relative(base, full));
  }
  return out;
}

/**
 * The helpers, each as the body idiom of its own contract, the
 * ONE file that may hold it, and what a failure means. `note` is appended to
 * the assertion message so a contributor who tripped it is told where to import
 * from - and, for readText, why a second reader elsewhere is not an oversight.
 */
const HELPERS = [
  {
    name: 'the defaulting disposition (fallback)',
    home: 'lib/arg-contract.mjs',
    // What used to be a second flag READER is a declared disposition (ARG-06):
    // the arm answering "this spelling carries nothing usable, so read it as
    // absent and let the caller's own `|| default` apply". The five bin copies
    // of the positional ternary this replaced are gone with it. Anchored at the
    // line start, since the same object is a legitimate early return elsewhere.
    re: new RegExp("\\n  return \\{ ok: true, value: undefined, detail: '' \\};", 'g'),
    note: 'Do not write a positional flag reader. Declare the flag with the '
      + 'fallback disposition in this module\'s CONTRACTS table and read it '
      + 'through evaluateFlag or requireFlag - the seam bins bridge with a '
      + 'one-line adapter binding, which is not a definition and is not '
      + 'counted here. A hand-written reader also returns the NEXT FLAG as a '
      + 'value, which is the D-13 defect the disposition closed.',
  },
  {
    name: 'the throwing flag-value reader (flagValue)',
    home: 'lib/seam-input.mjs',
    // The refusal object itself, matched at its CONSTRUCTION rather than at the
    // throw: lib/arg-contract.mjs's `requireFlag` raises the same object for a
    // row that refuses on the value axis, so two files throw it and exactly one
    // builds it. Its two fields are what the callers' catch arms emit.
    re: new RegExp("return \\{ seam: 'missing-flag-value', detail: flag \\};", 'g'),
    note: 'Do not build this object a second time. lib/seam-input.mjs is where '
      + 'the absent-versus-nothing-usable line is drawn for the whole seam '
      + 'layer, and lib/arg-contract.mjs CONSULTS it rather than re-spelling '
      + 'it: requireFlag raises this same object for a row that refuses, and '
      + 'every bin reading one holds its own e.seam catch arm, without which '
      + 'the refusal surfaces as detail "[object Object]" (D-09).',
  },
  {
    name: "the ''-on-failure file reader (readText)",
    home: 'lib/seam-input.mjs',
    // The try/catch pair, not the readFileSync call alone: the '' is the
    // contract, and the null-returning readers elsewhere are different ones.
    re: new RegExp("return readFileSync\\(file, 'utf8'\\);[\\s\\S]{0,20}?catch \\{ return ''; \\}", 'g'),
    note: 'Import { readText } from ./lib/seam-input.mjs. Two OTHER file '
      + 'readers in this tree are deliberately not it and are not exemptions: '
      + 'lib/include-consumers.mjs returns null behind an isFile() guard and '
      + "planning/core.mjs's read() returns null, because both callers act on the "
      + "difference between absent and empty that '' collapses (D-04).",
  },
  {
    name: 'the current-branch reader (readCurrentBranch)',
    home: 'lib/git-head.mjs',
    // The spawn itself - the quoted argument pair as it appears in an
    // execFileSync argument array, so git-branch.mjs's prose header naming the
    // same git command in words is not a definition.
    re: new RegExp("'rev-parse',\\s*'--abbrev-ref'", 'g'),
    note: 'Import { readCurrentBranch } from ./lib/git-head.mjs. It degrades '
      + 'to "" rather than throwing because git-guard.mjs is a PreToolUse hook '
      + 'that swallows every throw (D-05); a reader that threw would make the '
      + 'guard stop guarding in silence.',
  },
  {
    name: 'the lease-grammar containment predicate (covers)',
    home: 'lib/lease-grammar.mjs',
    // The directory-lease arm's body, which is the whole containment
    // expression's distinguishing half - the other arm is a bare equality any
    // file may write. Matching the BODY and not the name is what makes a
    // paste-back under a new name fail here: `plan-overlap` and `lease-check`
    // each carried their own copy of this rule until they disagreed about a
    // declaration, which is the defect a second copy re-opens.
    re: new RegExp('return path\\.startsWith\\(declaration\\);', 'g'),
    note: 'Import { covers, intersects } from ./lib/lease-grammar.mjs. A '
      + 'second copy of this rule is what let plan-overlap admit a plan pair '
      + 'lease-check then refused to separate: the pre-flight gate compared '
      + 'declarations by exact equality while enforcement read a trailing '
      + 'slash as a directory prefix. Ask the module, do not re-derive it.',
  },
  {
    name: 'the executable-resolution predicate (onPath / executableIn)',
    home: 'lib/on-path.mjs',
    // The access probe itself, which is the whole contract: "can this NAME be
    // run from here". The PATH walk around it is the cheap half - a second
    // copy would re-derive THIS line, under whatever name, and answer for the
    // driver of a lint command differently from the way the land seam answers
    // for a forge CLI.
    //
    // `X_O[K]` is a one-character class rather than the plain literal, for the
    // reason every other pattern here is an escaped string: the text a rule
    // matches must not appear verbatim in this file, and a bracket is the only
    // escape a bare identifier admits.
    re: new RegExp('accessSync\\(join\\(dir, name\\), constants\\.X_O[K]\\)', 'g'),
    note: 'Import { onPath, executableIn } from ./lib/on-path.mjs. It reads no '
      + 'CADENCE_* variable on purpose: issue-check.mjs promises a test injects '
      + 'a stub by prepending a directory to the CHILD\'s PATH so the '
      + 'PRODUCTION resolver runs, and detect-commands keeps its own gated '
      + 'override at its call site instead. A second copy would also drop the '
      + 'PATHEXT arm, which is the only reason npm/npx/tsc resolve on win32.',
  },
  {
    name: 'the land-seam base check (refuseBase)',
    home: 'lib/base-ref.mjs',
    // The refusal checks the exit status of a quiet probe.
    re: new RegExp("'--verify',\\s*'--quiet',\\s*`[$][{]base[}][\\^][{]commit[}]`", 'g'),
    note: 'Import { refuseBase } from ./lib/base-ref.mjs. issue-check and '
      + 'land-cleanup both spend a RESOLVED base in a git argv, and a base '
      + 'that begins with - is an option to git rather than a ref. A second '
      + 'copy is how one seam keeps refusing it after the other stops. Not '
      + "planning/core.mjs's riskRef / resolveRef, which check a caller's refs "
      + 'for risk-check.',
  },
  {
    name: 'the failure-text redact-and-cap (redactAndCap)',
    home: 'lib/redact-url.mjs',
    // The cap arithmetic's distinguishing line: the room left for the head once
    // the truncation marker is counted INSIDE the cap. Matching the body is what
    // makes a paste-back under a new name fail here, and review-provider.mjs's
    // `bodyExcerpt` is a one-line delegate that holds none of it.
    re: new RegExp('const room = MAX_[A-Z_]+ - Buffer\\.byteLength\\(TRUNCATED\\);', 'g'),
    note: 'Import { redactAndCap } from ./lib/redact-url.mjs. Failure text from '
      + 'outside the process (a provider body, git\'s push error) reaches an '
      + 'envelope through it: redactUrl, then redactCredentials, then one '
      + '1024-byte cap with the marker inside it. A second copy is how one '
      + 'envelope keeps leaking a credential shape the other stopped.',
  },
  {
    name: 'the worker-key grammar (requirePlanKey)',
    home: 'lib/plan-key.mjs',
    // The outer-whitespace clause, which is the arm that distinguishes this
    // grammar from every other string guard in the tree: it REFUSES rather
    // than normalizing, because trimming would mint a second spelling of one
    // key and the record and the receipt would stop joining.
    re: new RegExp('if \\(raw !== raw\\.trim\\(\\)\\) return \\{ ok: false \\};', 'g'),
    note: 'Import { requirePlanKey } from ./lib/plan-key.mjs. Two copies of '
      + 'this rule are the RSK-03 defect itself one spelling over: risk-check '
      + 'run guarded --plan with requireInt while risk-check status derived '
      + 'what it demanded from the lifecycle brackets, so a fix pass bracketed '
      + '`1-fix` left a blocking gate no argv could satisfy.',
  },
  {
    name: 'the genuinely-unfixed test (unfixedFromEntries)',
    home: 'lib/filing-decision.mjs',
    // The conjunction that decides a HALT, matched from the ruling-and-severity
    // pair through to the override marker. What distinguishes this test from
    // every other severity check in the tree is that it reaches `overridden` at
    // all: lib/adjudication-record.mjs's composition-time presence rule reads
    // the same constant and is deliberately NOT this one - it asks whether a
    // ruling may be STORED, over a ruling and a finding, where this asks what an
    // already-stored entry means to a fire that is closing, over an entry. The
    // fix_commit half is left out of the pattern on purpose: a non-blank-string
    // check is an idiom any file may legitimately write, and anchoring on it
    // would redden on a near-miss instead of on a copy.
    re: new RegExp("ruling === 'survived' && HALTING_SEVERITIES\\.includes\\("
      + '[\\s\\S]{0,200}?overridden !== true', 'g'),
    note: 'Import { unfixedFromEntries } from ./lib/filing-decision.mjs and '
      + 'read `filing`, `haltingSurvivors` or `halting` off its one answer. A '
      + 'second copy of this test IS the LND-02 defect rather than a symptom '
      + 'of it: the close gate decided what stops an autonomous close by '
      + 'unioning raw REVIEW findings while issue filing decided the same '
      + 'question off the adjudicated entries, so a finding that had been '
      + 'fixed, refuted, downgraded or overridden halted the close anyway. '
      + 'The two HALTING_SEVERITIES constants are allowed to be two - '
      + 'lib/adjudication-record.mjs declares its own because importing this '
      + 'module back would be a cycle, and adjudication-record.test.mjs '
      + 'asserts the pair agrees - but the TEST that reads them is one.',
  },
  {
    name: 'the RegExp escaper (escapeRe)',
    home: 'lib/text-util.mjs',
    // A DEFINITION whose body is the escaper, under any name: a function
    // declaration returning it, or a const bound to an arrow that does. The
    // class and the `\\$&` replacement are the body. An inline use inside a
    // `new RegExp(...)` call is neither shape, so the tests that escape there stay.
    re: new RegExp(String.raw`(?:function\s+[\w$]+\s*\([^)]*\)\s*\{\s*return\s|`
      + String.raw`(?:const|let|var)\s+[\w$]+\s*=\s*(?:\([^)]*\)|[\w$]+)\s*=>\s*(?:\{\s*return\s)?)`
      + String.raw`[^;{}]{0,80}?\.replace\(`
      + String.raw`\/\[\.\*\+\?\^\$\{\}\(\)\|\[\\\]\\\\\]\/g,\s*'\\\\\$&'`, 'g'),
    note: 'Import { escapeRe } from ./lib/text-util.mjs. It imports nothing, '
      + 'so a module that must not touch the filesystem can use it too.',
  },
  {
    name: 'the plain-object type predicate (isPlainObject)',
    home: 'lib/text-util.mjs',
    // The predicate's BODY under any identifier: the same name in all three
    // clauses, by backreference. The truthiness variant (`X && typeof X ===
    // 'object' && ...`) is a different idiom and this row leaves it alone on purpose.
    re: new RegExp("([A-Za-z_$][\\w$]*) !== null && typeof \\1 === 'object' && !Array\\.isArray\\(\\1\\)", 'g'),
    note: 'Import { isPlainObject } from ./lib/text-util.mjs (lib/config-merge.mjs '
      + 're-exports it). It is a type predicate, which the checkJs typecheck '
      + 'needs to narrow an unknown.',
  },
  {
    name: 'the synchronous sleep (sleep)',
    home: 'lib/text-util.mjs',
    re: new RegExp('Atomics\\.wait\\(new Int32Array', 'g'),
    note: 'Import { sleep } from ./lib/text-util.mjs.',
  },
  {
    name: "skim's regex-or-division heuristic (regexHere)",
    home: 'lib/skim.mjs',
    re: new RegExp('function regexHere\\(', 'g'),
    note: 'Import { regexHere } from ./lib/skim.mjs. lib/refusal-hints.mjs scans '
      + "skim's output, so the two must agree on where a literal starts.",
  },
  {
    name: 'the never-throwing directory reader (dirents)',
    home: 'lib/surface-weight.mjs',
    re: new RegExp('function dirents\\(', 'g'),
    note: 'Import { dirents } from ./lib/surface-weight.mjs.',
  },
];

// Cadence's files keep their BIN-relative names, which the `home` of each row
// is written in. The tests repository's files are listed as `tests/<name>`.
const SOURCE = new Map([
  ...everyModule(BIN, BIN).map((f) => [f, readFileSync(join(BIN, f), 'utf8')]),
  ...everyModule(TESTS, TESTS).map((f) => [`tests/${f}`, readFileSync(join(TESTS, f), 'utf8')]),
]);
const MODULES = [...SOURCE.keys()];

test('the census walks the whole bin tree, lib/, and the tests repository', () => {
  // A walk that silently reached nothing would make every arm below vacuous.
  assert.ok(MODULES.length > 60, `only ${MODULES.length} .mjs files found`);
  for (const expected of ['lib/seam-input.mjs', 'lib/arg-contract.mjs', 'lib/git-head.mjs',
    'git-guard.mjs', 'lib/lease-grammar.mjs', 'lib/story-files.mjs',
    'tests/helper-census.test.mjs']) {
    assert.ok(MODULES.includes(expected), `${expected} missing from the walk`);
  }
});

for (const helper of HELPERS) {
  test(`exactly one definition of ${helper.name}`, () => {
    const found = [];
    for (const [file, text] of SOURCE) {
      const n = (text.match(helper.re) || []).length;
      if (n) found.push(`${file} (x${n})`);
    }
    assert.deepEqual(found, [`${helper.home} (x1)`],
      `${helper.name} must be defined exactly once, in ${helper.home}; found in `
      + `${found.join(', ') || 'NO file - the census pattern is dead, not the copy'}. `
      + `A second copy is what silently drifts. ${helper.note}`);
  });
}

test('the branch gate refuses unsafe bases before resolving a commit hash', () => {
  const gate = SOURCE.get('land-cleanup.mjs').split('function branchFindings(')[1].split('\n}')[0];
  const lookup = gate.indexOf("runGit(dir, 'rev-parse'");
  assert.ok(lookup >= 0);
  assert.match(gate.slice(0, lookup), /const (\w+) = refuseBase\(dir, base\);\s*if \(\1\) return failed\(\1\)/);
});
