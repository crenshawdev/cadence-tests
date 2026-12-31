// Check the shape of each census entry and its link to the tests that hold the count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CENSUSES, CENSUS_TOKEN, censusMarkersIn, censusIssues,
} from '../cadence-core/bin/lib/census-registry.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const TESTS = dirname(fileURLToPath(import.meta.url));
const REPO = join(TESTS, '..');

// --- arm (i): the shape of a row ---------------------------------------------

test('every row names four things, and the ids are distinct', () => {
  for (const e of CENSUSES) {
    const at = e.id || '(a row with no id)';
    assert.equal(typeof e.id, 'string', at);
    assert.ok(e.id.length > 0, 'a row must carry an id to join a marker to');
    assert.equal(typeof e.holder, 'string', `${at}: the file HOLDING the count`);
    assert.ok(e.holder.length > 0, `${at}: no holding file`);
    assert.equal(typeof e.counts, 'string', `${at}: what it counts`);
    assert.ok(e.counts.length > 0, `${at}: a row that does not say what it counts`);
    assert.equal(typeof e.asserted_by, 'string', `${at}: the site that asserts it`);
    assert.ok(e.asserted_by.length > 0, `${at}: no asserting site`);
    assert.ok(Array.isArray(e.subjects), `${at}: subjects must be a list`);
    assert.ok(e.subjects.length > 0, `${at}: no subjects`);
  }
  const ids = CENSUSES.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, `duplicate id in ${ids.join(', ')}`);
});

test('every holding file and subject exists at a repo-relative POSIX path', () => {
  for (const e of CENSUSES) {
    for (const [what, p] of [['holder', e.holder], ...e.subjects.map((s) => ['subject', s])]) {
      assert.equal(typeof p, 'string', `${e.id}: ${what}`);
      assert.ok(existsSync(join(REPO, p)), `${e.id}: missing ${what} "${p}"`);
      assert.ok(!p.startsWith('/'), `${e.id}: ${what} "${p}" must be repo-relative`);
      assert.ok(!p.includes('\\'), `${e.id}: ${what} "${p}" must be POSIX`);
    }
  }
});

test('the table and every row, subjects included, are frozen', () => {
  assert.equal(Object.isFrozen(CENSUSES), true);
  assert.throws(() => CENSUSES.push({}), TypeError);
  for (const e of CENSUSES) {
    assert.equal(Object.isFrozen(e), true, `${e.id} is a mutable row`);
    assert.throws(() => { e.id = 'x'; }, TypeError, `${e.id}: id is assignable`);
    assert.equal(Object.isFrozen(e.subjects), true, `${e.id}: subjects is a mutable list`);
    assert.throws(() => e.subjects.push('x'), TypeError, `${e.id}: subjects is pushable`);
  }
});

// --- arm (ii): the fixture pair, which is AC2's proof -------------------------

const HEAD = `${CENSUS_TOKEN}:`;
const CLAIM = 'the fixture pins a count over a synthesized tree';

/** One file's worth of source carrying exactly one marker, for `id`. */
const fixture = (id) => ['// a fixture module.', `  // ${HEAD} ${id} | asserts: ${CLAIM}`,
  "assert.equal(n, 41);", ''].join('\n');

test('a marked site whose id no row names is an issue, naming the file and the assertion', () => {
  const path = 'cadence-core/bin/fixture.test.mjs';
  const issues = censusIssues(path, censusMarkersIn(fixture('no-such-census')));
  assert.equal(issues.length, 1, JSON.stringify(issues));
  assert.equal(issues[0].line, 2);
  assert.ok(issues[0].message.includes(path), issues[0].message);
  assert.ok(issues[0].message.includes(CLAIM), issues[0].message);
});

test('the same site with a registered id is not an issue', () => {
  // The pair is the proof: the ONLY difference between the two fixtures is the
  // id, so what reddens above is the missing row and nothing else.
  //
  // The id is a LITERAL, not `CENSUSES[0].id`. Reading it off the table would
  // make this arm answer about whichever row happens to be first, so deleting
  // that row would re-point the fixture at its neighbour and green - the arm
  // passing precisely when the registry lost a census.
  assert.deepEqual(censusIssues('cadence-core/bin/fixture.test.mjs',
    censusMarkersIn(fixture('rung-agent-files'))), []);
});

// --- arm (iii): the live tree -------------------------------------------------

/** Every .mjs file under `dir`, recursively, as REPO-relative POSIX paths. */
function everyModule(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...everyModule(full));
    else if (e.name.endsWith('.mjs')) out.push(relative(REPO, full).split('\\').join('/'));
  }
  return out;
}

const MODULES = [...everyModule(BIN), ...everyModule(TESTS)];

test('the walk reaches the whole bin tree and the tests repository - more than 60 modules, lib/ and test files included', () => {
  // A walk that silently reached nothing would make the arm below pass by
  // measuring nothing, which is the exact failure a census exists against.
  assert.ok(MODULES.length > 60, `only ${MODULES.length} .mjs files found`);
  for (const expected of ['cadence-core/bin/lib/census-registry.mjs',
    'tests/census-registry.test.mjs', 'cadence-core/bin/self-verify.mjs',
    'cadence-core/bin/planning/detect-commands.mjs']) {
    assert.ok(MODULES.includes(expected), `${expected} missing from the walk`);
  }
});

test('every marked census site in the live tree has a registry row', () => {
  // A census site LIVES in a test file, so `.test.mjs` is walked too. Delete a
  // row from lib/census-registry.mjs and this reddens naming the file and what
  // that assertion pins - which is the whole of D-06's one direction.
  const issues = MODULES.flatMap((rel) => censusIssues(rel,
    censusMarkersIn(readFileSync(join(REPO, rel), 'utf8'))));
  assert.deepEqual(issues.map((i) => i.message), [], issues.map((i) => i.message).join('\n'));
});

// --- arm (iv): a row says what it counts, and names a test that exists --------

// A tally in a `counts` string goes stale the day the marker's number moves; the
// marker at the holder is where the number lives. Read off CENSUSES, not the file:
// an `asserted_by` quotes live test titles, and those carry their own numbers.
test('no row\'s counts holds a numeral', () => {
  for (const e of CENSUSES) {
    // not preceded by a word character or a hyphen, so `UTF-8` passes
    assert.doesNotMatch(e.counts, /(?<![\w-])\d/, `${e.id}: counts states a tally: ${e.counts}`);
  }
});

test('no row\'s counts holds a spelled cardinal from two up', () => {
  const SPELLED = /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b/i;
  for (const e of CENSUSES) {
    assert.doesNotMatch(e.counts, SPELLED, `${e.id}: counts spells a tally: ${e.counts}`);
  }
});

test('every asserted_by that names a test names a title its holder carries', () => {
  for (const e of CENSUSES) {
    const m = e.asserted_by.match(/the test named `([^`]+)`/);
    if (!m) continue;
    const text = readFileSync(join(REPO, e.holder), 'utf8');
    // a title with an apostrophe sits in the source as `\'` inside a single-quoted literal
    const carried = text.includes(m[1]) || text.includes(m[1].replaceAll("'", "\\'"));
    assert.ok(carried, `${e.id}: ${e.holder} carries no test titled "${m[1]}"`);
  }
});
