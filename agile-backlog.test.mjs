// Zero-dep tests for the agile backlog library: its validated read, its counter and its order edits.
// Run: node --test tests/agile-backlog.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { addItem, backlogProblem, captureItem, combineBacklogs, moveEntry, nextItemId, readBacklog, writeBacklog } from '../cadence-core/bin/lib/agile-backlog.mjs';
import { agileDir, backlogFile, oldCaptureFile, pendingFile, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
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

const revOf = (dir, id) => cli(dir, 'story', 'show', '--id', id).rev;
const split = (dir, id, stories, rev = revOf(dir, id)) => cli(dir, 'story', 'split', '--id', id, '--payload', payload(dir, { rev, stories }));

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
