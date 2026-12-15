import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { PLANNING, WHO, run, isEntryFile, scratch } from './planning.test.mjs';

import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';

const GIT_FIXTURE_ENV = { ...process.env, ...WHO, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

/** `node:test`'s `test` when run directly, a no-op when imported. */
const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

// --- task-record: the artifact a `/cad-task` run leaves (FST-01) -------------
//
// Every row builds its OWN scratch repository and runs the seam with that
// repository as the child's cwd, because `resolveRange` asks git for
// `--show-toplevel` from where it stands - a row that ran from this repository's
// own tree would be asserting about Cadence's history rather than a fixture's.

/**
 * A scratch git repository holding `commits`, each a `{file, text, subject}`,
 * plus a `.planning` directory unless `planning` is false. Returns
 * `{root, dir, shas}` - `shas` in the order the commits were made. `t`, the
 * calling test's context, removes the repository when that test ends.
 */
export function taskRepo(commits, { planning = true } = {}, t) {
  const root = scratch('cad-task-record-', t);
  const git = (...args) => execFileSync('git', ['-C', root, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: GIT_FIXTURE_ENV }).trim();
  git('init', '-q');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  const shas = [];
  for (const c of commits) {
    writeFileSync(join(root, c.file), c.text);
    git('add', c.file);
    git('commit', '-q', '-m', c.subject);
    shas.push(git('rev-parse', 'HEAD'));
  }
  const dir = join(root, '.planning');
  if (planning) mkdirSync(dir, { recursive: true });
  return { root, dir, shas };
}

/**
 * planning.mjs, run FROM `root` so the seam's git reads resolve there.
 *
 * `env` overlays `GIT_FIXTURE_ENV` and defaults to nothing, so every existing
 * caller - including planning-recall.test.mjs, which imports this - is byte
 * identical to before. The one row that passes it needs `CADENCE_GLOBAL_CONFIG`
 * pointed somewhere that does not exist, the way git-branch.test.mjs does with
 * its `NO_GLOBAL`: a developer whose own user-global config answered the
 * surface question would otherwise watch the treeless row's refusal come from
 * their machine rather than from the seam.
 */
export function runIn(root, args, dir, env = {}) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, ...args, '--dir', dir],
      { encoding: 'utf8', cwd: root, env: { ...GIT_FIXTURE_ENV, ...env } });
  } catch (e) {
    stdout = e.stdout; code = e.status;
  }
  return { ...JSON.parse(stdout), _exit: code };
}

export const TASK_COMMITS = [
  { file: 'alpha.txt', text: 'a\n', subject: 'feat: the first thing' },
  { file: 'beta.txt', text: 'b\n', subject: 'fix: the second | thing' },
];

test('task-record: writes the record, with the range\'s own commits and files', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const r = runIn(root, ['task-record', '--slug', 'bound-plan-size',
    '--base', `${shas[0]}^`, '--head', shas[1], '--text', 'What this task shipped.'], dir);
  assert.equal(r.ok, true);
  assert.equal(r.written, true);
  assert.equal(r.commits, 2);
  assert.equal(r.files, 2);
  assert.equal(r.trace.written, true);

  const file = join(dir, 'tasks', 'bound-plan-size', 'RECORD.md');
  assert.equal(r.record, file);
  const text = readFileSync(file, 'utf8');
  // EXACTLY the range's commits, in range order, at full width - `HEX` refuses
  // a non-hexadecimal cell and `shaMatches` prefix-matches, so the widest
  // spelling is the one that joins to every abbreviation.
  assert.deepEqual([...text.matchAll(/^\| 1 \| ([0-9a-f]{40}) \|/gm)].map((m) => m[1]), shas);
  // And exactly the paths it touched. The `|` in the second subject is escaped
  // rather than splitting the row, which would attach its tail to no commit.
  assert.match(text, /^- \*\*Files:\*\* alpha\.txt, beta\.txt$/m);
  assert.match(text, /fix: the second \\\| thing/);
  assert.match(text, /^- What this task shipped\.$/m);
});

test('task-record: a second identical run leaves the file byte-identical', (t) => {
  // The record is DERIVED from the range and the text, so a re-run rewrites the
  // same bytes rather than accumulating - no Date and no randomness anywhere in
  // the renderer.
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const args = ['task-record', '--slug', 'again', '--base', `${shas[0]}^`,
    '--head', shas[1], '--text', 'Ran twice.'];
  const first = runIn(root, args, dir);
  const file = join(dir, 'tasks', 'again', 'RECORD.md');
  const before = readFileSync(file, 'utf8');
  const second = runIn(root, args, dir);
  assert.equal(readFileSync(file, 'utf8'), before);
  // And the envelope too: only the appended trace LINE differs between runs.
  assert.deepEqual(second, first);
  const collision = runIn(root, [...args.slice(0, -1), 'Another task.'], dir);
  assert.equal(collision.reason, 'collision');
  assert.deepEqual(collision.files, ['RECORD.md']);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('starting a task, debug session or spike reserves a distinct slug that fits', (t) => {
  const { root, dir } = taskRepo([], {}, t);
  for (const kind of ['task', 'debug', 'spike']) {
    const start = () => runIn(root, ['task-record', '--start', kind, '--slug', 'ab-'.repeat(30) + 'z'], dir);
    const first = start();
    assert.equal(first.slug.length, 64);
    const file = kind === 'debug' ? first.path : join(first.path, 'notes');
    writeFileSync(file, 'keep');
    const second = start();
    assert.match(second.slug, /^[a-z0-9-]{1,62}-2$/);
    assert.equal(second.collisions[0].path, first.path);
    assert.ok(existsSync(second.path));
    assert.equal(readFileSync(file, 'utf8'), 'keep');
  }
});

test('capture refuses a relative config path even when given a resolved destination', (t) => {
  const { root, dir } = taskRepo([], {}, t);
  const queue = join(root, 'CAPTURE.md');
  const r = runIn(root, ['capture', '--kind', 'note', '--text', 'private', '--file', queue], dir,
    { CADENCE_GLOBAL_CONFIG: 'config.json' });
  assert.equal(r.reason, 'bad-args');
  assert.equal(existsSync(queue), false);
});

test('task-record: no planning root means nothing is created and written:false says why', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, { planning: false }, t);
  const r = runIn(root, ['task-record', '--slug', 'no-root', '--base', `${shas[0]}^`,
    '--head', shas[1], '--text', 'Nothing to write into.'], dir);
  assert.equal(r.ok, true);
  assert.equal(r.written, false);
  assert.match(r.reason, /no planning root/);
  // NEITHER the root NOR tasks/: the fast path's guarantee is that it scaffolds
  // nothing where nothing exists.
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(join(root, 'tasks')), false);
});

test('treeless run: every seam /cad-task calls answers written:false, and nothing is created', (t) => {
  // RSK-11. The mechanical half of "a treeless task can finish honestly": the
  // seams `workflows/task.md` calls on a repository with no `.planning/`,
  // in the order that workflow calls them, each answering `ok:true` with
  // `written: false` and the ABSENT-ROOT reason. That reason is the whole
  // discriminator the workflow's completion rule rests on - report done on this
  // `written: false`, withhold done on any other - so it is asserted by its
  // exact spelling on the trace side and by `/no planning root/` on the record
  // side. A looser assertion would let the prose rule rest on words the seams
  // do not emit.
  //
  // `'ENOENT'` is the trace seams' whole spelling of it: `lib/trace.mjs`'s
  // `tracePath` is `join(planningRoot, TRACE_FILE)` with no intermediate
  // directory and `appendEvent` swallows the stat's own ENOENT as an ordinary
  // first write, so the only ENOENT an append can return is `appendFileSync`'s
  // - the planning root itself.
  const { root, dir, shas } = taskRepo(TASK_COMMITS, { planning: false }, t);
  // The refusal below must be the SEAM's, not this machine's: a user-global
  // config that answered the surface question would clear the gate here and the
  // row would prove nothing.
  const noGlobal = { CADENCE_GLOBAL_CONFIG: join(root, 'no-global.json') };
  const run = (args) => runIn(root, args, dir, noGlobal);
  // 1. The task anchor.
  const start = run(['trace', 'append', '--phase', '0', '--family', 'lifecycle',
    '--event', 'phase_start', '--sha', `${shas[0]}-1234-5678`]);
  // 2. The `risk_check` step's skip arm, for a run that landed no commits.
  const skip = run(['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'risk_check_skipped', '--plan', 'treeless-task', '--sha', shas[0]]);
  // 3. The `risk_check` step's real range - refused first, because no layer
  //    answered the surface question, then run for the scope this run named.
  const bare = run(['risk-check', 'run', '--phase', '0', '--base', shas[0], '--head', 'HEAD']);
  const scoped = run(['risk-check', 'run', '--phase', '0', '--base', shas[0],
    '--head', 'HEAD', '--surfaces', 'auth']);
  // 4. The `record` step.
  const record = run(['task-record', '--slug', 'treeless-task', '--base', shas[0],
    '--head', 'HEAD', '--text', 'What this treeless task shipped.']);

  for (const [name, r] of [['phase_start', start], ['risk_check_skipped', skip]]) {
    assert.equal(r.ok, true, `trace ${name} is not ok:true on a treeless repo`);
    assert.equal(r.written, false, `trace ${name} claims it wrote to an absent planning root`);
    assert.equal(r.reason, 'ENOENT', `trace ${name} names something other than the absent root`);
  }

  // The bare call is a REFUSAL, not a verdict and not a skip: the seam declines
  // to scan on the all-eight set nobody chose. `task.md`'s risk_check step
  // answers it in the run and re-runs with --surfaces.
  assert.equal(bare.ok, false);
  assert.equal(bare.reason, 'surfaces-unanswered');

  // And the re-run REACHES a verdict - the blocking gate genuinely runs on a
  // repository with no planning tree - while its own receipt does not land.
  assert.equal(scoped.ok, true);
  assert.equal(scoped.checked, true);
  assert.equal(scoped.trace.written, false);
  assert.equal(scoped.trace.reason, 'ENOENT');

  assert.equal(record.ok, true);
  assert.equal(record.written, false);
  assert.match(record.reason, /no planning root/);

  // The point of the row, after seven seam calls: NOTHING was scaffolded.
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(join(root, 'tasks')), false);
});

test('task-record: a slug that is not one path segment is refused, nothing written', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  for (const slug of ['../escape', 'a/b', '/abs', 'Upper', '']) {
    const r = runIn(root, ['task-record', '--slug', slug, '--base', `${shas[0]}^`,
      '--head', shas[1], '--text', 'x'], dir);
    assert.equal(r.ok, false, `--slug ${JSON.stringify(slug)} was not refused`);
    assert.equal(r.reason, 'bad-args');
    assert.equal(r._exit, 1);
  }
  // Not one file anywhere under the planning root, and no escape above it.
  assert.equal(existsSync(join(dir, 'tasks')), false);
  assert.equal(existsSync(join(root, 'escape')), false);
  assert.equal(existsSync(join(dirname(root), 'escape')), false);
});

test('task-record: a tasks/<slug> that is a symlink OUT is refused, nothing written', (t) => {
  // The slug is a legal one path segment, so `isTaskSlug` passes it - lexical
  // validation cannot see a link that already exists on disk. A cloned planning
  // tree ships symlinks, `mkdirSync(recursive)` follows one without complaint,
  // and `atomicWrite` lstats its own TEMP path so it refuses a symlinked
  // destination FILE and is silent about a symlinked parent DIRECTORY. Without
  // the writer's containment check this writes RECORD.md into `outside`.
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const outside = scratch('cad-task-outside-', t);
  mkdirSync(join(dir, 'tasks'), { recursive: true });
  symlinkSync(outside, join(dir, 'tasks', 'escaped'));
  const r = runIn(root, ['task-record', '--slug', 'escaped', '--base', `${shas[0]}^`,
    '--head', shas[1], '--text', 'x'], dir);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-record');
  assert.match(r.detail, /resolves outside/);
  assert.equal(r.written, false);
  // The point of the row: nothing landed in the tree the link pointed at.
  assert.equal(existsSync(join(outside, 'RECORD.md')), false);
});

test('task-record: a --base that does not resolve is ok:false with nothing written', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const r = runIn(root, ['task-record', '--slug', 'unresolvable',
    '--base', 'no-such-ref-anywhere', '--head', shas[1], '--text', 'x'], dir);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-range');
  assert.equal(r.written, false);
  assert.equal(r._exit, 1);
  assert.equal(existsSync(join(dir, 'tasks')), false);
  // The attempt is still ON THE RECORD - `cmdRiskCheckRun`'s rule, so a refusal
  // does not read like a run that never happened.
  const events = readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8').trim().split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'task_record');
  assert.equal(events[0].phase, 0);
  assert.equal(events[0].written, false);
  assert.equal(events[0].base_id, null);
  // No role and no tokens: it opens no bracket and bills no worker.
  assert.equal('role' in events[0], false);
  assert.equal('tokens' in events[0], false);
});

test('task-record: --text and --text-file together are refused, and neither is guessed', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const textFile = join(root, 'shipped.md');
  writeFileSync(textFile, 'From a file.\n');
  const both = runIn(root, ['task-record', '--slug', 'both', '--base', `${shas[0]}^`,
    '--head', shas[1], '--text', 'inline', '--text-file', textFile], dir);
  assert.equal(both.ok, false);
  assert.equal(both.reason, 'bad-args');
  assert.equal(existsSync(join(dir, 'tasks')), false);

  const viaFile = runIn(root, ['task-record', '--slug', 'viafile', '--base', `${shas[0]}^`,
    '--head', shas[1], '--text-file', textFile], dir);
  assert.equal(viaFile.ok, true);
  assert.match(readFileSync(join(dir, 'tasks', 'viafile', 'RECORD.md'), 'utf8'),
    /^- From a file\.$/m);
});

// --- task-record: refusals that must not write or overwrite a record -------

const RANGE_ARGS = (shas) => ['--base', `${shas[0]}^`, '--head', shas[1]];
const AGILE_STATE = `${JSON.stringify({ layout: 3, path: 'agile' })}\n`;

test('task-record: a missing, blank or dash-led range or text is refused with its own reason, nothing written', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const rows = [
    ['no --base', ['--head', shas[1], '--text', 'x'], /needs --base <ref> and --head <ref>, neither opening with `-`/],
    ['no --head', ['--base', shas[0], '--text', 'x'], /needs --base <ref> and --head <ref>/],
    ['dash-led base', ['--base', '-x', '--head', shas[1], '--text', 'x'], /needs --base <ref> and --head <ref>/],
    ['blank text', [...RANGE_ARGS(shas), '--text', '   '], /--text needs a value after it/],
    ['no text', RANGE_ARGS(shas), /needs what shipped: --text-file <path>/],
    ['text-file with no path', [...RANGE_ARGS(shas), '--text-file', '  '], /--text-file needs a path after it/],
    ['text-file that is empty', [...RANGE_ARGS(shas), '--text-file', join(root, 'empty.md')], /--text-file names an empty file/],
    ['text-file that is not there', [...RANGE_ARGS(shas), '--text-file', join(root, 'nope.md')], /--text-file could not be read/],
  ];
  writeFileSync(join(root, 'empty.md'), '\n');
  for (const [name, args, detail] of rows) {
    const r = runIn(root, ['task-record', '--slug', 'refused', ...args], dir);
    assert.equal(r.ok, false, name);
    assert.equal(r.reason, 'bad-args', name);
    assert.match(r.detail, detail, name);
  }
  assert.equal(existsSync(join(dir, 'tasks')), false);
});

test('task-record: a different record already at the slug is a collision, and the old bytes are kept', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const args = ['task-record', '--slug', 'taken', ...RANGE_ARGS(shas)];
  assert.equal(runIn(root, [...args, '--text', 'first account'], dir).written, true);
  const file = join(dir, 'tasks', 'taken', 'RECORD.md');
  const before = readFileSync(file, 'utf8');
  const r = runIn(root, [...args, '--text', 'a different account'], dir);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'collision');
  assert.equal(r.written, false);
  assert.deepEqual(r.files, ['RECORD.md']);
  assert.equal(r.detail, `${file} already holds a different record`);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('task-record: a record path that is a directory is a collision, not an overwrite', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  mkdirSync(join(dir, 'tasks', 'odd', 'RECORD.md'), { recursive: true });
  const r = runIn(root, ['task-record', '--slug', 'odd', ...RANGE_ARGS(shas), '--text', 'x'], dir);
  assert.equal(r.reason, 'collision');
  assert.equal(r.written, false);
});

test('task-record: on an agile project with no agile folder the write is refused and says to open a release', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  mkdirSync(join(dir, 'records'), { recursive: true });
  writeFileSync(join(dir, 'records', 'state.json'), AGILE_STATE);
  const r = runIn(root, ['task-record', '--slug', 'no-release', ...RANGE_ARGS(shas), '--text', 'x'], dir);
  assert.equal(r.ok, true);
  assert.equal(r.written, false);
  assert.match(r.reason, /agile is not a real folder, so the agile folder isn't there - run \/cad-agile/);
  assert.equal(existsSync(join(dir, 'agile')), false);
});

test('task-record --start: a bad kind, a bad slug or an extra flag is refused before anything is reserved', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  const rows = [
    ['unknown kind', ['--start', 'chore', '--slug', 'ok-name']],
    ['no slug', ['--start', 'task']],
    ['upper-case slug', ['--start', 'task', '--slug', 'Bad']],
    ['a --base beside it', ['--start', 'task', '--slug', 'ok-name', '--base', shas[0]]],
    ['a --text beside it', ['--start', 'spike', '--slug', 'ok-name', '--text', 'x']],
  ];
  for (const [name, args] of rows) {
    const r = runIn(root, ['task-record', ...args], dir);
    assert.equal(r.ok, false, name);
    assert.equal(r.reason, 'bad-args', name);
    assert.equal(r.detail, 'invalid record kind, slug or extra flags', name);
  }
  assert.deepEqual(readdirSync(dir).filter((n) => n !== 'records'), []);
});

test('task-record --start: an agile project with no agile folder is refused with the release hint', (t) => {
  const { root, dir } = taskRepo([], {}, t);
  mkdirSync(join(dir, 'records'), { recursive: true });
  writeFileSync(join(dir, 'records', 'state.json'), AGILE_STATE);
  const r = runIn(root, ['task-record', '--start', 'task', '--slug', 'early'], dir);
  assert.equal(r.reason, 'no-record');
  assert.equal(r.hint, 'open a release before reserving the record');
  assert.match(r.detail, /is not a real folder/);
});

test('task-record --start: a records folder that is a link out of the planning folder is refused', (t) => {
  const { root, dir } = taskRepo([], {}, t);
  const outside = scratch('cad-task-start-outside-', t);
  symlinkSync(outside, join(dir, 'debug'));
  const r = runIn(root, ['task-record', '--start', 'debug', '--slug', 'sneaky'], dir);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-record');
  assert.equal(r.detail, `${join(dir, 'debug')} resolves outside the planning folder`);
  assert.deepEqual(readdirSync(outside), []);
});

test('task-record --start: a held lock is a retry, not a clobber', (t) => {
  const { root, dir } = taskRepo([], {}, t);
  mkdirSync(join(dir, 'spikes'), { recursive: true });
  writeFileSync(join(dir, 'spikes', '.start.lock'), '');
  const r = runIn(root, ['task-record', '--start', 'spike', '--slug', 'busy'], dir);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'record-locked');
  assert.equal(r.hint, 'retry once the other record writer finishes');
  assert.deepEqual(readdirSync(join(dir, 'spikes')), ['.start.lock']);
});

test('task-record --start: with no planning folder a task reserves nothing but a debug session makes its own home', (t) => {
  const { root, dir } = taskRepo([], { planning: false }, t);
  const task = runIn(root, ['task-record', '--start', 'task', '--slug', 'later'], dir);
  assert.deepEqual([task.ok, task.slug, task.path, task.collisions], [true, 'later', null, []]);
  assert.equal(existsSync(dir), false);

  const debug = runIn(root, ['task-record', '--start', 'debug', '--slug', 'later'], dir);
  assert.equal(debug.path, join(dir, 'debug', 'later.md'));
  assert.equal(existsSync(debug.path), true);
});
