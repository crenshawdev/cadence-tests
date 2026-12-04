// Zero-dep tests for review.md: the order of its calls, the one move to in-review, that the sprint is shown from one read, and a run of its calls on a scratch project.
// Run: node --test tests/agile-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';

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

test('every agile.mjs call the file names is one of the six the review and its accept arm make, and the file names no phases path and no size as a time', () => {
  const calls = REVIEW.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.equal(calls.length, 6);
  for (const line of calls) assert.match(line, /agile\.mjs" (sprint (show|move|review|outcome|merge-back) --id <N>|release-branch$)/, line);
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

// --- the accept arm (D-20): its calls in the file's order, then the same calls run on scratch projects ---

test('the accept arm\'s calls come in order: the outcome, the commit, the release-branch call and the switch, then merge-back', () => {
  const acc = step('accepted');
  const at = (needle) => { const i = acc.indexOf(needle); assert.ok(i >= 0, `step 5 lacks ${needle}`); return i; };
  const order = [at('agile.mjs" sprint outcome --id <N> --to accepted'), at('config.mjs" get planning.commit_docs'), at('git add -- .planning/agile/sprints/<N>/ .planning/agile/stories/'),
    at('git diff --cached --quiet -- .planning/agile/sprints/<N>/ .planning/agile/stories/'), at('git commit -m "docs: review sprint <N>"'), at('agile.mjs" release-branch'), at("git switch '<that branch>'"), at('agile.mjs" sprint merge-back --id <N>')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(flat(acc), /protected-branch guard applies \(`references\/git-guard\.md` rail 1\)/);
});

test('the commit is skipped when planning.commit_docs is false and is made before the switch otherwise', () => {
  const acc = flat(step('accepted'));
  assert.match(acc, /Unless it is false, stage and commit the sprint's folder and the stories folder, by path, on the sprint's branch/);
  assert.ok(acc.indexOf('git commit -m') < acc.indexOf("git switch '<that branch>'"));
  assert.ok(acc.indexOf("git switch '<that branch>'") < acc.indexOf('sprint merge-back'));
});

test('the commit runs only when something is staged, and an outcome an earlier run committed goes on to the switch with no commit', () => {
  const acc = flat(step('accepted'));
  assert.match(acc, /Run the commit only when the `git diff --cached --quiet` line exits 1, which means there is something staged\. When it exits 0 there is nothing to commit: an earlier run of this step already committed the outcome, so go on to call 3 with no commit/);
});

test('on ok:false the accept arm prints detail and hint and a collision\'s files, and ends, and the sprint\'s branch is not deleted', () => {
  const acc = flat(step('accepted'));
  assert.match(acc, /On `ok:false` from any call, or when git refuses the switch or the commit, print `detail` and `hint`, one line each \(what git said, for git\), and for a collision each path in `files`, and end\. Retry nothing, abort nothing and resolve nothing/);
  assert.match(acc, /The sprint's branch is not deleted\. The run ends here and starts no other step/);
  assert.match(acc, /the retrospective is the sprint's next step/);
  assert.doesNotMatch(REVIEW, /branch -[dD]|git merge|git reset/);
});

test('only the not-right answer is still unwritten', () => {
  assert.equal(REVIEW.split('\n').filter((l) => l.includes("isn't written yet")).length, 1);
  assert.match(step('not-right'), /isn't written yet/);
});

const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
const configGet = (root, key) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'config.mjs'), 'get', key], { cwd: root, encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).stdout).values[key];

/**
 * A project on the sprint's branch with sprint 1 in review and ST-1 done, its work committed there. `tracked` keeps `.planning/` in git, with
 * the sprint planned on the release branch first; otherwise the project turns `planning.commit_docs` off and git never sees the records.
 * `release` runs on the release branch before the sprint is built, so a case can make the two branches collide.
 */
function inReview(t, { tracked, release = () => {} }) {
  const dir = startedAgile('cad-accept-', t);
  const root = dirname(dir);
  const save = (msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'f1.txt'), 'one\nbase\nthree\n');
  save('root');
  if (!tracked) {
    const file = join(dir, 'config.json');
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  }
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(root, 'switch', '-q', 'release/5.0');
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'one', acceptance: ['one works'], files: ['one.mjs'], builds_on: [], epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] })).ok, true);
  if (tracked) { git(root, 'add', '--', '.planning'); git(root, 'commit', '-q', '-m', 'docs: plan sprint 1'); }
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  release(root, save);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  for (const to of ['in-progress', 'review']) assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', to).ok, true);
  writeFileSync(join(root, 'one.mjs'), 'export const one = 1;\n');
  save('feat: one');
  const { acceptance } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  const ruled = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', payloadFile(dir, { built: '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) }));
  assert.equal(ruled.ok, true, JSON.stringify(ruled));
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  return { dir, root };
}

/** Step 5's calls in the file's order. The answers of the outcome, the release-branch call and merge-back, each stopped at the first refusal. */
function accept({ dir, root }) {
  const outcome = agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted');
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (configGet(root, 'planning.commit_docs') !== false) {
    const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
    git(root, 'add', '--', ...paths);
    // exit 1 is something staged; exit 0 is an outcome an earlier run already committed, so no commit is made
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', ...paths);
  }
  const found = agileCli(dir, 'release-branch');
  assert.equal(found.ok, true, JSON.stringify(found));
  git(root, 'switch', found.branch);
  return agileCli(dir, 'sprint', 'merge-back', '--id', '1');
}

test('records not tracked: the release branch holds the story\'s commit after merge-back, which answered merged', (t) => {
  const w = inReview(t, { tracked: false });
  assert.equal(configGet(w.root, 'planning.commit_docs'), false);
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged, got.release_branch], [true, true, 'release/5.0'], JSON.stringify(got));
  assert.equal(git(w.root, 'branch', '--show-current'), 'release/5.0');
  assert.equal(git(w.root, 'show', 'release/5.0:one.mjs'), 'export const one = 1;');
  assert.equal(git(w.root, 'rev-parse', 'release/5.0'), got.commit);
});

test('records tracked: the release branch holds the story\'s commit, its copy of the sprint\'s record reads in-review and accepted, and the next step is the retrospective', (t) => {
  const w = inReview(t, { tracked: true });
  assert.notEqual(configGet(w.root, 'planning.commit_docs'), false);
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(w.root, 'show', 'release/5.0:one.mjs'), 'export const one = 1;');
  const mine = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  assert.deepEqual([mine.status, mine.review], ['in-review', 'accepted']);
  assert.deepEqual(JSON.parse(git(w.root, 'show', 'release/5.0:.planning/agile/sprints/1/sprint.json')), mine);
  const next = agileCli(w.dir, 'step');
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.step, 'retrospective', JSON.stringify(next));
});

test('a second run of the accept arm, with the outcome already committed, reaches merge-back and merges', (t) => {
  const w = inReview(t, { tracked: true });
  assert.equal(agileCli(w.dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  git(w.root, 'add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git(w.root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(w.root, 'show', 'release/5.0:one.mjs'), 'export const one = 1;');
});

test('a collision answers collision with that file and the release branch does not move', (t) => {
  const w = inReview(t, { tracked: true, release: (r, save) => { writeFileSync(join(r, 'f1.txt'), 'one\nrelease\nthree\n'); save('release edit'); } });
  writeFileSync(join(w.root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(w.root, 'add', '--', 'f1.txt');
  git(w.root, 'commit', '-q', '-m', 'sprint edit');
  const before = git(w.root, 'rev-parse', 'release/5.0');
  const got = accept(w);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'collision', ['f1.txt']], JSON.stringify(got));
  assert.equal(git(w.root, 'rev-parse', 'release/5.0'), before);
});
