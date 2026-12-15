import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, scratch as temp, startedAgile, writeSprint } from './planning.test.mjs';
import { agileDir, backlogFile, rulesFile } from '../cadence-core/bin/lib/agile-paths.mjs';

const planText = ({ files = ['another.mjs'], tasks = '### Task 1: Do it\n\n- **Files:** src/a.mjs\n- **Action:** Make `x` true: with a colon.\n- **Verify:** run it\n', notes = 'NOTES-ONLY-TEXT' } = {}) => `---
files:
${files.map((f) => `  - ${f}\n`).join('')}---

# ST-1: Name

## Goal

GOAL-SENTENCE

## Must be true when done

- truth one
- truth two

## Context

- Locked: S-02.

${tasks === null ? '' : `## Tasks\n\n${tasks}\n`}## Notes

${notes}
`;

const decision = (id, title, text) => ({ id, title, text, kind: 'decision' });
const decisions = [
  decision('S-01', 'shared files', 'Count every declared file.'),
  decision('S-06', 'choose_path', 'Build the stories in order.'),
  decision('S-10', 'budget', 'The ceiling is held by the seam.'),
  decision('S-11', 'unnamed', 'No task names this one.'),
];

function project(t, plan = planText(), spine = null) {
  const dir = startedAgile('cad-brief-', t);
  const files = ['src/a.mjs', 'tests/a.test.mjs'];
  writeSprint(dir, [{ plan, files, item: spine ? 'BL-1' : '' }]);
  if (spine) {
    const item = { id: 'BL-1', name: 'Feature', epic: '', done_when: ['It works'], spine_decisions: spine };
    writeFileSync(backlogFile(agileDir(dir)), JSON.stringify({ order: [], items: [item] }));
  }
  return { dir, root: dirname(dir), pdir: join(agileDir(dir), 'stories') };
}

const brief = (dir, args = []) =>
  agileCli(dir, 'story', 'brief', '--id', 'ST-1', '--sprint', '1', '--role', 'executor', ...args);
const scratch = (t) => temp('cad-brief-out-', t);
const listing = (d) => readdirSync(d).sort();

test('brief: the same inputs give the same bytes into two directories', (t) => {
  const { dir } = project(t);
  const a = scratch(t);
  const b = scratch(t);
  const ra = brief(dir, ['--out-dir', a]);
  const rb = brief(dir, ['--out-dir', b]);
  assert.equal(ra.ok, true, JSON.stringify(ra));
  assert.equal(rb.ok, true, JSON.stringify(rb));
  const fa = readFileSync(ra.path);
  assert.deepEqual(fa, readFileSync(rb.path));
  assert.equal(ra.bytes, fa.length);
});

test('brief: the lease and the four plan sections appear whole, and Notes does not', (t) => {
  const text = planText();
  const { dir } = project(t, text);
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  const got = readFileSync(r.path, 'utf8');
  assert.ok(got.includes('files:\n  - src/a.mjs\n  - tests/a.test.mjs'), 'the story record supplies the lease');
  for (const h of ['## Goal', '## Must be true when done', '## Context', '## Tasks']) {
    const section = text.slice(text.indexOf(h)).split(/\n(?=## )/)[0].trimEnd();
    assert.ok(got.includes(section), `${h} appears word for word`);
  }
  assert.ok(got.startsWith('# ST-1: Name\n'));
  assert.ok(!got.includes('NOTES-ONLY-TEXT'));
  assert.ok(!got.includes('## Notes'));
});

test('brief: the standing rules bind the build without their record metadata', (t) => {
  const { dir } = project(t);
  const rule = { text: 'Use the shared parser.', sprint: 2, lesson: 1, repeats: { sprint: 1, lesson: 1 }, commit: 'a'.repeat(40) };
  writeFileSync(rulesFile(agileDir(dir)), JSON.stringify({ rules: [rule] }));
  const got = readFileSync(brief(dir, ['--out-dir', scratch(t)]).path, 'utf8');
  assert.match(got, /## Standing rules[\s\S]*bind the build/);
  assert.ok(got.includes('- ' + rule.text));
  assert.ok(!got.includes(rule.commit));
});

test('brief: the head names the plan by its repository path', (t) => {
  const { dir } = project(t);
  const out = scratch(t);
  const got = readFileSync(brief(dir, ['--out-dir', out]).path, 'utf8');
  assert.ok(got.includes('`.planning/agile/stories/ST-1.json`'));
  assert.ok(!got.includes(dir), 'no absolute path in the brief');
});

test('brief: the head tells the executor that reading the brief covers the plan file', (t) => {
  const { dir } = project(t);
  const out = scratch(t);
  const got = readFileSync(brief(dir, ['--out-dir', out]).path, 'utf8');
  assert.ok(got.includes('Where it says to read that file, reading this brief covers it'));
});

test('brief: a story with no standing rules composes without a rules section', (t) => {
  const { dir } = project(t);
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!readFileSync(r.path, 'utf8').includes('## Standing rules'));
});

test('brief: a plan with no files: key keeps the story lease', (t) => {
  const { dir } = project(t, planText().replace(/files:\n(  - .*\n)+/, ''));
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(readFileSync(r.path, 'utf8').includes("The story's lease"));
});

test('brief: with no --out-dir nothing is written and the answer is a byte count', (t) => {
  const { dir, pdir } = project(t);
  const before = listing(pdir);
  const r = brief(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(typeof r.bytes, 'number');
  assert.ok(r.bytes > 0);
  assert.equal(r.path, undefined);
  assert.deepEqual(listing(pdir), before);
});

test('brief: the envelope holds no sentence from the tasks', (t) => {
  const { dir } = project(t);
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  const line = JSON.stringify(r);
  assert.ok(!line.includes('Make `x` true'));
  assert.ok(!line.includes('GOAL-SENTENCE'));
  assert.ok(line.length < 400, line);
});

test('brief: an --out-dir that is not a directory is refused and nothing is written', (t) => {
  const { dir, pdir } = project(t);
  const gone = join(scratch(t), 'missing');
  const r = brief(dir, ['--out-dir', gone]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad-dir');
  assert.deepEqual(listing(pdir), ['ST-1.json']);
});

test('brief: --main-root makes the head name the story by its absolute path, and the bytes repeat', (t) => {
  const { root, dir } = project(t);
  const a = scratch(t);
  const b = scratch(t);
  const args = (o) => ['--main-root', root, '--out-dir', o];
  const ra = brief(dir, args(a));
  const rb = brief(dir, args(b));
  assert.equal(ra.ok, true, JSON.stringify(ra));
  const got = readFileSync(ra.path, 'utf8');
  assert.deepEqual(Buffer.from(got), readFileSync(rb.path));
  const head = got.split('\n').slice(0, 6).join('\n');
  assert.ok(head.includes(root + '/.planning/agile/stories/ST-1.json'));
  assert.ok(!head.replaceAll(`${root}/.planning/`, '').includes('.planning/'), 'no relative .planning/ path in the head');
});

test('brief: without --main-root the head keeps its relative paths', (t) => {
  const { dir } = project(t);
  const got = readFileSync(brief(dir, ['--out-dir', scratch(t)]).path, 'utf8');
  assert.ok(got.includes('stands in for `.planning/agile/stories/ST-1.json`'));
});

test('brief: a --main-root that is not a directory is refused and nothing is written', (t) => {
  const { dir, pdir } = project(t);
  const out = scratch(t);
  const r = brief(dir, ['--main-root', join(scratch(t), 'missing'), '--out-dir', out]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad-dir');
  assert.deepEqual(listing(out), []);
  assert.deepEqual(listing(pdir), ['ST-1.json']);
});

test('brief: a missing plan and a plan without Tasks are refused by name', (t) => {
  const none = brief(project(t, '').dir);
  assert.equal(none.ok, false);
  assert.match(none.detail, /ST-1 has no plan/);
  const bare = brief(project(t, planText({ tasks: null })).dir);
  assert.equal(bare.ok, false);
  assert.match(bare.detail, /ST-1.*no ## Tasks/);
});

test('brief: the sprint and story must both be named and the story ID must be valid', (t) => {
  const { dir } = project(t);
  const call = (...args) => agileCli(dir, 'story', 'brief', '--role', 'executor', ...args);
  assert.equal(call('--id', 'ST-1').reason, 'missing-flag');
  assert.equal(call('--sprint', '1').reason, 'missing-flag');
  assert.equal(call('--id', 'x', '--sprint', '1').reason, 'bad-id');
});

const withDecisions = (...fields) => planText({
  tasks: fields.map((f, i) => `### Task ${i + 1}: T${i + 1}\n\n${f}- **Action:** a\n- **Verify:** v\n`).join('\n'),
});
const field = (value) => `- **Decisions:** ${value}\n`;

const make = (t, plan, spine = decisions) => project(t, plan, spine);
const compose = (t, dir) => {
  const out = scratch(t);
  return { out, r: brief(dir, ['--out-dir', out]) };
};

test('brief decisions: a named id gives its line whole and once, and an unnamed line is absent', (t) => {
  const { dir } = make(t, withDecisions(field('S-01, S-10'), field('S-10')));
  const { r } = compose(t, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = readFileSync(r.path, 'utf8');
  const d01 = '- S-01 (shared files): Count every declared file.';
  const d10 = '- S-10 (budget): The ceiling is held by the seam.';
  assert.ok(got.includes(`${d01}\n${d10}\n`), 'both lines whole, in the order first named');
  assert.equal(got.split(d10).length - 1, 1, 'S-10 once though two tasks name it');
  assert.ok(!got.includes('S-11 (unnamed)'));
});

test('brief decisions: a missing id is refused naming plan, task and id, and nothing is written', (t) => {
  const { dir } = make(t, withDecisions(field('S-01'), field('S-99')));
  const { out, r } = compose(t, dir);
  assert.equal(r.ok, false);
  assert.match(r.detail, /ST-1/);
  assert.match(r.detail, /Task 2/);
  assert.match(r.detail, /S-99/);
  assert.deepEqual(listing(out), []);
});

test('brief decisions: every bad entry across tasks is named in one answer', (t) => {
  const { dir } = make(t, withDecisions(field('S-98'), field('S-01'), field('S-99')));
  const { r } = compose(t, dir);
  assert.equal(r.ok, false);
  assert.match(r.detail, /Task 1 names S-98/);
  assert.match(r.detail, /Task 3 names S-99/);
  assert.doesNotMatch(r.detail, /Task 2/);
});

test('brief decisions: ids compare whole, so S-1 never finds S-10', (t) => {
  const { dir } = make(t, withDecisions(field('S-1')));
  const { r } = compose(t, dir);
  assert.equal(r.ok, false);
  assert.match(r.detail, /S-1,/);
});

test('brief decisions: an entry that is not an id refuses the brief', (t) => {
  const { dir } = make(t, withDecisions(field('see S-01')));
  const { r } = compose(t, dir);
  assert.equal(r.ok, false);
  assert.match(r.detail, /see S-01.*not in the spine decisions of BL-1/);
});

test('brief decisions: a value wrapped onto a second line keeps every id', (t) => {
  const { dir } = make(t, withDecisions('- **Decisions:** S-01,\n  S-06, S-10\n'));
  const { r } = compose(t, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = readFileSync(r.path, 'utf8');
  for (const id of ['- S-01 (shared', '- S-06 (choose_path)', '- S-10 (budget)']) assert.ok(got.includes(id), id);
});

test('brief decisions: wrapped text and nested bullets are included whole', (t) => {
  const { dir } = make(t, withDecisions(field('S-02, S-03')), [
    decision('S-02', 'wrapped', "the first line ends mid-sentence and\n  the sentence finishes here, with John's ruling."),
    decision('S-03', 'nested', 'requires:\n  - the first requirement\n    - a sub-point of it\n\n  - the second requirement, after a blank line inside the decision'),
    decision('S-04', 'plain', 'Unrelated.'),
  ]);
  const { r } = compose(t, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = readFileSync(r.path, 'utf8');
  const wrapped = '- S-02 (wrapped): the first line ends mid-sentence and\n  the sentence finishes here, with John\'s ruling.';
  const nested = '- S-03 (nested): requires:\n  - the first requirement\n    - a sub-point of it\n\n  - the second requirement, after a blank line inside the decision';
  assert.ok(got.includes(`## Decisions the tasks name\n\n${wrapped}\n${nested}\n`), 'both whole, trailing blank dropped');
  assert.ok(!got.includes('S-04 (plain)'));
});

test('brief decisions: a suffixed ID cannot stand in for a bare ID', (t) => {
  const draft = decision('S-10a', 'draft', 'WRONG');
  const plan = withDecisions(field('S-10'));
  const { dir } = make(t, plan, [draft, decision('S-10', 'budget', 'RIGHT')]);
  const { r } = compose(t, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = readFileSync(r.path, 'utf8');
  assert.ok(got.includes('- S-10 (budget): RIGHT'));
  assert.ok(!got.includes('WRONG'));
  const only = make(t, plan, [draft]);
  assert.equal(compose(t, only.dir).r.ok, false);
});

test('brief decisions: an empty value refuses nothing and does not take in the next field', (t) => {
  const { dir } = make(t, withDecisions('- **Decisions:**\n'));
  const { r } = compose(t, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = readFileSync(r.path, 'utf8');
  assert.ok(!got.includes('## Decisions the tasks name'));
});

test('brief decisions: with no backlog item a named id is refused', (t) => {
  const { dir } = project(t, withDecisions(field('S-01')));
  const { r } = compose(t, dir);
  assert.equal(r.ok, false);
  assert.match(r.detail, /S-01/);
});

const CEILING = 32 * 1024;
const padded = (pad) => planText({ tasks: `### Task 1: Pad\n\n- **Action:** ${pad}\n- **Verify:** v\n` });
const sizeWith = (t, pad) => {
  const { dir } = project(t, padded(pad));
  return brief(dir).bytes;
};

test('brief ceiling: a plan whose parts pad past it is refused naming the plan and both numbers', (t) => {
  const { dir } = project(t, padded('x'.repeat(CEILING)));
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  assert.equal(r.ok, false);
  assert.match(r.detail, /ST-1/);
  assert.match(r.detail, new RegExp(`\\b${CEILING}\\b`));
  assert.match(r.detail, /brief is (\d+) bytes/);
  assert.ok(Number(/brief is (\d+) bytes/.exec(r.detail)[1]) > CEILING);
  assert.match(r.hint, /shorten/);
  assert.deepEqual(listing(out), []);
});

test('brief ceiling: a brief exactly at it passes and its file is that size, one byte over is refused', (t) => {
  const base = sizeWith(t, '');
  const { dir } = project(t, padded('x'.repeat(CEILING - base)));
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.bytes, CEILING);
  assert.equal(readFileSync(r.path).length, CEILING);
  const over = project(t, padded('x'.repeat(CEILING - base + 1)));
  assert.equal(brief(over.dir).ok, false);
});

test('brief ceiling: multi-byte text counts in bytes', (t) => {
  // 12,000 characters of 3-byte text: under the ceiling by characters, over it by bytes
  const { dir } = project(t, padded('€'.repeat(12000)));
  const r = brief(dir);
  assert.equal(r.ok, false);
  assert.match(r.detail, /ST-1/);
});

test('brief: a blank line before the opening --- still gives the lease', (t) => {
  const { dir } = project(t, `\n${planText()}`);
  const out = scratch(t);
  const r = brief(dir, ['--out-dir', out]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = readFileSync(r.path, 'utf8');
  assert.ok(got.includes("The story's lease"), 'the lease section is kept');
  assert.ok(got.includes('files:\n  - src/a.mjs\n  - tests/a.test.mjs'), 'the story record supplies the lease');
});
