// the build-wave routine path's other answers: each condition wave-prep says no on, the stories it and wave-settle hand back, and what wave-check and wave-state read
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WHO, agileCli, payloadFile, globalFileFor, projectSettings, startedAgile, topSettings } from './planning.test.mjs';
import { cli, config, waveCheck, wavePrep, waveSettle, waveShapeWhy, waveState } from '../cadence-core/bin/lib/agile-wave-run.mjs';

// every temp folder a test here makes, removed once the file is done
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix = 'cadwave-') => { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; };

// the in-process calls spawn git and the seams with this env, so the user's signing, settings and global config stay out
const home = temp();
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO,
  CADENCE_GLOBAL_CONFIG: join(home, 'no-global.json'), CADENCE_USER_SETTINGS: join(home, 'no-user.json'), CADENCE_MANAGED_SETTINGS: join(home, 'no-managed.json') });
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8' }).trim();
const setConfig = (dir, edit) => { projectSettings(dir, edit); };
// workflow.test_command is honoured from the user-global layer only, so a test that needs one writes that layer
const useGlobal = (t, dir, cfg) => { topSettings(dir, (top) => { Object.assign(top, cfg); }); };
/** The project with no testing policy: its policy file is gone. */
const dropPolicy = (dir) => rmSync(join(dirname(dir), '.github', 'cadence', 'coverage-policy.json'), { force: true });
const status = (dir, id) => agileCli(dir, 'story', 'show', '--id', id).record.status;
const plan = (file) => `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n`;

/** Two ready stories with their plans, touching a.mjs and b.mjs; their IDs. */
function plannedStories(dir) {
  return ['a.mjs', 'b.mjs'].map((file) => {
    const got = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(agileCli(dir, 'story', 'move', '--id', got.record.id, '--to', 'ready').ok, true);
    assert.equal(agileCli(dir, 'story', 'edit', '--id', got.record.id, '--payload', payloadFile(dir, { plan: plan(file) })).ok, true);
    assert.equal(agileCli(dir, 'story', 'edit', '--id', got.record.id, '--payload', payloadFile(dir, { planned: true })).ok, true);
    return got.record.id;
  });
}

/** A sprint of two planned stories on a building sprint branch, set up as the build's step 4a meets it. */
function project(t) {
  const dir = startedAgile('cad-wave-', t);
  // the in-process calls read the user's file this project's settings are in
  const was = process.env.CADENCE_GLOBAL_CONFIG;
  process.env.CADENCE_GLOBAL_CONFIG = globalFileFor(dir);
  t.after(() => { process.env.CADENCE_GLOBAL_CONFIG = was; });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const ids = plannedStories(dir);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  setConfig(dir, (cfg) => {
    cfg.parallelization = { enabled: true, use_worktrees: true };
    cfg.review = { ...cfg.review, triggers: { ...cfg.review.triggers, diff: { gate: 'advisory' } } };
  });
  mkdirSync(join(dirname(dir), '.claude'), { recursive: true });
  writeFileSync(join(dirname(dir), '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }));
  writeFileSync(join(dirname(dir), '.gitignore'), '/payload-*.json\n/no-global.json\n/.claude/\n');
  git(dir, 'add', '-f', '--', '.gitignore', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return dir;
}

/** The executor's branch for a story, one commit off `from` touching `file`; its tip. */
function branchWith(dir, story, from, file, subject = `feat(1-${story}): ${file}`) {
  git(dir, 'switch', '-q', '-c', `cadence/sprint-1-${story}`, from);
  writeFileSync(join(dirname(dir), file), `export const x = '${story}';\n`);
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-q', '-m', subject);
  const tip = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  return tip;
}

/** A prep with TMPDIR pointed elsewhere, or unset with null, its scratch owned by the test. */
function prepIn(tmp, dir) {
  const was = process.env.TMPDIR;
  if (tmp === null) delete process.env.TMPDIR; else process.env.TMPDIR = tmp;
  try {
    const got = wavePrep(dir, 1, dirname(dir));
    if (got.scratch) made.push(got.scratch);
    return got;
  } finally {
    if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was;
  }
}
const prep = (dir) => prepIn(temp(), dir);

test('waveShapeWhy: names the first wave condition of step 5a that fails, and null once all hold', () => {
  const ready = (id, extra = {}) => ({ id, status: 'ready', ...extra });
  assert.match(waveShapeWhy([ready('ST-1')]), /fewer than two stories/);
  assert.match(waveShapeWhy([ready('ST-1'), { id: 'ST-2', status: 'in-progress' }]), /not ready/);
  assert.match(waveShapeWhy([ready('ST-1'), ready('ST-2', { main_tree: true })]), /builds in the main tree/);
  assert.equal(waveShapeWhy([ready('ST-1'), ready('ST-2', { main_tree: false })]), null);
});

test('cli answers a seam that printed no JSON as unreadable, and config reads a refused get as no settings', () => {
  const root = temp();
  const got = cli(root, 'no-such-seam.mjs', ['x']);
  assert.deepEqual([got.ok, got.reason], [false, 'unreadable']);
  assert.match(got.detail, /no-such-seam\.mjs x printed no JSON/);
  assert.deepEqual(config(root, ['no.such.key']), {});
});

test('wave-prep: each missing condition answers side_by_side false with its why and moves nothing, and a refused wave comes back as it is', (t) => {
  const dir = project(t);
  const no = (why) => { const got = prep(dir); assert.deepEqual([got.ok, got.side_by_side], [true, false], JSON.stringify(got)); assert.match(got.why, why); };
  const missing = wavePrep(dir, 9, dirname(dir));
  assert.deepEqual([missing.ok, missing.reason], [false, 'no-record']);
  assert.match(missing.detail, /sprints\/9\//);

  setConfig(dir, (cfg) => { cfg.parallelization.enabled = false; });
  no(/parallelization\.enabled and parallelization\.use_worktrees are not both true/);
  setConfig(dir, (cfg) => { cfg.parallelization.enabled = true; });

  writeFileSync(join(dirname(dir), '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'fresh' } }));
  no(/the host does not fork a worktree from HEAD/);
  writeFileSync(join(dirname(dir), '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }));

  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'waits on a call').ok, true);
  no(/fewer than two stories/);
  assert.equal(agileCli(dir, 'story', 'unhold', '--id', 'ST-2').ok, true);

  // a plan that marks a task as needing the main checkout keeps the whole wave there
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: `---\nmain_tree: true\n---\n${plan('a.mjs')}` })).ok, true);
  no(/its plan sets main_tree, so it builds in the main tree/);

  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: plan('a.mjs') })).ok, true);
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { planned: true })).ok, true);

  // a scratch path the build's shell lines can't quote safely is refused before anything moves
  const spaced = join(temp(), 'a b');
  mkdirSync(spaced);
  assert.throws(() => prepIn(spaced, dir), /scratch-unsafe/);
  for (const id of ['ST-1', 'ST-2']) assert.equal(status(dir, id), 'ready');

  // every condition holds now; a cap below one is no cap, so the batch falls back to three
  setConfig(dir, (cfg) => { cfg.parallelization.max_concurrent_agents = 0; });
  const went = prep(dir);
  assert.deepEqual([went.side_by_side, went.args?.batch_size], [true, 3], JSON.stringify(went));
  no(/the wave answer is unfinished, so its stories are finished through build-unfinished\.md/);
});

test('wave-prep: a repository with no commit yet has no HEAD for the worktrees to start from', (t) => {
  const dir = startedAgile('cad-wave-', t);
  git(dir, 'init', '-q', '-b', 'main');
  const ids = plannedStories(dir);
  const sprint = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  setConfig(dir, (cfg) => { cfg.parallelization = { enabled: true, use_worktrees: true }; });
  mkdirSync(join(dirname(dir), '.claude'));
  writeFileSync(join(dirname(dir), '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }));
  const got = prep(dir);
  assert.deepEqual([got.ok, got.reason], [false, 'no-head'], JSON.stringify(got));
  for (const id of ids) assert.equal(status(dir, id), 'ready');
});

test('wave-prep: each prompt says what the config and the tree hold, each config warning comes back once, and the batch is the configured cap', (t) => {
  const dir = project(t);
  dropPolicy(dir);
  setConfig(dir, (cfg) => {
    cfg.parallelization.max_concurrent_agents = 2;
    cfg.review.triggers.risk_surface = { surfaces: [], waive_routing_floor: 'auth' };
  });
  writeFileSync(join(dirname(dir), 'CLAUDE.md'), '# rules\n');
  // with TMPDIR unset the scratch goes where mktemp's would, the system's temp folder
  const was = process.env.TMPDIR;
  delete process.env.TMPDIR;
  const system = tmpdir();
  if (was !== undefined) process.env.TMPDIR = was;
  const got = prepIn(null, dir);
  assert.equal(got.side_by_side, true, JSON.stringify(got));
  assert.equal(dirname(got.scratch), system);
  assert.equal(got.args.batch_size, 2);
  // both stories' resolves carry the same two warnings, relayed once each
  assert.equal(got.warnings.length, 2);
  assert.ok(got.warnings.some((w) => /waive_routing_floor="auth" is not a list/.test(w)));
  assert.ok(got.warnings.some((w) => /surfaces resolves to no category/.test(w)));
  for (const s of got.args.stories) {
    assert.match(s.prompt, new RegExp(`Read first: ${join(dirname(dir), 'CLAUDE.md')}`));
    assert.match(s.prompt, /No layer answered the risk surfaces, so all apply: auth, migrations, billing, concurrency, destructive, secrets, api_contract, untrusted_input\./);
    assert.doesNotMatch(s.prompt, /testing policy/);
  }
});

// root writes through a read-only folder, so there the move can't be made to refuse this way
test('wave-prep: a move the records folder refuses leaves both stories out and ready, so none goes side by side', { skip: process.getuid?.() === 0 }, (t) => {
  const dir = project(t);
  const stories = join(dir, 'agile', 'stories');
  chmodSync(stories, 0o555);
  let got;
  try { got = prep(dir); } finally { chmodSync(stories, 0o755); }
  assert.deepEqual([got.ok, got.side_by_side, got.moved], [true, false, []], JSON.stringify(got));
  assert.deepEqual(got.left.map((l) => [l.story, l.reason]), [['ST-1', 'move-refused'], ['ST-2', 'move-refused']]);
  for (const id of ['ST-1', 'ST-2']) assert.equal(status(dir, id), 'ready');
});

test('wave-prep: a scratch folder inside the agile folder refuses every brief, so the moved stories are named in left and none goes side by side', (t) => {
  const dir = project(t);
  const inside = join(dir, 'agile', 'tmp');
  mkdirSync(inside);
  const got = prepIn(inside, dir);
  assert.deepEqual([got.ok, got.side_by_side, got.moved], [true, false, []], JSON.stringify(got));
  assert.match(got.why, /fewer than two stories are left after the moves, briefs and resolves/);
  assert.deepEqual(got.left.map((l) => [l.story, l.reason]), [['ST-1', 'brief-refused'], ['ST-2', 'brief-refused']]);
  assert.match(got.left[0].detail, /inside/);
  // the moves stand, so the next run's step 5f resumes both
  for (const id of ['ST-1', 'ST-2']) assert.equal(status(dir, id), 'in-progress');
});

test('wave-settle: a kept worktree is removed with its branch, a story with no branch is handed back, a passing suite is reported, and the check and state follow the story', async (t) => {
  const dir = project(t);
  dropPolicy(dir);
  useGlobal(t, dir, { workflow: { test_command: 'exit 0' } });
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'no testing policy');
  const pre = git(dir, 'rev-parse', 'HEAD');
  for (const s of ['ST-1', 'ST-2']) assert.equal(agileCli(dir, 'story', 'move', '--id', s, '--to', 'in-progress').ok, true);
  const tip = branchWith(dir, 'ST-1', pre, 'a.mjs');
  // the host kept ST-1's worktree, so the settle removes it before deleting the branch
  const wt = join(temp(), 'wt');
  git(dir, 'worktree', 'add', '-q', wt, 'cadence/sprint-1-ST-1');
  const out = temp();
  const got = await waveSettle(dir, 1, { pre, stories: ['ST-1', 'ST-2'], outDir: out });
  assert.deepEqual(got.cleared.map((c) => c.story), ['ST-1']);
  assert.deepEqual(got.back.map((b) => [b.story, b.reason]), [['ST-2', 'no-commit']]);
  assert.deepEqual(got.suite, { ran: true, command: 'exit 0', passed: true, code: 0, log: join(out, 'wave-suite.log') });
  assert.equal(existsSync(wt), false);
  assert.throws(() => git(dir, 'rev-parse', '--verify', '-q', 'refs/heads/cadence/sprint-1-ST-1'));
  assert.doesNotMatch(readFileSync(got.cleared[0].reviewer.prompt_file, 'utf8'), /completion rule/);
  assert.equal(status(dir, 'ST-1'), 'review');

  // wave-check reads ST-1's own range, so built is the HEAD it starts at, and with no policy the prompt names none
  const check = waveCheck(dir, 1, 'ST-1', out);
  assert.equal(check.built, git(dir, 'rev-parse', 'HEAD'));
  assert.doesNotMatch(readFileSync(check.prompt_file, 'utf8'), /testing policy|test_command/);
  const failed = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', payloadFile(dir, { built: tip, lines: [{ line: 'it works', ruling: 'fail', showed: 'it threw' }] }));
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.deepEqual(waveState(dir, 1, ['ST-1']).stories, [{ story: 'ST-1', status: 'in-progress', planned: true, failed: [1] }]);
});

test('wave-settle: a branch still at the wave\'s start landed nothing, so it is handed back as no-commit with its worktree and branch gone', async (t) => {
  const dir = project(t);
  const pre = git(dir, 'rev-parse', 'HEAD');
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  git(dir, 'branch', 'cadence/sprint-1-ST-1', pre);
  const wt = join(temp(), 'wt');
  git(dir, 'worktree', 'add', '-q', wt, 'cadence/sprint-1-ST-1');
  const got = await waveSettle(dir, 1, { pre, stories: ['ST-1'], outDir: temp() });
  assert.deepEqual(got.back.map((b) => [b.story, b.reason]), [['ST-1', 'no-commit']]);
  assert.deepEqual([got.merged, got.cleared], [[], []]);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), pre);
  assert.equal(existsSync(wt), false);
  assert.throws(() => git(dir, 'rev-parse', '--verify', '-q', 'refs/heads/cadence/sprint-1-ST-1'));
});

test('wave-settle: a merge git refuses stops the wave with nothing merged, and a later range refusal hands back only its own story', async (t) => {
  const dir = project(t);
  const pre = git(dir, 'rev-parse', 'HEAD');
  for (const s of ['ST-1', 'ST-2']) assert.equal(agileCli(dir, 'story', 'move', '--id', s, '--to', 'in-progress').ok, true);
  branchWith(dir, 'ST-1', pre, 'a.mjs');
  branchWith(dir, 'ST-2', pre, 'b.mjs', 'wip');
  // an untracked a.mjs in the main tree makes git refuse ST-1's merge with no conflicted path
  writeFileSync(join(dirname(dir), 'a.mjs'), 'mine\n');
  const out = temp();
  const stopped = await waveSettle(dir, 1, { pre, stories: ['ST-1', 'ST-2'], outDir: out });
  assert.deepEqual(stopped.back.map((b) => [b.story, b.reason]), [['ST-1', 'merge-refused'], ['ST-2', 'not-merged']]);
  assert.match(stopped.back[0].detail, /a\.mjs/);
  assert.deepEqual([stopped.cleared, stopped.merged, stopped.suite.ran], [[], [], false]);

  rmSync(join(dirname(dir), 'a.mjs'));
  // an open range on ST-1 refuses the pair the settle records
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start').ok, true);
  const got = await waveSettle(dir, 1, { pre, stories: ['ST-1', 'ST-2'], outDir: out });
  assert.deepEqual(got.back.map((b) => [b.story, b.reason]), [['ST-1', 'range-refused']]);
  assert.deepEqual(got.cleared.map((c) => c.story), ['ST-2']);
  assert.deepEqual(got.merged.map((m) => [m.story, m.unmarked.map((u) => u.subject)]), [['ST-2', ['wip']]]);
});

test('wave-check and wave-state: a story with no range is checked against an empty built, an unknown one is unusable, and the state names a hold and a missing record', (t) => {
  const dir = project(t);
  useGlobal(t, dir, { workflow: { test_command: 'npm test' } });
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  assert.equal(agileCli(dir, 'story', 'hold', '--id', 'ST-2', '--why', 'waits on a call').ok, true);
  const out = temp();
  const check = waveCheck(dir, 1, 'ST-1', out);
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(check.built, '');
  const prompt = readFileSync(check.prompt_file, 'utf8');
  assert.match(prompt, /built: \(empty: no project range\)/);
  assert.match(prompt, /A testing policy is active\.\nThe suite command is workflow\.test_command: npm test/);
  assert.equal(waveCheck(dir, 1, 'ST-9', out).reason, 'check-unusable');

  const state = waveState(dir, 1, ['ST-1', 'ST-2', 'ST-9']);
  assert.deepEqual(state.stories.slice(0, 2), [
    { story: 'ST-1', status: 'in-progress', planned: true },
    { story: 'ST-2', status: 'ready', planned: true, held: 'waits on a call' },
  ]);
  assert.equal(state.stories[2].status, null);
  assert.match(state.stories[2].detail, /ST-9\.json is not there/);
});

test('a red merged suite hands every merged story back with the log and leaves it in progress', async (t) => {
  const dir = project(t);
  useGlobal(t, dir, { workflow: { test_command: 'exit 3' } });
  const pre = git(dir, 'rev-parse', 'HEAD');
  const stories = ['ST-1', 'ST-2'];
  for (const id of stories) {
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
    branchWith(dir, id, pre, id + '.mjs');
  }
  const outDir = temp();
  const got = await waveSettle(dir, 1, { pre, stories, outDir });
  const log = join(outDir, 'wave-suite.log');
  assert.deepEqual(got.suite, { ran: true, command: 'exit 3', passed: false, code: 3, log });
  assert.equal(existsSync(log), true);
  assert.deepEqual(got.cleared, []);
  assert.deepEqual(got.back, stories.map((story) => ({ story, reason: 'suite-red', detail: log })));
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, 'wave-settle.json'), 'utf8')), got);
  for (const id of stories) assert.equal(status(dir, id), 'in-progress');
});
