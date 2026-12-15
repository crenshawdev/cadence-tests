// Check the capture writer register and the rule against direct writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureWriterIssues, CAPTURE_WRITERS, WRITE_FACES, CAPTURE_PATH, CODES,
} from '../cadence-core/bin/lib/capture-writers.mjs';

const SURFACE = 'cadence-core/workflows/x.md';

/** A synthetic register row. */
const row = (over = {}) => ({
  surface: SURFACE,
  subcommand: 'capture',
  writes: 'the queue beside the global config file',
  durable: false,
  reason: 'a synthetic row',
  ...over,
});

/** Run the rule over one synthetic surface. */
const issues = (text, rows) => captureWriterIssues(SURFACE, text, rows);
const kinds = (text, rows) => issues(text, rows).map((i) => i.kind);

const WRITE = '`node "${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/planning.mjs" capture --kind todo --text-file <path> --file <queue>`';

// --- the register itself -----------------------------------------------------

test('the register is frozen, rows and all', () => {
  assert.equal(Object.isFrozen(CAPTURE_WRITERS), true);
  assert.throws(() => CAPTURE_WRITERS.push(row()), TypeError);
  for (const r of CAPTURE_WRITERS) {
    assert.equal(Object.isFrozen(r), true, `${r.surface} ${r.subcommand} is a mutable row`);
    assert.throws(() => { r.durable = !r.durable; }, TypeError);
  }
  assert.equal(Object.isFrozen(WRITE_FACES), true);
  assert.deepEqual([...WRITE_FACES], ['capture']);
  assert.equal(CAPTURE_PATH, '.planning/CAPTURE.md');
});

// CADENCE-CENSUS: capture-writers-register | asserts: the register has one non-durable row
test('the register pins its row count', () => {
  assert.equal(CAPTURE_WRITERS.length, 1);
  assert.equal(CAPTURE_WRITERS.filter((r) => r.durable).length, 0);
});

test('every row is well formed and carries its reason', () => {
  for (const r of CAPTURE_WRITERS) {
    const at = `${r.surface} ${r.subcommand}`;
    assert.ok(r.surface.length > 0 && !r.surface.includes('\\'), `${at}: root-relative POSIX path`);
    assert.ok(WRITE_FACES.includes(r.subcommand), `${at}: not a watched write face`);
    assert.ok(r.writes.length > 0, `${at}: names no file`);
    assert.equal(typeof r.durable, 'boolean', `${at}: unclassified`);
    assert.ok(r.reason.length > 20, `${at}: every row states why, non-durable or not`);
  }
});

test('a capture call is reported against an empty register', () => {
  const found = issues(WRITE, []);
  assert.equal(found.length, 1, 'a capture call must count as a write');
  assert.equal(found[0].kind, CODES.unregistered);
  assert.equal(found[0].file, SURFACE);
  assert.match(found[0].detail, /planning\.mjs capture/);
  assert.match(found[0].detail, /agile\.mjs backlog add.*\.planning\/agile\/backlog\.json/);
});

test('a capture call is reported when its row is durable', () => {
  const found = issues(WRITE, [row({
    durable: true,
    reason: 'one bullet per open item at every sprint close, which is what accumulates',
  })]);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, CODES.durable);
  assert.match(found[0].detail, /automatically.*agile\.mjs backlog add.*\.planning\/agile\/backlog\.json/);
  assert.match(found[0].detail, /one bullet per open item at every sprint close/);
});

// --- what is NOT a write instruction -----------------------------------------

test('a longer token sharing the prefix is not the write face', () => {
  for (const sub of ['capture-example', 'capture-extra']) {
    const text = `\`node "\${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/planning.mjs" ${sub} --root .\``;
    assert.deepEqual(kinds(text, []), [], `${sub} tokenized as \`capture\``);
  }
});

test('a backticked mention that instructs nothing is not a call', () => {
  const text = 'The `planning.mjs capture` command writes through `lib/capture-file.mjs`.';
  assert.deepEqual(kinds(text, []), []);
});

// --- the redirect kind --------------------------------------------------------

test('a shell redirect at the capture path is reported, append or truncate', () => {
  for (const op of ['>>', '>']) {
    const text = `printf '%s\\n' "<item>" ${op} .planning/CAPTURE.md`;
    const found = issues(text, []);
    assert.equal(found.length, 1, `${op} was not read as a redirect`);
    assert.equal(found[0].kind, CODES.redirect);
    assert.match(found[0].detail, /lib\/capture-file\.mjs/);
  }
});

test('a redirect to any other path, and a mention of the bare filename, are silent', () => {
  const text = 'Write it to a scratch file: `printf \'%s\\n\' "<item>" >> "$scratch/notes.md"`,\n'
    + 'and hand the seam its path. The queue itself is `CAPTURE.md`, and the\n'
    + 'sibling queue is at `--file <resolved dir>/CAPTURE.md`.\n'
    + 'This paragraph names `.planning/CAPTURE.md` and writes nothing.';
  assert.deepEqual(kinds(text, []), []);
});

test('one line redirecting the capture path is reported once, not per occurrence', () => {
  const text = 'cat .planning/CAPTURE.md > .planning/CAPTURE.md';
  assert.deepEqual(kinds(text, []), [CODES.redirect]);
});

// --- the surface key ----------------------------------------------------------

test('a row settles its own surface only', () => {
  const text = '`node "${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/planning.mjs" capture --kind todo --text-file <p> --file <queue>`';
  assert.deepEqual(kinds(text, [row()]), []);
  assert.deepEqual(kinds(text, [row({ surface: 'skills/other/SKILL.md' })]), [CODES.unregistered]);
});

test('two rows for one surface and face both have to be non-durable', () => {
  const text = '`node "${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/planning.mjs" capture --kind todo --text-file <p> --file <queue>`';
  const both = [row(), row({ durable: true, reason: 'the second write files an item at a sprint boundary' })];
  assert.deepEqual(kinds(text, both), [CODES.durable]);
});
