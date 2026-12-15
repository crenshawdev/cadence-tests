// Zero-dep tests for the held-story gate on a sprint: `sprint ready --set` and `sprint add` both refuse a held story as held, naming it and its
// reason, with a hint, and write nothing; once its hold is lifted the same set passes and the sprint takes it.
// Run: node --test tests/agile-held-sprint.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintRetroFile } from '../cadence-core/bin/lib/agile-paths.mjs';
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
  const root = scratch('cad-held-sprint-', t);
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

/** A ready standalone story made through `story add`. Its ID. */
function story(dir, builds_on = []) {
  const made = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: `delivers ${seq}`, acceptance: ['it works'], files: ['f.mjs'], builds_on, epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(cli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  return made.record.id;
}

/**
 * A held story back in the backlog, the way a real one gets there: sprint 1 holds it, is sent back in review, lands the send-back on the release
 * branch and closes. The story stays ready with its hold, and sprint 1 no longer lists it as open.
 */
function heldBack(t) {
  const dir = project(t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: ENV(dir) });
  git('switch', '-q', '-c', 'main');
  const held = story(dir);
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [held] })).ok, true);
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
  return { dir, held };
}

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
