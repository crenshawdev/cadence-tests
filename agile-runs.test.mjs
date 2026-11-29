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

const events = (dir) => readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const open = (root, sha) => planning(root, 'trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', 'phase_start', '--sha', sha).corr;
const dispatch = (root, plan, role) => planning(root, 'trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', 'dispatch', '--plan', plan, '--role', role);
const close = (root, plan, role, ...more) => planning(root, 'trace', 'close', '--phase', '0', '--plan', plan, '--role', role, ...more);
// the SubagentStop hook itself, for a worker that stopped with no transcript to read
const stop = (root, id) => spawnSync('node', [join(BIN, 'subagent-trace.mjs')],
  { input: JSON.stringify({ cwd: root, agent_type: 'cadence:cad-reviewer', agent_id: id }), encoding: 'utf8' });

test('two pieces of work open at once each close under their own run, and nothing is left unpaired', (t) => {
  const { root } = started(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, 'e-01-1', 'cad-task');
  dispatch(root, 'e-01-1-review', 'cad-reviewer');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, 'fix-typo', 'cad-task');
  assert.equal(close(root, 'e-01-1-review', 'cad-reviewer', '--tokens', '100').corr, first);
  assert.equal(close(root, 'e-01-1', 'cad-task').corr, first);
  assert.equal(close(root, 'fix-typo', 'cad-task').corr, second);
  const render = planning(root, 'trace', 'render', '--phase', '0');
  assert.deepEqual(render.unpaired, []);
  assert.equal(render.roles['cad-reviewer'].tokens, 100);
});

test('two live runs each sending a reviewer: the real stop hook and the hand-written closes give each its own bracket', (t) => {
  const { root, dir } = started(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, 'e-01-1-review', 'cad-reviewer');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, 'e-01-2-review', 'cad-reviewer');
  stop(root, 'a1');
  assert.equal(close(root, 'e-01-1-review', 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100').corr, first);
  stop(root, 'b2');
  assert.equal(close(root, 'e-01-2-review', 'cad-reviewer', '--agent-id', 'b2', '--tokens', '200').corr, second);
  const render = planning(root, 'trace', 'render', '--phase', '0');
  assert.deepEqual(render.unpaired, []);
  assert.deepEqual(render.brackets.map((b) => [b.corr, b.plan, b.agent_id, b.tokens]),
    [[first, 'e-01-1-review', 'a1', 100], [second, 'e-01-2-review', 'b2', 200]]);
  // the hook stayed out of the first stop, where two runs each held an open reviewer, and closed the second
  assert.deepEqual(events(dir).filter((e) => e.event === 'return' && e.tokens === undefined).map((e) => e.agent_id), ['b2']);
});

test("a close whose own dispatch never landed stays on its own run, leaving an earlier run's finished bracket alone", (t) => {
  const { root } = started(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, 'cad-reviewer', 'cad-reviewer');
  close(root, 'cad-reviewer', 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100');
  const before = planning(root, 'trace', 'render', '--phase', '0').brackets;
  const second = open(root, 'bbbbbbb-2');
  assert.equal(close(root, 'cad-reviewer', 'cad-reviewer', '--agent-id', 'b2', '--tokens', '200').corr, second);
  const after = planning(root, 'trace', 'render', '--phase', '0').brackets.filter((b) => b.corr === first);
  assert.deepEqual(after.map((b) => [b.end, b.tokens]), before.map((b) => [b.end, b.tokens]));
});

test('a close with no dispatch of its plan, or with --anchor, takes the run it took before', (t) => {
  const { root } = started(t);
  const first = open(root, 'aaaaaaa-1');
  const second = open(root, 'bbbbbbb-2');
  assert.equal(close(root, 'never-sent', 'cad-task').corr, second);
  dispatch(root, 'later', 'cad-task');
  assert.equal(close(root, 'later', 'cad-task', '--anchor', 'aaaaaaa-1').corr, first);
});

// A story's file holds its plan, so its `files:` frontmatter is what the router floors on. The secret is assembled, as
// route.test.mjs does, so this file doesn't carry a line the detector reads.
const SECRET_BODY = `export const FIXTURE_${'API'}_${'KEY'} = read();\n`;
const SPRINT = '.planning/agile/s1.md';
const STORY = '.planning/agile/s1/t-1.md';
const STORY_REL = 'agile/s1/t-1.md';

/** A sprint file and a story file in the agile folder, the story declaring `files`. */
function withStory(dir, files = ['docs/README.md'], name = 't-1.md') {
  mkdirSync(join(agileDir(dir), 's1'), { recursive: true });
  writeFileSync(join(agileDir(dir), 's1.md'), '# Sprint\n');
  writeFileSync(join(agileDir(dir), 's1', name), `---\nfiles:\n${files.map((f) => `  - ${f}\n`).join('')}---\n\n# Story\n`);
}
const traceFile = (dir) => join(recordsDir(dir), 'trace.jsonl');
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

test("a story whose declared files touch a risk surface raises the floor, and a clean story doesn't", (t) => {
  const { root, dir } = started(t);
  withStory(dir, ['src/load.mjs'], 't-1.md');
  withStory(dir, ['docs/README.md'], 't-2.md');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'src', 'load.mjs'), SECRET_BODY);
  writeFileSync(join(root, 'docs', 'README.md'), '# Readme\n');
  const risky = resolveStory(root);
  assert.equal(risky.verify, 'on');
  assert.ok(risky.reason.some((x) => /story agile\/s1\/t-1\.md: src\/load\.mjs touches secrets/.test(x)), JSON.stringify(risky.reason));
  const clean = call(root, 'route.mjs', 'resolve', '--role', 'cad-executor', '--sprint', SPRINT, '--story', '.planning/agile/s1/t-2.md');
  assert.equal(clean.verify, 'off');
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
  const { root } = started(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, 'e-01-1-review', 'cad-reviewer');
  close(root, 'e-01-1-review', 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, 'e-01-1-review', 'cad-reviewer');
  assert.notEqual(first, second);
  assert.equal(close(root, 'e-01-1-review', 'cad-reviewer', '--agent-id', 'a1', '--tokens', '200').corr, second);
  assert.deepEqual(planning(root, 'trace', 'render', '--phase', '0').unpaired, []);
});

test("another session's dispatch of the same key between this worker's stop and its close doesn't take the close", (t) => {
  const { root } = started(t);
  const first = open(root, 'aaaaaaa-1');
  dispatch(root, '1', 'cad-reviewer');
  stop(root, 'a1');
  const second = open(root, 'bbbbbbb-2');
  dispatch(root, '1', 'cad-reviewer');
  assert.equal(close(root, '1', 'cad-reviewer', '--agent-id', 'a1', '--tokens', '100').corr, first);
  assert.equal(close(root, '1', 'cad-reviewer', '--agent-id', 'b2', '--tokens', '200').corr, second);
  assert.deepEqual(planning(root, 'trace', 'render', '--phase', '0').unpaired, []);
});
