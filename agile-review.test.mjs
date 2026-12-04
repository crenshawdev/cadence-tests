// Zero-dep tests for review.md: the order of its calls, the one move to in-review, that the sprint is shown from one read, and a run of its calls on a scratch project.
// Run: node --test tests/agile-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { agileCli, payloadFile, startedAgile } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = join(ROOT, 'cadence-core', 'workflows');
const REVIEW = readFileSync(join(WORKFLOWS, 'review.md'), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
/** One of the workflow's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REVIEW);
  assert.ok(m, `review.md has no step ${name}`);
  return m[1];
};
const SHOW = 'agile.mjs" sprint show --id <N>';
const MOVE = 'agile.mjs" sprint move --id <N> --to in-review';
const READ = 'agile.mjs" sprint review --id <N>';

test('the sprint show call comes first, the switch is made only when HEAD is off the record\'s branch, and a refused switch ends the run', () => {
  const branch = flat(step('branch'));
  assert.ok(REVIEW.indexOf(SHOW) > 0 && REVIEW.indexOf(SHOW) < REVIEW.indexOf("git switch '<branch>'"));
  assert.ok(REVIEW.indexOf(SHOW) < REVIEW.indexOf(MOVE) && REVIEW.indexOf(SHOW) < REVIEW.indexOf(READ));
  assert.match(branch, /When HEAD isn't on that branch, run `git switch '<branch>'` with the branch single-quoted, and if git refuses, print what git said and end/);
  assert.match(branch, /When it is empty, say in one line that sprint N records no branch, and end/);
  assert.match(branch, /On `ok:false`, print `detail` and `hint`, one line each, and end/);
});

test('the move to in-review is made for a building sprint and not for one already in-review', () => {
  const move = flat(step('move'));
  assert.match(move, /- `building`: move it, once: ```.*sprint move --id <N> --to in-review.*``` On `ok:false`, print `detail` and `hint`, one line each, and end/);
  assert.match(move, /- `in-review`: make no move/);
  assert.equal(REVIEW.split('--to in-review').length - 1, 1);
});

test('the sprint review call follows the move, and the model reads no record itself', () => {
  assert.ok(REVIEW.indexOf(MOVE) > 0 && REVIEW.indexOf(MOVE) < REVIEW.indexOf(READ));
  assert.match(flat(step('show')), /the model opens no record file itself/);
  assert.ok(REVIEW.indexOf(READ) < REVIEW.indexOf('<step name="ask">'));
});

test('every agile.mjs call the file names is a sprint show, a sprint move or a sprint review, and the file names no phases path and no size as a time', () => {
  const calls = REVIEW.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.equal(calls.length, 3);
  for (const line of calls) assert.match(line, /agile\.mjs" sprint (show|move|review) --id <N>/, line);
  assert.doesNotMatch(REVIEW, /phases\//);
  assert.doesNotMatch(REVIEW, /\b(?:hours?|hrs?|days?|weeks?|minutes?)\b/i);
});

test('across the workflow files, review.md is the only one that holds --to in-review', () => {
  const holders = readdirSync(WORKFLOWS).filter((f) => f.endsWith('.md') && readFileSync(join(WORKFLOWS, f), 'utf8').includes('--to in-review'));
  assert.deepEqual(holders, ['review.md']);
});

/** The calls review.md makes, in its order, for a sprint whose branch is the one HEAD is on: the status read, the move when it is building, and the read. */
function pass(dir, n) {
  const shown = agileCli(dir, 'sprint', 'show', '--id', String(n));
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(execFileSync('git', ['-C', dirname(dir), 'branch', '--show-current'], { encoding: 'utf8' }).trim(), shown.record.branch);
  let moved = null;
  if (shown.record.status === 'building') {
    moved = agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'in-review');
    assert.equal(moved.ok, true, JSON.stringify(moved));
  }
  return { moved, review: agileCli(dir, 'sprint', 'review', '--id', String(n)) };
}

test('a first pass moves a building sprint to in-review with no outcome and shows its stories and lines, and a second pass makes no move and shows the same', (t) => {
  const dir = startedAgile('cad-review-run-', t);
  const root = dirname(dir);
  execFileSync('git', ['init', '-q', '-b', 'work', root]);
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'one', acceptance: ['one works'], files: ['one.mjs'], builds_on: [], epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] })).ok, true);
  const file = sprintFile(agileDir(dir), 1);
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), branch: 'work' }, null, 2)}\n`);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  for (const to of ['in-progress', 'review']) assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', to).ok, true);
  const { acceptance, range } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  const result = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) }));
  assert.equal(result.ok, true, JSON.stringify(result));

  const first = pass(dir, 1);
  assert.deepEqual([first.moved.before, first.moved.after], ['building', 'in-review']);
  assert.deepEqual([first.review.ok, first.review.status, first.review.review], [true, 'in-review', '']);
  assert.deepEqual(first.review.stories.map((s) => [s.id, s.status, s.acceptance.lines]), [['ST-1', 'done', [{ line: 'one works', ruling: 'pass', showed: 'ran it' }]]]);

  const second = pass(dir, 1);
  assert.equal(second.moved, null);
  assert.deepEqual(second.review, first.review);
});

test('one ask follows the sprint being shown, it offers acceptance and "something isn\'t right", and no option is marked recommended', () => {
  assert.ok(REVIEW.indexOf('<step name="show">') < REVIEW.indexOf('<step name="ask">'));
  const ask = flat(step('ask'));
  assert.match(ask, /Ask once after the sprint is shown, through the ask-user seam \(`references\/seam-ask-user\.md`\), with no option recommended/);
  assert.equal(REVIEW.split('- header:').length - 1, 1);
  assert.match(ask, /options: - "Accepted[^"]*" - "Something isn't right[^"]*"/);
  assert.doesNotMatch(REVIEW, /\(recommended\)/);
});

test('when the read names a story that is not done the file makes no acceptance ask and sends the run where "something isn\'t right" goes', () => {
  const ask = flat(step('ask'));
  assert.match(ask, /When its `not_done` names any story, make no ask\. Name those stories, say sprint N can't be accepted as it stands, and go to "something isn't right" in step 6/);
  assert.ok(ask.indexOf('make no ask') < ask.indexOf('Otherwise ask'));
  assert.match(step('not-right'), /^\s*Step 6\./);
  assert.match(step('show'), /`not_done`/);
});

test('each answer has its own one-line step that says it is not written yet and ends the run with nothing more written', () => {
  const lines = REVIEW.split('\n').filter((l) => l.includes("isn't written yet"));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Step 5\. On "Accepted".*ends here with nothing more written\.$/);
  assert.match(lines[1], /^Step 6\. On "Something isn't right".*ends here with nothing more written\.$/);
});
