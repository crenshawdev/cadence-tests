// Zero-dep tests for the agile backlog library: its validated read, its counter and its order edits.
// Run: node --test tests/agile-backlog.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { addItem, moveEntry, nextItemId, readBacklog, writeBacklog } from '../cadence-core/bin/lib/agile-backlog.mjs';
import { backlogFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { scratch } from './planning.test.mjs';

const NEW = { name: 'a thing', epic: '', done_when: ['it works'] };

test('a missing file reads as an empty backlog', (t) => {
  const file = backlogFile(scratch('cad-backlog-', t));
  assert.deepEqual(readBacklog(file), { ok: true, backlog: { order: [], items: [] } });
});

test('two adds written and read back keep their order, and the third ID follows', (t) => {
  const file = backlogFile(join(scratch('cad-backlog-', t), 'agile'));
  let b = addItem(readBacklog(file).backlog, NEW).backlog;
  b = addItem(b, { name: 'two', epic: 'E-02', done_when: [] }).backlog;
  writeBacklog(file, b);
  const back = readBacklog(file);
  assert.equal(back.ok, true);
  assert.deepEqual(back.backlog, b);
  assert.deepEqual(back.backlog.order, ['BL-1', 'BL-2']);
  assert.deepEqual(back.backlog.items[1], { id: 'BL-2', name: 'two', epic: 'E-02', done_when: [] });
  assert.equal(nextItemId(back.backlog), 'BL-3');
});

test('a cut item left out of the order keeps its number taken', () => {
  const b = { order: ['BL-1'], items: [{ id: 'BL-1', ...NEW }, { id: 'BL-2', ...NEW }] };
  assert.equal(nextItemId(b), 'BL-3');
});

const four = { order: ['BL-1', 'ST-4', 'BL-2', 'ST-5'], items: [{ id: 'BL-1', ...NEW }, { id: 'BL-2', ...NEW }] };
const moved = (entry, where) => {
  const r = moveEntry(four, entry, where);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.backlog.order;
};

test('a move puts one entry at the top, at a position, at the end, before or after another', () => {
  assert.deepEqual(moved('ST-5', { to: 'top' }), ['ST-5', 'BL-1', 'ST-4', 'BL-2']);
  assert.deepEqual(moved('BL-1', { to: 3 }), ['ST-4', 'BL-2', 'BL-1', 'ST-5']);
  assert.deepEqual(moved('BL-1', { to: 4 }), ['ST-4', 'BL-2', 'ST-5', 'BL-1']);
  assert.deepEqual(moved('ST-5', { before: 'ST-4' }), ['BL-1', 'ST-5', 'ST-4', 'BL-2']);
  assert.deepEqual(moved('BL-1', { after: 'BL-2' }), ['ST-4', 'BL-2', 'BL-1', 'ST-5']);
  assert.deepEqual(four.order, ['BL-1', 'ST-4', 'BL-2', 'ST-5'], 'the input is not edited');
});

test('a refused move names its problem', () => {
  const cases = [
    ['BL-9', { to: 'top' }, /BL-9/],
    ['BL-1', { before: 'ST-9' }, /ST-9/],
    ['BL-1', { after: 'BL-1' }, /itself/],
    ['BL-1', { to: 0 }, /position 0/],
    ['BL-1', { to: 5 }, /position 5/],
  ];
  for (const [entry, where, why] of cases) {
    const r = moveEntry(four, entry, where);
    assert.equal(r.ok, false, JSON.stringify(where));
    assert.match(r.detail, why);
  }
});

test('a backlog edited by hand into something invalid is refused, naming the file', (t) => {
  const file = backlogFile(scratch('cad-backlog-', t));
  const item = { id: 'BL-1', ...NEW };
  const cases = [
    ['{not json', /isn't JSON/],
    [JSON.stringify({ order: [], items: [], extra: 1 }), /extra/],
    [JSON.stringify({ order: ['BL-1'], items: [{ ...item, status: 'cut' }] }), /status/],
    [JSON.stringify({ order: [], items: [item, item] }), /BL-1 twice/],
    [JSON.stringify({ order: ['BL-1', 'BL-1'], items: [item] }), /BL-1 twice/],
    [JSON.stringify({ order: ['BL-7'], items: [item] }), /BL-7/],
  ];
  for (const [text, why] of cases) {
    writeFileSync(file, text);
    const r = readBacklog(file);
    assert.equal(r.ok, false, text);
    assert.equal(r.detail.includes(file), true, r.detail);
    assert.match(r.detail, why);
  }
});
