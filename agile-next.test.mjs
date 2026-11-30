// Zero-dep tests for /cad-next: the order of the workflow's steps, that refinement starts no other step, and the end state of the calls it names.
// Run: node --test tests/agile-next.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintsDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { answerSetup, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const NEXT = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'next.md'), 'utf8');
const SKILL = readFileSync(join(ROOT, 'skills', 'cad-next', 'SKILL.md'), 'utf8');

/** One step's text, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(NEXT);
  assert.ok(m, `next.md has no step ${name}`);
  return m[1];
};
const flat = (s) => s.replace(/\s+/g, ' ');
const WRITES = /backlog cut|story edit|story split|story move/;

test('the count step states the number and asks before any line names a write, and the sizes ask comes before the first cut', () => {
  const count = NEXT.indexOf('<step name="count">');
  assert.ok(count > 0 && /- header: /.test(step('count')), 'the count step asks');
  assert.ok(/how many/i.test(step('count')), 'the count step says how many');
  assert.ok(count < NEXT.search(WRITES), 'a line names a write before the count step');
  const sizes = NEXT.indexOf('- header: "Sizes"');
  assert.ok(sizes > 0, 'there is no sizes ask');
  assert.ok(sizes < NEXT.indexOf('backlog cut'), 'the first cut comes before the sizes ask');
});

test('every agile.mjs call in next.md is a show, a cut, an edit, a split or a move to ready, and none names a sprint or a later status', () => {
  const calls = NEXT.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.ok(calls.length >= 6, 'next.md names too few calls to be read');
  const allowed = new Set(['backlog show', 'story show', 'backlog cut', 'story edit', 'story split', 'story move']);
  for (const line of calls) {
    const m = /agile\.mjs" ([a-z-]+ [a-z-]+)/.exec(line);
    assert.ok(m && allowed.has(m[1]), `not a call refinement may make: ${line.trim()}`);
    if (m[1] === 'story move') assert.match(line, /--to ready\b/, line.trim());
    assert.doesNotMatch(line, /sprint/i, line.trim());
  }
  assert.deepEqual([...new Set([...NEXT.matchAll(/--to (\S+)/g)].map((m) => m[1]))], ['ready']);
  assert.doesNotMatch(NEXT, /agile\.mjs" sprint/);
});

test('a split names the rev, the sizes step names built_on_by, and the re-pointing edit follows the first split and comes before the first move', () => {
  assert.match(step('write'), /`rev`[^]{0,200}story split/);
  assert.match(step('sizes'), /built_on_by/);
  const split = NEXT.indexOf('story split');
  const move = NEXT.indexOf('story move');
  const edit = NEXT.indexOf('story edit', split);
  assert.ok(split > 0 && edit > split && edit < move, 'the re-pointing edit is not between the first split and the first move');
  assert.match(NEXT.slice(edit, move), /built_on_by/);
});

test('a split uses the rev of a story show run right before it, a changed record redoes the drafting, each split re-points right after it, and a re-pointed story is not moved', () => {
  assert.match(flat(step('write')), /`rev` from a `story show` run right before that split/);
  assert.match(flat(step('write')), /`record` differs from the one step 4 showed, redo step 3 for that story and ask again/);
  assert.match(flat(step('write')), /`built_on_by` lists a story step 4 didn't show, ask which of the new parts it needs/);
  assert.match(flat(step('sizes')), /`record` differs from the one step 1 gave[^.]*redo step 3 for that story and ask again before splitting/);
  assert.doesNotMatch(NEXT, /never one from a later show/);
  assert.match(flat(step('write')), /Right after each split succeeds, and before the next call, run the `story edit`/);
  assert.doesNotMatch(step('write'), /After the splits/);
  assert.match(flat(step('ready')), /this run's cuts, splits and refinement edits made[^)]*re-point[^)]*isn't moved/);
});

test('every backlog commit, /cad-capture\'s agile arm, /cad-backlog\'s move and /cad-next\'s step 7, is skipped when planning.commit_docs is false and takes the old capture file\'s removal with it', () => {
  const CAPTURE = readFileSync(join(ROOT, 'skills', 'cad-capture', 'SKILL.md'), 'utf8');
  const BACKLOG = readFileSync(join(ROOT, 'skills', 'cad-backlog', 'SKILL.md'), 'utf8');
  const agileArm = flat(CAPTURE.slice(CAPTURE.indexOf('On an agile project, read `planning.commit_docs`')));
  const move = flat(BACKLOG.slice(BACKLOG.indexOf('2. **Move.**')));
  for (const [name, text] of [['cad-capture', agileArm], ['cad-backlog', move], ['next.md step 7', flat(step('commit'))]]) {
    assert.match(text, /[Uu]nless (it|`planning\.commit_docs`) is false, stage/, name);
    assert.match(text, /git ls-files --deleted -- \.planning\/agile\/backlog\.md`? prints that path/, name);
  }
  for (const [name, text] of [['cad-capture', agileArm], ['cad-backlog', move]]) {
    assert.match(text, /config\.mjs" get planning\.commit_docs/, name);
    assert.match(text, /When it is false, make no commit/, name);
  }
});

test('the skill includes the workflow, and a failing write or move sends the run to the commit step, which commits the stories folder', () => {
  assert.match(SKILL, /@\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/next\.md/);
  for (const name of ['write', 'ready']) assert.match(flat(step(name)), /ok:false[^.]*go to step 7/, name);
  assert.match(step('commit'), /\.planning\/agile\/stories\//);
});

const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json') });
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) }).stdout);
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};

test('the calls next.md names, run on two items, end with four ready stories in the items\' places, each naming its item, and no sprint', (t) => {
  const dir = answerSetup(join(scratch('cad-next-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'in an epic', epic: 'E-02', done_when: ['it works'] })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'standalone' })).ok, true);
  const shown = cli(dir, 'backlog', 'show');
  assert.deepEqual(shown.record.map((e) => [e.id, e.kind]), [['BL-1', 'item'], ['BL-2', 'item']]);
  const half = (name, size, builds_on) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size, builds_on });
  for (const id of ['BL-1', 'BL-2']) {
    const cut = cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: [half(`${id} first`, 'S', []), half(`${id} second`, 'M', [1])] }));
    assert.equal(cut.ok, true, JSON.stringify(cut));
    for (const r of cut.record) assert.equal(cli(dir, 'story', 'move', '--id', r.id, '--to', 'ready').ok, true);
  }
  const done = cli(dir, 'backlog', 'show');
  assert.deepEqual(done.record.map((e) => [e.id, e.record.status, e.record.item, e.record.epic, e.record.size]), [
    ['ST-1', 'ready', 'BL-1', 'E-02', 'S'], ['ST-2', 'ready', 'BL-1', 'E-02', 'M'],
    ['ST-3', 'ready', 'BL-2', '', 'S'], ['ST-4', 'ready', 'BL-2', '', 'M'],
  ]);
  assert.equal(existsSync(sprintsDir(agileDir(dir))), false);
});
