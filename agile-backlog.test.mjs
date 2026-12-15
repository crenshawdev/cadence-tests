// Zero-dep tests for the agile backlog library: its validated read, its counter and its order edits.
// Run: node --test tests/agile-backlog.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { addItem, backlogProblem, captureItem, combineBacklogs, moveEntry, nextItemId, readBacklog, writeBacklog } from '../cadence-core/bin/lib/agile-backlog.mjs';
import { agileDir, backlogFile, oldCaptureFile, pendingFile, sprintFile, sprintRetroFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { AGILE_BIN, agileCli as cli, answerSetup, agileEnv as envFor, payloadFile as payload, scratch, startedAgile } from './planning.test.mjs';

const NEW = { name: 'a thing', epic: '', done_when: ['it works'] };
const NO_DESIGN = { outcome: '', requirements: [], spine_decisions: [] };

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
  assert.deepEqual(back.backlog.items[1], { id: 'BL-2', name: 'two', epic: 'E-02', done_when: [], ...NO_DESIGN });
  assert.equal(nextItemId(back.backlog), 'BL-3');
});

test('a cut item left out of the order keeps its number taken', () => {
  const b = { order: ['BL-1'], items: [{ id: 'BL-1', ...NEW }, { id: 'BL-2', ...NEW }] };
  assert.equal(nextItemId(b), 'BL-3');
});

test('a counter that cannot advance refuses the add, and nothing is written', (t) => {
  for (const n of ['9007199254740992', '1000000000000000000000']) {
    const b = { order: [], items: [{ id: `BL-${n}`, ...NEW }] };
    assert.equal(nextItemId(b), null);
    assert.equal(addItem(b, NEW).ok, false);
  }
  assert.equal(nextItemId({ order: [], items: [{ id: 'BL-9007199254740990', ...NEW }] }), 'BL-9007199254740991');
  const dir = started(t);
  const file = backlogFile(agileDir(dir));
  writeBacklog(file, { order: ['BL-9007199254740993'], items: [{ id: 'BL-9007199254740993', ...NEW }] });
  const before = bytes(dir);
  const r = add(dir, { name: 'x' });
  assert.equal(r.ok, false);
  assert.match(r.detail, /too large/);
  assert.equal(bytes(dir), before);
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

const started = (t) => startedAgile('cad-backlog-cli-', t);

const add = (dir, body) => cli(dir, 'backlog', 'add', '--payload', payload(dir, body));
const order = (dir) => cli(dir, 'backlog', 'show').record.map((e) => e.id);
const bytes = (dir) => readFileSync(backlogFile(agileDir(dir)), 'utf8');

test('items are added at the bottom and moved one entry per call, and show reads each order back', (t) => {
  const dir = started(t);
  for (const name of ['one', 'two', 'three']) assert.equal(add(dir, { name, done_when: [`${name} works`] }).ok, true);
  const shown = cli(dir, 'backlog', 'show');
  assert.deepEqual(shown.record.map((e) => [e.id, e.kind]), [['BL-1', 'item'], ['BL-2', 'item'], ['BL-3', 'item']]);
  assert.deepEqual(shown.record[2].record, { id: 'BL-3', name: 'three', epic: '', done_when: ['three works'], ...NO_DESIGN });
  const steps = [
    [['--id', 'BL-3', '--to', 'top'], ['BL-3', 'BL-1', 'BL-2']],
    [['--id', 'BL-1', '--to', '2'], ['BL-3', 'BL-1', 'BL-2']],
    [['--id', 'BL-2', '--before', 'BL-3'], ['BL-2', 'BL-3', 'BL-1']],
    [['--id', 'BL-3', '--after', 'BL-1'], ['BL-2', 'BL-1', 'BL-3']],
  ];
  for (const [flags, want] of steps) {
    const moved = cli(dir, 'backlog', 'move', ...flags);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.deepEqual(order(dir), want, flags.join(' '));
  }
});

test('a move naming no entry, no target, a position past the end or not one placement is refused and the file stays as it was', (t) => {
  const dir = started(t);
  for (const name of ['one', 'two', 'three']) add(dir, { name });
  const before = bytes(dir);
  const refused = [
    ['--id', 'BL-9', '--to', 'top'],
    ['--id', 'BL-1', '--before', 'ST-4'],
    ['--id', 'BL-1', '--to', '4'],
    ['--id', 'BL-1', '--to', '0'],
    ['--id', 'BL-1', '--to', 'top', '--after', 'BL-2'],
    ['--id', 'BL-1'],
  ];
  for (const flags of refused) {
    const r = cli(dir, 'backlog', 'move', ...flags);
    assert.equal(r.ok, false, flags.join(' '));
    assert.equal(bytes(dir), before, flags.join(' '));
  }
});

test('an item names an epic that has a record, and one that has none is refused', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'x' }).ok, true);
  const before = bytes(dir);
  const gone = add(dir, { name: 'y', epic: 'E-09' });
  assert.equal(gone.ok, false);
  assert.match(gone.detail, /E-09/);
  assert.equal(bytes(dir), before);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(add(dir, { name: 'y', epic: 'E-02' }).record.epic, 'E-02');
});

test('a story in the order shows with its record, and one that no longer reads valid refuses the show', (t) => {
  const dir = started(t);
  add(dir, { name: 'x' });
  const story = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [] }));
  assert.equal(story.ok, true);
  const shown = cli(dir, 'backlog', 'show');
  assert.deepEqual(shown.record.map((e) => [e.id, e.kind]), [['BL-1', 'item'], ['ST-1', 'story']]);
  assert.deepEqual(shown.record[1].record, story.record);
  writeFileSync(storyRecord(agileDir(dir), 'ST-1'), '{broken');
  const broken = cli(dir, 'backlog', 'show');
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /ST-1/);
});

test('a project that is not on the agile path is refused and no agile folder is made', (t) => {
  const dir = answerSetup(join(scratch('cad-backlog-old-', t), '.planning'));
  const r = add(dir, { name: 'x' });
  assert.equal(r.ok, false);
  assert.equal(existsSync(agileDir(dir)), false);
});

test('two processes adding ten items each never share a BL number', async (t) => {
  const dir = started(t);
  const file = payload(dir, { name: 'x' });
  const child = () => new Promise((res) => {
    const code = `const { spawnSync } = require('node:child_process');
      for (let i = 0; i < 10; i++) { const r = spawnSync('node', [process.argv[1], 'backlog', 'add', '--payload', process.argv[2], '--dir', process.argv[3]], { encoding: 'utf8' });
        if (!JSON.parse(r.stdout).ok) { console.error(r.stdout); process.exit(1); } }`;
    const p = spawn('node', ['-e', code, AGILE_BIN, file, dir], { stdio: ['ignore', 'ignore', 'pipe'], env: envFor(dir) });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (status) => res({ status, err }));
  });
  const both = [child(), child()];
  for (const r of await Promise.all(both)) assert.deepEqual(r, { status: 0, err: '' });
  assert.deepEqual(order(dir), Array.from({ length: 20 }, (_, i) => `BL-${i + 1}`));
});

// what 4.5.0 and 4.5.1 wrote on the agile path: a todo with its phase tag, a seed, a dated note, and a placeholder
const OLD_CAPTURES = '## Todos\n\n- None.\n- [ ] (phase 2) fix the door\n\n## Seeds\n\n- a seed idea\n\n## Notes\n\n- 2026-11-20 a note to keep\n';
const names = (dir) => cli(dir, 'backlog', 'show').record.map((e) => [e.id, e.record.name]);

test('a backlog add moves the old capture file into the backlog as items in file order, then adds the new one, and removes the old file', (t) => {
  const dir = started(t);
  const old = oldCaptureFile(agileDir(dir));
  writeFileSync(old, OLD_CAPTURES);
  const r = add(dir, { name: 'the new one' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.record.id, 'BL-4');
  assert.deepEqual(names(dir), [['BL-1', 'fix the door'], ['BL-2', 'a seed idea'], ['BL-3', 'a note to keep'], ['BL-4', 'the new one']]);
  assert.deepEqual(cli(dir, 'backlog', 'show').record[0].record, { id: 'BL-1', name: 'fix the door', epic: '', done_when: [], ...NO_DESIGN, outcome: 'fix the door' });
  assert.equal(existsSync(old), false);
});

test('an old capture moved in is named by its first sentence, the (backlog) tag off, with the whole capture as its outcome (BL-47)', (t) => {
  const dir = started(t);
  writeFileSync(oldCaptureFile(agileDir(dir)), '## Todos\n\n- [ ] (backlog) Retry the upload. It drops on a flaky link, so back off and try three times.\n');
  assert.deepEqual(cli(dir, 'backlog', 'show').record[0].record, { id: 'BL-1', name: 'Retry the upload', epic: '', done_when: [], ...NO_DESIGN,
    outcome: 'Retry the upload. It drops on a flaky link, so back off and try three times.' });
});

test('backlog drop takes one item out of the order, keeps its record and never hands its ID out again', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'one' }).ok, true);
  assert.equal(add(dir, { name: 'two' }).ok, true);
  assert.deepEqual(cli(dir, 'backlog', 'drop', '--id', 'BL-2'), { ok: true, record: ['BL-1'] });
  assert.equal(add(dir, { name: 'three' }).record.id, 'BL-3', 'the dropped ID is not handed out again');
  assert.deepEqual(names(dir), [['BL-1', 'one'], ['BL-3', 'three']]);
});

test('backlog drop refuses a story, an unlisted item and a bad ID, and writes nothing', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'one' }).ok, true);
  const before = readFileSync(backlogFile(agileDir(dir)), 'utf8');
  for (const [id, reason] of [['ST-1', 'bad-id'], ['BL-9', 'not-listed'], ['nope', 'bad-id']]) {
    const r = cli(dir, 'backlog', 'drop', '--id', id);
    assert.deepEqual([r.ok, r.reason], [false, reason], id);
  }
  assert.equal(readFileSync(backlogFile(agileDir(dir)), 'utf8'), before);
});

test('a closed capture in the old capture file is left out when the file moves into the backlog', (t) => {
  const dir = started(t);
  writeFileSync(oldCaptureFile(agileDir(dir)), '## Todos\n\n- [x] already done\n- [ ] still open\n');
  assert.equal(add(dir, { name: 'the new one' }).ok, true);
  assert.deepEqual(names(dir), [['BL-1', 'still open'], ['BL-2', 'the new one']]);
});

test('a backlog move moves the old capture file in at the bottom of what the backlog holds, then moves, and removes the old file', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'already here' }).ok, true);
  const old = oldCaptureFile(agileDir(dir));
  writeFileSync(old, OLD_CAPTURES);
  const r = cli(dir, 'backlog', 'move', '--id', 'BL-3', '--to', 'top');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.record, ['BL-3', 'BL-1', 'BL-2', 'BL-4']);
  assert.deepEqual(names(dir), [['BL-3', 'a seed idea'], ['BL-1', 'already here'], ['BL-2', 'fix the door'], ['BL-4', 'a note to keep']]);
  assert.equal(existsSync(old), false);
});

test('a backlog show moves the old capture file in as BL items, so refinement sees them, and removes the old file', (t) => {
  const dir = started(t);
  const old = oldCaptureFile(agileDir(dir));
  writeFileSync(old, OLD_CAPTURES);
  assert.equal(existsSync(backlogFile(agileDir(dir))), false);
  assert.deepEqual(names(dir), [['BL-1', 'fix the door'], ['BL-2', 'a seed idea'], ['BL-3', 'a note to keep']]);
  assert.equal(existsSync(old), false);
});

test('a backlog cut of a BL item the old capture file holds moves the file in and cuts that item', (t) => {
  const dir = started(t);
  writeFileSync(oldCaptureFile(agileDir(dir)), OLD_CAPTURES);
  const got = cli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payload(dir, { stories: [{ delivers: 'a', acceptance: ['a works'], files: ['a.mjs'], builds_on: [] }] }));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.record[0].id, got.record[0].item], ['ST-1', 'BL-1']);
  assert.deepEqual(order(dir), ['ST-1', 'BL-2', 'BL-3']);
  assert.equal(existsSync(oldCaptureFile(agileDir(dir))), false);
});

test('an old capture file with no bullets is removed and adds no items', (t) => {
  const dir = started(t);
  const old = oldCaptureFile(agileDir(dir));
  writeFileSync(old, '## Todos\n\n- None.\n\n## Seeds\n\n- None.\n\n## Notes\n\n- None.\n');
  assert.equal(cli(dir, 'backlog', 'show').ok, true);
  assert.equal(existsSync(backlogFile(agileDir(dir))), false);
  assert.equal(add(dir, { name: 'x' }).record.id, 'BL-1');
  assert.deepEqual(order(dir), ['BL-1']);
  assert.equal(existsSync(old), false);
});

test('a link or folder at the old capture path is refused naming it, and the old path and the backlog stay as they were', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'x' }).ok, true);
  const before = bytes(dir);
  const old = oldCaptureFile(agileDir(dir));
  for (const [kind, make] of [['link', () => symlinkSync(backlogFile(agileDir(dir)), old)], ['folder', () => mkdirSync(old)]]) {
    make();
    for (const r of [add(dir, { name: 'y' }), cli(dir, 'backlog', 'move', '--id', 'BL-1', '--to', 'top'), cli(dir, 'backlog', 'show')]) {
      assert.equal(r.ok, false, kind);
      assert.equal(r.detail.includes(old), true, r.detail);
    }
    assert.equal(bytes(dir), before, kind);
    assert.equal(lstatSync(old).isSymbolicLink(), kind === 'link');
    rmSync(old, { recursive: true });
  }
});

const part = (delivers, builds_on = []) => ({ delivers, acceptance: [`${delivers} works`], files: [`${delivers}.mjs`], builds_on });
const cut = (dir, id, body) => cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, body));

test('a cut puts its stories in the item\'s place in order, each naming the item, and the item record is unchanged', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  add(dir, { name: 'one' });
  add(dir, { name: 'two', epic: 'E-02', done_when: ['first line', 'second line'] });
  add(dir, { name: 'three' });
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('existing'))).record.id, 'ST-1');
  const item = () => cli(dir, 'backlog', 'show').record.find((e) => e.id === 'BL-2').record;
  const before = item();
  const got = cut(dir, 'BL-2', { stories: [part('a'), part('b'), part('c', [1, 'ST-1'])] });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => r.id), ['ST-2', 'ST-3', 'ST-4']);
  assert.deepEqual(order(dir), ['BL-1', 'ST-2', 'ST-3', 'ST-4', 'BL-3', 'ST-1']);
  for (const r of got.record) assert.deepEqual([r.epic, r.item, r.status], ['E-02', 'BL-2', 'backlog']);
  assert.deepEqual(got.record[2].builds_on, ['ST-2', 'ST-1']);
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-4').record, got.record[2]);
  assert.deepEqual(readBacklog(backlogFile(agileDir(dir))).backlog.items[1], { id: 'BL-2', name: 'two', epic: 'E-02', done_when: ['first line', 'second line'], ...NO_DESIGN });
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

/** An item holding `requirements`, written through the library as the epic intake would leave it. */
function itemWith(dir, requirements) {
  const file = backlogFile(agileDir(dir));
  const made = addItem(readBacklog(file).backlog, { ...NEW, requirements });
  writeBacklog(file, made.backlog);
  return made.item.id;
}

test('a multi-story cut carries only the requirements named on each story', (t) => {
  const dir = started(t);
  const both = itemWith(dir, ['LEND-01', 'LEND-02']);
  const got = cut(dir, both, { stories: [part('a'), part('b')] });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => r.requirements), [[], []]);
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-2').record.requirements, []);
  const own = itemWith(dir, ['LEND-01', 'LEND-02']);
  const named = cut(dir, own, { stories: [{ ...part('c'), requirements: ['LEND-01'] }, part('d')] });
  assert.deepEqual(named.record.map((r) => r.requirements), [['LEND-01'], []], JSON.stringify(named));
  const none = itemWith(dir, []);
  assert.deepEqual(cut(dir, none, { stories: [part('e'), part('f')] }).record.map((r) => r.requirements), [[], []]);
});

test('a cut that names a story, a cut item, no story, a later place or an unknown story is refused with nothing written', (t) => {
  const dir = started(t);
  add(dir, { name: 'one' });
  add(dir, { name: 'two' });
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('existing'))).ok, true);
  assert.equal(cut(dir, 'BL-2', { stories: [part('a')] }).ok, true);
  const listing = () => readdirSync(join(agileDir(dir), 'stories')).sort();
  const before = [bytes(dir), listing()];
  const refused = [
    ['BL-2', { stories: [part('again')] }, /already cut/],
    ['ST-1', { stories: [part('x')] }, /only a backlog item is cut/],
    ['BL-1', { stories: [] }, /no story/],
    ['BL-1', { stories: [part('x', [2]), part('y')] }, /place 2/],
    ['BL-1', { stories: [part('x', ['ST-99'])] }, /ST-99/],
  ];
  for (const [id, body, why] of refused) {
    const r = cut(dir, id, body);
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.match(r.detail, why);
    assert.deepEqual([bytes(dir), listing()], before, JSON.stringify(body));
    assert.equal(existsSync(pendingFile(agileDir(dir))), false);
  }
});

const revOf = (dir, id) => cli(dir, 'story', 'show', '--id', id).rev;
const split = (dir, id, stories, rev = revOf(dir, id)) => cli(dir, 'story', 'split', '--id', id, '--payload', payload(dir, { rev, stories }));
const listing = (dir) => readdirSync(join(agileDir(dir), 'stories')).sort();
const storyBytes = (dir, id) => readFileSync(storyRecord(agileDir(dir), id), 'utf8');

test('BACKLOG-05: a story split in place keeps its ID as the first part, the rest follow it with its item and epic, and a third part builds on the first', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  add(dir, { name: 'one', epic: 'E-02' });
  assert.equal(cut(dir, 'BL-1', { stories: [part('whole')] }).ok, true);
  add(dir, { name: 'two' });
  const got = split(dir, 'ST-1', [{ ...part('first'), size: 'S' }, { ...part('second'), size: 'M' }, part('third', [1])]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => r.id), ['ST-1', 'ST-2', 'ST-3']);
  assert.deepEqual(order(dir), ['ST-1', 'ST-2', 'ST-3', 'BL-2']);
  const read = (id) => cli(dir, 'story', 'show', '--id', id).record;
  assert.deepEqual(read('ST-1'), { id: 'ST-1', ...part('first'), size: 'S', epic: 'E-02', item: 'BL-1', plan: '', result: '', status: 'backlog', range: [], no_commit: false, held: '', went_back: [], requirements: [], planned: false });
  for (const id of ['ST-2', 'ST-3']) assert.deepEqual([read(id).item, read(id).epic, read(id).status], ['BL-1', 'E-02', 'backlog']);
  assert.deepEqual(read('ST-3').builds_on, ['ST-1']);
  assert.deepEqual(got.record, ['ST-1', 'ST-2', 'ST-3'].map(read));
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

test('a standalone story split in two gives two standalone stories, the second right after the first', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  add(dir, { name: 'after' });
  const got = split(dir, 'ST-1', [part('a'), part('b')]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => [r.id, r.item, r.epic]), [['ST-1', '', ''], ['ST-2', '', '']]);
  assert.deepEqual(order(dir), ['ST-1', 'ST-2', 'BL-1']);
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

test('a split that names an item, a ready story, a list of one, a later place or an item field is refused with nothing written', (t) => {
  const dir = started(t);
  add(dir, { name: 'item' });
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('waiting'))).ok, true);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, { ...part('refined'), size: 'S' })).ok, true);
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-2', '--to', 'ready').ok, true);
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')];
  const before = state();
  const refused = [
    ['BL-1', [part('a'), part('b')], /backlog item/, /backlog cut/],
    ['ST-2', [part('a'), part('b')], /only a story in backlog/, /nothing was written/],
    ['ST-1', [part('a')], /at least two/, /story edit/],
    ['ST-1', [part('a'), part('b', [3])], /place 3/, /nothing was written/],
    ['ST-1', [part('a'), { ...part('b'), item: 'BL-1' }], /item/, /nothing was written/],
    ['ST-1', [part('a'), part('b', ['ST-99'])], /ST-99/, /nothing was written/],
  ];
  for (const [id, stories, why, hint] of refused) {
    const r = split(dir, id, stories);
    assert.equal(r.ok, false, JSON.stringify(stories));
    assert.match(r.detail, why);
    assert.match(r.hint, hint);
    assert.deepEqual(state(), before, JSON.stringify(stories));
    assert.equal(existsSync(pendingFile(agileDir(dir))), false);
  }
});

test('a split from a stale read is refused, after an edit and after a first split from the same read, and writes nothing', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  const first = revOf(dir, 'ST-1');
  assert.equal(cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, { delivers: 'changed' })).ok, true);
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1')];
  let before = state();
  const stale = split(dir, 'ST-1', [part('a'), part('b')], first);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'stale');
  assert.match(stale.hint, /show the story again/);
  assert.deepEqual(state(), before);
  const second = revOf(dir, 'ST-1');
  assert.notEqual(second, first);
  assert.equal(split(dir, 'ST-1', [part('a'), part('b')], second).ok, true);
  before = state();
  const again = split(dir, 'ST-1', [part('c'), part('d')], second);
  assert.equal(again.reason, 'stale');
  assert.deepEqual(state(), before);
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

test('a split leaves the requirement IDs on the story and gives them to each new part, unless an entry names its own list', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, { ...part('whole'), requirements: ['LEND-01'] })).ok, true);
  const got = split(dir, 'ST-1', [part('smaller'), part('second'), { ...part('third'), requirements: ['LEND-02'] }]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => r.requirements), [['LEND-01'], ['LEND-01'], ['LEND-02']]);
  assert.deepEqual(['ST-1', 'ST-2', 'ST-3'].map((id) => cli(dir, 'story', 'show', '--id', id).record.requirements), [['LEND-01'], ['LEND-01'], ['LEND-02']]);
});

test('a split whose first part leaves a story file written without requirements as it is is refused as no-change, adding no story', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  const file = storyRecord(agileDir(dir), 'ST-1');
  const { requirements: _gone, ...old } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, `${JSON.stringify(old, null, 2)}\n`);
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1')];
  const before = state();
  const same = split(dir, 'ST-1', [part('whole'), part('rest')]);
  assert.deepEqual([same.ok, same.reason], [false, 'no-change'], JSON.stringify(same));
  assert.deepEqual(state(), before);
});

test('a split that leaves a legacy story unchanged is refused as no-change and adds no story', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  const file = storyRecord(agileDir(dir), 'ST-1');
  const current = JSON.parse(readFileSync(file, 'utf8'));
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1')];
  const shapes = {
    'an empty range pair, no requirements': ({ requirements: _r, ...rest }) => ({ ...rest, range: { first: '', last: '' } }),
    'no size, item, range or requirements': ({ requirements: _r, size: _s, item: _i, range: _g, ...rest }) => rest,
  };
  for (const [name, old] of Object.entries(shapes)) {
    writeFileSync(file, `${JSON.stringify(old(current), null, 2)}\n`);
    const before = state();
    const same = split(dir, 'ST-1', [part('whole'), part('rest')]);
    assert.deepEqual([same.ok, same.reason], [false, 'no-change'], `${name}: ${JSON.stringify(same)}`);
    assert.deepEqual(state(), before, name);
  }
});

test('a split whose first part leaves the story as it is is refused, and a split replayed with the same payload and rev is refused as stale, each adding nothing', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  const rev = revOf(dir, 'ST-1');
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1')];
  let before = state();
  const same = split(dir, 'ST-1', [part('whole'), part('rest')], rev);
  assert.equal(same.ok, false);
  assert.equal(same.reason, 'no-change');
  assert.match(same.hint, /nothing was written/);
  assert.deepEqual(state(), before);
  const parts = [part('smaller'), part('rest')];
  assert.equal(split(dir, 'ST-1', parts, rev).ok, true);
  before = state();
  const again = split(dir, 'ST-1', parts, rev);
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'stale');
  assert.deepEqual(state(), before);
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

test('a cut or a split of another entry leaves a story\'s rev as it was, so a later split from the same show goes through', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('first whole'))).ok, true);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('second whole'))).ok, true);
  add(dir, { name: 'item' });
  const shown = cli(dir, 'backlog', 'show').record;
  const revs = Object.fromEntries(shown.filter((e) => e.kind === 'story').map((e) => [e.id, e.rev]));
  assert.equal(cut(dir, 'BL-1', { stories: [part('cut a')] }).ok, true);
  assert.equal(split(dir, 'ST-1', [part('first a'), part('first b')], revs['ST-1']).ok, true);
  const later = split(dir, 'ST-2', [part('second a'), part('second b')], revs['ST-2']);
  assert.equal(later.ok, true, JSON.stringify(later));
  assert.deepEqual(order(dir), ['ST-1', 'ST-4', 'ST-2', 'ST-5', 'ST-3']);
});

test('a builds-on link another story gains after the show makes the split refuse as stale and write nothing', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('other'))).ok, true);
  const shown = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.deepEqual(shown.built_on_by, []);
  assert.equal(cli(dir, 'story', 'edit', '--id', 'ST-2', '--payload', payload(dir, { builds_on: ['ST-1'] })).ok, true);
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')];
  const before = state();
  const r = split(dir, 'ST-1', [part('a'), part('b')], shown.rev);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stale');
  assert.deepEqual(state(), before);
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-1').built_on_by, ['ST-2']);
});

test('story show gives the record its rev was taken from, the same rev backlog show gives', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('whole'))).ok, true);
  const shown = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.deepEqual(shown.record, cli(dir, 'backlog', 'show').record.find((e) => e.id === 'ST-1').record);
  assert.equal(shown.record.delivers, 'whole');
  assert.equal(cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, { delivers: 'changed' })).ok, true);
  const next = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.equal(next.record.delivers, 'changed');
  assert.notEqual(next.rev, shown.rev);
});

test('story show lists the stories that build on it, and its rev is the one backlog show gives', (t) => {
  const dir = started(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('base'))).ok, true);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('top', ['ST-1']))).ok, true);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, part('other'))).ok, true);
  const shown = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.deepEqual(shown.built_on_by, ['ST-2']);
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-2').built_on_by, []);
  assert.match(shown.rev, /^[0-9a-f]{16}$/);
  assert.equal(cli(dir, 'backlog', 'show').record.find((e) => e.id === 'ST-1').rev, shown.rev);
});

test('backlog items without design fields read with an empty outcome, requirement list and decision list', (t) => {
  const file = backlogFile(scratch('cad-backlog-', t));
  writeFileSync(file, JSON.stringify({ order: ['BL-1'], items: [{ id: 'BL-1', ...NEW }] }));
  assert.deepEqual(readBacklog(file), { ok: true, backlog: { order: ['BL-1'], items: [{ id: 'BL-1', ...NEW, ...NO_DESIGN }] } });
});

test('an item whose requirements hold a non-ID, or whose decision lacks kind or holds a fifth field, is refused as invalid-record naming the file', (t) => {
  const file = backlogFile(scratch('cad-backlog-', t));
  const decision = {"id":"S-01","title":"One path","kind":"constraint","text":"The agile path has one script."};
  const { kind, ...noKind } = decision;
  const cases = [
    [{ requirements: ['not an id'] }, /requirements/],
    [{ requirements: 'FOO-1' }, /requirements/],
    [{ spine_decisions: [noKind] }, /spine_decisions/],
    [{ spine_decisions: [{ ...decision, extra: 'x' }] }, /spine_decisions/],
    [{ outcome: 3 }, /outcome/],
  ];
  for (const [fields, why] of cases) {
    writeFileSync(file, JSON.stringify({ order: ['BL-1'], items: [{ id: 'BL-1', ...NEW, ...NO_DESIGN, ...fields }] }));
    const r = readBacklog(file);
    assert.equal(r.ok, false, JSON.stringify(fields));
    assert.equal(r.reason, 'invalid-record');
    assert.equal(r.detail.includes(file), true, r.detail);
    assert.match(r.detail, why);
  }
});

test('addItem given the design fields writes them, and backlog show returns them', (t) => {
  const dir = started(t);
  const file = backlogFile(agileDir(dir));
  const fields = { ...NEW, outcome: 'A reader can borrow', requirements: ['LEND-01', 'LEND-02'], spine_decisions: [{"id":"S-01","title":"One path","kind":"constraint","text":"The agile path has one script."}] };
  const made = addItem(readBacklog(file).backlog, fields);
  writeBacklog(file, made.backlog);
  assert.deepEqual(made.item, { id: 'BL-1', ...fields });
  assert.deepEqual(readBacklog(file).backlog.items[0], made.item);
  assert.deepEqual(cli(dir, 'backlog', 'show').record[0].record, made.item);
});

test('stories made by a cut and by a split hold an empty list of ranges, and a split keeps the ranges its first part held', (t) => {
  const dir = started(t);
  add(dir, { name: 'one' });
  assert.equal(cut(dir, 'BL-1', { stories: [part('a'), part('b')] }).ok, true);
  for (const id of ['ST-1', 'ST-2']) assert.deepEqual(cli(dir, 'story', 'show', '--id', id).record.range, [], id);
  const held = [{ first: 'a'.repeat(40), last: 'b'.repeat(40) }, { first: 'c'.repeat(40), last: 'd'.repeat(40) }];
  const file = join(agileDir(dir), 'stories', 'ST-1.json');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), range: held }, null, 2)}\n`);
  const got = split(dir, 'ST-1', [part('a2'), part('c')]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-1').record.range, held);
  for (const id of ['ST-2', 'ST-3']) assert.deepEqual(cli(dir, 'story', 'show', '--id', id).record.range, [], id);
});

/**
 * The route a held story takes back to the backlog: a sprint of ST-1 held and ST-2 building on it, sent back in review, its landing's finish run on the release branch,
 * and with `close` a retrospective file and the sprint's close. ST-2 goes back with ST-1, so nothing is left to land.
 */
function heldBack(t, close = true) {
  const dir = started(t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: envFor(dir) });
  git('init', '-q', '-b', 'main');
  for (const builds_on of [[], ['ST-1']]) {
    const made = cli(dir, 'story', 'add', '--payload', payload(dir, { ...part(`story ${builds_on.length}`, builds_on), size: 'S' }));
    assert.equal(cli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  }
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: ['ST-1', 'ST-2'] })).ok, true);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  for (const args of [['release-branch'], ['sprint', 'branch', '--id', '1'], ['sprint', 'move', '--id', '1', '--to', 'building'], ['story', 'hold', '--id', 'ST-1', '--why', 'too big'],
    ['sprint', 'move', '--id', '1', '--to', 'in-review'], ['sprint', 'outcome', '--id', '1', '--to', 'sent-back'], ['sprint', 'landing-start', '--id', '1', '--back', 'ST-1']]) {
    const got = cli(dir, ...args);
    assert.equal(got.ok, true, `${args.join(' ')}: ${JSON.stringify(got)}`);
  }
  git('switch', '-q', 'release/v5.0');
  assert.equal(cli(dir, 'sprint', 'landing-finish', '--id', '1').ok, true);
  if (close) {
    mkdirSync(dirname(sprintRetroFile(agileDir(dir), 1)), { recursive: true });
    writeFileSync(sprintRetroFile(agileDir(dir), 1), '# Retrospective\n\nwhat the sprint taught\n');
    assert.equal(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'closed').ok, true);
  }
  return dir;
}
const readStoryRecord = (dir, id) => cli(dir, 'story', 'show', '--id', id).record;

test('a held ready story whose sprint is closed is split into backlog stories with no held mark, each part goes to ready, and sprint planning is next once they do', (t) => {
  const dir = heldBack(t);
  assert.deepEqual(readStoryRecord(dir, 'ST-1').held, 'too big');
  assert.equal(cli(dir, 'step').step, 'refinement');
  const at = order(dir);
  const got = split(dir, 'ST-1', [{ ...part('first'), size: 'S' }, { ...part('second'), size: 'S' }]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => [r.id, r.status, r.held]), [['ST-1', 'backlog', ''], ['ST-3', 'backlog', '']]);
  assert.deepEqual(order(dir), at.flatMap((id) => (id === 'ST-1' ? ['ST-1', 'ST-3'] : [id])));
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
  for (const id of ['ST-1', 'ST-3']) assert.equal(cli(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true);
  assert.deepEqual(cli(dir, 'sprint', 'ready').stories.map((s) => s.id).sort(), ['ST-1', 'ST-2', 'ST-3']);
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
});

test('a held ready story is refused its split while its sprint is still in review, and a ready story with no held mark is refused as not in backlog, each with every file as it was', (t) => {
  const dir = heldBack(t, false);
  assert.equal(cli(dir, 'sprint', 'show', '--id', '1').record.status, 'in-review');
  const state = () => [bytes(dir), listing(dir), storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')];
  const before = state();
  const open = split(dir, 'ST-1', [part('a'), part('b')]);
  assert.deepEqual([open.ok, open.reason], [false, 'sprint-holds']);
  assert.match(open.detail, /sprint 1, which isn't closed, still lists it/);
  const plain = split(dir, 'ST-2', [part('a'), part('b')]);
  assert.deepEqual([plain.ok, plain.reason], [false, 'not-backlog']);
  assert.deepEqual(state(), before);
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

// --- combining two copies of a backlog over the one they started from (D-32) ---

const item = (id, name) => ({ id, name, epic: '', done_when: [], ...NO_DESIGN });
const baseTwo = { order: ['BL-1', 'BL-2'], items: [item('BL-1', 'one'), item('BL-2', 'two')] };
const grown = (b, adds, order = [...b.order, ...adds.map((i) => i.id)]) => ({ order, items: [...b.items, ...adds] });
const combined = (release, sprint, base = baseTwo) => {
  const r = combineBacklogs(base, release, sprint);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(backlogProblem(r.backlog), null);
  return r;
};

test('combine keeps the side that edited an existing item and refuses conflicting done-when lines', () => {
  const edited = (line) => ({ ...baseTwo, items: [{ ...baseTwo.items[0], done_when: [line] }, baseTwo.items[1]] });
  const release = grown(baseTwo, [item('BL-3', 'release')]);
  assert.deepEqual(combined(release, edited('new')).backlog.items[0].done_when, ['new']);
  assert.deepEqual(combined(edited('new'), release).backlog.items[0].done_when, ['new']);
  assert.deepEqual(combined(edited('same'), edited('same')).backlog.items[0].done_when, ['same']);
  const clash = combineBacklogs(baseTwo, edited('one'), edited('different'));
  assert.equal(clash.reason, 'records-collision');
  assert.match(clash.detail, /BL-1/);
});

test('combine: an item new on each branch under one number keeps the release\'s number and renumbers the sprint\'s', () => {
  const r = combined(grown(baseTwo, [item('BL-3', 'release')]), grown(baseTwo, [item('BL-3', 'sprint')]));
  assert.deepEqual(r.backlog.items.map((i) => [i.id, i.name]), [['BL-1', 'one'], ['BL-2', 'two'], ['BL-3', 'release'], ['BL-4', 'sprint']]);
  assert.deepEqual(r.renumbered, [{ from: 'BL-3', to: 'BL-4' }]);
  assert.deepEqual(r.backlog.order, ['BL-1', 'BL-2', 'BL-3', 'BL-4']);
});

test('combine: a sprint number the release doesn\'t hold stays, and the new number is past the highest either side holds', () => {
  const r = combined(grown(baseTwo, [item('BL-3', 'release')]), grown(baseTwo, [item('BL-3', 'sprint a'), item('BL-4', 'sprint b')]));
  assert.deepEqual(r.backlog.items.map((i) => [i.id, i.name]).slice(2), [['BL-3', 'release'], ['BL-5', 'sprint a'], ['BL-4', 'sprint b']]);
  assert.deepEqual(r.renumbered, [{ from: 'BL-3', to: 'BL-5' }]);
  assert.deepEqual(r.backlog.order, ['BL-1', 'BL-2', 'BL-3', 'BL-5', 'BL-4']);
});

test('combine: the release\'s new entry comes before the sprint\'s, and a story the sprint appended is kept', () => {
  const release = grown(baseTwo, [item('BL-3', 'release')], ['BL-1', 'BL-2', 'ST-7', 'BL-3']);
  const sprint = grown(baseTwo, [item('BL-3', 'sprint')], ['BL-1', 'BL-2', 'BL-3', 'ST-5']);
  assert.deepEqual(combined(release, sprint).backlog.order, ['BL-1', 'BL-2', 'ST-7', 'BL-3', 'BL-4', 'ST-5']);
});

test('combine: an entry one side took out stays out, whichever side it was', () => {
  const base = { order: ['BL-1', 'BL-2', 'ST-1'], items: baseTwo.items };
  const kept = { order: ['BL-1', 'BL-2', 'ST-1'], items: baseTwo.items };
  const sprintCut = grown(base, [item('BL-3', 'sprint')], ['BL-1', 'BL-2', 'BL-3']);
  assert.deepEqual(combined(grown(kept, [item('BL-3', 'release')]), sprintCut, base).backlog.order, ['BL-1', 'BL-2', 'BL-3', 'BL-4']);
  const releaseCut = grown(base, [item('BL-3', 'release')], ['BL-2', 'BL-3']);
  assert.deepEqual(combined(releaseCut, grown(kept, [item('BL-3', 'sprint')]), base).backlog.order, ['BL-2', 'BL-3', 'BL-4']);
});

test('combine: the side that rearranged the base\'s entries is the spine, and the release is when both did', () => {
  const sprintTop = grown(baseTwo, [item('BL-3', 'sprint')], ['BL-2', 'BL-1', 'BL-3']);
  const releaseNew = grown(baseTwo, [item('BL-3', 'release')]);
  assert.deepEqual(combined(releaseNew, sprintTop).backlog.order, ['BL-2', 'BL-1', 'BL-4', 'BL-3']);
  const releaseTop = { ...releaseNew, order: ['BL-2', 'BL-1', 'BL-3'] };
  const three = { order: ['BL-1', 'BL-2', 'ST-4'], items: baseTwo.items };
  assert.deepEqual(combined({ ...three, order: ['BL-2', 'BL-1', 'ST-4'] }, { ...three, order: ['ST-4', 'BL-1', 'BL-2'] }, three).backlog.order, ['BL-2', 'BL-1', 'ST-4']);
  assert.deepEqual(combined(releaseTop, sprintTop).backlog.order, ['BL-2', 'BL-1', 'BL-3', 'BL-4']);
});

test('combine: two items with the same words under one number are two items', () => {
  const r = combined(grown(baseTwo, [item('BL-3', 'same')]), grown(baseTwo, [item('BL-3', 'same')]));
  assert.deepEqual(r.backlog.items.map((i) => i.id), ['BL-1', 'BL-2', 'BL-3', 'BL-4']);
});

test('combine: a counter the sprint\'s item needs and can\'t get refuses with nothing answered', () => {
  const release = grown(baseTwo, [item('BL-9007199254740991', 'release')]);
  const sprint = grown(baseTwo, [item('BL-9007199254740991', 'sprint')]);
  const r = combineBacklogs(baseTwo, release, sprint);
  assert.deepEqual([r.ok, r.reason, r.backlog], [false, 'counter-exhausted', undefined]);
  const spared = combineBacklogs(baseTwo, release, grown(baseTwo, [item('BL-3', 'sprint')]));
  assert.equal(spared.ok, true);
});

test('captureItem names a todo by its first sentence, tag off, cut at a word near 100 characters, and keeps the whole text as the outcome', () => {
  assert.deepEqual(captureItem('(backlog) Fix the clock. It drifts.'), { name: 'Fix the clock', outcome: 'Fix the clock. It drifts.' });
  assert.deepEqual(captureItem('(Backlog)  read v1.2 notes first? then more'), { name: 'read v1.2 notes first?', outcome: 'read v1.2 notes first? then more' });
  assert.deepEqual(captureItem('no sentence end here'), { name: 'no sentence end here', outcome: 'no sentence end here' });
  assert.deepEqual(captureItem('(backlog)'), { name: '(backlog)', outcome: '(backlog)' });
  const long = 'word '.repeat(40).trim();
  const { name, outcome } = captureItem(long);
  assert.equal(outcome, long);
  assert.equal(name, `${'word '.repeat(20).trim()}…`);
});

const edit = (dir, id, body) => cli(dir, 'backlog', 'edit', '--id', id, '--payload', payload(dir, body));
/** A sprint file holding copies of done-when lines, as sprint planning writes it. */
const sprintWith = (dir, n, done_when, status = 'planned') => {
  const file = sprintFile(agileDir(dir), n);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ number: n, epic: '', stories: [], status, review: '', branch: '', done_when }, null, 2)}\n`);
  return file;
};
const sprintLines = (file) => JSON.parse(readFileSync(file, 'utf8')).done_when;

test('the first done-when line reaches an open sprint and unchanged edits and moves write nothing', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'one' }).ok, true);
  const file = backlogFile(agileDir(dir));
  const before = lstatSync(file).mtimeMs;
  assert.equal(cli(dir, 'backlog', 'move', '--id', 'BL-1', '--to', 'top').changed, false);
  assert.equal(lstatSync(file).mtimeMs, before);
  assert.equal(cut(dir, 'BL-1', { stories: [{ ...part('first'), size: 'S' }] }).ok, true);
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: ['ST-1'] })).ok, true);
  const sprint = sprintFile(agileDir(dir), 1);
  assert.deepEqual(sprintLines(sprint), []);
  assert.equal(edit(dir, 'BL-1', { done_when: ['new'] }).changed, true);
  assert.deepEqual(sprintLines(sprint), [{ item: 'BL-1', lines: ['new'] }]);
  const times = () => [file, sprint].map((f) => lstatSync(f).mtimeMs);
  const written = times();
  assert.equal(edit(dir, 'BL-1', { done_when: ['new'] }).changed, false);
  assert.deepEqual(times(), written);
});

test('backlog edit rewrites an item\'s done-when lines and the copy in every sprint file that holds them, and leaves the rest (BL-46)', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'one', done_when: ['old a', 'old b'] }).ok, true);
  assert.equal(add(dir, { name: 'two', done_when: ['two works'] }).ok, true);
  const holds = sprintWith(dir, 1, [{ item: 'BL-1', lines: ['old a', 'old b'] }, { item: 'BL-2', lines: ['two works'] }]);
  const other = sprintWith(dir, 2, [{ item: 'BL-2', lines: ['two works'] }]);
  const otherBefore = readFileSync(other, 'utf8');
  const r = edit(dir, 'BL-1', { done_when: ['new a'] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.sprints, [1]);
  assert.deepEqual(r.record.done_when, ['new a']);
  assert.deepEqual(cli(dir, 'backlog', 'show').record[0].record.done_when, ['new a']);
  assert.deepEqual(sprintLines(holds), [{ item: 'BL-1', lines: ['new a'] }, { item: 'BL-2', lines: ['two works'] }]);
  assert.equal(readFileSync(other, 'utf8'), otherBefore);
  // emptied, the sprint's copy goes, as planning makes none for an item with no lines
  assert.equal(edit(dir, 'BL-1', { done_when: [] }).ok, true);
  assert.deepEqual(sprintLines(holds), [{ item: 'BL-2', lines: ['two works'] }]);
  assert.equal(existsSync(pendingFile(agileDir(dir))), false);
});

test('backlog edit refuses a story, an unknown item and a payload with other fields or bad lines, and writes nothing', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'one', done_when: ['a'] }).ok, true);
  const holds = sprintWith(dir, 1, [{ item: 'BL-1', lines: ['a'] }]);
  const before = [bytes(dir), readFileSync(holds, 'utf8')];
  for (const [id, body, reason] of [['ST-1', { done_when: ['x'] }, 'bad-id'], ['BL-9', { done_when: ['x'] }, 'not-listed'], ['BL-1', { done_when: ['x'], name: 'y' }, 'invalid'],
    ['BL-1', { done_when: 'x' }, 'invalid'], ['BL-1', {}, 'invalid']]) {
    const r = edit(dir, id, body);
    assert.equal(r.ok, false, `${id} ${JSON.stringify(body)}`);
    assert.equal(r.reason, reason, r.detail);
  }
  assert.deepEqual([bytes(dir), readFileSync(holds, 'utf8')], before);
});

test('backlog edit leaves a closed sprint\'s copy as it was judged and rewrites every open sprint\'s, whatever its status (BL-46)', (t) => {
  const dir = started(t);
  assert.equal(add(dir, { name: 'one', done_when: ['old'] }).ok, true);
  const copy = [{ item: 'BL-1', lines: ['old'] }];
  const closed = sprintWith(dir, 1, copy, 'closed');
  const closedBefore = readFileSync(closed, 'utf8');
  const open = ['building', 'in-review', 'planned'].map((status, i) => sprintWith(dir, i + 2, copy, status));
  const r = edit(dir, 'BL-1', { done_when: ['new'] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.sprints, [2, 3, 4]);
  assert.equal(readFileSync(closed, 'utf8'), closedBefore);
  for (const file of open) assert.deepEqual(sprintLines(file), [{ item: 'BL-1', lines: ['new'] }]);
  // emptied, only the open copies go
  assert.equal(edit(dir, 'BL-1', { done_when: [] }).ok, true);
  assert.equal(readFileSync(closed, 'utf8'), closedBefore);
  for (const file of open) assert.deepEqual(sprintLines(file), []);
});

test('split validates the resulting graph and changes only the named dependencies with the split', (t) => {
  const dir = started(t);
  add(dir, { name: 'one' });
  assert.equal(cut(dir, 'BL-1', { stories: [part('whole'), part('other'), part('uses', [1, 2])] }).ok, true);
  const rev = revOf(dir, 'ST-1');
  const before = ['ST-1', 'ST-2', 'ST-3'].map((id) => storyBytes(dir, id));
  const run = (stories, parts) => cli(dir, 'story', 'split', '--id', 'ST-1', '--payload',
    payload(dir, { rev, stories, repoint: [{ story: 'ST-3', parts }] }));
  const parts = [part('first'), part('second', [1])];
  assert.equal(run([parts[0], part('second', ['ST-3'])], [2]).reason, 'builds-cycle');
  assert.equal(run(parts, [3]).ok, false);
  assert.deepEqual(listing(dir), ['ST-1.json', 'ST-2.json', 'ST-3.json']);
  assert.deepEqual(['ST-1', 'ST-2', 'ST-3'].map((id) => storyBytes(dir, id)), before);
  const changed = run(parts, [2]);
  assert.deepEqual(changed.repointed, ['ST-3'], JSON.stringify(changed));
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-3').record.builds_on, ['ST-4', 'ST-2']);
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-4').built_on_by, ['ST-3']);
  assert.equal(run(parts, [2]).reason, 'stale');
});
