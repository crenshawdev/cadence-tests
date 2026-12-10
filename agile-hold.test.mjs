// Zero-dep tests for agile.mjs story hold: a ready story of an open sprint recorded as held for the sprint's review, with the reason, and nothing else changed (D-31).
// Run: node --test tests/agile-hold.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, answerSetup, payloadFile, scratch, startedAgile } from './planning.test.mjs';
import { agileDir, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

const content = (name) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
const bytes = (dir, id) => readFileSync(storyRecord(agileDir(dir), id), 'utf8');
const show = (dir, id) => agileCli(dir, 'story', 'show', '--id', id).record;
const hold = (dir, id, why) => agileCli(dir, 'story', 'hold', '--id', id, '--why', why);

/** A story made by `story add` and moved to ready. */
function ready(dir, name) {
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, content(name)));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  return made.record.id;
}

/** A project with a planned sprint listing one ready story, ST-1. */
function world(t) {
  const dir = startedAgile('cad-hold-', t);
  assert.equal(ready(dir, 'one'), 'ST-1');
  const sprint = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  return dir;
}

/** The call refused and the story's file is as it was. */
function refused(dir, id, got, before) {
  assert.equal(got.ok, false, JSON.stringify(got));
  assert.equal(bytes(dir, id), before);
}

test('a hold with a reason answers the record, leaves the story ready and changes no other field', (t) => {
  const dir = world(t);
  const was = show(dir, 'ST-1');
  assert.equal(was.held, '');
  const got = hold(dir, 'ST-1', 'its plan runs past the task ceiling');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record, { ...was, held: 'its plan runs past the task ceiling' });
  assert.deepEqual(show(dir, 'ST-1'), got.record);
  assert.equal(show(dir, 'ST-1').status, 'ready');
});

test('the hold stays through an edit of another field, and an edit naming the field is refused with the file as it was', (t) => {
  const dir = world(t);
  assert.equal(hold(dir, 'ST-1', 'too big').ok, true);
  const edited = agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { delivers: 'one, said better' }));
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.equal(show(dir, 'ST-1').held, 'too big');
  const before = bytes(dir, 'ST-1');
  refused(dir, 'ST-1', agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { held: '' })), before);
  refused(dir, 'ST-1', agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { held: 'by hand' })), before);
});

test('a story made by story add, by a cut and as each part of a split is not held', (t) => {
  const dir = startedAgile('cad-hold-', t);
  const added = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, content('added')));
  assert.equal(added.record.held, '');
  assert.equal(agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name: 'item', done_when: ['it works'] })).ok, true);
  const cut = agileCli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payloadFile(dir, { stories: [content('cut')] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  assert.equal(cut.record[0].held, '');
  const shown = agileCli(dir, 'story', 'show', '--id', cut.record[0].id);
  const split = agileCli(dir, 'story', 'split', '--id', cut.record[0].id, '--payload', payloadFile(dir, { rev: shown.rev, stories: [content('left'), content('right')] }));
  assert.equal(split.ok, true, JSON.stringify(split));
  assert.deepEqual(split.record.map((r) => r.held), ['', '']);
  for (const r of split.record) assert.equal(JSON.parse(bytes(dir, r.id)).held, '');
});

test('a story file with no such field reads as not held, and the read leaves its bytes as they were', (t) => {
  const dir = world(t);
  const file = storyRecord(agileDir(dir), 'ST-1');
  const { held, ...legacy } = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(held, '');
  writeFileSync(file, `${JSON.stringify(legacy, null, 2)}\n`);
  const before = bytes(dir, 'ST-1');
  assert.equal(show(dir, 'ST-1').held, '');
  assert.equal(bytes(dir, 'ST-1'), before);
});

/** A reason in a file, as the planner's words reach the call. */
const reasonFile = (dir, text) => {
  const file = join(dirname(dir), 'why.txt');
  writeFileSync(file, text);
  return file;
};

test('a reason read from --why-file is held as the file has it, with $(...) and backticks kept as text', (t) => {
  const dir = world(t);
  const marker = join(dirname(dir), 'ran');
  const text = `split the $PATH parser from the installer, $(touch ${marker}) and \`touch ${marker}\`\n`;
  const got = agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why-file', reasonFile(dir, text));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(show(dir, 'ST-1').held, text.trim());
  assert.equal(show(dir, 'ST-1').status, 'ready');
  assert.equal(existsSync(marker), false);
});

test('--why-file refuses a missing file, an empty one, and both forms together, each writing nothing', (t) => {
  const dir = world(t);
  const before = bytes(dir, 'ST-1');
  const missing = agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why-file', join(dirname(dir), 'nope.txt'));
  refused(dir, 'ST-1', missing, before);
  assert.equal(missing.reason, 'bad-reason');
  assert.match(missing.detail, /could not be read/);
  const empty = agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why-file', reasonFile(dir, '  \n'));
  refused(dir, 'ST-1', empty, before);
  assert.match(empty.detail, /empty file/);
  const both = agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why', 'x', '--why-file', reasonFile(dir, 'y'));
  refused(dir, 'ST-1', both, before);
  assert.match(both.detail, /never both/);
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-1').ok, false);
  assert.equal(bytes(dir, 'ST-1'), before);
});

test('the call refuses an empty reason, a backlog story, an in-progress one, a ready story no sprint lists and a story with no record, writing nothing', (t) => {
  const dir = world(t);
  const before = bytes(dir, 'ST-1');
  refused(dir, 'ST-1', hold(dir, 'ST-1', ''), before);
  refused(dir, 'ST-1', hold(dir, 'ST-1', '   '), before);

  const added = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, content('two')));
  const backlog = bytes(dir, added.record.id);
  refused(dir, added.record.id, hold(dir, added.record.id, 'why'), backlog);

  const third = ready(dir, 'three');
  const unlisted = bytes(dir, third);
  const noSprint = hold(dir, third, 'why');
  refused(dir, third, noSprint, unlisted);
  assert.equal(noSprint.reason, 'no-sprint');

  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const started = bytes(dir, 'ST-1');
  refused(dir, 'ST-1', hold(dir, 'ST-1', 'why'), started);

  const missing = hold(dir, 'ST-9', 'why');
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'no-record');
  assert.equal(existsSync(storyRecord(agileDir(dir), 'ST-9')), false);
});

test('a project not on the agile path answers ok:false and makes no agile folder', (t) => {
  const dir = answerSetup(join(scratch('cad-hold-', t), '.planning'));
  const got = hold(dir, 'ST-1', 'why');
  assert.equal(got.ok, false);
  assert.equal(got.reason, 'not-agile');
  assert.equal(existsSync(agileDir(dir)), false);
});

const unhold = (dir, id, ...more) => agileCli(dir, 'story', 'unhold', '--id', id, ...more);

test('story unhold empties a hold and changes no other field, and the story can then start', (t) => {
  const dir = world(t);
  const was = show(dir, 'ST-1');
  assert.equal(hold(dir, 'ST-1', 'its lease misses a file').ok, true);
  const edited = agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { files: ['one.mjs', 'two.mjs'] }));
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const got = unhold(dir, 'ST-1');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record, { ...was, files: ['one.mjs', 'two.mjs'] });
  assert.deepEqual(show(dir, 'ST-1'), got.record);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
});

test('story unhold refuses a story that is not held, one with no record and a bad ID, writing nothing', (t) => {
  const dir = world(t);
  const before = bytes(dir, 'ST-1');
  const notHeld = unhold(dir, 'ST-1');
  refused(dir, 'ST-1', notHeld, before);
  assert.equal(notHeld.reason, 'not-held');

  assert.equal(hold(dir, 'ST-1', 'why').ok, true);
  const held = bytes(dir, 'ST-1');
  assert.equal(unhold(dir, 'ST-x').ok, false);
  assert.equal(bytes(dir, 'ST-1'), held);

  const missing = unhold(dir, 'ST-9');
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'no-record');
  assert.equal(existsSync(storyRecord(agileDir(dir), 'ST-9')), false);
});
