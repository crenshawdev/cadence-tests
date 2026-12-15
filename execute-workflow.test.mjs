import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(join(REPO, 'cadence-core', 'references', 'worktree-executor.md'), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');

const storyArm = flat(text);
const workflow = (name) => flat(readFileSync(join(REPO, 'cadence-core', 'workflows', name + '.md'), 'utf8'));
const build = workflow('build');
const wave = workflow('build-wave');
const run = readFileSync(join(REPO, 'cadence-core', 'bin', 'lib', 'agile-wave-run.mjs'), 'utf8');
const prep = run.slice(run.indexOf('export function wavePrep('), run.indexOf('return { ok: true, side_by_side: true'));
const step = (name) => {
  const tag = '<step name="' + name + '">';
  const start = wave.indexOf(tag);
  assert.notEqual(start, -1, name);
  return wave.slice(start, wave.indexOf('</step>', start));
};

const STORY_LINE = 'Workflow worktree executor on branch `cadence/sprint-<N>-<story ID>` - worktree mode, workflow rules apply.';

test('the worktree mode line names the story branch and applies only in a worktree', () => {
  assert.ok(storyArm.includes(`mode line reads "${STORY_LINE}"`));
  assert.match(storyArm, /none applies on the sequential path/);
});

test('the executor creates its branch before task one and leaves an existing non-current branch untouched', () => {
  assert.match(storyArm, /Branch, before task 1: create `cadence\/sprint-<N>-<story ID>` from the worktree's HEAD/);
  assert.match(storyArm, /Already the current branch -> the host restarted you/);
  assert.match(storyArm, /Exists but is not current -> HALT `blocked` naming it and its head; never delete, reset or force it/);
  assert.match(storyArm, /`lease-check` with `--dir <main tree>\/\.planning`/);
});

test('the report stays in scratch and the executor never writes into the main tree or commits the report', () => {
  assert.match(storyArm, /in the run's scratch directory\. Never write into the main tree/);
  assert.match(storyArm, /goes to the path the prompt names, and you NEVER commit it/);
  assert.match(step('merge'), /report stays in the scratch directory: no report is committed or moved/);
});

test('the launch reads the sprint wave before the first resolve', () => {
  const waveRead = prep.indexOf("['sprint', 'wave', '--id', String(n)]");
  assert.ok(waveRead > 0 && waveRead < prep.indexOf("['resolve', '--role', 'cad-executor'"));
  assert.match(build, /sprint wave-prep --id <N> --main-root <the main tree's root>.*launch `Workflow`/);
});

test('the launch takes the returned wave in order and requires every story to be planned', () => {
  assert.match(prep, /if \(wave\.kind !== 'wave'\) return no/);
  assert.match(flat(prep), /wave\.stories.*stories\.every\(\(s\) => s\.planned\).*for \(const s of stories\)/);
});

test('the launch resolves each story separately and offers the workflow script path', () => {
  assert.match(flat(prep), /for \(const s of stories\).*'resolve', '--role', 'cad-executor', '--attempt', '1', '--sprint', p.sprint, '--story', p.story\(s.id\)/);
  assert.doesNotMatch(prep, /--bracket-read|trace close/);
  assert.match(build, /`cadence:build-wave`, or `scriptPath` .*\/workflows\/build-wave\.js/);
});

test('every executor receives its main-tree brief, scratch report path and starting HEAD', () => {
  assert.match(prep, /'--out-dir', scratch, '--main-root', root/);
  assert.ok(prep.includes('report: join(scratch, `${s.id}-report.md`)'));
  assert.match(prep, /const pre = git\(root, \['rev-parse', 'HEAD'\]\)/);
  assert.ok(prep.includes('Your worktree must start at commit ${pre.out}'));
});

test('the prompt uses the exact worktree mode line', () => {
  const expected = STORY_LINE.replace('<N>', '${n}').replace('<story ID>', '${s.id}');
  assert.ok(prep.replaceAll('\\`', '`').includes(expected));
});

test('a refused launch prints one line and builds one story at a time', () => {
  assert.match(build, /A refused launch prints one line, and the stories build one at a time from step 9's item 2/);
});

test('cad-next allows build-wave and consults its workflow by its full path', () => {
  const skill = readFileSync(join(REPO, 'skills', 'cad-next', 'SKILL.md'), 'utf8');
  assert.match(skill, /- Workflow\(cadence:build-wave\)/);
  assert.ok(build.includes('`${CLAUDE_PLUGIN_ROOT}/cadence-core/workflows/build-wave.md` once'));
});

test('parallel execution requires ready stories, both settings, Workflow and a worktree based at HEAD', () => {
  assert.match(build, /two or more stories and every one is `ready`/);
  assert.match(build, /`parallelization.enabled` and `parallelization.use_worktrees` are both true/);
  assert.match(build, /the `Workflow` tool is in this session's tool list/);
  assert.match(build, /no story of the answer has `main_tree` true/);
  assert.match(build, /host forks a worktree from HEAD.*`parallelSafe: true`.*worktree-base\.mjs" resolve/);
});

test('a single story builds in the main tree and the run names any missing condition', () => {
  assert.match(build, /a wave of one always builds in the main tree/);
  assert.match(build, /When a condition is missing, print one line naming it.*`why`.*`side_by_side: false`/);
});

test('the notice checks the status of the named stories in one call and handles an incomplete notice', () => {
  assert.match(build, /On the notice, route and report on each story's status read in one call, never on the notice alone/);
  assert.match(build, /sprint wave-state --id <N> --stories <the story IDs, comma separated>/);
  assert.match(build, /notice is cut short, its `back` entry in `settle_file`, else `not-reached`/);
});

test('a wave merges the settled stories one at a time in wave order', () => {
  const merge = step('merge');
  assert.match(merge, /merges into the sprint's branch one at a time, in the wave's order/);
  assert.match(merge, /`git rev-parse HEAD`, run `git merge --no-ff --no-edit '<branch>'`, print `git rev-parse HEAD` again/);
});

test('the suite runs once after merging and all risk runs and fires precede status checks', () => {
  const after = step('after-merge');
  assert.match(after, /The suite\*\* runs once after the wave's merges/);
  assert.match(after, /The runs come first.*skip or `risk-check run` over its range.*Then the fires.*Then each story's `risk-check status`/);
  assert.match(after, /A story whose `status` refuses is not moved and not checked/);
});

test('a story records each dispatch range in the main tree or the branch range in a worktree', () => {
  assert.match(build, /Every `cad-executor` dispatch.*story range --id <story> --start.*story range --id <story> --last HEAD/);
  assert.match(step('merge'), /before its branch is deleted.*story range --id <story> --first <the pre-wave HEAD> --last <that tip>/);
});

test('a conflict stops the wave, leaves the merge in place and names the story and paths', () => {
  const merge = step('merge');
  assert.match(merge, /merge is left in place, the story and the conflicting paths \(`git diff --name-only --diff-filter=U`\) are named/);
  assert.match(merge, /Nothing further is merged, reviewed or checked, and the run never aborts or resolves the merge/);
  assert.doesNotMatch(merge, /merge --abort/);
});

test('a checkpoint waits for settled stories to merge and its continuation builds in the main tree', () => {
  const merge = step('merge');
  assert.match(merge, /checkpoint, `PLAN PARTIAL` or with no digest, waits until the stories that settled have merged/);
  assert.match(merge, /After the answer its branch merges and its range is recorded.*A continuation is then built in the main tree/);
});

test('an unusable executor return is checked against the report and git log', () => {
  assert.match(build, /A turn cap or an unusable return.*Read it, confirm it against that same `git log`, report what landed/);
  assert.match(step('merge'), /an unusable return, read from its report and `git log '<the pre-wave HEAD>\.\.<branch>'`/);
});

test('a restarted executor is told to continue its earlier work without repeating it', () => {
  assert.match(prep, /host may restart you with this same prompt.*your own earlier work to continue from and never redo/);
});

test('a story\'s base is confirmed before its branch is made, and any other commit halts blocked naming both', () => {
  const base = storyArm.indexOf('- Base:');
  const branch = storyArm.indexOf('- Branch,');
  assert.ok(base > 0 && base < branch, 'the base check is stated before the branch');
  assert.match(storyArm, /before you make the branch, confirm the worktree's HEAD is the commit your prompt names as the sprint branch's/);
  assert.match(storyArm, /Any other commit -> HALT `blocked` naming both commits; repair nothing/);
});

test('a story\'s brief is read outside the worktree, no PLAN file is looked for, and its lease reads the main tree by absolute paths', () => {
  assert.match(storyArm, /confirm the brief at its ABSOLUTE path outside the worktree, never relative to it.*It names the story's file in the main tree/);
  assert.doesNotMatch(storyArm, /PLAN(-\d+)?\.md/);
  assert.match(storyArm, /`lease-check` with `--dir <main tree>\/\.planning`, and the sprint's and the story's files by their main-tree absolute paths as `--sprint` and `--story`/);
});

test('a story\'s executor writes nothing under .planning/agile/ and makes no agile.mjs call', () => {
  assert.match(storyArm, /run no `agile\.mjs` call and write nothing under `\.planning\/agile\/`/);
  assert.match(storyArm, /are the main session's writes in the main tree/);
});
