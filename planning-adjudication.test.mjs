import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLANNING, writeSprint, isEntryFile, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

/** `node:test`'s `test` when run directly, a no-op when imported. */
const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

const SPRINT = '.planning/agile/sprints/1/sprint.json';
const STORY = '.planning/agile/stories/ST-1.json';

export function adjRepo(t) {
  const repo = scratch('cad-adj-', t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  const dir = join(repo, '.planning');
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  writeFileSync(join(repo, 'src.js'), 'let x = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const baseFull = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src.js'), 'let x = 2;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const headFull = git('rev-parse', 'HEAD');
  return { repo, dir, base: baseFull.slice(0, 7), baseFull, headFull };
}

/** Run the seam with cwd INSIDE the repo - resolveRange asks git about the cwd. */
export function adjRun(repo, dir, args) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'adjudication', ...args],
      { encoding: 'utf8', cwd: repo });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

export function adjPayload(over) {
  return {
    voices: [{
      voice: 'openai',
      model: 'gpt-5',
      returned: {
        findings: [{
          file: 'src.js',
          line: 1,
          severity: 'high',
          claim: 'the "x" binding is reassigned, so C:\\tmp is read twice',
          failure_scenario: 'a second reader sees 1 where the first saw 2',
        }],
      },
      rulings: [{
        finding: 0,
        ruling: 'survived',
        claim: 'the "x" binding is reassigned, so C:\\tmp is read twice',
        failure_scenario: 'a second reader sees 1 where the first saw 2',
        fix_commit: 'abcdef1',
      }],
    }],
    ...(over || {}),
  };
}

/** Write a payload file inside the repo and answer its path. */
export function adjPayloadFile(repo, payload, name = 'payload.json') {
  const file = join(repo, name);
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  return file;
}

const adjFiles = (dir) => readdirSync(join(dir, 'tasks', 'review')).filter((f) => f.startsWith('ADJUDICATION')).sort();

/** adjPayload with its one high settled by `fix_file` in place of the commit. */
function fixFilePayload(fixFile) {
  const p = adjPayload();
  const ruling = p.voices[0].rulings[0];
  delete ruling.fix_commit;
  ruling.fix_file = fixFile;
  return p;
}

test('adjudication: fix_file naming an ignored file is accepted and stored', (t) => {
  const { repo, dir, base } = adjRepo(t);
  writeFileSync(join(repo, '.gitignore'), 'local.cfg\n');
  writeFileSync(join(repo, 'local.cfg'), 'k=1\n');
  const payload = adjPayloadFile(repo, fixFilePayload('local.cfg'));
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.entries[0].fix_file, 'local.cfg');
  assert.equal('fix_commit' in rec.entries[0], false);
});

test('adjudication: fix_file naming a tracked file is refused with its reason and writes nothing', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, fixFilePayload('src.js'));
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'fix-file-tracked');
  assert.match(r.detail, /src\.js.*tracks/);
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: the record lands beside the sibling REVIEW discriminator (AC1)', (t) => {
  const { repo, dir, baseFull, headFull, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.record, 'tasks/review/ADJUDICATION-plan-plan-1.json');
  assert.equal(r.round, 1);
  assert.deepEqual(r.counts, { raised: 1, survived: 1, downgraded: 0, refuted: 0 });
  assert.deepEqual(adjFiles(dir), ['ADJUDICATION-plan-plan-1.json']);

  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.trigger, 'plan');
  assert.equal(rec.discriminator, 'plan-1');
  assert.equal(rec.base_id, baseFull);
  assert.equal(rec.head_id, headFull);
  // The record stores NO count of its own - every figure is derived on read.
  assert.equal(rec.counts, undefined);
  assert.deepEqual(rec.voices, [{ voice: 'openai', model: 'gpt-5' }]);
  assert.equal(rec.entries.length, 1);
  assert.equal(rec.entries[0].voice, 'openai');
  assert.equal(rec.entries[0].severity, 'high');
  // VERBATIM, quoting and backslash intact.
  assert.equal(rec.entries[0].claim, adjPayload().voices[0].returned.findings[0].claim);
});

test('adjudication: every entry carries full 40-char ids from a 7-char base and a literal HEAD (AC2)', (t) => {
  const { repo, dir, base, baseFull, headFull } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.base, base);
  assert.equal(r.head, 'HEAD');
  assert.equal(r.base_id.length, 40);
  assert.equal(r.head_id.length, 40);
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  for (const e of rec.entries) {
    assert.equal(e.base_id, baseFull);
    assert.equal(e.head_id, headFull);
    assert.equal(e.base_id.length, 40);
    assert.equal(e.head_id.length, 40);
  }
});

test('adjudication: a payload whose ruling paraphrases the claim is refused, no file written (AC2)', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const bad = adjPayload();
  bad.voices[0].rulings[0].claim = 'x is reassigned';
  const payload = adjPayloadFile(repo, bad);
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-payload');
  assert.match(r.detail, /byte-identical/);
  assert.deepEqual(adjFiles(dir), []);
});

for (const spelling of ['../escaped', 'sub/plan-1', 'plan-1.json', '.', '-plan-1']) {
  test(`adjudication: a --discriminator spelled ${JSON.stringify(spelling)} is refused with NO file created`, (t) => {
    const { repo, dir, base } = adjRepo(t);
    const payload = adjPayloadFile(repo, adjPayload());
    const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
      '--discriminator', spelling, '--base', base, '--head', 'HEAD', '--payload', payload]);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.reason, 'bad-args');
    assert.match(r.detail, /--discriminator/);
    assert.deepEqual(adjFiles(dir), []);
    assert.deepEqual(readdirSync(repo).sort(), ['.git', '.planning', 'payload.json', 'src.js']);
    assert.deepEqual(readdirSync(join(dir, 'tasks')), ['review']);
  });
}

test('adjudication: a --trigger carrying a path separator is refused the same way', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', '../../etc/plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
  assert.match(r.detail, /--trigger/);
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: an unresolvable --head is refused with no file created', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'no-such-ref', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unresolved-range');
  assert.equal(r._exit, 1);
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: a re-arm passes --round 2 and round one survives byte for byte', (t) => {
  const { repo, dir, headFull } = adjRepo(t);
  const name = `plan-review-${headFull.slice(0, 16)}-1234abcd`;
  const payload = adjPayloadFile(repo, adjPayload());
  const args = (extra) => ['--phase', '0', '--task', 'review', '--trigger', 'plan', '--discriminator', name,
    '--base', 'HEAD', '--head', 'HEAD', '--payload', payload, ...extra];

  const first = adjRun(repo, dir, args(['--round', '1']));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.record, `tasks/review/ADJUDICATION-plan-${name}.json`);
  assert.deepEqual([first.base_id, first.head_id], [headFull, headFull]);
  const roundOne = readFileSync(join(dir, first.record), 'utf8');

  const second = adjPayload();
  second.voices[0].rulings[0] = {
    finding: 0,
    ruling: 'refuted',
    claim: second.voices[0].returned.findings[0].claim,
    failure_scenario: second.voices[0].returned.findings[0].failure_scenario,
    counter_evidence: { file: 'src.js', line: 1, note: 'the binding is const at head' },
  };
  const payload2 = adjPayloadFile(repo, second, 'payload-2.json');
  const r2 = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan', '--discriminator', name,
    '--base', 'HEAD', '--head', 'HEAD', '--payload', payload2, '--round', '2']);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.record, `tasks/review/ADJUDICATION-plan-${name}-r2.json`);
  assert.deepEqual(r2.counts, { raised: 1, survived: 0, downgraded: 0, refuted: 1 });

  assert.deepEqual(adjFiles(dir),
    [`ADJUDICATION-plan-${name}-r2.json`, `ADJUDICATION-plan-${name}.json`]);
  assert.equal(readFileSync(join(dir, first.record), 'utf8'), roundOne,
    'round one\'s rulings are unchanged byte for byte');
});

test('adjudication: a second fire that forgot --round is REFUSED, not merged and not overwritten', (t) => {
  const { repo, dir, headFull } = adjRepo(t);
  const name = `plan-review-${headFull.slice(0, 16)}-1234abcd`;
  const payload = adjPayloadFile(repo, adjPayload());
  const args = ['--phase', '0', '--task', 'review', '--trigger', 'plan', '--discriminator', name,
    '--base', 'HEAD', '--head', 'HEAD', '--payload', payload];

  const first = adjRun(repo, dir, args);
  assert.equal(first.ok, true, JSON.stringify(first));
  const before = readFileSync(join(dir, first.record), 'utf8');

  const again = adjRun(repo, dir, args);
  assert.equal(again.ok, false, JSON.stringify(again));
  assert.equal(again.reason, 'record-exists');
  assert.ok(again.detail.includes(first.record));
  assert.match(again.hint, /--round 2/);
  assert.equal(again._exit, 1);
  assert.deepEqual(adjFiles(dir), [`ADJUDICATION-plan-${name}.json`]);
  assert.equal(readFileSync(join(dir, first.record), 'utf8'), before,
    'the existing record is untouched byte for byte');
});

test('adjudication: a second fire on a range-named discriminator is refused with no --round to pass', (t) => {
  // the range is the identity, so --round 2 here would mint a `-r2` name no receipt resolves
  const { repo, dir, base, headFull } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const args = ['--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', `${base}-${headFull.slice(0, 7)}`,
    '--base', base, '--head', 'HEAD', '--payload', payload];
  assert.equal(adjRun(repo, dir, args).ok, true);

  assert.equal(adjRun(repo, dir, [...args, '--round', '2']).reason, 'bad-args');
  const again = adjRun(repo, dir, args);
  assert.equal(again.reason, 'record-exists', JSON.stringify(again));
  assert.match(again.hint, /do not pass --round/);
  assert.doesNotMatch(again.hint, /--round \d/);
});

test('adjudication: --task lands the record in the task\'s own home (GH-227)', (t) => {
  const { repo, dir, base } = adjRepo(t);
  mkdirSync(join(dir, 'tasks', 'a-task-slug'), { recursive: true });
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'a-task-slug',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.record,
    'tasks/a-task-slug/ADJUDICATION-risk_surface-cad-task-abc1234.json');
  assert.ok(existsSync(join(dir, r.record)), 'the record is not at the path the envelope names');
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: a task fire\'s record NAMES its slug in the body (D-07)', (t) => {
  const { repo, dir, base } = adjRepo(t);
  mkdirSync(join(dir, 'tasks', 'a-task-slug'), { recursive: true });
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'a-task-slug',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.task, 'a-task-slug');
  assert.equal(rec.phase, '0');
});

test('adjudication: a story record omits the task key', (t) => {
  const { repo, dir, base } = adjRepo(t);
  writeSprint(dir);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--sprint', SPRINT, '--story', STORY, '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal('task' in rec, false);
  assert.equal(rec.story, 'agile/stories/ST-1.json');
});

test('adjudication: --task naming no directory refuses the missing task', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'never-written',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-task-dir');
  assert.match(r.detail, /tasks\/never-written\//);
  assert.equal(existsSync(join(dir, 'tasks', 'never-written')), false);
});

test('adjudication: --task never falls back to another task directory', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'never-written',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-task-dir');
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: a --task that could reach outside its own home is refused', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  for (const slug of ['../escape', 'a/b', '.', '', '-leading']) {
    const r = adjRun(repo, dir, ['--phase', '0', '--task', slug,
      '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
      '--base', base, '--head', 'HEAD', '--payload', payload]);
    assert.equal(r.ok, false, `${JSON.stringify(slug)} was accepted: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'bad-args', `${JSON.stringify(slug)}: ${JSON.stringify(r)}`);
  }
});

test('adjudication: --phase 0 without --task is refused, even with a task directory', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--trigger', 'risk_surface',
    '--discriminator', 'cad-task-abc1234', '--base', base, '--head', 'HEAD',
    '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
  assert.match(r.hint, /--task/);
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: --task with a nonzero --phase is refused', (t) => {
  const { repo, dir, base } = adjRepo(t);
  mkdirSync(join(dir, 'tasks', 'some-slug'), { recursive: true });
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '2', '--task', 'some-slug',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
  assert.deepEqual(readdirSync(join(dir, 'tasks', 'some-slug')), []);
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: two tasks keep separate records', (t) => {
  const { repo, dir, base } = adjRepo(t);
  mkdirSync(join(dir, 'tasks', 'some-slug'), { recursive: true });
  const payload = adjPayloadFile(repo, adjPayload());
  const task = adjRun(repo, dir, ['--phase', '0', '--task', 'some-slug',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(task.ok, true, JSON.stringify(task));
  assert.equal(task.record,
    'tasks/some-slug/ADJUDICATION-risk_surface-cad-task-abc1234.json');

  const other = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.equal(other.record, 'tasks/review/ADJUDICATION-plan-plan-1.json');
});

test('adjudication: a SYMLINKED tasks/ is refused, not followed out of the tree', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const outside = join(repo, 'elsewhere');
  mkdirSync(join(outside, 'a-task-slug'), { recursive: true });
  rmSync(join(dir, 'tasks'), { recursive: true });
  symlinkSync(outside, join(dir, 'tasks'));
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'a-task-slug',
    '--trigger', 'risk_surface', '--discriminator', 'cad-task-abc1234',
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-task-dir');
  assert.deepEqual(readdirSync(join(outside, 'a-task-slug')), [],
    'the record was written through the symlink');
});

test('adjudication: a symlink in place of a task directory is refused', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const outside = join(repo, 'elsewhere');
  mkdirSync(outside);
  symlinkSync(outside, join(dir, 'tasks', 'linked'));
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'linked', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-task-dir');
  assert.deepEqual(readdirSync(outside), []);
});

test('adjudication: a symlinked story records folder is refused', (t) => {
  const { repo, dir, base } = adjRepo(t);
  writeSprint(dir);
  const outside = join(repo, 'elsewhere');
  mkdirSync(outside);
  symlinkSync(outside, join(repo, STORY + '.records'));
  const payload = adjPayloadFile(repo, adjPayload());
  const r = adjRun(repo, dir, ['--sprint', SPRINT, '--story', STORY, '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'records-unusable');
  assert.deepEqual(readdirSync(outside), [], 'the record was written through the symlink');
});

test('adjudication: an absent --payload is bad-args, never a read of stdin', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-args');
  assert.match(r.detail, /--payload/);
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: a payload file that was never written is no-payload, not a record', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD',
    '--payload', join(repo, 'never-written.json')]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-payload');
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: --round 0 and a non-numeric round are refused', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const payload = adjPayloadFile(repo, adjPayload());
  for (const round of ['0', '-1']) {
    const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
      '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD',
      '--payload', payload, '--round', round]);
    assert.equal(r.ok, false, `--round ${round}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'bad-args');
  }
  assert.deepEqual(adjFiles(dir), []);
});

test('adjudication: a citation absent at head is MARKED and still stored, the present one is not (AC5)', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const two = adjPayload();
  const findings = two.voices[0].returned.findings;
  // One citation present at head (`src.js`), one that is not.
  findings.push({
    file: 'deleted/gone.js',
    line: 12,
    severity: 'medium',
    claim: 'the helper is never called',
    failure_scenario: 'dead code ships',
  });
  two.voices[0].rulings.push({
    finding: 1,
    ruling: 'downgraded',
    claim: findings[1].claim,
    failure_scenario: findings[1].failure_scenario,
  });
  const payload = adjPayloadFile(repo, two);
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.citations, { checked: true, missing: 1 });

  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.entries.length, 2);
  assert.deepEqual(rec.entries.map((e) => e.file), ['src.js', 'deleted/gone.js']);
  assert.equal(rec.entries[0].citation_missing, undefined);
  assert.equal(rec.entries[1].citation_missing, true);
  assert.deepEqual(rec.citations, { checked: true });
  assert.deepEqual(r.counts, { raised: 2, survived: 1, downgraded: 1, refuted: 0 });
});

test('adjudication: a citation pointing outside the repository is marked, never a crash (AC5)', (t) => {
  const { repo, dir, base } = adjRepo(t);
  const escaped = adjPayload();
  escaped.voices[0].returned.findings[0].file = '../outside/secrets.env';
  const payload = adjPayloadFile(repo, escaped);
  const r = adjRun(repo, dir, ['--phase', '0', '--task', 'review', '--trigger', 'plan',
    '--discriminator', 'plan-1', '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.citations, { checked: true, missing: 1 });
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.entries.length, 1);
  assert.equal(rec.entries[0].citation_missing, true);
});

function receiptRepo(t) {
  const repo = scratch('cad-receipt-', t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  git('config', 'commit.gpgsign', 'false');
  const dir = join(repo, '.planning');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'),
    JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ['secrets'] } } } }));
  writeFileSync(join(repo, 'README.md'), 'start\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(repo, 'src', 'secrets'), { recursive: true });
  writeFileSync(join(repo, 'src', 'secrets', 'vault.ts'), 'export const K = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const head = git('rev-parse', 'HEAD');
  plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'lifecycle', '--event', 'phase_start', '--sha', head.slice(0, 7)]);
  return { repo, dir, base, head };
}

function plRun(repo, dir, args) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, ...args], {
      encoding: 'utf8',
      cwd: repo,
      env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(tmpdir(), 'cad-receipt-no-global.json') },
    });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

test('risk-check status: a stopped re-check spends the round without settling the range', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  const recorded = plRun(repo, dir, ['risk-check', 'run', ...range]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  assert.ok(recorded.matches.some((m) => m.category === 'secrets'),
    `the fixture range matched no secrets surface: ${JSON.stringify(recorded.matches)}`);

  // Recorded but unfired: the detector ran, nothing says the review did.
  const before = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.reason, 'risk-fire-missing');
  assert.equal(before.plans[0].state, 'unfired');

  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'rearm', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head]);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));

  const spent = plRun(repo, dir, ['rearm-count', '--phase', '0', '--trigger', 'risk_surface', '--base', base, '--sha', head]);
  assert.deepEqual(spent, { ok: true, spent: 1, _exit: 0 });
  assert.equal(plRun(repo, dir, ['risk-check', 'status', ...range]).reason, 'risk-fire-missing');
  const done = plRun(repo, dir, ['trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'gate_pass',
    '--trigger', 'risk_surface', '--plan', '1', '--base', base, '--sha', head, '--survivors', '0']);
  assert.equal(done.written, true);
  const after = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');
});

test('risk-check status: the acceptance is FIRE_RECEIPTS membership, not any outcome event', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];
  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);

  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'other', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head]);
  assert.equal(receipt.ok, true, 'the trace takes any event name - it is the READER that judges');

  const r = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'risk-fire-missing');
  assert.equal(r.plans[0].state, 'unfired');
  assert.match(r.hint, /adjudication, gate_pass, override/, 'the hint no longer names the receipt vocabulary it demands');
});

function survivedPayload(severity, over) {
  const claim = 'the vault key is read before the session guard runs';
  const failure_scenario = 'a caller with no session reads the key';
  return {
    voices: [{
      voice: 'openai',
      model: 'gpt-5',
      returned: {
        findings: [{
          file: 'src/secrets/vault.ts', line: 1, severity, claim, failure_scenario,
        }],
      },
      rulings: [{ finding: 0, ruling: 'survived', claim, failure_scenario, ...(over || {}) }],
    }],
  };
}

/** Write a payload beside the repo and answer its path. */
function survivedPayloadFile(repo, name, payload) {
  const file = join(repo, name);
  writeFileSync(file, `${JSON.stringify(payload)}\n`);
  return file;
}

test('GH-159: a blocking fire whose highest finding is a survived MEDIUM settles end to end', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  const recorded = plRun(repo, dir, ['risk-check', 'run', ...range]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));

  const before = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.plans[0].state, 'unfired');

  // The whole of what the adjudicator held: one medium, confirmed, unfixed.
  const payload = survivedPayloadFile(repo, 'gh159-payload.json', survivedPayload('medium'));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, `${JSON.stringify(rec)} - this is the refusal GH-159 reports`);
  assert.deepEqual(rec.counts, { raised: 1, survived: 1, downgraded: 0, refuted: 0 });

  // The seam's OWN figures, never numbers typed beside them.
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(receipt.ok, true, `${JSON.stringify(receipt)} - recountReceipt read the stored `
    + 'rulings and disagreed with the envelope that produced them');

  const after = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');

  const stored = JSON.parse(readFileSync(join(dir, rec.record), 'utf8'));
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0].ruling, 'survived');
  assert.equal(stored.entries[0].severity, 'medium');
  assert.equal('fix_commit' in stored.entries[0], false,
    'a confirmed-unfixed medium has no commit to name');
});

function mixedRulingPayload(overDowngraded) {
  const findings = [
    { file: 'src/secrets/vault.ts', line: 1, severity: 'blocker',
      claim: 'the vault key is read before the session guard runs',
      failure_scenario: 'a caller with no session reads the key' },
    { file: 'src/secrets/vault.ts', line: 2, severity: 'high',
      claim: 'the retry loop re-sends the credential on a 500',
      failure_scenario: 'a proxy log keeps a copy of the credential' },
    { file: 'src/secrets/vault.ts', line: 3, severity: 'medium',
      claim: 'the config path is joined without being normalized',
      failure_scenario: 'a traversal segment escapes the planning root' },
  ];
  const verbatim = (i) => ({
    finding: i, claim: findings[i].claim, failure_scenario: findings[i].failure_scenario,
  });
  return {
    voices: [{
      voice: 'openai',
      model: 'gpt-5',
      returned: { findings },
      rulings: [
        { ...verbatim(0), ruling: 'survived', overridden: true },
        { ...verbatim(1), ruling: 'downgraded', ...(overDowngraded || {}) },
        { ...verbatim(2),
          ruling: 'refuted',
          counter_evidence: { file: 'src/secrets/vault.ts', line: 1, note: 'the guard runs first' } },
      ],
    }],
  };
}

test('RSK-08: both refusals land where they are stated, over a mixed-ruling fixture end to end', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  const taskDir = join(dir, 'tasks', 'review');
  mkdirSync(taskDir, { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];
  const adjudicate = (payloadFile) => plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review',
    '--trigger', 'risk_surface', '--discriminator', 'plan-1',
    '--base', base, '--head', head, '--payload', payloadFile]);
  const records = () => readdirSync(taskDir).filter((n) => n.startsWith('ADJUDICATION-'));

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);

  // 1. Task 1's guard: an unspendable fix_commit on the DOWNGRADED entry.
  const bad = adjudicate(survivedPayloadFile(repo, 'mixed-bad.json',
    mixedRulingPayload({ fix_commit: 'not-a-sha' })));
  assert.equal(bad.ok, false, `${JSON.stringify(bad)} - on the pre-hoist tree this returned `
    + 'ok:true and stored the string');
  assert.match(bad.detail, /fix_commit/);
  assert.match(bad.detail, /downgraded/,
    'the refusal names the ruling as well as the field, which is what a coordinator needs to '
    + 'find the entry in a three-ruling payload');
  assert.deepEqual(records(), [], 'a refused adjudication writes no record');

  const fixCommit = head.slice(0, 7);
  const rec = adjudicate(survivedPayloadFile(repo, 'mixed-good.json',
    mixedRulingPayload({ fix_commit: fixCommit })));
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.deepEqual(rec.counts, { raised: 3, survived: 1, downgraded: 1, refuted: 1 });

  const stored = JSON.parse(readFileSync(join(dir, rec.record), 'utf8'));
  assert.deepEqual(stored.entries.map((e) => e.ruling), ['survived', 'downgraded', 'refuted']);
  assert.equal(stored.entries[0].severity, 'blocker');
  assert.equal(stored.entries[0].overridden, true);
  assert.equal('fix_commit' in stored.entries[0], false);
  assert.equal(stored.entries[1].fix_commit, fixCommit);
  assert.equal('overridden' in stored.entries[1], false);

  const before = traceLines(dir).length;
  const settled = ['--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)];
  const silent = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head, ...settled]);
  assert.equal(silent.ok, false, JSON.stringify(silent));
  assert.match(silent.detail, /blocker or high/);
  assert.equal(traceLines(dir).length, before, 'nothing was appended');

  // 4. The accepted shape, and the range settles.
  const reason = join(repo, 'mixed-reason.txt');
  writeFileSync(reason, 'the vault path is unreachable this release; shipping behind a flag\n');
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'override', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head, '--detail-file', reason, ...settled]);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));

  const after = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');
});

function traceLines(dir) {
  let text = '';
  try { text = readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
}

test('RSK-08: a REASONLESS receipt over a record holding a cleared halt is refused', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);
  const payload = survivedPayloadFile(repo, 'silent-override-payload.json',
    survivedPayload('blocker', { overridden: true }));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  const before = traceLines(dir).length;
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(receipt.ok, false, JSON.stringify(receipt));
  assert.match(receipt.detail, new RegExp(rec.record.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    'the refusal names the RECORD it read, so a caller can open the thing that contradicts it');
  assert.match(receipt.detail, /blocker or high/);
  assert.doesNotMatch(receipt.detail, /gate_pass|override|rearm|adjudication/,
    'the refusal is a record/receipt CONTRADICTION and is never keyed to an event name - this '
    + 'seam states it carries no runtime refusal keyed to an event, and the first one would be '
    + 'read as drift and deleted');
  assert.equal(traceLines(dir).length, before, 'a refused append writes nothing');

  const reason = join(repo, 'silent-override-reason.txt');
  writeFileSync(reason, 'shipping behind a flag; the vault path is unreachable this release\n');
  const explained = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'override', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head, '--detail-file', reason,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(explained.ok, true, JSON.stringify(explained));
  assert.equal(traceLines(dir).length, before + 1);
});

test('LND-02: a cleared halt that ALSO names a fix commit takes a reasonless receipt', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);
  const payload = survivedPayloadFile(repo, 'fixed-override-payload.json',
    survivedPayload('blocker', { overridden: true, fix_commit: head.slice(0, 7) }));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  const stored = JSON.parse(readFileSync(join(dir, rec.record), 'utf8'));
  assert.equal(stored.entries[0].overridden, true);
  assert.equal(stored.entries[0].fix_commit, head.slice(0, 7));

  const before = traceLines(dir).length;
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  assert.equal(traceLines(dir).length, before + 1, 'the reasonless receipt was appended');
  assert.equal(plRun(repo, dir, ['risk-check', 'status', ...range]).plans[0].state, 'recorded');
});

test('RSK-08: a FIGURELESS receipt cannot settle the range at all', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);
  const payload = survivedPayloadFile(repo, 'figureless-override-payload.json',
    survivedPayload('blocker', { overridden: true }));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  // Every join key a documented receipt carries, and not one settled figure.
  const before = traceLines(dir).length;
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head]);
  assert.equal(receipt.ok, false, JSON.stringify(receipt));
  assert.equal(receipt.reason, 'bad-args');
  for (const flag of ['--survivors', '--downgraded', '--refuted']) {
    assert.match(receipt.detail, new RegExp(flag),
      'the refusal names the flags the caller has to add, or it is a rule with no repair');
  }
  assert.match(receipt.detail, /gate_pass/);
  assert.ok(receipt.hint, 'a refusal a user reads names the next step');
  assert.equal(traceLines(dir).length, before, 'a refused append writes nothing');

  const unsettled = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(unsettled.ok, false, JSON.stringify(unsettled));
  assert.equal(unsettled.reason, 'risk-fire-missing');
  assert.equal(unsettled.plans[0].state, 'unfired');

  const reason = join(repo, 'figureless-override-reason.txt');
  writeFileSync(reason, 'shipping behind a flag; the vault path is unreachable this release\n');
  const explained = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'override', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head, '--detail-file', reason,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(explained.ok, true, JSON.stringify(explained));
  assert.equal(traceLines(dir).length, before + 1);
  assert.equal(plRun(repo, dir, ['risk-check', 'status', ...range]).plans[0].state, 'recorded');
});

test('RSK-08: the guard cannot be discharged by dropping one settled figure', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);
  const payload = survivedPayloadFile(repo, 'partial-override-payload.json',
    survivedPayload('high', { overridden: true }));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  const before = traceLines(dir).length;
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded)]);
  assert.equal(receipt.ok, false, JSON.stringify(receipt));
  assert.match(receipt.detail, /blocker or high/);
  assert.equal(traceLines(dir).length, before, 'a refused append writes nothing');
});

test('RSK-08: an UNREADABLE record over a partial settle line is refused, never passed', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);
  const payload = survivedPayloadFile(repo, 'edited-record-payload.json',
    survivedPayload('blocker', { overridden: true }));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  const file = join(dir, rec.record);
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, 40));
  assert.throws(() => JSON.parse(readFileSync(file, 'utf8')), 'the fixture record is unreadable');

  const before = traceLines(dir).length;
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded)]);
  assert.equal(receipt.ok, false, JSON.stringify(receipt));
  assert.equal(receipt.reason, 'bad-record');
  assert.match(receipt.detail, new RegExp(rec.record.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    'the refusal names the FILE it could not read, which is what a caller acts on here');
  assert.doesNotMatch(receipt.detail, /gate_pass|override|rearm|adjudication/,
    'still a record/receipt contradiction, never keyed to an event name');
  assert.equal(traceLines(dir).length, before, 'a refused append writes nothing');
});

test('RSK-08: a record holding NO cleared halt takes a reasonless receipt unchanged', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  assert.equal(plRun(repo, dir, ['risk-check', 'run', ...range]).ok, true);
  const payload = survivedPayloadFile(repo, 'no-override-payload.json',
    survivedPayload('medium'));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));

  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  assert.equal(plRun(repo, dir, ['risk-check', 'status', ...range]).plans[0].state, 'recorded');
});

test('an OVERRIDDEN blocking fire settles end to end, with the record present rather than absent', (t) => {
  const { repo, dir, base, head } = receiptRepo(t);
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  const range = ['--phase', '0', '--plan', '1', '--base', base, '--head', head];

  const recorded = plRun(repo, dir, ['risk-check', 'run', ...range]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));

  const payload = survivedPayloadFile(repo, 'override-payload.json',
    survivedPayload('blocker', { overridden: true }));
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', 'review', '--trigger', 'risk_surface',
    '--discriminator', 'plan-1', '--base', base, '--head', head, '--payload', payload]);
  assert.equal(rec.ok, true, `${JSON.stringify(rec)} - an override has no commit to name, and `
    + 'inventing one is the thing the marker exists to make unnecessary');
  assert.deepEqual(rec.counts, { raised: 1, survived: 1, downgraded: 0, refuted: 0 });

  const reason = join(repo, 'override-reason.txt');
  writeFileSync(reason, 'shipping behind a flag; the vault path is unreachable this release\n');
  const receipt = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'override', '--trigger', 'risk_surface',
    '--plan', '1', '--base', base, '--sha', head, '--detail-file', reason,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));

  const after = plRun(repo, dir, ['risk-check', 'status', ...range]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');

  const stored = JSON.parse(readFileSync(join(dir, rec.record), 'utf8'));
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0].ruling, 'survived');
  assert.equal(stored.entries[0].severity, 'blocker');
  assert.equal(stored.entries[0].overridden, true);
  assert.equal('fix_commit' in stored.entries[0], false,
    'the override settle point produces a reason on the receipt and no commit, so a SHA here '
    + 'could only have been fabricated');
});

function taskFireRepo(t, slug = 'a-task-slug') {
  const { repo, dir, base, headFull } = adjRepo(t);
  mkdirSync(join(dir, 'tasks', slug), { recursive: true });
  const payload = adjPayloadFile(repo, adjPayload());
  const rec = plRun(repo, dir, ['adjudication', '--phase', '0', '--task', slug,
    '--trigger', 'risk_surface', '--discriminator', `cad-task-${headFull.slice(0, 7)}`,
    '--base', base, '--head', 'HEAD', '--payload', payload]);
  assert.equal(rec.ok, true, JSON.stringify(rec));
  return { repo, dir, base, head: headFull, rec };
}

test('D-04: a WRONG count on a task settlement is refused', (t) => {
  const { repo, dir, base, head } = taskFireRepo(t);
  const before = traceLines(dir).length;
  const r = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--base', base, '--sha', head, '--survivors', '999', '--downgraded', '0', '--refuted', '0']);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'count-disagreement');
  assert.match(r.detail, /tasks\/a-task-slug\//,
    'the refusal names the record it counted, which is the file the caller has to open');
  assert.equal(traceLines(dir).length, before, 'a refused receipt was appended anyway');
});

test('D-04: the figures the seam returned settle the same task fire', (t) => {
  const { repo, dir, base, head, rec } = taskFireRepo(t);
  const before = traceLines(dir).length;
  const r = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--base', base, '--sha', head,
    '--survivors', String(rec.counts.survived),
    '--downgraded', String(rec.counts.downgraded),
    '--refuted', String(rec.counts.refuted)]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(traceLines(dir).length, before + 1, 'the accepted receipt was not appended');
});

function reAnchoredFire(t) {
  const { repo, dir, base, head } = receiptRepo(t);
  const anchor = head.slice(0, 7);
  const recorded = plRun(repo, dir, ['risk-check', 'run', '--phase', '0', '--plan', '1',
    '--base', base, '--head', head]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  assert.ok(recorded.matches.some((m) => m.category === 'secrets'),
    `the fixture range matched no secrets surface: ${JSON.stringify(recorded.matches)}`);
  const second = plRun(repo, dir, ['trace', 'append', '--phase', '0',
    '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'deadbee']);
  assert.equal(second.ok, true, JSON.stringify(second));
  return { repo, dir, base, head, anchor };
}

/** The settle receipt for that fire, plus whatever extra args a case needs. */
const anchoredReceipt = (base, head, ...extra) => ['trace', 'append', '--phase', '0',
  '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
  '--plan', '1', '--base', base, '--sha', head,
  '--survivors', '0', '--downgraded', '0', '--refuted', '0', ...extra];

test('D-01: a receipt naming the earlier window settles the fire that ran in it', (t) => {
  const { repo, dir, base, head, anchor } = reAnchoredFire(t);
  const before = plRun(repo, dir, ['risk-check', 'status', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.reason, 'risk-fire-missing');
  assert.equal(before.plans[0].state, 'unfired');

  const receipt = plRun(repo, dir, anchoredReceipt(base, head, '--anchor', anchor));
  assert.equal(receipt.ok, true, JSON.stringify(receipt));

  const after = plRun(repo, dir, ['risk-check', 'status', '--phase', '0', '--plan', '1', '--base', base, '--head', head]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.plans[0].state, 'recorded');
});

function twoFiredRanges(t) {
  const repo = scratch('cad-two-ranges-', t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  git('config', 'commit.gpgsign', 'false');
  const dir = join(repo, '.planning');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'),
    JSON.stringify({ review: { triggers: { risk_surface: { surfaces: ['secrets'] } } } }));
  const commit = (msg, write) => { write(); git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
  const b0 = commit('base', () => writeFileSync(join(repo, 'README.md'), 'start\n'));
  const c1 = commit('first risky', () => {
    mkdirSync(join(repo, 'src', 'secrets'), { recursive: true });
    writeFileSync(join(repo, 'src', 'secrets', 'vault.ts'), 'export const K = 1;\n');
  });
  const c2 = commit('unrelated', () => writeFileSync(join(repo, 'README.md'), 'start\nmore\n'));
  const c3 = commit('second risky', () => writeFileSync(join(repo, 'src', 'secrets', 'other.ts'), 'export const J = 2;\n'));

  writeSprint(dir, [{ range: [{ first: b0, last: c1 }, { first: c2, last: c3 }] }]);
  plRun(repo, dir, ['trace', 'append', '--sprint', SPRINT,
    '--family', 'lifecycle', '--event', 'phase_start', '--sha', c3.slice(0, 7)]);
  for (const [base, head] of [[b0, c1], [c2, c3]]) {
    const rec = plRun(repo, dir, ['risk-check', 'run', '--sprint', SPRINT, '--story', STORY,
      '--base', base, '--head', head]);
    assert.equal(rec.ok, true, JSON.stringify(rec));
    assert.ok(rec.matches.some((m) => m.category === 'secrets'),
      `range ${base}..${head} matched no secrets surface: ${JSON.stringify(rec.matches)}`);
  }
  return { repo, dir, first: [b0, c1], second: [c2, c3] };
}

const authorizedOverride = (base, head, id) => ['trace', 'append', '--sprint', SPRINT,
  '--family', 'outcome', '--event', 'override', '--trigger', 'risk_surface', '--story', STORY,
  '--base', base, '--sha', head, '--survivors', '1', '--downgraded', '0', '--refuted', '0',
  '--authorization-id', id, '--detail', 'the engineer accepted this risk once, standing'];

test('D-03: one authorization id does NOT let a receipt settle a second range', (t) => {
  const { repo, dir, first, second } = twoFiredRanges(t);
  const AUTH = 'auth-9';

  const a = plRun(repo, dir, authorizedOverride(first[0], first[1], AUTH));
  assert.equal(a.ok, true, JSON.stringify(a));
  const b = plRun(repo, dir, authorizedOverride(first[0], first[1], AUTH));
  assert.equal(b.ok, true, JSON.stringify(b));
  const labelled = traceLines(dir).filter((e) => e.authorization_id === AUTH);
  assert.equal(labelled.length, 2, 'both receipts carry the shared authorization id');

  const still = plRun(repo, dir, ['risk-check', 'status', '--sprint', SPRINT]);
  assert.equal(still.ok, false, JSON.stringify(still));
  assert.equal(still.reason, 'risk-fire-missing');
  assert.deepEqual(still.plans.map((p) => p.state), ['recorded', 'unfired']);

  const c = plRun(repo, dir, authorizedOverride(second[0], second[1], AUTH));
  assert.equal(c.ok, true, JSON.stringify(c));
  const after = plRun(repo, dir, ['risk-check', 'status', '--sprint', SPRINT]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.deepEqual(after.plans.map((p) => p.state), ['recorded', 'recorded']);
});

// --- adjudication --repo: a story's fire over an ignored nested clone's range ------------

const CLONE = 'clone';
const CLONE_SPRINT = '.planning/agile/sprints/1/sprint.json';
const CLONE_STORY = '.planning/agile/stories/ST-20.json';
const CLONE_HOME = 'agile/stories/ST-20.json.records';

export function adjCloneStory(t) {
  const repo = scratch('cad-adj-clone-', t);
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (cwd, rel, body) => {
    writeFileSync(join(cwd, rel), body);
    git(cwd, 'add', '--', rel);
    git(cwd, 'commit', '-q', '-m', `add ${rel}`);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const init = (cwd) => {
    git(cwd, 'init', '-q');
    for (const kv of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) git(cwd, 'config', ...kv);
  };
  init(repo);
  const dir = join(repo, '.planning');
  mkdirSync(join(dir, 'agile', 'sprints', '1'), { recursive: true });
  mkdirSync(join(dir, 'agile', 'stories'), { recursive: true });
  assert.equal(markAgile(dir).ok, true);
  writeFileSync(join(repo, CLONE_SPRINT), '{}\n');
  writeFileSync(join(repo, CLONE_STORY), '{}\n');
  writeFileSync(join(repo, '.gitignore'), `/${CLONE}/\n`);
  git(repo, 'add', '--', '.gitignore');
  commit(repo, 'proj-only.js', 'let p = 1;\n');

  const clone = join(repo, CLONE);
  mkdirSync(clone);
  init(clone);
  const base = commit(clone, 'src.js', 'let x = 1;\n');
  commit(clone, 'src.js', 'let x = 2;\n');
  const head = commit(clone, 'clone-only.js', 'let c = 1;\n');
  const range = `${base.slice(0, 7)}-${head.slice(0, 7)}`;
  const args = (payload, extra = []) => ['--sprint', CLONE_SPRINT, '--story', CLONE_STORY, '--trigger', 'risk_surface',
    '--discriminator', range, '--base', base, '--head', head, '--payload', payload, ...extra];
  return { repo, dir, name: CLONE, clone, base, head, range, args };
}

/** adjPayload with its one finding citing `file`. */
function citingPayload(file) {
  const p = adjPayload();
  p.voices[0].returned.findings[0].file = file;
  return p;
}

test('adjudication --repo: a clone range leaves its record in the story\'s folder, naming the clone and its two ids', (t) => {
  const { repo, dir, name, clone, base, head, range, args } = adjCloneStory(t);
  const before = readdirSync(clone).sort();
  const r = adjRun(repo, dir, args(adjPayloadFile(repo, adjPayload()), ['--repo', name]));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.record, `${CLONE_HOME}/ADJUDICATION-risk_surface-${range}.json`);
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.deepEqual([rec.repo, rec.base_id, rec.head_id], [name, base, head]);
  assert.deepEqual(readdirSync(clone).sort(), before, 'the clone\'s working tree gained a file');
});

test('adjudication --repo: the same range without it is refused unresolved-range and writes nothing', (t) => {
  const { repo, dir, args } = adjCloneStory(t);
  const r = adjRun(repo, dir, args(adjPayloadFile(repo, adjPayload())));
  assert.deepEqual([r.ok, r.reason], [false, 'unresolved-range'], JSON.stringify(r));
  assert.equal(existsSync(join(dir, CLONE_HOME)), false);
});

test('adjudication --repo: a cited file only the clone holds is found, not marked missing', (t) => {
  const { repo, dir, name, args } = adjCloneStory(t);
  const r = adjRun(repo, dir, args(adjPayloadFile(repo, citingPayload('clone-only.js')), ['--repo', name]));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.citations, { checked: true, missing: 0 });
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.entries.some((e) => e.citation_missing), false);
});

test('adjudication --repo: a cited file only the project tracks is marked citation_missing', (t) => {
  const { repo, dir, name, args } = adjCloneStory(t);
  const r = adjRun(repo, dir, args(adjPayloadFile(repo, citingPayload('proj-only.js')), ['--repo', name]));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.citations, { checked: true, missing: 1 });
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.entries[0].citation_missing, true);
});

test('adjudication --repo: a fix_file the clone does not track is accepted though the project tracks it', (t) => {
  const { repo, dir, name, args } = adjCloneStory(t);
  const p = adjPayload();
  const ruling = p.voices[0].rulings[0];
  delete ruling.fix_commit;
  ruling.fix_file = 'proj-only.js';
  const r = adjRun(repo, dir, args(adjPayloadFile(repo, p), ['--repo', name]));
  assert.equal(r.ok, true, JSON.stringify(r));
  const rec = JSON.parse(readFileSync(join(dir, r.record), 'utf8'));
  assert.equal(rec.entries[0].fix_file, 'proj-only.js');
});
