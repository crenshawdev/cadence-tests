// Zero-dep tests for the sprint record: the one-epic rule, the standalone exception, the one-open-sprint rule and the counter.
// Run: node --test tests/agile-sprints.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree, scratch } from './planning.test.mjs';
import { agileDir, backlogFile, sprintFile, sprintRetroFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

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
/** A payload file beside the planning folder. */
function payload(dir, body) {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
}

const story = (epic) => ({ delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], epic, size: 'S' });
const sprintAdd = (dir, body) => cli(dir, 'sprint', 'add', '--payload', payload(dir, body));
const addStory = (dir, sprint, id) => cli(dir, 'sprint', 'add-story', '--id', String(sprint), '--story', id);
/** Each story moved from backlog to ready, since sprint add takes only ready stories. */
const ready = (dir, ...ids) => { for (const id of ids) assert.equal(cli(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true, `${id} to ready`); };

/** A started project with epics E-02 and E-03, and ready stories ST-1 ST-2 ST-5 (E-02), ST-3 (E-03), ST-4 (standalone). */
function world(t) {
  const dir = answerSetup(join(scratch('cad-sprints-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  for (const id of ['E-02', 'E-03']) assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id, name: id, outcome: 'o' })).ok, true);
  for (const epic of ['E-02', 'E-02', 'E-03', '', 'E-02']) assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, story(epic))).ok, true);
  ready(dir, 'ST-1', 'ST-2', 'ST-3', 'ST-4', 'ST-5');
  return dir;
}

const sprintDirs = (dir) => readdirSync(join(agileDir(dir), 'sprints')).sort();
const bytes = (dir, n) => readFileSync(sprintFile(agileDir(dir), n), 'utf8');

test('a sprint of one epic is written and read back, and the next sprint is the next number', (t) => {
  const dir = world(t);
  const made = sprintAdd(dir, { epic: 'E-02', stories: ['ST-1', 'ST-2'] });
  assert.deepEqual(made, { ok: true, record: { number: 1, epic: 'E-02', stories: ['ST-1', 'ST-2'], status: 'planned', review: '', branch: '', done_when: [] } });
  assert.deepEqual(cli(dir, 'sprint', 'show', '--id', '1'), made);
  assert.deepEqual(sprintDirs(dir), ['1']);
  assert.equal(sprintAdd(dir, { epic: 'E-03', stories: [] }).record.number, 2);
});

/** Replace sprint 1's file with `rec` as a hand edit or an older Cadence would have left it; its text. */
function seedSprint(dir, rec) {
  const text = `${JSON.stringify(rec, null, 2)}\n`;
  writeFileSync(sprintFile(agileDir(dir), 1), text);
  return text;
}
const FIVE = { number: 1, epic: 'E-02', stories: ['ST-1'], status: 'planned', review: '' };

test('a sprint file written before the done_when field reads with it empty, and the read leaves the file as it was', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  const text = seedSprint(dir, { ...FIVE, branch: 'release/v5.0-sprint-1' });
  assert.deepEqual(cli(dir, 'sprint', 'show', '--id', '1'), { ok: true, record: { ...FIVE, branch: 'release/v5.0-sprint-1', done_when: [] } });
  assert.equal(bytes(dir, 1), text);
});

test('a sprint file written before the branch field reads with it empty, and the read leaves the file as it was', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  const text = seedSprint(dir, FIVE);
  assert.deepEqual(cli(dir, 'sprint', 'show', '--id', '1'), { ok: true, record: { ...FIVE, branch: '', done_when: [] } });
  assert.equal(bytes(dir, 1), text);
});

test('a sprint file whose branch is not a branch name or empty is refused as invalid-record', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  for (const branch of ['-D', 'a b', 7, null]) {
    seedSprint(dir, { ...FIVE, branch });
    const got = cli(dir, 'sprint', 'show', '--id', '1');
    assert.deepEqual([got.ok, got.reason], [false, 'invalid-record'], JSON.stringify(branch));
    assert.match(got.detail, /field branch/);
  }
});

test('the branch name a sprint holds survives add-story and a move', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  seedSprint(dir, { ...FIVE, branch: 'release/v5.0-sprint-1' });
  const added = addStory(dir, 1, 'ST-2');
  assert.deepEqual([added.ok, added.record.branch, added.record.stories], [true, 'release/v5.0-sprint-1', ['ST-1', 'ST-2']], JSON.stringify(added));
  const moved = cli(dir, 'sprint', 'move', '--id', '1', '--to', 'building');
  assert.deepEqual([moved.ok, moved.record.status, moved.record.branch], [true, 'building', 'release/v5.0-sprint-1'], JSON.stringify(moved));
  assert.equal(JSON.parse(bytes(dir, 1)).branch, 'release/v5.0-sprint-1');
});

test('a story of another epic is refused naming both epics, and a standalone story is listed', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  const before = bytes(dir, 1);
  const got = addStory(dir, 1, 'ST-3');
  assert.equal(got.ok, false);
  assert.match(got.detail, /E-02/);
  assert.match(got.detail, /E-03/);
  assert.equal(bytes(dir, 1), before);
  assert.deepEqual(addStory(dir, 1, 'ST-4').record.stories, ['ST-1', 'ST-4']);
});

test('a sprint made with a story of another epic is refused and leaves no sprint folder', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  const got = sprintAdd(dir, { epic: 'E-02', stories: ['ST-2', 'ST-3', 'ST-5'] });
  assert.equal(got.ok, false);
  assert.match(got.detail, /E-02.*E-03|E-03.*E-02/);
  assert.deepEqual(sprintDirs(dir), ['1']);
});

test('a sprint with no epic takes standalone stories and refuses an epic story', (t) => {
  const dir = world(t);
  assert.equal(sprintAdd(dir, { stories: ['ST-4'] }).ok, true);
  const got = addStory(dir, 1, 'ST-1');
  assert.equal(got.ok, false);
  assert.match(got.detail, /E-02/);
});

test('an unknown story and a story the sprint already lists are refused', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  const before = bytes(dir, 1);
  const unknown = addStory(dir, 1, 'ST-99');
  assert.equal(unknown.ok, false);
  assert.match(unknown.detail, /ST-99/);
  const twice = addStory(dir, 1, 'ST-1');
  assert.equal(twice.ok, false);
  assert.match(twice.detail, /ST-1/);
  assert.equal(bytes(dir, 1), before);
});

test('a sprint naming an epic with no record is refused naming it, and no folder is made', (t) => {
  const dir = world(t);
  const got = sprintAdd(dir, { epic: 'E-09', stories: [] });
  assert.equal(got.ok, false);
  assert.match(got.detail, /E-09/);
  assert.equal(lstatSync(join(agileDir(dir), 'sprints'), { throwIfNoEntry: false }), undefined);
});

test('sprint add with a story still in the backlog is not-ready, makes no sprint folder and writes nothing, and once it is ready the same set is made', (t) => {
  const dir = world(t);
  const late = cli(dir, 'story', 'add', '--payload', payload(dir, story('E-02'))).record.id;
  const before = fileTree(agileDir(dir));
  const refused = sprintAdd(dir, { epic: 'E-02', stories: ['ST-1', late] });
  assert.deepEqual([refused.ok, refused.reason], [false, 'not-ready'], JSON.stringify(refused));
  assert.match(refused.detail, new RegExp(`${late} is backlog`));
  assert.doesNotMatch(refused.detail, /ST-1\b/);
  assert.equal(lstatSync(join(agileDir(dir), 'sprints'), { throwIfNoEntry: false }), undefined);
  assert.deepEqual(fileTree(agileDir(dir)), before);
  ready(dir, late);
  const made = sprintAdd(dir, { epic: 'E-02', stories: ['ST-1', late] });
  assert.deepEqual([made.ok, made.record.number, made.record.stories], [true, 1, ['ST-1', late]], JSON.stringify(made));
});

test('a story another sprint that is not closed lists is refused, naming that sprint', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-2'] });
  const before = bytes(dir, 2);
  const made = sprintAdd(dir, { epic: 'E-02', stories: ['ST-5', 'ST-1'] });
  assert.equal(made.ok, false);
  assert.match(made.detail, /sprint 1\b/);
  const added = addStory(dir, 2, 'ST-1');
  assert.equal(added.ok, false);
  assert.match(added.detail, /sprint 1\b/);
  assert.equal(bytes(dir, 2), before);
  assert.deepEqual(sprintDirs(dir), ['1', '2']);
});

test('two sprint adds started at once get sprints 1 and 2', async (t) => {
  const dir = world(t);
  const one = (body) => new Promise((res) => {
    const p = spawn('node', [AGILE_BIN, 'sprint', 'add', '--payload', payload(dir, body), '--dir', dir], { env: ENV(dir), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => res(JSON.parse(out)));
  });
  const both = [one({ epic: 'E-02', stories: ['ST-1'] }), one({ epic: 'E-03', stories: ['ST-3'] })];
  const got = await Promise.all(both);
  assert.deepEqual(got.map((g) => g.ok), [true, true]);
  assert.deepEqual(got.map((g) => g.record.number).sort(), [1, 2]);
  assert.deepEqual(sprintDirs(dir), ['1', '2']);
});

// ---- the sprint's state moves ----

const storyMove = (dir, id, to, ...more) => cli(dir, 'story', 'move', '--id', id, '--to', to, ...more);
const sprintMove = (dir, n, to) => cli(dir, 'sprint', 'move', '--id', String(n), '--to', to);
const sprintStatus = (dir, n) => cli(dir, 'sprint', 'show', '--id', String(n)).record.status;

/** The result call for a story in review: a pass for each acceptance line, the only call that moves a story to done. */
function pass(dir, id) {
  const { acceptance: lines, range } = cli(dir, 'story', 'show', '--id', id).record;
  return cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, { built: range.at(-1)?.last ?? '', lines: lines.map((line) => ({ line, ruling: 'pass', showed: 'checked' })) }));
}

/** A sprint's story walked from ready to `to` through the script. */
function walkTo(dir, id, to) {
  for (const step of ['in-progress', 'review', 'done']) {
    assert.equal((step === 'done' ? pass(dir, id) : storyMove(dir, id, step)).ok, true, `${id} to ${step}`);
    if (step === to) return;
  }
}

/** A sprint's review outcome, set by hand: E-08 owns the writer. */
function setReview(dir, n, review) {
  writeFileSync(sprintFile(agileDir(dir), n), JSON.stringify({ ...JSON.parse(bytes(dir, n)), review }, null, 2) + '\n');
}

/** A sprint's retrospective, written by hand: E-09 owns the writer. */
function writeRetro(dir, n) {
  writeFileSync(sprintRetroFile(agileDir(dir), n), '{}\n');
}

/** Sprint 1 of ST-1 and ST-2 (E-02), moved to building. */
function building(dir) {
  assert.equal(sprintAdd(dir, { epic: 'E-02', stories: ['ST-1', 'ST-2'] }).ok, true);
  assert.equal(sprintMove(dir, 1, 'building').ok, true);
}

test('a building sprint moves to in review only once every story it lists is done, naming the ones that are not', (t) => {
  const dir = world(t);
  building(dir);
  walkTo(dir, 'ST-1', 'done');
  walkTo(dir, 'ST-2', 'review');
  const before = bytes(dir, 1);
  const got = sprintMove(dir, 1, 'in-review');
  assert.equal(got.ok, false);
  assert.match(got.detail, /ST-2/);
  assert.doesNotMatch(got.detail, /ST-1/);
  assert.equal(bytes(dir, 1), before);
  assert.equal(pass(dir, 'ST-2').ok, true);
  const moved = sprintMove(dir, 1, 'in-review');
  assert.deepEqual([moved.ok, moved.before, moved.after], [true, 'building', 'in-review']);
});

test('a building sprint moves to in review with a story held for it, and a story the hold does not cover still refuses the move', (t) => {
  const dir = world(t);
  building(dir);
  walkTo(dir, 'ST-1', 'done');
  assert.equal(cli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'too big').ok, true);
  assert.equal(addStory(dir, 1, 'ST-4').ok, true);
  const before = bytes(dir, 1);
  const got = sprintMove(dir, 1, 'in-review');
  assert.deepEqual([got.ok, got.reason], [false, 'not-done']);
  assert.match(got.detail, /ST-4 \(ready\)/);
  assert.doesNotMatch(got.detail, /ST-2/);
  assert.equal(bytes(dir, 1), before);
  assert.equal(cli(dir, 'story', 'hold', '--id', 'ST-4', '--why', 'too big too').ok, true);
  const moved = sprintMove(dir, 1, 'in-review');
  assert.deepEqual([moved.ok, moved.before, moved.after], [true, 'building', 'in-review']);
});

test('closing is refused without an outcome and a retrospective, and goes through with both', (t) => {
  const dir = world(t);
  building(dir);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  const before = bytes(dir, 1);
  const refuse = () => { assert.equal(sprintMove(dir, 1, 'closed').ok, false); assert.equal(bytes(dir, 1), before); };
  refuse();
  setReview(dir, 1, 'accepted');
  const outcomeOnly = bytes(dir, 1);
  assert.equal(sprintMove(dir, 1, 'closed').ok, false);
  assert.equal(bytes(dir, 1), outcomeOnly);
  setReview(dir, 1, '');
  writeRetro(dir, 1);
  refuse();
  setReview(dir, 1, 'accepted');
  const closed = sprintMove(dir, 1, 'closed');
  assert.deepEqual([closed.ok, closed.after], [true, 'closed']);
  assert.equal(sprintStatus(dir, 1), 'closed');
});

test('a sprint sent back returns ST-1 to ready, and an outcome rewritten to accepted then cannot close it', (t) => {
  const dir = world(t);
  building(dir);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  setReview(dir, 1, 'sent-back');
  assert.equal(storyMove(dir, 'ST-1', 'ready', '--sprint', '1').ok, true);
  setReview(dir, 1, 'accepted');
  writeRetro(dir, 1);
  const before = bytes(dir, 1);
  const got = sprintMove(dir, 1, 'closed');
  assert.equal(got.ok, false);
  assert.match(got.detail, /ST-1/);
  assert.equal(bytes(dir, 1), before);
});

test('an in-review sprint goes back to building, and the moves the table lacks are refused', (t) => {
  const dir = world(t);
  assert.equal(sprintAdd(dir, { epic: 'E-02', stories: [] }).ok, true);
  const planned = bytes(dir, 1);
  for (const to of ['in-review', 'closed', 'planned', 'doing']) assert.equal(sprintMove(dir, 1, to).ok, false, `planned to ${to}`);
  assert.equal(bytes(dir, 1), planned);
  for (const to of ['building', 'in-review']) assert.equal(sprintMove(dir, 1, to).ok, true, to);
  assert.equal(sprintMove(dir, 1, 'building').ok, true);
  assert.equal(sprintStatus(dir, 1), 'building');
  setReview(dir, 1, 'accepted');
  writeRetro(dir, 1);
  for (const to of ['in-review', 'closed']) assert.equal(sprintMove(dir, 1, to).ok, true, to);
  const closed = bytes(dir, 1);
  assert.equal(sprintMove(dir, 1, 'building').ok, false);
  assert.equal(bytes(dir, 1), closed);
});

test('a story added to a sprint in review or closed is refused naming the status, and a kept-open sprint takes adds again', (t) => {
  const dir = world(t);
  assert.equal(sprintAdd(dir, { epic: 'E-02', stories: [] }).ok, true);
  for (const to of ['building', 'in-review']) sprintMove(dir, 1, to);
  const review = bytes(dir, 1);
  const inReview = addStory(dir, 1, 'ST-4');
  assert.equal(inReview.ok, false);
  assert.match(inReview.detail, /in-review/);
  assert.equal(bytes(dir, 1), review);
  setReview(dir, 1, 'accepted');
  writeRetro(dir, 1);
  assert.equal(sprintMove(dir, 1, 'closed').ok, true);
  const closed = bytes(dir, 1);
  const shut = addStory(dir, 1, 'ST-4');
  assert.equal(shut.ok, false);
  assert.match(shut.detail, /closed/);
  assert.equal(bytes(dir, 1), closed);
  assert.equal(sprintAdd(dir, { epic: 'E-02', stories: [] }).record.number, 2);
  for (const to of ['building', 'in-review', 'building']) assert.equal(sprintMove(dir, 2, to).ok, true);
  assert.deepEqual(addStory(dir, 2, 'ST-4').record.stories, ['ST-4']);
});

test('a story of a sprint closed as sent-back goes into a new sprint', (t) => {
  const dir = world(t);
  building(dir);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  setReview(dir, 1, 'sent-back');
  assert.equal(storyMove(dir, 'ST-1', 'ready', '--sprint', '1').ok, true);
  writeRetro(dir, 1);
  assert.equal(sprintMove(dir, 1, 'closed').ok, true);
  const again = sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  assert.deepEqual([again.ok, again.record.number, again.record.stories], [true, 2, ['ST-1']]);
});

test('a sprint sent back to building drops its review outcome, so the next round needs its own before it closes or sends back', (t) => {
  const dir = world(t);
  building(dir);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  setReview(dir, 1, 'sent-back');
  assert.equal(sprintMove(dir, 1, 'building').ok, true);
  assert.equal(cli(dir, 'sprint', 'show', '--id', '1').record.review, '');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  writeRetro(dir, 1);
  const before = bytes(dir, 1);
  const staleSendBack = storyMove(dir, 'ST-1', 'ready', '--sprint', '1');
  assert.equal(staleSendBack.ok, false);
  assert.match(staleSendBack.detail, /not sent-back/);
  const staleClose = sprintMove(dir, 1, 'closed');
  assert.equal(staleClose.ok, false);
  assert.equal(staleClose.reason, 'not-reviewed');
  assert.equal(bytes(dir, 1), before);
});

// ---- the backlog's membership follows the stories' moves ----

/** A started project with the item BL-1 and the standalone ready stories ST-1 and ST-2. */
function waiting(t) {
  const dir = answerSetup(join(scratch('cad-sprints-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'rough' })).ok, true);
  for (let n = 0; n < 2; n++) assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, story(''))).ok, true);
  ready(dir, 'ST-1', 'ST-2');
  return dir;
}
const order = (dir) => cli(dir, 'backlog', 'show').record.map((e) => e.id);
const storyFiles = (dir) => readdirSync(join(agileDir(dir), 'stories')).sort();

test('a story made with story add goes to the bottom of the backlog', (t) => {
  assert.deepEqual(order(waiting(t)), ['BL-1', 'ST-1', 'ST-2']);
});

test('a sprint that takes a story removes it from the backlog, whether it is made with it or adds it later', (t) => {
  const dir = waiting(t);
  assert.equal(sprintAdd(dir, { epic: '', stories: ['ST-1'] }).ok, true);
  assert.deepEqual(order(dir), ['BL-1', 'ST-2']);
  assert.equal(addStory(dir, 1, 'ST-2').ok, true);
  assert.deepEqual(order(dir), ['BL-1']);
});

test('a story a sent-back sprint returns to ready goes to the top of the backlog', (t) => {
  const dir = waiting(t);
  assert.equal(sprintAdd(dir, { epic: '', stories: ['ST-1'] }).ok, true);
  assert.equal(sprintMove(dir, 1, 'building').ok, true);
  walkTo(dir, 'ST-1', 'done');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  setReview(dir, 1, 'sent-back');
  assert.equal(storyMove(dir, 'ST-1', 'ready', '--sprint', '1').ok, true);
  assert.deepEqual(order(dir), ['ST-1', 'BL-1', 'ST-2']);
});

test('a backlog broken by hand refuses story add and sprint add-story naming the file, and writes nothing', (t) => {
  const dir = waiting(t);
  assert.equal(sprintAdd(dir, { epic: '', stories: ['ST-1'] }).ok, true);
  writeFileSync(backlogFile(agileDir(dir)), '{broken');
  const [stories, sprint] = [storyFiles(dir), bytes(dir, 1)];
  for (const got of [cli(dir, 'story', 'add', '--payload', payload(dir, story(''))), addStory(dir, 1, 'ST-2')]) {
    assert.equal(got.ok, false);
    assert.equal(got.detail.includes(backlogFile(agileDir(dir))), true, got.detail);
  }
  assert.deepEqual([storyFiles(dir), bytes(dir, 1)], [stories, sprint]);
  assert.equal(readFileSync(backlogFile(agileDir(dir)), 'utf8'), '{broken');
});

test('with no backlog.json the stories already waiting are listed, and the first write saves that order', (t) => {
  const dir = waiting(t);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, story(''))).ok, true);
  rmSync(backlogFile(agileDir(dir)));
  const hand = (id, status) => { const { size, item, ...old } = JSON.parse(readFileSync(storyRecord(agileDir(dir), id), 'utf8')); writeFileSync(storyRecord(agileDir(dir), id), JSON.stringify({ ...old, status })); };
  hand('ST-1', 'backlog');
  hand('ST-2', 'ready');
  hand('ST-3', 'ready');
  mkdirSync(dirname(sprintFile(agileDir(dir), 1)), { recursive: true });
  writeFileSync(sprintFile(agileDir(dir), 1), JSON.stringify({ number: 1, epic: '', stories: ['ST-3'], status: 'planned', review: '' }));
  assert.deepEqual(order(dir), ['ST-1', 'ST-2']);
  assert.equal(lstatSync(backlogFile(agileDir(dir)), { throwIfNoEntry: false }), undefined);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'rough' })).ok, true);
  assert.deepEqual(JSON.parse(readFileSync(backlogFile(agileDir(dir)), 'utf8')).order, ['ST-1', 'ST-2', 'BL-1']);
});

test('sprint add refuses a story building on one that is neither done nor in the pick, writes nothing, and takes both together', (t) => {
  const dir = world(t);
  const a = cli(dir, 'story', 'add', '--payload', payload(dir, story('E-02'))).record.id;
  const b = cli(dir, 'story', 'add', '--payload', payload(dir, { ...story('E-02'), builds_on: [a] })).record.id;
  ready(dir, a, b);
  const before = readFileSync(backlogFile(agileDir(dir)), 'utf8');
  const refused = sprintAdd(dir, { epic: 'E-02', stories: [b] });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'waiting');
  assert.match(refused.detail, new RegExp(`${b} builds on ${a}`));
  assert.deepEqual(readdirSync(agileDir(dir)).includes('sprints') ? sprintDirs(dir) : [], []);
  assert.equal(readFileSync(backlogFile(agileDir(dir)), 'utf8'), before);
  const made = sprintAdd(dir, { epic: 'E-02', stories: [a, b] });
  assert.deepEqual([made.ok, made.record.status, made.record.stories], [true, 'planned', [a, b]]);
});

const cutItems = (dir, body) => cli(dir, 'backlog', 'cut', '--id', body.id, '--payload', payload(dir, { stories: body.stories }));
const part = (delivers) => ({ delivers, acceptance: [`${delivers} works`], files: [`${delivers}.mjs`], builds_on: [], size: 'S' });
const itemAdd = (dir, name, done_when) => cli(dir, 'backlog', 'add', '--payload', payload(dir, { name, epic: 'E-02', done_when })).record.id;

test('a planned sprint holds one done_when entry per item its stories were cut from, in the order the stories name them, and a move keeps it', (t) => {
  const dir = world(t);
  const first = itemAdd(dir, 'first', ['one', 'two']);
  const second = itemAdd(dir, 'second', ['three']);
  const a = cutItems(dir, { id: first, stories: [part('a'), part('b')] }).record.map((r) => r.id);
  const c = cutItems(dir, { id: second, stories: [part('c')] }).record.map((r) => r.id);
  ready(dir, ...a, ...c);
  const items = JSON.parse(readFileSync(backlogFile(agileDir(dir)), 'utf8')).items;
  // the second item's story is named first, and the standalone ST-4 adds nothing
  const made = sprintAdd(dir, { epic: 'E-02', stories: [c[0], 'ST-4', a[0], a[1]] });
  assert.equal(made.ok, true, JSON.stringify(made));
  const want = [{ item: second, lines: items.find((i) => i.id === second).done_when }, { item: first, lines: items.find((i) => i.id === first).done_when }];
  assert.deepEqual(want.map((e) => e.lines), [['three'], ['one', 'two']]);
  assert.deepEqual(cli(dir, 'sprint', 'show', '--id', '1').record.done_when, want);
  assert.equal(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.deepEqual(cli(dir, 'sprint', 'show', '--id', '1').record.done_when, want);
});

test('an item with no lines, or one the backlog no longer holds, adds no entry and the sprint is still made', (t) => {
  const dir = world(t);
  const empty = itemAdd(dir, 'empty', []);
  const gone = itemAdd(dir, 'gone', ['x']);
  const e = cutItems(dir, { id: empty, stories: [part('e')] }).record[0].id;
  const g = cutItems(dir, { id: gone, stories: [part('g')] }).record[0].id;
  ready(dir, e, g);
  const file = backlogFile(agileDir(dir));
  const back = JSON.parse(readFileSync(file, 'utf8'));
  back.items = back.items.filter((i) => i.id !== gone);
  writeFileSync(file, JSON.stringify(back));
  const made = sprintAdd(dir, { epic: 'E-02', stories: [e, g] });
  assert.deepEqual([made.ok, made.record.stories, made.record.done_when], [true, [e, g], []], JSON.stringify(made));
});

test('a sprint add that carries done_when is refused and makes no sprint folder', (t) => {
  const dir = world(t);
  const got = sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'], done_when: [{ item: 'BL-1', lines: ['x'] }] });
  assert.equal(got.ok, false);
  assert.match(got.detail, /done_when/);
  assert.equal(readdirSync(agileDir(dir)).includes('sprints') ? sprintDirs(dir).length : 0, 0);
});

test('a sprint file whose done_when is not a list of {item, lines} with each item once is refused as invalid-record', (t) => {
  const dir = world(t);
  sprintAdd(dir, { epic: 'E-02', stories: ['ST-1'] });
  const entry = { item: 'BL-1', lines: ['x'] };
  for (const done_when of ['x', [{ ...entry, extra: 1 }], [{ item: 'ST-1', lines: [] }], [{ item: 'BL-1', lines: [1] }], [entry, entry], [{ item: 'BL-1' }]]) {
    seedSprint(dir, { ...FIVE, branch: '', done_when });
    const got = cli(dir, 'sprint', 'show', '--id', '1');
    assert.deepEqual([got.ok, got.reason], [false, 'invalid-record'], JSON.stringify(done_when));
    assert.match(got.detail, /done_when/);
  }
  seedSprint(dir, { ...FIVE, branch: '', done_when: [entry, { item: 'BL-2', lines: [] }] });
  assert.equal(cli(dir, 'sprint', 'show', '--id', '1').ok, true);
});

test('after planning, add-story refuses a story cut from an item and takes a standalone one, and done_when stays as it was', (t) => {
  const dir = world(t);
  const item = itemAdd(dir, 'item', ['one', 'two']);
  const [first, second] = cutItems(dir, { id: item, stories: [part('a'), part('b')] }).record.map((r) => r.id);
  ready(dir, first);
  const made = sprintAdd(dir, { epic: 'E-02', stories: [first] });
  assert.equal(made.ok, true, JSON.stringify(made));
  const sprintBefore = bytes(dir, 1);
  const backlogBefore = readFileSync(backlogFile(agileDir(dir)), 'utf8');
  const refused = addStory(dir, 1, second);
  assert.equal(refused.ok, false);
  assert.ok(!['epic-mismatch', 'story-taken', 'sprint-shut', 'story-listed'].includes(refused.reason), refused.reason);
  assert.match(refused.detail, new RegExp(`${second}.*${item}`));
  assert.ok(refused.hint);
  assert.equal(bytes(dir, 1), sprintBefore);
  assert.equal(readFileSync(backlogFile(agileDir(dir)), 'utf8'), backlogBefore);
  const added = addStory(dir, 1, 'ST-4');
  assert.deepEqual([added.ok, added.record.stories], [true, [first, 'ST-4']], JSON.stringify(added));
  assert.deepEqual(added.record.done_when, made.record.done_when);
});

// ---- fix-inside in one write (D-39): sprint fix-story ----

const FIX_STORY = { delivers: 'the fix', acceptance: ['it holds'], files: ['fix.mjs'], builds_on: [], size: 'S' };
const fixStory = (dir, body, id = '1') => cli(dir, 'sprint', 'fix-story', '--id', String(id), '--payload', payload(dir, body));
const PLANNED = [{ item: 'BL-9', lines: ['it works', 'and again'] }];

/** Sprint 1 in review with ST-1 and ST-2 done, its done_when as planning left it, and the outcome `review` when one is given. */
function inReview(dir, review = '') {
  building(dir);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  writeFileSync(sprintFile(agileDir(dir), 1), `${JSON.stringify({ ...JSON.parse(bytes(dir, 1)), done_when: PLANNED }, null, 2)}\n`);
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  if (review) setReview(dir, 1, review);
}

test('a fix story goes into a sprint in review in one call: the sprint is building with no outcome, the story is last and ready with no epic, no done story changed, and step answers build (AC4)', (t) => {
  const dir = world(t);
  inReview(dir);
  assert.equal(cli(dir, 'step').step, 'review');
  const done = ['ST-1', 'ST-2'].map((id) => readFileSync(storyRecord(agileDir(dir), id), 'utf8'));
  const backlogBefore = cli(dir, 'backlog', 'show');
  const got = fixStory(dir, FIX_STORY);
  assert.equal(got.ok, true, JSON.stringify(got));
  const shown = cli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([shown.status, shown.review, shown.stories], ['building', '', ['ST-1', 'ST-2', 'ST-6']]);
  assert.deepEqual(shown.done_when, PLANNED);
  assert.deepEqual([got.record.id, got.sprint], ['ST-6', shown]);
  const made = cli(dir, 'story', 'show', '--id', 'ST-6').record;
  assert.deepEqual([made.status, made.epic, made.item, made.size], ['ready', '', '', 'S']);
  assert.deepEqual(made, got.record);
  assert.equal(JSON.stringify(cli(dir, 'backlog', 'show')).includes('ST-6'), false);
  assert.deepEqual(cli(dir, 'backlog', 'show').record.order, backlogBefore.record.order);
  assert.deepEqual(['ST-1', 'ST-2'].map((id) => readFileSync(storyRecord(agileDir(dir), id), 'utf8')), done);
  assert.equal(cli(dir, 'step').step, 'build');
});

test('a sprint sent back and still in review goes to building with no outcome, and a second fix story may build on the first (AC4)', (t) => {
  const dir = world(t);
  inReview(dir, 'sent-back');
  assert.equal(fixStory(dir, FIX_STORY).ok, true);
  const shown = cli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([shown.status, shown.review], ['building', '']);
  const second = fixStory(dir, { ...FIX_STORY, delivers: 'more', builds_on: ['ST-6'] });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual([second.record.id, second.sprint.status, second.sprint.stories], ['ST-7', 'building', ['ST-1', 'ST-2', 'ST-6', 'ST-7']]);
});

test('a fix story that is refused writes nothing: the sprint is still in review, and step still answers review', (t) => {
  const dir = world(t);
  inReview(dir);
  const refused = [
    ['a size of L', { ...FIX_STORY, size: 'L' }, 'not-refined'],
    ['no acceptance line', { ...FIX_STORY, acceptance: [] }, 'not-refined'],
    ['a builds-on link to a story with no record', { ...FIX_STORY, builds_on: ['ST-99'] }, 'not-refined'],
    ['an epic key', { ...FIX_STORY, epic: '' }, null],
    ['a key the story add call does not take', { ...FIX_STORY, status: 'ready' }, null],
  ];
  for (const [why, body, reason] of refused) {
    const before = fileTree(agileDir(dir));
    const got = fixStory(dir, body);
    assert.equal(got.ok, false, why);
    if (reason) assert.equal(got.reason, reason, why);
    assert.ok(got.detail && got.hint, why);
    if (why.includes('builds-on')) assert.match(got.detail, /ST-99/);
    assert.deepEqual(fileTree(agileDir(dir)), before, `${why} wrote something`);
    assert.equal(sprintStatus(dir, 1), 'in-review', why);
    assert.equal(cli(dir, 'step').step, 'review', why);
  }
});

test('a fix story is refused when another open sprint already lists the ID it would take, and nothing is written', (t) => {
  const dir = world(t);
  inReview(dir);
  // a dangling member: ST-6 has no story directory, and sprint 2 lists it
  mkdirSync(dirname(sprintFile(agileDir(dir), 2)), { recursive: true });
  writeFileSync(sprintFile(agileDir(dir), 2), `${JSON.stringify({ ...JSON.parse(bytes(dir, 1)), number: 2, status: 'planned', review: '', stories: ['ST-6'], done_when: [] }, null, 2)}\n`);
  const before = fileTree(agileDir(dir));
  const got = fixStory(dir, FIX_STORY);
  assert.deepEqual([got.ok, got.reason], [false, 'story-taken'], JSON.stringify(got));
  assert.match(got.detail, /ST-6.*sprint 2/);
  assert.deepEqual(fileTree(agileDir(dir)), before);
  assert.equal(sprintStatus(dir, 1), 'in-review');
});

test('a planned sprint and a closed sprint are refused, naming their state, and write nothing', (t) => {
  const dir = world(t);
  assert.equal(sprintAdd(dir, { epic: 'E-02', stories: ['ST-1', 'ST-2'] }).ok, true);
  const planned = fileTree(agileDir(dir));
  const got = fixStory(dir, FIX_STORY);
  assert.deepEqual([got.ok, got.reason], [false, 'sprint-shut']);
  assert.match(got.detail, /planned/);
  assert.deepEqual(fileTree(agileDir(dir)), planned);
  assert.equal(sprintMove(dir, 1, 'building').ok, true);
  for (const id of ['ST-1', 'ST-2']) walkTo(dir, id, 'done');
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  setReview(dir, 1, 'accepted');
  writeRetro(dir, 1);
  assert.equal(sprintMove(dir, 1, 'closed').ok, true);
  const closed = fileTree(agileDir(dir));
  const again = fixStory(dir, FIX_STORY);
  assert.deepEqual([again.ok, again.reason], [false, 'sprint-shut']);
  assert.match(again.detail, /closed/);
  assert.deepEqual(fileTree(agileDir(dir)), closed);
});

test('with the agile lock held the fix story call answers agile-locked and writes nothing', (t) => {
  const dir = world(t);
  inReview(dir);
  const before = fileTree(agileDir(dir));
  writeFileSync(join(agileDir(dir), 'agile.lock'), '');
  const got = fixStory(dir, FIX_STORY);
  rmSync(join(agileDir(dir), 'agile.lock'));
  assert.deepEqual([got.ok, got.reason], [false, 'agile-locked'], JSON.stringify(got));
  assert.deepEqual(fileTree(agileDir(dir)), before);
});

// ---- a fix story builds only on a story that is done or in its sprint ----

test('a fix story that builds on a ready story outside the sprint is refused as waiting and writes nothing; one that builds on a story of the sprint, done or not, is taken', (t) => {
  const dir = world(t);
  inReview(dir);
  const before = fileTree(agileDir(dir));
  const got = fixStory(dir, { ...FIX_STORY, builds_on: ['ST-3'] });
  assert.deepEqual([got.ok, got.reason], [false, 'waiting'], JSON.stringify(got));
  assert.match(got.detail, /ST-3 \(ready\)/);
  assert.deepEqual(fileTree(agileDir(dir)), before);
  assert.equal(sprintStatus(dir, 1), 'in-review');
  const onDone = fixStory(dir, { ...FIX_STORY, builds_on: ['ST-1'] });
  assert.equal(onDone.ok, true, JSON.stringify(onDone));
  // sprint 1 is building now, and the fix story ST-6 is ready, not done, but in the sprint
  const onListed = fixStory(dir, { ...FIX_STORY, builds_on: ['ST-6'] });
  assert.equal(onListed.ok, true, JSON.stringify(onListed));
});

// ---- a set of fix stories in one write ----

test('a set of fix stories is one call: consecutive IDs, a place becomes the ID it took, the sprint is building with all of them last, and the answer lists them', (t) => {
  const dir = world(t);
  inReview(dir);
  const got = fixStory(dir, { stories: [FIX_STORY, { ...FIX_STORY, delivers: 'more', builds_on: [1] }] });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.map((r) => r.id), ['ST-6', 'ST-7']);
  assert.deepEqual(got.record[1].builds_on, ['ST-6']);
  const shown = cli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([shown.status, shown.review, shown.stories], ['building', '', ['ST-1', 'ST-2', 'ST-6', 'ST-7']]);
  assert.deepEqual(got.sprint, shown);
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-7').record, got.record[1]);
  assert.equal(JSON.stringify(cli(dir, 'backlog', 'show')).includes('ST-6'), false);
});

test('a set with one story refused is refused whole, naming its place, and no story file is made', (t) => {
  const dir = world(t);
  inReview(dir);
  const before = fileTree(agileDir(dir));
  const got = fixStory(dir, { stories: [FIX_STORY, { ...FIX_STORY, builds_on: ['ST-3'] }] });
  assert.deepEqual([got.ok, got.reason], [false, 'waiting'], JSON.stringify(got));
  assert.match(got.detail, /story 2/);
  assert.deepEqual(fileTree(agileDir(dir)), before);
  assert.equal(sprintStatus(dir, 1), 'in-review');
});

test('a fix story whose builds-on names an ID the same call allocates, a later place or its own, is refused and writes nothing', (t) => {
  const dir = world(t);
  inReview(dir);
  const before = fileTree(agileDir(dir));
  // ST-6 and ST-7 are the IDs the set takes; only an earlier place may link inside it
  const cases = [
    ['a later member by ID', { stories: [{ ...FIX_STORY, builds_on: ['ST-7'] }, FIX_STORY] }],
    ['itself by ID, in a set', { stories: [{ ...FIX_STORY, builds_on: ['ST-6'] }] }],
    ['itself by ID, as one story', { ...FIX_STORY, builds_on: ['ST-6'] }],
  ];
  for (const [why, body] of cases) {
    const got = fixStory(dir, body);
    assert.equal(got.ok, false, `${why}: ${JSON.stringify(got)}`);
    assert.deepEqual(fileTree(agileDir(dir)), before, `${why} wrote something`);
    assert.equal(sprintStatus(dir, 1), 'in-review', why);
  }
});
