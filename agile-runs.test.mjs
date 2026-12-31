// Zero-dep tests for the run record on an agile project: the sprint and story judge.
// Run: node --test tests/agile-runs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const call = (cwd, script, ...args) => {
  const r = spawnSync('node', [join(BIN, script), ...args], { cwd, encoding: 'utf8', input: '{}', env: { ...process.env, OPENAI_API_KEY: '', CADENCE_GLOBAL_CONFIG: join(cwd, 'no-global.json') } });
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

const SPRINT = '.planning/agile/s1.md';
const STORY = '.planning/agile/s1/t-1.md';

/** A sprint file and a story file in the agile folder, the story declaring `files`. */
function withStory(dir, files = ['docs/README.md'], name = 't-1.md') {
  mkdirSync(join(agileDir(dir), 's1'), { recursive: true });
  writeFileSync(join(agileDir(dir), 's1.md'), '# Sprint\n');
  writeFileSync(join(agileDir(dir), 's1', name), `---\nfiles:\n${files.map((f) => `  - ${f}\n`).join('')}---\n\n# Story\n`);
}
const traceFile = (dir) => join(recordsDir(dir), 'trace.jsonl');

test('an append naming a link, a file outside the agile folder, or an unmarked folder is refused, and the record is unchanged', (t) => {
  const { root, dir } = started(t);
  withStory(dir);
  writeFileSync(join(dir, 'outside.md'), '# Not in the agile folder\n');
  symlinkSync(join(agileDir(dir), 's1', 't-1.md'), join(agileDir(dir), 's1', 'link.md'));
  const append = ['--family', 'outcome', '--event', 'rearm', '--trigger', 'diff', '--base', 'aaaaaaa', '--sha', 'bbbbbbb'];
  assert.equal(planning(root, 'trace', 'append', '--sprint', SPRINT, '--story', STORY, ...append).written, true);
  const bytes = readFileSync(traceFile(dir), 'utf8');
  const refused = (re, sub, ...flags) => {
    const out = planning(root, 'trace', sub, ...flags);
    assert.equal(out.ok, false);
    assert.equal(out.reason, 'bad-args');
    assert.match(out.detail, re);
    assert.equal(readFileSync(traceFile(dir), 'utf8'), bytes);
  };
  refused(/is a link/, 'append', ...append, '--sprint', SPRINT, '--story', '.planning/agile/s1/link.md');
  refused(/is not inside/, 'append', ...append, '--sprint', join(dir, 'outside.md'));
  refused(/is not a file/, 'append', ...append, '--sprint', SPRINT, '--story', '.planning/agile/s1/absent.md');
  refused(/needs --sprint/, 'append', ...append, '--story', STORY);
  refused(/can't be given with them/, 'append', ...append, '--sprint', SPRINT, '--phase', '0');
  refused(/can't be given with them/, 'append', ...append, '--sprint', SPRINT, '--phase', '2');
  refused(/can't be given with them/, 'append', ...append, '--sprint', SPRINT, '--story', STORY, '--plan', '1');
  const old = scratch('cad-agile-runs-old-', t);
  const oldDir = answerSetup(join(old, '.planning'));
  const out = planning(old, 'trace', 'append', '--sprint', SPRINT, ...append);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'bad-args');
  assert.match(out.detail, /is not on the agile path/);
  assert.equal(existsSync(traceFile(oldDir)), false);
});

test('the router records nothing on an agile project given no sprint', (t) => {
  const { root, dir } = started(t);
  const out = call(root, 'route.mjs', 'resolve', '--role', 'cad-reviewer');
  assert.equal(out.ok, true);
  assert.equal(existsSync(traceFile(dir)), false);
});

const provider = (root, ...flags) => call(root, 'review-provider.mjs', 'review', '--provider', 'openai', '--model', 'gpt-5', '--key-file', join(root, 'absent.env'), ...flags);

test('an outside reviewer on an agile project given no sprint records nothing', (t) => {
  const { root, dir } = started(t);
  assert.equal(provider(root).reason, 'no-key');
  assert.equal(existsSync(traceFile(dir)), false);
});
