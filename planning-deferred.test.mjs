import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { PLANNING, ensureRoadmap, isEntryFile } from './planning.test.mjs';
import { adjRepo, adjRun, adjPayload, adjPayloadFile, adjCloneStory } from './planning-adjudication.test.mjs';

/** `node:test`'s `test` when run directly, a no-op when imported. */
const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

function defRun(repo, dir, args) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'deferred', 'record', ...args],
      { encoding: 'utf8', cwd: repo });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

/** The reviewer's returned object, which IS this seam's payload. */
const defPayload = (over) => ({
  findings: [{
    file: 'src.js',
    line: 1,
    severity: 'high',
    claim: 'the "x" binding is reassigned, so C:\\tmp is read twice',
    failure_scenario: 'a second reader sees 1 where the first saw 2',
    ...over,
  }],
});

const taskFiles = (dir) => readdirSync(join(dir, 'tasks', 'review')).sort();

test('deferred record: a project with a roadmap refuses a task and writes nothing', (t) => {
  const { repo, dir, base } = adjRepo(t);
  ensureRoadmap(dir);
  mkdirSync(join(dir, 'tasks', 'fix-it'), { recursive: true });
  const payload = adjPayloadFile(repo, defPayload());
  const r = defRun(repo, dir, ['--phase', '0', '--trigger', 'risk_surface', '--discriminator', 'a-b', '--base', base, '--head', 'HEAD',
    '--payload', payload, '--task', 'fix-it']);
  assert.deepEqual([r.ok, r.reason], [false, 'old-path'], r.detail);
  assert.deepEqual(readdirSync(join(dir, 'tasks', 'fix-it')), []);
  assert.deepEqual(taskFiles(dir), []);
});

test('deferred record: the member lands beside the sibling REVIEW discriminator', (t) => {
  const { repo, dir, baseFull, headFull, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  const r = defRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'diff',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.record, 'tasks/review/DEFERRED-diff-plan-1.json');
  assert.equal(r.round, 1);
  assert.equal(r.findings, 1);

  assert.deepEqual(taskFiles(dir), ['DEFERRED-diff-plan-1.json']);

  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.trigger, 'diff');
  assert.equal(rec.discriminator, 'plan-1');
  assert.equal(rec.round, 1);
  assert.equal(rec.base, base);
  assert.equal(rec.head, 'HEAD');
  assert.equal(rec.base_id, baseFull);
  assert.equal(rec.head_id, headFull);
  assert.deepEqual(rec.findings, defPayload().findings);
});

test('deferred record: a second call refuses instead of overwriting the queue member', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  const args = ['--phase', '0', '--task', 'review', '--trigger', 'diff', '--discriminator', 'plan-1',
    '--base', base, '--head', 'HEAD', '--payload', payload];
  assert.equal(defRun(repo, dir, args).ok, true);

  const second = defRun(repo, dir, args);
  assert.equal(second.ok, false, JSON.stringify(second));
  assert.equal(second.reason, 'record-exists');
  assert.match(second.hint, /--round 2/);
  const rearm = defRun(repo, dir, [...args, '--round', '2']);
  assert.equal(rearm.ok, true, JSON.stringify(rearm));
  assert.deepEqual(taskFiles(dir),
    ['DEFERRED-diff-plan-1-r2.json', 'DEFERRED-diff-plan-1.json']);
});

test('deferred record: --trigger and --discriminator are refused by the FILENAME rule', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  for (const [flag, bad] of [['--trigger', '../../etc'], ['--discriminator', '.'],
    ['--trigger', '-rf'], ['--discriminator', 'plan 1']]) {
    const args = { '--trigger': 'diff', '--discriminator': 'plan-1', [flag]: bad };
    const r = defRun(repo, dir, ['--phase', '0', '--task', 'review',
      '--trigger', args['--trigger'], '--discriminator', args['--discriminator'],
      '--base', base, '--head', 'HEAD', '--payload', payload]);
    assert.equal(r.ok, false, `${flag}=${bad}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'bad-args');
    assert.match(r.detail, /reaches a FILENAME/);
    assert.match(r.detail, /letters, digits, _ and -/);
    assert.deepEqual(taskFiles(dir), [], 'a refused call wrote something anyway');
  }
});

test('deferred record: a malformed finding is refused in buildEntries own words', (t) => {
  const { repo, dir, base } = adjRepo(t);
  for (const [over, shape] of [[{ line: 0 }, /\.line must be an integer of at least 1$/],
    [{ nope: true }, /carries an unknown key: nope$/]]) {
    const payload = adjPayloadFile(repo, defPayload(over), `payload-${Object.keys(over)[0]}.json`);
    const r = defRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'diff',
      '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.reason, 'bad-payload');
    assert.match(r.detail, shape);
    assert.deepEqual(taskFiles(dir), []);
  }
});

test('deferred record: an absent task directory is refused, never minted', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  const r = defRun(repo, dir, ['--phase', '0', '--task', 'missing', '--trigger', 'diff',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-task-dir');
  assert.equal(existsSync(join(dir, 'tasks', 'missing')), false,
    'the seam records a fire that HAPPENED - a mistyped flag must not mint a task directory');
});

/** Run the reader. No cwd requirement: it resolves no git range. */
function defList(dir, args = []) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'deferred', 'list', ...args],
      { encoding: 'utf8' });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

test('deferred list: a member is queued until its ADJUDICATION sibling is beside it', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  const fire = ['--phase', '0', '--task', 'review', '--trigger', 'diff', '--discriminator', 'plan-1',
    '--base', base, '--head', 'HEAD'];
  assert.equal(defRun(repo, dir, [...fire, '--payload', payload]).ok, true);

  const listed = defList(dir);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.members, [{
    phase: '0', trigger: 'diff', discriminator: 'plan-1', round: 1,
    path: 'tasks/review/DEFERRED-diff-plan-1.json', findings: 1,
  }], 'a member is named by phase, trigger, discriminator and round, with its own count');
  assert.equal(listed.findings, 1);
  assert.deepEqual(listed.unreadable, []);

  assert.equal(adjRun(repo, dir, [...fire, '--payload', adjPayloadFile(repo, adjPayload(), 'adj.json')]).ok,
    true);
  const settled = defList(dir);
  assert.equal(settled.ok, true, JSON.stringify(settled));
  assert.deepEqual(settled.members, []);
  assert.equal(settled.findings, 0);
});

test('deferred list: a round 2 member is superseded by round 2 and by nothing else', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  const fire = ['--phase', '0', '--task', 'review', '--trigger', 'diff', '--discriminator', 'plan-1',
    '--base', base, '--head', 'HEAD'];
  assert.equal(defRun(repo, dir, [...fire, '--payload', payload]).ok, true);
  assert.equal(defRun(repo, dir, [...fire, '--payload', payload, '--round', '2']).ok, true);
  assert.equal(adjRun(repo, dir, [...fire, '--payload', adjPayloadFile(repo, adjPayload(), 'adj.json')]).ok,
    true);

  const listed = defList(dir);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.members.map((m) => m.round), [2],
    'round one settled; round two is still queued');
});

test('deferred list: members in two tasks are read and counted together', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  assert.equal(defRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'diff', '--discriminator',
    'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]).ok, true);
  mkdirSync(join(dir, 'tasks', 'second'));
  writeFileSync(join(dir, 'tasks', 'second', 'DEFERRED-plan-plan-1.json'),
    `${JSON.stringify({
      phase: '0', trigger: 'plan', discriminator: 'plan-1', round: 1,
      findings: [defPayload().findings[0], defPayload().findings[0]],
    })}\n`);

  const both = defList(dir);
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.deepEqual(both.members.map((m) => m.path),
    ['tasks/review/DEFERRED-diff-plan-1.json', 'tasks/second/DEFERRED-plan-plan-1.json']);
  assert.equal(both.findings, 3, 'the total is summed across homes, not per home');

});

test('deferred list: an unreadable directory refuses instead of reporting an empty queue', {
  skip:
    typeof process.getuid === 'function' && process.getuid() === 0
      ? 'root bypasses mode bits'
      : false,
}, (t) => {
  const { dir } = adjRepo(t);
  assert.equal(defList(dir).ok, true);
  chmodSync(join(dir, 'tasks', 'review'), 0o000);
  try {
    const r = defList(dir);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.reason, 'unprovable-queue');
    assert.deepEqual(r.unreadable.map((u) => u.path), ['tasks/review']);
    assert.match(r.detail, /cannot be proven empty/);
    assert.equal(r._exit, 1, 'the exit code mirrors ok, so a shell arm can branch on it');
  } finally {
    chmodSync(join(dir, 'tasks', 'review'), 0o755);
  }
});

test('deferred list: a member that cannot be read lands on the same refusing list', (t) => {
  const { dir } = adjRepo(t);
  const pdir = join(dir, 'tasks', 'review');
  writeFileSync(join(pdir, 'DEFERRED-diff-plan-1.json'), '{not json\n');
  writeFileSync(join(pdir, 'DEFERRED-plan-plan-2.json'), `${JSON.stringify({
    phase: '0', trigger: 'diff', discriminator: 'plan-2', round: 1, findings: [],
  })}\n`);
  writeFileSync(join(dir, 'elsewhere.json'), `${JSON.stringify({
    phase: '0', trigger: 'plan', discriminator: 'plan-3', round: 1, findings: [],
  })}\n`);
  symlinkSync(join(dir, 'elsewhere.json'), join(pdir, 'DEFERRED-plan-plan-3.json'));

  const r = defList(dir);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unprovable-queue');
  assert.deepEqual(r.unreadable.map((u) => u.path), [
    'tasks/review/DEFERRED-diff-plan-1.json',
    'tasks/review/DEFERRED-plan-plan-2.json',
    'tasks/review/DEFERRED-plan-plan-3.json',
  ]);
  assert.match(r.unreadable[1].detail, /its own fields spell DEFERRED-diff-plan-2\.json/,
    'a member whose fields name another fire would be cleared by that fire s record');
  assert.match(r.unreadable[2].detail, /not a regular file/);
  assert.deepEqual(r.members, []);
});

test('deferred list: an ADJUDICATION symlink does not settle a member', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, defPayload());
  assert.equal(defRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'diff', '--discriminator',
    'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]).ok, true);
  writeFileSync(join(dir, 'anything.json'), '{}\n');
  symlinkSync(join(dir, 'anything.json'),
    join(join(dir, 'tasks', 'review'), 'ADJUDICATION-diff-plan-1.json'));

  const r = defList(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.members.map((m) => m.path), ['tasks/review/DEFERRED-diff-plan-1.json']);
});

test('deferred list: a task folder that is a link is refused, never followed', (t) => {
  const { dir } = adjRepo(t);
  const outside = join(dir, 'elsewhere');
  mkdirSync(outside);
  const member = join(outside, 'DEFERRED-diff-plan-1.json');
  writeFileSync(member, `${JSON.stringify({ phase: '0', trigger: 'diff', discriminator: 'plan-1', round: 1,
    findings: defPayload().findings })}\n`);
  symlinkSync(outside, join(dir, 'tasks', 'linked'));

  const listed = defList(dir);
  assert.equal(listed.ok, false, JSON.stringify(listed));
  assert.equal(listed.reason, 'unprovable-queue');
  assert.deepEqual(listed.unreadable.map((u) => u.path), ['tasks/linked']);

  assert.equal(existsSync(member), true, 'the file outside the tree was moved');
});

test('adjudication + deferred record: settling a task and rearming queues only the next round', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const fire = ['--phase', '0', '--task', 'review', '--trigger', 'diff', '--discriminator', 'plan-1',
    '--base', base, '--head', 'HEAD'];

  const queued = defRun(repo, dir, [...fire, '--payload', adjPayloadFile(repo, defPayload())]);
  assert.equal(queued.ok, true, JSON.stringify(queued));
  // The TRIAGE, in a later session, which is the whole point of the carry.
  const ruled = adjRun(repo, dir, [...fire, '--payload', adjPayloadFile(repo, adjPayload())]);
  assert.equal(ruled.ok, true, JSON.stringify(ruled));
  assert.equal(ruled.record, 'tasks/review/ADJUDICATION-diff-plan-1.json',
    'the record must land BESIDE the member it supersedes, or it supersedes nothing');
  assert.deepEqual(defList(dir).members, [], 'the task member is still queued after its ruling');

  const rearm = defRun(repo, dir, [...fire, '--round', '2',
    '--payload', adjPayloadFile(repo, defPayload(), 'round2.json')]);
  assert.equal(rearm.ok, true, JSON.stringify(rearm));
  assert.equal(rearm.record, 'tasks/review/DEFERRED-diff-plan-1-r2.json');
  assert.deepEqual(defList(dir).members.map((m) => m.round), [2],
    'round two is queued again; round one stays settled');
});

test('adjudication + deferred record: both writers name a missing task', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const fire = ['--phase', '0', '--task', 'missing', '--trigger', 'diff', '--discriminator', 'plan-1',
    '--base', base, '--head', 'HEAD'];
  for (const [face, r] of [
    ['adjudication', adjRun(repo, dir, [...fire, '--payload', adjPayloadFile(repo, adjPayload())])],
    ['deferred record', defRun(repo, dir, [...fire, '--payload', adjPayloadFile(repo, defPayload(), 'q.json')])],
  ]) {
    assert.equal(r.ok, false, `${face}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'no-task-dir');
    assert.match(r.detail, /tasks\/missing\//, face);
    assert.equal(existsSync(join(dir, 'tasks', 'missing')), false);
  }
});

// --- deferred record --repo: a story's fire over an ignored nested clone's range ----------

const CLONE_HOME = 'agile/stories/ST-20.json.records';

test('deferred record --repo: a clone range queues its member in the story\'s folder, naming the clone and its ids', (t) => {
  const { repo, dir, name, base, head, range, args } = adjCloneStory(t);
  const r = defRun(repo, dir, args(adjPayloadFile(repo, defPayload()), ['--repo', name]));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.record, `${CLONE_HOME}/DEFERRED-risk_surface-${range}.json`);
  assert.deepEqual([r.repo, r.base_id, r.head_id], [name, base, head]);
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.deepEqual([rec.repo, rec.base_id, rec.head_id], [name, base, head]);
  assert.deepEqual(rec.findings, defPayload().findings);

  // the added key must not make the queue's own reader drop the member
  const listed = defList(dir);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.members.map((m) => m.path), [r.record]);
});

test('deferred record --repo: the same range without it is refused unresolved-range and queues nothing', (t) => {
  const { repo, dir, args } = adjCloneStory(t);
  const r = defRun(repo, dir, args(adjPayloadFile(repo, defPayload())));
  assert.deepEqual([r.ok, r.reason], [false, 'unresolved-range'], JSON.stringify(r));
  assert.equal(existsSync(join(dir, CLONE_HOME)), false);
});

test('deferred record --repo: a directory that is no ignored clone is refused bad-args and queues nothing', (t) => {
  const { repo, dir, args } = adjCloneStory(t);
  mkdirSync(join(repo, 'docs'));
  const r = defRun(repo, dir, args(adjPayloadFile(repo, defPayload()), ['--repo', 'docs']));
  assert.deepEqual([r.ok, r.reason], [false, 'bad-args'], JSON.stringify(r));
  assert.equal(existsSync(join(dir, CLONE_HOME)), false);
});
