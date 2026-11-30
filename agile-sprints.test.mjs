// Zero-dep tests for the sprint record: the one-epic rule, the standalone exception, the one-open-sprint rule and the counter.
// Run: node --test tests/agile-sprints.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';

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

const story = (epic) => ({ delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], epic });
const sprintAdd = (dir, body) => cli(dir, 'sprint', 'add', '--payload', payload(dir, body));
const addStory = (dir, sprint, id) => cli(dir, 'sprint', 'add-story', '--id', String(sprint), '--story', id);

/** A started project with epics E-02 and E-03, and stories ST-1 ST-2 ST-5 (E-02), ST-3 (E-03), ST-4 (standalone). */
function world(t) {
  const dir = answerSetup(join(scratch('cad-sprints-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  for (const id of ['E-02', 'E-03']) assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id, name: id, outcome: 'o' })).ok, true);
  for (const epic of ['E-02', 'E-02', 'E-03', '', 'E-02']) assert.equal(cli(dir, 'story', 'add', '--payload', payload(dir, story(epic))).ok, true);
  return dir;
}

const sprintDirs = (dir) => readdirSync(join(agileDir(dir), 'sprints')).sort();
const bytes = (dir, n) => readFileSync(sprintFile(agileDir(dir), n), 'utf8');

test('a sprint of one epic is written and read back, and the next sprint is the next number', (t) => {
  const dir = world(t);
  const made = sprintAdd(dir, { epic: 'E-02', stories: ['ST-1', 'ST-2'] });
  assert.deepEqual(made, { ok: true, record: { number: 1, epic: 'E-02', stories: ['ST-1', 'ST-2'], status: 'planned', review: '' } });
  assert.deepEqual(cli(dir, 'sprint', 'show', '--id', '1'), made);
  assert.deepEqual(sprintDirs(dir), ['1']);
  assert.equal(sprintAdd(dir, { epic: 'E-03', stories: [] }).record.number, 2);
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
