import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const flat = (s) => s.replace(/\s+/g, ' ');
const read = (file) => readFileSync(join(REPO, file), 'utf8');
const storyArm = flat(read('cadence-core/references/worktree-executor.md'));
const contract = flat(read('skills/cad-executor-contract/SKILL.md'));
const build = flat(read('cadence-core/workflows/build.md'));
const wave = flat(read('cadence-core/workflows/build-wave.md'));
const run = read('cadence-core/bin/lib/agile-wave-run.mjs');
const prep = run.slice(run.indexOf('export function wavePrep('), run.indexOf('export function execPrompt('));

const STORY_LINE = 'Workflow worktree executor on branch `cadence/sprint-<N>-<story ID>` - worktree mode, workflow rules apply.';

test('only a worktree dispatch loads the branch rules before the first task', () => {
  assert.ok(storyArm.includes(STORY_LINE.split(' - ')[0]));
  assert.match(contract, /Worktree mode, only when .*worktree-executor\.md` before the first task/);
});

test('a fresh branch starts at the supplied commit and a restart must preserve earlier work', () => {
  assert.match(storyArm, /git branch --show-current.*git rev-parse HEAD.*restarted.*ancestor of HEAD/);
  assert.match(storyArm, /HEAD is the commit.*make your branch/);
  assert.match(storyArm, /branch exists but isn't checked out, or HEAD is some other commit: change nothing.*`blocked`/);
  assert.match(storyArm, /Before each commit.*git branch --show-current.*`blocked`/);
});

test('the executor reads the main copy by path and writes there only through the file check', () => {
  assert.match(storyArm, /brief at the full path.*`blocked`/);
  assert.doesNotMatch(storyArm, /PLAN(-\d+)?\.md/);
  assert.match(storyArm, /Write only inside your copy.*report file/);
  assert.match(storyArm, /--dir <main copy>\/\.planning.*full paths.*no other change to the records/);
  assert.match(contract, /lease-check --sprint <the sprint file> --story <the story's file>/);
  assert.match(contract, /--add <path>.*`claimed-by` or `needs-main-tree`.*`waiting`/);
  assert.match(contract, /<report>.*Don't commit it.*<\/report>/);
});

test('the launch reads the sprint wave before the first resolve', () => {
  const waveRead = prep.indexOf("['sprint', 'wave', '--id', String(n)]");
  assert.ok(waveRead > 0 && waveRead < prep.indexOf("['resolve', '--role', 'cad-executor'"));
  assert.match(build, /sprint wave-prep --id <N> --main-root <the main tree's root>.*Launch `Workflow`/);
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
  assert.ok(prep.includes('A fresh worktree must start at commit ${pre.out}'));
});

test('the prompt uses the exact worktree mode line', () => {
  const expected = STORY_LINE.replace('<N>', '${n}').replace('<story ID>', '${s.id}');
  assert.ok(prep.replaceAll('\\`', '`').includes(expected));
});

test('cad-next can launch the workflow and a refusal falls back to sequential execution', () => {
  assert.match(read('skills/cad-next/SKILL.md'), /- Workflow\(cadence:build-wave\)/);
  assert.match(build, /`Workflow` tool.*Without the tool.*one at a time/);
  assert.match(build, /`side_by_side: false`.*`why`.*one at a time.*`moved`/);
  assert.match(build, /`side_by_side: true`.*`args` as answered.*end the turn.*launch is refused.*one at a time/);
});

test('the launch checks the wave and worktree base before moving any story', () => {
  assert.match(flat(prep), /waveShapeWhy\(stories\).*if \(shape\) return no.*hostWhy\(root\).*if \(host\.why\) return no.*'story', 'move'/);
  assert.match(run, /v\['parallelization.enabled'\] !== true \|\| v\['parallelization.use_worktrees'\] !== true/);
  assert.match(flat(run), /'worktree-base\.mjs', \['resolve'\].*base\.ok !== true \|\| base\.parallelSafe !== true/);
});

test('after the notice the record decides completion and a missing reason falls back to the settle file', () => {
  assert.match(build, /sprint wave-state --id <N> --stories <the story IDs, comma separated>.*`done`.*wave-settle\.json.*`back`.*`not-reached`/);
  assert.ok(build.includes('`${CLAUDE_PLUGIN_ROOT}/cadence-core/workflows/build-wave.md`'));
});

test('the automatic merge records the branch range before cleanup and runs the suite once before risk checks', () => {
  const settle = flat(run.slice(run.indexOf('export async function waveSettle('), run.indexOf('function diffFindings(')));
  assert.match(settle, /for \(const id of stories\).*'merge', '--no-ff', '--no-edit', branch.*'--first', pre, '--last', tip\.out.*range-refused.*continue.*dropBranch/);
  assert.equal(settle.match(/runSuite\(/g)?.length, 1);
  assert.match(settle, /merged\.push.*runSuite\(.*'suite-red'.*return answer.*'risk-check', 'run'.*'risk-check', 'status'.*'status-refused'.*continue.*'--to', 'review'/);
});

test('a merge conflict or refusal stops the wave and leaves the branch for recovery', () => {
  assert.match(run, /'diff', '--name-only', '--diff-filter=U'/);
  assert.match(wave, /conflicts\*\* is left open.*paths in `detail`.*take no other row.*no commit/);
  assert.match(wave, /refused\*\*.*take no other row.*branch stays/);
  assert.doesNotMatch(wave, /merge --abort/);
});

test('stopped stories wait for settled ones and resume in the main tree after inspecting their commits', () => {
  assert.match(wave, /<step name="stopped">.*waits.*`digest`.*<story>-report\.md.*git log --oneline '<pre>\.\.cadence\/sprint-<N>-<story ID>'.*git merge --no-ff.*main tree.*came-back/);
  assert.match(build, /<step name="came-back">.*`git log`.*`first`.*Read your report first.*task <k>/);
});

test('a restarted executor is told to continue its earlier work without repeating it', () => {
  assert.match(prep, /host may restart you with this same prompt.*your own earlier work to continue from and never redo/);
});
