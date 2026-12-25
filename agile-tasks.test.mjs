// Zero-dep tests for a /cad-task run on an agile project: where its record, review and rulings land, and who reads them back.
// Run: node --test tests/agile-tasks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { markAgile, statePath } from '../cadence-core/bin/lib/project-state.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const call = (cwd, script, args, env = {}) => {
  const r = spawnSync('node', [join(BIN, script), ...args], { cwd, encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(cwd, 'no-global.json'), ...env } });
  return JSON.parse(r.stdout);
};
const planning = (cwd, ...args) => call(cwd, 'planning.mjs', args);
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();

const TASK = readFileSync(join(BIN, '..', 'workflows', 'task.md'), 'utf8');
const flat = (text) => text.replace(/\s+/g, ' ');
/** One of task.md's steps, by its name. */
const taskStep = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(TASK);
  assert.ok(m, `task.md has no step ${name}`);
  return m[1];
};

/** An agile project with its folder and one task commit, with the task's folder made as `--plan` makes it. */
function taskRun(t) {
  const root = scratch('cad-agile-tasks-', t);
  git(root, 'init', '-q', '-b', 'work');
  const dir = answerSetup(join(root, '.planning'));
  assert.equal(markAgile(dir).ok, true);
  mkdirSync(agileDir(dir));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  const base = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'ladder.txt'), 'a ladder\n');
  git(root, 'add', 'ladder.txt');
  git(root, 'commit', '-q', '-m', 'feat: lend a ladder');
  return { root, dir, base, head: git(root, 'rev-parse', 'HEAD'), top: readdirSync(dir).sort() };
}

const record = (root, base, slug = 'lend-ladder') =>
  planning(root, 'task-record', '--slug', slug, '--base', base, '--head', 'HEAD', '--text', 'Members can borrow a stepladder.');

const file = (root, name, value) => {
  writeFileSync(join(root, name), JSON.stringify(value));
  return join(root, name);
};

test('a task\'s record lands in the release\'s folder, recall and why find it there, and the top of .planning gains nothing', (t) => {
  const { root, dir, base, head, top } = taskRun(t);
  const marker = readFileSync(statePath(dir), 'utf8');
  const r = record(root, base);
  assert.deepEqual([r.ok, r.written, r.record, r.commits], [true, true, join('.planning', 'agile', 'tasks', 'lend-ladder', 'RECORD.md'), 1], JSON.stringify(r));
  const bytes = readFileSync(join(root, r.record), 'utf8');
  assert.ok(bytes.includes(head));
  assert.equal(record(root, base).ok, true);
  assert.equal(readFileSync(join(root, r.record), 'utf8'), bytes);

  const found = planning(root, 'recall', 'stepladder');
  assert.deepEqual(found.results.map((h) => h.source), ['agile/tasks/lend-ladder/RECORD.md']);
  const why = call(root, 'why.mjs', ['ladder.txt']);
  assert.deepEqual([why.entries[0].join.state, why.entries[0].join.slug, why.entries[0].join.label], ['resolved', 'lend-ladder', 'agile/tasks/lend-ladder']);
  assert.deepEqual(readdirSync(dir).sort(), top);
  assert.equal(readFileSync(statePath(dir), 'utf8'), marker);
});

test('a task\'s review and rulings land beside its plan, and a receipt is counted against the rulings there', (t) => {
  const { root, dir, base, head, top } = taskRun(t);
  const fire = ['--phase', '0', '--task', 'lend-ladder', '--trigger', 'risk_surface', '--discriminator', `${base.slice(0, 7)}-${head.slice(0, 7)}`,
    '--base', base, '--head', head];
  const rulings = file(root, 'rulings.json', { voices: [{ voice: 'claude-subagent', model: 'opus', returned: { findings: [
    { file: 'ladder.txt', line: 1, severity: 'low', claim: 'the ladder has no id', failure_scenario: 'two ladders read the same' }] },
  rulings: [{ finding: 0, ruling: 'survived', claim: 'the ladder has no id', failure_scenario: 'two ladders read the same' }] }] });
  const review = file(root, 'review.json', { raised: 1, survivors: [{ file: 'ladder.txt', line: 1, severity: 'low', voices: ['opus'],
    what_breaks: 'Two ladders read the same.', why_care: 'A wrong loan.', what_triggers: 'A second ladder.', what_proves: 'Add one.',
    what_uncertain: 'Nothing.', recommendation: 'Number it.' }] });
  // A review must refuse an unreserved task folder.
  for (const [cmd, payload] of [['adjudication', rulings], ['review-file', review]]) {
    const r = planning(root, cmd, ...fire, '--payload', payload);
    assert.deepEqual([r.ok, r.reason], [false, 'no-task-dir'], JSON.stringify(r));
    assert.match(r.detail, /agile\/tasks\/lend-ladder\//);
  }
  for (const [name, args] of [['no task', []], ['a bad one', ['--task', 'a/b']]]) {
    const r = planning(root, 'adjudication', '--phase', '0', ...args, ...fire.slice(4), '--payload', rulings);
    assert.deepEqual([r.ok, /\.planning\/agile\/tasks\/<slug>\//.test(`${r.detail} ${r.hint}`)], [false, true], `${name}: ${JSON.stringify(r)}`);
  }
  const start = planning(root, 'task-record', '--start', 'task', '--slug', 'lend-ladder');
  assert.equal(start.path, join('.planning', 'agile', 'tasks', 'lend-ladder'));
  const ruled = planning(root, 'adjudication', ...fire, '--payload', rulings);
  assert.equal(ruled.ok, true, JSON.stringify(ruled));
  const reviewed = planning(root, 'review-file', ...fire, '--payload', review);
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  for (const path of [ruled.record, reviewed.review]) {
    assert.ok(path.split(/[/\\]/).join('/').startsWith('agile/tasks/lend-ladder/'), path);
    assert.ok(existsSync(join(dir, path)), path);
  }
  const receipt = (survivors) => planning(root, 'trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'gate_pass',
    '--trigger', 'risk_surface', '--base', base, '--sha', head, '--survivors', survivors, '--downgraded', '0', '--refuted', '0');
  const wrong = receipt('9');
  assert.deepEqual([wrong.ok, wrong.reason], [false, 'count-disagreement'], JSON.stringify(wrong));
  assert.match(wrong.detail, /agile\/tasks\/lend-ladder\//);
  assert.equal(receipt('1').ok, true);
  assert.deepEqual(readdirSync(dir).sort(), top);
});

test('an on-demand review opens no run on an agile project', () => {
  for (const path of [['cadence-core', 'workflows', 'decision-review.md'], ['cadence-core', 'workflows', 'minimalism-review.md'], ['skills', 'cad-plan-review', 'SKILL.md']]) {
    assert.equal(readFileSync(join(HERE, '..', ...path), 'utf8').includes('phase_start'), false, path.at(-1));
  }
});

test('debug approves and checks the fix before committing, then reviews the committed range under the session slug', () => {
  const debug = readFileSync(join(BIN, '..', 'workflows', 'debug.md'), 'utf8');
  assert.match(debug, /task-record --start debug --slug <name>[^]*Status: diagnosed[^]*end[^]*ask before applying[^]*git-guard\.md/);
  assert.match(debug, /workflow\.test_command[^]*undo exactly[^]*Commit it[^]*--repo <dir>[^]*risk-check run --phase 0 --base <before> --head <after>[^]*this slug[^]*Status: resolved/);
  assert.doesNotMatch(debug, /--staged|git push/);
  const gate = readFileSync(join(BIN, '..', 'references', 'triage-gate.md'), 'utf8');
  assert.match(gate, /rearm-count <whose> --trigger <trigger> --base <base> --sha <head> \[--repo <dir>\]/);
});

test('a debug session\'s committed fix is reviewed under its slug, and its receipt is counted there', (t) => {
  const { root, dir } = taskRun(t);
  const session = planning(root, 'task-record', '--start', 'debug', '--slug', 'login-fails');
  assert.equal(session.path, join('.planning', 'agile', 'debug', 'login-fails.md'));
  writeFileSync(join(root, 'login.mjs'), 'export function login(password) { return password === process.env.SECRET; }\n');
  git(root, 'add', 'login.mjs');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'commit', '-q', '-m', 'fix login');
  const head = git(root, 'rev-parse', 'HEAD');
  const checked = planning(root, 'risk-check', 'run', '--phase', '0', '--base', base, '--head', head);
  assert.ok(checked.matches.length > 0, JSON.stringify(checked));
  const range = `${base.slice(0, 16)}-${head.slice(0, 16)}`;
  mkdirSync(join(dir, 'agile', 'tasks', 'login-fails'), { recursive: true });
  const fire = ['--phase', '0', '--task', 'login-fails', '--trigger', 'risk_surface', '--discriminator', range, '--base', base, '--head', head];
  const rulings = file(root, 'rulings.json', { voices: [{ voice: 'claude-subagent', model: 'opus', returned: { findings: [
    { file: 'login.mjs', line: 1, severity: 'low', claim: 'plain compare', failure_scenario: 'a timing guess' }] },
  rulings: [{ finding: 0, ruling: 'survived', claim: 'plain compare', failure_scenario: 'a timing guess' }] }] });
  const ruled = planning(root, 'adjudication', ...fire, '--payload', rulings);
  assert.equal(ruled.record.split(/[/\\]/).join('/'), `agile/tasks/login-fails/ADJUDICATION-risk_surface-${range}.json`, JSON.stringify(ruled));
  const receipt = (survivors) => planning(root, 'trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'gate_pass',
    '--trigger', 'risk_surface', '--base', base, '--sha', head, '--survivors', survivors, '--downgraded', '0', '--refuted', '0');
  assert.equal(receipt('9').reason, 'count-disagreement');
  assert.equal(receipt('1').ok, true);
});

/** A `gh` that says the repository is public and creates whatever it's asked to. */
function fakeForge(root) {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), ['#!/bin/sh', 'echo "$*" | tr "\\n" " " >> "$CAD_LOG"', 'case "$2" in',
    'list) echo "[]" ;;', 'view) echo \'{"visibility":"PUBLIC"}\' ;;', 'create) echo "https://tracker.test/octo/toolshed/issues/1" ;;', 'esac', 'exit 0'].join('\n'));
  chmodSync(join(bin, 'gh'), 0o755);
  const log = join(root, 'gh.log');
  writeFileSync(log, '');
  return { env: { PATH: `${bin}${delimiter}${process.env.PATH}`, CAD_LOG: log, CADENCE_GLOBAL_CONFIG: join(root, 'no-global.json') }, log };
}

const finding = (claim) => ({ file: 'ladder.txt', line: 1, severity: 'low', claim, failure_scenario: `what breaks: ${claim}` });
const NO = finding('the ladder has no id');
const YES = finding('the ladder is not listed');

test('a finding said no to lands in declined.md and one filed in filed.md, and neither is asked about or filed again', (t) => {
  const { root, dir, top } = taskRun(t);
  const { env, log } = fakeForge(root);
  const filing = (sub, payload) => call(root, 'issue-filing.mjs', [sub, '--payload', payload], env);
  const answers = file(root, 'answers.json', { entries: [{ finding: NO, disposition: 'decline' }, { finding: YES, disposition: 'accept' }] });
  const raised = file(root, 'raised.json', { voices: [{ voice: 'claude-subagent', model: 'opus', returned: { findings: [NO] },
    rulings: [{ finding: 0, ruling: 'survived', claim: NO.claim, failure_scenario: NO.failure_scenario }] }] });
  assert.equal(filing('unfixed', raised).findings.length, 1);
  const r = filing('file', answers);
  assert.deepEqual([r.ok, r.declined, r.accepted], [true, 1, 1], JSON.stringify(r));

  const text = (name) => readFileSync(join(dir, 'agile', name), 'utf8');
  assert.ok(text('declined.md').includes(NO.claim) && !text('declined.md').includes(YES.claim));
  assert.ok(text('filed.md').includes(YES.claim) && !text('filed.md').includes(NO.claim));
  assert.doesNotMatch(text('declined.md') + text('filed.md'), /CAPTURE\.md|ARCHIVE\.md|FILED\.md|DECLINED\.md/);
  const again = filing('unfixed', raised);
  assert.deepEqual([again.findings, again.already_declined], [[], 1]);
  const creates = () => readFileSync(log, 'utf8').split('issue create').length - 1;
  assert.equal(creates(), 1);
  assert.deepEqual(planning(root, 'recall', 'listed').results.map((h) => h.source), ['agile/filed.md']);
  assert.deepEqual(planning(root, 'recall', 'id').results, []);
  assert.deepEqual(readdirSync(dir).sort(), top);
  for (const name of ['DECLINED.md', 'FILED.md']) assert.equal(existsSync(join(dir, 'records', name)), false, name);
});

test('capture requires a queue file, recall finds backlog items, and --cadence writes its queue', (t) => {
  const { root, dir, top } = taskRun(t);
  const capture = (...args) => planning(root, 'capture', ...args);
  for (const kind of ['todo', 'seed', 'note']) {
    const r = capture('--kind', kind, '--text', 'x');
    assert.deepEqual([r.ok, r.reason, /\/cad-backlog add/.test(r.hint)], [false, 'bad-args', true], JSON.stringify(r));
  }
  assert.equal(existsSync(join(dir, 'agile', 'backlog.md')), false);
  assert.deepEqual(readdirSync(dir).sort(), top);
  const add = (name, done_when) => {
    const payload = file(root, `${name.length}.json`, { name, done_when });
    const r = call(root, 'agile.mjs', ['backlog', 'add', '--payload', payload]);
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  add('weigh the marquee poles', []);
  add('lend a tent', ['the marquee stands']);
  const found = planning(root, 'recall', 'marquee').results;
  assert.deepEqual([found.length, new Set(found.map((h) => h.source))], [2, new Set(['agile/backlog.json'])]);
  // the --cadence queue is nobody's project
  const queue = join(root, 'queue', 'CAPTURE.md');
  assert.equal(capture('--kind', 'note', '--text', 'a Cadence note', '--file', queue).ok, true);
  assert.ok(existsSync(queue));
  assert.deepEqual(readdirSync(dir).sort(), top);
});

test('a marked project with no agile folder refuses task records and issue filing', (t) => {
  const { root, dir, base } = taskRun(t);
  rmSync(join(dir, 'agile'), { recursive: true });
  const top = readdirSync(dir).sort();
  const r = record(root, base);
  assert.deepEqual([r.ok, r.written], [true, false], JSON.stringify(r));
  assert.match(r.reason, /the agile folder isn't there/);
  const { env, log } = fakeForge(root);
  const answers = file(root, 'answers.json', { entries: [{ finding: YES, disposition: 'accept' }] });
  for (const sub of ['file', 'unfixed']) {
    const refused = call(root, 'issue-filing.mjs', [sub, '--payload', answers], env);
    assert.deepEqual([refused.ok, refused.reason], [false, 'no-release'], JSON.stringify(refused));
  }
  assert.equal(readFileSync(log, 'utf8'), '', 'the tracker was asked for something');
  assert.deepEqual(readdirSync(dir).sort(), top);
});

test('a linked release folder or tasks folder is written through by nothing', (t) => {
  for (const build of [
    (dir, outside) => { rmSync(join(dir, 'agile'), { recursive: true }); symlinkSync(outside, join(dir, 'agile')); },
    (dir, outside) => { symlinkSync(outside, join(dir, 'agile', 'tasks')); },
  ]) {
    const { root, dir, base } = taskRun(t);
    const outside = scratch('cad-agile-outside-', t);
    build(dir, outside);
    const r = record(root, base);
    assert.equal(r.written, false, JSON.stringify(r));
    assert.equal(existsSync(join(outside, 'lend-ladder', 'RECORD.md')), false);
    assert.equal(existsSync(join(outside, 'tasks', 'lend-ladder', 'RECORD.md')), false);
    assert.equal(planning(root, 'recall', 'stepladder').total, 0);
  }
});

test('a bare planning folder stores tasks directly and a marker alone identifies an agile project', (t) => {
  const root = scratch('cad-agile-bare-', t);
  git(root, 'init', '-q');
  git(root, 'commit', '--allow-empty', '-q', '-m', 'root');
  const base = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'a');
  mkdirSync(join(root, '.planning'));
  assert.equal(record(root, base, 'fix-typo').record, join('.planning', 'tasks', 'fix-typo', 'RECORD.md'));
  const half = scratch('cad-agile-half-', t);
  mkdirSync(join(half, '.planning'));
  assert.equal(markAgile(join(half, '.planning')).ok, true);
  assert.equal(planning(half, 'recall', 'anything').total, 0);
});

test('the urgent fix starts on its own branch and is reviewed before recording and merging', () => {
  const start = flat(taskStep('start'));
  assert.match(start, /task-record --start task --slug <name>/);
  assert.match(start, /git branch --show-current[^]*agile\.mjs" fix-branch --slug <slug>/);
  assert.match(start, /fix-branch[^]*ok:false[^]*detail[^]*hint[^]*end[^]*git switch --no-overwrite-ignore '<branch>'[^]*end if git refuses[^]*git-guard\.md/);
  assert.match(start, /\/cad-backlog add/);
  assert.doesNotMatch(start, /release-branch|- header:/);
  assert.match(TASK, /fix-branch[^]*header: "Still red"[^]*risk-check run --phase 0 --base <start> --head <HEAD>[^]*--repo <dir>[^]*task-record --slug <slug> --base <start> --head HEAD --text-file <that file>[^]*git merge --no-ff/);
});

test('a declined or failed merge still leads to pull-in and a return to the starting branch', () => {
  const ship = flat(taskStep('ship'));
  assert.match(ship, /done and has commits[^]*git switch --no-overwrite-ignore '<main>'[^]*git merge --no-ff/);
  assert.match(ship, /refuses the switch[^]*user says no[^]*git diff --name-only --diff-filter=U[^]*git merge --abort[^]*whether or not[^]*agile\.mjs" release-branch/);
  assert.match(ship, /release-version-unanswered[^]*part 3[^]*git switch --no-overwrite-ignore '<its branch>'[^]*agile\.mjs" pull-in[^]*git switch --no-overwrite-ignore '<branch>'/);
  assert.doesNotMatch(TASK, /git push/);
});

test('every automated task switch preserves ignored local files', () => {
  const switches = [...TASK.matchAll(/`git switch ([^`]+)`/g)].map(m => m[1]);
  assert.equal(switches.filter(args => args === "'<the release branch>'").length, 1);
  const automated = switches.filter(args => args !== "'<the release branch>'");
  assert.ok(automated.length >= 4);
  for (const args of automated) assert.match(args, /--no-overwrite-ignore\b/);
});

test('a pull-in collision gives the user a choice and reviews only a completed agent merge', () => {
  const ship = flat(taskStep('ship'));
  assert.equal(ship.match(/- header:/g).length, 1);
  assert.doesNotMatch(ship, /recommended/i);
  assert.match(ship, /collision[^]*`files`[^]*"An agent -[^]*"I will -[^]*note HEAD[^]*<path>\/PLAN-2\.md[^]*cad-executor[^]*reports\/plan-2\.md/);
  assert.match(ship, /git rev-parse -q --verify MERGE_HEAD[^]*git merge --abort[^]*Otherwise[^]*risk step[^]*git switch '<the release branch>'[^]*git merge '<main>'/);
  assert.match(flat(taskStep('risk')), /executor does when it did the work[^]*triage-gate\.md/);
  assert.match(taskStep('work'), /--role cad-executor[^]*Cut off[^]*send it again[^]*checkpoint[^]*send it again/);
});
