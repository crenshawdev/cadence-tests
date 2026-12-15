// Zero-dep tests for agile.mjs step: the next step in D-24's order on each state the records can be in, that it writes nothing, and its two refusals.
// Run: node --test tests/agile-step.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintFile, sprintRetroFile } from '../cadence-core/bin/lib/agile-paths.mjs';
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

const sprintMove = (dir, n, to) => cli(dir, 'sprint', 'move', '--id', String(n), '--to', to);
const addStoryTo = (dir, builds_on = []) => {
  const made = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on, epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  move(dir, 'story', made.record.id, 'ready');
  return made.record.id;
};

/** A building sprint of ST-1 done, ST-2 ready and held, ST-3 on ST-2 and ST-4 on ST-3 (so on the held story through another), and ST-5 when `fifth` says how it stands. */
function heldSprint(t, fifth) {
  const dir = project(t);
  addStoryTo(dir);
  addStoryTo(dir);
  addStoryTo(dir, ['ST-2']);
  addStoryTo(dir, ['ST-3']);
  const ids = ['ST-1', 'ST-2', 'ST-3', 'ST-4'];
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: ids })).ok, true);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', 'ST-1', 'in-progress');
  move(dir, 'story', 'ST-1', 'review');
  assert.equal(pass(dir, 'ST-1').ok, true);
  assert.equal(cli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'too big').ok, true);
  if (fifth) {
    assert.equal(addStoryTo(dir), 'ST-5');
    assert.equal(cli(dir, 'sprint', 'add-story', '--id', '1', '--story', 'ST-5').ok, true);
    if (fifth !== 'ready') move(dir, 'story', 'ST-5', 'in-progress');
    if (fifth === 'review') move(dir, 'story', 'ST-5', 'review');
  }
  return dir;
}

test('a building sprint whose only unfinished stories are held, or build on a held one, makes its review next, and the move to in-review goes through', (t) => {
  const dir = heldSprint(t);
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['review', 1]);
  const moved = sprintMove(dir, 1, 'in-review');
  assert.deepEqual([moved.ok, moved.before, moved.after], [true, 'building', 'in-review']);
});

test('a ready story that is not held and builds on nothing held keeps the sprint at its build, and the move names that story alone', (t) => {
  const dir = heldSprint(t, 'ready');
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['build', 1]);
  const refused = sprintMove(dir, 1, 'in-review');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'not-done');
  assert.match(refused.detail, /ST-5/);
  assert.doesNotMatch(refused.detail, /ST-[1234]\b/);
});

for (const state of ['in-progress', 'review']) {
  test(`a story ${state} beside the held one keeps the sprint at its build and refuses the move`, (t) => {
    const dir = heldSprint(t, state);
    assert.equal(stepOf(dir).step, 'build');
    const refused = sprintMove(dir, 1, 'in-review');
    assert.deepEqual([refused.ok, refused.reason], [false, 'not-done']);
    assert.match(refused.detail, new RegExp(`ST-5 \\(${state}\\)`));
  });
}

/**
 * The route a held story takes back to the backlog: a sprint of one story per entry of `lists` (the builds-on of each, by ID), ST-1 held, sent back in review, its landing's
 * finish run on the release branch, then a retrospective file and the sprint's close. Everything that builds on ST-1 goes back with it, so nothing is left to land.
 */
function heldBack(t, lists) {
  const dir = project(t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env: ENV(dir) });
  git('switch', '-q', '-c', 'main');
  for (const builds_on of lists) addStoryTo(dir, builds_on);
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: lists.map((_, i) => `ST-${i + 1}`) })).ok, true);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  assert.equal(cli(dir, 'release-branch').ok, true);
  assert.equal(cli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  assert.equal(sprintMove(dir, 1, 'building').ok, true);
  assert.equal(cli(dir, 'story', 'hold', '--id', 'ST-1', '--why', 'too big').ok, true);
  assert.equal(sprintMove(dir, 1, 'in-review').ok, true);
  assert.equal(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back').ok, true);
  assert.equal(cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1').ok, true);
  git('switch', '-q', 'release/v5.0');
  const finished = cli(dir, 'sprint', 'landing-finish', '--id', '1');
  assert.equal(finished.ok, true, JSON.stringify(finished));
  mkdirSync(dirname(sprintRetroFile(agileDir(dir), 1)), { recursive: true });
  writeFileSync(sprintRetroFile(agileDir(dir), 1), '# Retrospective\n\nwhat the sprint taught\n');
  assert.equal(sprintMove(dir, 1, 'closed').ok, true);
  return dir;
}

test('a held story that is the only ready story in the order makes refinement next, and the call writes nothing', (t) => {
  const dir = heldBack(t, [[]]);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-1').record.held, 'too big');
  assert.deepEqual(stepOf(dir), { ok: true, step: 'refinement', warnings: [] });
});

test('a held story and the story that builds on it are all the order has ready: refinement next, and one more link changes nothing', (t) => {
  const dir = heldBack(t, [[], ['ST-1']]);
  assert.deepEqual(cli(dir, 'backlog', 'show').record.map((e) => e.id).sort(), ['ST-1', 'ST-2']);
  assert.equal(stepOf(dir).step, 'refinement');
  const far = heldBack(t, [[], ['ST-1'], ['ST-2']]);
  assert.equal(stepOf(far).step, 'refinement');
});

test('a ready story that is not held and builds on nothing held makes sprint planning next, wherever in the order it sits', (t) => {
  const dir = heldBack(t, [[], ['ST-1'], ['ST-2']]);
  assert.equal(addStoryTo(dir), 'ST-4');
  assert.equal(stepOf(dir).step, 'sprint-planning');
  assert.equal(cli(dir, 'backlog', 'move', '--id', 'ST-4', '--to', 'top').ok, true);
  assert.equal(cli(dir, 'backlog', 'show').record[0].id, 'ST-4');
  assert.equal(stepOf(dir).step, 'sprint-planning');
});

const backlogStory = (dir) => cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], epic: '', size: 'S' })).record.id;

test('a ready story that builds on a story still in backlog can not be planned: refinement next, beside the held one or alone', (t) => {
  const dir = heldBack(t, [[], ['ST-1']]);
  assert.equal(addStoryTo(dir, [backlogStory(dir)]), 'ST-4');
  assert.equal(stepOf(dir).step, 'refinement');
  const alone = project(t);
  assert.equal(addStoryTo(alone, [backlogStory(alone)]), 'ST-2');
  assert.deepEqual(stepOf(alone), { ok: true, step: 'refinement', warnings: [] });
});

test('a ready story that builds on a backlog story through another ready story waits too, and a plannable story anywhere makes sprint planning next', (t) => {
  const dir = project(t);
  const mid = addStoryTo(dir, [backlogStory(dir)]);
  addStoryTo(dir, [mid]);
  assert.equal(stepOf(dir).step, 'refinement');
  addStoryTo(dir);
  assert.equal(stepOf(dir).step, 'sprint-planning');
});

test('with nothing in the order but done work, the step is nothing', (t) => {
  const dir = heldBack(t, [[]]);
  const file = join(agileDir(dir), 'stories', 'ST-1.json');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), status: 'done', held: '' }, null, 2)}\n`);
  assert.equal(stepOf(dir).step, 'nothing');
});

test('an accepted sprint the release branch does not hold answers review, and the call writes no agile file and moves no ref', (t) => {
  const dir = project(t);
  const root = dirname(dir);
  const env = ENV(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env }).trim();
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'root');
  git('branch', '-M', 'main');
  assert.equal(cli(dir, 'release-branch').ok, true);
  item(dir, 'only');
  const story = readyStory(dir, 'BL-1');
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [story] })).ok, true);
  assert.equal(cli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', story, 'in-progress');
  move(dir, 'story', story, 'review');
  assert.equal(pass(dir, story).ok, true);
  move(dir, 'sprint', 1, 'in-review');
  assert.equal(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  const release = 'release/v5.0';
  git('switch', '-q', 'cadence/sprint-1');
  writeFileSync(join(root, 'b.txt'), 'b\n');
  git('add', 'b.txt');
  git('commit', '-q', '-m', 'sprint work');
  git('switch', '-q', release);
  const refs = git('for-each-ref');
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['review', 1]);
  assert.equal(git('for-each-ref'), refs);
  assert.equal(cli(dir, 'sprint', 'merge-back', '--id', '1').merged, true);
  assert.equal(stepOf(dir).step, 'retrospective');
});

test('with the records committed, a sent-back outcome the user cleared with a fix story is not put back from the sprint branch\'s last commit', (t) => {
  const dir = project(t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: ENV(dir) }).trim();
  const keep = (msg) => { git('add', '-A', '--', '.planning'); git('commit', '-q', '-m', msg); };
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'root');
  git('branch', '-M', 'main');
  assert.equal(cli(dir, 'release-branch').ok, true);
  git('switch', '-q', 'release/v5.0');
  item(dir, 'only');
  const story = readyStory(dir, 'BL-1');
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [story] })).ok, true);
  keep('plan sprint 1');
  assert.equal(cli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git('switch', '-q', 'cadence/sprint-1');
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', story, 'in-progress');
  move(dir, 'story', story, 'review');
  assert.equal(pass(dir, story).ok, true);
  move(dir, 'sprint', 1, 'in-review');
  assert.equal(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back').ok, true);
  keep('review sprint 1: sent back');
  assert.deepEqual([stepOf(dir).step, cli(dir, 'sprint', 'standing', '--id', '1').standing], ['review', 'sent-back-not-landed']);
  const fix = cli(dir, 'sprint', 'fix-story', '--id', '1', '--payload', payload(dir, { delivers: 'the fix', acceptance: ['it is fixed'], files: ['fix.mjs'], builds_on: [], size: 'S' }));
  assert.equal(fix.ok, true, JSON.stringify(fix));
  assert.notEqual(git('status', '--porcelain', '--untracked-files=no'), '');
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['build', 1]);
  const at = cli(dir, 'sprint', 'standing', '--id', '1');
  assert.deepEqual([at.standing, at.outcome], ['no-outcome', '']);
});

test('an empty planned wave reaches review once the build starts the sprint', (t) => {
  const dir = project(t);
  const id = addStoryTo(dir);
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [id] })).ok, true);
  assert.equal(cli(dir, 'story', 'hold', '--id', id, '--why', 'too many tasks').ok, true);
  const wave = cli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.sprint_status, wave.stories], ['planned', []]);
  move(dir, 'sprint', 1, 'building');
  assert.equal(stepOf(dir).step, 'review');
  move(dir, 'sprint', 1, 'in-review');
});

test('two failed checks hold the build and its dependents through review, and unhold resumes its fix', (t) => {
  const dir = project(t);
  const id = addStoryTo(dir);
  const dependent = addStoryTo(dir, [id]);
  const free = addStoryTo(dir);
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload(dir, { stories: [id, dependent, free] })).ok, true);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', id, 'in-progress');
  const check = () => {
    move(dir, 'story', id, 'review');
    return cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, { built: '', lines: [{ line: 'a', ruling: 'fail', showed: 'missing' }] }));
  };
  const wave = () => cli(dir, 'sprint', 'wave', '--id', '1');
  assert.equal(check().record.held, '');
  assert.equal(wave().kind, 'unfinished');
  const second = check();
  assert.deepEqual([second.record.held, second.after], ['failed its check twice: lines 1', 'in-progress']);
  assert.deepEqual(wave().stories.map((s) => s.id), [free]);
  assert.deepEqual(wave().left_out.map((s) => [s.id, s.held, s.held_on]), [[id, true, []], [dependent, false, [id]]]);
  move(dir, 'story', free, 'in-progress');
  move(dir, 'story', free, 'review');
  assert.equal(pass(dir, free).ok, true);
  assert.equal(stepOf(dir).step, 'review');
  move(dir, 'sprint', 1, 'in-review');
  move(dir, 'sprint', 1, 'building');
  assert.equal(cli(dir, 'story', 'unhold', '--id', id).record.result, second.record.result);
  assert.equal(stepOf(dir).step, 'build');
  assert.equal(wave().kind, 'unfinished');
  move(dir, 'story', id, 'review');
  assert.equal(pass(dir, id).after, 'done');
  assert.deepEqual(wave().stories.map((s) => s.id), [dependent]);
});
