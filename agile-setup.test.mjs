// Zero-dep tests for the setup questions agile.mjs step finds open, in order, and that it writes nothing.
// Run: node --test tests/agile-setup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, projectSettings, scratch, startAgile, topSettings } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const POLICY = join('.github', 'cadence', 'coverage-policy.json');
const ORDER = ['reviewers', 'forge', 'surfaces', 'git_identity', 'testing'];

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

/** The questions `step` says are open, on a project put on the agile path. */
function setup(dir) {
  startAgile(dir);
  const r = run(dir, ['step'], NO_GUESS);
  if (r.reason === 'setup-open') return { ...r, open: r.detail.split(': ')[1].split(', ') };
  assert.equal(r.ok, true, JSON.stringify(r));
  return { ...r, open: [] };
}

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


/** A fully answered project, its settings changed by `edit`, with a `testing` that stands for its policy file. */
function answered(dir, edit = () => {}) {
  answerSetup(dir);
  projectSettings(dir, (config) => {
    config.git.release_branch_name = 'release/v5.0';
    config.testing = { scope: 'focused' };
    edit(config);
    // the testing policy is its own file's: a test that drops `testing` leaves the project with no policy
    if (config.testing === undefined) rmSync(join(dirname(dir), POLICY), { force: true });
    delete config.testing;
  });
}

test('a project with nothing answered lists all five questions in order and writes nothing', (t) => {
  const { root, dir } = project(t);
  startAgile(dir);
  const before = tree(root);
  const r = setup(dir);
  assert.deepEqual([r.ok, r.open], [false, ORDER], JSON.stringify(r));
  assert.match(r.hint, /\/cad-config, and run \/cad-agile, which asks for the git name and email/);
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

test('no release branch name is a setup question: the next release\'s version is asked when its branch is made', (t) => {
  const { root, dir } = project(t);
  answered(dir, (c) => { delete c.git.release_branch_name; });
  who(root);
  assert.deepEqual(setup(dir).open, []);
});

test('a testing scope set only in the user-global layer leaves the testing question open', (t) => {
  const { root, dir } = project(t);
  answered(dir, (c) => { delete c.testing; });
  who(root);
  topSettings(dir, (top) => { top.testing = { scope: 'focused' }; });
  const r = setup(dir);
  assert.deepEqual(r.open, ['testing'], JSON.stringify(r));
});

const CONFIG = join(HERE, '..', 'cadence-core', 'bin', 'config.mjs');

test('a rule hiding only the marker leaves the records question open', (t) => {
  const { root, dir } = project(t);
  answered(dir);
  who(root);
  writeFileSync(join(root, '.gitignore'), '/.planning/records/\n');
  assert.deepEqual(setup(dir).open, ['records']);
});

test('step leaves no .planning/config.json, and an answer saved for the project lands in its section', (t) => {
  const { root, dir } = project(t);
  const global = join(root, 'no-global.json');
  writeFileSync(global, JSON.stringify({ workflow: { max_plan_tasks: 5 } }));
  const top = JSON.stringify({ workflow: { max_plan_tasks: 5 } });
  assert.deepEqual(setup(dir).open, ORDER);
  const saved = JSON.parse(spawnSync('node', [CONFIG, 'set', 'git.forge_provider=github', 'git.forge_repo=octo/toolshed'],
    { encoding: 'utf8', cwd: root, env: { ...process.env, CADENCE_GLOBAL_CONFIG: global, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).stdout);
  assert.deepEqual([saved.ok, saved.file, saved.section], [true, global, realpathSync(root)]);
  assert.equal(existsSync(join(dir, 'config.json')), false);
  const written = JSON.parse(readFileSync(global, 'utf8'));
  assert.equal(JSON.stringify({ workflow: written.workflow }), top, 'the top level is as it was');
  assert.deepEqual(written.projects[realpathSync(root)], { git: { forge_provider: 'github', forge_repo: 'octo/toolshed' } });
  // the forge question is answered by the section
  assert.equal(setup(dir).open.includes('forge'), false);
  assert.equal(existsSync(join(dir, 'config.json')), false);
});

test('records committed into a planning folder git ignores is an open question, and either setting answers it', (t) => {
  for (const [commitDocs, ignore, open] of [[undefined, '/.planning/\n', ['records']], [true, '/.planning/agile/\n', ['records']],
    [false, '/.planning/\n', []], [undefined, '', []]]) {
    const { root, dir } = project(t);
    answered(dir, (c) => { if (commitDocs !== undefined) c.planning = { commit_docs: commitDocs }; });
    who(root);
    writeFileSync(join(root, '.gitignore'), ignore);
    const r = setup(dir);
    assert.deepEqual(r.open, open, `commit_docs ${commitDocs}, ignoring ${JSON.stringify(ignore)}: ${JSON.stringify(r)}`);
  }
});

test('set works on a new project and makes no project file', (t) => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const { root } = project(t);
  env.CADENCE_GLOBAL_CONFIG = join(root, 'no-global.json');
  const set = JSON.parse(spawnSync('node', [CONFIG, 'set', 'git.base_branch=main'], { encoding: 'utf8', env, cwd: root }).stdout);
  assert.deepEqual([set.ok, set.section], [true, realpathSync(root)]);
  assert.equal(existsSync(join(root, '.planning', 'config.json')), false);
});

// --- the testing policy is the policy file's alone ----------------------------------------------------------------


test('a policy file answers the testing question and no config file holds a testing section', (t) => {
  const { root, dir } = project(t);
  answered(dir, (c) => { delete c.testing; });
  who(root);
  assert.deepEqual(setup(dir).open, ['testing']);
  mkdirSync(join(root, '.github', 'cadence'), { recursive: true });
  writeFileSync(join(root, POLICY), '{"scope":"focused"}\n');
  const r = setup(dir);
  assert.deepEqual(r.open, [], JSON.stringify(r));
  assert.equal(projectSettings(dir).testing, undefined);
  assert.equal(existsSync(join(dir, 'config.json')), false);
});

test('a policy file with a testing scope outside the three leaves the question open, and a damaged one is no answer either', (t) => {
  for (const text of ['{"scope":"bogus"}', '{ nope', '[1]']) {
    const { root, dir } = project(t);
    answered(dir, (c) => { delete c.testing; });
    who(root);
    mkdirSync(join(root, '.github', 'cadence'), { recursive: true });
    writeFileSync(join(root, POLICY), text);
    const r = setup(dir);
    assert.deepEqual(r.open, ['testing'], text);
  }
});

