// Zero-dep tests for risk checks and story leases.
// Run: node --test tests/agile-story-checks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'cadence-core', 'bin');

const planning = (cwd, ...args) => {
  const r = spawnSync('node', [join(BIN, 'planning.mjs'), ...args], { cwd, encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(cwd, 'no-global.json') } });
  return JSON.parse(r.stdout);
};
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();

// assembled, so this file doesn't carry a line the secrets detector reads
const SECRET_BODY = `export const FIXTURE_${'API'}_${'KEY'} = read();\n`;
const SPRINT = '.planning/agile/s1.md';
const SPRINT_REL = 'agile/s1.md';
const STORY = '.planning/agile/s1/t-1.md';
const STORY_REL = 'agile/s1/t-1.md';
const STORY2 = '.planning/agile/s1/t-2.md';

// A repository with a clean base commit and a head that touches a secrets file.
function repo(t, agile) {
  const root = scratch('cad-story-checks-', t);
  git(root, 'init', '-q', '-b', 'work');
  const dir = answerSetup(join(root, '.planning'));
  if (agile) {
    assert.equal(markAgile(dir).ok, true);
    mkdirSync(join(agileDir(dir), 's1'), { recursive: true });
    writeFileSync(join(agileDir(dir), 's1.md'), '# Sprint\n');
    writeFileSync(join(agileDir(dir), 's1', 't-1.md'), '# Story\n');
    writeFileSync(join(agileDir(dir), 's1', 't-2.md'), '# Story\n');
  }
  writeFileSync(join(root, 'README.md'), 'start\n');
  git(root, 'add', 'README.md');
  git(root, 'commit', '-q', '-m', 'start');
  const base = git(root, 'rev-parse', 'HEAD');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'key.mjs'), SECRET_BODY);
  git(root, 'add', 'src/key.mjs');
  git(root, 'commit', '-q', '-m', 'key');
  return { root, dir, base, head: git(root, 'rev-parse', 'HEAD') };
}

const traceFile = (dir) => join(recordsDir(dir), 'trace.jsonl');
const events = (dir) => (existsSync(traceFile(dir))
  ? readFileSync(traceFile(dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const riskRecords = (dir) => events(dir).filter((e) => e.event === 'risk_check');

test("a story's risk-check run records under its sprint and story, and status with the same two finds it", (t) => {
  const { root, dir, base, head } = repo(t, true);
  const run = planning(root, 'risk-check', 'run', '--sprint', SPRINT, '--story', STORY, '--base', base, '--head', head);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.trace.written, true);
  assert.ok(run.matches.some((m) => m.category === 'secrets'), JSON.stringify(run.matches));
  const [rec, ...rest] = riskRecords(dir);
  assert.equal(rest.length, 0);
  assert.deepEqual([rec.phase, rec.plan], [SPRINT_REL, STORY_REL]);

  // the record is there and a match owes its fire, so the gate says so for this story and no other
  const status = planning(root, 'risk-check', 'status', '--sprint', SPRINT, '--story', STORY, '--base', base, '--head', head);
  assert.equal(status.reason, 'risk-fire-missing', JSON.stringify(status));
  assert.deepEqual(status.plans.map((p) => [p.plan, p.state]), [[STORY_REL, 'unfired']]);
});

test("a second story's status does not find the first story's record", (t) => {
  const { root, base, head } = repo(t, true);
  assert.equal(planning(root, 'risk-check', 'run', '--sprint', SPRINT, '--story', STORY, '--base', base, '--head', head).ok, true);
  const other = planning(root, 'risk-check', 'status', '--sprint', SPRINT, '--story', STORY2, '--base', base, '--head', head);
  assert.equal(other.reason, 'risk-record-missing', JSON.stringify(other));
  assert.deepEqual(other.plans.map((p) => [p.plan, p.state]), [[`agile/s1/t-2.md`, 'missing']]);
});

test('a refused scope appends nothing, one sentence each', (t) => {
  const { root, dir, base, head } = repo(t, true);
  const scope = ['--base', base, '--head', head];
  const outside = join(root, 'README.md');
  const cases = [
    [['--story', STORY], /risk-check run --story needs --sprint/],
    [['--sprint', SPRINT, '--story', STORY, '--phase', '1'], /--sprint and --story take the place of --phase and --plan, so --phase can't be given/],
    [['--sprint', SPRINT, '--story', STORY, '--plan', '1'], /so --plan can't be given/],
    [['--sprint', outside], /risk-check run --sprint .* is not inside/],
    [['--sprint', SPRINT, '--story', join(root, '.planning', 'agile', 's1', 'gone.md')], /risk-check run --story .* is not a file/],
  ];
  for (const [flags, said] of cases) {
    const r = planning(root, 'risk-check', 'run', ...flags, ...scope);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.reason, 'bad-args');
    assert.match(r.detail, said);
  }
  const status = planning(root, 'risk-check', 'status', '--sprint', SPRINT, '--phase', '1');
  assert.match(status.detail, /risk-check status --sprint and --story take the place/);
  assert.equal(existsSync(traceFile(dir)), false, 'a refusal wrote a trace');
});

test("a bare planning folder refuses a sprint and records a task risk check under its slug", (t) => {
  const { root, dir, base, head } = repo(t, false);
  const refused = planning(root, 'risk-check', 'run', '--sprint', SPRINT, '--base', base, '--head', head);
  assert.equal(refused.reason, 'bad-args');
  assert.match(refused.detail, /is not on the agile path/);
  assert.equal(existsSync(traceFile(dir)), false);

  const run = planning(root, 'risk-check', 'run', '--phase', '0', '--plan', 'fix-login', '--base', base, '--head', head);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.deepEqual([String(run.phase), run.plan], ['0', 'fix-login']);
  const [rec] = riskRecords(dir);
  assert.deepEqual([String(rec.phase), rec.plan], ['0', 'fix-login']);
  const bare = planning(root, 'risk-check', 'run', '--base', base, '--head', head);
  assert.deepEqual([bare.ok, bare.reason], [false, 'bad-args']);
  assert.equal(bare.detail, "risk-check run needs --sprint <file>, or --phase 0 for a task's work");
});

// --- the lease check: a story's lease is the files list in its JSON record, made through agile.mjs on a marked project ---

const AGILE_BIN = join(BIN, 'agile.mjs');
const LEASE_SPRINT = '.planning/agile/sprints/1/sprint.json';
const LEASE_SPRINT_REL = 'agile/sprints/1/sprint.json';
const story = (n) => `.planning/agile/stories/ST-${n}.json`;
const storyRel = (n) => `agile/stories/ST-${n}.json`;

/** One agile.mjs call, answered as the JSON object it prints. */
function agile(dir, ...args) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json') };
  return JSON.parse(spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env }).stdout);
}
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};

// Sprint 1 has two ready stories with distinct leases.
function leaseRepo(t) {
  const { root, dir } = repo(t, true);
  for (const files of [['src/a.mjs'], ['src/b.mjs']]) {
    const made = agile(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'd', acceptance: ['a'], files, builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
  }
  for (const id of ['ST-1', 'ST-2']) assert.equal(agile(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true, id);
  const sprint = agile(dir, 'sprint', 'add', '--payload', payload(dir, { stories: ['ST-1', 'ST-2'] }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  return { root, dir };
}
const lease = (root, ...extra) => planning(root, 'lease-check', '--sprint', LEASE_SPRINT, ...extra);
const stage = (root, ...files) => {
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), 'x\n');
  }
  git(root, 'add', ...files);
};

test("a story's lease check refuses a staged file its record doesn't declare, and passes one it does", (t) => {
  const { root } = leaseRepo(t);
  stage(root, 'src/a.mjs', 'src/b.mjs');
  const refused = lease(root, '--story', story(1));
  assert.deepEqual([refused.ok, refused.reason, refused.undeclared], [false, 'undeclared-files', ['src/b.mjs']], JSON.stringify(refused));
  assert.deepEqual([refused.phase, refused.plan, refused.plan_file], [LEASE_SPRINT_REL, storyRel(1), story(1)]);
  git(root, 'reset', '-q', 'src/b.mjs');
  const passed = lease(root, '--story', story(1));
  assert.deepEqual([passed.ok, passed.staged, passed.declared], [true, 1, 1], JSON.stringify(passed));
});

test("a --story file that isn't a valid story record answers unparsed-lease before the staged set is read", (t) => {
  const { root, dir } = leaseRepo(t);
  stage(root, 'src/a.mjs');
  const md = join(agileDir(dir), 's1', 't-1.md');
  writeFileSync(md, '---\nfiles:\n  - src/a.mjs\n---\n# Story\n');
  const misplaced = join(agileDir(dir), 'epics', 'ST-1.json');
  mkdirSync(dirname(misplaced), { recursive: true });
  writeFileSync(misplaced, readFileSync(join(agileDir(dir), 'stories', 'ST-1.json')));
  writeFileSync(join(agileDir(dir), 'stories', 'ST-2.json'), '{ not json');
  for (const [file, said] of [
    ['.planning/agile/s1/t-1.md', /no story ID in its name/],
    ['.planning/agile/epics/ST-1.json', /is not .*stories.*ST-1\.json, the record ST-1 has/],
    [story(2), /isn't JSON/],
    [LEASE_SPRINT, /no story ID in its name/],
  ]) {
    const r = lease(root, '--story', file);
    assert.deepEqual([r.ok, r.reason], [false, 'unparsed-lease'], `${file}: ${JSON.stringify(r)}`);
    assert.match(r.detail, said);
    assert.equal('staged' in r, false, 'the staged set was read');
  }
});

test('lease-check requires a sprint and story alone and reads no staged files on a refused scope', (t) => {
  const { root } = leaseRepo(t);
  stage(root, 'src/b.mjs');
  const outside = join(root, 'README.md');
  for (const [flags, said] of [
    [[], /needs --sprint <file> and --story <file>/],
    [['--phase', '1', '--plan', '1'], /needs --sprint <file> and --story <file>/],
    [['--story', story(1)], /--story needs --sprint/],
    [['--sprint', LEASE_SPRINT], /needs --sprint <file> and --story <file>/],
    [['--sprint', LEASE_SPRINT, '--story', outside], /not inside/],
    [['--sprint', LEASE_SPRINT, '--story', story(9)], /not a file/],
  ]) {
    const r = planning(root, 'lease-check', ...flags);
    assert.deepEqual([r.ok, r.reason], [false, 'bad-args'], flags.join(' ') + ' ' + JSON.stringify(r));
    assert.match(r.detail, said);
    assert.equal('staged' in r, false, 'the staged set was read');
  }
  // An unmarked folder has no sprint or story.
  const old = repo(t, false);
  const r = planning(old.root, 'lease-check', '--sprint', LEASE_SPRINT, '--story', story(1));
  assert.deepEqual([r.reason, /is not on the agile path/.test(r.detail)], ['bad-args', true], JSON.stringify(r));
});
