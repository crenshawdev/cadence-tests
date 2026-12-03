// Zero-dep tests for the agile path's build workflow: the order of its opening, its two stops and the state its calls leave.
// Run: node --test tests/agile-build.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHO, agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'build.md'), 'utf8');
const FLAT = BUILD.replace(/\s+/g, ' ');

/** One of build.md's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(BUILD);
  assert.ok(m, `build.md has no step ${name}`);
  return m[1].replace(/\s+/g, ' ');
};
const calls = () => [...BUILD.matchAll(/agile\.mjs" ([a-z-]+ [a-z-]+)/g)].map((m) => m[1]);

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
const tip = (dir, branch) => git(dir, 'rev-parse', `refs/heads/${branch}`);

// ---- the opening ----

test('the first call is the sprint branch call, and the switch is made only when on_branch is false, with the branch quoted', () => {
  assert.equal(calls()[0], 'sprint branch');
  const s = step('branch');
  assert.match(s, /Switch only when the answer's `on_branch` is false/);
  assert.match(s, /git switch '<branch>'/);
  assert.match(s, /`branch` single-quoted/);
  assert.match(s, /if git refuses, print what git said and end/);
});

test('a run from the release branch is told apart by nothing but on_branch, and the file never deletes or renames a branch', () => {
  assert.match(step('branch'), /Nothing else tells the cases apart/);
  assert.match(step('branch'), /never deletes or renames a branch/);
  assert.doesNotMatch(BUILD, /git branch (-[dDmM]|--delete|--move)/);
});

test('the wave call comes after the switch and before the move, and the move to building is made only for a planned sprint', () => {
  assert.deepEqual(calls().slice(0, 3), ['sprint branch', 'sprint wave', 'sprint move']);
  assert.match(step('wave'), /After the switch/);
  assert.match(step('first'), /`sprint_status` is `planned`/);
  assert.match(step('first'), /sprint move --id <N> --to building/);
  assert.match(step('first'), /A `building` sprint makes no move/);
  assert.equal([...BUILD.matchAll(/--to building/g)].length, 1);
});

test('each ok:false prints detail and hint and ends, and an answer with no story ends with nothing written', () => {
  for (const name of ['branch', 'wave', 'first']) {
    assert.match(step(name), /On `ok:false`, print `detail` and `hint`, one line each, and end/, name);
  }
  assert.match(step('nothing'), /holds no story[^.]*each story in `left_out` with its `reason`[^.]*and end with nothing written/);
});

test('an answer with none left out says the sprint\'s review is next, and a held story is named as held with the sprint\'s review as where it is split', () => {
  const s = step('nothing');
  assert.match(s, /With no story left out, every story is done: say the sprint's review is next and to run `\/cad-next` again/);
  assert.match(s, /A story marked `held` is named as held, with why/);
  assert.match(s, /the sprint's review is where it goes back to be split/);
  assert.match(s, /every story left is held or builds on a held one[^.]*`\/cad-next` keeps answering the build step for this sprint until the sprint's review is built/);
});

// ---- the calls, in the file's order, on a scratch repository ----

/** A project at the top of a git repository whose planning records are tracked: the release branch holds a planned sprint 1 of two stories that share no file, HEAD on it. */
function project(t) {
  const dir = startedAgile('cad-build-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/5.0');
  const ids = ['a.mjs', 'b.mjs'].map((file) => {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
    return made.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  return dir;
}

test('the opening makes the branch, switches, takes the wave and moves the sprint to building, and leaves the release branch where it was', (t) => {
  const dir = project(t);
  const release = tip(dir, 'release/5.0');
  const branch = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([branch.ok, branch.branch, branch.created, branch.on_branch], [true, 'cadence/sprint-1', true, false], JSON.stringify(branch));
  git(dir, 'switch', '-q', branch.branch);
  assert.equal(head(dir), 'cadence/sprint-1');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.ok, wave.kind, wave.sprint_status, wave.stories.map((s) => s.id), wave.left_out], [true, 'wave', 'planned', ['ST-1', 'ST-2'], []], JSON.stringify(wave));
  const moved = agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building');
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(agileCli(dir, 'step').step, 'build');
  assert.equal(tip(dir, 'release/5.0'), release);
  const again = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([again.ok, again.branch, again.created, again.on_branch], [true, 'cadence/sprint-1', false, true], JSON.stringify(again));
});

test('a second start from the release branch switches to the sprint\'s branch and its wave says the sprint is building, so no move is made', (t) => {
  const dir = project(t);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').created, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 building');
  git(dir, 'switch', '-q', 'release/5.0');

  const got = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([got.ok, got.branch, got.on_branch, got.hint], [true, 'cadence/sprint-1', false, undefined], JSON.stringify(got));
  git(dir, 'switch', '-q', got.branch);
  assert.equal(head(dir), 'cadence/sprint-1');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.ok, wave.sprint_status], [true, 'building'], JSON.stringify(wave));
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
});

// ---- planning a story just before it is built ----

const planStep = () => step('plan') + step('plan-write') + step('plan-brief');
const PLAN = '## Tasks\n\n### Task 1: the first piece\n- **Files:** a.mjs\n- **Action:** make it\n- **Verify:** `node --test`\n\n### Task 2: the second piece\n- **Files:** a.mjs\n- **Action:** use it\n- **Verify:** `node --test`\n';

test('the story input is composed before the planner is resolved, and the resolve and the prompt both name it', () => {
  const s = step('plan');
  assert.ok(s.indexOf('--role story') < s.indexOf('--role cad-planner'), 'the input is composed after the resolve');
  assert.match(s, /--bracket-read "<the story input path>"/);
  assert.match(s, /\{the story input, by its absolute path\}/);
  assert.ok(BUILD.indexOf('step name="scratch"') < BUILD.indexOf('step name="plan"'));
});

test('the plan reaches the record through story edit and no other way, and the size call and the brief check follow it in that order', () => {
  const at = (re) => BUILD.search(re);
  assert.deepEqual(calls().filter((c) => c === 'story edit'), ['story edit']);
  assert.ok(at(/story edit --id/) < at(/story size --id/) && at(/story size --id/) < at(/--role executor/), 'the plan, its size and its brief are out of order');
  assert.match(step('plan-write'), /The script is the plan's only writer, and the run writes no PLAN\.md/);
  assert.match(step('plan'), /Return the plan and write no file/);
  assert.match(step('plan-write'), /--max-tasks <workflow\.max_plan_tasks> --max-bytes <workflow\.max_plan_bytes>/);
});

test('a story over the task ceiling and a PHASE TOO BIG return are held through the hold call, and a refused brief or an unmarked return is named and makes none', () => {
  assert.equal([...BUILD.matchAll(/story hold --id/g)].length, 1);
  assert.match(step('plan-write'), /Over the task ceiling, hold the story with both numbers as why, so it isn't built/);
  assert.match(step('plan'), /`## PHASE TOO BIG`: hold the story with what the planner said as why \(step 7's\s+hold call\), and it isn't built/);
  assert.match(step('plan'), /empty or unmarked return: the story isn't built and isn't held\. Name it with\s+what came back/i);
  assert.match(step('plan-brief'), /A second refusal means the story isn't built/);
  assert.doesNotMatch(step('plan-brief'), /hold/);
  assert.match(step('report'), /A held story is named as held, with the sprint's review as\s+where it goes back to be split/);
});

test('no sentence tells the user to split a story at refinement, no phases path is named and no PLAN.md is written', () => {
  assert.doesNotMatch(BUILD, /refine|refinement/i);
  assert.equal([...BUILD.matchAll(/phases\//g)].length, 0);
  assert.doesNotMatch(BUILD.replace(/writes no PLAN\.md/g, ''), /PLAN\.md/);
  assert.doesNotMatch(planStep(), /cad-executor/);
});

test('a story is planned just before it is built, one at a time, never the whole sprint up front', () => {
  const s = step('scratch');
  assert.match(s, /each story planned just before it is built and never the whole\s+sprint up front/);
  assert.match(s, /in the\s+answer's order/);
});

/** The project of the opening, with the sprint building and HEAD on the sprint's branch; the wave's answer. */
function building(t) {
  const dir = project(t);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return { dir, wave: agileCli(dir, 'sprint', 'wave', '--id', '1') };
}

test('the plan step\'s calls in order leave the plan in the story, sized and briefed, with no phases folder and no PLAN.md', (t) => {
  const { dir, wave } = building(t);
  const story = wave.stories[0];
  const scratchDir = mkdtempSync(join(tmpdir(), 'cad-build-scratch-'));
  t.after(() => rmSync(scratchDir, { recursive: true, force: true }));

  const input = agileCli(dir, 'story', 'brief', '--id', story.id, '--sprint', '1', '--role', 'story', '--out-dir', scratchDir);
  assert.equal(input.ok, true, JSON.stringify(input));
  assert.equal(input.path, join(scratchDir, 'ST-1-story-input.md'));
  assert.ok(existsSync(input.path));
  const resolved = spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'route.mjs'), 'resolve', '--role', 'cad-planner', '--attempt', '1', '--sprint', wave.sprint_file, '--story', story.file, '--bracket-read', input.path, '--planning-root', dir, '--file', join(dir, 'config.json')], { encoding: 'utf8', env: agileEnv(dir) });
  assert.equal(JSON.parse(resolved.stdout).ok, true, resolved.stdout);

  const edited = agileCli(dir, 'story', 'edit', '--id', story.id, '--payload', payloadFile(dir, { plan: PLAN }));
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const shown = agileCli(dir, 'story', 'show', '--id', story.id).record;
  assert.equal(shown.plan, PLAN);
  assert.equal(shown.status, 'ready');

  const size = agileCli(dir, 'story', 'size', '--id', story.id, '--max-tasks', '4');
  assert.deepEqual([size.ok, size.within, size.tasks], [true, true, 2], JSON.stringify(size));
  const brief = agileCli(dir, 'story', 'brief', '--id', story.id, '--sprint', '1', '--role', 'executor');
  assert.equal(brief.ok, true, JSON.stringify(brief));

  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git(dir, 'ls-files', '--others', '--cached', '--', '*PLAN.md'), '');
});
