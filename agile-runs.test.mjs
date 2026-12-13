// Zero-dep tests for the run record and the router on an agile project: the sprint and story judge, and the story floor.
// Run: node --test tests/agile-runs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile, writeState } from '../cadence-core/bin/lib/project-state.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const call = (cwd, script, ...args) => {
  const r = spawnSync('node', [join(BIN, script), ...args], { cwd, encoding: 'utf8', input: '{}', env: { ...process.env, OPENAI_API_KEY: '' } });
  return JSON.parse(r.stdout);
};
const planning = (cwd, ...args) => call(cwd, 'planning.mjs', ...args);

/** A repository on the agile path, with its folder. */
function started(t) {
  const root = scratch('cad-agile-runs-', t);
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'work']);
  const dir = answerSetup(join(root, '.planning'));
  assert.equal(markAgile(dir).ok, true);
  mkdirSync(agileDir(dir));
  return { root, dir };
}

// A story's record holds its files list, which is what the router floors on. The secret is assembled, as
// route.test.mjs does, so this file doesn't carry a line the detector reads.
const SECRET_BODY = `export const FIXTURE_${'API'}_${'KEY'} = read();\n`;
const SPRINT = '.planning/agile/s1.md';
const SPRINT_REL = 'agile/s1.md';
const STORY = '.planning/agile/s1/t-1.md';
const STORY_REL = 'agile/s1/t-1.md';
const STORY2 = '.planning/agile/s1/t-2.md';
const STORY2_REL = 'agile/s1/t-2.md';

/** A sprint file and a story file in the agile folder, the story declaring `files`. */
function withStory(dir, files = ['docs/README.md'], name = 't-1.md') {
  mkdirSync(join(agileDir(dir), 's1'), { recursive: true });
  writeFileSync(join(agileDir(dir), 's1.md'), '# Sprint\n');
  writeFileSync(join(agileDir(dir), 's1', name), `---\nfiles:\n${files.map((f) => `  - ${f}\n`).join('')}---\n\n# Story\n`);
}
const traceFile = (dir) => join(recordsDir(dir), 'trace.jsonl');

/** An agile project holding a sprint and two stories. */
function withStories(t) {
  const made = started(t);
  withStory(made.dir);
  withStory(made.dir, ['docs/README.md'], 't-2.md');
  return made;
}

const events = (dir) => readFileSync(traceFile(dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
test('an append naming a link, a file outside the agile folder, or an old-path project is refused, and the record is unchanged', (t) => {
  const { root, dir } = withStories(t);
  writeFileSync(join(dir, 'outside.md'), '# Not in the agile folder\n');
  symlinkSync(join(agileDir(dir), 's1', 't-1.md'), join(agileDir(dir), 's1', 'link.md'));
  assert.equal(planning(root, 'trace', 'append', '--sprint', SPRINT, '--story', STORY, '--family', 'outcome', '--event', 'rearm').written, true);
  const bytes = readFileSync(traceFile(dir), 'utf8');
  const refused = (re, sub, ...flags) => {
    const out = planning(root, 'trace', sub, ...flags);
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'bad-args');
    assert.match(out.detail, re);
    assert.equal(readFileSync(traceFile(dir), 'utf8'), bytes);
  };
  const append = ['--family', 'outcome', '--event', 'rearm'];
  refused(/is a link/, 'append', ...append, '--sprint', SPRINT, '--story', '.planning/agile/s1/link.md');
  refused(/is not inside/, 'append', ...append, '--sprint', join(dir, 'outside.md'));
  refused(/is not a file/, 'append', ...append, '--sprint', SPRINT, '--story', '.planning/agile/s1/absent.md');
  refused(/needs --sprint/, 'append', ...append, '--story', STORY);
  refused(/can't be given with them/, 'append', ...append, '--sprint', SPRINT, '--phase', '2');
  refused(/can't be given with them/, 'append', ...append, '--sprint', SPRINT, '--story', STORY, '--plan', '1');
  const old = scratch('cad-agile-runs-old-', t);
  const oldDir = answerSetup(join(old, '.planning'));
  const out = planning(old, 'trace', 'append', '--sprint', SPRINT, '--family', 'outcome', '--event', 'rearm');
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'bad-args');
  assert.match(out.detail, /is not on the agile path/);
  assert.equal(existsSync(traceFile(oldDir)), false);
});

// /cad-task keeps phase 0 as its task number, so its runs are phase 0 with a slug on both paths
const taskCall = (root, sub, ...more) => planning(root, 'trace', sub, '--phase', '0', ...more);
const twoTaskRuns = (root) => {
  const first = taskCall(root, 'append', '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'aaaaaaa-1').corr;
  taskCall(root, 'append', '--family', 'lifecycle', '--event', 'dispatch', '--plan', 'fix-typo', '--role', 'cad-task');
  const second = taskCall(root, 'append', '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'bbbbbbb-2').corr;
  taskCall(root, 'append', '--family', 'lifecycle', '--event', 'dispatch', '--plan', 'add-flag', '--role', 'cad-task');
  assert.equal(taskCall(root, 'close', '--plan', 'fix-typo', '--role', 'cad-task').corr, first);
  assert.equal(taskCall(root, 'close', '--plan', 'add-flag', '--role', 'cad-task').corr, second);
  assert.deepEqual(planning(root, 'trace', 'render', '--phase', '0').unpaired, []);
};

const resolveStory = (root, ...more) => call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT, '--story', STORY, ...more);

test('the router records nothing on an agile project given neither a sprint nor a phase', (t) => {
  const { root, dir } = started(t);
  const out = call(root, 'route.mjs', 'resolve', '--role', 'cad-reviewer');
  assert.equal(out.ok, true);
  assert.equal(existsSync(traceFile(dir)), false);
});

test('a sprint or story the judge refuses is refused as usage, and nothing is recorded', (t) => {
  const { root, dir } = started(t);
  withStory(dir);
  writeFileSync(join(dir, 'outside.md'), '# Not in the agile folder\n');
  symlinkSync(join(agileDir(dir), 's1', 't-1.md'), join(agileDir(dir), 's1', 'link.md'));
  withStory(dir, ['docs/README.md'], 'has space.md');
  withStory(dir, ['docs/README.md'], 'has,comma.md');
  const refused = (re, ...flags) => {
    const out = call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', ...flags);
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'usage');
    assert.match(out.detail, re);
  };
  refused(/is not inside/, '--sprint', SPRINT, '--story', join(dir, 'outside.md'));
  refused(/is a link/, '--sprint', SPRINT, '--story', '.planning/agile/s1/link.md');
  refused(/whitespace or a comma/, '--sprint', SPRINT, '--story', '.planning/agile/s1/has space.md');
  refused(/whitespace or a comma/, '--sprint', SPRINT, '--story', '.planning/agile/s1/has,comma.md');
  refused(/is not a file/, '--sprint', SPRINT, '--story', '.planning/agile/s1/absent.md');
  refused(/needs --sprint/, '--story', STORY);
  refused(/can't be given with them/, '--sprint', SPRINT, '--phase', '2');
  refused(/can't be given with them/, '--sprint', SPRINT, '--story', STORY, '--plan', '1');
  assert.equal(existsSync(traceFile(dir)), false);
});

test('a sprint or story on an old-path project is refused, and nothing is recorded', (t) => {
  const root = scratch('cad-agile-runs-old-', t);
  const dir = answerSetup(join(root, '.planning'));
  mkdirSync(join(dir, 'agile'));
  writeFileSync(join(dir, 'agile', 's1.md'), '# Sprint\n');
  const out = call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'usage');
  assert.match(out.detail, /is not on the agile path/);
  assert.equal(existsSync(traceFile(dir)), false);
});

/** One agile.mjs call that must succeed; a last argument that isn't a string is its payload, written to a file beside the planning folder. */
function made(dir, ...args) {
  if (typeof args.at(-1) !== 'string') {
    const file = join(dirname(dir), 'record-payload.json');
    writeFileSync(file, JSON.stringify(args.pop()));
    args.push('--payload', file);
  }
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json') };
  const r = JSON.parse(spawnSync('node', [join(BIN, 'agile.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env }).stdout);
  assert.equal(r.ok, true, JSON.stringify(r));
}

test("a story whose record declares files that touch a risk surface raises the floor, and a clean story doesn't", (t) => {
  const { root, dir } = started(t);
  for (const files of [['src/load.mjs'], ['docs/README.md']]) made(dir, 'story', 'add', { delivers: 'd', acceptance: ['a'], files, builds_on: [], size: 'S' });
  for (const id of ['ST-1', 'ST-2']) made(dir, 'story', 'move', '--id', id, '--to', 'ready');
  made(dir, 'sprint', 'add', { stories: ['ST-1', 'ST-2'] });
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'src', 'load.mjs'), SECRET_BODY);
  writeFileSync(join(root, 'docs', 'README.md'), '# Readme\n');
  const sprint = '.planning/agile/sprints/1/sprint.json';
  const floor = (story) => call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', sprint, '--story', story);
  const risky = floor('.planning/agile/stories/ST-1.json');
  assert.equal(risky.verify, 'on');
  assert.ok(risky.reason.some((x) => /story agile\/stories\/ST-1\.json: src\/load\.mjs touches secrets/.test(x)), JSON.stringify(risky.reason));
  assert.equal(floor('.planning/agile/stories/ST-2.json').verify, 'off');

  // a record that doesn't read, and a markdown story file, are no lease: the floor is raised and a warning names the file
  writeFileSync(join(agileDir(dir), 'stories', 'ST-2.json'), '{ not json');
  const broken = floor('.planning/agile/stories/ST-2.json');
  assert.equal(broken.verify, 'on');
  assert.ok(broken.warnings.some((x) => x.includes('ST-2.json')), JSON.stringify(broken.warnings));
  withStory(dir, ['docs/README.md'], 't-2.md');
  const markdown = floor('.planning/agile/s1/t-2.md');
  assert.equal(markdown.verify, 'on');
  assert.ok(markdown.warnings.some((x) => x.includes('t-2.md')), JSON.stringify(markdown.warnings));
});

const provider = (root, ...flags) => call(root, 'review-provider.mjs', 'review', '--provider', 'openai', '--model', 'gpt-5', '--key-file', join(root, 'absent.env'), ...flags);
const requests = (dir) => (existsSync(traceFile(dir)) ? events(dir) : []).filter((e) => e.family === 'provider');

test('an outside reviewer on an agile project given no sprint records nothing', (t) => {
  const { root, dir } = started(t);
  assert.equal(provider(root).reason, 'no-key');
  assert.equal(existsSync(traceFile(dir)), false);
});

