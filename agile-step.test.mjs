// Zero-dep tests for agile.mjs step: the next step in D-24's order on each state the records can be in, that it writes nothing, and its two refusals.
// Run: node --test tests/agile-step.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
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
  const root = scratch('cad-step-', t);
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

/** The step, after checking the call changed nothing under the agile folder. */
function stepOf(dir) {
  const before = tree(agileDir(dir));
  const got = cli(dir, 'step');
  assert.deepEqual(tree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}
const item = (dir, name) => assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name, done_when: ['it works'] })).ok, true);
const half = (name) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
/** Cut an item into one ready story. */
function readyStory(dir, id) {
  const cut = cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: [half(id)] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  assert.equal(cli(dir, 'story', 'move', '--id', cut.record[0].id, '--to', 'ready').ok, true);
  return cut.record[0].id;
}
/** The result call for a story in review: a pass for each acceptance line, the only call that moves a story to done. */
function pass(dir, id) {
  const { acceptance: lines, range } = cli(dir, 'story', 'show', '--id', id).record;
  return cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, { built: range.at(-1)?.last ?? '', lines: lines.map((line) => ({ line, ruling: 'pass', showed: 'checked' })) }));
}

const move = (dir, kind, id, to) => assert.equal(cli(dir, kind, 'move', '--id', String(id), '--to', to).ok, true, `${kind} ${id} to ${to}`);

test('an empty backlog with no sprint has nothing waiting, and uncut items make refinement next', (t) => {
  const dir = project(t);
  assert.deepEqual(stepOf(dir), { ok: true, step: 'nothing', warnings: [] });
  item(dir, 'one');
  assert.deepEqual(stepOf(dir), { ok: true, step: 'refinement', warnings: [] });
});

test('a ready story below an uncut item makes sprint planning next, and a planned sprint makes its build next', (t) => {
  const dir = project(t);
  item(dir, 'first');
  item(dir, 'second');
  const story = readyStory(dir, 'BL-2');
  assert.equal(stepOf(dir).step, 'sprint-planning');
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [story] })).ok, true);
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['build', 1]);
});

test('a building sprint with every story done makes its review next, and an accepted one its retrospective', (t) => {
  const dir = project(t);
  item(dir, 'only');
  const story = readyStory(dir, 'BL-1');
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [story] })).ok, true);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', story, 'in-progress');
  const building = stepOf(dir);
  assert.deepEqual([building.step, building.sprint], ['build', 1]);
  move(dir, 'story', story, 'review');
  assert.equal(pass(dir, story).ok, true);
  const done = stepOf(dir);
  assert.deepEqual([done.step, done.sprint], ['review', 1]);
  move(dir, 'sprint', 1, 'in-review');
  assert.equal(stepOf(dir).step, 'review');
  const file = sprintFile(agileDir(dir), 1);
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), review: 'accepted' }, null, 2)}\n`);
  const reviewed = stepOf(dir);
  assert.deepEqual([reviewed.step, reviewed.sprint], ['retrospective', 1]);
});

test('with a setup question unanswered the call refuses, naming it and /cad-agile, and writes nothing', (t) => {
  const dir = project(t);
  const file = join(dir, 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  delete config.review.reviewers;
  writeFileSync(file, JSON.stringify(config));
  const before = tree(agileDir(dir));
  const got = cli(dir, 'step');
  assert.equal(got.ok, false);
  assert.match(got.detail, /reviewers/);
  assert.match(got.hint, /\/cad-agile/);
  assert.deepEqual(tree(agileDir(dir)), before);
});

test('a project that is not on the agile path is refused as a record call refuses it', (t) => {
  const dir = answerSetup(join(scratch('cad-step-', t), '.planning'));
  const got = cli(dir, 'step');
  assert.equal(got.ok, false);
  assert.equal(got.reason, 'not-agile');
});
