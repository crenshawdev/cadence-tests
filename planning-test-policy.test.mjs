// Zero-dep tests for `planning.mjs test-policy`. Run:
// node --test tests/planning-test-policy.test.mjs
//
// Fixtures are a project root holding a `.planning/config.json` and, where a
// check needs them, workflow files and a git repository. Nothing here runs an
// accepted command (D-03) or reaches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLANNING, scratch } from './planning.test.mjs';
import { stub } from './issue-check.test.mjs';

const POLICY = join('.github', 'cadence', 'coverage-policy.json');

/** A project root whose repo config holds `testing` (and `git`, when given), gone when test `t` ends. */
function project(t, testing, git) {
  const root = scratch('cad-testpolicy-', t);
  mkdirSync(join(root, '.planning'));
  writeFileSync(join(root, '.planning', 'config.json'),
    JSON.stringify({ ...(testing ? { testing } : {}), ...(git ? { git } : {}) }));
  return root;
}

/** One seam call, parsed. The user-global layer is pointed at a file that
 *  does not exist, so no machine's own config reaches the fixture. */
function policy(args, root, env) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, 'test-policy', ...args, '--root', root], {
      encoding: 'utf8',
      env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(root, 'no-global.json'), ...env },
    });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

test('render writes the config\'s values with the schema defaults filled, byte-identically on a re-render', (t) => {
  const root = project(t, { scope: 'integrated', coverage: { lines: 90, commands: ['npm run cov -- --lines={lines}'] }, required_jobs: ['test'] });
  const r = policy(['render'], root);
  assert.equal(r.ok, true);
  assert.equal(r.file, POLICY);
  const first = readFileSync(join(root, POLICY), 'utf8');
  assert.deepEqual(JSON.parse(first), {
    scope: 'integrated',
    coverage: { lines: 90, branches: 85, statements: 0, include: [], exclude: [], commands: ['npm run cov -- --lines={lines}'] },
    strong_areas: [],
    required_jobs: ['test'],
  });
  assert.ok(first.endsWith('}\n'));
  policy(['render'], root);
  assert.equal(readFileSync(join(root, POLICY), 'utf8'), first);
});

test('render refuses with a hint when no policy was accepted, and writes nothing', (t) => {
  const root = project(t, { coverage: { lines: 90 } });
  const r = policy(['render'], root);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-policy');
  assert.match(r.hint, /\/cad-config --testing/);
  assert.equal(existsSync(join(root, POLICY)), false);
  assert.equal(policy(['bogus'], root).reason, 'usage');
});

// --- check: the config, the committed file and the workflow files ----------

const COMMAND = 'node --test --test-coverage-lines={lines} --test-coverage-branches={branches}';

/** The workflow step that runs COMMAND at 90 and 80, folded over three lines
 *  the way a YAML `>` scalar is, so normalization is exercised by every arm. */
const WORKFLOW = `jobs:
  coverage:
    steps:
      - run: >
          node --test
          --test-coverage-lines=90
          --test-coverage-branches=80
`;

/** A rendered project whose config, file and workflow agree. `workflow` and
 *  `git` override the defaults; `src/a.js` is tracked so the include glob matches. */
function agreeing(t, { workflow = WORKFLOW, git = { forge_provider: 'github' }, tracked = true } = {}) {
  const root = project(t, {
    scope: 'focused',
    coverage: { lines: 90, branches: 80, include: ['src/**'], commands: [COMMAND] },
    required_jobs: ['coverage'],
  }, git);
  execFileSync('git', ['-C', root, 'init', '-q']);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.js'), '');
  execFileSync('git', ['-C', root, 'add', 'src/a.js']);
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(root, '.github', 'workflows', 'test.yml'), workflow);
  assert.equal(policy(['render'], root).ok, true);
  if (tracked) execFileSync('git', ['-C', root, 'add', POLICY]);
  return root;
}

test('check passes on an agreeing project', (t) => {
  const root = agreeing(t);
  const r = policy(['check'], root);
  assert.deepEqual([r.ok, r.accepted, r.enforcement, r.gate_found, r.problems],
    [true, true, 'available', true, []]);
});

test('check --commit takes config, coverage, tracked globs and workflows from one tree', (t) => {
  const root = agreeing(t);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('add', '-A');
  git('commit', '-qm', 'policy');
  const commit = git('rev-parse', 'HEAD');
  // the policy at the commit is its policy file; the forge keys are the project's settings as they stand now
  for (const file of [POLICY, '.github/workflows/test.yml']) writeFileSync(join(root, file), '{}');
  git('rm', '-q', '--cached', 'src/a.js');
  const index = git('ls-files', '--stage');
  const r = policy(['check', '--commit', commit, '--base', 'HEAD'], root);
  assert.deepEqual([r.ok, r.commit, r.gate_found, r.base.changes], [true, commit, true, []]);
  assert.equal(git('ls-files', '--stage'), index);
  assert.equal(policy(['check', '--commit', 'missing'], root).reason, 'bad-ref');
});

test('check fails on a threshold mismatch between the config and the file', (t) => {
  const root = agreeing(t);
  const config = join(root, '.planning', 'config.json');
  const edited = JSON.parse(readFileSync(config, 'utf8'));
  edited.testing.coverage.lines = 95;
  writeFileSync(config, JSON.stringify(edited));
  const r = policy(['check'], root);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'policy-disagrees');
  assert.match(r.detail, /testing\.coverage\.lines is 95 in the config and 90 in/);
});

test('check fails on an accepted command that only a comment holds, and the gate is not found', (t) => {
  const root = agreeing(t, { workflow: WORKFLOW.replace(/^( {10}.*)$/gm, '#$1').replace('- run: >', '- run: echo') });
  const r = policy(['check'], root);
  assert.equal(r.ok, false);
  assert.equal(r.gate_found, false);
  assert.match(r.detail, /accepted command "node --test/);
});

test('check fails when GitHub enforcement has no coverage command while a threshold is above 0', (t) => {
  const root = agreeing(t);
  const config = join(root, '.planning', 'config.json');
  const edited = JSON.parse(readFileSync(config, 'utf8'));
  edited.testing.coverage.commands = [];
  writeFileSync(config, JSON.stringify(edited));
  assert.equal(policy(['render'], root).ok, true);
  const r = policy(['check'], root);
  assert.equal(r.ok, false);
  assert.equal(r.gate_found, false);
  assert.match(r.detail, /testing\.coverage\.commands is empty/);
});

test('check reports enforcement unavailable off GitHub, and names a missing file', (t) => {
  const root = agreeing(t, { git: { forge_provider: 'gitlab' }, workflow: 'jobs: {}\n', tracked: false });
  const r = policy(['check'], root);
  assert.deepEqual([r.ok, r.enforcement, r.gate_found], [true, 'unavailable', null]);
  assert.match(r.note, /"gitlab"/);
  rmSync(join(root, POLICY));
  const gone = policy(['check'], root);
  assert.equal(gone.ok, false);
  assert.match(gone.detail, /coverage-policy\.json is missing/);
});

test('check fails on a policy file git does not track, because CI and --base cannot read it', (t) => {
  const r = policy(['check'], agreeing(t, { tracked: false }));
  assert.deepEqual([r.ok, r.gate_found], [false, false]);
  assert.match(r.detail, /not tracked by git/);
});

test('check on a project with no accepted policy says so and points at /cad-config --testing', (t) => {
  const r = policy(['check'], project(t, null));
  assert.deepEqual([r.ok, r.accepted], [true, false]);
  assert.match(r.hint, /\/cad-config --testing/);
});

test('an unset forge is unanswered, not another forge: check fails and ci-status says what to set', (t) => {
  const root = agreeing(t, { git: { forge_repo: 'o/r' }, workflow: 'jobs: {}\n' });
  const r = policy(['check'], root);
  assert.deepEqual([r.ok, r.enforcement, r.gate_found], [false, 'unavailable', null]);
  assert.match(r.detail, /git\.forge_provider is unset/);
  const ci = policy(['ci-status', '--commit', 'ace48e6c1f0d'], root);
  assert.equal(ci.answer, 'pending');
  assert.match(ci.reason, /git\.forge_provider is unset/);
});

// --- check --base: weakening against a ref ----------------------------------

test('check --base names a lowered threshold, a disabled metric and a new exclude, and fails on none of them', (t) => {
  const root = agreeing(t, { tracked: false });
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a]);
  git('commit', '-q', '--allow-empty', '-m', 'before the policy');
  git('tag', 'empty');
  git('add', POLICY);
  git('commit', '-q', '-m', 'policy');

  const config = join(root, '.planning', 'config.json');
  const edited = JSON.parse(readFileSync(config, 'utf8'));
  Object.assign(edited.testing.coverage, { lines: 85, branches: 0, exclude: ['gen/**'] });
  writeFileSync(config, JSON.stringify(edited));
  writeFileSync(join(root, '.github', 'workflows', 'test.yml'),
    WORKFLOW.replace('lines=90', 'lines=85').replace('branches=80', 'branches=0'));
  assert.equal(policy(['render'], root).ok, true);

  const r = policy(['check', '--base', 'HEAD'], root);
  assert.equal(r.ok, true);
  assert.deepEqual(r.base.changes, [
    { kind: 'lowered', name: 'lines', from: 90, to: 85 },
    { kind: 'disabled', name: 'branches', from: 80, to: 0 },
    { kind: 'exclude_added', name: 'gen/**' },
  ]);

  const none = policy(['check', '--base', 'empty'], root);
  assert.deepEqual([none.ok, none.base.found, none.base.changes], [true, false, []]);
  assert.match(none.base.note, /absent or unreadable at empty/);

  const bad = policy(['check', '--base', 'no-such-ref'], root);
  assert.deepEqual([bad.ok, bad.reason], [false, 'bad-ref']);
  assert.ok(bad.hint);
});

// --- ci-status: required jobs for one commit, on recorded gh output ----------

const SHA = 'ace48e6c1f0d';

const FULL = `${SHA}${'0'.repeat(40 - SHA.length)}`;

/** Recorded `gh api --paginate --jq` output: one compact object per check run. A run is
 *  [name, status, conclusion, suite = 1, app = 'github-actions', id = suite * 1000 + its place]; the stub skips the real filters. */
const runs = (...rs) => rs.map(([name, status, conclusion, suite = 1, app = 'github-actions', id], i) =>
  JSON.stringify({ id: id ?? suite * 1000 + i, name, status, conclusion, head_sha: FULL, suite, app })).join('\n');

/** Recorded workflow runs, one compact object each: [check_suite_id, workflow_id, status, conclusion, run_attempt = 1]. */
const flows = (...ws) => ws.map(([suite, workflow, status, conclusion = null, attempt = 1]) => JSON.stringify({
  id: suite * 100, workflow_id: workflow, check_suite_id: suite, run_attempt: attempt, status, conclusion, html_url: `https://github.com/o/r/actions/runs/${suite * 100}`,
})).join('\n');

const PUSH_DONE = flows([1, 10, 'completed', 'success']);

/** A `gh` that answers an attempt's jobs with `jobs` (exiting `jobsCode`), the workflow-runs endpoint with `workflow`
 *  (exiting `workflowCode`) and the check-run endpoint with `body`, or with `later` from the second check-run read on.
 *  Every argv is logged. */
function ghStub(dir, { body, later = null, workflow, workflowCode = 0, jobs = '', jobsCode = 0 }) {
  const put = (name, text) => writeFileSync(join(dir, name), text === '' ? '' : `${text}\n`);
  put('checks1.txt', body);
  if (later !== null) put('checks2.txt', later);
  put('flows.txt', workflow);
  put('jobs.txt', jobs);
  const script = ['#!/bin/sh',
    '[ -n "$CAD_ARGV_LOG" ] && echo "gh $*" >> "$CAD_ARGV_LOG"',
    `case "$*" in *actions/runs/*/attempts/*) cat "${join(dir, 'jobs.txt')}"; exit ${jobsCode} ;; esac`,
    `case "$*" in *actions/runs*) cat "${join(dir, 'flows.txt')}"; exit ${workflowCode} ;; esac`,
    `if [ -f "${join(dir, 'seen')}" ] && [ -f "${join(dir, 'checks2.txt')}" ]; then cat "${join(dir, 'checks2.txt')}"; exit 0; fi`,
    `: > "${join(dir, 'seen')}"`,
    `cat "${join(dir, 'checks1.txt')}"`].join('\n');
  writeFileSync(join(dir, 'gh'), script);
  chmodSync(join(dir, 'gh'), 0o755);
}

function ciProject(t, body, flow = {}) {
  const root = project(t, { scope: 'focused', required_jobs: ['node-test', 'self-verify'] },
    { forge_provider: 'github', forge_repo: 'o/r' });
  const bin = scratch('cad-ci-bin-', t);
  ghStub(bin, { body, workflow: PUSH_DONE, ...flow });
  const log = join(bin, 'argv.log');
  return { root, log, env: { PATH: `${bin}:${process.env.PATH}`, CAD_ARGV_LOG: log } };
}

function ciStatus({ root, env }, extra = []) {
  return policy(['ci-status', '--commit', SHA, '--dir', join(root, '.planning'), ...extra], root, env);
}

test('ci-status passes when every required job succeeded, matrix names included, for the requested commit', (t) => {
  const p = ciProject(t, runs(['node-test (22, a)', 'completed', 'success'], ['node-test (24, b)', 'completed', 'success'],
    ['self-verify', 'completed', 'success'], ['node-testing', 'completed', 'failure']));
  const r = ciStatus(p);
  assert.equal(r.answer, 'pass');
  assert.deepEqual(r.jobs.map((j) => [j.job, j.answer]), [['node-test', 'pass'], ['self-verify', 'pass']]);
  const argv = readFileSync(p.log, 'utf8');
  assert.match(argv, new RegExp(`repos/o/r/commits/${SHA}/check-runs`));
});

test('ci-status fails when a required job failed', (t) => {
  const p = ciProject(t, runs(['node-test (22, a)', 'completed', 'success'], ['node-test (24, b)', 'completed', 'failure'],
    ['self-verify', 'completed', 'success']));
  const r = ciStatus(p);
  assert.equal(r.answer, 'fail');
});

test('ci-status stays pending while a job has no finished run, re-reading under --wait', (t) => {
  const p = ciProject(t, runs(['node-test (22, a)', 'completed', 'success'], ['self-verify', 'in_progress', null]));
  const r = ciStatus(p, ['--wait', '1']);
  assert.equal(r.answer, 'pending');
  assert.equal(r.ok, true);
  assert.equal(readFileSync(p.log, 'utf8').trim().split('\n').length, 2, 'one read, then one re-read after the bound');
  assert.equal(ciStatus(ciProject(t, runs(['self-verify', 'completed', 'success']))).answer, 'pending', 'no run for node-test is not a pass');
});

const BOTH = (suite) => [['node-test (22, a)', 'completed', 'success', suite], ['self-verify', 'completed', 'success', suite]];
const RUN2 = 'https://github.com/o/r/actions/runs/200';

test('ci-status workflow runs: a queued run of the same workflow with no check runs holds the answer, asked for by the full sha', (t) => {
  const p = ciProject(t, runs(...BOTH(1)), { workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'queued']) });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.equal(r.commit, SHA);
  assert.match(r.reason, new RegExp(RUN2));
  assert.doesNotMatch(r.reason, /runs\/100/);
  assert.deepEqual(r.jobs.map((j) => [j.job, j.answer]), [['node-test', 'pending'], ['self-verify', 'pending']]);
  const argv = readFileSync(p.log, 'utf8');
  assert.match(argv, new RegExp(`repos/o/r/actions/runs\\?head_sha=${FULL}[& \n]`));
  assert.doesNotMatch(argv, new RegExp(`head_sha=${SHA}[& \n]`));
});

test('ci-status workflow runs: the second run finishing with every required job passed answers pass', (t) => {
  const p = ciProject(t, runs(...BOTH(1), ...BOTH(2)), { workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'completed', 'success']) });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pass');
  assert.equal(r.reason, undefined);
});

test('ci-status workflow runs: a job that is not required, or another workflow, never holds the answer', (t) => {
  const p = ciProject(t, runs(...BOTH(1), ...BOTH(2), ['lint', 'in_progress', null, 2]), {
    workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'in_progress'], [3, 20, 'queued']),
  });
  assert.equal(ciStatus(p).answer, 'pass');
});

test('ci-status workflow runs: a workflow list that cannot be read or holds nothing is pending with a reason, never pass', (t) => {
  const broke = ciStatus(ciProject(t, runs(...BOTH(1)), { workflow: '', workflowCode: 1 }));
  assert.deepEqual([broke.ok, broke.answer], [true, 'pending']);
  assert.match(broke.reason, /workflow runs/);
  const empty = ciStatus(ciProject(t, runs(...BOTH(1)), { workflow: '' }));
  assert.equal(empty.answer, 'pending');
  assert.match(empty.reason, /workflow runs/);
  const torn = ciStatus(ciProject(t, runs(...BOTH(1)), { workflow: '{"id":' }));
  assert.equal(torn.answer, 'pending');
  assert.match(torn.reason, /workflow runs/);
  const stray = ciStatus(ciProject(t, runs(...BOTH(1)), { workflow: '7' }));
  assert.equal(stray.answer, 'pending');
  assert.deepEqual(stray.jobs.map((j) => j.answer), ['pending', 'pending']);
});

test('ci-status workflow runs: a check run with no full sha cannot ask for the list, so it is pending', (t) => {
  const bare = (name) => JSON.stringify({ name, status: 'completed', conclusion: 'success', suite: 1, app: 'github-actions' });
  const p = ciProject(t, `${bare('node-test')}\n${bare('self-verify')}`);
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.match(r.reason, /workflow runs/);
  assert.doesNotMatch(readFileSync(p.log, 'utf8'), /actions\/runs/);
});

test('ci-status workflow runs: a second run holding only some required jobs, or waiting on approval, stays pending', (t) => {
  const partial = ciStatus(ciProject(t, runs(...BOTH(1), ['node-test (22, a)', 'completed', 'success', 2]), {
    workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'in_progress']),
  }));
  assert.equal(partial.answer, 'pending');
  assert.deepEqual(partial.jobs.map((j) => [j.job, j.answer]), [['node-test', 'pass'], ['self-verify', 'pending']]);
  assert.match(partial.reason, new RegExp(RUN2));
  const approval = ciStatus(ciProject(t, runs(...BOTH(1)), { workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'completed', 'action_required']) }));
  assert.equal(approval.answer, 'pending');
  assert.match(approval.reason, new RegExp(RUN2));
});

test('ci-status workflow runs: a run that failed between the two check-run reads answers fail', (t) => {
  const p = ciProject(t, runs(...BOTH(1)), {
    later: runs(...BOTH(1), ['node-test (22, a)', 'completed', 'failure', 2], ['self-verify', 'completed', 'success', 2]),
    workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'completed', 'failure']),
  });
  const r = ciStatus(p);
  assert.equal(r.answer, 'fail');
  assert.equal(readFileSync(p.log, 'utf8').trim().split('\n').length, 3, 'check runs, workflow runs, check runs again');
});

test('ci-status workflow runs: a new job unfinished at the last read is pending, and an unreadable last read says so', (t) => {
  const flow = { workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'completed', 'success']) };
  const late = ciStatus(ciProject(t, runs(...BOTH(1)), { ...flow, later: runs(...BOTH(1), ['node-test (24, b)', 'in_progress', null, 2]) }));
  assert.equal(late.answer, 'pending');
  const gone = ciStatus(ciProject(t, runs(...BOTH(1)), { ...flow, later: '{' }));
  assert.equal(gone.answer, 'pending');
  assert.match(gone.reason, /no check run could be read/);
});

test('ci-status workflow runs: a second run cancelled before it had any check run holds the answer until it is run again', (t) => {
  const p = ciProject(t, runs(...BOTH(1)), { workflow: flows([1, 10, 'completed', 'success'], [2, 10, 'completed', 'cancelled']) });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.match(r.reason, new RegExp(RUN2));
  assert.deepEqual(r.jobs.map((j) => j.answer), ['pending', 'pending']);
});

test('ci-status workflow runs: a passed required check from a suite the list lacks, first seen at the last read, is pending', (t) => {
  const p = ciProject(t, runs(...BOTH(1)), { later: runs(...BOTH(1), ['node-test (24, b)', 'completed', 'success', 2]) });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.match(r.reason, /workflow runs/);
});

test('ci-status workflow runs: a check runs answer of fail or pending is final, and the workflow runs are not read', (t) => {
  const failed = ciProject(t, runs(['node-test', 'completed', 'failure'], ['self-verify', 'completed', 'success']));
  assert.equal(ciStatus(failed).answer, 'fail');
  const waiting = ciProject(t, runs(['node-test', 'completed', 'success'], ['self-verify', 'queued', null]));
  assert.equal(ciStatus(waiting).answer, 'pending');
  for (const p of [failed, waiting]) assert.doesNotMatch(readFileSync(p.log, 'utf8'), /actions\/runs/);
});

test('ci-status workflow runs: a required job from another app is judged by its check run alone', (t) => {
  const p = ciProject(t, runs(['node-test', 'completed', 'success', 9, 'other-ci'], ['self-verify', 'completed', 'success', 1]), {
    workflow: PUSH_DONE,
  });
  assert.equal(ciStatus(p).answer, 'pass');
  const solo = ciProject(t, runs(['node-test', 'completed', 'success', 9, 'other-ci'], ['self-verify', 'completed', 'success', 9, 'other-ci']), {
    workflow: '',
  });
  assert.equal(ciStatus(solo).answer, 'pass');
});

// A rerun keeps the run and its suite, so an earlier attempt's check runs stay under the new attempt until GitHub drops them.
const CHECK = (node, verify) => [['node-test (22, a)', 'completed', 'success', 1, 'github-actions', node], ['self-verify', 'completed', 'success', 1, 'github-actions', verify]];
const jobsOf = (attempt, ...ids) => ids.map((id) => JSON.stringify({ id, run_attempt: attempt })).join('\n');
const RUN1 = 'https://github.com/o/r/actions/runs/100';
const attemptsRead = (p) => readFileSync(p.log, 'utf8').split('\n').filter((l) => /actions\/runs\/100\/attempts\/2\/jobs\?per_page=50/.test(l));

test('ci-status attempts: a second attempt with no jobs yet and only the first attempt\'s passes showing is pending', (t) => {
  const p = ciProject(t, runs(...CHECK(11, 12)), { workflow: flows([1, 10, 'queued', null, 2]), jobs: '' });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.match(r.reason, new RegExp(RUN1));
  assert.deepEqual(r.jobs.map((j) => j.answer), ['pending', 'pending']);
  assert.equal(attemptsRead(p).length, 1, 'the jobs of attempt 2 were asked for');
});

test('ci-status attempts: a second attempt that passed with every required check run its own answers pass without reading its jobs', (t) => {
  const p = ciProject(t, runs(...CHECK(21, 22)), { workflow: flows([1, 10, 'completed', 'success', 2]) });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pass');
  assert.equal(r.reason, undefined);
  assert.equal(attemptsRead(p).length, 0);
});

test('ci-status attempts: a rerun of only the failed job that finished with success passes, the other required job still the first attempt\'s', (t) => {
  const p = ciProject(t, runs(...CHECK(11, 22)), { workflow: flows([1, 10, 'completed', 'success', 2]) });
  assert.equal(ciStatus(p).answer, 'pass');
});

test('ci-status attempts: a second attempt in progress passes once every required job is its own, an unfinished job that is not required aside', (t) => {
  const p = ciProject(t, runs(...CHECK(21, 22), ['lint', 'in_progress', null, 1, 'github-actions', 23]), {
    workflow: flows([1, 10, 'in_progress', null, 2]), jobs: jobsOf(2, 21, 22, 23),
  });
  assert.equal(ciStatus(p).answer, 'pass');
  assert.equal(attemptsRead(p).length, 1, 'both reads of the run share one read of the jobs');
});

test('ci-status attempts: jobs that cannot be read, or a run with no attempt, is pending and names the run', (t) => {
  const broke = ciStatus(ciProject(t, runs(...CHECK(11, 12)), { workflow: flows([1, 10, 'in_progress', null, 2]), jobsCode: 1 }));
  assert.equal(broke.answer, 'pending');
  assert.match(broke.reason, /attempt could not be read/);
  assert.match(broke.reason, new RegExp(RUN1));
  const torn = ciStatus(ciProject(t, runs(...CHECK(11, 12)), { workflow: flows([1, 10, 'in_progress', null, 2]), jobs: '{"id":' }));
  assert.equal(torn.answer, 'pending');
  assert.match(torn.reason, /attempt could not be read/);
  for (const attempt of [null, 0, 1.5, '2']) {
    const none = ciStatus(ciProject(t, runs(...CHECK(21, 22)), { workflow: flows([1, 10, 'in_progress', null, attempt]) }));
    assert.equal(none.answer, 'pending', `run_attempt ${JSON.stringify(attempt)}`);
    assert.match(none.reason, /attempt could not be read/);
    assert.match(none.reason, new RegExp(RUN1));
    assert.deepEqual(none.jobs.map((j) => j.answer), ['pending', 'pending']);
  }
});

test('ci-status attempts: a second attempt cancelled before its jobs appeared, with only the first attempt\'s passes showing, is pending', (t) => {
  const p = ciProject(t, runs(...CHECK(11, 12)), { workflow: flows([1, 10, 'completed', 'cancelled', 2]), jobs: '' });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.match(r.reason, new RegExp(RUN1));
});

test('ci-status attempts: a matrix leg still showing the first attempt keeps the answer pending, and a job of another attempt is not this one\'s', (t) => {
  const p = ciProject(t, runs(['node-test (22, a)', 'completed', 'success', 1, 'github-actions', 21], ['node-test (24, b)', 'completed', 'success', 1, 'github-actions', 11],
    ['self-verify', 'completed', 'success', 1, 'github-actions', 22]), {
    workflow: flows([1, 10, 'in_progress', null, 2]), jobs: `${jobsOf(2, 21, 22)}\n${jobsOf(1, 11)}`,
  });
  const r = ciStatus(p);
  assert.equal(r.answer, 'pending');
  assert.match(r.reason, new RegExp(RUN1));
  assert.deepEqual(r.jobs.map((j) => j.answer), ['pending', 'pass']);
});

// --- a config that can't answer is not "no policy" ---------------------------

test('a torn config or an invalid scope fails instead of reading as no policy', (t) => {
  const torn = project(t, null);
  writeFileSync(join(torn, '.planning', 'config.json'), '{"testing":{"scope":"focused"');
  const got = policy(['check'], torn);
  assert.deepEqual([got.ok, got.reason, got.accepted, got.gate_found], [false, 'config-unreadable', null, null]);
  assert.deepEqual(got.problems, [got.detail]);
  assert.equal(policy(['render'], torn).reason, 'config-unreadable');

  const bogus = project(t, { scope: 'bogus' });
  const b = policy(['check'], bogus);
  assert.deepEqual([b.ok, b.reason], [false, 'invalid-scope']);
  assert.match(b.detail, /"bogus"/);
  assert.equal(policy(['ci-status', '--commit', SHA], bogus).reason, 'invalid-scope');
  const read = JSON.parse(execFileSync('node', [join(PLANNING, '..', 'config.mjs'), 'get', 'testing.scope'], {
    cwd: bogus, encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(bogus, 'no-global.json') },
  }));
  assert.match(read.warnings.join(' '), /testing\.scope.*"bogus"/);
});

// --- check: a tracked set past git's 1 MiB default read buffer ---------------

/** Stage `count` long paths under `dir/` in `root`'s index with no working files: one blob, many index entries. */
function bigIndex(root, dir, count) {
  const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: 'x', encoding: 'utf8' }).trim();
  const pad = 'p'.repeat(180);
  const lines = [];
  for (let i = 0; i < count; i++) lines.push(`100644 ${blob}\t${dir}/${pad}${i}.js\n`);
  execFileSync('git', ['-C', root, 'update-index', '--add', '--index-info'], { input: lines.join('') });
}

test('check does not report a glob matching nothing when the tracked list is over 1 MiB', (t) => {
  const root = agreeing(t);
  bigIndex(root, 'big', 6000);
  const listed = execFileSync('git', ['-C', root, 'ls-files'], { maxBuffer: 64 << 20 }).length;
  assert.ok(listed > 1024 * 1024, `fixture must pass 1 MiB, got ${listed}`);
  const config = join(root, '.planning', 'config.json');
  const edited = JSON.parse(readFileSync(config, 'utf8'));
  edited.testing.coverage.include = ['big/**'];
  writeFileSync(config, JSON.stringify(edited));
  assert.equal(policy(['render'], root).ok, true);
  execFileSync('git', ['-C', root, 'add', POLICY]);
  const r = policy(['check'], root);
  assert.deepEqual(r.problems, [], JSON.stringify(r));
  assert.equal(r.ok, true);
});

test('check still reports an include glob that no tracked file matches', (t) => {
  const root = agreeing(t);
  const config = join(root, '.planning', 'config.json');
  const edited = JSON.parse(readFileSync(config, 'utf8'));
  edited.testing.coverage.include = ['src/**', 'nowhere/**'];
  writeFileSync(config, JSON.stringify(edited));
  assert.equal(policy(['render'], root).ok, true);
  execFileSync('git', ['-C', root, 'add', POLICY]);
  const r = policy(['check'], root);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ['coverage.include "nowhere/**" matches no tracked file']);
});

// --- the policy lives in the policy file and no config file holds a copy ----

/** A git project root with `.github/cadence/coverage-policy.json` holding `text`, and no config file of any kind. */
function filed(t, text) {
  const root = scratch('cad-filedpolicy-', t);
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(join(root, '.github', 'cadence'), { recursive: true });
  writeFileSync(join(root, POLICY), text);
  return root;
}
const gitIn = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t',
  '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

test('the policy check reads the testing policy from the policy file with no copy in any config file', (t) => {
  const root = filed(t, '{"scope":"focused"}');
  assert.equal(existsSync(join(root, '.planning')), false);
  const r = policy(['check'], root);
  assert.equal(r.accepted, true, JSON.stringify(r));
  // the same through a commit, which takes the policy from the file at that commit
  gitIn(root, 'add', '-A');
  gitIn(root, 'commit', '-qm', 'policy');
  const c = policy(['check', '--commit', 'HEAD'], root);
  assert.equal(c.accepted, true, JSON.stringify(c));
  assert.equal(policy(['render'], root).ok, true);
});

test('a policy file with no scope is no policy accepted, and the check says so without complaint', (t) => {
  const r = policy(['check'], filed(t, '{"coverage":{"lines":90}}'));
  assert.deepEqual([r.ok, r.accepted], [true, false]);
  assert.equal(policy(['check'], scratch('cad-nopolicy-', t)).accepted, false);
});

test('a damaged policy file, in the folder or in a commit, is config-unreadable and never no policy', (t) => {
  for (const text of ['{ nope', '[1]', '"x"', 'null']) {
    const root = filed(t, text);
    const r = policy(['check'], root);
    assert.deepEqual([r.ok, r.reason, r.accepted], [false, 'config-unreadable', null], text);
    assert.match(r.detail, /coverage-policy\.json could not be read as a JSON object/, text);
    assert.equal(policy(['render'], root).reason, 'config-unreadable', text);
    assert.equal(policy(['ci-status', '--commit', SHA], root).reason, 'config-unreadable', text);
    gitIn(root, 'add', '-A');
    gitIn(root, 'commit', '-qm', 'damaged');
    // the folder's copy is repaired and uncommitted, so only the commit's own can stop it
    writeFileSync(join(root, POLICY), '{"scope":"focused"}');
    const c = policy(['check', '--commit', 'HEAD'], root);
    assert.deepEqual([c.ok, c.reason], [false, 'config-unreadable'], text);
    assert.equal(policy(['check'], root).accepted, true);
  }
});

test('a testing object in the user\'s own file, at the top or in a project\'s section, counts for nothing', (t) => {
  const root = filed(t, '{"coverage":{"lines":90}}');
  const global = join(root, 'global.json');
  const testing = { scope: 'thorough', coverage: { lines: 99 } };
  writeFileSync(global, JSON.stringify({ testing, projects: { [realpathSync(root)]: { testing } } }));
  const r = policy(['check'], root, { CADENCE_GLOBAL_CONFIG: global });
  assert.deepEqual([r.ok, r.accepted], [true, false]);
  const got = JSON.parse(execFileSync('node', [join(PLANNING, '..', 'config.mjs'), 'get', 'testing.scope', 'testing.coverage.lines'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: global },
  }));
  assert.deepEqual(got.values, { 'testing.scope': null, 'testing.coverage.lines': 90 });
  assert.equal(got.warnings.filter((w) => /"testing" in/.test(w) && /coverage-policy\.json/.test(w)).length, 2, JSON.stringify(got.warnings));
});

test('an old project file\'s own testing is still read as before, and the policy file under it is only compared', (t) => {
  const root = agreeing(t);
  const r = policy(['check'], root);
  assert.deepEqual([r.ok, r.accepted], [true, true]);
  // a project file with no testing of its own reads the policy file, with the same answer
  const config = join(root, '.planning', 'config.json');
  const kept = JSON.parse(readFileSync(config, 'utf8'));
  delete kept.testing;
  writeFileSync(config, JSON.stringify(kept));
  const same = policy(['check'], root);
  assert.deepEqual([same.ok, same.accepted, same.problems], [true, true, []]);
});
