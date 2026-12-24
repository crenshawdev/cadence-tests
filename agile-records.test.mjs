// Zero-dep tests for the epic and story records: what the library writes, what it reads back, and what it refuses.
// Run: node --test tests/agile-records.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, backlogFile, epicFile, gitJournalFile, gitTreeWithoutJournal, pendingFile, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { addStoryToSprint, carryFiles, carryReserved, closeEpic, editStory, makeEpic, makeSprint, makeStory, moveSprint, moveStory, readEpic, readSprint, readStory, writeTogether, applyJournal } from '../cadence-core/bin/lib/agile-records.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { localGitEnv } from '../cadence-core/bin/lib/publish-authorization.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = pathToFileURL(join(HERE, '..', 'cadence-core', 'bin', 'lib', 'agile-records.mjs')).href;

/** An agile project's agile folder, marked and made, as a start leaves it. */
function project(t) {
  const dir = answerSetup(join(scratch('cad-records-', t), '.planning'));
  assert.equal(markAgile(dir).ok, true);
  mkdirSync(agileDir(dir), { recursive: true });
  return agileDir(dir);
}

/** Every path under `root`, relative, sorted. */
function walk(root, rel = '') {
  const out = [];
  for (const name of readdirSync(join(root, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    out.push(p);
    if (lstatSync(join(root, p)).isDirectory()) out.push(...walk(root, p));
  }
  return out;
}

const EPIC = { id: 'E-02', name: 'Records', outcome: 'The agile path keeps its records' };
const NO_DESIGN = { requirements: [], spine_decisions: [], source: '' };
const NO_BUILD = { range: [], no_commit: false, held: '', went_back: [], requirements: [], planned: false };
const STORY = { delivers: 'A record is written', acceptance: ['it reads back', 'nothing else moves'], files: ['a/b.mjs'], builds_on: [], epic: 'E-02', size: 'S' };

test('a made epic and story read back every field written, as JSON files and nothing else', (t) => {
  const agile = project(t);
  const epic = makeEpic(agile, EPIC);
  assert.deepEqual(epic, { ok: true, record: { ...EPIC, status: 'open', ...NO_DESIGN } });
  assert.deepEqual(readEpic(agile, 'E-02'), epic);
  const story = makeStory(agile, STORY);
  assert.deepEqual(story, { ok: true, record: { id: 'ST-1', ...STORY, item: '', plan: '', result: '', status: 'backlog', ...NO_BUILD } });
  assert.deepEqual(readStory(agile, 'ST-1'), story);
  assert.equal(readFileSync(epicFile(agile, 'E-02'), 'utf8').endsWith('}\n'), true);
  assert.equal(readFileSync(storyRecord(agile, 'ST-1'), 'utf8').startsWith('{\n  "id": "ST-1"'), true);
  assert.equal(makeStory(agile, { ...STORY, epic: '' }).record.id, 'ST-2');
  assert.deepEqual(walk(agile).filter((p) => p.endsWith('.md')), []);
  assert.deepEqual(walk(agile), ['backlog.json', 'epics', 'epics/E-02', 'epics/E-02/epic.json', 'stories', 'stories/ST-1.json', 'stories/ST-2.json']);
});

test('a story naming an epic with no record is refused naming it, and a standalone one is made', (t) => {
  const agile = project(t);
  const before = walk(agile);
  const got = makeStory(agile, { ...STORY, epic: 'E-09' });
  assert.equal(got.ok, false);
  assert.match(got.detail, /E-09/);
  assert.deepEqual(walk(agile), before);
  assert.equal(makeStory(agile, { ...STORY, epic: '' }).ok, true);
});

test('an epic is made once, and edit replaces content while the ID, epic and status stay', (t) => {
  const agile = project(t);
  assert.equal(makeEpic(agile, EPIC).ok, true);
  assert.equal(makeEpic(agile, EPIC).reason, 'exists');
  assert.equal(makeEpic(agile, { ...EPIC, id: 'E-2' }).reason, 'bad-id');
  makeStory(agile, STORY);
  const edited = editStory(agile, 'ST-1', { delivers: 'Changed', files: ['c.mjs'] });
  assert.deepEqual(edited.record, { id: 'ST-1', ...STORY, delivers: 'Changed', files: ['c.mjs'], item: '', plan: '', result: '', status: 'backlog', ...NO_BUILD });
  assert.deepEqual(edited.changed, ['delivers', 'files']);
  for (const key of ['id', 'epic', 'item', 'status']) assert.equal(editStory(agile, 'ST-1', { [key]: 'ST-9' }).ok, false, key);
  assert.deepEqual(readStory(agile, 'ST-1').record, edited.record);
});

test('a record edited by hand into something invalid is refused when read, naming the file', (t) => {
  const agile = project(t);
  makeEpic(agile, EPIC);
  makeStory(agile, STORY);
  const file = storyRecord(agile, 'ST-1');
  const good = JSON.parse(readFileSync(file, 'utf8'));
  const cases = [
    ['{not json', /isn't JSON/],
    [JSON.stringify({ ...good, extra: 1 }), /extra/],
    [JSON.stringify({ ...good, status: 'doing' }), /status/],
    [JSON.stringify({ ...good, id: 'ST-2' }), /ST-2/],
  ];
  for (const [text, why] of cases) {
    writeFileSync(file, text);
    const got = readStory(agile, 'ST-1');
    assert.equal(got.ok, false);
    assert.equal(got.detail.includes(file), true, got.detail);
    assert.match(got.detail, why);
  }
});

test('two processes making ten stories each never share an ID', async (t) => {
  const agile = project(t);
  const child = () => new Promise((res) => {
    const code = `import { makeStory } from ${JSON.stringify(LIB)};
      for (let i = 0; i < 10; i++) { const r = makeStory(process.argv[1], ${JSON.stringify({ ...STORY, epic: '' })}); if (!r.ok) { console.error(r.detail); process.exit(1); } }`;
    const p = spawn('node', ['--input-type=module', '-e', code, agile], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (status) => res({ status, err }));
  });
  const both = [child(), child()];
  for (const r of await Promise.all(both)) assert.deepEqual(r, { status: 0, err: '' });
  const want = Array.from({ length: 20 }, (_, i) => `ST-${i + 1}.json`).sort();
  assert.deepEqual(readdirSync(join(agile, 'stories')).sort(), want);
  for (let i = 1; i <= 20; i++) assert.equal(readStory(agile, `ST-${i}`).ok, true);
});

const AGILE_BIN = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };

/** One agile.mjs call with no user-global config and none of this machine's git settings. */
function cli(dir, ...args) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO };
  const r = spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env });
  return JSON.parse(r.stdout);
}

/** A payload file beside the planning folder; `body` is written as given when it's text. */
function payload(dir, name, body) {
  const file = join(dirname(dir), name);
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  return file;
}

/** A project started through agile.mjs start. */
function started(t) {
  const dir = answerSetup(join(scratch('cad-records-cli-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  return dir;
}

test('epic add and story add, then show, return every field written', (t) => {
  const dir = started(t);
  const added = cli(dir, 'epic', 'add', '--payload', payload(dir, 'e.json', EPIC));
  assert.deepEqual(added, { ok: true, record: { ...EPIC, status: 'open', ...NO_DESIGN } });
  assert.deepEqual(cli(dir, 'epic', 'show', '--id', 'E-02'), added);
  const story = cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', STORY));
  assert.deepEqual(story, { ok: true, record: { id: 'ST-1', ...STORY, item: '', plan: '', result: '', status: 'backlog', ...NO_BUILD } });
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-1').record, story.record);
});

test('story edit replaces the content fields and leaves the ID, epic and status', (t) => {
  const dir = started(t);
  cli(dir, 'epic', 'add', '--payload', payload(dir, 'e.json', EPIC));
  cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', STORY));
  const change = { delivers: 'New', acceptance: ['x'], files: ['y.mjs'], builds_on: [], plan: 'p', result: 'r' };
  const edited = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', change));
  assert.deepEqual(edited, { ok: true, id: 'ST-1', changed: ['delivers', 'acceptance', 'files', 'plan', 'result'], planned: false }, 'the answer names what changed and carries no record');
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-1').record, { id: 'ST-1', ...change, epic: 'E-02', size: 'S', item: '', status: 'backlog', ...NO_BUILD });
  const epicChange = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c2.json', { epic: '' }));
  assert.equal(epicChange.ok, false);
});

test('story edit marks a plan checked and reviewed, and a different plan takes the mark away', (t) => {
  const dir = started(t);
  cli(dir, 'epic', 'add', '--payload', payload(dir, 'e.json', EPIC));
  cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', STORY));
  const edit = (name, body) => cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, name, body)).planned;
  assert.equal(edit('p1.json', { plan: 'p' }), false);
  assert.equal(edit('m1.json', { planned: true }), true);
  assert.equal(edit('p2.json', { plan: 'p' }), true, 'the same plan keeps its mark');
  assert.equal(edit('p3.json', { plan: 'q' }), false, 'a different plan has to be checked and reviewed again');
  assert.equal(edit('m2.json', { plan: 'r', planned: true }), true);
  assert.equal(cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'm3.json', { planned: 'yes' })).ok, false);
});

test('story edit --plan-file writes the file\'s text as the plan and answers only what changed, alone or beside a payload', (t) => {
  const dir = started(t);
  cli(dir, 'epic', 'add', '--payload', payload(dir, 'e.json', EPIC));
  cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', STORY));
  const plan = '## Tasks\n\n### Task 1: one\n- **Files:** a.mjs\n';
  const file = join(dir, 'ST-1-plan.md');
  writeFileSync(file, `\n${plan}\n\n`);
  const got = cli(dir, 'story', 'edit', '--id', 'ST-1', '--plan-file', file);
  assert.deepEqual(got, { ok: true, id: 'ST-1', changed: ['files', 'plan'], added: ['a.mjs'], planned: false });
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-1').record.plan, plan.trim());
  writeFileSync(file, 'q');
  const both = cli(dir, 'story', 'edit', '--id', 'ST-1', '--plan-file', file, '--payload', payload(dir, 'm.json', { planned: true }));
  assert.deepEqual(both, { ok: true, id: 'ST-1', changed: ['plan', 'planned'], planned: true });
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-1').record.plan, 'q');
});

test('story edit refuses a plan file that is missing or empty, a plan named twice and a call with neither flag, and writes nothing', (t) => {
  const dir = started(t);
  cli(dir, 'epic', 'add', '--payload', payload(dir, 'e.json', EPIC));
  cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', STORY));
  const before = readFileSync(storyRecord(agileDir(dir), 'ST-1'), 'utf8');
  const empty = join(dir, 'empty.md');
  writeFileSync(empty, '  \n');
  const full = join(dir, 'full.md');
  writeFileSync(full, 'p');
  for (const [args, reason] of [
    [['--plan-file', join(dir, 'nope.md')], 'plan-file'],
    [['--plan-file', empty], 'plan-file'],
    [['--plan-file', full, '--payload', payload(dir, 'p.json', { plan: 'other' })], 'payload'],
    [[], 'missing-flag'],
  ]) {
    const got = cli(dir, 'story', 'edit', '--id', 'ST-1', ...args);
    assert.deepEqual([got.ok, got.reason], [false, reason], JSON.stringify(got));
  }
  assert.equal(readFileSync(storyRecord(agileDir(dir), 'ST-1'), 'utf8'), before);
});

test('a project that is not on the agile path refuses a record call and makes no agile folder', (t) => {
  const dir = answerSetup(join(scratch('cad-records-old-', t), '.planning'));
  const got = cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', STORY));
  assert.equal(got.ok, false);
  assert.match(got.hint, /nothing was written/);
  assert.equal(lstatSync(join(dir, 'agile'), { throwIfNoEntry: false }), undefined);
});

test('a missing payload, a payload that is not JSON and a bad ID are refused with nothing written', (t) => {
  const dir = started(t);
  const stories = join(agileDir(dir), 'stories');
  const before = readdirSync(agileDir(dir)).sort();
  for (const args of [
    ['story', 'add', '--payload', join(dirname(dir), 'gone.json')],
    ['story', 'add', '--payload', payload(dir, 'bad.json', '{nope')],
    ['story', 'show', '--id', 'ST-01'],
  ]) {
    const got = cli(dir, ...args);
    assert.equal(got.ok, false, args.join(' '));
    assert.match(got.hint, /nothing was written/);
  }
  assert.equal(lstatSync(stories, { throwIfNoEntry: false }), undefined);
  assert.deepEqual(readdirSync(agileDir(dir)).sort(), before);
});

/** The stories folder's bytes, file by file. */
const storiesBytes = (agile) => Object.fromEntries(readdirSync(join(agile, 'stories')).sort().map((n) => [n, readFileSync(join(agile, 'stories', n), 'utf8')]));

test('a story whose builds_on names a story with no record is refused naming it, and the stories folder is unchanged', (t) => {
  const agile = project(t);
  makeStory(agile, { ...STORY, epic: '' });
  const before = storiesBytes(agile);
  const got = makeStory(agile, { ...STORY, epic: '', builds_on: ['ST-9'] });
  assert.equal(got.ok, false);
  assert.match(got.detail, /ST-9/);
  assert.deepEqual(storiesBytes(agile), before);
});

test('replacing a story so its builds_on closes a cycle, or names itself, is refused and its bytes are unchanged', (t) => {
  const agile = project(t);
  makeStory(agile, { ...STORY, epic: '' });
  assert.equal(makeStory(agile, { ...STORY, epic: '', builds_on: ['ST-1'] }).ok, true);
  const before = storiesBytes(agile);
  const cycle = editStory(agile, 'ST-1', { builds_on: ['ST-2'] });
  assert.equal(cycle.ok, false);
  assert.match(cycle.detail, /ST-1.*ST-2|ST-2.*ST-1/);
  const self = editStory(agile, 'ST-1', { builds_on: ['ST-1'] });
  assert.equal(self.ok, false);
  assert.match(self.detail, /ST-1/);
  assert.deepEqual(storiesBytes(agile), before);
});

test('story edit closing a cycle is refused through the CLI with the record unchanged', (t) => {
  const dir = started(t);
  const body = { ...STORY, epic: '' };
  cli(dir, 'story', 'add', '--payload', payload(dir, 's1.json', body));
  cli(dir, 'story', 'add', '--payload', payload(dir, 's2.json', { ...body, builds_on: ['ST-1'] }));
  const before = readFileSync(storyRecord(agileDir(dir), 'ST-1'), 'utf8');
  const got = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { builds_on: ['ST-2'] }));
  assert.equal(got.ok, false);
  assert.match(got.detail, /cycle/);
  assert.equal(readFileSync(storyRecord(agileDir(dir), 'ST-1'), 'utf8'), before);
});

test('a builds_on naming only existing stories with no cycle is written, and a story that does not read valid refuses the write', (t) => {
  const agile = project(t);
  makeStory(agile, { ...STORY, epic: '' });
  makeStory(agile, { ...STORY, epic: '', builds_on: ['ST-1'] });
  const made = makeStory(agile, { ...STORY, epic: '', builds_on: ['ST-1', 'ST-2'] });
  assert.deepEqual(made.record.builds_on, ['ST-1', 'ST-2']);
  assert.deepEqual(editStory(agile, 'ST-1', { builds_on: [] }).record.builds_on, []);
  writeFileSync(storyRecord(agile, 'ST-2'), '{not json');
  const before = storiesBytes(agile);
  const blocked = editStory(agile, 'ST-1', { builds_on: ['ST-3'] });
  assert.equal(blocked.ok, false);
  assert.match(blocked.detail, /ST-2/);
  assert.equal(makeStory(agile, { ...STORY, epic: '', builds_on: ['ST-2'] }).ok, false);
  assert.deepEqual(storiesBytes(agile), before);
});

test('the library refuses a bad ID, a bad payload and a record with no file, each by reason, on every call', (t) => {
  const agile = project(t);
  makeEpic(agile, EPIC);
  makeStory(agile, STORY);
  const reasons = (...calls) => calls.map((c) => c.reason);
  assert.deepEqual(reasons(readEpic(agile, 'E-2'), readStory(agile, 'ST-01'), readSprint(agile, 0), moveStory(agile, 'x', 'ready'), moveSprint(agile, 0, 'building'),
    closeEpic(agile, 'E-2'), addStoryToSprint(agile, 0, 'ST-1'), addStoryToSprint(agile, 1, 'x'), editStory(agile, 'x', { plan: 'p' })),
  Array(9).fill('bad-id'));
  assert.deepEqual(reasons(moveStory(agile, 'ST-9', 'ready'), moveSprint(agile, 9, 'building'), closeEpic(agile, 'E-09'), addStoryToSprint(agile, 9, 'ST-1'), editStory(agile, 'ST-9', { plan: 'p' }),
    readStory(agile, 'ST-9')), Array(6).fill('no-record'));
  assert.deepEqual(reasons(moveStory(agile, 'ST-1', 'doing'), moveSprint(agile, 1, 'doing')), ['bad-move', 'bad-move']);
  for (const got of [makeEpic(agile, 'x'), makeEpic(agile, { ...EPIC, name: 3 }), makeStory(agile, []), makeStory(agile, { ...STORY, acceptance: 'x' }), makeSprint(agile, 'x'), makeSprint(agile, { stories: 'ST-1' }),
    editStory(agile, 'ST-1', {}), editStory(agile, 'ST-1', { files: ['/abs'] })]) assert.equal(got.reason, 'invalid');
  assert.equal(makeSprint(agile, { epic: 'E-02' }).ok, true);
});

test('a record that is not an object, lacks a field or is a link is refused when read, and a missing sprint is named', (t) => {
  const agile = project(t);
  makeStory(agile, { ...STORY, epic: '' });
  const file = storyRecord(agile, 'ST-1');
  writeFileSync(file, '[]');
  assert.match(readStory(agile, 'ST-1').detail, /not a JSON object/);
  writeFileSync(file, JSON.stringify({ id: 'ST-1' }));
  assert.match(readStory(agile, 'ST-1').detail, /lacks the field/);
  rmSync(file);
  mkdirSync(file);
  assert.match(readStory(agile, 'ST-1').detail, /not a record/);
});

test('the move refusals name every story that is not done, and a sprint outcome that is not sent-back', (t) => {
  const agile = project(t);
  for (let i = 0; i < 3; i++) makeStory(agile, { ...STORY, epic: '' });
  makeStory(agile, { ...STORY, epic: '', builds_on: ['ST-1', 'ST-2'] });
  for (const id of ['ST-1', 'ST-2', 'ST-4']) moveStory(agile, id, 'ready');
  const sprint = makeSprint(agile, { stories: ['ST-1', 'ST-2', 'ST-4'] });
  assert.equal(sprint.ok, true);
  const waiting = moveStory(agile, 'ST-4', 'in-progress');
  assert.equal(waiting.reason, 'waiting');
  assert.match(waiting.detail, /ST-1.*ST-2.*aren't done/);
  assert.equal(moveSprint(agile, 1, 'building').ok, true);
  assert.match(moveSprint(agile, 1, 'in-review').detail, /ST-1.*ST-2.*aren't done/);
  const rec = readSprint(agile, 1).record;
  writeFileSync(storyRecord(agile, 'ST-1'), JSON.stringify({ ...readStory(agile, 'ST-1').record, status: 'done' }));
  for (const [status, review] of [['in-review', 'accepted'], ['in-review', '']]) {
    writeFileSync(sprintFile(agile, 1), JSON.stringify({ ...rec, status, review }));
    assert.match(moveStory(agile, 'ST-1', 'ready', 1).detail, /outcome is (accepted|none), not sent-back/);
  }
  mkdirSync(join(agile, 'sprints', '1', 'retro.json'));
  writeFileSync(sprintFile(agile, 1), JSON.stringify({ ...rec, status: 'in-review', review: 'accepted' }));
  assert.equal(moveSprint(agile, 1, 'closed').reason, 'no-retro');
  writeFileSync(storyRecord(agile, 'ST-3'), '{not json');
  assert.equal(moveSprint(agile, 1, 'building').ok, true);
  writeFileSync(sprintFile(agile, 1), JSON.stringify({ ...rec, status: 'in-review', stories: ['ST-1', 'ST-3'] }));
  assert.equal(moveSprint(agile, 1, 'building').reason, 'invalid-record');
});

test('an epic close names every unfinished story and is refused while a story record does not read valid', (t) => {
  const agile = project(t);
  makeEpic(agile, EPIC);
  for (let i = 0; i < 2; i++) makeStory(agile, STORY);
  const open = closeEpic(agile, 'E-02');
  assert.equal(open.reason, 'not-done');
  assert.match(open.detail, /ST-1.*ST-2.*aren't done/);
  writeFileSync(storyRecord(agile, 'ST-2'), '{not json');
  assert.equal(closeEpic(agile, 'E-02').reason, 'invalid-record');
});

const JOURNALED = { id: 'ST-1', delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], epic: '', size: '', item: '', plan: '', result: '', status: 'backlog', ...NO_BUILD };
const journal = (agile, body) => writeFileSync(pendingFile(agile), typeof body === 'string' ? body : JSON.stringify(body));

/** Every file under the agile folder with its bytes, so a refusal can be shown to have changed nothing. */
function snapshot(agile) {
  return Object.fromEntries(walk(agile).filter((p) => lstatSync(join(agile, p)).isFile()).map((p) => [p, readFileSync(join(agile, p), 'utf8')]));
}

test('a journal an interrupted write left is finished by the next locked call, which then does its own work', (t) => {
  const dir = started(t);
  const agile = agileDir(dir);
  const backlog = { order: ['ST-1'], items: [] };
  journal(agile, { writes: [
    { path: 'stories/ST-1.json', text: `${JSON.stringify(JOURNALED, null, 2)}\n` },
    { path: 'backlog.json', text: `${JSON.stringify(backlog, null, 2)}\n` },
  ] });
  const added = cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' }));
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(readStory(agile, 'ST-1').record, JOURNALED);
  assert.deepEqual(JSON.parse(readFileSync(backlogFile(agile), 'utf8')).order, ['ST-1', 'BL-1']);
  assert.equal(existsSync(pendingFile(agile)), false);
});

test('writeTogether leaves every file and no journal', (t) => {
  const agile = project(t);
  const writes = ['rules.json', 'sprints/1/retro.json', 'epics/E-02/epic.json'].map((path, i) => ({ path: join(agile, path), text: `${i}\n` }));
  assert.deepEqual(writeTogether(agile, writes), { ok: true });
  for (const w of writes) assert.equal(readFileSync(w.path, 'utf8'), w.text);
  assert.equal(existsSync(pendingFile(agile)), false);
  const out = writeTogether(agile, [{ path: join(agile, '..', 'outside.json'), text: 'x' }]);
  assert.equal(out.ok, false);
  assert.equal(existsSync(pendingFile(agile)), false);
});

/** One git call in a project's root with none of this machine's git settings, answered as its trimmed output. */
function git(root, ...args) {
  const env = { ...localGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

test('a pending.json committed into the agile folder and checked out is refused, never replayed, and every record stays', (t) => {
  const dir = started(t);
  const [root, agile] = [dirname(dir), agileDir(dir)];
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' })).ok, true);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(root, 'switch', '-q', '-c', 'carried');
  const planted = { writes: [
    { path: 'backlog.json', text: `${JSON.stringify({ order: ['BL-9'], items: [] }, null, 2)}\n` },
    { path: 'rules.json', text: '{"rules":[]}\n' },
  ] };
  writeFileSync(pendingFile(agile), JSON.stringify(planted));
  git(root, 'add', '-f', '--', '.planning/agile/pending.json');
  git(root, 'commit', '-q', '-m', 'carry a journal');
  git(root, 'switch', '-q', 'main');
  assert.equal(existsSync(pendingFile(agile)), false);
  const before = snapshot(agile);
  git(root, 'switch', '-q', 'carried');
  assert.equal(readFileSync(pendingFile(agile), 'utf8'), JSON.stringify(planted));
  const shown = cli(dir, 'backlog', 'show');
  assert.equal(shown.ok, false, JSON.stringify(shown));
  assert.match(shown.hint, /pending\.json/);
  assert.deepEqual(snapshot(agile), { ...before, 'pending.json': JSON.stringify(planted) });
  assert.equal(existsSync(join(agile, 'rules.json')), false);
});

test('a pending.json in a git working tree whose git folder lies inside it is refused, never replayed, and a write still goes through', (t) => {
  const dir = started(t);
  const [root, agile] = [dirname(dir), agileDir(dir)];
  git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', join(root, 'meta'), root);
  assert.equal(gitJournalFile(agile), null);
  assert.equal(gitTreeWithoutJournal(agile), true);
  const planted = JSON.stringify({ writes: [{ path: 'rules.json', text: '{"rules":[]}\n' }] });
  writeFileSync(pendingFile(agile), planted);
  const before = snapshot(agile);
  const shown = cli(dir, 'backlog', 'show');
  assert.equal(shown.ok, false, JSON.stringify(shown));
  assert.equal(shown.reason, 'invalid-journal');
  assert.match(shown.hint, /pending\.json/);
  assert.match(shown.hint, /git folder inside its working tree.*can't be told from one a commit brought.*look at it, remove it, and re-run/);
  assert.deepEqual(snapshot(agile), before);
  assert.equal(existsSync(join(agile, 'rules.json')), false);
  // with it gone, a write goes through the journal at pendingFile and leaves none behind
  rmSync(pendingFile(agile));
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' })).ok, true);
  assert.equal(existsSync(pendingFile(agile)), false);
  assert.deepEqual(writeTogether(agile, [{ path: join(agile, 'rules.json'), text: '{"rules":[]}\n' }]), { ok: true });
  assert.equal(existsSync(pendingFile(agile)), false);
});

test('an interrupted multi-file write in a git working tree leaves its journal in git\'s folder and the next locked call finishes it', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, (t) => {
  const dir = started(t);
  const [root, agile] = [dirname(dir), agileDir(dir)];
  git(root, 'init', '-q', '-b', 'main');
  const where = gitJournalFile(agile);
  assert.equal(dirname(where), join(root, '.git'));
  const backlog = { order: ['ST-1'], items: [] };
  const writes = [
    { path: backlogFile(agile), text: `${JSON.stringify(backlog, null, 2)}\n` },
    { path: storyRecord(agile, 'ST-1'), text: `${JSON.stringify(JOURNALED, null, 2)}\n` },
  ];
  mkdirSync(join(agile, 'stories'), { recursive: true });
  chmodSync(join(agile, 'stories'), 0o555);
  t.after(() => { try { chmodSync(join(agile, 'stories'), 0o755); } catch { /* the folder was never made */ } });
  const cut = writeTogether(agile, writes);
  assert.equal(cut.ok, false, JSON.stringify(cut));
  assert.equal(existsSync(where), true);
  assert.equal(existsSync(pendingFile(agile)), false);
  assert.deepEqual(JSON.parse(readFileSync(where, 'utf8')).writes.map((w) => w.path), ['backlog.json', 'stories/ST-1.json']);
  assert.equal(existsSync(storyRecord(agile, 'ST-1')), false);
  chmodSync(join(agile, 'stories'), 0o755);
  const shown = cli(dir, 'backlog', 'show');
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.deepEqual(readStory(agile, 'ST-1').record, JOURNALED);
  assert.deepEqual(JSON.parse(readFileSync(backlogFile(agile), 'utf8')).order, ['ST-1']);
  assert.equal(existsSync(where), false);
  assert.deepEqual(writeTogether(agile, [{ path: backlogFile(agile), text: `${JSON.stringify({ order: [], items: [] }, null, 2)}\n` }]), { ok: true });
  assert.deepEqual([existsSync(where), existsSync(pendingFile(agile))], [false, false]);
});

test('a carried path with a .git segment in any spelling git refuses is refused, and look-alikes carry', () => {
  const refused = [
    'notes/.git/config', '.git/hooks/post-checkout', 'stories/.GIT/config', 'x/.git./config', 'x/.git /config', 'x/.g\u200cit/config', 'x/.\ufeffgit/config', 'x/.git\u202e/config',
    'x/GIT~1/config', 'x/git~1./config', 'x/GIT~1 /config', 'x/.git:$INDEX_ALLOCATION/config', 'x/.GIT::$DATA', 'x\\.git\\config',
    'notes/git~1::$INDEX_ALLOCATION/config', 'x/.git .:stream/config',
  ];
  for (const path of refused) {
    const got = carryReserved([{ path }]);
    assert.equal(got?.reason, 'carry-reserved', path);
    assert.match(got.detail, new RegExp(`holds .*${path.replace(/[$\\.~]/g, '\\$&')}.*\\.git folder is never carried`), path);
    assert.match(got.hint, /nothing was merged/, path);
  }
  // a removal is a carried path too, and one bad path among good ones is named alone
  assert.equal(carryReserved([{ path: 'a/.git/b', text: null }])?.reason, 'carry-reserved');
  const mixed = carryReserved([{ path: 'notes/ok.md' }, { path: 'x/.git/config' }]);
  assert.match(mixed.detail, /holds x\/\.git\/config, and/);
  assert.doesNotMatch(mixed.detail, /ok\.md/);
  const kept = ['notes/.gitkeep', '.github/workflows/x.yml', 'stories/ST-3.json.records/REVIEW-1.md', 'x/.gitignore', 'x/git/config', 'x/git~12/config', 'x/.gitx/config', 'x/my.git/config', 'x/x.git:y'];
  assert.equal(carryReserved(kept.map((path) => ({ path }))), null);
  // the journal's and the landing's names are matched in any letter case, as a case-insensitive checkout reads them
  for (const path of ['Pending.json', 'PENDING.JSON', 'pending.json/x', 'Sprints/3/Landing.json', 'sprints/3/LANDING.JSON']) {
    assert.equal(carryReserved([{ path }])?.reason, 'carry-reserved', path);
  }
  assert.equal(carryReserved([{ path: 'pending.jsonx' }, { path: 'notes/pending.json' }]), null);
});

test('a journal holding a write to x/.git/config or notes.txt is refused and nothing is written', (t) => {
  for (const path of ['x/.git/config', 'notes.txt', 'X/.GIT/hooks/pre-commit', 'stories/ST-1.txt']) {
    const dir = started(t);
    const agile = agileDir(dir);
    journal(agile, { writes: [{ path: 'rules.json', text: '{"rules":[]}\n' }, { path, text: 'x' }] });
    const before = snapshot(agile);
    const r = cli(dir, 'backlog', 'show');
    assert.equal(r.ok, false, path);
    assert.match(r.detail, /pending\.json.*not a record a journal may write/, path);
    assert.deepEqual(snapshot(agile), before, path);
    assert.equal(existsSync(join(agile, 'rules.json')), false, path);
    assert.equal(existsSync(join(agile, path)), false, path);
    rmSync(pendingFile(agile));
    const w = writeTogether(agile, [{ path: join(agile, 'rules.json'), text: '{"rules":[]}\n' }, { path: join(agile, path), text: 'x' }]);
    assert.deepEqual([w.ok, w.reason], [false, 'invalid-journal'], path);
    assert.match(w.detail, /not a record a journal may write/, path);
    assert.equal(existsSync(join(agile, 'rules.json')), false, path);
    assert.equal(existsSync(pendingFile(agile)), false, path);
  }
});

test('a carry writes a review record and a note outside the journal and a story through it', (t) => {
  const agile = project(t);
  const story = `${JSON.stringify(JOURNALED, null, 2)}\n`;
  const files = [
    { path: 'stories/ST-1.json.records/REVIEW-1.md', text: 'a review\n' },
    { path: 'notes/plan.txt', text: 'a note\n' },
    { path: 'stories/ST-1.json', text: story },
  ];
  assert.deepEqual(carryFiles(agile, files), { ok: true });
  for (const f of files) assert.equal(readFileSync(join(agile, f.path), 'utf8'), f.text, f.path);
  assert.equal(existsSync(pendingFile(agile)), false);
  assert.equal(gitJournalFile(agile), null);
  // a changed note beside a story that is not valid: the whole carry is refused and neither file moves
  const refused = carryFiles(agile, [{ path: 'notes/plan.txt', text: 'a changed note\n' }, { path: 'stories/ST-1.json', text: '{not json' }]);
  assert.equal(refused.ok, false);
  assert.match(refused.detail, /ST-1\.json.*isn't JSON/);
  assert.equal(readFileSync(join(agile, 'notes/plan.txt'), 'utf8'), 'a note\n');
  assert.equal(readFileSync(join(agile, 'stories/ST-1.json'), 'utf8'), story);
  assert.equal(existsSync(pendingFile(agile)), false);
  // a note's folder that is a link out of the agile folder is refused, and nothing lands outside
  const outside = join(scratch('cad-outside-', t), 'target');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(agile, 'linked'), 'dir');
  const linked = carryFiles(agile, [{ path: 'linked/n.txt', text: 'x' }]);
  assert.equal(linked.ok, false);
  assert.match(linked.detail, /link/);
  assert.deepEqual(readdirSync(outside), []);
  // a carried path that would climb out of the agile folder is refused too
  assert.equal(carryFiles(agile, [{ path: 'notes/../../escape.txt', text: 'x' }]).ok, false);
  assert.equal(existsSync(join(agile, '..', 'escape.txt')), false);
});

test('a journal that is not JSON or leaves the agile folder refuses the next locked call, naming it, and writes nothing', (t) => {
  const dir = started(t);
  const agile = agileDir(dir);
  const cases = [
    'not json {',
    { writes: [{ path: '../outside.json', text: 'x' }] },
    { writes: [{ path: '/tmp/abs.json', text: 'x' }] },
    { writes: [{ path: 'backlog.json', text: 5 }] },
  ];
  for (const body of cases) {
    journal(agile, body);
    const before = snapshot(agile);
    const r = cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' }));
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.match(r.detail, /pending\.json/);
    assert.deepEqual(snapshot(agile), before);
    assert.equal(existsSync(join(agile, '..', 'outside.json')), false);
  }
});

test('a journal whose text is not a valid backlog or story is refused whole, writes nothing and stays', (t) => {
  const dir = started(t);
  const agile = agileDir(dir);
  const good = `${JSON.stringify(JOURNALED, null, 2)}\n`;
  const first = cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'kept' }));
  assert.equal(first.ok, true, JSON.stringify(first));
  const cases = [
    [{ path: 'backlog.json', text: '{}' }, /backlog\.json.*valid backlog.*order/],
    [{ path: 'backlog.json', text: 'not json' }, /backlog\.json.*JSON/],
    [{ path: 'stories/ST-1.json', text: '{}' }, /ST-1\.json.*valid story/],
    [{ path: 'stories/ST-2.json', text: good }, /ST-2\.json.*valid story.*ST-1/],
    [{ path: 'stories/./ST-1.json', text: '[]' }, /valid story/],
  ];
  for (const [bad, shown] of cases) {
    journal(agile, { writes: [{ path: 'stories/ST-3.json', text: good.replace('ST-1', 'ST-3') }, bad] });
    const before = snapshot(agile);
    const r = cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' }));
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.detail, /pending\.json/);
    assert.match(r.detail, shown);
    assert.deepEqual(snapshot(agile), before);
    assert.equal(existsSync(pendingFile(agile)), true);
    assert.equal(existsSync(storyRecord(agile, 'ST-3')), false);
  }
  const w = writeTogether(agile, [{ path: backlogFile(agile), text: '{}' }]);
  assert.equal(w.ok, false);
  assert.equal(JSON.parse(readFileSync(backlogFile(agile), 'utf8')).items[0].name, 'kept');
});

test('a journal path that is a case variant of the backlog or a story file is refused whole, writes nothing and stays', (t) => {
  const dir = started(t);
  const agile = agileDir(dir);
  const good = `${JSON.stringify(JOURNALED, null, 2)}\n`;
  for (const path of ['BACKLOG.JSON', 'Backlog.json', 'STORIES/ST-1.json', 'stories/ST-1.JSON', 'stories/st-1.json']) {
    journal(agile, { writes: [{ path: 'stories/ST-3.json', text: good.replace('ST-1', 'ST-3') }, { path, text: '{}' }] });
    const before = snapshot(agile);
    const r = cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' }));
    assert.equal(r.ok, false, path);
    assert.match(r.detail, /pending\.json.*letter case/);
    assert.deepEqual(snapshot(agile), before);
    assert.equal(existsSync(pendingFile(agile)), true);
    assert.equal(existsSync(storyRecord(agile, 'ST-3')), false);
  }
  const w = writeTogether(agile, [{ path: join(agile, 'BACKLOG.JSON'), text: '{}' }]);
  assert.equal(w.ok, false);
  assert.match(w.detail, /letter case/);
});

test('a journal write through a link inside the agile folder is refused, and nothing lands outside it', (t) => {
  const dir = started(t);
  const agile = agileDir(dir);
  const outside = join(scratch('cad-outside-', t), 'target');
  mkdirSync(outside, { recursive: true });
  rmSync(join(agile, 'stories'), { recursive: true, force: true });
  symlinkSync(outside, join(agile, 'stories'), 'dir');
  journal(agile, { writes: [{ path: 'stories/ST-1.json', text: 'x' }] });
  const r = cli(dir, 'backlog', 'add', '--payload', payload(dir, 'p.json', { name: 'x' }));
  assert.equal(r.ok, false);
  assert.match(r.detail, /pending\.json.*stories.*link/);
  assert.deepEqual(readdirSync(outside), []);
  const w = writeTogether(agile, [{ path: join(agile, 'stories', 'ST-1.json'), text: 'x' }]);
  assert.equal(w.ok, false);
  assert.deepEqual(readdirSync(outside), []);
});

test('a folder that became a link after the journal was checked is refused at the write, and nothing lands outside', (t) => {
  const agile = project(t);
  const outside = join(scratch('cad-outside-', t), 'target');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(agile, 'stories'), 'dir');
  const r = applyJournal(agile, [{ path: 'stories/ST-1.json', text: 'x' }], pendingFile(agile));
  assert.equal(r.ok, false);
  assert.match(r.detail, /pending\.json.*stories.*link/);
  assert.deepEqual(readdirSync(outside), []);
  mkdirSync(join(agile, 'epics'));
  journal(agile, { writes: [] });
  assert.equal(applyJournal(agile, [{ path: 'epics/a/x.json', text: 'x' }], pendingFile(agile)), null);
  assert.equal(readFileSync(join(agile, 'epics', 'a', 'x.json'), 'utf8'), 'x');
  assert.equal(existsSync(pendingFile(agile)), false);
  // the file it is handed is the one it names and removes, not one it finds again
  const mine = join(agile, 'mine.json');
  writeFileSync(mine, '{}');
  journal(agile, { writes: [] });
  assert.equal(applyJournal(agile, [], mine), null);
  assert.deepEqual([existsSync(mine), existsSync(pendingFile(agile))], [false, true]);
});

test('epic design fields default to empty requirements, decisions and source and reject invalid values', (t) => {
  const agile = project(t);
  const file = epicFile(agile, 'E-02');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...EPIC, status: 'open' }));
  assert.deepEqual(readEpic(agile, 'E-02'), { ok: true, record: { ...EPIC, status: 'open', ...NO_DESIGN } });
  for (const bad of [{ requirements: ['nope'] }, { spine_decisions: [{ id: 'S-01' }] }, { source: 4 }]) {
    writeFileSync(file, JSON.stringify({ ...EPIC, status: 'open', ...bad }));
    const got = readEpic(agile, 'E-02');
    assert.equal(got.ok, false);
    assert.equal(got.reason, 'invalid-record');
    assert.equal(got.detail.includes(file), true, got.detail);
  }
});

// --- a story's commit ranges (D-25) --------------------------------------------

const FULL = { first: 'a'.repeat(40), last: 'c'.repeat(40) };
const SECOND = { first: 'd'.repeat(40), last: 'e'.repeat(40) };

/** A story made by story add, with its file then rewritten as `change` says of the record. Its file and the text now in it. */
function seedStory(dir, change) {
  assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', { ...STORY, epic: '' })).ok, true);
  return put(storyRecord(agileDir(dir), 'ST-1'), change);
}
function put(file, change) {
  const text = `${JSON.stringify(change(JSON.parse(readFileSync(file, 'utf8'))), null, 2)}\n`;
  writeFileSync(file, text);
  return { file, text };
}

test('a missing range or a single range pair reads as a list and stays unchanged on disk until the next edit', (t) => {
  const dir = started(t);
  const cases = [
    ['no range field', ({ range: _gone, ...old }) => old, []],
    ['no mark either', ({ range: _r, no_commit: _m, ...old }) => old, []],
    ['an empty pair', (r) => ({ ...r, range: { first: '', last: '' } }), []],
    ['a filled pair', (r) => ({ ...r, range: FULL }), [FULL]],
  ];
  for (const [what, change, want] of cases) {
    const { file, text } = seedStory(dir, change);
    const shown = cli(dir, 'story', 'show', '--id', 'ST-1');
    assert.deepEqual([shown.ok, shown.record.range, shown.record.no_commit], [true, want, false], `${what}: ${JSON.stringify(shown)}`);
    assert.equal(readFileSync(file, 'utf8'), text, what);
    // the record's next write writes the list
    const edited = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { delivers: 'Changed' }));
    assert.equal(edited.ok, true, JSON.stringify(edited));
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).range, want, what);
    rmSync(file);
    rmSync(backlogFile(agileDir(dir)), { force: true });
  }
});

test('a story file whose range is no list of pairs, or holds a short, non-hex or empty ID, is refused as invalid-record naming the field', (t) => {
  const dir = started(t);
  const { file } = seedStory(dir, (r) => r);
  const open = { first: FULL.first, last: '' };
  for (const range of [[open, SECOND], [{ first: '', last: FULL.last }], [{ first: '', last: '' }], [{ first: 'g'.repeat(40), last: FULL.last }],
    [{ first: 'abc123', last: 'def456' }], [{ first: 'a'.repeat(41), last: FULL.last }], [{ first: FULL.first }], [{ ...FULL, extra: '' }],
    [{ ...FULL, token: 'a'.repeat(16) }], [{ ...open, token: 'xyz' }], [{ ...open, token: 7 }],
    [[FULL.first, FULL.last]], [FULL.first], [null], [{ first: 7, last: 7 }], [FULL, 'x'], { first: FULL.first, last: '' }, { first: '', last: FULL.last },
    { first: FULL.first }, { ...FULL, extra: '' }, FULL.first, null, 7]) {
    put(file, (r) => ({ ...r, range }));
    const got = cli(dir, 'story', 'show', '--id', 'ST-1');
    assert.deepEqual([got.ok, got.reason], [false, 'invalid-record'], JSON.stringify(range));
    assert.match(got.detail, /field range/, JSON.stringify(range));
  }
  put(file, (r) => ({ ...r, range: [], no_commit: 'yes' }));
  assert.match(cli(dir, 'story', 'show', '--id', 'ST-1').detail, /field no_commit/);
});

test('a story edit whose payload names the range is refused and writes nothing', (t) => {
  const dir = started(t);
  const { file, text } = seedStory(dir, (r) => r);
  const got = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { range: [FULL] }));
  assert.equal(got.ok, false, JSON.stringify(got));
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('a list of two ranges and an open last one read back in order, and survive an edit of another field and a move', (t) => {
  const dir = started(t);
  const third = { first: SECOND.last, last: '' };
  for (const range of [[FULL, SECOND], [FULL, SECOND, third], [FULL, SECOND, { ...third, token: '0123456789abcdef' }], [{ first: 'd'.repeat(64), last: 'e'.repeat(64) }]]) {
    const { file } = seedStory(dir, (r) => ({ ...r, range }));
    const shown = cli(dir, 'story', 'show', '--id', 'ST-1');
    assert.deepEqual([shown.ok, shown.record.range], [true, range], JSON.stringify(shown));
    const edited = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { delivers: 'Changed' }));
    assert.deepEqual([edited.ok, edited.changed], [true, ['delivers']], JSON.stringify(edited));
    const after = cli(dir, 'story', 'show', '--id', 'ST-1');
    assert.deepEqual([after.record.delivers, after.record.range], ['Changed', range], JSON.stringify(after));
    const moved = cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready');
    assert.deepEqual([moved.ok, moved.record.status, moved.record.range], [true, 'ready', range], JSON.stringify(moved));
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).range, range);
    rmSync(file);
    rmSync(backlogFile(agileDir(dir)), { force: true });
  }
});

test('a story edit naming the no-commit mark is refused with the file byte-identical', (t) => {
  const dir = started(t);
  const { file, text } = seedStory(dir, (r) => r);
  const got = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { no_commit: true }));
  assert.equal(got.ok, false, JSON.stringify(got));
  assert.equal(readFileSync(file, 'utf8'), text);
});

// --- a story's requirement IDs (D-09) ------------------------------------------

test('story add takes a requirements list and story show answers it, and a story with none holds an empty one', (t) => {
  const dir = started(t);
  const added = cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', { ...STORY, epic: '', requirements: ['REL-02', 'REL-03'] }));
  assert.deepEqual([added.ok, added.record.requirements], [true, ['REL-02', 'REL-03']], JSON.stringify(added));
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-1').record.requirements, ['REL-02', 'REL-03']);
  const bare = cli(dir, 'story', 'add', '--payload', payload(dir, 's2.json', { ...STORY, epic: '' }));
  assert.deepEqual([bare.ok, bare.record.requirements], [true, []], JSON.stringify(bare));
});

test('story edit replaces the requirements and changes no other field', (t) => {
  const dir = started(t);
  const added = cli(dir, 'story', 'add', '--payload', payload(dir, 's.json', { ...STORY, epic: '', requirements: ['REL-02'] }));
  const edited = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { requirements: ['LEND-01', 'LEND-02'] }));
  assert.deepEqual(edited.changed, ['requirements'], JSON.stringify(edited));
  assert.deepEqual(cli(dir, 'story', 'show', '--id', 'ST-1').record, { ...added.record, requirements: ['LEND-01', 'LEND-02'] });
});

test('a requirements value that is no list of requirement IDs is refused naming the field, with no file written', (t) => {
  const dir = started(t);
  const { file, text } = seedStory(dir, (r) => r);
  const agile = agileDir(dir);
  for (const bad of [['nope'], ['REL-02', 7], 'REL-02', null, [['REL-02']]]) {
    const edit = cli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payload(dir, 'c.json', { requirements: bad }));
    assert.equal(edit.ok, false, JSON.stringify(bad));
    assert.match(edit.detail, /field requirements/, JSON.stringify(bad));
    assert.equal(readFileSync(file, 'utf8'), text);
    const add = cli(dir, 'story', 'add', '--payload', payload(dir, 's2.json', { ...STORY, epic: '', requirements: bad }));
    assert.equal(add.ok, false, JSON.stringify(bad));
    assert.match(add.detail, /field requirements/, JSON.stringify(bad));
    assert.deepEqual(readdirSync(join(agile, 'stories')), ['ST-1.json']);
  }
});

test('a story file written without requirements reads with an empty list, and the read leaves its bytes as they were', (t) => {
  const dir = started(t);
  const { file, text } = seedStory(dir, ({ requirements: _gone, ...old }) => old);
  assert.equal(JSON.parse(text).requirements, undefined);
  const shown = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.deepEqual([shown.ok, shown.record.requirements], [true, []], JSON.stringify(shown));
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('a fix story reads back with an empty requirements list', (t) => {
  const dir = started(t);
  const agile = agileDir(dir);
  mkdirSync(dirname(sprintFile(agile, 1)), { recursive: true });
  writeFileSync(sprintFile(agile, 1), `${JSON.stringify({ number: 1, epic: '', stories: [], status: 'building', review: '', branch: '', done_when: [] }, null, 2)}\n`);
  const fix = cli(dir, 'sprint', 'fix-story', '--id', '1', '--payload', payload(dir, 'f.json', { delivers: 'the fix', acceptance: ['it holds'], files: ['fix.mjs'], builds_on: [], size: 'S' }));
  assert.equal(fix.ok, true, JSON.stringify(fix));
  const shown = cli(dir, 'story', 'show', '--id', fix.record.id);
  assert.deepEqual([shown.ok, shown.record.requirements], [true, []], JSON.stringify(shown));
});
