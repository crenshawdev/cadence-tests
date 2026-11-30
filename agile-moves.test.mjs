// Zero-dep tests for a story's status moves: the transition table, the send-back arm, the wait on builds-on and the lock.
// Run: node --test tests/agile-moves.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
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

const story = (builds_on = []) => ({ delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on, epic: '' });

/** A started project holding `count` standalone stories, ST-1 ... ST-count, with the builds-on lists `lists` names by number. */
function world(t, count = 1, lists = {}) {
  const dir = answerSetup(join(scratch('cad-moves-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  for (let n = 1; n <= count; n++) assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, story(lists[n] ?? []))).ok, true);
  return dir;
}

const move = (dir, id, to, ...more) => cli(dir, 'story', 'move', '--id', id, '--to', to, ...more);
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
    const got = move(dir, 'ST-1', to);
    assert.equal(got.ok, true, `${before} to ${to}: ${got.detail}`);
    assert.deepEqual([got.before, got.after], [before, to]);
    assert.equal(status(dir, 'ST-1'), to);
    before = to;
  }
});

test('every move the table does not allow is refused with the record byte-identical', (t) => {
  const dir = world(t);
  const allowed = new Set(['backlog>ready', 'ready>in-progress', 'in-progress>review', 'review>done', 'review>in-progress']);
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

test('a story waits for the stories it builds on, and a story that builds on nothing moves on its own', (t) => {
  const dir = world(t, 3, { 2: ['ST-1'] });
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(move(dir, id, 'ready').ok, true);
  const kept = bytes(dir, 'ST-2');
  const waiting = move(dir, 'ST-2', 'in-progress');
  assert.equal(waiting.ok, false);
  assert.match(waiting.detail, /ST-1/);
  assert.equal(bytes(dir, 'ST-2'), kept);
  assert.equal(move(dir, 'ST-3', 'in-progress').ok, true);
  assert.equal(status(dir, 'ST-2'), 'ready');
  for (const to of ['in-progress', 'review', 'done']) assert.equal(move(dir, 'ST-1', to).ok, true);
  assert.equal(move(dir, 'ST-2', 'in-progress').ok, true);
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
