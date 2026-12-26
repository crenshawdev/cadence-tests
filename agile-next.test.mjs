import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRange } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, answerSetup, ignoreScratch, scratch, startAgile, topSettings } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const REFINE = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'refine.md'), 'utf8');
const SKILL = readFileSync(join(ROOT, 'skills', 'cad-next', 'SKILL.md'), 'utf8');

/** One of refine.md's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REFINE);
  assert.ok(m, `refine.md has no step ${name}`);
  return m[1];
};
const flat = (s) => s.replace(/\s+/g, ' ');
const branch = readFileSync(join(ROOT, 'cadence-core', 'references', 'release-branch.md'), 'utf8');

test('only an unanswered version prompts for one, with bad or released versions retried', () => {
  assert.match(flat(branch), /release-version-unanswered[^]*suggest no version[^]*--version '<version>'[^]*space or a quote[^]*bad-version[^]*release-branch-released[^]*ask again/);
  assert.match(flat(branch), /other `ok:false`[^]*detail[^]*hint[^]*end/);
});

const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO });
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) }).stdout);
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};

// Use real story commits and results so the second build must recover the sprint from its branch.
function runToReview(t) {
  const dir = answerSetup(join(scratch('cad-next-built-', t), '.planning'));
  const out = scratch('cad-next-out-', t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  startAgile(dir);
  const items = [{ name: 'Catalog', done_when: ['a book is listed'] }, { name: 'Loans', done_when: ['a loan is recorded'] }];
  ok(cli(dir, 'epic', 'intake', '--payload', payload(dir, { name: 'Lending', outcome: 'A reader can borrow a book', items })));
  git('add', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  git('commit', '-q', '-m', 'docs: add epic E-01', '--', '.planning/agile/epics', '.planning/agile/backlog.json');

  // refinement: BL-1 becomes ST-1 and ST-2 (which builds on ST-1), BL-2 becomes ST-3
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = ok(cli(dir, 'release-branch'));
  assert.equal(release.on_branch, false);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const piece = (file, size, builds_on) => ({ delivers: `the ${file} piece`, acceptance: [`${file} runs`, `${file} is exported`], files: [file], size, builds_on });
  const cuts = { 'BL-1': [piece('a.mjs', 'S', []), piece('b.mjs', 'M', [1])], 'BL-2': [piece('c.mjs', 'S', [])] };
  for (const id of cli(dir, 'backlog', 'show').record.map((e) => e.id)) {
    for (const r of ok(cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: cuts[id] }))).record) ok(cli(dir, 'story', 'move', '--id', r.id, '--to', 'ready'));
  }
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');

  // sprint planning
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  assert.deepEqual(cli(dir, 'sprint', 'ready').stories.map((s) => s.id), ['ST-1', 'ST-2', 'ST-3']);
  const checked = ok(cli(dir, 'sprint', 'ready', '--set', 'ST-1,ST-2,ST-3'));
  ok(cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories })));
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  const before = { main: git('rev-parse', 'main'), release: git('rev-parse', release.branch) };
  const planned = cli(dir, 'sprint', 'show', '--id', '1').record.done_when;
  const stepOf = () => { const s = cli(dir, 'step'); return [s.ok, s.step, s.sprint]; };
  assert.deepEqual(stepOf(), [true, 'build', 1]);

  const built = {};
  const records = (n) => {
    git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    git('commit', '-q', '-m', 'docs: build sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    return n;
  };
  /** One story's steps 6 to 10 as build.md orders them; a test can't dispatch an agent, so the plan, the commit and the result file are written here. */
  const buildStory = (id) => {
    const rec = ok(cli(dir, 'story', 'show', '--id', id)).record;
    const file = rec.files[0];
    ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'story', '--out-dir', out));
    const plan = `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n`;
    ok(cli(dir, 'story', 'edit', '--id', id, '--payload', payload(dir, { plan })));
    assert.deepEqual([ok(cli(dir, 'story', 'size', '--id', id, '--max-tasks', '4')).within, ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'executor')).ok], [true, true]);
    ok(cli(dir, 'story', 'move', '--id', id, '--to', 'in-progress'));
    ok(cli(dir, 'story', 'range', '--id', id, '--start'));
    writeFileSync(join(root, file), 'export const made = true;\n');
    git('add', '--', file);
    git('commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    built[id] = git('rev-parse', 'HEAD');
    ok(cli(dir, 'story', 'range', '--id', id, '--last', 'HEAD'));
    ok(cli(dir, 'story', 'move', '--id', id, '--to', 'review'));
    ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'verifier', '--out-dir', out));
    const shown = ok(cli(dir, 'story', 'show', '--id', id)).record;
    assert.equal(shown.range.at(-1).last, built[id]);
    const verdict = { built: built[id], lines: shown.acceptance.map((line, i) => ({ line, ruling: 'pass', showed: `line ${i + 1} passed` })) };
    const done = ok(cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, verdict)));
    assert.deepEqual([done.record.status, done.failed], ['done', []]);
  };

  // the first build: the stories free of each other
  const first = ok(cli(dir, 'sprint', 'branch', '--id', '1'));
  assert.equal(first.on_branch, false);
  git('switch', first.branch);
  const wave1 = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave1.kind, wave1.sprint_status, wave1.stories.map((s) => s.id)], ['wave', 'planned', ['ST-1', 'ST-3']]);
  assert.deepEqual(wave1.left_out.map((s) => [s.id, s.waits_on]), [['ST-2', ['ST-1']]]);
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'building'));
  for (const s of wave1.stories) buildStory(s.id);
  records();
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-2').record.status, 'ready');

  // the second build starts from the release branch, where the sprint's record still reads planned
  git('switch', release.branch);
  assert.equal(cli(dir, 'sprint', 'show', '--id', '1').record.status, 'planned');
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  const second = ok(cli(dir, 'sprint', 'branch', '--id', '1'));
  assert.deepEqual([second.branch, second.on_branch, second.hint], [first.branch, false, undefined]);
  git('switch', second.branch);
  const wave2 = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave2.kind, wave2.sprint_status, wave2.stories.map((s) => s.id), wave2.left_out], ['wave', 'building', ['ST-2'], []]);
  buildStory('ST-2');
  records();
  assert.deepEqual(stepOf(), [true, 'review', 1]);
  return { dir, root, git, ok, release, first, before, built, planned, stepOf, buildStory, records };
}

test('the calls next.md, refine.md, sprint-planning.md and build.md name, run in order from epic intake through two builds, end with every story done, and the step call answering review, so the run ends with the review next', (t) => {
  const { dir, root, git, release, first, before, built } = runToReview(t);

  // the end state: every story done through the result call, with a plan, a result and its one range
  const tip = git('rev-parse', first.branch);
  for (const id of ['ST-1', 'ST-2', 'ST-3']) {
    const rec = cli(dir, 'story', 'show', '--id', id).record;
    assert.equal(rec.status, 'done', id);
    assert.match(rec.plan, /### Task 1/, id);
    assert.match(rec.result, /^1\. pass: .*\n2\. pass: /, id);
    assert.equal(rec.range.length, 1, id);
    assert.deepEqual(readRange(root, tip, rec.range[0]), { ok: true, picks: [built[id]] }, id);
  }
  const subjects = git('log', '--format=%s', `${release.branch}..${first.branch}`).split('\n').sort();
  assert.deepEqual(subjects, ['docs: build sprint 1', 'docs: build sprint 1', 'feat(1-ST-1): add a.mjs', 'feat(1-ST-2): add b.mjs', 'feat(1-ST-3): add c.mjs']);
  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git('ls-files', '--others', '--cached', '--', '*PLAN.md', '.planning/phases'), '');
  assert.deepEqual({ main: git('rev-parse', 'main'), release: git('rev-parse', release.branch) }, before);
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
});

function showReview({ dir, ok }) {
  assert.equal(cli(dir, 'step').step, 'review');
  assert.equal(ok(cli(dir, 'sprint', 'standing', '--id', '1')).standing, 'no-outcome');
  assert.equal(ok(cli(dir, 'sprint', 'show', '--id', '1')).record.status, 'building');
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review'));
  const shown = ok(cli(dir, 'sprint', 'review', '--id', '1'));
  assert.deepEqual(shown.not_done, []);
  return shown;
}

function acceptSprint({ dir, git, ok }) {
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const rel = ok(cli(dir, 'release-branch'));
  git('switch', rel.branch);
  const merged = ok(cli(dir, 'sprint', 'merge-back', '--id', '1'));
  assert.equal(typeof merged.commit, 'string');
  return rel.branch;
}

// Each run leaves the records tracked and clean with plans stored in stories.
function endState({ dir, git }) {
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git('ls-files', '--others', '--cached', '--', '*PLAN.md', '.planning/phases'), '');
}

test('the calls next.md and review.md name, run from epic intake through the review, accept the sprint onto the release branch and leave main where it was', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before, built, planned } = ctx;
  showReview(ctx);
  assert.equal(release.branch, acceptSprint(ctx));
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), release.branch);
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(git('merge-base', '--is-ancestor', built[id], release.branch) || 'held', 'held', id);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['in-review', 'accepted']);
  assert.deepEqual(sprint.done_when, planned);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
});

test('the calls next.md and review.md name, run from epic intake through the review, send back a story another builds on, land the one left and put both at the top of the backlog as ready', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before } = ctx;
  showReview(ctx);
  // the landing's suite runs the user-global test command, which the scratch repository's environment reads from this file
  topSettings(dir, (top) => { top.workflow = { test_command: 'exit 0' }; });
  ignoreScratch(dir);
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const start = ok(cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1'));
  assert.deepEqual([start.going_back, start.accepted.map((s) => s.story), start.release_branch, start.nothing_to_land], [['ST-1', 'ST-2'], ['ST-3'], release.branch, false]);
  git('switch', start.landing_branch);
  ok(cli(dir, 'sprint', 'landing-pick', '--id', '1'));
  ok(cli(dir, 'sprint', 'landing-suite', '--id', '1'));
  git('switch', start.release_branch);
  const finish = ok(cli(dir, 'sprint', 'landing-finish', '--id', '1'));
  assert.equal(typeof finish.commit, 'string');
  git('add', '--', '.planning/agile/');
  git('commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');

  const landed = git('log', '--format=%s', `${before.main}..${release.branch}`).split('\n');
  assert.ok(landed.includes('feat(1-ST-3): add c.mjs'), landed.join('\n'));
  for (const gone of ['feat(1-ST-1): add a.mjs', 'feat(1-ST-2): add b.mjs']) assert.ok(!landed.includes(gone), gone);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.slice(0, 2).map((e) => e.id).sort(), ['ST-1', 'ST-2']);
  for (const e of backlog.slice(0, 2)) assert.equal(e.record.status, 'ready', e.id);
  assert.equal(git('branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(finish.sprint_branch_deleted, true);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['in-review', 'sent-back']);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), release.branch);
  endState(ctx);
});

test('the calls next.md and review.md name, run from epic intake through the review, fix inside the sprint, build the fix story, review again and accept with the fix on the release branch', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before, built, planned, stepOf, buildStory, records } = ctx;
  showReview(ctx);
  const fix = ok(cli(dir, 'sprint', 'fix-story', '--id', '1', '--payload', payload(dir, { stories: [{ delivers: 'the d.mjs piece', acceptance: ['d.mjs runs'], files: ['d.mjs'], builds_on: [], size: 'S' }] })));
  assert.equal(fix.record[0].id, 'ST-4');
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review, sprint.stories.at(-1)], ['building', '', 'ST-4']);

  // the fix story's build, on the sprint's branch as the first build was
  assert.equal(ok(cli(dir, 'sprint', 'branch', '--id', '1')).on_branch, true);
  const wave = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave.kind, wave.sprint_status, wave.stories.map((s) => s.id), wave.left_out], ['wave', 'building', ['ST-4'], []]);
  buildStory('ST-4');
  records();
  assert.deepEqual(stepOf(), [true, 'review', 1]);

  // the second review and its acceptance
  showReview(ctx);
  assert.equal(release.branch, acceptSprint(ctx));
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(git('merge-base', '--is-ancestor', built[id], release.branch) || 'held', 'held', id);
  const landed = git('log', '--format=%s', `${before.main}..${release.branch}`).split('\n');
  assert.ok(landed.includes('feat(1-ST-4): add d.mjs'), landed.join('\n'));
  assert.equal(git('merge-base', '--is-ancestor', built['ST-4'], release.branch) || 'held', 'held');
  const accepted = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([accepted.status, accepted.review], ['in-review', 'accepted']);
  assert.deepEqual(accepted.done_when, planned);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
});
