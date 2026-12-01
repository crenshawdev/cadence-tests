// Zero-dep tests for agile.mjs setup: which setup questions a project hasn't answered, in the order they're asked, and that it writes nothing.
// Run: node --test tests/agile-setup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const ORDER = ['reviewers', 'forge', 'surfaces', 'release_branch', 'git_identity', 'testing'];
const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };

/** Git settings given through the environment, since the repository's own config is what a test is checking. @param {[string, string][]} pairs */
const gitConfig = (pairs) => Object.fromEntries([['GIT_CONFIG_COUNT', String(pairs.length)],
  ...pairs.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])]);

/** No user-global Cadence config, none of this machine's git settings, and no identity git could guess one from. */
function run(dir, args, extra = {}) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...extra };
  for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete env[name];
  Object.assign(env, extra);
  const r = spawnSync('node', [AGILE, ...args, '--dir', dir], { encoding: 'utf8', env });
  return { ...JSON.parse(r.stdout), _exit: r.status };
}
const NO_GUESS = gitConfig([['user.useConfigOnly', 'true']]);
const setup = (dir) => run(dir, ['setup'], NO_GUESS);

/** A git repository with a planning folder path in it; the folder isn't made. */
function project(t) {
  const root = scratch('cad-setup-', t);
  execFileSync('git', ['init', '-q', root], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  return { root, dir: join(root, '.planning') };
}
const who = (root) => {
  execFileSync('git', ['config', '--local', 'user.name', 'A'], { cwd: root });
  execFileSync('git', ['config', '--local', 'user.email', 'a@b.c'], { cwd: root });
};

/** Every path under `root` with its bytes, a link as its target. */
function tree(root, rel = '') {
  const out = {};
  for (const name of readdirSync(join(root, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    const st = lstatSync(join(root, p));
    if (st.isSymbolicLink()) out[p] = `-> ${readlinkSync(join(root, p))}`;
    else if (st.isDirectory()) Object.assign(out, { [`${p}/`]: '' }, tree(root, p));
    else out[p] = readFileSync(join(root, p), 'utf8');
  }
  return out;
}

/** A fully answered config, changed by `edit`, written into the planning folder. */
function answered(dir, edit = () => {}) {
  answerSetup(dir);
  const file = join(dir, 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.git.release_branch_name = 'release/5.0';
  edit(config);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

test('a project with nothing answered lists all six questions in asking order and writes nothing', (t) => {
  const { root, dir } = project(t);
  const before = tree(root);
  const r = setup(dir);
  assert.deepEqual([r.ok, r.open], [true, ORDER], JSON.stringify(r));
  assert.deepEqual(tree(root), before);
});

test('an old-path project answers the same and nothing moves', (t) => {
  const { root, dir } = project(t);
  mkdirSync(join(dir, 'phases', '1'), { recursive: true });
  writeFileSync(join(dir, 'ROADMAP.md'), '# Roadmap\n');
  writeFileSync(join(dir, 'phases', '1', 'PLAN.md'), 'x\n');
  const before = tree(root);
  const r = setup(dir);
  assert.deepEqual(r.open, ORDER, JSON.stringify(r));
  assert.deepEqual(tree(root), before);
});

test('with every answer in config and a git name and email, nothing is open', (t) => {
  const { root, dir } = project(t);
  answered(dir);
  who(root);
  const r = setup(dir);
  assert.deepEqual([r.ok, r.open], [true, []], JSON.stringify(r));
});

test('each question left open alone is the only one listed', (t) => {
  /** @type {[string, (c: any) => void, boolean][]} */
  const cases = [
    ['reviewers', (c) => { delete c.review.reviewers; }, true],
    ['forge', (c) => { delete c.git.forge_repo; }, true],
    ['surfaces', (c) => { c.review.triggers.risk_surface.surfaces = []; }, true],
    ['release_branch', (c) => { c.git.release_branch_name = null; }, true],
    ['release_branch', (c) => { c.git.release_branch_name = '-x'; }, true],
    ['git_identity', () => {}, false],
    ['testing', (c) => { delete c.testing; }, true],
  ];
  for (const [question, edit, named] of cases) {
    const { root, dir } = project(t);
    answered(dir, edit);
    if (named) who(root);
    const r = setup(dir);
    assert.deepEqual(r.open, [question], `${question}: ${JSON.stringify(r)}`);
  }
});

test('a testing scope set only in the user-global layer leaves the testing question open', (t) => {
  const { root, dir } = project(t);
  answered(dir, (c) => { delete c.testing; });
  who(root);
  const global = join(root, 'global.json');
  writeFileSync(global, JSON.stringify({ testing: { scope: 'focused' } }));
  const r = run(dir, ['setup'], { ...NO_GUESS, CADENCE_GLOBAL_CONFIG: global });
  assert.deepEqual(r.open, ['testing'], JSON.stringify(r));
});

test('check no longer refuses a project git has no name and email for, with or without signing on', (t) => {
  const { dir } = project(t);
  const plain = run(dir, ['check'], NO_GUESS);
  assert.deepEqual([plain.ok, plain.reason], [true, undefined], JSON.stringify(plain));
  const signing = run(dir, ['check'], gitConfig([['user.useConfigOnly', 'true'], ['commit.gpgsign', 'true']]));
  assert.deepEqual([signing.ok, signing.reason], [true, undefined], JSON.stringify(signing));
});

test('check still refuses signing-failed once git has a name and email', (t) => {
  const { dir } = project(t);
  const r = run(dir, ['check'], { ...WHO, ...gitConfig([['commit.gpgsign', 'true'], ['gpg.program', join(dirname(dir), 'no-such-gpg')]]) });
  assert.deepEqual([r.ok, r.reason], [false, 'signing-failed'], JSON.stringify(r));
});
