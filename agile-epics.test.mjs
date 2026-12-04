// Zero-dep tests for the user's close of an epic: refused while a story of it is unfinished, and nothing else closes one.
// Run: node --test tests/agile-epics.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, epicFile } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE_BIN = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };

/** One agile.mjs call, answered as the JSON object it prints. */
function cli(dir, ...args) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO };
  const r = spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env });
  return JSON.parse(r.stdout);
}

let seq = 0;
function payload(dir, body) {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
}

/** Epics E-02 and E-03, with ST-1 and ST-2 in E-02 and ST-3 in E-03. */
function world(t) {
  const dir = answerSetup(join(scratch('cad-epics-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  for (const id of ['E-02', 'E-03']) assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id, name: id, outcome: 'o' })).ok, true);
  for (const epic of ['E-02', 'E-02', 'E-03']) {
    assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], epic, size: 'S' })).ok, true);
  }
  return dir;
}

/** The result call for a story in review: a pass for each acceptance line, the only call that moves a story to done. */
function pass(dir, id) {
  const { acceptance: lines, range } = cli(dir, 'story', 'show', '--id', id).record;
  return cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, { built: range.at(-1)?.last ?? '', lines: lines.map((line) => ({ line, ruling: 'pass', showed: 'checked' })) }));
}

/** A story walked to `to`; a sprint of its own takes it before it starts, since only a sprint's build moves a story to in-progress. */
function walkTo(dir, id, to) {
  for (const step of ['ready', 'in-progress', 'review', 'done']) {
    if (step === 'in-progress') {
      const epic = cli(dir, 'story', 'show', '--id', id).record.epic;
      assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic, stories: [id] })).ok, true, `${id} into a sprint`);
    }
    assert.equal((step === 'done' ? pass(dir, id) : cli(dir, 'story', 'move', '--id', id, '--to', step)).ok, true, `${id} to ${step}`);
    if (step === to) return;
  }
}

const epicBytes = (dir, id) => readFileSync(epicFile(agileDir(dir), id), 'utf8');
const epicStatus = (dir, id) => cli(dir, 'epic', 'show', '--id', id).record.status;
const close = (dir, id) => cli(dir, 'epic', 'close', '--id', id);

test('an epic closes only once every one of its stories is done, and a story reaching done leaves it open', (t) => {
  const dir = world(t);
  walkTo(dir, 'ST-1', 'done');
  walkTo(dir, 'ST-2', 'review');
  const before = epicBytes(dir, 'E-02');
  const refused = close(dir, 'E-02');
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /ST-2/);
  assert.doesNotMatch(refused.detail, /ST-1/);
  assert.equal(epicBytes(dir, 'E-02'), before);
  assert.equal(pass(dir, 'ST-2').ok, true);
  assert.equal(epicStatus(dir, 'E-02'), 'open');
  const closed = close(dir, 'E-02');
  assert.deepEqual([closed.ok, closed.before, closed.after], [true, 'open', 'done']);
  assert.equal(epicStatus(dir, 'E-02'), 'done');
});

test("another epic's unfinished story does not block the close", (t) => {
  const dir = world(t);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-3').record.status, 'backlog');
  assert.equal(close(dir, 'E-02').ok, true);
});

test('closing an epic that is already done is refused', (t) => {
  const dir = world(t);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(close(dir, 'E-02').ok, true);
  const before = epicBytes(dir, 'E-02');
  const again = close(dir, 'E-02');
  assert.equal(again.ok, false);
  assert.match(again.detail, /already done/);
  assert.equal(epicBytes(dir, 'E-02'), before);
});

/** Epics E-02 and E-03, the item BL-1 of E-02 and the item BL-2 of E-03, no stories. */
function itemsWorld(t) {
  const dir = answerSetup(join(scratch('cad-epics-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  for (const id of ['E-02', 'E-03']) assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id, name: id, outcome: 'o' })).ok, true);
  for (const epic of ['E-02', 'E-03']) assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: `item of ${epic}`, epic })).ok, true);
  return dir;
}

test('an epic is not closed while the backlog lists one of its items', (t) => {
  const dir = itemsWorld(t);
  const before = epicBytes(dir, 'E-02');
  const refused = close(dir, 'E-02');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'not-done');
  assert.match(refused.detail, /BL-1/);
  assert.doesNotMatch(refused.detail, /BL-2/);
  assert.equal(epicBytes(dir, 'E-02'), before);
});

test('once its item is cut and the story is done the epic closes, with another epic\'s item still uncut', (t) => {
  const dir = itemsWorld(t);
  const cut = cli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payload(dir, { stories: [{ delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], size: 'S' }] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  assert.equal(close(dir, 'E-02').ok, false);
  walkTo(dir, cut.record[0].id, 'done');
  assert.equal(close(dir, 'E-02').ok, true);
  assert.equal(epicStatus(dir, 'E-02'), 'done');
});
