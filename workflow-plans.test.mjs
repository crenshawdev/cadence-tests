import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { agileCli, scratch, startedAgile, writeSprint } from './planning.test.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (...parts) => readFileSync(join(ROOT, 'cadence-core', ...parts), 'utf8');
const plan = read('workflows', 'build-plan.md').replace(/\s+/g, ' ');
const planning = read('bin', 'lib', 'agile-plan-run.mjs');

test('the shipped schema adds no parallelization.waves key', () => {
  assert.doesNotMatch(read('config.schema.json'), /parallelization\.waves/);
});

test('the planner gets one story input before its first resolve', () => {
  const prep = planning.slice(planning.indexOf('export function planPrep('), planning.indexOf('export function planStep('));
  const calls = prep.match(/'story', 'brief', .*'--role', 'story', '--out-dir', outDir/g);
  assert.equal(calls?.length, 1);
  assert.ok(prep.indexOf(calls[0]) < prep.indexOf("resolveRole(root, p, id, 'cad-planner', 1)"));
  assert.match(planning, /'resolve', '--role', role, .*'--sprint', p\.sprint, '--story', p\.story\(id\)/);
  assert.doesNotMatch(planning, /--bracket-read|trace close/);
});

test('the planner, checker and reviewer get the same story input and the saved plan', (t) => {
  const dir = startedAgile('cad-plan-files-', t);
  const out = scratch('cad-plan-files-out-', t);
  writeSprint(dir, [{ status: 'ready', files: ['src.js'] }]);
  const prep = agileCli(dir, 'sprint', 'plan-prep', '--id', '1', '--main-root', dirname(dir), '--out-dir', out);
  assert.equal(prep.ok, true, JSON.stringify(prep));
  const prompt = (agent) => readFileSync(agent.prompt_file, 'utf8');
  const planner = prompt(prep.args.stories[0].planner);
  const input = join(out, 'ST-1-story-input.md');
  const file = join(out, 'ST-1-plan.md');
  const record = join(dir, 'agile', 'stories', 'ST-1.json');
  assert.ok(existsSync(input));
  assert.ok(planner.includes(input) && planner.includes(file));
  assert.match(planner, /source files/);
  assert.match(planner, /## Standing rules/);
  assert.match(planner, /write no other file/);

  const run = (step) => {
    const got = agileCli(dir, 'sprint', 'plan-step', '--id', '1', '--story', 'ST-1', '--out-dir', out, '--step', step);
    assert.equal(got.ok, true, JSON.stringify(got));
    return got;
  };
  const body = '## Tasks\n\n### Task 1: one\n- **Files:** src.js\n- **Action:** edit it\n- **Verify:** cat src.js\n';
  writeFileSync(file, body);
  const written = run('write');
  assert.ok(written.brief_ok);
  assert.ok(planner.includes(`${written.max_tasks} tasks`));
  assert.ok(planner.includes(`${written.max_bytes} bytes`));
  const checker = prompt(run('check'));
  assert.ok(checker.includes(input) && checker.indexOf(input) < checker.indexOf(record));
  assert.match(checker, /`plan`/);
  const revision = prompt(run('revise'));
  assert.ok(revision.includes(file));
  const before = join(out, 'ST-1-plan-before.md');
  assert.equal(readFileSync(before, 'utf8'), body);
  writeFileSync(file, body.replace('edit it', 'write it'));
  assert.ok(run('write').brief_ok);
  const recheck = prompt(run('recheck'));
  assert.ok(recheck.includes(before) && recheck.includes(file));
  assert.equal(readFileSync(before, 'utf8'), body);
  const review = prompt(run('review').reviewer);
  assert.ok(review.includes(record) && review.includes(input));
  assert.match(plan, /<step name="plan-review">.*<story>-plan\.md.*<story>-story-input\.md/);
});

test('revision and recheck use the second attempt without opening trace brackets', () => {
  assert.match(planning, /'cad-planner', step === 'revise' \? 2 : 1/);
  assert.match(planning, /'cad-plan-checker', step === 'recheck' \? 2/);
  assert.doesNotMatch(read('references', 'plan-revision.md'), /--bracket-read|trace close|--detail-file/);
});

test('the write step saves and sizes the plan before checking the executor brief without writing it', () => {
  const start = planning.indexOf("if (step === 'write')");
  const write = planning.slice(start, planning.indexOf('const rec = readStory', start));
  assert.match(write, /'story', 'edit', '--id', id, '--plan-file', f\.plan/);
  assert.match(write, /'story', 'size', '--id', id, '--max-tasks', String\(v\['workflow.max_plan_tasks'\]\), '--max-bytes', String\(v\['workflow.max_plan_bytes'\]\)/);
  const brief = "'story', 'brief', '--id', id, '--sprint', String(n), '--role', 'executor']";
  assert.equal(write.match(/'--role', 'executor'/g)?.length, 1);
  assert.ok(write.includes(brief));
  assert.ok(write.indexOf("'story', 'edit'") < write.indexOf("'story', 'size'"));
  assert.ok(write.indexOf("'story', 'size'") < write.indexOf(brief));
});

test('on-demand plan review checks the named plan against the project and requirements', () => {
  const skill = readFileSync(join(ROOT, 'skills', 'cad-plan-review', 'SKILL.md'), 'utf8');
  assert.match(skill, /review-triggers\.md` and fire `plan`/);
  assert.match(skill, /\.planning\/agile\/project\.md[\s\S]*\.planning\/agile\/REQUIREMENTS\.md/);
});

test('the checker reads story requirements before seeing the plan', () => {
  const contract = readFileSync(join(ROOT, 'skills', 'cad-plan-checker-contract', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(contract, /story input.*acceptance lines.*standing rules.*Read the plan.*each decision/);
});

test('the executor follows project directives without assuming extra planning files', () => {
  const contract = readFileSync(join(ROOT, 'skills', 'cad-executor-contract', 'SKILL.md'), 'utf8');
  const role = contract.match(/<role>([\s\S]+?)<\/role>/)?.[1];
  assert.match(role, /dispatch names before you change/);
  assert.match(role, /CLAUDE\.md wins/);
  assert.doesNotMatch(role, /CONTEXT\.md|PROJECT\.md/);
  const dispatch = read('workflows', 'build.md').match(/<step name="executor">[\s\S]*?<\/step>/)?.[0];
  assert.doesNotMatch(dispatch, /--bracket-read|trace close|--detail-file/);
  assert.doesNotMatch(read('bin', 'lib', 'agile-wave-run.mjs'), /--bracket-read|trace close|--detail-file/);
});

test('parallel and sequential builds share the executor prompt and each merged story gets a range', () => {
  const run = read('bin', 'lib', 'agile-wave-run.mjs');
  assert.equal(run.match(/= executorPrompt\(/g)?.length, 2);
  assert.match(run, /'story', 'range', '--id', id, '--first', pre, '--last', tip\.out/);
  assert.match(read('workflows', 'build-wave.md'), /story range --id <story> --first <pre> --last <the branch's tip>/);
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
