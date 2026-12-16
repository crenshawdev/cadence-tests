// Zero-dep tests for agile.mjs setup: which setup questions a project hasn't answered, in the order they're asked, and that it writes nothing.
// Run: node --test tests/agile-setup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, projectSettings, scratch, topSettings } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const POLICY = join('.github', 'cadence', 'coverage-policy.json');
const ORDER = ['reviewers', 'forge', 'surfaces', 'git_identity', 'testing'];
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

test('setup reports a damaged file before asking or saving the base', (t) => {
  const { dir } = project(t);
  mkdirSync(dir);
  const file = join(dir, 'config.json');
  writeFileSync(file, '{');
  for (const args of [['setup'], ['setup', '--save-base']]) {
    const r = run(dir, args);
    assert.deepEqual([r.ok, r.unreadable, r.open], [false, [file], []]);
    assert.equal(readFileSync(file, 'utf8'), '{');
  }
});

test('a project with nothing answered lists all five questions in asking order and writes nothing', (t) => {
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
  const r = run(dir, ['setup'], NO_GUESS);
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

const WORKFLOW = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile-setup.md'), 'utf8');
const CONFIG = join(HERE, '..', 'cadence-core', 'bin', 'config.mjs');
const askStep = WORKFLOW.slice(WORKFLOW.indexOf('<step name="ask">'), WORKFLOW.indexOf('<step name="write">'));
const writeStep = WORKFLOW.slice(WORKFLOW.indexOf('<step name="write">'));
const WRITES = ['config.mjs" set', 'git config --local', 'test-policy render'];

test('a rule hiding only the marker keeps the epic and switch out of the index too', (t) => {
  const { root, dir } = project(t);
  answered(dir);
  who(root);
  writeFileSync(join(root, '.gitignore'), '/.planning/records/\n');
  const r = setup(dir);
  assert.equal(r.commit, false);
  assert.deepEqual(r.open, ['records']);
  assert.ok(r.ignored.includes('.planning/records/state.json'));
  assert.equal(run(dir, ['stage-switch']).commit, false);
  assert.equal(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }), '');
});

test('setup --save-base makes the local master branch the release base in the project\'s section, and does not write twice', (t) => {
  const { root, dir } = project(t);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/master'], { cwd: root });
  const global = join(root, 'no-global.json');
  const r = run(dir, ['setup', '--save-base']);
  assert.equal(r.base, 'master');
  assert.deepEqual(r.paths, [], 'nothing in the project changed');
  assert.equal(existsSync(join(dir, 'config.json')), false, 'no project file is made');
  const written = JSON.parse(readFileSync(global, 'utf8'));
  assert.deepEqual(Object.keys(written), ['projects'], 'the top level stays as it was');
  const { git } = written.projects[realpathSync(root)];
  assert.deepEqual([git.base_branch, git.protected_branches[0]], ['master', 'master']);
  const bytes = readFileSync(global);
  assert.deepEqual(run(dir, ['setup', '--save-base']).paths, []);
  assert.deepEqual(readFileSync(global), bytes);
});

test('setup --save-base on a project that still has its old file keeps writing that file, and makes no section', (t) => {
  const { root, dir } = project(t);
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/master'], { cwd: root });
  mkdirSync(dir);
  writeFileSync(join(dir, 'config.json'), '{"git":{"protected_branches":[]}}');
  // a relative path for the user's file keeps the first command from converting the old file
  const keep = { CADENCE_GLOBAL_CONFIG: 'no-global.json' };
  const r = run(dir, ['setup', '--save-base'], keep);
  assert.deepEqual([r.base, r.paths], ['master', ['.planning/config.json']]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'))).git, { protected_branches: [], base_branch: 'master' });
  assert.equal(existsSync(join(root, 'no-global.json')), false, 'no section made');
  assert.deepEqual(run(dir, ['setup', '--save-base'], keep).paths, []);
});

test('setup\'s calls leave no .planning/config.json, and an answer saved for the project lands in its section', (t) => {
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

test('every question is asked, in the order the setup call lists them, before the first line that writes', () => {
  assert.ok(askStep.length > 0 && writeStep.length > 0, 'both steps are there');
  assert.match(askStep, /Ask only[^.]*`open`/);
  assert.deepEqual([...askStep.matchAll(/^\*\*(\w+)\.\*\*/gm)].map(m => m[1]),
    ['reviewers', 'forge', 'surfaces', 'git_identity', 'records', 'testing']);
  assert.doesNotMatch(WORKFLOW, /release_branch_name|release branch/);
  assert.match(askStep, /header: "Stack"[^]*config-testing\.md/);
  for (const w of WRITES) assert.ok(!askStep.includes(w), `the ask step never names ${w}`);
  for (const w of WRITES) assert.ok(writeStep.includes(w), `the write step names ${w}`);
});

test('identity stays local, and the write step makes no project file', () => {
  assert.match(writeStep, /git config --local user\.name "\$\(cat <D>\/name\.txt\)"/);
  assert.match(writeStep, /git config --local user\.email "\$\(cat <D>\/email\.txt\)"/);
  const commands = WORKFLOW.split('```').filter((_, i) => i % 2 === 1).join('\n');
  assert.ok(!/git config --global|git init/.test(commands), 'no global identity and no git init command here');
  assert.ok(!/\.planning\/config\.json|printf '\{\}/.test(commands), 'no command makes a project file');
});

test('nothing makes a project file any more: the write step drops the empty-file line, and set works on a new project', (t) => {
  assert.ok(!WORKFLOW.includes('> .planning/config.json'), 'the line that made an empty project file is gone');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const { root, dir } = project(t);
  env.CADENCE_GLOBAL_CONFIG = join(root, 'no-global.json');
  const started = spawnSync('node', [AGILE, 'start', '--dir', dir], { encoding: 'utf8', env, cwd: root });
  assert.equal(JSON.parse(started.stdout).ok, true, started.stdout);
  const set = JSON.parse(spawnSync('node', [CONFIG, 'set', 'git.base_branch=main'], { encoding: 'utf8', env, cwd: root }).stdout);
  assert.deepEqual([set.ok, set.section], [true, realpathSync(root)]);
  assert.equal(existsSync(join(root, '.planning', 'config.json')), false);
});

test('without an outside provider setup saves Claude alone without asking', () => {
  const reviewers = askStep.slice(askStep.indexOf('**reviewers.**'), askStep.indexOf('**forge.**'));
  assert.match(reviewers, /detect-models --provider <name>[^]*none answers, don't ask[^]*Otherwise ask/);
  assert.match(reviewers, /"\{provider\}"[^]*"Claude alone/);
  assert.match(writeStep, /review\.reviewers=\["claude-subagent","<provider>"\]/);
  assert.match(writeStep, /review\.reviewers` is `\["claude-subagent"\]`/);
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
  assert.deepEqual([r.open, r.policy_missing], [[], false], JSON.stringify(r));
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
    assert.deepEqual([r.ok, r.open], [true, ['testing']], text);
  }
});

test('--save-base writes the config file without the policy that lives in the policy file', (t) => {
  const { root, dir } = project(t);
  execFileSync('git', ['-C', root, 'checkout', '-q', '-b', 'main']);
  writeFileSync(join(root, 'f.txt'), 'x');
  execFileSync('git', ['-C', root, 'add', 'f.txt']);
  execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
  mkdirSync(dir);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ planning: { commit_docs: true } }));
  mkdirSync(join(root, '.github', 'cadence'), { recursive: true });
  writeFileSync(join(root, POLICY), '{"scope":"focused"}\n');
  // a relative path for the user's file keeps the old file as it is, so this is the file that is written
  const r = run(dir, ['setup', '--save-base'], { ...NO_GUESS, CADENCE_GLOBAL_CONFIG: 'no-global.json' });
  assert.deepEqual([r.ok, r.base], [true, 'main'], JSON.stringify(r));
  const written = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.deepEqual(written, { planning: { commit_docs: true }, git: { base_branch: 'main' } });
});
