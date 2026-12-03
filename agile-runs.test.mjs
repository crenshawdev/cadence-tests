// Zero-dep tests for runs on an agile project: every piece of work is phase 0 there, so a close follows its own dispatch.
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
const open = (root, sha) => planning(root, 'trace', 'append', '--sprint', SPRINT, '--family', 'lifecycle', '--event', 'phase_start', '--sha', sha).corr;
const dispatch = (root, story, role) => planning(root, 'trace', 'append', '--sprint', SPRINT, '--story', story, '--family', 'lifecycle', '--event', 'dispatch', '--role', role);
const close = (root, story, role, ...more) => planning(root, 'trace', 'close', '--sprint', SPRINT, '--story', story, '--role', role, ...more);
const render = (root) => planning(root, 'trace', 'render');
// the SubagentStop hook itself, for a worker that stopped with no transcript to read
const stop = (root, id) => spawnSync('node', [join(BIN, 'subagent-trace.mjs')],
  { input: JSON.stringify({ cwd: root, agent_type: 'cadence:cad-reviewer', agent_id: id }), encoding: 'utf8' });

for (const [name, order] of [['in the order they opened', [1, 2]], ['in the reverse order', [2, 1]]]) {
  test(`two stories of one sprint open at once, closed ${name}, each close pairs with its own dispatch`, (t) => {
    const { root } = withStories(t);
    const first = open(root, 'aaaaaaa-1');
    dispatch(root, STORY, 'cad-executor');
    const second = open(root, 'bbbbbbb-2');
    dispatch(root, STORY2, 'cad-executor');
    const closes = {
      1: () => assert.equal(close(root, STORY, 'cad-executor', '--tokens', '100').corr, first),
      2: () => assert.equal(close(root, STORY2, 'cad-executor').corr, second),
    };
    for (const n of order) closes[n]();
    const rendered = render(root);
    assert.deepEqual(rendered.unpaired, []);
    assert.equal(rendered.roles['cad-executor'].tokens, 100);
  });
}

test("a story close whose own dispatch never landed doesn't take another story's run", (t) => {
  const { root } = withStories(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, STORY, 'cad-executor');
  const second = open(root, 'bbbbbbb-2');
  assert.equal(close(root, STORY2, 'cad-executor').corr, second);
  const waiting = render(root).unpaired;
  assert.deepEqual(waiting.map((b) => [b.corr, b.plan, b.role]), [[first, STORY_REL, 'cad-executor']]);
});

test("two live stories each sending a reviewer: the real stop hook and the hand-written closes give each its own bracket", (t) => {
  const { root, dir } = withStories(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, STORY, 'cad-reviewer');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, STORY2, 'cad-reviewer');
  stop(root, 'a1');
  assert.equal(close(root, STORY, 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100').corr, first);
  stop(root, 'b2');
  assert.equal(close(root, STORY2, 'cad-reviewer', '--agent-id', 'b2', '--tokens', '200').corr, second);
  const rendered = render(root);
  assert.deepEqual(rendered.unpaired, []);
  assert.deepEqual(rendered.brackets.map((b) => [b.corr, b.plan, b.agent_id, b.tokens]),
    [[first, STORY_REL, 'a1', 100], [second, STORY2_REL, 'b2', 200]]);
  // the hook stayed out of the first stop, where two runs each held an open reviewer, and closed the second
  assert.deepEqual(events(dir).filter((e) => e.event === 'return' && e.tokens === undefined).map((e) => e.agent_id), ['b2']);
});

test("a close whose own dispatch never landed stays on its own run, leaving an earlier run's finished bracket alone", (t) => {
  const { root } = withStories(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, STORY, 'cad-reviewer');
  close(root, STORY, 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100');
  const before = render(root).brackets;
  const second = open(root, 'bbbbbbb-2');
  assert.equal(close(root, STORY, 'cad-reviewer', '--agent-id', 'b2', '--tokens', '200').corr, second);
  const after = render(root).brackets.filter((b) => b.corr === first);
  assert.deepEqual(after.map((b) => [b.end, b.tokens]), before.map((b) => [b.end, b.tokens]));
});

test('a close with no dispatch of its story, or with --anchor, takes the run it took before', (t) => {
  const { root } = withStories(t);
  const first = open(root, 'aaaaaaa-1');
  const second = open(root, 'bbbbbbb-2');
  assert.equal(close(root, STORY, 'cad-executor').corr, second);
  dispatch(root, STORY2, 'cad-executor');
  assert.equal(close(root, STORY2, 'cad-executor', '--anchor', 'aaaaaaa-1').corr, first);
});

test("a dispatch the router recorded for a story pairs with that story's close", (t) => {
  const { root, dir } = withStories(t);
  assert.equal(call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT, '--story', STORY, '--bracket-read', 'a.diff').ok, true);
  assert.equal(call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT, '--story', STORY2, '--bracket-read', 'a.diff').ok, true);
  assert.equal(close(root, STORY2, 'cad-executor').corr, SPRINT_REL);
  const waiting = render(root).unpaired;
  assert.deepEqual(waiting.map((b) => [b.corr, b.plan]), [[SPRINT_REL, STORY_REL]]);
  assert.equal(close(root, STORY, 'cad-executor').corr, SPRINT_REL);
  assert.deepEqual(render(root).unpaired, []);
  assert.deepEqual(events(dir).filter((e) => e.event === 'return').map((e) => [e.phase, e.plan]),
    [[SPRINT_REL, STORY2_REL], [SPRINT_REL, STORY_REL]]);
});

test('an append naming a link, a file outside the agile folder, or an old-path project is refused, and the record is unchanged', (t) => {
  const { root, dir } = withStories(t);
  writeFileSync(join(dir, 'outside.md'), '# Not in the agile folder\n');
  symlinkSync(join(agileDir(dir), 's1', 't-1.md'), join(agileDir(dir), 's1', 'link.md'));
  open(root, 'aaaaaaa-1');
  const bytes = readFileSync(traceFile(dir), 'utf8');
  const refused = (re, sub, ...flags) => {
    const out = planning(root, 'trace', sub, ...flags, '--role', 'cad-executor');
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'bad-args');
    assert.match(out.detail, re);
    assert.equal(readFileSync(traceFile(dir), 'utf8'), bytes);
  };
  const append = ['--family', 'lifecycle', '--event', 'dispatch'];
  refused(/is a link/, 'append', ...append, '--sprint', SPRINT, '--story', '.planning/agile/s1/link.md');
  refused(/is not inside/, 'append', ...append, '--sprint', join(dir, 'outside.md'));
  refused(/is not a file/, 'close', '--sprint', SPRINT, '--story', '.planning/agile/s1/absent.md');
  refused(/needs --sprint/, 'append', ...append, '--story', STORY);
  refused(/can't be given with them/, 'append', ...append, '--sprint', SPRINT, '--phase', '2');
  refused(/can't be given with them/, 'close', '--sprint', SPRINT, '--story', STORY, '--plan', '1');
  const old = scratch('cad-agile-runs-old-', t);
  const oldDir = answerSetup(join(old, '.planning'));
  const out = planning(old, 'trace', 'append', '--sprint', SPRINT, '--family', 'lifecycle', '--event', 'dispatch');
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

test('two /cad-task runs on an agile project, the first closing after the second opens, each close pairs with its own dispatch', (t) => {
  twoTaskRuns(started(t).root);
});

test('two /cad-task runs on an old-path project pair the same way', (t) => {
  twoTaskRuns(dirname(answerSetup(join(scratch('cad-agile-runs-old-', t), '.planning'))));
});

const resolveStory = (root, ...more) => call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT, '--story', STORY, ...more);

test('the router records a resolve under the sprint and story it names, and says a sprint alone computes no floor', (t) => {
  const { root, dir } = started(t);
  withStory(dir);
  assert.equal(resolveStory(root, '--bracket-read', 'a.diff').ok, true);
  const got = events(dir);
  assert.deepEqual(got.map((e) => [`${e.family}/${e.event}`, e.phase, e.plan, e.corr]), [
    ['lifecycle/dispatch', 'agile/s1.md', STORY_REL, 'agile/s1.md'],
    ['routing/resolve', 'agile/s1.md', STORY_REL, 'agile/s1.md']]);
  const alone = call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT);
  assert.equal(alone.ok, true);
  assert.ok(alone.reason.some((x) => /no risk-floor computation: a sprint with no story names no plan/.test(x)), JSON.stringify(alone.reason));
  const lone = events(dir).slice(2);
  assert.deepEqual(lone.map((e) => [`${e.family}/${e.event}`, e.phase, 'plan' in e]), [['routing/resolve', 'agile/s1.md', false]]);
});

test('the router records nothing on an agile project given neither a sprint nor a phase', (t) => {
  const { root, dir } = started(t);
  const out = call(root, 'route.mjs', 'resolve', '--role', 'cad-reviewer', '--bracket-read', 'a.diff', '--bracket-plan', 'e-01-1-review');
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
  refused(/--bracket-plan/, '--sprint', SPRINT, '--story', STORY, '--bracket-plan', 'e-01-1');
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

test('an outside reviewer on an agile project records under the sprint and story it names', (t) => {
  const { root, dir } = started(t);
  withStory(dir);
  assert.equal(provider(root, '--sprint', SPRINT, '--story', STORY).reason, 'no-key');
  assert.equal(provider(root, '--sprint', SPRINT).reason, 'no-key');
  assert.deepEqual(requests(dir).map((e) => [e.event, e.phase, e.plan, e.corr, e.outcome]), [
    ['request', 'agile/s1.md', STORY_REL, 'agile/s1.md', 'no-key'],
    ['request', 'agile/s1.md', undefined, 'agile/s1.md', 'no-key']]);
});

test('an outside reviewer on an agile project given no sprint records nothing', (t) => {
  const { root, dir } = started(t);
  assert.equal(provider(root).reason, 'no-key');
  assert.equal(existsSync(traceFile(dir)), false);
});

test("a sprint or story the judge refuses is refused with the judge's sentence, and nothing is recorded", (t) => {
  const { root, dir } = started(t);
  withStory(dir);
  writeFileSync(join(dir, 'outside.md'), '# Not in the agile folder\n');
  for (const [flags, re] of [
    [['--sprint', SPRINT, '--story', join(dir, 'outside.md')], /--story .*is not inside/],
    [['--sprint', SPRINT, '--story', '.planning/agile/s1/absent.md'], /--story .*is not a file/],
    [['--story', STORY], /--story needs --sprint/]]) {
    const out = provider(root, ...flags);
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'bad-args');
    assert.match(out.detail, re);
  }
  const consult = call(root, 'review-provider.mjs', 'consult', '--provider', 'openai', '--model', 'gpt-5', '--sprint', SPRINT, '--story', '.planning/agile/s1/absent.md');
  assert.equal(consult.reason, 'bad-args');
  assert.equal(existsSync(traceFile(dir)), false);
});

test("an old-path project's outside reviewer still records under its cursor's phase, with no plan key", (t) => {
  const root = scratch('cad-agile-runs-cursor-', t);
  const dir = answerSetup(join(root, '.planning'));
  assert.equal(writeState(dir, { cycleOpen: true, cursor: { phase: 3, status: 'planned', next: '/cad-execute 3', updated: '2026-01-01' }, phases: [], requirements: [] }).ok, true);
  assert.equal(provider(root).reason, 'no-key');
  const [e] = requests(dir);
  assert.equal(e.phase, 3);
  assert.equal('plan' in e, false);
});

test("an agent id seen only before this close's own dispatch is a reused one, and doesn't move the close", (t) => {
  const { root } = withStories(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, STORY, 'cad-reviewer');
  close(root, STORY, 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, STORY, 'cad-reviewer');
  assert.notEqual(first, second);
  assert.equal(close(root, STORY, 'cad-reviewer', '--agent-id', 'a1', '--tokens', '200').corr, second);
  assert.deepEqual(render(root).unpaired, []);
});

test("another session's dispatch of the same key between this worker's stop and its close doesn't take the close", (t) => {
  const { root } = withStories(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, STORY, 'cad-reviewer');
  stop(root, 'a1');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, STORY, 'cad-reviewer');
  assert.equal(close(root, STORY, 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100').corr, first);
  assert.equal(close(root, STORY, 'cad-reviewer', '--agent-id', 'b2', '--tokens', '200').corr, second);
  assert.deepEqual(render(root).unpaired, []);
});
