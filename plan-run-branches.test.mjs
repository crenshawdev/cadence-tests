// planning.mjs plan-prep, plan-step and plan-range on the inputs the happy path never meets: the asks, the refusals and
// each gate's other answers. Run: node --test tests/plan-run-branches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileEnv, scratch } from './planning.test.mjs';
import { commitGuard } from '../cadence-core/bin/planning/plan-run.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLANNING = join(ROOT, 'cadence-core', 'bin', 'planning.mjs');
const SCHEMA = join(ROOT, 'cadence-core', 'config.schema.json');

/** A ROADMAP.md from `{n, name, goal?, reqs?, listed?, detail?}` rows; `listed: false` leaves the checklist line out, `detail: false` the block. */
function roadmap(phases) {
  const list = phases.filter((p) => p.listed !== false).map((p) => `- [ ] **Phase ${p.n}: ${p.name || `Phase ${p.n}`}** - desc`);
  const details = phases.filter((p) => p.detail !== false).map((p) => [`### Phase ${p.n}:${p.name ? ` ${p.name}` : ''}`,
    `**Goal:** ${p.goal || `goal ${p.n}`}`, ...(p.reqs ? [`**Requirements:** ${p.reqs.join(', ')}`] : []), ''].join('\n'));
  return `# Roadmap: Fixture\n\n## Phases\n\n${list.join('\n')}\n\n## Phase Details\n\n${details.join('\n')}`;
}

/** A plan with `tasks` tasks and the frontmatter lines given; `action` pads each task's body. */
function plan({ tasks = 1, front = ['files:', '  - a.mjs'], action = 'make it', reads = null } = {}) {
  const body = Array.from({ length: tasks }, (_, i) => [`### Task ${i + 1}: step ${i + 1}`, '- **Files:** a.mjs',
    ...(reads ? [`- **Reads:** ${reads}`] : []), `- **Action:** ${action}`, '- **Verify:** `node --test`', ''].join('\n'));
  return `---\n${front.join('\n')}\n---\n# Plan\n\n## Tasks\n\n${body.join('\n')}`;
}

/** A project root under TMPDIR with `files` written (paths from the root), a git repo on branch `work` unless `git` is false, and a scratch dir. */
function project(t, { files = {}, git = true } = {}) {
  const root = scratch('cad-prb-', t);
  const dir = join(root, '.planning');
  const put = (rel, body) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), body); };
  for (const [rel, body] of Object.entries(files)) put(rel, body);
  mkdirSync(dir, { recursive: true });
  const env = agileEnv(dir);
  const sh = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', env }).trim();
  if (git) {
    sh('init', '-q', '-b', 'main');
    sh('commit', '--allow-empty', '-q', '-m', 'root');
    sh('switch', '-q', '-c', 'work');
  }
  const cli = (args, more = {}) => JSON.parse(spawnSync('node', [PLANNING, ...args], { cwd: root, encoding: 'utf8', env: { ...env, ...more } }).stdout);
  const out = scratch('cadphase-', t);
  const config = (c) => put('.planning/config.json', JSON.stringify(c));
  return { root, dir, put, sh, cli, out, config };
}

test('commitGuard: a work branch with a base needs nobody\'s word; every other branch state is named for main to ask or refuse', (t) => {
  const { root, sh } = project(t);
  assert.equal(commitGuard(root, {}), null);
  assert.equal(commitGuard(root, { 'git.base_branch': 'main' }), null);
  assert.equal(commitGuard(root, { 'git.base_branch': 'develop' }).kind, 'base-unresolved');
  assert.equal(commitGuard(root, { 'git.protected_branches': ['trunk'] }).kind, 'base-unknown');
  sh('switch', '-q', '--orphan', 'loose');
  sh('commit', '--allow-empty', '-q', '-m', 'another root');
  assert.deepEqual(commitGuard(root, {}), { kind: 'unrelated', branch: 'loose', detail: 'loose shares no history with main' });
  sh('switch', '-q', 'main');
  assert.equal(commitGuard(root, {}).kind, 'protected');
  assert.equal(commitGuard(root, { 'git.on_protected': 'allow' }), null);
  // deny is the old spelling of refuse, read the same way git-guard.mjs reads it
  assert.equal(commitGuard(root, { 'git.on_protected': 'deny' }).kind, 'refuse');
  sh('switch', '-q', '--detach');
  assert.equal(commitGuard(root, {}).kind, 'detached');
});

const COMMAND = 'node --test --test-coverage-lines={lines} --test-coverage-branches={branches}';
const WORKFLOW = 'jobs:\n  coverage:\n    steps:\n      - run: node --test --test-coverage-lines=90 --test-coverage-branches=80\n';
const TOKENS = Array.from({ length: 13 }, (_, i) => `TOK-${String(i + 1).padStart(2, '0')}`);

test('plan-prep: the prompt carries the requirements, plan shape, testing policy, code map and recalled memory, and the asks ride the answer', (t) => {
  const { root, out, cli, put, sh, config } = project(t, { files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Base' }, { n: 2, name: 'Login tokens', goal: 'rotate login tokens on every sign-in', reqs: TOKENS }]),
    '.planning/phases/1/SUMMARY.md': '---\nphase: 1\nstatus: complete\n---\n\n## Deviations\n\n- login tokens now rotate on refresh too\n',
    '.planning/CAPTURE.md': '## Todos\n\n## Seeds\n\n## Notes\n\n- login tokens should expire after a day\n',
    '.planning/phases/2/CONTEXT.md': '# Phase 2 Context\n\n- **Plan shape:** one plan per endpoint\n',
    '.github/workflows/test.yml': WORKFLOW,
    'src/a.js': '',
  } });
  const testing = { scope: 'focused', coverage: { lines: 90, branches: 80, commands: [COMMAND] }, required_jobs: ['coverage'] };
  const base = { workflow: { plan_check: true }, planning: { code_map: true }, roles: { 'cad-planner': { effort: 'bogus' } }, testing };
  config({ ...base, git: { forge_provider: 'github' } });
  const rendered = cli(['test-policy', 'render', '--root', root]);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  sh('add', 'src/a.js', '.github');

  const got = cli(['plan-prep', '--phase', '2', '--out-dir', out]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.too_big, { requirements: 13, max_reqs: 12 });
  // a fresh scan has built nothing yet, so nothing can be stale
  assert.equal(got.codemap.stale, 0);
  assert.ok(got.codemap.unbuilt >= 1, JSON.stringify(got.codemap));
  assert.equal(got.warnings.length, 1, 'the planner resolve\'s warning, relayed once');
  assert.match(got.warnings[0], /roles\.cad-planner\.effort="bogus"/);
  assert.deepEqual([got.testing, got.args.plan_check], [true, true]);
  const prompt = readFileSync(got.args.planner.prompt_file, 'utf8');
  assert.match(prompt, new RegExp(`^Requirements: ${TOKENS.join(', ')}$`, 'm'));
  assert.match(prompt, /^Plan shape \(from CONTEXT, directive\): one plan per endpoint$/m);
  assert.match(prompt, /<testing_policy>\nA testing policy is active[^\n]*\n<\/testing_policy>/, 'a CI job enforces it, so no CI task is asked for');
  assert.match(prompt, /<code_map>[\s\S]*<\/code_map>/);
  assert.match(prompt, /^- login tokens now rotate on refresh too - phases\/1\/SUMMARY\.md, phase 1$/m);
  assert.match(prompt, /^- login tokens should expire after a day - CAPTURE\.md$/m);

  // no forge to compare the workflow files against: the policy can't be checked, which main hears as a warning
  config(base);
  const resumed = scratch('cadphase-', t);
  writeFileSync(join(resumed, 'surfaced.json'), '{');
  const unchecked = cli(['plan-prep', '--phase', '2', '--out-dir', resumed, '--from', 'checks']);
  assert.equal(unchecked.ok, true, JSON.stringify(unchecked));
  assert.equal('too_big' in unchecked, false, 'a resumed run already answered the size ask');
  assert.ok(unchecked.warnings.some((w) => /^test-policy check: .*git\.forge_provider is unset/.test(w)), JSON.stringify(unchecked.warnings));
  const resumedPrompt = readFileSync(unchecked.args.planner.prompt_file, 'utf8');
  assert.doesNotMatch(resumedPrompt, /No CI job enforces/);
  assert.doesNotMatch(resumedPrompt, /<recalled_memory>/, 'an unreadable surfaced set recalls nothing');
  assert.equal(readFileSync(join(resumed, 'surfaced.json'), 'utf8'), '{', 'a resumed run never searches again');

  // the forge is there and no workflow runs the command: the plan's first task builds the CI job
  config({ ...base, git: { forge_provider: 'github' } });
  put('.github/workflows/test.yml', 'jobs: {}\n');
  const empty = scratch('cadphase-', t);
  writeFileSync(join(empty, 'surfaced.json'), '');
  const ungated = cli(['plan-prep', '--phase', '2', '--out-dir', empty, '--from', 'checks']);
  assert.equal(ungated.warnings.some((w) => w.startsWith('test-policy check')), false, JSON.stringify(ungated.warnings));
  const ungatedPrompt = readFileSync(ungated.args.planner.prompt_file, 'utf8');
  assert.match(ungatedPrompt, /No CI job enforces the policy yet/);
  assert.doesNotMatch(ungatedPrompt, /<recalled_memory>/, 'an empty surfaced set recalls nothing');
});

test('plan-prep: a gaps run names the next plan file and the gap items, and a project with no git or no recall adds neither block', (t) => {
  const { dir, out, cli, put } = project(t, { git: false, files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Base' }, { n: 2, name: 'Empty' }, { n: 3 }]),
    '.planning/phases/1/PLAN-1.md': plan(),
    '.planning/phases/1/PLAN-2.md': plan(),
    '.planning/phases/1/CONTEXT.md': '# Phase 1 Context\n\nPlan shape:\n',
    '.planning/config.json': JSON.stringify({ planning: { code_map: true, commit_docs: false }, memory: { backend: 'none' } }),
  } });
  put('gaps.md', '- the login form drops the token\n');
  const gaps = join(dirname(dir), 'gaps.md');
  const got = cli(['plan-prep', '--phase', '1', '--out-dir', out, '--gaps-file', gaps]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.target, got.args.gaps, got.args.commit], ['PLAN-3.md', true, false]);
  assert.equal('plans_exist' in got || 'guard' in got || 'codemap' in got, false, JSON.stringify(got));
  const prompt = readFileSync(got.args.planner.prompt_file, 'utf8');
  assert.match(prompt, /^Mode: gaps$/m);
  assert.match(prompt, /^Plan shape \(from CONTEXT, directive\): not specified$/m);
  assert.match(prompt, /^- \.planning\/phases\/1\/UAT\.md plus existing PLAN\* and SUMMARY\* files$/m);
  assert.ok(prompt.includes(`\n- ${gaps}: the gap items to close`));
  assert.match(prompt, /^Write \.planning\/phases\/1\/PLAN-3\.md\.$/m);
  assert.doesNotMatch(prompt, /<code_map>|<recalled_memory>/);
  assert.equal(existsSync(join(out, 'surfaced.json')) || existsSync(join(out, 'run-token')), false, 'memory.backend none recalls nothing');
  // and its count needs no surfaced set: the record says the backend is off instead
  const cite = cli(['plan-step', '--phase', '1', '--out-dir', out, '--step', 'cite']).cite;
  assert.deepEqual([cite.backend, cite.surfaced, cite.cited], ['none', 0, 0], JSON.stringify(cite));

  assert.equal(cli(['plan-prep', '--phase', '2', '--out-dir', out, '--gaps-file', gaps]).target, 'PLAN-1.md');
  assert.equal(cli(['plan-prep', '--phase', '3', '--out-dir', out]).name, 'Phase 3', 'a detail heading with no name reads as the phase');
  assert.equal(cli(['plan-prep', '--phase', '1', '--out-dir', out, '--gaps-file', join(out, 'none.md')]).reason, 'bad-args');
  renameSync(join(dir, 'ROADMAP.md'), join(dir, 'ROADMAP.old'));
  assert.equal(cli(['plan-prep', '--phase', '1', '--out-dir', out]).reason, 'no-phase');
});

test('plan-prep and plan-step hand back a refused agent resolve, and a config they can\'t read sizes nothing', (t) => {
  const { root, out, cli, put } = project(t, { files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Base' }]),
    '.planning/phases/1/PLAN.md': plan(),
  } });
  const step = (name, env) => cli(['plan-step', '--phase', '1', '--out-dir', out, '--step', name], env);
  assert.equal(cli(['plan-step', '--out-dir', out, '--step', 'checks']).detail, 'plan-step needs --phase <N>');
  assert.match(cli(['plan-step', '--phase', '1', '--out-dir', join(out, 'gone'), '--step', 'checks']).detail, /needs --out-dir/);
  // a schema whose effort defaults name no rung: route.mjs refuses each of the three roles and prints no detail
  const schema = JSON.parse(readFileSync(SCHEMA, 'utf8'));
  for (const role of ['cad-planner', 'cad-plan-checker', 'cad-reviewer']) schema.keys[`roles.${role}.effort`].default = 'none';
  put('schema.json', JSON.stringify(schema));
  const rungless = { CADENCE_TEST_SEAM: '1', CADENCE_CONFIG_SCHEMA: join(root, 'schema.json') };
  const prep = cli(['plan-prep', '--phase', '1', '--out-dir', out], rungless);
  assert.equal(prep.reason, 'resolve-refused', JSON.stringify(prep));
  assert.equal(typeof prep.detail, 'string');
  for (const name of ['revise', 'check', 'recheck']) assert.equal(step(name, rungless).reason, 'resolve-refused', name);
  assert.deepEqual([step('review', rungless).gate, existsSync(join(out, 'reviewer-prompt.md'))], ['unresolved', false]);

  // no schema at all: the resolve's own detail comes through, and the config read fails with it
  const missing = { CADENCE_TEST_SEAM: '1', CADENCE_CONFIG_SCHEMA: join(root, 'gone.json') };
  assert.match(cli(['plan-prep', '--phase', '1', '--out-dir', out], missing).detail, /gone\.json/);
  const review = step('review', missing);
  assert.deepEqual([review.ok, review.gate], [true, 'unresolved']);
  assert.match(review.detail, /gone\.json/);
  const checks = step('checks', missing);
  assert.equal(checks.ok, true, JSON.stringify(checks));
  assert.deepEqual([checks.plans, checks.over_tasks, checks.over_bytes], [[], [], []]);
  assert.equal(typeof checks.size_detail, 'string');
});

/** A brief over its 32 KiB ceiling, which nothing in it can cut. */
const HUGE = 'x'.repeat(33 * 1024);

test('plan-step checks: each plan\'s overrun, brief refusal, unread Reads and lease refusal is reported, and a gaps run leaves a finished plan alone', (t) => {
  const { dir, out, cli, sh } = project(t, { files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Base' }]),
    '.planning/config.json': JSON.stringify({ workflow: { max_plan_bytes: 10 } }),
    'a.mjs': 'export const a = 1;\n',
    // nine tasks against a ceiling of eight, and a declared file not written yet
    '.planning/phases/1/PLAN-1.md': plan({ tasks: 9, front: ['files:', '  - src/new.mjs'] }),
    // no tasks to brief and no lease at all
    '.planning/phases/1/PLAN-2.md': '---\nphase: 1\n---\n# Plan\n\nNothing here yet.\n',
    '.planning/phases/1/PLAN-3.md': plan({ action: HUGE }),
    // finished, with a lease spelling the census can't read and a Reads entry nothing indexed
    '.planning/phases/1/PLAN-4.md': plan({ front: ['files:', '  - ./a.mjs'], reads: 'src/gone.mjs' }),
    '.planning/phases/1/records/reports/plan-4.md': 'PLAN COMPLETE\n',
  } });
  // tracked, so the code map made below indexes it
  sh('add', 'a.mjs');
  const checks = (...more) => cli(['plan-step', '--phase', '1', '--out-dir', out, '--step', 'checks', ...more]);
  const c = checks();
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.deepEqual(c.over_tasks, [{ plan: 'PLAN-1.md', measured: 9, ceiling: 8, absent: 1 }]);
  // a.mjs is 20 bytes against a ceiling of 10, and it is on disk
  assert.deepEqual(c.over_bytes.map((o) => [o.plan, o.measured, o.ceiling, 'absent' in o]), [['PLAN-3.md', 20, 10, false], ['PLAN-4.md', 20, 10, false]]);
  assert.deepEqual(c.brief.map((b) => [b.plan, b.kind]), [['PLAN-2.md', 'revise'], ['PLAN-3.md', 'split']]);
  assert.deepEqual(c.notes, ['PLAN-4.md: brief Reads unchecked']);
  assert.deepEqual(c.census.map((x) => [x.plan, x.reason, 'frontmatter_issues' in x]), [['PLAN-2.md', 'empty-lease', false], ['PLAN-4.md', 'unparsed-lease', true]]);
  assert.ok(c.census.every((x) => typeof x.detail === 'string' && x.detail), 'a refusal with no detail carries its hint');

  const g = checks('--gaps');
  assert.deepEqual([g.notes, g.census.map((x) => x.plan)], [[], ['PLAN-2.md']]);

  // once a code map exists, a Reads entry it doesn't index is named
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ workflow: { max_plan_bytes: 10 }, planning: { code_map: true } }));
  assert.equal(cli(['codemap', 'scan']).ok, true);
  assert.deepEqual(checks().notes, ['PLAN-4.md: brief Reads missing from the index: src/gone.mjs']);
});

test('plan-step: check, redo, cite and review without a prep read the full documents, and the review answers each gate', (t) => {
  const { root, out, cli, put, config } = project(t, { files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Auth', reqs: ['AUTH-01'] }, { n: 2, name: 'Later', detail: false }]),
    '.planning/phases/1/PLAN.md': plan(),
    '.planning/phases/2/PLAN.md': plan(),
    // a records folder that is a file: the review's findings have nowhere to go
    '.planning/phases/2/records': 'not a folder\n',
  } });
  const base = { testing: { scope: 'focused' }, roles: { 'cad-reviewer': { effort: 'high' } } };
  config(base);
  const step = (name, phase = '1', ...more) => cli(['plan-step', '--phase', phase, '--out-dir', out, '--step', name, ...more]);

  const check = readFileSync(step('check').prompt_file, 'utf8');
  assert.match(check, /^Phase: 1 - Auth\nGoal: goal 1\nRequirements: AUTH-01$/m);
  assert.match(check, /^Testing policy: active\./m);
  assert.match(check, /^- \.planning\/ROADMAP\.md and \.planning\/REQUIREMENTS\.md\n- \.planning\/phases\/1\/CONTEXT\.md \(if present\)$/m);
  assert.match(readFileSync(step('check', '2').prompt_file, 'utf8'), /^Phase: 2 - Phase 2\nGoal: \nRequirements: none named$/m, 'no detail block, so the phase stands as its number');
  assert.equal(step('redo').reason, 'no-prompt');
  assert.match(step('cite').cite.refused, /--payload/, 'no recall ran, so there is no surfaced set to count against');

  assert.equal(step('review', '2').reason, 'records-refused');
  const r = step('review');
  assert.equal(r.gate, 'advisory', JSON.stringify(r));
  const text = readFileSync(r.reviewer.prompt_file, 'utf8');
  assert.ok(text.includes(`checked against ${join(root, '.planning/ROADMAP.md')}, ${join(root, '.planning/REQUIREMENTS.md')} and ${join(root, '.planning/phases/1/CONTEXT.md')} (optional`), text);
  assert.match(text, /^A test finding must meet the completion rule/m);
  assert.ok(r.warnings.some((w) => /^`plan` resolves at effort `low`; .* pinned at `high`, so it runs `high`/.test(w)), JSON.stringify(r.warnings));

  config({ ...base, review: { triggers: { plan: { gate: 'off' } } } });
  assert.deepEqual(step('review'), { ok: true, phase: '1', gate: 'off', reviewer: null, warnings: [] });
  // a cross-model reviewer is enabled only by the user-global layer
  config(base);
  put('no-global.json', JSON.stringify({ review: { reviewers: ['openai'], providers: { openai: { tiers: { cheap: 'gpt-x' } } } } }));
  assert.deepEqual(step('review'), { ok: true, phase: '1', gate: 'advisory-cross-model', detail: 'advisory with reviewers ["openai"]' });
  rmSync(join(root, 'no-global.json'));

  // after a prep: the cite counts against the surfaced set, and a redo writes the revision prompt with no snapshot
  assert.equal(cli(['plan-prep', '--phase', '1', '--out-dir', out]).ok, true);
  const cite = step('cite', '1', '--point', 'committed');
  assert.deepEqual([cite.point, typeof cite.cite.surfaced, typeof cite.cite.cited], ['committed', 'number', 'number'], JSON.stringify(cite));
  const redo = step('redo');
  assert.match(readFileSync(redo.prompt_file, 'utf8'), /^Mode: revision$/m);
  assert.equal(existsSync(join(out, 'before')), false, 'only a revise snapshots the plans for the narrowed re-check');
  assert.match(readFileSync(step('check').prompt_file, 'utf8'), new RegExp(`^- ${join(out, 'phase-input.md')}\n</verification_context>`, 'm'));

  config({ ...base, review: { triggers: { plan: { gate: 'blocking' } } } });
  assert.deepEqual(step('review'), { ok: true, phase: '1', gate: 'blocking' }, 'a gate that waits on someone writes no reviewer');
  // the trigger's effort agrees with the reviewer's rung, so nothing is said
  config({ ...base, review: { triggers: { plan: { effort: 'high' } } } });
  const agreed = step('review');
  assert.equal(agreed.gate, 'advisory', JSON.stringify(agreed));
  assert.equal(agreed.warnings.some((w) => w.startsWith('`plan` resolves at effort')), false, JSON.stringify(agreed.warnings));
});

const REQS = (active) => `# Requirements: Fixture\n\n${active ? '## Active\n\n- [ ] **AUTH-01**: sign in\n\n' : ''}## Traceability\n\n| Requirement | Phase | Status |\n|---|---|---|\n`;

test('plan-step commit: seeded rows commit REQUIREMENTS.md with the plans; orphans, a cursor it can\'t set and a git that won\'t commit are reported', (t) => {
  const { out, cli, put, sh } = project(t, { files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Auth', reqs: ['AUTH-01'] }, { n: 2, name: 'Extra', listed: false }]),
    '.planning/REQUIREMENTS.md': REQS(true),
    '.planning/phases/1/PLAN.md': plan({ front: ['requirements: [AUTH-01]', 'files:', '  - a.mjs'] }),
    '.planning/phases/2/PLAN.md': plan({ front: ['requirements: [AUTH-02]', 'files:', '  - a.mjs'] }),
  } });
  const commit = (phase, dir = out) => cli(['plan-step', '--phase', phase, '--out-dir', dir, '--step', 'commit', '--commit']);
  assert.equal(cli(['plan-prep', '--phase', '1', '--out-dir', out]).ok, true);
  const one = commit('1');
  assert.deepEqual([one.traceability, one.commit.committed, typeof one.total], [{ seeded: ['AUTH-01'] }, true, 'number'], JSON.stringify(one));
  assert.equal(typeof one.cite.surfaced, 'number', 'the prep\'s surfaced set is counted');
  assert.match(sh('show', '--name-only', '--format=', 'HEAD'), /\.planning\/REQUIREMENTS\.md/);

  // phase 2 has a detail block and no checklist line, REQUIREMENTS.md lost its Active section, and git's index is locked
  put('.planning/REQUIREMENTS.md', REQS(false));
  put('.git/index.lock', '');
  const two = commit('2', scratch('cadphase-', t));
  assert.deepEqual(two.traceability, { seeded: [], orphan_ids: ['AUTH-02'], no_active_section: true }, JSON.stringify(two));
  assert.deepEqual([two.total, typeof two.cursor_detail], [null, 'string']);
  assert.deepEqual(two.commit, { committed: false, why: 'git add or git commit failed; the plan files are written and not committed' });
  assert.equal(sh('log', '-1', '--format=%s'), 'docs: plan phase 1 - Auth');
  assert.match(two.cite.refused, /--payload/, 'no prep ran in that scratch dir, so there is no surfaced set to count');
});

test('plan-range refuses bad flags, a phase that isn\'t a folder, a range git can\'t resolve and a ranges file it can\'t read', (t) => {
  const { dir, cli, put, sh } = project(t, { files: {
    '.planning/ROADMAP.md': roadmap([{ n: 1, name: 'Base' }, { n: 2, name: 'Odd' }]),
    '.planning/phases/1/PLAN.md': plan(),
    '.planning/phases/2': 'a file, not a phase folder\n',
  } });
  put('a.txt', 'a\n');
  sh('add', 'a.txt');
  sh('commit', '-q', '-m', 'a');
  const a = sh('rev-parse', 'HEAD~1');
  const b = sh('rev-parse', 'HEAD');
  const range = (...args) => cli(['plan-range', ...args]);
  for (const args of [['--plan', '1', '--first', a, '--last', b], ['--phase', '1', '--first', a, '--last', b],
    ['--phase', '1', '--plan', '1', '--last', b], ['--phase', '2', '--plan', '1', '--first', a, '--last', b]]) {
    assert.equal(range(...args).reason, 'bad-args', args.join(' '));
  }
  assert.equal(range('--phase', '1', '--plan', '1', '--first', 'nosuchref', '--last', b).reason, 'unresolved-range');

  const file = join(dir, 'phases', '1', 'records', 'ranges.json');
  const rec = (body) => { rmSync(file, { recursive: true, force: true }); if (typeof body === 'string') put('.planning/phases/1/records/ranges.json', body); else mkdirSync(file, { recursive: true }); };
  for (const [body, why] of [[null, /not a regular file/], ['{', /is not JSON/], ['{}', /holds no ranges list/], ['{"ranges":[{"plan":"1"}]}', /ranges\[0\] is not a plan key/]]) {
    rec(body);
    const got = range('--phase', '1', '--plan', '1', '--first', a, '--last', b);
    assert.equal(got.reason, 'unreadable-ranges', JSON.stringify(got));
    assert.match(got.detail, why);
  }
  // another call holds the file: this one waits out its budget and records nothing
  rec('{"ranges":[]}\n');
  put('.planning/phases/1/records/ranges.json.lock', '');
  assert.equal(range('--phase', '1', '--plan', '1', '--first', a, '--last', b).reason, 'ranges-locked');
  rmSync(`${file}.lock`);
  assert.equal(readFileSync(file, 'utf8'), '{"ranges":[]}\n');
  // a record written before ranges carried a time still reads, and a new one goes in beside it
  rec(`${JSON.stringify({ ranges: [{ plan: '0', first: a, last: b }] })}\n`);
  assert.equal(range('--phase', '1', '--plan', '1', '--first', a, '--last', b).recorded, true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).ranges.map((r) => [r.plan, 'at' in r]), [['0', false], ['1', true]]);
});
