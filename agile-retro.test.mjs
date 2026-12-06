// Zero-dep tests for agile.mjs sprint retro and sprint retro-write: the Evidence a retrospective would store, that the read writes nothing, and the write's one journaled step.
// Run: node --test tests/agile-retro.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileCli, agileEnv, answerSetup, fileTree, payloadFile, scratch, startedAgile } from './planning.test.mjs';
import { agileDir, backlogFile, pendingFile, sprintRetroFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { ROTATION_EVENT } from '../cadence-core/bin/lib/jsonl-rotation.mjs';
import { CYCLE, MAX_TRACE_BYTES, appendEvent } from '../cadence-core/bin/lib/trace.mjs';

const SPRINT = '.planning/agile/sprints/1/sprint.json';
const PLANNING = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'planning.mjs');
const retro = (dir, id) => agileCli(dir, 'sprint', 'retro', '--id', String(id));
/** The read, after checking it changed nothing under the agile folder. */
function seen(dir, id) {
  const before = fileTree(agileDir(dir));
  const got = retro(dir, id);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}
const move = (dir, kind, id, to) => assert.equal(agileCli(dir, kind, 'move', '--id', String(id), '--to', to).ok, true, `${kind} ${id} to ${to}`);
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).trim();
const edit = (file, change) => writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...change }, null, 2)}\n`);
/** Make a story done through the result call: in-progress, then `change` on its record (a ready story's build is dropped as it starts), review, then a pass for each acceptance line. */
function finish(dir, id, change = {}) {
  move(dir, 'story', id, 'in-progress');
  edit(storyRecord(agileDir(dir), id), change);
  move(dir, 'story', id, 'review');
  const { acceptance, range } = agileCli(dir, 'story', 'show', '--id', id).record;
  const got = agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '',
    lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: `saw ${line} work` })) }));
  assert.equal(got.ok, true, JSON.stringify(got));
}

/**
 * A project with a planned sprint 1 of ST-1 (two acceptance lines) and ST-2 (one), each cut from its own backlog item. With `repo`, the project root is a repository of three commits
 * (`base`, `mid`, `head`), so a range from `base` to `head` holds two.
 */
function world(t, { repo = true } = {}) {
  const dir = startedAgile('cad-retro-', t);
  const root = dirname(dir);
  const out = { dir, root };
  if (repo) {
    git(root, 'init', '-q', '-b', 'work');
    git(root, 'config', 'user.name', 'A');
    git(root, 'config', 'user.email', 'a@b.c');
    for (const [i, name] of ['base', 'mid', 'head'].entries()) {
      writeFileSync(join(root, 'src.js'), `let x = ${i};\n`);
      git(root, 'add', 'src.js');
      git(root, 'commit', '-q', '-m', name);
      out[name] = git(root, 'rev-parse', 'HEAD');
    }
  }
  const cut = [['first', ['one works', 'two works']], ['second', ['it works']]];
  for (const [name, acceptance] of cut) {
    assert.equal(agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name, done_when: [`${name} is usable`] })).ok, true);
    const got = agileCli(dir, 'backlog', 'cut', '--id', name === 'first' ? 'BL-1' : 'BL-2', '--payload', payloadFile(dir, { stories: [{ delivers: name, acceptance, files: [`${name}.mjs`], size: 'S', builds_on: [] }] }));
    assert.equal(got.ok, true, JSON.stringify(got));
    move(dir, 'story', got.record[0].id, 'ready');
  }
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] })).ok, true);
  return out;
}

test('a done story shows each line passed with what its check showed and its commit count, and the read writes nothing', (t) => {
  const w = world(t);
  move(w.dir, 'sprint', 1, 'building');
  finish(w.dir, 'ST-1', { range: [{ first: w.base, last: w.head }] });
  const got = seen(w.dir, 1);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.written, false);
  assert.deepEqual([got.evidence.sprint, got.evidence.outcome], [1, '']);
  const [one, two] = got.evidence.stories;
  assert.deepEqual([one.id, one.status, one.commits, one.commits_unread], ['ST-1', 'done', 2, '']);
  assert.deepEqual(one.acceptance.lines, [{ line: 'one works', ruling: 'pass', showed: 'saw one works work' }, { line: 'two works', ruling: 'pass', showed: 'saw two works work' }]);
  assert.deepEqual([two.id, two.status, two.commits], ['ST-2', 'ready', 0]);
});

test('a held story shows its reason, and a story with the no-commit mark shows the mark and a count of 0', (t) => {
  const w = world(t);
  move(w.dir, 'sprint', 1, 'building');
  assert.equal(agileCli(w.dir, 'story', 'hold', '--id', 'ST-2', '--why', 'too big').ok, true);
  edit(storyRecord(agileDir(w.dir), 'ST-1'), { no_commit: true });
  const [one, two] = seen(w.dir, 1).evidence.stories;
  assert.deepEqual([one.no_commit, one.commits, one.held], [true, 0, '']);
  assert.deepEqual([two.no_commit, two.held], [false, 'too big']);
});

// the findings: the records are written through the real seams, as tests/agile-review-calls.test.mjs writes them
const planning = (cwd, ...args) => JSON.parse(spawnSync('node', [PLANNING, ...args], { cwd, encoding: 'utf8' }).stdout);
const raised = (n, severity) => ({ file: 'src.js', line: n, severity, claim: `claim ${n}`, failure_scenario: `scenario ${n}` });
const ruledPayload = (findings, rulings) => ({ voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings },
  rulings: findings.map((f, i) => ({ finding: i, claim: f.claim, failure_scenario: f.failure_scenario, ...rulings[i] })) }] });
const fireFlags = (w, discriminator, body) => ['--sprint', SPRINT, '--story', '.planning/agile/stories/ST-1.json', '--trigger', 'risk_surface', '--discriminator', discriminator,
  '--base', w.base, '--head', w.head, '--payload', payloadFile(w.dir, body)];

test('a story\'s findings read by mark: a fixed, a refuted and a survived one, and a queue member with no record beside it deferred', (t) => {
  const w = world(t);
  const findings = [raised(1, 'high'), raised(2, 'medium'), raised(3, 'medium')];
  const adjudged = planning(w.root, 'adjudication', ...fireFlags(w, 'rs-1', ruledPayload(findings, [{ ruling: 'survived', fix_commit: 'abcdef1' }, { ruling: 'refuted', counter_evidence: { file: 'src.js', line: 1 } }, { ruling: 'survived' }])));
  assert.equal(adjudged.ok, true, JSON.stringify(adjudged));
  const queued = planning(w.root, 'deferred', 'record', ...fireFlags(w, 'rs-2', { findings: [raised(4, 'low'), raised(5, 'low')] }));
  assert.equal(queued.ok, true, JSON.stringify(queued));
  const [one, two] = seen(w.dir, 1).evidence.stories;
  assert.deepEqual(one.findings, { own: { refuted: 1, fixed: 1, survived: 1, deferred: 2 }, other_sprints: { refuted: 0, fixed: 0, survived: 0, deferred: 0 } });
  assert.deepEqual(two.findings.own, { refuted: 0, fixed: 0, survived: 0, deferred: 0 });
  // a fire another sprint filed for the story is counted apart
  const file = join(w.dir, adjudged.record);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), phase: 'agile/sprints/2/sprint.json' }));
  assert.deepEqual(seen(w.dir, 1).evidence.stories[0].findings, { own: { refuted: 0, fixed: 0, survived: 0, deferred: 2 }, other_sprints: { refuted: 1, fixed: 1, survived: 1, deferred: 0 } });
});

test('an advisory review\'s findings file, which has no ruling, leaves the four counts as they were', (t) => {
  const w = world(t);
  const adjudged = planning(w.root, 'adjudication', ...fireFlags(w, 'rs-1', ruledPayload([raised(1, 'high')], [{ ruling: 'survived', fix_commit: 'abcdef1' }])));
  assert.equal(adjudged.ok, true, JSON.stringify(adjudged));
  const without = seen(w.dir, 1).evidence;
  writeFileSync(join(dirname(join(w.dir, adjudged.record)), 'REVIEW-plan.md'), JSON.stringify({ findings: [raised(7, 'high'), raised(8, 'low')] }));
  const withFile = seen(w.dir, 1).evidence;
  assert.deepEqual(withFile.stories.map((s) => s.findings), without.stories.map((s) => s.findings));
  assert.deepEqual([withFile.sprint_findings, withFile.unreadable], [without.sprint_findings, []]);
});

test('a range naming a commit the repository does not hold reads as unread and never 0, and so does every count on a project outside a repository', (t) => {
  const w = world(t);
  edit(storyRecord(agileDir(w.dir), 'ST-1'), { range: [{ first: 'a'.repeat(40), last: 'b'.repeat(40) }] });
  const [one, two] = seen(w.dir, 1).evidence.stories;
  assert.equal(one.commits, null);
  assert.match(one.commits_unread, /range 1/);
  assert.deepEqual([two.commits, two.commits_unread], [0, '']);
  const off = world(t, { repo: false });
  for (const s of seen(off.dir, 1).evidence.stories) assert.deepEqual([s.commits, s.commits_unread === ''], [null, false]);
});

/** A project in a repository with a sprint of one story, ST-1, held, sent back in review and landed: the landing's finish run on the release branch. */
function sentBackLanded(t, { built = false } = {}) {
  const root = scratch('cad-retro-sb-', t);
  const dir = answerSetup(join(root, '.planning'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'A');
  git(root, 'config', 'user.email', 'a@b.c');
  assert.equal(agileCli(dir, 'start').ok, true);
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'd', acceptance: ['a'], files: ['f.mjs'], builds_on: [], epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  move(dir, 'story', 'ST-1', 'ready');
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] })).ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const first = git(root, 'rev-parse', 'HEAD');
  if (built) {
    writeFileSync(join(root, 'built.js'), 'built\n');
    git(root, 'add', 'built.js');
    git(root, 'commit', '-q', '-m', 'built');
  }
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  move(dir, 'sprint', 1, 'building');
  // a build the review checked and failed: a closed range of one commit and a result that pairs with the one acceptance line
  if (built) edit(storyRecord(agileDir(dir), 'ST-1'), { status: 'done', held: 'too big', range: [{ first, last: git(root, 'rev-parse', 'HEAD') }], result: '1. fail: a - it broke' });
  else assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-1', '--why', 'too big').ok, true);
  move(dir, 'sprint', 1, 'in-review');
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1').ok, true);
  git(root, 'switch', '-q', 'release/5.0');
  const finished = agileCli(dir, 'sprint', 'landing-finish', '--id', '1');
  assert.equal(finished.ok, true, JSON.stringify(finished));
  // the records commit review.md's step 6 makes, which is what finishes a sent-back review
  git(root, 'add', '--', '.planning/agile/');
  git(root, 'commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');
  return dir;
}

test('a sent-back sprint whose landing finished names the story that went back and that it was held', (t) => {
  const dir = sentBackLanded(t);
  const got = seen(dir, 1);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.evidence.outcome, 'sent-back');
  assert.deepEqual(got.evidence.sent_back, { went_back: ['ST-1'], held: ['ST-1'] });
  assert.equal(seen(world(t).dir, 1).evidence.sent_back, null);
});

test('a story a landing sent back shows in its sprint\'s retrospective the checks and the commits of the build that went back', (t) => {
  const dir = sentBackLanded(t, { built: true });
  const [one] = seen(dir, 1).evidence.stories;
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-1').record.result, '');
  assert.deepEqual(one.acceptance.lines, [{ line: 'a', ruling: 'fail', showed: 'it broke' }]);
  assert.equal(one.commits, 1);
});

test('no --id, an --id that is no sprint number, a sprint with no record and a project off the agile path each answer ok:false', (t) => {
  const w = world(t);
  const missing = agileCli(w.dir, 'sprint', 'retro');
  assert.deepEqual([missing.ok, missing.reason], [false, 'missing-flag']);
  assert.equal(retro(w.dir, 'one').ok, false);
  assert.equal(retro(w.dir, 0).ok, false);
  assert.equal(retro(w.dir, 9).ok, false);
  const off = answerSetup(join(scratch('cad-retro-off-', t), '.planning'));
  const got = retro(off, 1);
  assert.deepEqual([got.ok, got.reason], [false, 'not-agile']);
  assert.equal(existsSync(agileDir(off)), false);
});

// --- the run record's dispatch figures: made through the two calls build.md's build makes for an executor, never a hand-written line ---

const ROUTE = join(dirname(PLANNING), 'route.mjs');
const call = (w, script, ...args) => JSON.parse(spawnSync('node', [script, ...args], { cwd: w.root, encoding: 'utf8', env: agileEnv(w.dir) }).stdout);
const SPRINT_2 = '.planning/agile/sprints/2/sprint.json';
const STORY_1 = '.planning/agile/stories/ST-1.json';
/** One executor dispatch for ST-1 of the sprint file given, opened by the router's resolve and closed with the tokens given (none when `tokens` is null). */
function dispatched(w, sprint, tokens) {
  const opened = call(w, ROUTE, 'resolve', '--role', 'cad-executor', '--sprint', sprint, '--story', STORY_1, '--bracket-read', 'CLAUDE.md');
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const closed = call(w, PLANNING, 'trace', 'close', '--sprint', sprint, '--story', STORY_1, '--role', 'cad-executor', ...(tokens === null ? [] : ['--tokens', String(tokens)]));
  assert.equal(closed.ok, true, JSON.stringify(closed));
}
/** A second sprint's file, which a dispatch can be filed under. */
function secondSprint(w) {
  mkdirSync(dirname(join(w.root, SPRINT_2)), { recursive: true });
  writeFileSync(join(w.root, SPRINT_2), '{}\n');
}
const traceFile = (w) => join(w.dir, 'records', 'trace.jsonl');

test('an executor dispatch made through resolve and trace close shows its role with 1 dispatch and 1200 tokens, and a dispatch under another sprint\'s file is not counted', (t) => {
  const w = world(t);
  secondSprint(w);
  dispatched(w, SPRINT, 1200);
  dispatched(w, SPRINT_2, 800);
  const run = seen(w.dir, 1).evidence.run_record;
  assert.deepEqual(run, { present: true, capped: false, rotated: false, cut: false, roles: { 'cad-executor': { dispatches: 1, tokens: 1200 } } });
});

test('a close that carries no --tokens shows the dispatch with its tokens unrecorded and no token figure', (t) => {
  const w = world(t);
  dispatched(w, SPRINT, null);
  const row = seen(w.dir, 1).evidence.run_record.roles['cad-executor'];
  assert.deepEqual(row, { dispatches: 1, unrecorded: 1 });
});

test('with no run record file the Evidence says the record is absent and holds no role row and no figure', (t) => {
  const w = world(t);
  assert.equal(existsSync(traceFile(w)), false);
  const run = seen(w.dir, 1).evidence.run_record;
  assert.deepEqual(run, { present: false, capped: false, rotated: false, cut: false, roles: {} });
});

test('a cycle boundary after the sprint\'s dispatch says the record was cut and the dispatch before it is not shown as a figure', (t) => {
  const w = world(t);
  dispatched(w, SPRINT, 1200);
  // the writer milestone close and a new phase's entry use for the marker
  assert.ok(appendEvent(w.dir, { family: 'lifecycle', event: CYCLE }).written);
  const run = seen(w.dir, 1).evidence.run_record;
  assert.deepEqual([run.present, run.cut, run.roles], [true, true, {}]);
});

test('a record holding a rotation marker reads as rotated, and one at the size bound as capped', (t) => {
  const w = world(t);
  dispatched(w, SPRINT, 1200);
  appendFileSync(traceFile(w), `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', family: 'lifecycle', event: ROTATION_EVENT })}\n`);
  let run = seen(w.dir, 1).evidence.run_record;
  assert.deepEqual([run.rotated, run.capped, run.cut, run.roles['cad-executor'].dispatches], [true, false, false, 1]);
  appendFileSync(traceFile(w), `${' '.repeat(MAX_TRACE_BYTES)}\n`);
  run = seen(w.dir, 1).evidence.run_record;
  assert.deepEqual([run.capped, run.roles['cad-executor'].dispatches], [true, 1]);
});

// --- sprint retro-write (D-18): retro.json and one backlog item for each Change next line, in one journaled write ---

const write = (dir, id, body) => agileCli(dir, 'sprint', 'retro-write', '--id', String(id), '--payload', payloadFile(dir, body));
const LINES = ['review the plan before the build starts', 'split a story that holds three files'];
const WORDS = { went_well: ['the landing was clean'], do_better: ['stories ran long'], change_next: LINES.map((line) => ({ line })) };
const bytes = (file) => readFileSync(file, 'utf8');
const sprintFolder = (dir) => dirname(sprintRetroFile(agileDir(dir), 1));

/**
 * A project in a repository holding sprint 1 of ST-1, done, in review and accepted, its branch carrying one commit the release branch doesn't hold. With `merge` the branch is merged back,
 * which finishes the review.
 */
function acceptedSprint(t, merge) {
  const root = scratch('cad-retro-acc-', t);
  const dir = answerSetup(join(root, '.planning'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'A');
  git(root, 'config', 'user.email', 'a@b.c');
  assert.equal(agileCli(dir, 'start').ok, true);
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  assert.equal(agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name: 'only', done_when: ['it works'] })).ok, true);
  const cut = agileCli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payloadFile(dir, { stories: [{ delivers: 'only', acceptance: ['only works'], files: ['only.mjs'], size: 'S', builds_on: [] }] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  move(dir, 'story', 'ST-1', 'ready');
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  move(dir, 'sprint', 1, 'building');
  finish(dir, 'ST-1');
  move(dir, 'sprint', 1, 'in-review');
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  writeFileSync(join(root, 'b.txt'), 'b\n');
  git(root, 'add', 'b.txt');
  git(root, 'commit', '-q', '-m', 'sprint work');
  git(root, 'switch', '-q', 'release/5.0');
  if (merge) assert.equal(agileCli(dir, 'sprint', 'merge-back', '--id', '1').merged, true);
  return dir;
}

test('a write on an accepted sprint whose review finished stores the Evidence the read answered, and each Change next line becomes an item at the bottom of the backlog in the payload\'s order', (t) => {
  const dir = acceptedSprint(t, true);
  const had = retro(dir, 1);
  assert.equal(had.written, false, JSON.stringify(had));
  const folder = readdirSync(sprintFolder(dir));
  const order = agileCli(dir, 'backlog', 'show').record.map((e) => e.id);
  const got = write(dir, 1, WORDS);
  assert.equal(got.ok, true, JSON.stringify(got));
  const stored = JSON.parse(bytes(sprintRetroFile(agileDir(dir), 1)));
  assert.deepEqual(stored.evidence, had.evidence);
  assert.deepEqual([stored.sprint, stored.went_well, stored.do_better], [1, WORDS.went_well, WORDS.do_better]);
  const shown = agileCli(dir, 'backlog', 'show').record;
  const made = shown.slice(order.length);
  assert.deepEqual(shown.slice(0, order.length).map((e) => e.id), order);
  assert.deepEqual(made.map((e) => [e.record.name, e.record.epic, e.record.done_when]), LINES.map((line) => [line, '', []]));
  assert.deepEqual(stored.change_next, LINES.map((line, i) => ({ line, item: made[i].id })));
  assert.deepEqual(got.items.map((i) => i.id), made.map((e) => e.id));
  assert.deepEqual(readdirSync(sprintFolder(dir)).sort(), [...folder, 'retro.json'].sort());
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.status, 'in-review');
});

test('a payload holding evidence is refused and nothing is written, and a second write is refused and leaves both files as they were', (t) => {
  const dir = acceptedSprint(t, true);
  const backlog = bytes(backlogFile(agileDir(dir)));
  const evidence = write(dir, 1, { ...WORDS, evidence: {} });
  assert.equal(evidence.ok, false);
  assert.match(evidence.detail, /evidence/i);
  assert.equal(existsSync(sprintRetroFile(agileDir(dir), 1)), false);
  assert.equal(bytes(backlogFile(agileDir(dir))), backlog);
  assert.equal(write(dir, 1, WORDS).ok, true);
  const [retroBytes, backlogBytes] = [bytes(sprintRetroFile(agileDir(dir), 1)), bytes(backlogFile(agileDir(dir)))];
  const again = write(dir, 1, { ...WORDS, change_next: [{ line: 'something else' }] });
  assert.deepEqual([again.ok, again.reason], [false, 'already-written']);
  assert.equal(bytes(sprintRetroFile(agileDir(dir), 1)), retroBytes);
  assert.equal(bytes(backlogFile(agileDir(dir))), backlogBytes);
});

test('a write a stop interrupted is finished by the next locked call: both files land, each line is one item, and a write after it is refused', (t) => {
  const dir = acceptedSprint(t, true);
  const agile = agileDir(dir);
  const [before, retroFile, backlog] = [bytes(backlogFile(agile)), sprintRetroFile(agile, 1), backlogFile(agile)];
  assert.equal(write(dir, 1, WORDS).ok, true);
  const journal = { writes: [retroFile, backlog].map((file) => ({ path: file.slice(agile.length + 1), text: bytes(file) })) };
  const [retroBytes, backlogBytes] = [bytes(retroFile), bytes(backlog)];
  rmSync(retroFile);
  writeFileSync(backlog, before);
  writeFileSync(pendingFile(agile), JSON.stringify(journal));
  const shown = agileCli(dir, 'backlog', 'show');
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(existsSync(pendingFile(agile)), false);
  assert.deepEqual([bytes(retroFile), bytes(backlog)], [retroBytes, backlogBytes]);
  for (const line of LINES) assert.equal(shown.record.filter((e) => e.record.name === line).length, 1);
  assert.equal(write(dir, 1, WORDS).ok, false);
});

test('a payload with an empty change_next is written and adds no item', (t) => {
  const dir = acceptedSprint(t, true);
  const backlog = bytes(backlogFile(agileDir(dir)));
  const got = write(dir, 1, { ...WORDS, change_next: [] });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.items, JSON.parse(bytes(sprintRetroFile(agileDir(dir), 1))).change_next], [[], []]);
  assert.equal(bytes(backlogFile(agileDir(dir))), backlog);
});

test('a building sprint and an accepted one whose branch is not merged are refused with nothing written, and a sent-back sprint whose landing finished takes the write', (t) => {
  const building = world(t);
  move(building.dir, 'sprint', 1, 'building');
  const open = fileTree(agileDir(building.dir));
  const early = write(building.dir, 1, WORDS);
  assert.deepEqual([early.ok, early.reason], [false, 'review-not-finished']);
  assert.deepEqual(fileTree(agileDir(building.dir)), open);
  const dir = acceptedSprint(t, false);
  const waiting = fileTree(agileDir(dir));
  const unmerged = write(dir, 1, WORDS);
  assert.deepEqual([unmerged.ok, unmerged.reason], [false, 'review-not-finished']);
  assert.match(unmerged.detail, /accepted-not-merged/);
  assert.deepEqual(fileTree(agileDir(dir)), waiting);
  const landed = sentBackLanded(t);
  const sent = write(landed, 1, WORDS);
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual(JSON.parse(bytes(sprintRetroFile(agileDir(landed), 1))).evidence.sent_back, { went_back: ['ST-1'], held: ['ST-1'] });
});

test('with the agile lock held the write answers agile-locked and writes nothing, and a missing flag, a payload that is not JSON, an unknown key and an empty line each answer ok:false', (t) => {
  const dir = acceptedSprint(t, true);
  const before = fileTree(agileDir(dir));
  writeFileSync(join(agileDir(dir), 'agile.lock'), '');
  const locked = write(dir, 1, WORDS);
  rmSync(join(agileDir(dir), 'agile.lock'));
  assert.deepEqual([locked.ok, locked.reason], [false, 'agile-locked'], JSON.stringify(locked));
  assert.deepEqual(agileCli(dir, 'sprint', 'retro-write', '--payload', payloadFile(dir, WORDS)).reason, 'missing-flag');
  assert.deepEqual(agileCli(dir, 'sprint', 'retro-write', '--id', '1').reason, 'missing-flag');
  const notJson = join(dirname(dir), 'not-json.txt');
  writeFileSync(notJson, 'not json');
  assert.equal(agileCli(dir, 'sprint', 'retro-write', '--id', '1', '--payload', notJson).ok, false);
  assert.equal(write(dir, 1, { ...WORDS, extra: [] }).ok, false);
  assert.equal(write(dir, 1, { ...WORDS, change_next: [{ line: '  ' }] }).ok, false);
  assert.equal(write(dir, 1, { ...WORDS, change_next: [{ line: 'a', epic: 'E-01' }] }).ok, false);
  assert.equal(write(dir, 'one', WORDS).ok, false);
  assert.equal(write(dir, 9, WORDS).ok, false);
  assert.deepEqual(fileTree(agileDir(dir)), before);
});

// --- a written retrospective is answered from its stored copy (D-07, D-10) ---

test('once written, the read answers the stored record and renders it under the four headings, the Evidence included, and writes no markdown copy', (t) => {
  const dir = acceptedSprint(t, true);
  assert.equal(write(dir, 1, WORDS).ok, true);
  const file = sprintRetroFile(agileDir(dir), 1);
  const got = seen(dir, 1);
  assert.equal(got.written, true, JSON.stringify(got));
  assert.deepEqual(got.record, JSON.parse(bytes(file)));
  const heads = ['Evidence', 'What went well', 'What could we do better', 'Change next'].map((h) => got.text.indexOf(`## ${h}\n`));
  assert.ok(heads.every((at) => at >= 0) && heads.every((at, i) => i === 0 || at > heads[i - 1]), `headings out of order: ${heads}`);
  const change = got.text.slice(heads[3]);
  for (const [i, line] of LINES.entries()) assert.match(change, new RegExp(`${line} \\(${got.record.change_next[i].item}\\)`));
  assert.match(got.text, /ST-1 \(done\)/);
  assert.deepEqual(readdirSync(sprintFolder(dir)).filter((f) => f.endsWith('.md')), []);
});

test('the Evidence shown is the stored copy: with the run record removed after the write the read\'s Evidence still equals the stored one', (t) => {
  const dir = acceptedSprint(t, true);
  const w = { dir, root: dirname(dir) };
  dispatched(w, SPRINT, 1200);
  assert.equal(write(dir, 1, WORDS).ok, true);
  const stored = JSON.parse(bytes(sprintRetroFile(agileDir(dir), 1))).evidence;
  assert.deepEqual(stored.run_record.roles, { 'cad-executor': { dispatches: 1, tokens: 1200 } });
  rmSync(traceFile(w));
  assert.deepEqual(seen(dir, 1).record.evidence, stored);
});

test('a retro.json that is not a retrospective of the sprint is refused naming the file, never answered as no file', (t) => {
  const dir = acceptedSprint(t, true);
  const file = sprintRetroFile(agileDir(dir), 1);
  writeFileSync(file, '{}\n');
  const got = seen(dir, 1);
  assert.deepEqual([got.ok, got.written], [false, undefined]);
  assert.ok(got.detail.includes(file), got.detail);
  writeFileSync(file, '{ not json');
  assert.ok(seen(dir, 1).detail.includes(file));
});

test('a retro.json whose Evidence lacks what the rendering reads is refused naming the file, not thrown on', (t) => {
  const dir = acceptedSprint(t, true);
  const file = sprintRetroFile(agileDir(dir), 1);
  writeFileSync(file, JSON.stringify({ sprint: 1, evidence: { sprint: 1, stories: [] }, went_well: [], do_better: [], change_next: [] }));
  const got = seen(dir, 1);
  assert.deepEqual([got.ok, got.reason], [false, 'invalid-record']);
  assert.ok(got.detail.includes(file), got.detail);
});
