// Zero-dep tests for a story's status moves: the transition table, the send-back arm, the wait on builds-on and the lock.
// Run: node --test tests/agile-moves.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, backlogFile, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { STORY_STATUSES } from '../cadence-core/bin/lib/agile-records.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE_BIN = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };
const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO });

/** One agile.mjs call, answered as the JSON object it prints. */
function cli(dir, ...args) {
  const r = spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) });
  return JSON.parse(r.stdout);
}

let seq = 0;
function payload(dir, body) {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
}

const story = (builds_on = []) => ({ delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on, epic: '', size: 'S' });

/** A started project holding `count` standalone stories, ST-1 ... ST-count, with the builds-on lists `lists` names by number. */
function world(t, count = 1, lists = {}) {
  const dir = answerSetup(join(scratch('cad-moves-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  for (let n = 1; n <= count; n++) assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, story(lists[n] ?? []))).ok, true);
  return dir;
}

const move = (dir, id, to, ...more) => cli(dir, 'story', 'move', '--id', id, '--to', to, ...more);
/** The result call for a story in review: one ruling for each acceptance line, in the order the record holds them. */
function rule(dir, id, rulings = []) {
  const { acceptance: lines, range } = JSON.parse(readFileSync(storyRecord(agileDir(dir), id), 'utf8'));
  return cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, { built: range.at(-1)?.last ?? '', lines: lines.map((line, i) => ({ line, ruling: rulings[i] ?? 'pass', showed: 'checked' })) }));
}
/** A planned sprint with no epic that lists `ids`: only a sprint's build moves a story to in-progress. */
const sprintOf = (dir, ...ids) => assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: '', stories: ids })).ok, true);
const status = (dir, id) => cli(dir, 'story', 'show', '--id', id).record.status;
const file = (dir, id) => storyRecord(agileDir(dir), id);
const bytes = (dir, id) => readFileSync(file(dir, id), 'utf8');

/** A story's status set by hand, as an edit of the file would. */
function setStatus(dir, id, to) {
  writeFileSync(file(dir, id), JSON.stringify({ ...JSON.parse(bytes(dir, id)), status: to }, null, 2) + '\n');
}

/** A sprint record written by hand: the review outcome and status are what Plan 2's sprint moves and E-08 own. */
function sprintByHand(dir, number, stories, review, st) {
  mkdirSync(dirname(sprintFile(agileDir(dir), number)), { recursive: true });
  writeFileSync(sprintFile(agileDir(dir), number), JSON.stringify({ number, epic: '', stories, status: st, review }, null, 2) + '\n');
}

test('a story walks backlog, ready, in-progress, review, back to in-progress, review and done', (t) => {
  const dir = world(t);
  assert.equal(status(dir, 'ST-1'), 'backlog');
  let before = 'backlog';
  for (const to of ['ready', 'in-progress', 'review', 'in-progress', 'review', 'done']) {
    if (to === 'in-progress' && before === 'ready') sprintOf(dir, 'ST-1');
    const got = to === 'done' ? rule(dir, 'ST-1') : move(dir, 'ST-1', to);
    assert.equal(got.ok, true, `${before} to ${to}: ${got.detail}`);
    assert.deepEqual([got.before, got.after], [before, to]);
    assert.equal(status(dir, 'ST-1'), to);
    before = to;
  }
});

test('every move the table does not allow is refused with the record byte-identical', (t) => {
  const dir = world(t);
  const allowed = new Set(['backlog>ready', 'ready>in-progress', 'in-progress>review', 'review>in-progress']);
  for (const from of STORY_STATUSES) {
    setStatus(dir, 'ST-1', from);
    const before = bytes(dir, 'ST-1');
    for (const to of STORY_STATUSES.filter((to) => !allowed.has(`${from}>${to}`))) {
      const got = move(dir, 'ST-1', to);
      assert.equal(got.ok, false, `${from} to ${to}`);
      assert.equal(bytes(dir, 'ST-1'), before, `${from} to ${to}`);
    }
  }
  const kept = bytes(dir, 'ST-1');
  assert.equal(move(dir, 'ST-1', 'doing').ok, false);
  assert.equal(bytes(dir, 'ST-1'), kept);
});

test('story move --to done is refused from each of the five statuses with the record byte-identical and a hint that names the result call', (t) => {
  const dir = world(t);
  for (const from of STORY_STATUSES) {
    setStatus(dir, 'ST-1', from);
    const before = bytes(dir, 'ST-1');
    const got = move(dir, 'ST-1', 'done');
    assert.deepEqual([got.ok, got.reason], [false, 'bad-move'], from);
    assert.match(got.hint, /story result/, from);
    assert.equal(bytes(dir, 'ST-1'), before, from);
  }
});

test('a story in review stays there through story move --to done and a story edit naming status, and only the result call moves it', (t) => {
  const dir = world(t);
  setStatus(dir, 'ST-1', 'review');
  const before = bytes(dir, 'ST-1');
  assert.equal(move(dir, 'ST-1', 'done').ok, false);
  const edit = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, { status: 'done' }));
  assert.equal(edit.ok, false);
  assert.equal(bytes(dir, 'ST-1'), before);
  assert.deepEqual([rule(dir, 'ST-1', ['fail']).after, status(dir, 'ST-1')], ['in-progress', 'in-progress']);
  assert.equal(move(dir, 'ST-1', 'review').ok, true);
  assert.deepEqual([rule(dir, 'ST-1').after, status(dir, 'ST-1')], ['done', 'done']);
});

test('a record broken by hand into invalid JSON is refused and its bytes stay', (t) => {
  const dir = world(t);
  writeFileSync(file(dir, 'ST-1'), '{not json');
  const got = move(dir, 'ST-1', 'ready');
  assert.equal(got.ok, false);
  assert.equal(got.reason, 'invalid-record');
  assert.equal(bytes(dir, 'ST-1'), '{not json');
});

test('a sent-back sprint in review returns a story to ready from done, naming that sprint, and nothing else does', (t) => {
  const dir = world(t, 2);
  setStatus(dir, 'ST-1', 'done');
  sprintByHand(dir, 2, ['ST-2'], 'sent-back', 'in-review');
  sprintByHand(dir, 3, ['ST-1'], '', 'in-review');
  sprintByHand(dir, 4, ['ST-1'], 'sent-back', 'closed');
  const kept = bytes(dir, 'ST-1');
  for (const args of [[], ['--sprint', '2'], ['--sprint', '3'], ['--sprint', '4']]) {
    const got = move(dir, 'ST-1', 'ready', ...args);
    assert.equal(got.ok, false, args.join(' '));
    assert.equal(bytes(dir, 'ST-1'), kept, args.join(' '));
  }
  sprintByHand(dir, 1, ['ST-1'], 'sent-back', 'in-review');
  const got = move(dir, 'ST-1', 'ready', '--sprint', '1');
  assert.deepEqual([got.ok, got.before, got.after], [true, 'done', 'ready']);
  assert.equal(status(dir, 'ST-1'), 'ready');
});

test('a story sent back to ready reads with no range, mark or result, and its record keeps that build under the sprint it went back from', (t) => {
  const dir = world(t);
  const built = { range: [{ first: 'a'.repeat(40), last: 'b'.repeat(40) }], no_commit: true, result: '1. pass: checked' };
  writeFileSync(file(dir, 'ST-1'), JSON.stringify({ ...JSON.parse(bytes(dir, 'ST-1')), status: 'done', ...built }, null, 2) + '\n');
  sprintByHand(dir, 3, ['ST-1'], 'sent-back', 'in-review');
  const had = JSON.parse(bytes(dir, 'ST-1'));
  assert.equal(move(dir, 'ST-1', 'ready', '--sprint', '3').ok, true);
  assert.deepEqual(JSON.parse(bytes(dir, 'ST-1')), { ...had, status: 'ready', range: [], no_commit: false, result: '', went_back: [{ sprint: 3, ...built }] });
});

test('a story sent back to ready has its plan to check again', (t) => {
  const dir = world(t);
  writeFileSync(file(dir, 'ST-1'), JSON.stringify({ ...JSON.parse(bytes(dir, 'ST-1')), status: 'done', plan: 'p', planned: true }, null, 2) + '\n');
  sprintByHand(dir, 3, ['ST-1'], 'sent-back', 'in-review');
  assert.equal(move(dir, 'ST-1', 'ready', '--sprint', '3').ok, true);
  assert.equal(JSON.parse(bytes(dir, 'ST-1')).planned, false);
});

test('a story waits for the stories it builds on, and a story that builds on nothing moves on its own', (t) => {
  const dir = world(t, 3, { 2: ['ST-1'] });
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(move(dir, id, 'ready').ok, true);
  sprintOf(dir, 'ST-1', 'ST-2', 'ST-3');
  const kept = bytes(dir, 'ST-2');
  const waiting = move(dir, 'ST-2', 'in-progress');
  assert.equal(waiting.ok, false);
  assert.match(waiting.detail, /ST-1/);
  assert.equal(bytes(dir, 'ST-2'), kept);
  assert.equal(move(dir, 'ST-3', 'in-progress').ok, true);
  assert.equal(status(dir, 'ST-2'), 'ready');
  for (const to of ['in-progress', 'review']) assert.equal(move(dir, 'ST-1', to).ok, true);
  assert.equal(rule(dir, 'ST-1').ok, true);
  assert.equal(move(dir, 'ST-2', 'in-progress').ok, true);
});

test('a ready story no open sprint holds is refused its move to in-progress with the record and the backlog untouched, and moves once a sprint takes it', (t) => {
  const dir = world(t);
  assert.equal(move(dir, 'ST-1', 'ready').ok, true);
  sprintByHand(dir, 1, ['ST-1'], 'sent-back', 'closed');
  const [record, backlog] = [bytes(dir, 'ST-1'), readFileSync(backlogFile(agileDir(dir)), 'utf8')];
  const got = move(dir, 'ST-1', 'in-progress');
  assert.deepEqual([got.ok, got.reason], [false, 'no-sprint']);
  assert.equal(bytes(dir, 'ST-1'), record);
  assert.equal(readFileSync(backlogFile(agileDir(dir)), 'utf8'), backlog);
  sprintOf(dir, 'ST-1');
  assert.equal(move(dir, 'ST-1', 'in-progress').ok, true);
  assert.equal(status(dir, 'ST-1'), 'in-progress');
});

test('two story moves to review started at once on an in-progress story give one success and one refusal', async (t) => {
  const dir = world(t);
  setStatus(dir, 'ST-1', 'in-progress');
  const one = () => new Promise((res) => {
    const p = spawn('node', [AGILE_BIN, 'story', 'move', '--id', 'ST-1', '--to', 'review', '--dir', dir], { env: ENV(dir), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => res(JSON.parse(out)));
  });
  const both = [one(), one()];
  const got = await Promise.all(both);
  assert.deepEqual(got.map((g) => g.ok).sort(), [false, true]);
  assert.equal(status(dir, 'ST-1'), 'review');
});

test('two processes moving twenty in-progress stories to review in lockstep give one success per story', async (t) => {
  const dir = world(t, 20);
  for (let n = 1; n <= 20; n++) setStatus(dir, `ST-${n}`, 'in-progress');
  const lib = pathToFileURL(join(HERE, '..', 'cadence-core', 'bin', 'lib', 'agile-records.mjs')).href;
  const t0 = Date.now() + 500;
  // both children spin to the same clock slot per story, so without the lock their read-check-write windows overlap
  const code = `import { moveStory } from ${JSON.stringify(lib)};
    const ok = [];
    for (let i = 1; i <= 20; i++) {
      while (Date.now() < ${t0} + i * 15) { /* wait for the slot */ }
      if (moveStory(process.argv[1], 'ST-' + i, 'review').ok) ok.push(i);
    }
    console.log(JSON.stringify(ok));`;
  const child = () => new Promise((res) => {
    const p = spawn('node', ['--input-type=module', '-e', code, agileDir(dir)], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => res(JSON.parse(out)));
  });
  const both = [child(), child()];
  const got = (await Promise.all(both)).flat().sort((a, b) => a - b);
  assert.deepEqual(got, Array.from({ length: 20 }, (_, i) => i + 1));
});

const add = (dir, body) => cli(dir, 'story', 'add', '--payload', payload(dir, body));
const edit = (dir, id, body) => cli(dir, 'story', 'edit', '--id', id, '--payload', payload(dir, body));
const stories = (dir) => readdirSync(join(agileDir(dir), 'stories')).sort();

test('a backlog story short of D-24 is refused the move to ready, naming each gap, with its file byte-identical', (t) => {
  const dir = world(t);
  const gaps = [
    [{ acceptance: [] }, [/no acceptance line/]],
    [{ files: [] }, [/files list is empty/]],
    [{ size: '' }, [/no size/]],
    [{ size: 'L' }, [/size is L/]],
    [{ acceptance: [], files: [], size: 'L' }, [/no acceptance line/, /files list is empty/, /size is L/]],
  ];
  for (const [gap, shown] of gaps) {
    const made = add(dir, { ...story(), ...gap });
    assert.equal(made.ok, true, JSON.stringify(made));
    const before = bytes(dir, made.record.id);
    const got = move(dir, made.record.id, 'ready');
    assert.deepEqual([got.ok, got.reason], [false, 'not-refined'], JSON.stringify(gap));
    for (const re of shown) assert.match(got.detail, re);
    assert.equal(bytes(dir, made.record.id), before);
  }
  const last = add(dir, story(['ST-1'])).record.id;
  writeFileSync(file(dir, 'ST-1'), '{not json');
  const kept = bytes(dir, last);
  const got = move(dir, last, 'ready');
  assert.deepEqual([got.ok, got.reason], [false, 'not-refined']);
  assert.match(got.detail, /ST-1/);
  assert.equal(bytes(dir, last), kept);
});

test('a story with an acceptance line, a file, size M and builds-on that is empty or a real story moves to ready', (t) => {
  const dir = world(t);
  const base = { ...story(), size: 'M' };
  const alone = add(dir, base).record.id;
  const onOne = add(dir, { ...base, builds_on: ['ST-1'] }).record.id;
  for (const id of [alone, onOne]) assert.equal(move(dir, id, 'ready').ok, true, id);
});

test('size L is accepted on a backlog story, and XL or an item in the payload is refused by add and edit with nothing written', (t) => {
  const dir = world(t);
  const made = add(dir, { ...story(), size: 'L' });
  assert.equal(made.record.size, 'L');
  assert.equal(cli(dir, 'story', 'show', '--id', made.record.id).record.size, 'L');
  assert.equal(edit(dir, 'ST-1', { size: 'L' }).ok, true);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-1').record.size, 'L');
  const listed = stories(dir);
  const kept = bytes(dir, 'ST-1');
  for (const bad of [{ size: 'XL' }, { item: 'BL-1' }]) {
    const got = edit(dir, 'ST-1', bad);
    assert.equal(got.ok, false, JSON.stringify(bad));
    assert.equal(add(dir, { ...story(), ...bad }).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(stories(dir), listed);
  assert.equal(bytes(dir, 'ST-1'), kept);
});

test('a ready story edited to size L or to an empty files list is refused, and a backlog story takes the same L', (t) => {
  const dir = world(t, 2);
  assert.equal(move(dir, 'ST-1', 'ready').ok, true);
  const kept = bytes(dir, 'ST-1');
  for (const bad of [{ size: 'L' }, { files: [] }]) {
    const got = edit(dir, 'ST-1', bad);
    assert.deepEqual([got.ok, got.reason], [false, 'not-refined'], JSON.stringify(bad));
    assert.equal(bytes(dir, 'ST-1'), kept);
  }
  assert.equal(edit(dir, 'ST-2', { size: 'L' }).ok, true);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-2').record.size, 'L');
});

test('a story file with every field but size and item reads with both empty, an edit writes both, and a file short of another field is refused', (t) => {
  const dir = world(t, 2);
  const old = (id) => { const { size, item, ...rest } = JSON.parse(bytes(dir, id)); return rest; };
  writeFileSync(file(dir, 'ST-1'), JSON.stringify(old('ST-1'), null, 2) + '\n');
  const read = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.deepEqual([read.ok, read.record.size, read.record.item], [true, '', '']);
  const edited = edit(dir, 'ST-1', { plan: 'p' });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const written = JSON.parse(bytes(dir, 'ST-1'));
  assert.deepEqual([written.size, written.item, written.plan], ['', '', 'p']);
  const { delivers, ...short } = old('ST-2');
  writeFileSync(file(dir, 'ST-2'), JSON.stringify(short));
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-2').ok, false);
  assert.equal(edit(dir, 'ST-2', { plan: 'p' }).ok, false);
});

test('a held ready story is refused its move to ready from a sprint that is not sent back, and the backlog keeps its bytes', (t) => {
  const dir = world(t);
  assert.equal(move(dir, 'ST-1', 'ready').ok, true);
  writeFileSync(file(dir, 'ST-1'), JSON.stringify({ ...JSON.parse(bytes(dir, 'ST-1')), held: 'too big' }, null, 2) + '\n');
  sprintByHand(dir, 1, ['ST-1'], '', 'in-review');
  const [record, backlog] = [bytes(dir, 'ST-1'), readFileSync(backlogFile(agileDir(dir)), 'utf8')];
  for (const args of [['--sprint', '1'], []]) {
    const got = move(dir, 'ST-1', 'ready', ...args);
    assert.equal(got.ok, false, args.join(' '));
    assert.equal(bytes(dir, 'ST-1'), record);
    assert.equal(readFileSync(backlogFile(agileDir(dir)), 'utf8'), backlog);
  }
});
