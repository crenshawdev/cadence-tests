// Zero-dep tests for agile.mjs setup: which setup questions a project hasn't answered, in the order they're asked, and that it writes nothing.
// Run: node --test tests/agile-setup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, scratch } from './planning.test.mjs';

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
    ['release_branch', (c) => { c.git.release_branch_name = 'main'; }, true],
    ['release_branch', (c) => { c.git.release_branch_name = 'develop'; c.git.protected_branches = ['main', 'develop']; }, true],
    ['release_branch', (c) => { c.git.release_branch_name = 'cadence/sprint-1'; }, true],
    ['release_branch', (c) => { c.git.release_branch_name = 'cadence/fix-login'; }, true],
    ['release_branch', (c) => { c.git.release_branch_name = 'cadence'; }, true],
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

test('a name under cadence/ that takes neither of Cadence\'s prefixes still answers the release branch question', (t) => {
  const { root, dir } = project(t);
  answered(dir, (c) => { c.git.release_branch_name = 'cadence/5.0'; });
  who(root);
  assert.deepEqual(setup(dir).open, []);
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

// agile-setup.md: the workflow /cad-agile reads to ask the open questions once and write the answers. Prose pins, plus the one run of the empty-config line.
const WORKFLOW = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile-setup.md'), 'utf8');
const CONFIG = join(HERE, '..', 'cadence-core', 'bin', 'config.mjs');
const askStep = WORKFLOW.slice(WORKFLOW.indexOf('<step name="ask">'), WORKFLOW.indexOf('<step name="write">'));
const writeStep = WORKFLOW.slice(WORKFLOW.indexOf('<step name="write">'));
const WRITES = ['config.mjs" set', 'git config --local', 'test-policy render', "> .planning/config.json"];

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

test('every question is asked, in the order the setup call lists them, before the first line that writes', () => {
  assert.ok(askStep.length > 0 && writeStep.length > 0, 'both steps are there');
  const at = ['**reviewers.**', '**forge.**', '**surfaces.**', '**release branch.**', '**git identity.**', '**records.**', '**testing.**'].map((p) => askStep.indexOf(p));
  assert.ok(at.every((n) => n >= 0), `each part is in the ask step: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'the parts follow D-22\'s order');
  for (const w of WRITES) assert.ok(!askStep.includes(w), `the ask step never names ${w}`);
  for (const w of WRITES) assert.ok(writeStep.includes(w), `the write step names ${w}`);
  // the ask step's questions and options hold no backtick, dotted key or internal term
  for (const line of askStep.split('\n').filter((l) => /^\s*- (header|question):|^\s{2,}- "/.test(l))) {
    assert.ok(!line.includes('`'), `a backtick in: ${line}`);
    assert.ok(!/\b[a-z_]+\.[a-z_]+\b/.test(line.replace(/\/cad-config --review/, '')), `a dotted key in: ${line}`);
  }
});

test('the empty config line comes before the first set, and the identity goes to this repository through a scratch file', () => {
  const lines = writeStep.split('\n');
  const empty = lines.findIndex((l) => l.includes('> .planning/config.json'));
  const set = lines.findIndex((l) => l.includes('config.mjs" set'));
  assert.ok(empty > 0 && set > empty, `the {} line (${empty}) precedes the set (${set})`);
  assert.match(lines[empty], /^\s*\[ -e \.planning\/config\.json \] \|\| /);
  assert.match(writeStep, /git config --local user\.name "\$\(cat <D>\/name\.txt\)"/);
  assert.match(writeStep, /git config --local user\.email "\$\(cat <D>\/email\.txt\)"/);
  const commands = WORKFLOW.split('```').filter((_, i) => i % 2 === 1).join('\n');
  assert.ok(!/git config --global|git init/.test(commands), 'no global identity and no git init command here');
});

test('the empty config line gives a new project a config that set accepts, and leaves one that exists as it was', (t) => {
  const line = WORKFLOW.split('\n').find((l) => l.includes('> .planning/config.json')).trim();
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const fresh = () => {
    const { root, dir } = project(t);
    env.CADENCE_GLOBAL_CONFIG = join(root, 'no-global.json');
    const started = spawnSync('node', [AGILE, 'start', '--dir', dir], { encoding: 'utf8', env, cwd: root });
    assert.equal(JSON.parse(started.stdout).ok, true, started.stdout);
    return root;
  };
  const set = (root) => JSON.parse(spawnSync('node', [CONFIG, 'set', 'git.release_branch_name=release/5.0'], { encoding: 'utf8', env, cwd: root }).stdout);
  const without = fresh();
  assert.deepEqual([set(without).ok, set(without).reason], [false, 'read'], 'without the line, set refuses a project with no config');
  const root = fresh();
  assert.equal(spawnSync('sh', ['-c', line], { cwd: root }).status, 0);
  assert.equal(set(root).ok, true);
  const kept = fresh();
  writeFileSync(join(kept, '.planning', 'config.json'), '{"a":1}\n');
  assert.equal(spawnSync('sh', ['-c', line], { cwd: kept }).status, 0);
  assert.equal(readFileSync(join(kept, '.planning', 'config.json'), 'utf8'), '{"a":1}\n');
});

test('the reviewers question has no way to leave the answer unwritten, and the release branch is checked', () => {
  const reviewers = askStep.slice(askStep.indexOf('**reviewers.**'), askStep.indexOf('**forge.**'));
  const none = reviewers.slice(reviewers.indexOf('When none answered'));
  assert.match(none, /\n  - "Claude alone"/);
  assert.equal(none.split('\n').filter((l) => /^\s{2,}- "/.test(l)).length, 1, 'the no-provider branch offers one option');
  assert.match(none, /\/cad-config --review/);
  const options = reviewers.split('\n').filter((l) => /^\s{2,}- "/.test(l));
  assert.deepEqual(options.map((l) => l.match(/"([^"]+)"/)[1]), ['{provider}', 'Claude alone', 'Claude alone']);
  assert.match(reviewers, /\["claude-subagent", \.\.\.the providers chosen\]/);
  const branch = askStep.slice(askStep.indexOf('**release branch.**'), askStep.indexOf('**git identity.**'));
  assert.match(branch, /config\.mjs" check 'git\.release_branch_name=<name>'/);
});
