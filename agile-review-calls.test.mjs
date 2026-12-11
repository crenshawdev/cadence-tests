// Zero-dep tests for agile.mjs sprint review: the sprint's done-when lines as its file holds them, each story's lines with what their checks showed, the held and no-commit marks, and that the call writes nothing.
// Run: node --test tests/agile-review-calls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileCli, answerSetup, fileTree, payloadFile, scratch, startedAgile } from './planning.test.mjs';
import { agileDir, sprintFile, storyRecord, storyRecordsDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { readSprintReview } from '../cadence-core/bin/lib/agile-review.mjs';

const PLANNING = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'planning.mjs');
const review = (dir, id) => agileCli(dir, 'sprint', 'review', '--id', String(id));
/** The call, after checking it changed nothing under the agile folder. */
function seen(dir, id) {
  const before = fileTree(agileDir(dir));
  const got = review(dir, id);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}
const move = (dir, kind, id, to) => assert.equal(agileCli(dir, kind, 'move', '--id', String(id), '--to', to).ok, true, `${kind} ${id} to ${to}`);
const ruled = (dir, id, showed) => {
  const { acceptance, range } = agileCli(dir, 'story', 'show', '--id', id).record;
  return agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: showed(line) })) }));
};

/**
 * A project with a planned sprint 1 of ST-1 and ST-2, each cut from its own backlog item that holds done-when lines.
 * ST-1's acceptance lines hold a dash and a double space, ST-2's one line is plain.
 */
function world(t) {
  const dir = startedAgile('cad-review-', t);
  const cut = [['first', ['one shows a - b in its output', 'two  spaces stay']], ['second', ['it works']]];
  for (const [name, acceptance] of cut) {
    const lines = [`${name} is usable`, `${name} is documented`];
    assert.equal(agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name, done_when: lines })).ok, true);
    const got = agileCli(dir, 'backlog', 'cut', '--id', name === 'first' ? 'BL-1' : 'BL-2', '--payload', payloadFile(dir, { stories: [{ delivers: name, acceptance, files: [`${name}.mjs`], size: 'S', builds_on: [] }] }));
    assert.equal(got.ok, true, JSON.stringify(got));
    move(dir, 'story', got.record[0].id, 'ready');
  }
  const made = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] }));
  assert.equal(made.ok, true, JSON.stringify(made));
  return dir;
}

test('the answer carries the done-when lines as the sprint file holds them, grouped by item in the order planning wrote them', (t) => {
  const dir = world(t);
  const filed = JSON.parse(readFileSync(sprintFile(agileDir(dir), 1), 'utf8'));
  assert.equal(filed.done_when.length, 2);
  const got = seen(dir, 1);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.done_when, filed.done_when);
  assert.deepEqual([got.sprint, got.status, got.review], [1, 'planned', '']);
  assert.deepEqual(got.stories.map((s) => s.id), ['ST-1', 'ST-2']);
});

test('a done story shows each line passed with what its check showed, a dash in the line stays in the line, and a double space is kept as the record holds it', (t) => {
  const dir = world(t);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', 'ST-1', 'in-progress');
  move(dir, 'story', 'ST-1', 'review');
  assert.equal(ruled(dir, 'ST-1', (line) => (line.startsWith('one') ? 'saw it - a - b printed' : 'saw it - spaces kept')).ok, true);
  const first = seen(dir, 1).stories[0];
  assert.deepEqual([first.status, first.delivers, first.held, first.no_commit], ['done', 'first', '', false]);
  assert.equal(first.acceptance.paired, true);
  assert.equal(first.acceptance.result_text, '');
  assert.deepEqual(first.acceptance.lines, [
    { line: 'one shows a - b in its output', ruling: 'pass', showed: 'saw it - a - b printed' },
    { line: 'two  spaces stay', ruling: 'pass', showed: 'saw it - spaces kept' },
  ]);
});

test('a held story shows its reason, its lines with no ruling and its ID among the stories not done, and the no-commit mark shows', (t) => {
  const dir = world(t);
  move(dir, 'sprint', 1, 'building');
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'too big').ok, true);
  const file = storyRecord(agileDir(dir), 'ST-1');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), no_commit: true }, null, 2)}\n`);
  const got = seen(dir, 1);
  assert.deepEqual(got.not_done, ['ST-1', 'ST-2']);
  const [one, two] = got.stories;
  assert.equal(one.no_commit, true);
  assert.deepEqual([two.held, two.status, two.no_commit], ['too big', 'ready', false]);
  assert.deepEqual(two.acceptance, { lines: [{ line: 'it works', ruling: '', showed: '' }], paired: false, result_text: '' });
});

test('a result that does not pair line for line is answered whole as text, with the lines unpaired', (t) => {
  const dir = world(t);
  const file = storyRecord(agileDir(dir), 'ST-2');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), result: '1. pass: something else - fine' }, null, 2)}\n`);
  const two = seen(dir, 1).stories[1];
  assert.deepEqual(two.acceptance, { lines: [{ line: 'it works', ruling: '', showed: '' }], paired: false, result_text: '1. pass: something else - fine' });
});

test('a missing --id, one that is no sprint number, a sprint with no record and a project off the agile path each answer ok:false', (t) => {
  const dir = world(t);
  const missing = agileCli(dir, 'sprint', 'review');
  assert.deepEqual([missing.ok, missing.reason], [false, 'missing-flag']);
  assert.equal(review(dir, 'one').ok, false);
  assert.equal(review(dir, 0).ok, false);
  const none = review(dir, 9);
  assert.equal(none.ok, false);
  assert.match(none.detail, /9|sprint/);
  const off = answerSetup(join(scratch('cad-review-off-', t), '.planning'));
  const got = review(off, 1);
  assert.deepEqual([got.ok, got.reason], [false, 'not-agile']);
  assert.equal(existsSync(agileDir(off)), false);
  assert.equal(existsSync(join(dirname(off), '.planning', 'agile')), false);
});

// the findings: the records are written through the real seams, as tests/agile-story-fires.test.mjs writes them
const planning = (cwd, ...args) => JSON.parse(spawnSync('node', [PLANNING, ...args], { cwd, encoding: 'utf8' }).stdout);
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
const SPRINT = '.planning/agile/sprints/1/sprint.json';
const storyFile = (id) => `.planning/agile/stories/${id}.json`;

/** The world of the first cases in a repository of two commits; the scratch root and the range the fires cover. */
function fireWorld(t) {
  const dir = world(t);
  const root = dirname(dir);
  git(root, 'init', '-q', '-b', 'work');
  writeFileSync(join(root, 'src.js'), 'let x = 1;\n');
  git(root, 'add', 'src.js');
  git(root, 'commit', '-q', '-m', 'base');
  const base = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'src.js'), 'let x = 2;\n');
  git(root, 'add', 'src.js');
  git(root, 'commit', '-q', '-m', 'head');
  return { dir, root, base, head: git(root, 'rev-parse', 'HEAD') };
}

const raised = (n, severity) => ({ file: 'src.js', line: n, severity, claim: `claim ${n}`, failure_scenario: `scenario ${n}` });
/** One voice's payload: each finding raised with the ruling the second argument gives it. */
const ruledPayload = (findings, rulings) => ({ voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings },
  rulings: findings.map((f, i) => ({ finding: i, claim: f.claim, failure_scenario: f.failure_scenario, ...rulings[i] })) }] });
const fireFlags = (w, story, payload, discriminator) => ['--sprint', SPRINT, '--story', storyFile(story), '--trigger', 'risk_surface', '--discriminator', discriminator,
  '--base', w.base, '--head', w.head, '--payload', payload];
const payloadIn = (w, body, name) => { const file = join(w.root, name); writeFileSync(file, JSON.stringify(body)); return file; };
const adjudicate = (w, story, discriminator, body) => {
  const got = planning(w.root, 'adjudication', ...fireFlags(w, story, payloadIn(w, body, `adj-${discriminator}.json`), discriminator));
  assert.equal(got.ok, true, JSON.stringify(got));
  return got;
};
const defer = (w, story, discriminator, findings) => {
  const got = planning(w.root, 'deferred', 'record', ...fireFlags(w, story, payloadIn(w, { findings }, `queue-${discriminator}.json`), discriminator));
  assert.equal(got.ok, true, JSON.stringify(got));
  return got;
};
const marks = (fire) => fire.findings.map((f) => [f.mark, f.downgraded, f.overridden, f.fix_commit, f.severity]);

test('a story\'s record lists its fire with four raised, marked fixed with the commit, refuted, survived as downgraded, and survived', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'high'), raised(2, 'medium'), raised(3, 'high'), raised(4, 'medium')];
  adjudicate(w, 'ST-1', 'rs-1', ruledPayload(findings, [{ ruling: 'survived', fix_commit: 'abcdef1' }, { ruling: 'refuted', counter_evidence: { file: 'src.js', line: 1 } },
    { ruling: 'downgraded' }, { ruling: 'survived' }]));
  const got = seen(w.dir, 1);
  const [fire] = got.stories[0].fires;
  assert.deepEqual([fire.trigger, fire.discriminator, fire.round, fire.raised, fire.source], ['risk_surface', 'rs-1', 1, 4, 'record']);
  assert.deepEqual(fire.range, { base: w.base, head: w.head });
  assert.deepEqual(marks(fire), [['fixed', false, false, 'abcdef1', 'high'], ['refuted', false, false, '', 'medium'], ['survived', true, false, '', 'high'], ['survived', false, false, '', 'medium']]);
  assert.deepEqual(fire.findings.map((f) => [f.file, f.line, f.claim]), findings.map((f) => [f.file, f.line, f.claim]));
  assert.deepEqual([got.stories[1].fires, got.sprint_fires, got.unreadable], [[], [], []]);
});

test('a survived high the user overrode is marked survived and shown as overridden', (t) => {
  const w = fireWorld(t);
  adjudicate(w, 'ST-1', 'rs-2', ruledPayload([raised(1, 'high')], [{ ruling: 'survived', overridden: true }]));
  assert.deepEqual(marks(seen(w.dir, 1).stories[0].fires[0]), [['survived', false, true, '', 'high']]);
});

test('a queue member with no record beside it lists its findings as deferred, and once the adjudication is written they are listed once, with the record\'s marks', (t) => {
  const w = fireWorld(t);
  defer(w, 'ST-1', 'rs-3', [raised(1, 'high'), raised(2, 'low')]);
  const queued = seen(w.dir, 1).stories[0].fires;
  assert.equal(queued.length, 1);
  assert.deepEqual([queued[0].source, queued[0].raised, queued[0].discriminator], ['queue', 2, 'rs-3']);
  assert.deepEqual(marks(queued[0]).map((m) => m[0]), ['deferred', 'deferred']);
  adjudicate(w, 'ST-1', 'rs-3', ruledPayload([raised(1, 'high'), raised(2, 'low')], [{ ruling: 'survived', fix_commit: 'abcdef1' }, { ruling: 'refuted', counter_evidence: { file: 'src.js' } }]));
  const settled = seen(w.dir, 1).stories[0].fires;
  assert.equal(settled.length, 1);
  assert.deepEqual([settled[0].source, ...marks(settled[0]).map((m) => m[0])], ['record', 'fixed', 'refuted']);
});

test('a record placed in the sprint\'s own records folder is listed under the sprint and under no story', (t) => {
  const w = fireWorld(t);
  const made = adjudicate(w, 'ST-1', 'rs-4', ruledPayload([raised(1, 'medium')], [{ ruling: 'survived' }]));
  const home = storyRecordsDir(sprintFile(agileDir(w.dir), 1));
  mkdirSync(home, { recursive: true });
  copyFileSync(join(w.dir, made.record), join(home, 'ADJUDICATION-risk_surface-rs-4.json'));
  rmSync(dirname(join(w.dir, made.record)), { recursive: true });
  const got = seen(w.dir, 1);
  assert.deepEqual(got.stories.map((s) => s.fires), [[], []]);
  assert.deepEqual(got.sprint_fires.map((f) => [f.discriminator, f.raised, f.findings[0].mark]), [['rs-4', 1, 'survived']]);
});

test('a story with no records folder has an empty list, and a records folder that is a link is named unreadable with the story\'s ID', (t) => {
  const w = fireWorld(t);
  assert.equal(existsSync(storyRecordsDir(storyRecord(agileDir(w.dir), 'ST-2'))), false);
  const clean = seen(w.dir, 1);
  assert.deepEqual([clean.stories[1].fires, clean.unreadable], [[], []]);
  const elsewhere = join(w.root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, storyRecordsDir(storyRecord(agileDir(w.dir), 'ST-2')));
  const got = seen(w.dir, 1);
  assert.deepEqual(got.stories[1].fires, []);
  assert.equal(got.unreadable.length, 1);
  assert.equal(got.unreadable[0].story, 'ST-2');
  assert.match(got.unreadable[0].path, /ST-2\.json\.records$/);
});

test('a record that does not parse is named unreadable for its story and not answered as no findings', (t) => {
  const w = fireWorld(t);
  const made = adjudicate(w, 'ST-1', 'rs-5', ruledPayload([raised(1, 'medium')], [{ ruling: 'survived' }]));
  writeFileSync(join(w.dir, made.record), '{ not json');
  const got = seen(w.dir, 1);
  assert.deepEqual(got.stories[0].fires, []);
  assert.deepEqual(got.unreadable.map((u) => [u.story, u.path.endsWith('ADJUDICATION-risk_surface-rs-5.json')]), [['ST-1', true]]);
  assert.equal(readdirSync(dirname(join(w.dir, made.record))).length, 1);
});

/** The record the writer made, changed by hand: the entries a validated write would have refused. */
const handEdited = (w, made, change) => {
  const file = join(w.dir, made.record);
  const body = JSON.parse(readFileSync(file, 'utf8'));
  change(body.entries);
  writeFileSync(file, JSON.stringify(body));
};

test('a survived finding whose fix is a blank or malformed commit or an unusable file is not marked fixed, and a usable file is', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'medium'), raised(2, 'medium'), raised(3, 'medium'), raised(4, 'medium')];
  const made = adjudicate(w, 'ST-1', 'rs-6', ruledPayload(findings, findings.map(() => ({ ruling: 'survived' }))));
  handEdited(w, made, (entries) => {
    entries[0].fix_commit = '';
    entries[1].fix_commit = 'not-a-commit';
    entries[2].fix_file = '../outside.js';
    entries[3].fix_file = 'src.js';
  });
  const [fire] = seen(w.dir, 1).stories[0].fires;
  assert.deepEqual(fire.findings.map((f) => [f.mark, f.fix_commit, f.fix_file]), [['survived', '', ''], ['survived', '', ''], ['survived', '', ''], ['fixed', '', 'src.js']]);
});

test('a record holding an entry with no recognized ruling is named unreadable and not listed with a mark it did not earn', (t) => {
  const w = fireWorld(t);
  const made = adjudicate(w, 'ST-1', 'rs-7', ruledPayload([raised(1, 'medium')], [{ ruling: 'survived' }]));
  handEdited(w, made, (entries) => { delete entries[0].ruling; });
  const got = seen(w.dir, 1);
  assert.deepEqual(got.stories[0].fires, []);
  assert.deepEqual(got.unreadable.map((u) => [u.story, u.path.endsWith('ADJUDICATION-risk_surface-rs-7.json')]), [['ST-1', true]]);
});

test('a queue member whose record name holds a folder or a record that does not parse is still listed as deferred, and a record that reads supersedes it', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'high')];
  const made = defer(w, 'ST-1', 'rs-8', findings);
  const home = dirname(join(w.dir, made.record));
  const name = 'ADJUDICATION-risk_surface-rs-8.json';
  mkdirSync(join(home, name));
  let got = seen(w.dir, 1);
  assert.deepEqual(got.stories[0].fires.map((f) => [f.source, f.discriminator, f.findings[0].mark]), [['queue', 'rs-8', 'deferred']]);
  assert.equal(got.unreadable.filter((u) => u.path.endsWith(name)).length, 1);
  rmSync(join(home, name), { recursive: true });
  writeFileSync(join(home, name), '{ not json');
  got = seen(w.dir, 1);
  assert.deepEqual(got.stories[0].fires.map((f) => [f.source, f.findings[0].mark]), [['queue', 'deferred']]);
  assert.equal(got.unreadable.filter((u) => u.path.endsWith(name)).length, 1);
  rmSync(join(home, name));
  adjudicate(w, 'ST-1', 'rs-8', ruledPayload(findings, [{ ruling: 'survived', fix_commit: 'abcdef1' }]));
  assert.deepEqual(seen(w.dir, 1).stories[0].fires.map((f) => [f.source, f.findings[0].mark]), [['record', 'fixed']]);
});

test('in a story\'s folder a ruling filed for another sprint does not clear a deferred member, and the sprint\'s own ruling does', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'high')];
  const queued = defer(w, 'ST-1', 'rs-9', findings);
  const made = adjudicate(w, 'ST-1', 'rs-9', ruledPayload(findings, [{ ruling: 'survived', fix_commit: 'abcdef1' }]));
  const file = join(w.dir, made.record);
  assert.equal(dirname(file), dirname(join(w.dir, queued.record)));
  const body = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...body, phase: '.planning/agile/sprints/2/sprint.json' }));
  assert.deepEqual(seen(w.dir, 1).stories[0].fires.map((f) => [f.source, f.discriminator, f.findings[0].mark]), [['record', 'rs-9', 'fixed'], ['queue', 'rs-9', 'deferred']]);
  writeFileSync(file, JSON.stringify(body));
  assert.deepEqual(seen(w.dir, 1).stories[0].fires.map((f) => [f.source, f.findings[0].mark]), [['record', 'fixed']]);
});

test('each fire carries the sprint its record names, so a fire another sprint filed for the story is marked', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'high')];
  defer(w, 'ST-1', 'rs-10', findings);
  const made = adjudicate(w, 'ST-1', 'rs-11', ruledPayload(findings, [{ ruling: 'survived', fix_commit: 'abcdef1' }]));
  const file = join(w.dir, made.record);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), phase: 'agile/sprints/2/sprint.json' }));
  assert.deepEqual(seen(w.dir, 1).stories[0].fires.map((f) => [f.source, f.discriminator, f.phase]), [
    ['record', 'rs-11', 'agile/sprints/2/sprint.json'], ['queue', 'rs-10', 'agile/sprints/1/sprint.json']]);
});

test('an acceptance line edited after its check was written never pairs with the old result, which is answered whole', (t) => {
  const dir = world(t);
  const edit = (acceptance) => assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-2', '--payload', payloadFile(dir, { acceptance })).ok, true);
  edit(['export works - for CSV']);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', 'ST-2', 'in-progress');
  move(dir, 'story', 'ST-2', 'review');
  assert.equal(ruled(dir, 'ST-2', () => '5 rows written').ok, true);
  assert.equal(seen(dir, 1).stories[1].acceptance.paired, true);
  edit(['export works']);
  const after = seen(dir, 1).stories[1].acceptance;
  assert.deepEqual([after.paired, after.lines.map((l) => l.ruling)], [false, ['']]);
});

// --- sprint outcome (D-18): the one call that writes a sprint's review field ---

const outcome = (dir, id, ...to) => agileCli(dir, 'sprint', 'outcome', '--id', String(id), ...to);
/** Sprint 1 of `world`, built: ST-1 and ST-2 done and the sprint moved to in-review. */
function reviewed(t) {
  const dir = world(t);
  move(dir, 'sprint', 1, 'building');
  for (const id of ['ST-1', 'ST-2']) {
    move(dir, 'story', id, 'in-progress');
    move(dir, 'story', id, 'review');
    assert.equal(ruled(dir, id, () => 'seen').ok, true);
  }
  move(dir, 'sprint', 1, 'in-review');
  return dir;
}
const sprintBytes = (dir) => readFileSync(sprintFile(agileDir(dir), 1), 'utf8');

test('an in-review sprint with every story done takes accepted or sent-back, changes only its review field, and the move back to building clears it', (t) => {
  const dir = reviewed(t);
  const was = JSON.parse(sprintBytes(dir));
  for (const to of ['accepted', 'sent-back']) {
    const got = outcome(dir, 1, '--to', to);
    assert.deepEqual([got.ok, got.record.review], [true, to], JSON.stringify(got));
    assert.deepEqual(JSON.parse(sprintBytes(dir)), { ...was, review: to });
    assert.deepEqual(agileCli(dir, 'sprint', 'show', '--id', '1').record, { ...was, review: to });
  }
  move(dir, 'sprint', 1, 'building');
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.review, '');
});

test('a sprint that is planned, building or closed is refused and its file keeps its bytes', (t) => {
  const dir = world(t);
  for (const next of [null, 'building']) {
    if (next) move(dir, 'sprint', 1, next);
    const before = sprintBytes(dir);
    const got = outcome(dir, 1, '--to', 'accepted');
    assert.deepEqual([got.ok, got.reason], [false, 'sprint-status'], JSON.stringify(got));
    assert.match(got.detail, new RegExp(next ?? 'planned'));
    assert.equal(sprintBytes(dir), before);
  }
  const done = reviewed(t);
  writeFileSync(sprintFile(agileDir(done), 1), `${JSON.stringify({ ...JSON.parse(sprintBytes(done)), status: 'closed' }, null, 2)}\n`);
  const before = sprintBytes(done);
  const got = outcome(done, 1, '--to', 'sent-back');
  assert.deepEqual([got.ok, got.reason], [false, 'sprint-status'], JSON.stringify(got));
  assert.equal(sprintBytes(done), before);
});

test('an outcome that is not accepted or sent-back, an empty one and none at all are refused and the file keeps its bytes', (t) => {
  const dir = reviewed(t);
  const before = sprintBytes(dir);
  for (const to of [['--to', 'done'], ['--to', ''], ['--to', 'in-review'], []]) {
    const got = outcome(dir, 1, ...to);
    assert.equal(got.ok, false, JSON.stringify([to, got]));
    assert.equal(sprintBytes(dir), before);
  }
  assert.equal(outcome(dir, 1).reason, 'missing-flag');
  assert.equal(outcome(dir, 1, '--to', 'done').reason, 'bad-outcome');
});

test('a malformed sprint number, a missing one and a project off the agile path are refused as the other record calls refuse them', (t) => {
  const dir = reviewed(t);
  const before = sprintBytes(dir);
  assert.equal(outcome(dir, 'one', '--to', 'accepted').reason, 'bad-id');
  assert.equal(outcome(dir, 0, '--to', 'accepted').reason, 'bad-id');
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--to', 'accepted').reason, 'missing-flag');
  assert.equal(sprintBytes(dir), before);
  const off = answerSetup(join(scratch('cad-outcome-off-', t), '.planning'));
  assert.equal(outcome(off, 1, '--to', 'accepted').reason, 'not-agile');
  assert.equal(existsSync(agileDir(off)), false);
});

test('a sprint holding a story that is not done is refused accepted naming the story, and sent-back is taken', (t) => {
  const dir = world(t);
  move(dir, 'sprint', 1, 'building');
  move(dir, 'story', 'ST-1', 'in-progress');
  move(dir, 'story', 'ST-1', 'review');
  assert.equal(ruled(dir, 'ST-1', () => 'seen').ok, true);
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'too big').ok, true);
  move(dir, 'sprint', 1, 'in-review');
  const before = sprintBytes(dir);
  const got = outcome(dir, 1, '--to', 'accepted');
  assert.deepEqual([got.ok, got.reason], [false, 'not-done'], JSON.stringify(got));
  assert.match(got.detail, /ST-2/);
  assert.doesNotMatch(got.detail, /ST-1/);
  assert.equal(sprintBytes(dir), before);
  const sent = outcome(dir, 1, '--to', 'sent-back');
  assert.deepEqual([sent.ok, sent.record.review], [true, 'sent-back'], JSON.stringify(sent));
});

test('with the agile lock held the call answers agile-locked and writes nothing', (t) => {
  const dir = reviewed(t);
  const before = fileTree(agileDir(dir));
  writeFileSync(join(agileDir(dir), 'agile.lock'), '');
  const got = outcome(dir, 1, '--to', 'accepted');
  rmSync(join(agileDir(dir), 'agile.lock'));
  assert.deepEqual([got.ok, got.reason], [false, 'agile-locked'], JSON.stringify(got));
  assert.deepEqual(fileTree(agileDir(dir)), before);
});

/** A story's records folder, made, with the file the name and body give written in it. */
const inRecords = (w, story, name, body) => {
  const home = storyRecordsDir(storyRecord(agileDir(w.dir), story));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, name), body);
  return home;
};

test('an advisory review\'s findings file is listed as a fire of raised findings with no ruling, and a record or member of its name beside it is that fire\'s alone', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'high'), raised(2, 'low')];
  inRecords(w, 'ST-1', 'REVIEW-plan.md', JSON.stringify({ findings }));
  const got = seen(w.dir, 1);
  assert.equal(got.stories[0].fires.length, 1);
  const [fire] = got.stories[0].fires;
  assert.deepEqual([fire.source, fire.trigger, fire.discriminator, fire.round, fire.raised, fire.phase], ['advisory', 'plan', '', 1, 2, '']);
  assert.deepEqual(fire.findings.map((f) => [f.file, f.line, f.severity, f.claim, f.mark]), findings.map((f) => [f.file, f.line, f.severity, f.claim, 'raised']));
  assert.deepEqual([got.stories[1].fires, got.sprint_fires, got.unreadable], [[], [], []]);
  // the same file beside an adjudication record of its trigger and discriminator is the record's fire, listed once
  inRecords(w, 'ST-1', 'REVIEW-risk_surface-rs-12.md', '# a review the adjudication below rules on\n');
  adjudicate(w, 'ST-1', 'rs-12', ruledPayload([raised(3, 'medium')], [{ ruling: 'survived' }]));
  const both = seen(w.dir, 1);
  assert.deepEqual(both.stories[0].fires.map((f) => [f.source, f.trigger, f.discriminator]), [['record', 'risk_surface', 'rs-12'], ['advisory', 'plan', '']]);
  assert.deepEqual(both.unreadable, []);
});

test('an earlier sprint\'s record of the same name does not hide a later sprint\'s advisory findings, and its own Markdown review is not read as findings', (t) => {
  const w = fireWorld(t);
  adjudicate(w, 'ST-1', 'rs-12', ruledPayload([raised(3, 'medium')], [{ ruling: 'survived' }]));
  adjudicate(w, 'ST-1', 'rs-13', ruledPayload([raised(4, 'medium')], [{ ruling: 'survived' }]));
  inRecords(w, 'ST-1', 'REVIEW-risk_surface-rs-13.md', '# Review rs-13\n\nthe adjudicated review of sprint 1\n');
  // sprint 2 holds the story again, and its advisory review wrote a findings file of the stem sprint 1's record has
  inRecords(w, 'ST-1', 'REVIEW-risk_surface-rs-12.md', JSON.stringify({ findings: [raised(5, 'high')] }));
  const one = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  mkdirSync(dirname(sprintFile(agileDir(w.dir), 2)), { recursive: true });
  writeFileSync(sprintFile(agileDir(w.dir), 2), `${JSON.stringify({ ...one, number: 2, stories: ['ST-1'] }, null, 2)}\n`);
  const got = seen(w.dir, 2);
  assert.deepEqual(got.stories[0].fires.map((f) => [f.source, f.discriminator, f.phase, f.raised]), [
    ['record', 'rs-12', 'agile/sprints/1/sprint.json', 1], ['record', 'rs-13', 'agile/sprints/1/sprint.json', 1], ['advisory', 'rs-12', '', 1]]);
  assert.deepEqual(got.unreadable, []);
  // in sprint 1 the same file is the record's, listed once
  assert.deepEqual(seen(w.dir, 1).stories[0].fires.map((f) => f.source), ['record', 'record']);
});

/** Sprint 2 holding the story again, as sprint 1's file has it. */
const secondSprint = (w) => {
  const one = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  mkdirSync(dirname(sprintFile(agileDir(w.dir), 2)), { recursive: true });
  writeFileSync(sprintFile(agileDir(w.dir), 2), `${JSON.stringify({ ...one, number: 2, stories: ['ST-1'] }, null, 2)}\n`);
};

test('a superseded deferred member still tells whose it was, so a later sprint\'s advisory findings of its name are listed', (t) => {
  const w = fireWorld(t);
  const findings = [raised(1, 'high')];
  defer(w, 'ST-1', 'rs-20', findings);
  adjudicate(w, 'ST-1', 'rs-20', ruledPayload(findings, [{ ruling: 'survived', fix_commit: 'abcdef1' }]));
  inRecords(w, 'ST-1', 'REVIEW-risk_surface-rs-20.md', JSON.stringify({ findings: [raised(6, 'medium')] }));
  secondSprint(w);
  const got = seen(w.dir, 2);
  assert.deepEqual(got.stories[0].fires.map((f) => [f.source, f.discriminator]), [['record', 'rs-20'], ['advisory', 'rs-20']]);
  assert.deepEqual(got.unreadable, []);
  // sprint 1's own review of the stem is the record's, listed once
  assert.deepEqual(seen(w.dir, 1).stories[0].fires.map((f) => f.source), ['record']);
});

test('beside another sprint\'s record, a REVIEW- entry that is not a plain file is unreadable and is never opened, and so is one whose read fails', (t) => {
  const w = fireWorld(t);
  adjudicate(w, 'ST-1', 'rs-21', ruledPayload([raised(1, 'medium')], [{ ruling: 'survived' }]));
  adjudicate(w, 'ST-1', 'rs-22', ruledPayload([raised(2, 'medium')], [{ ruling: 'survived' }]));
  adjudicate(w, 'ST-1', 'rs-23', ruledPayload([raised(3, 'medium')], [{ ruling: 'survived' }]));
  const home = inRecords(w, 'ST-1', 'target.md', '# prose, not findings\n');
  symlinkSync(join(home, 'target.md'), join(home, 'REVIEW-risk_surface-rs-21.md'));
  mkdirSync(join(home, 'REVIEW-risk_surface-rs-22.md'));
  inRecords(w, 'ST-1', 'REVIEW-risk_surface-rs-23.md', JSON.stringify({ findings: [] }));
  chmodSync(join(home, 'REVIEW-risk_surface-rs-23.md'), 0);
  secondSprint(w);
  const got = review(w.dir, 2); // `seen` snapshots the tree, and a file nothing may read can't be
  const named = got.unreadable.map((u) => u.path.split('/').pop()).filter((n) => n.startsWith('REVIEW-'));
  // a file mode of 0 stops a read only when the run isn't privileged
  assert.deepEqual(named, process.getuid() === 0 ? ['REVIEW-risk_surface-rs-21.md', 'REVIEW-risk_surface-rs-22.md'] : ['REVIEW-risk_surface-rs-21.md', 'REVIEW-risk_surface-rs-22.md', 'REVIEW-risk_surface-rs-23.md']);
  assert.deepEqual(got.stories[0].fires.map((f) => f.source), ['record', 'record', 'record']);
});

test('a REVIEW- link to a well-formed review is refused by name and its findings are never read', (t) => {
  const w = fireWorld(t);
  adjudicate(w, 'ST-1', 'rs-24', ruledPayload([raised(1, 'medium')], [{ ruling: 'survived' }]));
  const home = inRecords(w, 'ST-1', 'target.md', JSON.stringify({ findings: [{ id: 1, severity: 'high', title: 'from the link' }] }));
  symlinkSync(join(home, 'target.md'), join(home, 'REVIEW-risk_surface-rs-24.md'));
  secondSprint(w);
  const got = review(w.dir, 2);
  const link = got.unreadable.filter((u) => u.path.endsWith('REVIEW-risk_surface-rs-24.md'));
  assert.equal(link.length, 1);
  assert.match(link[0].detail, /^not a regular file/);
  assert.doesNotMatch(JSON.stringify(got), /from the link/);
});

test('a REVIEW- file swapped for another regular file between the name check and the open is refused, its findings never read', (t) => {
  const w = fireWorld(t);
  const home = inRecords(w, 'ST-1', 'REVIEW-plan-7.md', JSON.stringify({ findings: [raised(1, 'low')] }));
  const target = join(home, 'REVIEW-plan-7.md');
  const other = join(w.root, 'swapped.json');
  writeFileSync(other, JSON.stringify({ findings: [{ ...raised(2, 'high'), claim: 'from the swap' }] }));
  // O_NOFOLLOW (absent on Windows) says nothing of a plain file replaced in that gap, so only the dev and ino comparison catches it
  const lstat = fs.lstatSync;
  let swapped = false;
  fs.lstatSync = (path, ...rest) => {
    const got = lstat(path, ...rest);
    if (path === target && !swapped) { swapped = true; renameSync(other, target); }
    return got;
  };
  syncBuiltinESMExports();
  t.after(() => { fs.lstatSync = lstat; syncBuiltinESMExports(); });
  const got = readSprintReview(agileDir(w.dir), '1');
  assert.equal(swapped, true);
  const hit = got.unreadable.filter((u) => u.path.endsWith('REVIEW-plan-7.md'));
  assert.equal(hit.length, 1);
  assert.match(hit[0].detail, /^not a regular file/);
  assert.doesNotMatch(JSON.stringify(got), /from the swap/);
});

test('a REVIEW- file with nothing beside it that is not the reviewer\'s object is named unreadable with its story, never listed as no findings', (t) => {
  const w = fireWorld(t);
  inRecords(w, 'ST-1', 'REVIEW-plan-1.md', '# prose, not the JSON a reviewer returns\n');
  inRecords(w, 'ST-1', 'REVIEW-diff-2.md', JSON.stringify({ findings: 'none' }));
  const got = seen(w.dir, 1);
  assert.deepEqual(got.stories[0].fires, []);
  assert.deepEqual(got.unreadable.map((u) => [u.story, u.path.split('/').at(-1)]), [['ST-1', 'REVIEW-diff-2.md'], ['ST-1', 'REVIEW-plan-1.md']]);
});

test('a Markdown review with nothing beside it is named as a review with no recorded outcome, not as JSON that failed to parse', (t) => {
  const w = fireWorld(t);
  inRecords(w, 'ST-1', 'REVIEW-risk_surface-d4b80e8-6559282.md', '# Review risk_surface-d4b80e8-6559282\n\nRange: d4b80e8..6559282\n');
  const got = seen(w.dir, 1);
  assert.deepEqual(got.stories[0].fires, []);
  assert.deepEqual(got.unreadable.map((u) => [u.story, u.path.split('/').at(-1)]), [['ST-1', 'REVIEW-risk_surface-d4b80e8-6559282.md']]);
  assert.match(got.unreadable[0].detail, /no recorded outcome/);
  assert.doesNotMatch(got.unreadable[0].detail, /JSON/);
});

const fifo = (file) => spawnSync('mkfifo', [file]).status === 0;

test('a FIFO at a REVIEW- or a record path is listed unreadable with its story and the review does not hang on it', { timeout: 30000 }, (t) => {
  const w = fireWorld(t);
  const home = inRecords(w, 'ST-1', 'keep.md', '# a folder that exists\n');
  const made = [fifo(join(home, 'REVIEW-plan-4.md')), fifo(join(home, 'ADJUDICATION-risk_surface-rs-30.json'))];
  if (!made.every(Boolean)) return t.skip('mkfifo is not available');
  const got = review(w.dir, 1); // `seen` snapshots the tree, and a FIFO can't be copied
  assert.deepEqual(got.stories[0].fires, []);
  assert.deepEqual(got.unreadable.map((u) => [u.story, u.path.split('/').at(-1), /regular file/.test(u.detail)]), [
    ['ST-1', 'ADJUDICATION-risk_surface-rs-30.json', true], ['ST-1', 'REVIEW-plan-4.md', true]]);
});

// --- the diff review reads each repository's range ---------------------------

const CORE = join(dirname(PLANNING), '..');
const prose = (...path) => readFileSync(join(CORE, ...path), 'utf8');

test('build.md fires the diff review for a clone\'s entry over the clone\'s own two ends, on every path and every arm', () => {
  const file = (name) => ({ build: 'build.md', 'diff-review': 'build-review.md', unfinished: 'build-unfinished.md' })[name];
  const step = (name) => prose('workflows', file(name)).match(new RegExp(`<step name="${name}">[\\s\\S]*?</step>`))[0];
  const nine = step('diff-review');
  // 1: the reference every path passes is the clone's diff as text, never the refs object, and it is the inline --read value too
  assert.match(nine, /never passes the\s+bare refs object `\{base_ref, head_ref\}`/);
  assert.match(nine, /The reference is the text\s+`git -C <dir> diff <first>\.\.<last>`/);
  assert.match(nine, /the value of the inline bracket's\s+`--read`/);
  // 2: the discriminator is spelled in the clone and the settle carries --repo
  assert.match(nine, /each end as\s+`git -C <dir> rev-parse --short=16` prints it/);
  assert.match(nine, /The settle is written with `--repo <dir>`/);
  // 3: a resume finds a clone's record by the same spelling
  assert.match(step('unfinished'), /git -C <dir> rev-parse --short=16`/);
  // 4: the build step no longer says the review leaves a clone's commits out
  assert.doesNotMatch(step('build'), /which holds none of a clone's commits/);
  // 6: the records folder is shared and the name carries no repository, so a clone's ends are spelled 16 long, said in both places
  assert.match(nine, /records folder is shared by the\s+project and every clone[\s\S]*?spelled 16 long/);
  assert.match(step('unfinished'), /records folder is\s+shared by the project and every clone[\s\S]*?spelled 16 long/);
  // 7: a clone's directory may hold a space, so the reference is filled in single-quoted
  assert.match(nine, /`<dir>` is filled in\s+single-quoted, a `'` inside it written as `'\\''`/);
  // 5: a clone-only story is reviewed
  assert.match(nine, /made even\s+when the project's side of the dispatch landed no commit/);
});

test('review-workflow.md composes a clone fire\'s artifact with git -C and writes the checker\'s diff file from the clone', () => {
  const doc = prose('references', 'review-workflow.md');
  const bullet = (name) => doc.split('\n').find((l) => l.startsWith(`- \`${name}\``));
  // 1: the artifact string names the clone for a refs fire over a clone's range
  assert.match(bullet('artifact'), /refs fire whose site names a repository `<dir>`[\s\S]*?it is the same text with `-C <dir>` after `git`, then the two refs/);
  // 2: the checker's diff file is written from that repository
  assert.match(bullet('checker_artifact'), /refs fire whose site names a repository `<dir>`, write that diff file from that repository with `git -C <dir>`/);
  // 3: a directory with a space reaches the command as one argument
  assert.match(bullet('artifact'), /`<dir>` is filled in single-quoted, a `'` inside it written as `'\\''`/);
});

test('review-cross-model.md redirects a clone\'s range diff into the artifact file with git -C, and still ships one composer', () => {
  const doc = prose('references', 'review-cross-model.md');
  assert.match(doc, /refs fire whose site names a repository `<dir>`[\s\S]*?redirects `git -C <dir> diff` over the two refs\s+into that artifact file in place of the range diff/);
  assert.match(doc, /`<dir>` is filled in\s+single-quoted, a `'` inside it written as `'\\''`/);
  assert.equal(doc.match(/node -e '[^']*'/g).length, 1, 'the file holds one node -e composer');
});
