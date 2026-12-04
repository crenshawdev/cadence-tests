// Zero-dep tests for agile.mjs sprint review: the sprint's done-when lines as its file holds them, each story's lines with what their checks showed, the held and no-commit marks, and that the call writes nothing.
// Run: node --test tests/agile-review-calls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, answerSetup, fileTree, payloadFile, scratch, startedAgile } from './planning.test.mjs';
import { agileDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

const review = (dir, id) => agileCli(dir, 'sprint', 'review', '--id', String(id));
/** The call, after checking it changed nothing under the agile folder. */
function seen(dir, id) {
  const before = fileTree(agileDir(dir));
  const got = review(dir, id);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}
const move = (dir, kind, id, to) => assert.equal(agileCli(dir, kind, 'move', '--id', String(id), '--to', to).ok, true, `${kind} ${id} to ${to}`);
const ruled = (dir, id, showed) => {
  const { acceptance, range } = agileCli(dir, 'story', 'show', '--id', id).record;
  return agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: showed(line) })) }));
};

/**
 * A project with a planned sprint 1 of ST-1 and ST-2, each cut from its own backlog item that holds done-when lines.
 * ST-1's acceptance lines hold a dash and a double space, ST-2's one line is plain.
 */
function world(t) {
  const dir = startedAgile('cad-review-', t);
  const cut = [['first', ['one shows a - b in its output', 'two  spaces stay']], ['second', ['it works']]];
  for (const [name, acceptance] of cut) {
    const lines = [`${name} is usable`, `${name} is documented`];
    assert.equal(agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name, done_when: lines })).ok, true);
    const got = agileCli(dir, 'backlog', 'cut', '--id', name === 'first' ? 'BL-1' : 'BL-2', '--payload', payloadFile(dir, { stories: [{ delivers: name, acceptance, files: [`${name}.mjs`], size: 'S', builds_on: [] }] }));
    assert.equal(got.ok, true, JSON.stringify(got));
    move(dir, 'story', got.record[0].id, 'ready');
  }
  const made = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] }));
  assert.equal(made.ok, true, JSON.stringify(made));
  return dir;
}

test('the answer carries the done-when lines as the sprint file holds them, grouped by item in the order planning wrote them', (t) => {
  const dir = world(t);
  const filed = JSON.parse(readFileSync(sprintFile(agileDir(dir), 1), 'utf8'));
  assert.equal(filed.done_when.length, 2);
  const got = seen(dir, 1);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.done_when, filed.done_when);
  assert.deepEqual([got.sprint, got.status, got.review], [1, 'planned', '']);
  assert.deepEqual(got.stories.map((s) => s.id), ['ST-1', 'ST-2']);
});

test('a done story shows each line passed with what its check showed, a dash in the line stays in the line, and a double space is kept as the record holds it', (t) => {
  const dir = world(t);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', 'ST-1', 'in-progress');
  move(dir, 'story', 'ST-1', 'review');
  assert.equal(ruled(dir, 'ST-1', (line) => (line.startsWith('one') ? 'saw it - a - b printed' : 'saw it - spaces kept')).ok, true);
  const first = seen(dir, 1).stories[0];
  assert.deepEqual([first.status, first.delivers, first.held, first.no_commit], ['done', 'first', '', false]);
  assert.equal(first.acceptance.paired, true);
  assert.equal(first.acceptance.result_text, '');
  assert.deepEqual(first.acceptance.lines, [
    { line: 'one shows a - b in its output', ruling: 'pass', showed: 'saw it - a - b printed' },
    { line: 'two  spaces stay', ruling: 'pass', showed: 'saw it - spaces kept' },
  ]);
});

test('a held story shows its reason, its lines with no ruling and its ID among the stories not done, and the no-commit mark shows', (t) => {
  const dir = world(t);
  move(dir, 'sprint', 1, 'building');
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'too big').ok, true);
  const file = storyRecord(agileDir(dir), 'ST-1');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), no_commit: true }, null, 2)}\n`);
  const got = seen(dir, 1);
  assert.deepEqual(got.not_done, ['ST-1', 'ST-2']);
  const [one, two] = got.stories;
  assert.equal(one.no_commit, true);
  assert.deepEqual([two.held, two.status, two.no_commit], ['too big', 'ready', false]);
  assert.deepEqual(two.acceptance, { lines: [{ line: 'it works', ruling: '', showed: '' }], paired: false, result_text: '' });
});

test('a result that does not pair line for line is answered whole as text, with the lines unpaired', (t) => {
  const dir = world(t);
  const file = storyRecord(agileDir(dir), 'ST-2');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), result: '1. pass: something else - fine' }, null, 2)}\n`);
  const two = seen(dir, 1).stories[1];
  assert.deepEqual(two.acceptance, { lines: [{ line: 'it works', ruling: '', showed: '' }], paired: false, result_text: '1. pass: something else - fine' });
});

test('a missing --id, one that is no sprint number, a sprint with no record and a project off the agile path each answer ok:false', (t) => {
  const dir = world(t);
  const missing = agileCli(dir, 'sprint', 'review');
  assert.deepEqual([missing.ok, missing.reason], [false, 'missing-flag']);
  assert.equal(review(dir, 'one').ok, false);
  assert.equal(review(dir, 0).ok, false);
  const none = review(dir, 9);
  assert.equal(none.ok, false);
  assert.match(none.detail, /9|sprint/);
  const off = answerSetup(join(scratch('cad-review-off-', t), '.planning'));
  const got = review(off, 1);
  assert.deepEqual([got.ok, got.reason], [false, 'not-agile']);
  assert.equal(existsSync(agileDir(off)), false);
  assert.equal(existsSync(join(dirname(off), '.planning', 'agile')), false);
});
