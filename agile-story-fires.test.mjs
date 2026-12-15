// Zero-dep tests for sprint, story and task review records.
// Run: node --test tests/agile-story-fires.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { adjPayload, adjPayloadFile } from './planning-adjudication.test.mjs';
import { agileDir, storyRecordsDir, storyRecordsDirs } from '../cadence-core/bin/lib/agile-paths.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const planning = (cwd, ...args) => {
  const r = spawnSync('node', [join(BIN, 'planning.mjs'), ...args], { cwd, encoding: 'utf8' });
  return JSON.parse(r.stdout);
};
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();

const SPRINT = '.planning/agile/sprints/1/sprint.json';
const SPRINT_REL = 'agile/sprints/1/sprint.json';
const STORY1 = '.planning/agile/stories/ST-1.json';
const STORY2 = '.planning/agile/stories/ST-2.json';
const STORY1_REL = 'agile/stories/ST-1.json';
const HOME1 = 'agile/stories/ST-1.json.records';
const HOME2 = 'agile/stories/ST-2.json.records';
const SPRINT_HOME = 'agile/sprints/1/sprint.json.records';
const AGILE_BIN = join(BIN, 'agile.mjs');

/** One agile.mjs call, answered as the JSON object it prints. */
function agile(dir, ...args) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json') };
  return JSON.parse(spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env }).stdout);
}
let seq = 0;
const made = (dir, ...args) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(args.pop()));
  const r = agile(dir, ...args, '--payload', file);
  assert.equal(r.ok, true, JSON.stringify(r));
};
/** A story moved from backlog to ready, since a sprint takes only ready stories. */
const ready = (dir, id) => assert.equal(agile(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true, id);

// Two commits and, for an agile project, two ready stories in sprint 1.
function project(t, agile = true) {
  const root = scratch('cad-story-fires-', t);
  git(root, 'init', '-q', '-b', 'work');
  const dir = answerSetup(join(root, '.planning'));
  if (agile) {
    assert.equal(markAgile(dir).ok, true);
    mkdirSync(agileDir(dir), { recursive: true });
    made(dir, 'epic', 'add', { id: 'E-01', name: 'e', outcome: 'o' });
    for (let n = 0; n < 2; n += 1) made(dir, 'story', 'add', { delivers: 'd', acceptance: ['a'], files: ['src.js'], builds_on: [], epic: 'E-01', size: 'S' });
    for (const id of ['ST-1', 'ST-2']) ready(dir, id);
    made(dir, 'sprint', 'add', { epic: 'E-01', stories: ['ST-1', 'ST-2'] });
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

const fire = (p, story, payload) => ['--sprint', SPRINT, '--story', story, '--trigger', 'risk_surface', '--discriminator', 'rs-1',
  '--base', p.base, '--head', p.head, '--payload', payload];

test("a story's adjudication lands in its own records folder", (t) => {
  const p = project(t);
  const adj = planning(p.root, 'adjudication', ...fire(p, STORY1, adjPayloadFile(p.root, adjPayload())));
  assert.equal(adj.ok, true, JSON.stringify(adj));
  assert.equal(adj.record, `${HOME1}/ADJUDICATION-risk_surface-rs-1.json`);
  const body = JSON.parse(readFileSync(join(p.dir, adj.record), 'utf8'));
  assert.deepEqual([body.phase, body.story], [SPRINT_REL, STORY1_REL]);
  assert.equal(existsSync(join(p.dir, 'agile', 'tasks')), false);
});

test("a second story's fire lands in its own folder, and the same fire twice is refused as taken", (t) => {
  const p = project(t);
  const payload = adjPayloadFile(p.root, adjPayload());
  const one = planning(p.root, 'adjudication', ...fire(p, STORY1, payload));
  const two = planning(p.root, 'adjudication', ...fire(p, STORY2, payload));
  assert.deepEqual([one.record, two.record], [`${HOME1}/ADJUDICATION-risk_surface-rs-1.json`, `${HOME2}/ADJUDICATION-risk_surface-rs-1.json`]);
  assert.equal(planning(p.root, 'adjudication', ...fire(p, STORY1, payload)).reason, 'record-exists');
  // the lister names both folders, and a story's file maps to the first
  assert.deepEqual(storyRecordsDirs(agileDir(p.dir)).dirs, [join(p.dir, HOME1), join(p.dir, HOME2)]);
  assert.equal(storyRecordsDir(join(p.dir, STORY1_REL)), join(p.dir, HOME1));
});

test('a refused story file, a sprint or story beside --phase or --task, and a story with no sprint write nothing', (t) => {
  const p = project(t);
  const payload = adjPayloadFile(p.root, adjPayload());
  const stray = join(p.root, 'README.md');
  writeFileSync(stray, 'x\n');
  const rest = ['--trigger', 'risk_surface', '--discriminator', 'rs-1', '--base', p.base, '--head', p.head, '--payload', payload];
  const refusals = [
    [['--sprint', SPRINT, '--story', stray], /not inside/],
    [['--sprint', SPRINT, '--story', '.planning/agile/stories/ST-9.json'], /not a file/],
    [['--sprint', SPRINT, '--phase', '2'], /take the place of --phase and --task, so --phase/],
    [['--sprint', SPRINT, '--task', 'a-slug'], /so --task/],
    [['--sprint', '.planning/agile/sprints/9/sprint.json'], /not a file/],
    [['--story', STORY1], /--story needs --sprint/],
    [['--sprint', SPRINT, '--story', STORY1, '--phase', '2'], /take the place of --phase and --task, so --phase/],
    [['--sprint', SPRINT, '--story', STORY1, '--phase', '0', '--task', 'a-slug'], /so --phase/],
    [['--sprint', SPRINT, '--story', STORY1, '--task', 'a-slug'], /so --task/],
  ];
  for (const sub of [['adjudication']]) {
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
  assert.deepEqual(readdirSync(join(p.dir, 'agile', 'stories')).sort(), ['ST-1.json', 'ST-2.json']);
  // An unmarked folder has no sprint or story.
  const old = project(t, false);
  const r = planning(old.root, 'adjudication', ...fire(old, STORY1, adjPayloadFile(old.root, adjPayload())));
  assert.deepEqual([r.reason, /not on the agile path/.test(r.detail)], ['bad-args', true], JSON.stringify(r));
});

test('a linked records folder is written through by nothing, and stays empty', (t) => {
  const p = project(t);
  const outside = scratch('cad-story-out-', t);
  symlinkSync(outside, join(p.dir, HOME1));
  const payload = adjPayloadFile(p.root, adjPayload());
  const r = planning(p.root, 'adjudication', ...fire(p, STORY1, payload));
  assert.deepEqual([r.ok, r.reason], [false, 'records-unusable'], JSON.stringify(r));
  assert.deepEqual(readdirSync(outside), []);
  // a link on the way to the folder is refused too, and one to a folder is never walked
  const stories = join(p.dir, 'agile', 'stories');
  const moved = join(p.dir, 'agile', 'stories-real');
  execFileSync('mv', [stories, moved]);
  symlinkSync(moved, stories);
  const through = planning(p.root, 'adjudication', ...fire(p, STORY2, payload));
  assert.equal(through.ok, false, JSON.stringify(through));
  assert.deepEqual(readdirSync(moved).sort(), ['ST-1.json', 'ST-1.json.records', 'ST-2.json']);
  // only the folder the link was moved with is listed, as the link it still is; nothing is found through `stories`
  assert.deepEqual(storyRecordsDirs(agileDir(p.dir)).dirs, [join(moved, 'ST-1.json.records')]);
});

test('a task in a bare planning folder keeps its ruling in the task folder', (t) => {
  const p = project(t, false);
  mkdirSync(join(p.dir, 'tasks', 'fix-search'), { recursive: true });
  const scope = ['--phase', '0', '--task', 'fix-search', '--trigger', 'risk_surface', '--discriminator', 'rs-1',
    '--base', p.base, '--head', p.head];
  const adj = planning(p.root, 'adjudication', ...scope, '--payload', adjPayloadFile(p.root, adjPayload()));
  assert.equal(adj.record, 'tasks/fix-search/ADJUDICATION-risk_surface-rs-1.json', JSON.stringify(adj));
  const bare = planning(p.root, 'adjudication', '--phase', '0', '--trigger', 'risk_surface', '--discriminator', 'rs-2',
    '--base', p.base, '--head', p.head, '--payload', adjPayloadFile(p.root, adjPayload()));
  assert.equal(bare.reason, 'bad-args');
  assert.match(bare.hint, /pass --task <slug>/);
  assert.doesNotMatch(bare.hint, /agile story/);
});

test('a story under a records folder can be written but a file at a records name is refused', (t) => {
  const p = project(t);
  const payload = adjPayloadFile(p.root, adjPayload());
  const nested = 'agile/import.records/E-01-3.md';
  mkdirSync(join(p.dir, 'agile', 'import.records'));
  writeFileSync(join(p.dir, nested), '# Story\n');
  const rec = planning(p.root, 'adjudication', ...fire(p, `.planning/${nested}`, payload));
  assert.equal(rec.record, `${nested}.records/ADJUDICATION-risk_surface-rs-1.json`, JSON.stringify(rec));
  writeFileSync(join(p.dir, HOME1), 'left by a bad merge\n');
  assert.equal(planning(p.root, 'adjudication', ...fire(p, STORY1, payload)).reason, 'records-unusable');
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

/** A sprint's own fire: `--sprint` alone, where a story's passes `--story` too. */
const sprintFire = (p, payload, trigger = 'diff', discriminator = 'sd-1') => ['--sprint', SPRINT, '--trigger', trigger, '--discriminator', discriminator,
  '--base', p.base, '--head', p.head, '--payload', payload];
const reviewPayload = (root) => {
  const file = join(root, 'review.json');
  writeFileSync(file, JSON.stringify({ raised: 1, survivors: [{ file: 'src.js', line: 1, severity: 'high', voices: ['openai'],
    what_breaks: 'x is reassigned.', why_care: 'A reader sees 1.', what_triggers: 'Two reads.', what_proves: 'Read twice.',
    what_uncertain: 'Nothing.', recommendation: 'Make it const.' }] }));
  return file;
};

test("a sprint's stopped Markdown review stays open until a check refutes the finding", (t) => {
  const p = project(t);
  const name = `${p.base.slice(0, 16)}-${p.head.slice(0, 16)}`;
  const fire = (payload, ...extra) => planning(p.root, 'review-file', ...sprintFire(p, payload, 'diff', name), ...extra);
  const wrote = fire(reviewPayload(p.root));
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  const read = () => agile(p.dir, 'sprint', 'review', '--id', '1').sprint_fires[0].findings;
  const [open] = read();
  assert.deepEqual([open.file, open.line, open.claim, open.mark], ['src.js', 1, 'x is reassigned.', 'open']);
  const ruling = join(p.root, 'ruling.json');
  writeFileSync(ruling, JSON.stringify({ ruling: 'refuted', found: 'the binding is constant' }));
  assert.equal(fire(ruling, '--mark', '1').ok, true);
  assert.equal(read()[0].mark, 'refuted');
});

test("a sprint's own fire is written beside the sprint's file by each writer, names no story, and a story's fire still lands in the story's folder", (t) => {
  const p = project(t);
  const adj = planning(p.root, 'adjudication', ...sprintFire(p, adjPayloadFile(p.root, adjPayload())));
  assert.equal(adj.ok, true, JSON.stringify(adj));
  assert.equal(adj.record, `${SPRINT_HOME}/ADJUDICATION-diff-sd-1.json`);
  const body = JSON.parse(readFileSync(join(p.dir, adj.record), 'utf8'));
  assert.deepEqual([body.phase, 'story' in body], [SPRINT_REL, false]);
  const rf = planning(p.root, 'review-file', ...sprintFire(p, reviewPayload(p.root), 'diff', 'sd-2'));
  assert.equal(rf.ok, true, JSON.stringify(rf));
  assert.ok(rf.review.startsWith(`${SPRINT_HOME}/`), rf.review);
  // the tasks folder and the stories' folders hold none of it
  assert.equal(existsSync(join(p.dir, 'agile', 'tasks')), false);
  assert.deepEqual(storyRecordsDirs(agileDir(p.dir)).dirs, [join(p.dir, SPRINT_HOME)]);

  // a story's fire in the same project goes to the story's folder, and the sprint's folder gains nothing
  const before = readdirSync(join(p.dir, SPRINT_HOME)).sort();
  const mine = planning(p.root, 'adjudication', ...fire(p, STORY1, adjPayloadFile(p.root, adjPayload())));
  assert.equal(mine.record, `${HOME1}/ADJUDICATION-risk_surface-rs-1.json`, JSON.stringify(mine));
  assert.deepEqual(readdirSync(join(p.dir, SPRINT_HOME)).sort(), before);
  assert.deepEqual(readdirSync(join(p.dir, HOME1)), ['ADJUDICATION-risk_surface-rs-1.json']);
});

test("a sprint's records folder that is a link is written through by nothing, and stays empty", (t) => {
  const p = project(t);
  const outside = scratch('cad-sprint-out-', t);
  symlinkSync(outside, join(p.dir, SPRINT_HOME));
  for (const args of [
    ['adjudication', ...sprintFire(p, adjPayloadFile(p.root, adjPayload()))],
    ['review-file', ...sprintFire(p, reviewPayload(p.root))]]) {
    const r = planning(p.root, ...args);
    assert.deepEqual([r.ok, r.reason], [false, 'records-unusable'], JSON.stringify(r));
  }
  assert.deepEqual(readdirSync(outside), []);
});

test("a receipt for a sprint's own fire is recounted against the record in the sprint's folder: a disagreeing figure is refused and nothing is appended", (t) => {
  const p = project(t);
  const range = `${p.base.slice(0, 7)}-${p.head.slice(0, 7)}`;
  const adj = planning(p.root, 'adjudication', ...sprintFire(p, adjPayloadFile(p.root, adjPayload()), 'diff', range));
  assert.equal(adj.record, `${SPRINT_HOME}/ADJUDICATION-diff-${range}.json`, JSON.stringify(adj));
  const receipt = (survivors) => planning(p.root, 'trace', 'append', '--sprint', SPRINT, '--family', 'outcome', '--event', 'gate_pass',
    '--trigger', 'diff', '--base', p.base, '--sha', p.head, '--survivors', survivors, '--downgraded', '0', '--refuted', '0');
  const trace = join(p.dir, 'records', 'trace.jsonl');
  const bytes = () => (existsSync(trace) ? readFileSync(trace, 'utf8') : null);
  const before = bytes();
  const bad = receipt('0');
  assert.deepEqual([bad.ok, bad.reason], [false, 'count-disagreement'], JSON.stringify(bad));
  assert.ok(bad.detail.includes(SPRINT_HOME), bad.detail);
  assert.equal(bytes(), before);
  const good = receipt('1');
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.notEqual(bytes(), before);
});
