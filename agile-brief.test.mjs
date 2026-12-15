// Zero-dep tests for agile.mjs story brief: what the planner, the executor and the verifier each read for a story, composed from the records alone (D-19, D-05, D-11).
// Run: node --test tests/agile-brief.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, fileTree, payloadFile, startedAgile } from './planning.test.mjs';
import { agileDir, rulesFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

const DONE_WHEN = ['a book is listed', 'every section is done  when its lines hold '];
const DECISION = { id: 'S-01', title: 'stack', kind: 'decision', text: 'plain node, no packages' };
const PLAN = (files = 'other/path.mjs') => `---
files:
  - ${files}
---

# Story plan

## Goal

List the books.

## Must be true when done

- the list shows each book
- an empty shelf shows a note

## Context

Follow the catalog's pattern.

## Tasks

### Task 1: the list

- **Files:** catalog.mjs
- **Decisions:** S-01
- **Verify:** run the list

### Task 2: the note

- **Files:** note.mjs
- **Verify:** run the note

## Notes

Left out of the brief.
`;

/** A project with epic E-01, its item BL-1 cut into ST-1 and ST-2 (ST-2 builds on ST-1), a standalone ST-3, and sprint 1 listing all three. */
function world(t) {
  const dir = startedAgile('cad-sbrief-', t);
  const epic = agileCli(dir, 'epic', 'intake', '--payload', payloadFile(dir, {
    name: 'Lending', outcome: 'A reader can borrow a book',
    items: [{ name: 'Catalog', done_when: DONE_WHEN, outcome: 'the shelf is listed', requirements: ['CAT-01'], spine_decisions: [DECISION] }],
  }));
  assert.equal(epic.ok, true, JSON.stringify(epic));
  const half = (name, builds_on) => ({ delivers: `${name} delivers`, acceptance: [`${name} first line`, `${name} second line`], files: [`${name}.mjs`, 'lib/'], size: 'S', builds_on });
  const cut = agileCli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payloadFile(dir, { stories: [half('one', []), half('two', [1])] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  const alone = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'alone delivers', acceptance: ['alone line'], files: ['alone.mjs'], builds_on: [], size: 'S' }));
  assert.equal(alone.ok, true, JSON.stringify(alone));
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true, id);
  const sprint = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-01', stories: ['ST-1', 'ST-2', 'ST-3'] }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  return dir;
}

/** The call with an output folder made beside the project; `extra` are more flags. The agile folder must not change. */
function brief(dir, id, role, ...extra) {
  const before = fileTree(agileDir(dir));
  const got = agileCli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', role, ...extra);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}
const outDir = (dir) => {
  const out = join(dirname(dir), 'out');
  mkdirSync(out, { recursive: true });
  return out;
};
/** The text the call wrote, after checking the answer names it and its size and carries no text. */
function written(dir, id, role, ...extra) {
  const got = brief(dir, id, role, '--out-dir', outDir(dir), ...extra);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.text, undefined);
  const text = readFileSync(got.path, 'utf8');
  assert.equal(got.bytes, Buffer.byteLength(text));
  return text;
};
const edit = (dir, id, body) => assert.equal(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, body)).ok, true);

test("the story input of a cut story holds what it delivers, its lines, files, builds-on, the item's done-when lines word for word, the epic's outcome and a spine decision", (t) => {
  const dir = world(t);
  const text = written(dir, 'ST-2', 'story');
  for (const want of ['two delivers', '1. two first line', '2. two second line', '- two.mjs', '- lib/', '- ST-1: one delivers', 'Catalog', 'the shelf is listed', 'CAT-01',
    ...DONE_WHEN.map((l) => `- ${l}`), 'A reader can borrow a book', '- S-01 (stack): plain node, no packages']) {
    assert.ok(text.includes(want), `missing ${JSON.stringify(want)} in\n${text}`);
  }
  assert.match(text, /stands in for [^\n]*ST-2\.json[^\n]*sprint\.json[^\n]*backlog\.json[^\n]*E-01/);
});

test('the story input of a standalone story composes and names no item and no epic', (t) => {
  const dir = world(t);
  const text = written(dir, 'ST-3', 'story');
  assert.ok(text.includes('alone delivers') && text.includes('1. alone line') && text.includes('- alone.mjs'));
  assert.doesNotMatch(text, /## The item this story is part of|## Epic|E-01|backlog\.json/);
});

test("the executor's brief holds both tasks, takes its lease from the record, and starts its paths at the main root", (t) => {
  const dir = world(t);
  edit(dir, 'ST-1', { plan: PLAN() });
  const root = join(dirname(dir), 'main');
  mkdirSync(root, { recursive: true });
  const text = written(dir, 'ST-1', 'executor', '--main-root', root);
  assert.ok(text.includes('### Task 1: the list') && text.includes('### Task 2: the note'));
  assert.ok(text.includes('List the books.') && text.includes('- the list shows each book') && text.includes('Follow the catalog'));
  assert.doesNotMatch(text, /Left out of the brief/);
  assert.ok(text.includes('files:\n  - one.mjs\n  - lib/\n'), text);
  assert.match(text, /  - other\/path\.mjs\n  - catalog\.mjs/);
  const head = text.split('\n').find((l) => l.startsWith('This brief stands in for'));
  assert.ok(head.startsWith(`This brief stands in for \`${root}/`), head);
  assert.ok(head.includes('.planning/agile/stories/ST-1.json'), head);
  // the task names a decision of the item, and the brief carries its text
  assert.ok(text.includes('## Decisions the tasks name') && text.includes('- S-01 (stack): plain node, no packages'));
});

test("the executor's brief is refused for an empty plan, a plan with no tasks, a decision the item doesn't hold, one named by a standalone story, and a plan over the ceiling", (t) => {
  const dir = world(t);
  const refuses = (id, why) => {
    const got = brief(dir, id, 'executor', '--out-dir', outDir(dir));
    assert.equal(got.ok, false, why);
    assert.equal(existsSync(join(outDir(dir), `${id}-brief.md`)), false, why);
    return got;
  };
  assert.equal(refuses('ST-1', 'empty plan').reason, 'no-plan');
  edit(dir, 'ST-1', { plan: '# Plan\n\n## Goal\n\nonly a goal\n' });
  assert.match(refuses('ST-1', 'no tasks').detail, /no ## Tasks section/);
  edit(dir, 'ST-1', { plan: PLAN().replace('**Decisions:** S-01', '**Decisions:** S-09') });
  assert.match(refuses('ST-1', 'unknown decision').detail, /names S-09, which is not in the spine decisions of BL-1/);
  edit(dir, 'ST-3', { plan: PLAN() });
  assert.match(refuses('ST-3', 'standalone names one').detail, /names S-01, which is not in/);
  edit(dir, 'ST-1', { plan: PLAN().replace('Follow the catalog', 'x'.repeat(33 * 1024)) });
  assert.match(refuses('ST-1', 'over the ceiling').detail, /over the 32768-byte ceiling/);
});

test("the verifier's input numbers every line in order and holds the ranges, none and two", (t) => {
  const dir = world(t);
  edit(dir, 'ST-1', { plan: PLAN() });
  const none = written(dir, 'ST-1', 'verifier');
  assert.ok(none.includes('1. one first line\n2. one second line'), none);
  assert.ok(none.includes('one delivers') && none.includes('- one.mjs') && none.includes('- the list shows each book'), none);
  assert.doesNotMatch(none, /Left out of the brief|### Task/);
  assert.ok(none.includes('No range is recorded.'));
  const file = storyRecord(agileDir(dir), 'ST-1');
  const range = [{ first: 'a'.repeat(40), last: 'b'.repeat(40) }, { first: 'c'.repeat(40), last: 'd'.repeat(40) }];
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), range }, null, 2)}\n`);
  const shown = agileCli(dir, 'story', 'show', '--id', 'ST-1').record.range;
  assert.deepEqual(shown, range);
  const two = written(dir, 'ST-1', 'verifier');
  assert.ok(two.includes(`1. first ${'a'.repeat(40)}, last ${'b'.repeat(40)}\n2. first ${'c'.repeat(40)}, last ${'d'.repeat(40)}`), two);
});

test('with no folder nothing is written, with one the file is where the answer says, and a folder inside the agile one is refused', (t) => {
  const dir = world(t);
  const bare = brief(dir, 'ST-1', 'story');
  assert.equal(bare.ok, true, JSON.stringify(bare));
  assert.equal(bare.path, undefined);
  assert.ok(bare.bytes > 0);
  const out = outDir(dir);
  const got = brief(dir, 'ST-1', 'story', '--out-dir', out);
  assert.equal(got.path, join(out, 'ST-1-story-input.md'));
  assert.equal(readFileSync(got.path, 'utf8').length > 0, true);
  const inside = brief(dir, 'ST-1', 'story', '--out-dir', agileDir(dir));
  assert.deepEqual([inside.ok, inside.reason], [false, 'out-dir-inside-agile']);
  assert.equal(brief(dir, 'ST-1', 'planner').reason, 'bad-role');
  assert.equal(agileCli(dir, 'story', 'brief', '--id', 'ST-1', '--sprint', '1', '--role', 'story', '--out-dir', join(out, 'nope')).reason, 'bad-dir');
  assert.equal(agileCli(dir, 'story', 'brief', '--id', 'ST-1', '--role', 'story').reason, 'missing-flag');
  assert.equal(agileCli(dir, 'story', 'brief', '--id', 'ST-1', '--sprint', '2', '--role', 'story').reason, 'no-record');
});

const STORY_ROLE_FILES = { story: (id) => `${id}-story-input.md`, executor: (id) => `${id}-brief.md` };
const RULES = ['Name every write the call makes before the call makes it', 'Refuse a record that does not read valid, naming the file'];
/** The rules file as `sprint promote` writes it: each rule its five fields. */
const putRules = (dir, texts = RULES) => writeFileSync(rulesFile(agileDir(dir)), `${JSON.stringify({ rules: texts.map((text, i) => ({ text, sprint: 2, lesson: i + 1, repeats: { sprint: 1, lesson: i + 1 }, commit: 'a'.repeat(40) })) }, null, 2)}\n`);

test("the story input and the executor's brief hold the standing rules in the file's order, the verifier's input holds none, and with no rule each reads as before", (t) => {
  const dir = world(t);
  edit(dir, 'ST-1', { plan: PLAN() });
  const before = Object.fromEntries(['story', 'executor', 'verifier'].map((role) => [role, written(dir, 'ST-1', role)]));
  for (const role of ['story', 'executor', 'verifier']) assert.doesNotMatch(before[role], /Standing rules/);
  putRules(dir);
  for (const [role, binds] of [['story', 'the plan'], ['executor', 'the build']]) {
    const text = written(dir, 'ST-1', role);
    assert.ok(text.includes(`## Standing rules\n\nThese standing rules bind ${binds}: follow each one.\n\n- ${RULES[0]}\n- ${RULES[1]}\n`), text);
  }
  const verifier = written(dir, 'ST-1', 'verifier');
  assert.equal(verifier, before.verifier);
  for (const r of RULES) assert.ok(!verifier.includes(r));
  rmSync(rulesFile(agileDir(dir)));
  for (const role of ['story', 'executor', 'verifier']) assert.equal(written(dir, 'ST-1', role), before[role], role);
  putRules(dir, []);
  for (const role of ['story', 'executor', 'verifier']) assert.equal(written(dir, 'ST-1', role), before[role], role);
});

test("a rules file that doesn't read valid refuses the story input and the executor's brief naming it, and the verifier's input still composes", (t) => {
  const dir = world(t);
  edit(dir, 'ST-1', { plan: PLAN() });
  writeFileSync(rulesFile(agileDir(dir)), '{}\n');
  for (const role of ['story', 'executor']) {
    const got = brief(dir, 'ST-1', role, '--out-dir', outDir(dir));
    assert.equal(got.ok, false, role);
    assert.ok(got.detail.includes(rulesFile(agileDir(dir))), got.detail);
    assert.equal(existsSync(join(outDir(dir), STORY_ROLE_FILES[role]('ST-1'))), false, role);
  }
  assert.equal(brief(dir, 'ST-1', 'verifier').ok, true);
});

test("a plan whose brief fits under the ceiling only without the standing rules is refused for the executor", (t) => {
  const dir = world(t);
  const withFiller = (n) => edit(dir, 'ST-1', { plan: PLAN().replace('Follow the catalog', 'x'.repeat(n)) });
  withFiller(30 * 1024);
  const probe = brief(dir, 'ST-1', 'executor');
  withFiller(30 * 1024 + 32 * 1024 - 8 - probe.bytes);
  const fits = brief(dir, 'ST-1', 'executor');
  assert.equal(fits.ok, true, JSON.stringify(fits));
  assert.ok(fits.bytes <= 32 * 1024 && fits.bytes > 32 * 1024 - 64, String(fits.bytes));
  putRules(dir);
  const got = brief(dir, 'ST-1', 'executor');
  assert.equal(got.ok, false);
  assert.match(got.detail, /over the 32768-byte ceiling/);
});

test('story show and the planner input distinguish shared item criteria from this story’s acceptance', (t) => {
  const dir = world(t);
  const { item } = agileCli(dir, 'story', 'show', '--id', 'ST-2');
  assert.deepEqual([item.outcome, item.spine_decisions, item.done_when], ['the shelf is listed', [DECISION], DONE_WHEN]);
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-3').item, null);
  const text = written(dir, 'ST-2', 'story');
  const [own, shared] = text.split('## The item this story is part of');
  assert.match(own, /## Acceptance lines\n\n1\. two first line/);
  assert.match(shared, /stories meet .* together.*own acceptance lines/);
  assert.ok(shared.includes(DONE_WHEN[0]));
  assert.ok(shared.includes(DECISION.text));
});

test('a verifier knows which clone holds each range', (t) => {
  const dir = world(t);
  const file = storyRecord(agileDir(dir), 'ST-1');
  const range = ['tests', 'docs'].map((repo) => ({ first: 'a'.repeat(40), last: 'b'.repeat(40), repo }));
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), range }));
  const text = written(dir, 'ST-1', 'verifier');
  for (const r of range) assert.ok(text.includes(`repository ${r.repo}, first ${r.first}, last ${r.last}`));
});
