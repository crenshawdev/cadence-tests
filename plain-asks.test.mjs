// Check the wording of fixed questions and the option labels quoted in the guide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { internalTermIn } from '../cadence-core/bin/lib/plain-words.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// The terms list is plain-words.mjs's. The dotted-key matcher there is private, so this is the same pattern: a
// lowercase name.name identifier, with "e.g." and "i.e." read as prose.
const DOTTED_RE = /\b[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+/g;
const dottedKeyIn = (s) => [...s.matchAll(DOTTED_RE)].map((m) => m[0]).find((d) => d !== 'e.g' && d !== 'i.e') ?? null;

const HEADER_MAX = 12;
const HEADER_LINE = /^\s*- header:\s*"([^"]*)"/;
const QUESTION_LINE = /^\s*- question:\s*"(.*)$/;
const OPTIONS_LINE = /^\s*- options:\s*(.*)$/;
const OPTION_LINE = /^\s*(?:\d+\.|-)\s+"/;

/** One option's text: its quoted label (cut at the first " - ") and its description (inside the quotes or after them). */
function optionOf(segment, line) {
  const m = /^\s*(?:(?:\d+\.|-)\s+)?"([^"]*)"(.*)$/.exec(segment);
  if (m === null) return null;
  const [label, ...inside] = m[1].split(' - ');
  const after = m[2].trim().replace(/^-\s+/, '');
  // Instructions after a complete quoted choice are for the agent.
  const description = (inside.join(' - ') || after).trim();
  return { line, text: inside.length ? m[1] : segment.trim(), label: label.trim(), description };
}

/**
 * Every ask in a file's text, and what the extractor could not read.
 * @returns {{asks: Array<{line: number, header: string, question: string, questionLine: number, options: any[]}>, problems: string[]}}
 */
export function asksIn(text, freeText = []) {
  const lines = text.split('\n');
  const asks = [];
  const problems = [];
  for (let i = 0; i < lines.length; i++) {
    const h = HEADER_LINE.exec(lines[i]);
    if (h === null) continue;
    const ask = { line: i + 1, header: h[1], question: '', questionLine: 0, options: [] };
    let j = i + 1;
    const q = QUESTION_LINE.exec(lines[j] ?? '');
    if (q === null) {
      problems.push(`line ${i + 1}: the header has no question line under it`);
      continue;
    }
    ask.questionLine = j + 1;
    const parts = [q[1]];
    while (!parts[parts.length - 1].trimEnd().endsWith('"') && j + 1 < lines.length && !OPTIONS_LINE.test(lines[j + 1])) {
      j++;
      parts.push(lines[j].trim());
    }
    const joined = parts.map((p) => p.trim()).join(' ');
    if (!joined.endsWith('"')) {
      problems.push(`line ${i + 1}: the question never closes its quote`);
      continue;
    }
    ask.question = joined.slice(0, -1);
    j++;
    const o = OPTIONS_LINE.exec(lines[j] ?? '');
    if (o === null && freeText.includes(ask.header)) {
      ask.freeText = true;
      asks.push(ask);
      continue;
    }
    if (o === null) {
      problems.push(`line ${i + 1}: the question has no options line under it`);
      continue;
    }
    const raw = [];
    if (/^none\b/i.test(o[1].trim())) {
      // an ask whose answer is the person's own words: no set of options, and the line still gets its checks
      ask.freeText = true;
      ask.options.push({ line: j + 1, text: o[1].trim(), label: '', description: '' });
    } else if (o[1].trim() !== '') {
      for (const seg of o[1].split(/\s+\/\s+(?=")/)) raw.push([seg, j + 1]);
    } else {
      while (j + 1 < lines.length && OPTION_LINE.test(lines[j + 1])) {
        j++;
        raw.push([lines[j], j + 1]);
      }
    }
    for (const [seg, n] of raw) {
      const opt = optionOf(seg, n);
      if (opt === null) problems.push(`line ${n}: an option is not a quoted label`);
      else ask.options.push(opt);
    }
    if (ask.options.length === 0) problems.push(`line ${i + 1}: the ask lists no options`);
    asks.push(ask);
  }
  return { asks, problems };
}

/** Each rule one ask breaks, as `line N: rule in "text"` strings. */
export function breaksIn(ask) {
  const out = [];
  const check = (line, text) => {
    if (text.includes('`')) out.push(`line ${line}: backtick in "${text}"`);
    const key = dottedKeyIn(text);
    if (key !== null) out.push(`line ${line}: dotted key ${key} in "${text}"`);
    const term = internalTermIn(text);
    if (term !== null) out.push(`line ${line}: internal term ${term} in "${text}"`);
  };
  check(ask.line, ask.header);
  if (ask.header.length > HEADER_MAX) out.push(`line ${ask.line}: header "${ask.header}" is over ${HEADER_MAX} characters`);
  check(ask.questionLine, ask.question);
  for (const opt of ask.options) check(opt.line, opt.text);
  return out;
}

const PUBLISH = 'cadence-core/workflows/land-publish.md';
const ASK_FILES = [
  ['cadence-core/workflows/agile-setup.md', 4, ['**forge.**', '**surfaces.**'], ['Repository', 'Instance']],
  ['cadence-core/workflows/build.md', 3],
  ['cadence-core/workflows/task.md', 2],
  ['skills/cad-land/SKILL.md', 1],
  [PUBLISH, 4, null, ['Tag name']],
  ['cadence-core/workflows/land-release.md', 3],
  ['cadence-core/workflows/land-after.md', 1],
  ['cadence-core/references/triage-gate.md', 4],
  ['cadence-core/references/triage-gate-unfixed.md', 2],
  ['cadence-core/references/git-guard.md', 1],
];

const SLASH = [
  '- header: "Pick"',
  '- question: "Which one?"',
  '- options: "First" / "Second - the other" / "Third"',
].join('\n');
const DASHED = [
  '- header: "Ready?"',
  '- question: "Ready to go?"',
  '- options:',
  '  - "Go" - move forward',
  '  - "Wait - not yet"',
].join('\n');
const NUMBERED = [
  '- header: "Size"',
  '- question: "How big?"',
  '- options:',
  '  1. "Small - one plan"',
  '  2. "Big - many plans"',
].join('\n');

test('a block with slash-separated options gives its header, question and every label', () => {
  const { asks, problems } = asksIn(`Some prose.\n\n${SLASH}\n\nMore prose.`);
  assert.deepEqual(problems, []);
  assert.equal(asks.length, 1);
  assert.equal(asks[0].header, 'Pick');
  assert.equal(asks[0].question, 'Which one?');
  assert.deepEqual(asks[0].options.map((o) => o.label), ['First', 'Second', 'Third']);
  assert.equal(asks[0].options[1].description, 'the other');
});

test('dashed and numbered option lists give every label, with the description after the quotes or inside them', () => {
  const dashed = asksIn(DASHED).asks[0];
  assert.deepEqual(dashed.options.map((o) => [o.label, o.description]), [['Go', 'move forward'], ['Wait', 'not yet']]);
  const numbered = asksIn(NUMBERED).asks[0];
  assert.deepEqual(numbered.options.map((o) => [o.label, o.description]), [['Small', 'one plan'], ['Big', 'many plans']]);
});

test('a question wrapped over two lines reads as one, and an indented block reads the same', () => {
  const wrapped = ['- header: "Size"', '- question: "Can one plan deliver all of these,', '  or is this too big?"', '- options: "Yes" / "No"'].join('\n');
  assert.equal(asksIn(wrapped).asks[0].question, 'Can one plan deliver all of these, or is this too big?');
  const indented = SLASH.split('\n').map((l) => `   ${l}`).join('\n');
  const got = asksIn(indented).asks[0];
  assert.equal(got.header, 'Pick');
  assert.equal(got.question, 'Which one?');
  assert.deepEqual(got.options.map((o) => o.label), ['First', 'Second', 'Third']);
});

test('an options line that says none is a free-text ask, and its words are still checked', () => {
  const free = asksIn('- header: "No check"\n- question: "What now?"\n- options: none, the person answers in their own words').asks[0];
  assert.equal(free.freeText, true);
  assert.deepEqual(breaksIn(free), []);
  const dirty = asksIn('- header: "No check"\n- question: "What now?"\n- options: none, set workflow.test_command').asks[0];
  assert.match(breaksIn(dirty).join('\n'), /^line 3: dotted key workflow\.test_command/);
});

test('a block missing its question or its options is a problem, not a skipped ask', () => {
  assert.equal(asksIn('- header: "Pick"\n- options: "A" / "B"').problems.length, 1);
  assert.equal(asksIn('- header: "Pick"\n- question: "Which?"\n\nprose').problems.length, 1);
  assert.equal(asksIn('- header: "Pick"\n- question: "Which?"\n- options:\n\nprose').problems.length, 1);
});

test('a backtick in an option, a dotted key in a question and a listed term in a header are each reported with their line', () => {
  const text = [
    'prose with `ticks` and workflow.test_command outside a block',
    '- header: "Dispatch"',
    '- question: "Set workflow.use_workflows now?"',
    '- options:',
    '  - "`Fast` - quick"',
    '  - "Slow"',
  ].join('\n');
  const { asks, problems } = asksIn(text);
  assert.deepEqual(problems, []);
  const breaks = breaksIn(asks[0]);
  assert.equal(breaks.length, 3, breaks.join('\n'));
  assert.match(breaks[0], /^line 2: internal term Dispatch in "Dispatch"$/);
  assert.match(breaks[1], /^line 3: dotted key workflow\.use_workflows /);
  assert.match(breaks[2], /^line 5: backtick in /);
});

test('a plain ask has no break, and a header over 12 characters does', () => {
  for (const block of [SLASH, DASHED, NUMBERED]) assert.deepEqual(breaksIn(asksIn(block).asks[0]), []);
  const long = asksIn('- header: "A very long header"\n- question: "Fine?"\n- options: "Yes" / "No"').asks[0];
  assert.match(breaksIn(long).join('\n'), /over 12 characters/);
});

for (const [file, count, section, freeText] of ASK_FILES) {
  const where = section ? file + ' forge setup' : file;
  test(`${where} holds ${count} asks and every header, question and option line is plain`, () => {
    let text = read(file);
    if (section) {
      const start = text.indexOf(section[0]);
      const end = text.indexOf(section[1], start);
      assert.ok(start >= 0 && end > start, where);
      text = text.slice(start, end);
    }
    const headerLines = text.split('\n').filter((l) => HEADER_LINE.test(l)).length;
    assert.equal(headerLines, count, `${file} has ${headerLines} header lines, the table says ${count}`);
    const { asks, problems } = asksIn(text, freeText);
    assert.deepEqual(problems, []);
    assert.equal(asks.length, count);
    assert.deepEqual(asks.flatMap(breaksIn), []);
  });
}

// A recommendation could steer the user toward publishing.
const publishAsk = () => asksIn(read(PUBLISH)).asks.find((a) => a.header === 'Publish');

test('no option in the publish ask carries "recommended"', () => {
  const ask = publishAsk();
  assert.ok(ask, 'land-publish.md has no ask headed Publish');
  assert.equal(ask.options.length, 4);
  assert.deepEqual(ask.options.filter((o) => /recommended/i.test(o.text)), []);
});

test('every name in the first column of publish.md\'s choice table is a label of the publish ask', () => {
  const labels = publishAsk().options.map((o) => o.label);
  const lines = read('docs/guide/working/publish.md').split('\n');
  const at = lines.findIndex((l) => /^\|\s*Choice\s*\|/.test(l));
  assert.ok(at >= 0, 'publish.md has no Choice table');
  const names = [];
  for (let i = at + 2; i < lines.length && lines[i].startsWith('|'); i++) names.push(lines[i].split('|')[1].trim());
  assert.equal(names.length, 4);
  assert.deepEqual(names.filter((n) => !labels.includes(n)), []);
});

test('no option in the protected-branch stop carries "recommended"', () => {
  const ask = asksIn(read('cadence-core/references/git-guard.md')).asks[0];
  assert.equal(ask.options.length, 3);
  assert.deepEqual(ask.options.filter((o) => /recommended/i.test(o.text)), []);
});

test('no option in task.md\'s collision ask carries "recommended"', () => {
  const ask = asksIn(read('cadence-core/workflows/task.md')).asks.find((a) => a.header === 'Collision');
  assert.ok(ask, 'task.md has no ask headed Collision');
  assert.equal(ask.options.length, 2);
  assert.deepEqual(ask.options.filter((o) => /recommended/i.test(o.text)), []);
});
