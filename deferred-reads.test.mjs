import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deferredReadIssues, regionLabels, DEFERRED_READS, CODES,
} from '../cadence-core/bin/lib/deferred-reads.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const REPO = join(HERE, '..', '..');

/** One Read sentence for a reference, in the shape the rule wants. */
const readSentence = (ref) =>
  `Read \`\${CLAUDE_PLUGIN_ROOT}/cadence-core/${ref}\` at this step, not preloaded.`;

/** An empty temp root, gone when the test that made it ends. */
function emptyRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'cad-deferred-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Copy a real shipped file into a fixture root at the SAME root-relative path,
 * optionally transforming its text on the way in.
 * @param {string} root @param {string} rel @param {(t: string) => string} [edit]
 */
function copyReal(root, rel, edit = (t) => t) {
  const src = join(REPO, ...rel.split('/'));
  const dst = join(root, ...rel.split('/'));
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst);
  const text = readFileSync(dst, 'utf8');
  const edited = edit(text);
  if (edited !== text) writeFileSync(dst, edited);
  return edited;
}

const REGISTER_SHA256 = 'b7508ae07adf6610ba23a34ed4f255924f57196f20445c84e2e2057fb69b53a8';

test('register: the surviving cut rows are byte-identical, and the register is exactly the rows the cuts made', () => {
  const src = readFileSync(join(HERE, 'lib', 'deferred-reads.mjs'), 'utf8');
  // Changing the builder also changes what each register entry means.
  const start = src.indexOf('function row(');
  assert.ok(start >= 0, 'the row() builder must be findable by name');
  const register = src.indexOf('export const DEFERRED_READS', start);
  assert.ok(register > start, 'the register export must follow row()');
  const end = src.indexOf(']);', register);
  assert.ok(end > register, 'the register export must close with `]);`');
  assert.equal(createHash('sha256').update(src.slice(start, end + 3)).digest('hex'), REGISTER_SHA256);
  // CADENCE-CENSUS: deferred-reads-register | asserts: the register is exactly 26 rows, byte-identical to the export's own source
  assert.equal(DEFERRED_READS.length, 26);
});

const CONTRACT = 'skills/cad-executor-contract/SKILL.md';
const REFERENCE = 'references/git-guard.md';

function contractRoot(t, item) {
  const root = emptyRoot(t);
  copyReal(root, CONTRACT, (text) => item
    ? text.replace(new RegExp(`^${item}\\. .*`, 'm'), `$&\n${readSentence(REFERENCE)}`)
    : text);
  return root;
}

/** A register row anchored inside the contract skill. */
const contractRow = (anchors) => ({
  skill: 'cad-executor-contract',
  reference: REFERENCE,
  anchors,
  read_paragraphs: anchors.length,
});

test('a contract skill anchor is clean while its Read sentence stands', (t) => {
  // Verify that the read landed in the fixture.
  const root = contractRoot(t, 3);
  const text = readFileSync(join(root, ...CONTRACT.split('/')), 'utf8');
  assert.ok(text.includes(readSentence(REFERENCE)), 'fixture must carry the inserted sentence');
  assert.deepEqual(deferredReadIssues(root, [contractRow(['each_task(3)'])]), []);
});

test('deleting that one sentence reports exactly one deferred-read-unread', (t) => {
  const root = contractRoot(t);
  const issues = deferredReadIssues(root, [contractRow(['each_task(3)'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.equal(issues[0].file, CONTRACT);
  assert.match(issues[0].detail, /each_task\(3\)/);
  assert.match(issues[0].detail, /references\/git-guard\.md/);
});

test('the sentence in the WRONG step of the contract does not answer for step 3', (t) => {
  const root = contractRoot(t, 4);
  assert.deepEqual(deferredReadIssues(root, [contractRow(['each_task(4)'])]), []);
  const issues = deferredReadIssues(root, [contractRow(['each_task(3)'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
});

/** A row anchored in a workflow file rather than in its own SKILL.md. */
const workflowRow = {
  skill: 'cad-executor-contract',
  reference: REFERENCE,
  anchors: ['branch'],
  read_paragraphs: 1,
  file: 'cadence-core/workflows/build.md',
};

test('file: an absent PARENT directory is a partial fixture and reports nothing', (t) => {
  const root = emptyRoot(t);
  copyReal(root, CONTRACT);
  assert.deepEqual(deferredReadIssues(root, [workflowRow]), []);
});

test('file: a present parent with the file absent is one deferred-read-missing-file', (t) => {
  const root = emptyRoot(t);
  copyReal(root, CONTRACT);
  mkdirSync(join(root, 'cadence-core', 'workflows'), { recursive: true });
  const issues = deferredReadIssues(root, [workflowRow]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.missingFile]);
  assert.equal(issues[0].file, 'cadence-core/workflows/build.md');
  assert.match(issues[0].detail, /cad-executor-contract/);
  assert.match(issues[0].detail, /references\/git-guard\.md/);
});

test('grammar: every shipped row\'s Read line still carries that row\'s anchor', () => {
  for (const row of DEFERRED_READS) {
    const rel = row.file || `skills/${row.skill}/SKILL.md`;
    const text = readFileSync(join(REPO, ...rel.split('/')), 'utf8');
    const labelOf = regionLabels(text);
    const full = `\${CLAUDE_PLUGIN_ROOT}/cadence-core/${row.reference}`;
    const found = text.split('\n')
      .map((line, i) => (line.includes(full) ? labelOf(i) : null))
      .filter((l) => l !== null)
      .sort();
    assert.deepEqual(found, [...row.anchors].sort(),
      `${rel} / ${row.reference}: every line naming the path must sit in one of the row's anchored regions`);
  }
});

const BUILD_WF = 'cadence-core/workflows/build.md';
const BUILD_OPEN = '<step name="one-at-a-time">';
const BUILD_ITEM_2 = '\n2. ';

function buildRoot(t, where) {
  const root = emptyRoot(t);
  copyReal(root, 'skills/cad-next/SKILL.md');
  copyReal(root, BUILD_WF, (t) => {
    if (where === 'body') {
      return t.replace(BUILD_OPEN, `${BUILD_OPEN}\n${readSentence(REFERENCE)}`);
    }
    if (where === 'item1') {
      return t.replace(BUILD_ITEM_2, `\n${readSentence(REFERENCE)}${BUILD_ITEM_2}`);
    }
    return t;
  });
  return root;
}

/** A register row anchored in `workflows/build.md`. */
const buildRow = (anchors) => ({
  skill: 'cad-next',
  reference: REFERENCE,
  anchors,
  read_paragraphs: anchors.length,
  file: BUILD_WF,
});

test('a <step name="..."> anchor is clean while its Read sentence stands', (t) => {
  const root = buildRoot(t, 'body');
  const text = readFileSync(join(root, ...BUILD_WF.split('/')), 'utf8');
  assert.ok(text.includes(readSentence(REFERENCE)), 'fixture must carry the inserted sentence');
  assert.deepEqual(deferredReadIssues(root, [buildRow(['one-at-a-time'])]), []);
});

test('deleting that sentence reports exactly one deferred-read-unread', (t) => {
  const issues = deferredReadIssues(buildRoot(t, 'none'), [buildRow(['one-at-a-time'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.equal(issues[0].file, BUILD_WF);
  assert.match(issues[0].detail, /one-at-a-time/);
});

test('a Read in item 1 of a named step does not satisfy item 3 of the same step', (t) => {
  // A numbered item belongs to its enclosing step.
  const root = buildRoot(t, 'item1');
  const issues = deferredReadIssues(root, [buildRow(['one-at-a-time(3)'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.match(issues[0].detail, /one-at-a-time\(3\)/);
  // The read must still satisfy the item it moved to.
  assert.deepEqual(deferredReadIssues(root, [buildRow(['one-at-a-time(1)'])]), []);
});

test('the named step is not a PREFIX match for its own numbered items', (t) => {
  const issues = deferredReadIssues(buildRoot(t, 'item1'), [buildRow(['one-at-a-time'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
});

test('a <step name="..."> with NO <process> wrapper is still a region', (t) => {
  const wf = 'cadence-core/workflows/build-wave.md';
  const row = (anchors) => ({
    skill: 'cad-next', reference: REFERENCE, anchors, read_paragraphs: 1, file: wf,
  });
  const mk = (withRead) => {
    const root = emptyRoot(t);
    copyReal(root, 'skills/cad-next/SKILL.md');
    copyReal(root, wf, (t) => (withRead
      ? t.replace('<step name="suite">', `<step name="suite">\n${readSentence(REFERENCE)}`)
      : t));
    return root;
  };
  assert.deepEqual(deferredReadIssues(mk(true), [row(['suite'])]), []);
  const issues = deferredReadIssues(mk(false), [row(['suite'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.match(issues[0].detail, /suite/);
  // A sibling step is a different region, not a looser one.
  assert.deepEqual(deferredReadIssues(mk(true), [row(['handed-back'])]).map((i) => i.kind),
    [CODES.unread]);
});

const CONFIG_WF = 'cadence-core/workflows/config.md';
const WALK_STEP_3 = '\n3. ';
const WALK_STEP_2 = '\n2. ';
const DIRECT_SET = '## Direct set\n';
const WALK_ANCHOR = 'The walk/2';

function configRoot(t, where) {
  const root = emptyRoot(t);
  copyReal(root, 'skills/cad-config/SKILL.md');
  copyReal(root, CONFIG_WF, (t) => {
    const s = readSentence(REFERENCE);
    if (where === 'step2') return t.replace(WALK_STEP_3, `\n${s}${WALK_STEP_3}`);
    if (where === 'step1') return t.replace(WALK_STEP_2, `\n${s}${WALK_STEP_2}`);
    if (where === 'direct') return t.replace(DIRECT_SET, `${DIRECT_SET}\n${s}\n`);
    return t;
  });
  return root;
}

/** A register row anchored in `workflows/config.md`. */
const configRow = (anchors) => ({
  skill: 'cad-config',
  reference: REFERENCE,
  anchors,
  read_paragraphs: anchors.length,
  file: CONFIG_WF,
});

test('a heading-scoped walk step is clean while its Read sentence stands', (t) => {
  const root = configRoot(t, 'step2');
  const text = readFileSync(join(root, ...CONFIG_WF.split('/')), 'utf8');
  assert.ok(text.includes(readSentence(REFERENCE)), 'fixture must carry the inserted sentence');
  assert.deepEqual(deferredReadIssues(root, [configRow([WALK_ANCHOR])]), []);
});

test('deleting it reports exactly one deferred-read-unread naming the walk step', (t) => {
  const issues = deferredReadIssues(configRoot(t, 'none'), [configRow([WALK_ANCHOR])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.equal(issues[0].file, CONFIG_WF);
  assert.match(issues[0].detail, /The walk\/2/);
});

test('the same sentence in walk step 1 does not answer for walk step 2', (t) => {
  const root = configRoot(t, 'step1');
  assert.deepEqual(deferredReadIssues(root, [configRow([WALK_ANCHOR])]).map((i) => i.kind),
    [CODES.unread]);
  // ... and it really did land in step 1, so the falsifier is about the region.
  assert.deepEqual(
    deferredReadIssues(root, [configRow(['The walk/1'])]), []);
});

test('the same sentence under another `##` heading does not answer either', (t) => {
  const root = configRoot(t, 'direct');
  assert.deepEqual(deferredReadIssues(root, [configRow([WALK_ANCHOR])]).map((i) => i.kind),
    [CODES.unread]);
  assert.deepEqual(deferredReadIssues(root, [configRow(['Direct set'])]), []);
});

test('grammar: a heading path truncates, and a new heading ends the old numbering', () => {
  const labelOf = regionLabels([
    '# Title',                 // 0 - H1, ignored
    '## Alpha',                // 1
    'under alpha',             // 2
    '### Beta',                // 3
    '1. first',                // 4
    'still first',             // 5
    '## Gamma',                // 6 - replaces the whole path
    'under gamma',             // 7
  ].join('\n'));
  assert.equal(labelOf(0), null, 'an H1 is the document title, never a path segment');
  assert.equal(labelOf(2), 'Alpha');
  assert.equal(labelOf(4), 'Alpha/Beta/1');
  assert.equal(labelOf(5), 'Alpha/Beta/1');
  assert.equal(labelOf(7), 'Gamma', 'a level-2 replaces the path and clears the item');
});

test('grammar: a heading INSIDE an open block does not compete with the frame', () => {
  const labelOf = regionLabels([
    '## Alpha',        // 0
    '<process>',       // 1
    '## Beta',         // 2 - inside a block: ignored entirely
    '3. third',        // 3
    '</process>',      // 4
    'after',           // 5
  ].join('\n'));
  assert.equal(labelOf(3), '3', 'block frames win over headings');
  assert.equal(labelOf(5), 'Alpha', 'and the in-block heading never touched the path');
});

// A plain tag block takes its name as its anchor.

test('a Read inside <before_you_start> is anchorable at `before_you_start`', (t) => {
  const root = emptyRoot(t);
  copyReal(root, CONTRACT, (t) =>
    t.replace('<before_you_start>', `<before_you_start>\n${readSentence(REFERENCE)}`));
  assert.deepEqual(deferredReadIssues(root, [contractRow(['before_you_start'])]), []);
});

test('deleting it reports one deferred-read-unread naming before_you_start', (t) => {
  const root = emptyRoot(t);
  copyReal(root, CONTRACT);
  const issues = deferredReadIssues(root, [contractRow(['before_you_start'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.match(issues[0].detail, /before_you_start/);
});

test('label EXACTNESS, not null-ness, is what blocks a relocation', (t) => {
  const root = emptyRoot(t);
  copyReal(root, CONTRACT, (t) =>
    t.replace('<limits>', `<limits>\n${readSentence(REFERENCE)}`));
  const issues = deferredReadIssues(root, [contractRow(['before_you_start'])]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  // The read must still satisfy the block it moved to.
  assert.deepEqual(deferredReadIssues(root, [contractRow(['limits'])]), []);
});

test('grammar: a nested close does not switch the enclosing frame off', () => {
  const text = readFileSync(join(REPO, ...BUILD_WF.split('/')), 'utf8');
  const labelOf = regionLabels(text);
  const labels = new Set(text.split('\n').map((_, i) => labelOf(i)));
  for (const name of ['branch', 'wave', 'side-by-side', 'one-at-a-time', 'report']) {
    assert.ok(labels.has(name), `${name} must be a labelled region`);
  }
  assert.ok(labels.has('one-at-a-time(3)'), 'nested items take nested labels');
  assert.ok(!labels.has('3'), 'a nested item must never take a bare number');
});

test('grammar: a numbered item with an EMPTY frame stack stays regionless', () => {
  // Bare numbers must not collide with numbered steps in a process.
  const labelOf = regionLabels('preamble\n\n1. A step with no block around it.\n');
  assert.equal(labelOf(2), null);
  // Inside `<process>` the same line is the bare label the shipped rows use.
  const inProcess = regionLabels('<process>\n1. A step.\n   **(a)** Left.\n   **(b)** Right.\n</process>\n');
  assert.equal(inProcess(1), '1');
  assert.equal(inProcess(2), '1(a)');
  assert.equal(inProcess(3), '1(b)');
});

/** The shipped register row for a `{skill, reference}` pair. */
function shippedRow(skill, reference) {
  const row = DEFERRED_READS.find((r) => r.skill === skill && r.reference === reference);
  assert.ok(row, `no shipped register row for ${skill} / ${reference}`);
  return row;
}

/**
 * `text` with the one sentence naming `full` removed, sentence-split exactly as
 * the rule splits, separators preserved so the rest of the file is untouched.
 * Asserts it removed exactly one: zero means the fixture no-op'd, more than one
 * means the deletion is not the single-sentence falsifier it claims to be.
 */
function stripReadSentence(text, full) {
  const parts = text.split(/((?<=[.!?])\s+)/);
  const kept = [];
  let removed = 0;
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i].includes(full)) { removed += 1; continue; }
    kept.push(parts[i], parts[i + 1] ?? '');
  }
  assert.equal(removed, 1, `expected exactly one sentence naming ${full}`);
  return kept.join('');
}

/** The real surfaces a shipped row needs, with its Read sentence kept or cut. */
function rowRoot(t, row, { withRead }) {
  const root = emptyRoot(t);
  const skillRel = `skills/${row.skill}/SKILL.md`;
  const rel = row.file || skillRel;
  const full = `\${CLAUDE_PLUGIN_ROOT}/cadence-core/${row.reference}`;
  const edit = (t) => (withRead ? t : stripReadSentence(t, full));
  if (rel !== skillRel) copyReal(root, skillRel);
  copyReal(root, rel, edit);
  return root;
}

/**
 * Both halves of one promoted row's falsifier: the real tree is clean, and the
 * same tree minus that one sentence is exactly one `deferred-read-unread`.
 */
function assertPromotedRow(t, skill, reference, anchor) {
  const row = shippedRow(skill, reference);
  const rel = row.file || `skills/${row.skill}/SKILL.md`;
  assert.deepEqual(deferredReadIssues(rowRoot(t, row, { withRead: true }), [row]), [],
    `${rel} must satisfy ${reference} as shipped`);
  const issues = deferredReadIssues(rowRoot(t, row, { withRead: false }), [row]);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.unread]);
  assert.equal(issues[0].file, rel);
  assert.match(issues[0].detail, new RegExp(anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}

test('cad-debug / references/recall.md is unread without its one sentence', (t) => {
  assertPromotedRow(t, 'cad-debug', 'references/recall.md', 'Finding the cause/1');
});

test('cad-executor-contract / references/worktree-executor.md is unread without its one sentence', (t) => {
  // A contract reads the reference in its own skill file.
  assertPromotedRow(t, 'cad-executor-contract', 'references/worktree-executor.md', 'before_you_start');
});

test('file: still-eager watches the SKILL.md even when the anchor is a workflow', (t) => {
  // Eager includes live in the skill even when the read belongs to a workflow.
  const root = emptyRoot(t);
  copyReal(root, CONTRACT, (t) =>
    `@\${CLAUDE_PLUGIN_ROOT}/cadence-core/${REFERENCE}\n${t}`);
  mkdirSync(join(root, 'cadence-core', 'workflows'), { recursive: true });
  copyReal(root, 'cadence-core/workflows/build.md');
  const kinds = deferredReadIssues(root, [workflowRow]).map((i) => i.kind);
  assert.ok(kinds.includes(CODES.stillEager), JSON.stringify(kinds));
  assert.equal(deferredReadIssues(root, [workflowRow])
    .find((i) => i.kind === CODES.stillEager).file, CONTRACT);
});
