// sprint plan-prep and plan-step past the routine path: the refusals, the waves that plan nothing, a story sent back, and each step's other answers
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHO, agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const editConfig = (dir, change) => {
  const cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  change(cfg);
  writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
};

/** Two ready stories in sprint 1, building on its branch, side by side with an advisory plan gate: the same project agile-plan-run.test.mjs plans. */
function project(t) {
  const dir = startedAgile('cad-planb-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const ids = ['a.mjs', 'b.mjs'].map((file) => {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
    return made.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  editConfig(dir, (cfg) => {
    cfg.parallelization = { ...(cfg.parallelization || {}), enabled: true, use_worktrees: true };
    cfg.review = { ...(cfg.review || {}), triggers: { ...(cfg.review?.triggers || {}), plan: { gate: 'advisory' } } };
  });
  mkdirSync(join(dirname(dir), '.claude'), { recursive: true });
  writeFileSync(join(dirname(dir), '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }));
  writeFileSync(join(dirname(dir), '.gitignore'), '/payload-*.json\n/no-global.json\n/.claude/\n');
  git(dir, 'add', '-f', '--', '.gitignore', join(dir, 'agile'), join(dir, 'config.json'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return dir;
}
const scratchOut = (t) => { const out = mkdtempSync(join(tmpdir(), 'cadplanb-')); t.after(() => rmSync(out, { recursive: true, force: true })); return out; };
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args], { cwd: dirname(dir), encoding: 'utf8', env: agileEnv(dir) }).stdout);
const prep = (dir, out, ...more) => cli(dir, 'sprint', 'plan-prep', '--id', '1', '--main-root', dirname(dir), '--out-dir', out, ...more);
const step = (dir, out, story, name, sprint = '1') => cli(dir, 'sprint', 'plan-step', '--id', sprint, '--story', story, '--out-dir', out, '--step', name);
const markPlanned = (dir, id) => assert.equal(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { planned: true })).ok, true);
const planned = (dir, id) => agileCli(dir, 'story', 'show', '--id', id).record.planned;
const task = (n) => `### Task ${n}: a.mjs\n- **Files:** a.mjs\n- **Action:** make part ${n}\n- **Verify:** \`node --test\`\n`;
const PLAN = `## Tasks\n\n${task(1)}`;

test('plan-prep relays a wave refusal, refuses a sprint with a story mid-build as not-a-wave, and writes nothing for either', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  assert.equal(cli(dir, 'sprint', 'plan-prep', '--id', '9', '--main-root', dirname(dir), '--out-dir', out).reason, 'no-record');
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const got = prep(dir, out);
  assert.deepEqual([got.ok, got.reason], [false, 'not-a-wave'], JSON.stringify(got));
  assert.deepEqual(readdirSync(out), []);
});

test('plan-prep plans nothing one at a time once the first story has its plan, nor once every story of the wave has one', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  editConfig(dir, (cfg) => { cfg.parallelization.use_worktrees = false; });
  assert.deepEqual(prep(dir, out).plan, ['ST-1'], 'one at a time, only the first story is planned now');
  markPlanned(dir, 'ST-1');
  const first = prep(dir, out);
  assert.deepEqual([first.ok, first.side_by_side, first.plan, first.args], [true, false, [], undefined], JSON.stringify(first));
  assert.match(first.why, /use_worktrees/);
  markPlanned(dir, 'ST-2');
  const all = prep(dir, out);
  assert.deepEqual([all.ok, all.plan, all.args], [true, [], undefined], JSON.stringify(all));
  assert.match(all.why, /every story of the wave is planned/);
});

test('plan-prep --story preps that one story from the step named, with the build the wave\'s test gives now, and refuses a story already planned', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  const back = prep(dir, out, '--story', 'ST-2', '--from', 'write');
  assert.deepEqual(back.plan, ['ST-2'], JSON.stringify(back));
  assert.deepEqual(back.args.stories.map((s) => [s.story, s.from]), [['ST-2', 'write']]);
  assert.match(readFileSync(back.args.stories[0].planner.prompt_file, 'utf8'), /^Build: side by side, in the story's own worktree\./m);

  editConfig(dir, (cfg) => { cfg.parallelization.use_worktrees = false; });
  const lone = prep(dir, out, '--story', 'ST-2');
  assert.equal(lone.args.stories[0].from, 'plan');
  assert.match(readFileSync(lone.args.stories[0].planner.prompt_file, 'utf8'), /^Build: in the main tree, one story at a time/m);

  markPlanned(dir, 'ST-1');
  assert.equal(prep(dir, out, '--story', 'ST-1').reason, 'already-planned');
});

test('plan-prep leaves each story whose input is refused, and with none left answers no workflow args', (t) => {
  const dir = project(t);
  // the agile folder is the one place a story input may never be written
  const agile = join(dir, 'agile');
  const got = prep(dir, agile);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.plan, []);
  assert.deepEqual(got.left.map((l) => [l.story, l.reason]), [['ST-1', 'input-refused'], ['ST-2', 'input-refused']]);
  assert.equal(got.args, undefined);
  assert.equal(existsSync(join(agile, 'ST-1-planner-prompt.md')), false);
});

test('plan-prep relays a planner route warning once for the wave, the configured model and agent cap, and falls back to three agents on a cap of zero', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  editConfig(dir, (cfg) => {
    cfg.roles = { 'cad-planner': { model: 'opus', effort: 'bogus' } };
    cfg.parallelization.max_concurrent_agents = 5;
  });
  const got = prep(dir, out);
  assert.equal(got.warnings.length, 1, JSON.stringify(got.warnings));
  assert.match(got.warnings[0], /roles\.cad-planner\.effort="bogus"/);
  assert.deepEqual(got.args.stories.map((s) => s.planner.model), ['opus', 'opus']);
  assert.equal(got.args.batch_size, 5);
  editConfig(dir, (cfg) => { cfg.parallelization.max_concurrent_agents = 0; });
  assert.equal(prep(dir, out).args.batch_size, 3, 'the schema default when the cap is unusable');
});

test('with no testing policy set, the planner, checker and plan reviewer prompts carry none of it', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  const prompts = () => {
    const planner = readFileSync(prep(dir, out).args.stories[0].planner.prompt_file, 'utf8');
    const check = readFileSync(step(dir, out, 'ST-1', 'check').prompt_file, 'utf8');
    return { planner, check };
  };
  writeFileSync(join(out, 'ST-1-plan.md'), PLAN);
  const set = prompts();
  assert.match(set.planner, /<testing_policy>/);
  assert.match(set.check, /^Testing policy: active\./m);

  editConfig(dir, (cfg) => { delete cfg.testing; });
  const unset = prompts();
  assert.doesNotMatch(unset.planner, /testing_policy|test-policy/);
  assert.doesNotMatch(unset.check, /Testing policy|test-policy/);
  const r = step(dir, out, 'ST-1', 'review');
  assert.deepEqual([r.gate, r.planned], ['advisory', true], JSON.stringify(r));
  assert.doesNotMatch(readFileSync(r.reviewer.prompt_file, 'utf8'), /completion rule|test-policy/);
});

test('plan-step write refuses a plan file the planner never wrote and a task ceiling the config can\'t give as a number', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  const missing = step(dir, out, 'ST-1', 'write');
  assert.deepEqual([missing.ok, missing.reason], [false, 'edit-refused'], JSON.stringify(missing));
  writeFileSync(join(out, 'ST-1-plan.md'), PLAN);
  editConfig(dir, (cfg) => { cfg.workflow = { ...(cfg.workflow || {}), max_plan_tasks: 'ten' }; });
  const w = step(dir, out, 'ST-1', 'write');
  assert.deepEqual([w.ok, w.reason], [false, 'size-refused'], JSON.stringify(w));
});

test('plan-step write answers a plan over the task ceiling, and a plan the executor brief refuses with the refusal', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  editConfig(dir, (cfg) => { cfg.workflow = { ...(cfg.workflow || {}), max_plan_tasks: 1 }; });
  writeFileSync(join(out, 'ST-1-plan.md'), `## Tasks\n\n${task(1)}\n${task(2)}`);
  const big = step(dir, out, 'ST-1', 'write');
  assert.deepEqual([big.ok, big.tasks, big.max_tasks, big.over_tasks, big.over_bytes, big.brief_ok], [true, 2, 1, true, false, true], JSON.stringify(big));

  writeFileSync(join(out, 'ST-2-plan.md'), '# notes, never a task list\n');
  const bad = step(dir, out, 'ST-2', 'write');
  assert.deepEqual([bad.ok, bad.brief_ok], [true, false], JSON.stringify(bad));
  assert.match(bad.brief_detail, /## Tasks/);
});

test('plan-step refuses a story with no record, and a sprint the records lack as resolve-refused, writing no prompt; its review stays unresolved and unmarked', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  writeFileSync(join(out, 'ST-1-plan.md'), PLAN);
  assert.equal(step(dir, out, 'ST-9', 'check').reason, 'record-unreadable');
  for (const name of ['check', 'recheck', 'revise', 'fold']) {
    const got = step(dir, out, 'ST-1', name, '9');
    assert.deepEqual([got.ok, got.reason], [false, 'resolve-refused'], `${name}: ${JSON.stringify(got)}`);
  }
  assert.deepEqual(readdirSync(out), ['ST-1-plan.md'], 'no prompt and no plan-before copy');
  const r = step(dir, out, 'ST-1', 'review', '9');
  assert.deepEqual([r.ok, r.gate, r.planned], [true, 'unresolved', undefined], JSON.stringify(r));
  assert.match(r.detail, /sprint/);
  assert.equal(planned(dir, 'ST-1'), false);
});

test('plan-step fold revises the plan in place with no before copy, and recheck reads the plan before and after the revision', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  writeFileSync(join(out, 'ST-1-plan.md'), PLAN);
  const fold = step(dir, out, 'ST-1', 'fold');
  assert.equal(fold.prompt_file, join(out, 'ST-1-fold-prompt.md'));
  assert.match(readFileSync(fold.prompt_file, 'utf8'), /^Mode: revision$/m);
  assert.equal(existsSync(join(out, 'ST-1-plan-before.md')), false);

  assert.equal(step(dir, out, 'ST-1', 'revise').ok, true);
  const re = step(dir, out, 'ST-1', 'recheck');
  assert.equal(re.prompt_file, join(out, 'ST-1-recheck-prompt.md'));
  const text = readFileSync(re.prompt_file, 'utf8');
  assert.ok(text.includes(`- ${join(out, 'ST-1-plan-before.md')}: the plan before the revision`), text);
  assert.ok(text.includes(`- ${join(out, 'ST-1-plan.md')}: the plan after it`), text);
  assert.match(text, /narrowed re-check/);
  // the first check reads the plan from the record and never the before copy
  assert.doesNotMatch(readFileSync(step(dir, out, 'ST-1', 'check').prompt_file, 'utf8'), /plan-before/);
});

test('plan-step review at gate off marks the plan with no reviewer, and an advisory outside reviewer runs automatically', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  editConfig(dir, (cfg) => { cfg.review.triggers.plan = { gate: 'off' }; });
  const off = step(dir, out, 'ST-1', 'review');
  assert.deepEqual([off.ok, off.gate, off.planned, off.reviewer], [true, 'off', true, null], JSON.stringify(off));
  assert.equal(planned(dir, 'ST-1'), true);

  // a cross-model provider is enabled only when the user-global layer names it too
  writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ review: { reviewers: ['openai'] } }));
  editConfig(dir, (cfg) => {
    cfg.review.triggers.plan = { gate: 'advisory' };
    cfg.review.reviewers = ['openai'];
    cfg.review.providers = { openai: { tiers: { cheap: 'gpt-5-mini' } } };
  });
  const cross = step(dir, out, 'ST-2', 'review');
  assert.deepEqual([cross.ok, cross.gate, cross.planned], [true, 'advisory', true], JSON.stringify(cross));
  assert.deepEqual([cross.outside, cross.reviewer], [true, null]);
  assert.equal(planned(dir, 'ST-2'), true);
});

test('plan-step review answers mark-refused while another writer holds the agile records', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  editConfig(dir, (cfg) => { cfg.review.triggers.plan = { gate: 'off' }; });
  const lock = join(dir, 'agile', 'agile.lock');
  writeFileSync(lock, '');
  const r = step(dir, out, 'ST-1', 'review');
  rmSync(lock);
  assert.deepEqual([r.ok, r.reason], [false, 'mark-refused'], JSON.stringify(r));
  assert.equal(planned(dir, 'ST-1'), false);
});

test('a plan above the byte setting is measured and usable when its task count fits', (t) => {
  const dir = project(t);
  const out = scratchOut(t);
  editConfig(dir, (cfg) => { cfg.workflow = { ...cfg.workflow, max_plan_bytes: 2 }; });
  const planner = readFileSync(prep(dir, out).args.stories[0].planner.prompt_file, 'utf8');
  assert.match(planner, /over 2 bytes\. Only the task ceiling limits the plan/);
  writeFileSync(join(dirname(dir), 'a.mjs'), 'abc');
  writeFileSync(join(out, 'ST-1-plan.md'), PLAN);
  const got = step(dir, out, 'ST-1', 'write');
  assert.deepEqual([got.ok, got.over_tasks, got.bytes, got.max_bytes, got.over_bytes, got.brief_ok], [true, false, 3, 2, true, true]);
});
