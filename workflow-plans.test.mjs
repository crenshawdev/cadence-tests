import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { agileCli, scratch, startedAgile, writeSprint } from './planning.test.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (...parts) => readFileSync(join(ROOT, 'cadence-core', ...parts), 'utf8');
const plan = read('workflows', 'build-plan.md');
const build = read('workflows', 'build.md');
const step = (doc, name) => {
  const start = doc.indexOf('<step name="' + name + '">');
  assert.notEqual(start, -1, name);
  const end = doc.indexOf('</step>', start);
  assert.ok(end > start);
  return doc.slice(start, end).replace(/\s+/g, ' ');
};
const planner = step(plan, 'plan');
const write = step(plan, 'plan-write');
const brief = step(plan, 'plan-brief');
const checker = step(plan, 'plan-check');
const review = step(plan, 'plan-review');
const dispatch = step(build, 'build');

test('the shipped schema adds no parallelization.waves key', () => {
  assert.doesNotMatch(readFileSync(join(ROOT, 'cadence-core', 'config.schema.json'), 'utf8'), /parallelization\.waves/);
});

test('the planner gets one story input before its first resolve', () => {
  const prep = read('bin', 'lib', 'agile-plan-run.mjs');
  const calls = prep.match(/'story', 'brief', .*'--role', 'story', '--out-dir', outDir/g);
  assert.equal(calls?.length, 1);
  assert.ok(prep.indexOf(calls[0]) < prep.indexOf("resolveRole(root, p, id, 'cad-planner', 1)"));
  assert.match(planner, /story brief --role story.*resolve --role cad-planner/);
});

test('the planner reads the absolute story input and source files without opening a record', () => {
  assert.doesNotMatch(planner, /--bracket-read|trace close/);
  assert.match(planner, /Read before planning: - \{the story input, by its absolute path\} - The actual source files your tasks will touch/);
  assert.match(planner, /a task's `Decisions` names spine decisions from the story input/);
});

test('plan-revision.md opens and closes no record around its two re-dispatches', () => {
  const rev = readFileSync(join(ROOT, 'cadence-core', 'references', 'plan-revision.md'), 'utf8');
  assert.match(rev, /on an `--attempt 2` resolve/);
  assert.doesNotMatch(rev, /--bracket-read|trace close|--detail-file/);
});

test('the plan checker reads the story and the same input by their absolute paths', () => {
  assert.match(checker, /resolve --role cad-plan-checker .*--sprint <the sprint file> --story <the story's file>/);
  assert.doesNotMatch(checker, /--bracket-read|trace close/);
  assert.match(checker, /Read: - \{the story's file, by its absolute path\}: its `plan` field is the plan under review - \{the story input, by its absolute path\}/);
});

test('the plan review sends both the story record and the story input', () => {
  assert.match(review, /artifact paths are the story's file, whose `plan` field is the plan under review, and the story input, and the payload names both/);
  assert.match(review, /after the checker and before the story is built/);
});

test('the plan trigger names both artifacts for a story and the paths for an on-demand review', () => {
  const row = read('references', 'review-triggers.md').split('\n').find((l) => l.startsWith('| `plan` |'));
  assert.match(row, /the story's file and the story input the plan is checked AGAINST/);
  assert.match(row, /for `cad-plan-review`, the plan's path and the documents that command names/);
});

test('the plan checker contract reads the files its dispatch names and includes the spine decisions', () => {
  const contract = readFileSync(join(ROOT, 'skills', 'cad-plan-checker-contract', 'SKILL.md'), 'utf8');
  const step1 = contract.slice(contract.indexOf('<process>'), contract.indexOf('\n2. ', contract.indexOf('<process>'))).replace(/\s+/g, ' ');
  assert.match(step1, /from the files your dispatch names/);
  assert.match(step1, /spine decisions and the standing rules/);
});

test('a plan over the byte limit reports its size and goes on', () => {
  assert.match(write, /Over the byte ceiling, the workflow names the figure in the story's `bytes` and goes on/);
});

test('too many tasks holds the story for a split at sprint review', () => {
  assert.match(write, /Over the task ceiling.*`over-ceiling`.*holds it with both numbers.*story hold --id <story> --why/);
  assert.match(write, /A held story stays `ready`.*sprint's review is where it goes back to be split/);
  assert.match(write, /nothing is dispatched again to split it/);
});

test('the size check applies the task and byte ceilings given to the planner', () => {
  assert.match(planner, /Task ceiling: \{workflow.max_plan_tasks\} tasks\. Byte ceiling: \{workflow.max_plan_bytes\} bytes/);
  assert.match(write, /story size --id <story> --max-tasks <workflow\.max_plan_tasks> --max-bytes <workflow\.max_plan_bytes>/);
});

test('the brief check follows the size check and comes before the checker and review', () => {
  const steps = [...plan.matchAll(/<step name="([^"]+)">/g)].map((m) => m[1]);
  const start = steps.indexOf('plan-write');
  assert.deepEqual(steps.slice(start, start + 4), ['plan-write', 'plan-brief', 'plan-check', 'plan-review']);
});

test('the brief check calls story brief once for the executor with no output directory', () => {
  assert.equal(brief.match(/story brief /g)?.length, 1);
  assert.match(brief, /story brief --id <story> --sprint <N> --role executor/);
  assert.doesNotMatch(brief, /--out-dir/);
});

test('a refused brief gets one revision with the refusal verbatim, a size check and another brief check', () => {
  assert.match(brief, /plan fixed once.*`--attempt 2`.*`Mode: revision`.*refusal verbatim in a `<checker_issues>` block/);
  assert.match(brief, /size it again and make this call again.*second refusal means the story isn't built.*`brief-refused`/);
});

test('the risk review fix pass uses a continuation with its own range and narrowed re-arm', () => {
  const risk = read('workflows', 'build-review.md').replace(/\s+/g, ' ');
  assert.match(risk, /On FAIL, a continuation `cad-executor` fixes the blocker and high findings in the main tree under the story's key/);
  assert.match(risk, /The fix is a range of its own.*`risk-check run` over that pair.*one narrowed re-arm.*receipt carries those two ends/);
});

test('the executor prompt includes project directives and names the brief by its absolute path', () => {
  assert.match(dispatch, /project `CLAUDE\.md` if present.*the brief by its absolute path/);
  assert.match(dispatch, /brief's `## Standing rules` bind the build/);
});

test('the build opens no trace record for an executor', () => {
  assert.doesNotMatch(dispatch, /--bracket-read|trace close|--detail-file/);
});

test('the executor brief and prompt are composed in scratch before dispatch', () => {
  assert.match(dispatch, /Compose the executor's brief.*sprint exec-prompt --id <N> --story <story> --out-dir <the scratch directory>.*dispatch the `agent_type`/);
  assert.match(dispatch, /On `ok:false`, print `detail` and `hint`, and the dispatch isn't made: the story stays `in-progress`/);
});

test('a continuation takes the prompt file, the report and the task to continue from', () => {
  assert.match(dispatch, /fresh `cad-executor` for the same story, never a resume.*prompt file, the report's path, the checkpoint's outcome and "continue from task <k>"/);
  assert.match(dispatch, /Never silently re-run a committed task/);
});

test('the executor contract reads what its dispatch names, with no read list that presumes CONTEXT.md or PROJECT.md', () => {
  const contract = readFileSync(join(ROOT, 'skills', 'cad-executor-contract', 'SKILL.md'), 'utf8');
  const role = contract.slice(contract.indexOf('<role>'), contract.indexOf('</role>'));
  const line = role.slice(role.indexOf('Read the files'), role.indexOf('\n\n', role.indexOf('Read the files'))).replace(/\s+/g, ' ');
  assert.match(line, /^Read the files your dispatch prompt names before touching anything\./);
  assert.doesNotMatch(line, /CONTEXT\.md|PROJECT\.md/);
  assert.match(line, /Project CLAUDE\.md directives are hard constraints/);
});

test('parallel and sequential builds share the executor prompt and each merged story gets a range', () => {
  const run = read('bin', 'lib', 'agile-wave-run.mjs');
  assert.equal(run.match(/= executorPrompt\(/g)?.length, 2);
  assert.match(step(read('workflows', 'build-wave.md'), 'merge'), /story range --id <story> --first <the pre-wave HEAD> --last <that tip>/);
});

test('story brief writes the file it names only when given an output directory', (t) => {
  const dir = startedAgile('cad-wfbrief-', t);
  writeSprint(dir, [{ files: ['a.txt'], plan: '# ST-1\n\n## Goal\n\nDo it.\n\n## Tasks\n\n### Task 1: one\n\n- **Files:** a.txt\n- **Action:** write it\n- **Verify:** cat a.txt\n' }]);
  const out = scratch('cad-wfbrief-out-', t);
  const run = (...args) => agileCli(dir, 'story', 'brief', '--id', 'ST-1', '--sprint', '1', '--role', 'executor', ...args);
  const bare = run();
  assert.equal(bare.ok, true);
  assert.equal(bare.path, undefined);
  const written = run('--out-dir', out);
  assert.equal(written.ok, true);
  assert.equal(written.path, join(out, 'ST-1-brief.md'));
  assert.ok(existsSync(written.path));
  assert.match(readFileSync(written.path, 'utf8'), /cat a\.txt/);
});

test('the verifier checks acceptance lines from its dispatched input and consults the story for unclear lines', () => {
  const contract = readFileSync(join(ROOT, 'skills', 'cad-verifier-contract', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(contract, /check one built story against its acceptance lines.*read the input your dispatch names/);
  assert.match(contract, /the story record the input stands in for may be opened when the input does not settle a line/);
});

test('the planner prompt names the absolute file it writes to', () => {
  assert.match(planner, /Plan file: \{the story's plan file, by its absolute path\}/);
  assert.match(planner, /Write the plan to the plan file with the Write tool, and write no other file/);
});
