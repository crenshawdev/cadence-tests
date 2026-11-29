// Zero-dep tests for a review fire's record and its queue member on the agile path: a sprint and a story stand where it takes a phase and a plan.
// Run: node --test tests/agile-story-fires.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, ensureRoadmap, scratch } from './planning.test.mjs';
import { adjPayload, adjPayloadFile } from './planning-adjudication.test.mjs';
import { agileDir, storyRecordsDir, storyRecordsDirs } from '../cadence-core/bin/lib/agile-paths.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { readQueue } from '../cadence-core/bin/planning/core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const planning = (cwd, ...args) => {
  const r = spawnSync('node', [join(BIN, 'planning.mjs'), ...args], { cwd, encoding: 'utf8' });
  return JSON.parse(r.stdout);
};
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();

const SPRINT = '.planning/agile/sprint-1.md';
const SPRINT_REL = 'agile/sprint-1.md';
const STORY1 = '.planning/agile/epics/E-01/E-01-1.md';
const STORY2 = '.planning/agile/epics/E-01/E-01-2.md';
const HOME1 = 'agile/epics/E-01/E-01-1.md.records';
const HOME2 = 'agile/epics/E-01/E-01-2.md.records';

/** An agile project with a sprint and two stories, and a repository of two commits; `agile` false makes it an old-path one. */
function project(t, agile = true) {
  const root = scratch('cad-story-fires-', t);
  git(root, 'init', '-q', '-b', 'work');
  const dir = answerSetup(join(root, '.planning'));
  if (agile) {
    assert.equal(markAgile(dir).ok, true);
    mkdirSync(join(agileDir(dir), 'epics', 'E-01'), { recursive: true });
    writeFileSync(join(agileDir(dir), 'sprint-1.md'), '# Sprint\n');
    writeFileSync(join(agileDir(dir), 'epics', 'E-01', 'E-01-1.md'), '# Story\n');
    writeFileSync(join(agileDir(dir), 'epics', 'E-01', 'E-01-2.md'), '# Story\n');
  }
  writeFileSync(join(root, 'src.js'), 'let x = 1;\n');
  git(root, 'add', 'src.js');
  git(root, 'commit', '-q', '-m', 'base');
  const base = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'src.js'), 'let x = 2;\n');
  git(root, 'add', 'src.js');
  git(root, 'commit', '-q', '-m', 'head');
  return { root, dir, base, head: git(root, 'rev-parse', 'HEAD') };
}

const queuePayload = (root) => {
  const file = join(root, 'queue.json');
  writeFileSync(file, JSON.stringify({ findings: [{ file: 'src.js', line: 1, severity: 'high', claim: 'x is reassigned', failure_scenario: 'a reader sees 1' }] }));
  return file;
};

/** The two fires' shared flags for one story. */
const fire = (p, story, payload) => ['--sprint', SPRINT, '--story', story, '--trigger', 'risk_surface', '--discriminator', 'rs-1',
  '--base', p.base, '--head', p.head, '--payload', payload];

test("a story's deferred record lands in its records folder, the list names it, and an adjudication beside it clears it", (t) => {
  const p = project(t);
  const rec = planning(p.root, 'deferred', 'record', ...fire(p, STORY1, queuePayload(p.root)));
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.equal(rec.record, `${HOME1}/DEFERRED-risk_surface-rs-1.json`);
  assert.equal(JSON.parse(readFileSync(join(p.dir, rec.record), 'utf8')).phase, SPRINT_REL);
  // a story's fire is no task's: nothing went to the tasks folder
  assert.equal(existsSync(join(p.dir, 'agile', 'tasks')), false);

  const listed = planning(p.root, 'deferred', 'list');
  assert.deepEqual([listed.ok, listed.members.map((m) => m.path)], [true, [rec.record]], JSON.stringify(listed));
  // the sprint a member names is what a caller narrows by
  assert.deepEqual(readQueue(p.dir, SPRINT_REL).members.map((m) => m.path), [rec.record]);
  assert.deepEqual(readQueue(p.dir, 'agile/other.md').members, []);

  const adj = planning(p.root, 'adjudication', ...fire(p, STORY1, adjPayloadFile(p.root, adjPayload())));
  assert.equal(adj.ok, true, JSON.stringify(adj));
  assert.equal(adj.record, `${HOME1}/ADJUDICATION-risk_surface-rs-1.json`);
  const body = JSON.parse(readFileSync(join(p.dir, adj.record), 'utf8'));
  assert.deepEqual([body.phase, body.story], [SPRINT_REL, 'agile/epics/E-01/E-01-1.md']);
  const after = planning(p.root, 'deferred', 'list');
  assert.deepEqual([after.ok, after.members], [true, []], JSON.stringify(after));
});

test("a second story's fire lands in its own folder, and the same fire twice is refused as taken", (t) => {
  const p = project(t);
  const payload = queuePayload(p.root);
  const one = planning(p.root, 'deferred', 'record', ...fire(p, STORY1, payload));
  const two = planning(p.root, 'deferred', 'record', ...fire(p, STORY2, payload));
  assert.deepEqual([one.record, two.record], [`${HOME1}/DEFERRED-risk_surface-rs-1.json`, `${HOME2}/DEFERRED-risk_surface-rs-1.json`]);
  assert.deepEqual(planning(p.root, 'deferred', 'list').members.map((m) => m.path), [one.record, two.record]);
  // ruling on the first leaves the second queued
  assert.equal(planning(p.root, 'adjudication', ...fire(p, STORY1, adjPayloadFile(p.root, adjPayload()))).ok, true);
  assert.deepEqual(planning(p.root, 'deferred', 'list').members.map((m) => m.path), [two.record]);
  assert.equal(planning(p.root, 'deferred', 'record', ...fire(p, STORY1, payload)).reason, 'record-exists');
  // the lister names both folders, and a story's file maps to the first
  assert.deepEqual(storyRecordsDirs(agileDir(p.dir)).dirs, [join(p.dir, HOME1), join(p.dir, HOME2)]);
  assert.equal(storyRecordsDir(join(p.dir, 'agile/epics/E-01/E-01-1.md')), join(p.dir, HOME1));
});

test('a refused story file, a sprint with no story and a story beside --phase or --task write nothing', (t) => {
  const p = project(t);
  const payload = queuePayload(p.root);
  const stray = join(p.root, 'README.md');
  writeFileSync(stray, 'x\n');
  const rest = ['--trigger', 'risk_surface', '--discriminator', 'rs-1', '--base', p.base, '--head', p.head, '--payload', payload];
  const refusals = [
    [['--sprint', SPRINT, '--story', stray], /not inside/],
    [['--sprint', SPRINT, '--story', '.planning/agile/epics/E-01/missing.md'], /not a file/],
    [['--sprint', SPRINT], /--sprint needs --story/],
    [['--story', STORY1], /--story needs --sprint/],
    [['--sprint', SPRINT, '--story', STORY1, '--phase', '2'], /take the place of --phase and --task, so --phase/],
    [['--sprint', SPRINT, '--story', STORY1, '--phase', '0', '--task', 'a-slug'], /so --phase/],
    [['--sprint', SPRINT, '--story', STORY1, '--task', 'a-slug'], /so --task/],
  ];
  for (const sub of [['adjudication'], ['deferred', 'record']]) {
    for (const [flags, detail] of refusals) {
      const payloadArg = sub[0] === 'adjudication' ? ['--payload', adjPayloadFile(p.root, adjPayload())] : [];
      const args = [...sub, ...flags, ...rest.slice(0, -2), ...(payloadArg.length ? payloadArg : rest.slice(-2))];
      const r = planning(p.root, ...args);
      assert.deepEqual([r.ok, r.reason], [false, 'bad-args'], `${args.join(' ')} ${JSON.stringify(r)}`);
      assert.match(r.detail, detail, args.join(' '));
    }
  }
  assert.deepEqual(storyRecordsDirs(agileDir(p.dir)).dirs, []);
  assert.equal(existsSync(join(p.dir, 'agile', 'tasks')), false);
  assert.deepEqual(readdirSync(join(p.dir, 'agile', 'epics', 'E-01')).sort(), ['E-01-1.md', 'E-01-2.md']);
  // an old-path project has no sprint or story to name
  const old = project(t, false);
  const r = planning(old.root, 'deferred', 'record', ...fire(old, STORY1, queuePayload(old.root)));
  assert.deepEqual([r.reason, /not on the agile path/.test(r.detail)], ['bad-args', true], JSON.stringify(r));
});

test("a member whose phase is no sprint the judge accepts is listed as unreadable", (t) => {
  const p = project(t);
  const home = join(p.dir, HOME1);
  mkdirSync(home, { recursive: true });
  const member = (phase, disc) => writeFileSync(join(home, `DEFERRED-risk_surface-${disc}.json`),
    JSON.stringify({ phase, trigger: 'risk_surface', discriminator: disc, round: 1, findings: [] }));
  member('agile/no-such-sprint.md', 'gone');
  member('3', 'plain-number');
  member(SPRINT_REL, 'fine');
  const listed = planning(p.root, 'deferred', 'list');
  assert.equal(listed.reason, 'unprovable-queue', JSON.stringify(listed));
  assert.deepEqual(listed.unreadable.map((u) => u.path), [
    `${HOME1}/DEFERRED-risk_surface-gone.json`, `${HOME1}/DEFERRED-risk_surface-plain-number.json`]);
  assert.match(listed.unreadable[0].detail, /says phase agile\/no-such-sprint\.md but that is not a sprint file/);
  assert.deepEqual(listed.members.map((m) => m.discriminator), ['fine']);
});

test('a linked records folder is written through by nothing, and the list refuses it', (t) => {
  const p = project(t);
  const outside = scratch('cad-story-out-', t);
  symlinkSync(outside, join(p.dir, HOME1));
  const payload = queuePayload(p.root);
  for (const args of [['deferred', 'record', ...fire(p, STORY1, payload)],
    ['adjudication', ...fire(p, STORY1, adjPayloadFile(p.root, adjPayload()))]]) {
    const r = planning(p.root, ...args);
    assert.deepEqual([r.ok, r.reason], [false, 'records-unusable'], JSON.stringify(r));
  }
  assert.deepEqual(readdirSync(outside), []);
  const listed = planning(p.root, 'deferred', 'list');
  assert.deepEqual([listed.reason, listed.unreadable.map((u) => u.path)], ['unprovable-queue', [`${HOME1}/`]]);
  // a link on the way to the folder is refused too, and one to a folder is never walked
  const epics = join(p.dir, 'agile', 'epics');
  const moved = join(p.dir, 'agile', 'epics-real');
  execFileSync('mv', [epics, moved]);
  symlinkSync(moved, epics);
  const through = planning(p.root, 'deferred', 'record', ...fire(p, STORY2, payload));
  assert.equal(through.ok, false, JSON.stringify(through));
  assert.deepEqual(readdirSync(moved).sort(), ['E-01']);
  // only the folder the link was moved with is listed, as the link it still is; nothing is found through `epics`
  assert.deepEqual(storyRecordsDirs(agileDir(p.dir)).dirs, [join(moved, 'E-01', 'E-01-1.md.records')]);
});

test('an old-path phase fire in a sibling project lands where it always did', (t) => {
  const p = project(t, false);
  mkdirSync(join(p.dir, 'phases', '2'), { recursive: true });
  ensureRoadmap(p.dir);
  const rec = planning(p.root, 'deferred', 'record', '--phase', '2', '--trigger', 'risk_surface', '--discriminator', 'rs-1',
    '--base', p.base, '--head', p.head, '--payload', queuePayload(p.root));
  assert.equal(rec.record, 'phases/2/records/DEFERRED-risk_surface-rs-1.json', JSON.stringify(rec));
  const adj = planning(p.root, 'adjudication', '--phase', '2', '--trigger', 'risk_surface', '--discriminator', 'rs-1',
    '--base', p.base, '--head', p.head, '--payload', adjPayloadFile(p.root, adjPayload()));
  assert.equal(adj.record, 'phases/2/records/ADJUDICATION-risk_surface-rs-1.json', JSON.stringify(adj));
  assert.deepEqual(planning(p.root, 'deferred', 'list').members, []);
  // --phase 0 is the task number there, with or without a story on the other path
  const bare = planning(p.root, 'adjudication', '--phase', '0', '--trigger', 'risk_surface', '--discriminator', 'rs-2',
    '--base', p.base, '--head', p.head, '--payload', adjPayloadFile(p.root, adjPayload()));
  assert.equal(bare.reason, 'bad-args');
  assert.doesNotMatch(bare.hint, /agile story/);
});

test('a story under a records folder, a differently cased folder and a file at a records name are all read, or refused', (t) => {
  const p = project(t);
  const payload = queuePayload(p.root);
  // a story file inside another records folder: the writer takes it, so the lister must reach its folder
  const nested = 'agile/import.records/E-01-3.md';
  mkdirSync(join(p.dir, 'agile', 'import.records'));
  writeFileSync(join(p.dir, nested), '# Story\n');
  const rec = planning(p.root, 'deferred', 'record', ...fire(p, `.planning/${nested}`, payload));
  assert.equal(rec.record, `${nested}.records/DEFERRED-risk_surface-rs-1.json`, JSON.stringify(rec));
  // a folder spelled .RECORDS is a records folder too, wherever the filesystem folds case
  const upper = join(p.dir, 'agile/epics/E-01/E-01-2.md.RECORDS');
  mkdirSync(upper);
  writeFileSync(join(upper, 'DEFERRED-risk_surface-up.json'), JSON.stringify({ phase: SPRINT_REL, trigger: 'risk_surface', discriminator: 'up', round: 1, findings: [] }));
  assert.deepEqual(planning(p.root, 'deferred', 'list').members.map((m) => m.path),
    ['agile/epics/E-01/E-01-2.md.RECORDS/DEFERRED-risk_surface-up.json', rec.record]);
  // a file where a story's records folder belongs can't be proven empty, so the list refuses and the writer does too
  writeFileSync(join(p.dir, HOME1), 'left by a bad merge\n');
  const listed = planning(p.root, 'deferred', 'list');
  assert.deepEqual([listed.reason, listed.unreadable.map((u) => u.path)], ['unprovable-queue', [`${HOME1}/`]], JSON.stringify(listed));
  assert.equal(planning(p.root, 'deferred', 'record', ...fire(p, STORY1, payload)).reason, 'records-unusable');
});

test("a ruling clears a story's member only for its own sprint, and a sprint file gone doesn't hide a ruling", (t) => {
  const p = project(t);
  writeFileSync(join(p.dir, 'agile', 'sprint-2.md'), '# Sprint\n');
  const home = join(p.dir, HOME1);
  mkdirSync(home, { recursive: true });
  const file = (stem, disc, phase) => writeFileSync(join(home, `${stem}-risk_surface-${disc}.json`),
    JSON.stringify({ phase, trigger: 'risk_surface', discriminator: disc, round: 1, findings: [] }));
  // sprint 1 settled this fire outright; sprint 2 then deferred the same name, so the ruling is not its own
  file('ADJUDICATION', 'same', SPRINT_REL);
  file('DEFERRED', 'same', 'agile/sprint-2.md');
  // a ruling whose sprint file has since moved away still clears its member
  file('ADJUDICATION', 'moved', 'agile/archived-sprint.md');
  file('DEFERRED', 'moved', 'agile/archived-sprint.md');
  // an unreadable ruling clears nothing
  writeFileSync(join(home, 'ADJUDICATION-risk_surface-torn.json'), '{');
  file('DEFERRED', 'torn', SPRINT_REL);
  const listed = planning(p.root, 'deferred', 'list');
  assert.deepEqual(listed.members.map((m) => m.discriminator), ['same', 'torn'], JSON.stringify(listed));
  assert.equal(listed.ok, true);
});

test("a story's gate_pass receipt is recounted against the story's own record: a disagreeing figure is refused and nothing is appended", (t) => {
  const p = project(t);
  const range = `${p.base.slice(0, 7)}-${p.head.slice(0, 7)}`;
  const adj = planning(p.root, 'adjudication', '--sprint', SPRINT, '--story', STORY1, '--trigger', 'risk_surface', '--discriminator', range,
    '--base', p.base, '--head', p.head, '--payload', adjPayloadFile(p.root, adjPayload()));
  assert.equal(adj.record, `${HOME1}/ADJUDICATION-risk_surface-${range}.json`, JSON.stringify(adj));
  const receipt = (survivors) => planning(p.root, 'trace', 'append', '--sprint', SPRINT, '--story', STORY1, '--family', 'outcome', '--event', 'gate_pass',
    '--trigger', 'risk_surface', '--base', p.base, '--sha', p.head, '--survivors', survivors, '--downgraded', '0', '--refuted', '0');
  const trace = join(p.dir, 'records', 'trace.jsonl');
  const bytes = () => (existsSync(trace) ? readFileSync(trace, 'utf8') : null);
  const before = bytes();
  const bad = receipt('0');
  assert.deepEqual([bad.ok, bad.reason], [false, 'count-disagreement'], JSON.stringify(bad));
  assert.ok(bad.detail.includes(HOME1), bad.detail);
  assert.equal(bytes(), before);
  const good = receipt('1');
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.notEqual(bytes(), before);
});
