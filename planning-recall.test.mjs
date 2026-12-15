import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLANNING, makeTree, run, isEntryFile, scratch, agileCli, payloadFile, startedAgile } from './planning.test.mjs';
import { taskRepo, runIn, TASK_COMMITS } from './planning-task-record.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { mkdirSync as plantMkdir, writeFileSync as plantWrite } from 'node:fs';
import { dirname as plantDirname } from 'node:path';
const plantFile = (file, data) => { plantMkdir(plantDirname(file), { recursive: true }); plantWrite(file, data); };

/** `node:test`'s `test` when run directly, a no-op when imported. */
const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

// --- recall: BM25 over the .planning corpus ------------------------------------

export function recall(query, dir) {
  let raw;
  let code = 0;
  const qargs = Array.isArray(query) ? query : [query];
  try {
    raw = execFileSync('node', [PLANNING, 'recall', ...qargs, '--dir', dir], {
      encoding: 'utf8',
      env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(tmpdir(), 'cad-no-such-global.json') },
    });
  } catch (e) { raw = e.stdout; code = e.status; }
  return { json: JSON.parse(raw), raw, _exit: code };
}

test('recall: a matching task ranks first with its record path', (t) => {
  const dir = makeTree({}, t);
  taskRecordIn(dir, 'guard', ['tokenkiller saturation race fixed in the guard']);
  taskRecordIn(dir, 'docs', ['unrelated documentation wording tweak']);
  const r = recall('tokenkiller saturation', dir);
  assert.equal(r.json.ok, true);
  assert.equal(r._exit, 0);
  assert.ok(r.json.results.length >= 1);
  assert.equal(r.json.results[0].source, 'tasks/guard/RECORD.md');
  assert.equal('phase' in r.json.results[0], false);
  assert.match(r.json.results[0].snippet, /tokenkiller/);
});

test('recall: empty and absent corpus both return ok:true with no results', (t) => {
  // Absent .planning entirely.
  const gone = recall('anything', join(tmpdir(), 'cad-recall-nonexistent'));
  assert.equal(gone.json.ok, true);
  assert.deepEqual(gone.json.results, []);
  assert.equal(gone._exit, 0);
  const empty = recall('anything', makeTree({}, t));
  assert.equal(empty.json.ok, true);
  assert.deepEqual(empty.json.results, []);
  assert.equal(empty._exit, 0);
});

test('recall: two runs on the same corpus are byte-identical', (t) => {
  const dir = taskRecordIn(makeTree({}, t), 'search', ['alpha beta gamma', 'delta epsilon', 'use beta for the gamma path']);
  taskRecordIn(dir, 'index', ['wire the beta recall path', 'gamma indexing idea']);
  const a = recall('beta gamma', dir);
  const b = recall('beta gamma', dir);
  assert.equal(a.raw, b.raw);
  assert.ok(a.json.results.length >= 2);
});

test('recall: bare words after the query are joined, not truncated (#47.2)', (t) => {
  const dir = taskRecordIn(makeTree({}, t), 'formatting', ['decimal formatting']);
  taskRecordIn(dir, 'report', ['renumber tickets in report']);
  const bare = recall(['decimal', 'tickets'], dir);
  const quoted = recall('decimal tickets', dir);
  assert.equal(bare.json.ok, true);
  const sources = bare.json.results.map((x) => x.source);
  assert.ok(sources.includes('tasks/formatting/RECORD.md'), JSON.stringify(sources));
  assert.ok(sources.includes('tasks/report/RECORD.md'), JSON.stringify(sources));
  assert.equal(bare.raw, quoted.raw);
});

function addItem(dir, name, done_when = []) {
  const added = agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name, done_when }));
  assert.equal(added.ok, true, JSON.stringify(added));
}

test('recall: a backlog item comes back by its completion criteria', (t) => {
  const dir = startedAgile('cad-recall-', t);
  addItem(dir, 'Fix the handle leak', ['close the zarquon fixture']);
  const r = recall('zarquon', dir);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.results.length, 1);
  const [hit] = r.json.results;
  assert.equal(hit.source, 'agile/backlog.json');
  assert.equal(hit.snippet, 'Fix the handle leak\nclose the zarquon fixture');
  assert.equal('phase' in hit, false);
});

test('recall: two captures in the backlog both come back', (t) => {
  const dir = startedAgile('cad-recall-', t);
  addItem(dir, 'a zarquon scanner');
  addItem(dir, 'zarquon bit us again');
  const hits = recall('zarquon', dir).json.results;
  assert.deepEqual(hits.map((h) => h.snippet).sort(), ['a zarquon scanner', 'zarquon bit us again']);
  for (const h of hits) {
    assert.equal(h.source, 'agile/backlog.json');
    assert.equal('phase' in h, false);
  }
});

test('recall: only project captures appear in the project backlog results', (t) => {
  const dir = startedAgile('cad-recall-', t);
  addItem(dir, 'a zarquon scanner');
  const queue = join(dir, '..', 'queue', 'CAPTURE.md');
  const w = run(['capture', '--kind', 'note', '--text', 'zarquon outside the project', '--file', queue], dir);
  assert.equal(w.ok, true, JSON.stringify(w));
  assert.match(readFileSync(queue, 'utf8'), /zarquon/);
  assert.deepEqual(recall('zarquon', dir).json.results.map((h) => h.snippet), ['a zarquon scanner']);
});

test('recall: memory.backend none reports off with empty results, exit 0', (t) => {
  const dir = taskRecordIn(makeTree({ config: { memory: { backend: 'none' } } }, t), 'guard', ['findable term here']);
  const r = recall('findable', dir);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.backend, 'none');
  assert.deepEqual(r.json.results, []);
  assert.equal(r._exit, 0);
});
/** Plant `<dir>/tasks/<slug>/RECORD.md` holding `shipped` as its bullets. */
export function taskRecordIn(dir, slug, shipped) {
  const tdir = join(dir, 'tasks', slug);
  mkdirSync(tdir, { recursive: true });
  writeFileSync(join(tdir, 'RECORD.md'),
    `# Task: ${slug}\n\n## What shipped\n\n${shipped.map((s) => `- ${s}`).join('\n')}\n\n`
    + '## Commits\n\n| Task | Commit | Description |\n| --- | --- | --- |\n\n'
    + `## Files\n\n### Task 1: ${slug}\n\n- **Files:** a.txt\n`);
  return dir;
}

const withFiled = (t) => filed(makeTree({}, t), [
  '2026-08-25 github acme/widget 00112233445566aa: alpha beta gamma',
  '2026-08-25 github acme/widget 00112233445566ab: wire the beta recall path',
]);

test('recall: a task record comes back, sourced by slug and with NO phase field', (t) => {
  const dir = taskRecordIn(withFiled(t), 'bound-plan-size',
    ['a plan-size ceiling nothing enforced', 'the beta gamma path this task took']);
  const r = recall('beta gamma', dir);
  assert.equal(r.json.ok, true);
  const hit = r.json.results.find((x) => x.source === 'tasks/bound-plan-size/RECORD.md');
  assert.ok(hit, JSON.stringify(r.json.results));
  assert.equal(hit.snippet, 'the beta gamma path this task took');
  assert.equal('phase' in hit, false,
    'a task record carries no phase, and an inferred one is worse than none');
});

test('recall: a tree with no tasks/ answers byte-identically to one with an empty tasks/', (t) => {
  const bare = recall('beta gamma', withFiled(t));
  const emptyDir = withFiled(t);
  mkdirSync(join(emptyDir, 'tasks'), { recursive: true });
  const empty = recall('beta gamma', emptyDir);
  assert.equal(bare.raw, empty.raw, 'the tasks walk contributes nothing when it finds nothing');

  const withRecord = recall('beta gamma',
    taskRecordIn(withFiled(t), 'later', ['an unrelated task note']));
  assert.deepEqual(withRecord.json.results.map((x) => [x.source, x.snippet]),
    bare.json.results.map((x) => [x.source, x.snippet]));
});

test('recall: two runs over a corpus holding a task record are byte-identical', (t) => {
  const dir = taskRecordIn(withFiled(t), 'bound-plan-size',
    ['a plan-size ceiling nothing enforced', 'the beta gamma path this task took']);
  taskRecordIn(dir, 'another-task', ['a second beta record, sorted after the first']);
  recall('beta gamma', dir);
  const a = recall('beta gamma', dir);
  const b = recall('beta gamma', dir);
  assert.equal(a.raw, b.raw);
  assert.ok(a.json.results.length >= 3, JSON.stringify(a.json.results));
});

test('recall: a RECORD.md symlinked OUT of the planning root is never indexed', (t) => {
  const outside = scratch('cad-recall-outside-', t);
  const secret = join(outside, 'RECORD.md');
  writeFileSync(secret, '# Task: stolen\n\n## What shipped\n\n- beta gamma secret bytes\n');
  const dir = withFiled(t);
  mkdirSync(join(dir, 'tasks', 'leaky'), { recursive: true });
  symlinkSync(secret, join(dir, 'tasks', 'leaky', 'RECORD.md'));
  const r = recall('beta gamma', dir);
  assert.equal(r.json.results.some((x) => x.snippet.includes('secret bytes')), false);
  assert.equal(r.json.results.some((x) => x.source.startsWith('tasks/')), false);
});

test('task-record -> recall: a record written by the seam is found by what it says', (t) => {
  const { root, dir, shas } = taskRepo(TASK_COMMITS, {}, t);
  runIn(root, ['task-record', '--slug', 'bound-plan-size', '--base', `${shas[0]}^`,
    '--head', shas[1], '--text', 'A ceiling on plan size, enforced at the gate.'], dir);
  const r = recall('ceiling plan size gate', dir);
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.results.map((x) => x.source), ['tasks/bound-plan-size/RECORD.md']);
});

/** Write a FILED.md into a fixture tree; `rows` are raw grammar lines. */
function filed(dir, rows) {
  plantFile(join(recordsDir(dir), 'FILED.md'),
    `# Filed\n\n${rows.map((r) => `- ${r}`).join('\n')}\n`);
  return dir;
}

test('recall: a filed issue comes back by its title, sourced FILED.md', (t) => {
  const dir = taskRecordIn(makeTree({}, t), 'guard', ['a live deviation']);
  filed(dir, [
    '2026-08-25 forgejo acme/widget 0123456789abcdef: [cadence 0123456789abcdef] '
      + 'the redaction window clips a credential before its at sign',
  ]);
  const r = recall('redaction credential window', dir);
  const hit = r.json.results.find((x) => x.source === 'records/FILED.md');
  assert.ok(hit, JSON.stringify(r.json.results));
  assert.match(hit.snippet, /clips a credential before its at sign/);
  // A pointer, not the finding: no phase field, the way a task record has none.
  assert.equal(hit.phase, undefined);
});

test('recall: a tree with no FILED.md answers byte-identically to one that never had it', (t) => {
  const make = () => taskRecordIn(makeTree({}, t), 'index', ['alpha beta gamma', 'wire the beta recall path']);
  const bare = recall('beta gamma', make());
  const empty = recall('beta gamma', filed(make(), []));
  assert.equal(bare.raw, empty.raw, 'a FILED.md with no rows changes no byte');
  const withRows = recall('beta gamma', filed(make(),
    ['2026-08-25 github acme/widget 00112233445566aa: [cadence 00112233445566aa] an unrelated filed note']));
  assert.deepEqual(withRows.json.results.map((r) => [r.source, r.snippet]),
    bare.json.results.map((r) => [r.source, r.snippet]));
});

test('recall: a note in FILED.md that is not a row mints no corpus entry', (t) => {
  const dir = taskRecordIn(makeTree({}, t), 'guard', ['a live deviation']);
  plantFile(join(recordsDir(dir), 'FILED.md'),
    '# Filed\n\nsomeone wrote a paragraph about zebrafish here.\n\n- not a row either\n');
  const r = recall('zebrafish', dir);
  assert.deepEqual(r.json.results.filter((x) => x.source === 'records/FILED.md'), []);
});

test('recall: two runs over a corpus holding a filed row are byte-identical', (t) => {
  const dir = taskRecordIn(makeTree({}, t), 'guard', ['alpha beta gamma']);
  filed(dir, ['2026-08-25 gitlab acme/widget aabbccddeeff0011: [cadence aabbccddeeff0011] beta gamma pointer']);
  recall('beta gamma', dir);
  assert.equal(recall('beta gamma', dir).raw, recall('beta gamma', dir).raw);
});
