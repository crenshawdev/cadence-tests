// Zero-dep tests for agile.mjs sprint ready: the ready stories in backlog order with their sizes, epics and builds-on, a dependency problem
// on a story whose link isn't done or listed, that it writes nothing, and its refusals, a held story among them for both the set check and sprint add.
// Run: node --test tests/agile-ready.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, oldCaptureFile, sprintRetroFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { answerSetup, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json') });
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [AGILE, ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) }).stdout);
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};

/** An answered, started agile project in a git repository with a local identity. */
function project(t) {
  const root = scratch('cad-ready-', t);
  const env = ENV(join(root, '.planning'));
  execFileSync('git', ['init', '-q', root], { env });
  execFileSync('git', ['config', '--local', 'user.name', 'A'], { cwd: root, env });
  execFileSync('git', ['config', '--local', 'user.email', 'a@b.c'], { cwd: root, env });
  const dir = answerSetup(join(root, '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  return dir;
}

/** Every path under the agile folder with its bytes. @param {string} root @param {string} [rel] */
function tree(root, rel = '') {
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of readdirSync(join(root, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(root, p)).isDirectory()) Object.assign(out, { [`${p}/`]: '' }, tree(root, p));
    else out[p] = readFileSync(join(root, p), 'utf8');
  }
  return out;
}

/** The listing, after checking the call changed nothing under the agile folder. */
function ready(dir) {
  const before = tree(agileDir(dir));
  const got = cli(dir, 'sprint', 'ready');
  assert.deepEqual(tree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}

/** A story made through `story add`; ready unless `status` says otherwise. Its ID. */
function story(dir, { epic = '', size = 'S', builds_on = [], status = 'ready' } = {}) {
  const made = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: `delivers ${seq}`, acceptance: ['it works'], files: ['f.mjs'], builds_on, epic, size }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const id = made.record.id;
  if (status !== 'backlog') assert.equal(cli(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true);
  if (status === 'done') {
    const file = storyRecord(agileDir(dir), id);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), status: 'done' }, null, 2) + '\n');
  }
  return id;
}
const ids = (got) => got.stories.map((s) => s.id);

test('the ready stories come in backlog order with size, epic and builds-on, and a story below an uncut item is listed', (t) => {
  const dir = project(t);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-01', name: 'one', outcome: 'o' })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'rough', done_when: ['it works'] })).ok, true);
  const a = story(dir, { epic: 'E-01', size: 'S' });
  const b = story(dir, { epic: 'E-01', size: 'M', builds_on: [a] });
  story(dir, { epic: 'E-01', status: 'backlog' });
  const d = story(dir);
  const got = ready(dir);
  assert.equal(got.ok, true);
  assert.deepEqual(got.stories.map(({ id, size, epic, builds_on, problem }) => [id, size, epic, builds_on, problem]), [
    [a, 'S', 'E-01', [], ''], [b, 'M', 'E-01', [a], ''], [d, 'S', '', [], ''],
  ]);
  assert.match(got.stories[0].delivers, /^delivers /);
  assert.equal(cli(dir, 'backlog', 'move', '--id', d, '--to', 'top').ok, true);
  assert.deepEqual(ids(ready(dir)), [d, a, b]);
});

test('a story building on one that is neither done nor listed names it and its status, and a listed or done link is no problem', (t) => {
  const dir = project(t);
  const waiting = story(dir, { status: 'backlog' });
  const done = story(dir, { status: 'done' });
  const first = story(dir);
  const blocked = story(dir, { builds_on: [waiting] });
  const onListed = story(dir, { builds_on: [first] });
  const onDone = story(dir, { builds_on: [done] });
  const got = ready(dir);
  const problem = Object.fromEntries(got.stories.map((s) => [s.id, s.problem]));
  assert.match(problem[blocked], new RegExp(`${waiting} \\(backlog\\)`));
  assert.deepEqual([problem[first], problem[onListed], problem[onDone]], ['', '', '']);
});

test('with no ready story the call answers ok with an empty listing', (t) => {
  const dir = project(t);
  assert.deepEqual(ready(dir), { ok: true, stories: [] });
  story(dir, { status: 'backlog' });
  assert.deepEqual(ready(dir), { ok: true, stories: [] });
});

test('an old capture file in the agile folder is left where it is', (t) => {
  const dir = project(t);
  story(dir);
  const old = oldCaptureFile(agileDir(dir));
  mkdirSync(dirname(old), { recursive: true });
  writeFileSync(old, '# Capture\n\n- an old line\n');
  assert.equal(ready(dir).stories.length, 1);
  assert.equal(readFileSync(old, 'utf8'), '# Capture\n\n- an old line\n');
});

test('a project off the agile path is refused with no agile folder made, and a broken story record is refused as invalid-record', (t) => {
  const bare = answerSetup(join(scratch('cad-ready-bare-', t), '.planning'));
  const refused = cli(bare, 'sprint', 'ready');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'not-agile');
  assert.equal(existsSync(agileDir(bare)), false);

  const dir = project(t);
  const id = story(dir);
  writeFileSync(storyRecord(agileDir(dir), id), '{ not json');
  const got = cli(dir, 'sprint', 'ready');
  assert.equal(got.ok, false);
  assert.equal(got.reason, 'invalid-record');
  assert.ok(got.detail && got.hint);
});

/** A check of a set, after seeing it changed nothing under the agile folder. */
function check(dir, ...set) {
  const before = tree(agileDir(dir));
  const got = cli(dir, 'sprint', 'ready', '--set', set.join(','));
  assert.deepEqual(tree(agileDir(dir)), before, 'the check wrote under the agile folder');
  return got;
}
const epic = (dir, id) => assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id, name: id, outcome: 'o' })).ok, true);

test('a set that mixes epics is epic-mismatch naming both, and standalone stories join any set', (t) => {
  const dir = project(t);
  epic(dir, 'E-01');
  epic(dir, 'E-02');
  const a = story(dir, { epic: 'E-01' });
  const b = story(dir, { epic: 'E-02' });
  const s1 = story(dir);
  const s2 = story(dir);
  const mixed = check(dir, a, b);
  assert.equal(mixed.ok, false);
  assert.equal(mixed.reason, 'epic-mismatch');
  assert.match(mixed.detail, /E-01/);
  assert.match(mixed.detail, /E-02/);
  assert.deepEqual(check(dir, a, s1), { ok: true, epic: 'E-01', stories: [a, s1] });
  assert.deepEqual(check(dir, s1, b), { ok: true, epic: 'E-02', stories: [s1, b] });
  assert.deepEqual(check(dir, s1, s2), { ok: true, epic: '', stories: [s1, s2] });
});

test('a story building on one that is neither done nor in the set is refused naming both, and a done or included link passes', (t) => {
  const dir = project(t);
  const a = story(dir);
  const b = story(dir, { builds_on: [a] });
  const refused = check(dir, b);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'waiting');
  assert.match(refused.detail, new RegExp(`${b} builds on ${a} \\(ready\\)`));
  assert.equal(check(dir, a, b).ok, true);

  const done = story(dir, { status: 'done' });
  const c = story(dir, { builds_on: [done] });
  assert.equal(check(dir, c).ok, true);
});

test('a set naming a story still in the backlog is not-ready, naming that story and its status, and the check writes nothing', (t) => {
  const dir = project(t);
  const a = story(dir);
  const b = story(dir, { status: 'backlog' });
  const refused = check(dir, a, b);
  assert.deepEqual([refused.ok, refused.reason], [false, 'not-ready'], JSON.stringify(refused));
  assert.match(refused.detail, new RegExp(`${b} is backlog`));
  assert.doesNotMatch(refused.detail, new RegExp(`${a}\\b`));
});

test('a set naming a story with no record, or no list of story IDs, is refused', (t) => {
  const dir = project(t);
  const a = story(dir);
  assert.equal(check(dir, a, 'ST-99').ok, false);
  assert.equal(check(dir, 'ST-99').reason, 'unknown-story');
  assert.equal(check(dir, 'not-a-story').reason, 'bad-set');
  assert.equal(check(dir, a, a).reason, 'bad-set');
});

test('twelve ready stories of one epic pass the check and the sprint takes all twelve', (t) => {
  const dir = project(t);
  epic(dir, 'E-01');
  const twelve = Array.from({ length: 12 }, () => story(dir, { epic: 'E-01' }));
  const got = check(dir, ...twelve);
  assert.deepEqual(got, { ok: true, epic: 'E-01', stories: twelve });
  const made = cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: got.epic, stories: got.stories }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.deepEqual(made.record.stories, twelve);
});

/**
 * The route a held story takes back to the backlog: a sprint of ST-1 held and ST-2 building on it, sent back in review, its landing's finish run on the release
 * branch, then a retrospective file and the sprint's close. ST-2 goes back with ST-1, so nothing is left to land.
 */
function heldBack(t) {
  const dir = project(t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: ENV(dir) });
  git('switch', '-q', '-c', 'main');
  const held = story(dir);
  const dependent = story(dir, { builds_on: [held] });
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [held, dependent] })).ok, true);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  for (const args of [['release-branch'], ['sprint', 'branch', '--id', '1'], ['sprint', 'move', '--id', '1', '--to', 'building'], ['story', 'hold', '--id', held, '--why', 'too big'],
    ['sprint', 'move', '--id', '1', '--to', 'in-review'], ['sprint', 'outcome', '--id', '1', '--to', 'sent-back'], ['sprint', 'landing-start', '--id', '1', '--back', held]]) {
    const got = cli(dir, ...args);
    assert.equal(got.ok, true, `${args.join(' ')}: ${JSON.stringify(got)}`);
  }
  git('switch', '-q', 'release/v5.0');
  assert.equal(cli(dir, 'sprint', 'landing-finish', '--id', '1').ok, true);
  mkdirSync(dirname(sprintRetroFile(agileDir(dir), 1)), { recursive: true });
  writeFileSync(sprintRetroFile(agileDir(dir), 1), '# Retrospective\n\nwhat the sprint taught\n');
  assert.equal(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'closed').ok, true);
  return { dir, held, dependent };
}

test('a held story that went back is left out of the listing, and a story that builds on it is listed with a problem that names it', (t) => {
  const { dir, held, dependent } = heldBack(t);
  const free = story(dir);
  const got = ready(dir);
  assert.deepEqual(ids(got).sort(), [dependent, free].sort());
  const problem = Object.fromEntries(got.stories.map((s) => [s.id, s.problem]));
  assert.match(problem[dependent], new RegExp(`${held} \\(ready\\)`));
  assert.equal(problem[free], '');
  assert.equal(check(dir, dependent).reason, 'waiting');
});

/** A refusal as held that names the story and its reason, carries a hint, and leaves the agile folder as it was. */
function refusedAsHeld(dir, held, ...args) {
  const before = tree(agileDir(dir));
  const got = cli(dir, ...args);
  assert.deepEqual(tree(agileDir(dir)), before, `${args.join(' ')} wrote under the agile folder`);
  assert.deepEqual([got.ok, got.reason], [false, 'held'], JSON.stringify(got));
  assert.match(got.detail, new RegExp(`${held} is held: too big`));
  assert.ok(got.hint, 'the refusal carries no hint');
  return got;
}

test('the set check refuses a held story as held, beside a free one too, and passes the same set once the hold is lifted', (t) => {
  const { dir, held } = heldBack(t);
  const free = story(dir);
  refusedAsHeld(dir, held, 'sprint', 'ready', '--set', held);
  const mixed = refusedAsHeld(dir, held, 'sprint', 'ready', '--set', [free, held].join(','));
  assert.doesNotMatch(mixed.detail, new RegExp(`${free}\\b`));
  assert.equal(cli(dir, 'story', 'unhold', '--id', held).ok, true);
  assert.deepEqual(cli(dir, 'sprint', 'ready', '--set', [free, held].join(',')), { ok: true, epic: '', stories: [free, held] });
});

test('sprint add refuses a held story as held and makes no sprint, and takes it once the hold is lifted', (t) => {
  const { dir, held } = heldBack(t);
  const free = story(dir);
  refusedAsHeld(dir, held, 'sprint', 'add', '--payload', payload(dir, { stories: [held] }));
  refusedAsHeld(dir, held, 'sprint', 'add', '--payload', payload(dir, { stories: [free, held] }));
  assert.equal(cli(dir, 'story', 'unhold', '--id', held).ok, true);
  const made = cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [free, held] }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.deepEqual([made.record.number, made.record.stories], [2, [free, held]]);
});

test('ready follows a listed dependency to the held story behind it', (t) => {
  const { dir, held, dependent } = heldBack(t);
  const far = story(dir, { builds_on: [dependent] });
  const entry = ready(dir).stories.find((r) => r.id === far);
  assert.ok(entry.problem.includes(`${dependent} -> ${held} (ready)`), entry.problem);
});
