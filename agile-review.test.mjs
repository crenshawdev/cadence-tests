// Zero-dep tests for review.md: the order of its calls, the one move to in-review, that the sprint is shown from one read, and a run of its calls on a scratch project.
// Run: node --test tests/agile-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { AGILE_BIN, agileCli, agileEnv, payloadFile, scratch, startedAgile } from './planning.test.mjs';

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
// the arms that are still one unwritten line each; each task that writes one took its line out
const UNWRITTEN = 0;
const SHOW = 'agile.mjs" sprint show --id <N>';
const MOVE = 'agile.mjs" sprint move --id <N> --to in-review';
const READ = 'agile.mjs" sprint review --id <N>';

const STANDING = 'agile.mjs" sprint standing --id <N>';

test('the sprint standing call is the file\'s first call and sprint show follows it, the switch is made only when HEAD is off the record\'s branch, and a refused switch ends the run', () => {
  const branch = flat(step('branch'));
  assert.equal(agileCalls()[0].includes(STANDING), true);
  assert.ok(REVIEW.indexOf(STANDING) > 0 && REVIEW.indexOf(STANDING) < REVIEW.indexOf(SHOW));
  assert.ok(REVIEW.indexOf('<step name="standing">') < REVIEW.indexOf('<step name="branch">'));
  assert.ok(step('branch').indexOf(SHOW) > 0 && step('branch').indexOf(SHOW) < step('branch').indexOf("git switch --no-overwrite-ignore '<branch>'"));
  assert.ok(REVIEW.indexOf(SHOW) < REVIEW.indexOf(MOVE) && REVIEW.indexOf(SHOW) < REVIEW.indexOf(READ));
  assert.match(branch, /When HEAD isn't on that branch, run `git switch --no-overwrite-ignore '<branch>'` with the branch single-quoted, and if git refuses, print what git said and end/);
  assert.match(branch, /When it is empty, say in one line that sprint N records no branch, and end/);
  assert.match(branch, /On `ok:false`, print `detail` and `hint`, one line each, and end/);
});

/** What every `git switch` in the file names after it: the flag always, so git never writes over an ignored local file the target branch tracks. */
const switchesAfter = (text) => [...text.matchAll(/git\s+switch\s+(\S+)/g)].map((m) => m[1]);

test('every git switch the file names carries --no-overwrite-ignore, and the first says why', () => {
  const named = switchesAfter(REVIEW);
  assert.ok(named.length >= 10, `only ${named.length} switches found`);
  assert.deepEqual(named.filter((a) => a !== '--no-overwrite-ignore'), []);
  assert.match(flat(REVIEW), /Every `git switch` in this file carries the flag, since git's default writes over an ignored local file the target branch tracks/);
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

/** Every call line of review.md that runs agile.mjs, as the code blocks spell it. */
const agileCalls = () => REVIEW.split('\n').filter((l) => l.includes('agile.mjs'));
const ALLOWED_CALL = /agile\.mjs" (sprint (show|move|review|standing|outcome|merge-back|catch-up|landing-start|landing-pick|landing-suite|landing-finish|landing-drop) --id <N>|sprint fix-story --id <N> --payload <the story's file>$|release-branch$)/;

test('every agile.mjs call the file names is one the review, its sprint diff review, its accept arm, its send-back and its fix make, and the file names no phases path and no size as a time', () => {
  const calls = agileCalls();
  assert.equal(calls.length, 20);
  for (const line of calls) assert.match(line, ALLOWED_CALL, line);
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
  assert.equal(ask.split('- header:').length - 1, 1);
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
    at('git diff --cached --quiet -- .planning/agile/sprints/<N>/ .planning/agile/stories/'), at('git commit -m "docs: review sprint <N>"'), at('agile.mjs" release-branch'), at("git switch --no-overwrite-ignore '<that branch>'"), at('agile.mjs" sprint merge-back --id <N>')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(flat(acc), /protected-branch guard applies \(`references\/git-guard\.md` rail 1\)/);
});

test('the commit is skipped when planning.commit_docs is false and is made before the switch otherwise', () => {
  const acc = flat(step('accepted'));
  assert.match(acc, /Unless it is false, stage and commit the sprint's folder and the stories folder, by path, on the sprint's branch/);
  assert.ok(acc.indexOf('git commit -m') < acc.indexOf("git switch --no-overwrite-ignore '<that branch>'"));
  assert.ok(acc.indexOf("git switch --no-overwrite-ignore '<that branch>'") < acc.indexOf('sprint merge-back'));
});

test('the commit runs only when something is staged, and an outcome an earlier run committed goes on to the switch with no commit', () => {
  const acc = flat(step('accepted'));
  assert.match(acc, /Run the commit only when the `git diff --cached --quiet` line exits 1, which means there is something staged\. When it exits 0 there is nothing to commit: an earlier run of this step already committed the outcome, so go on to call 3 with no commit/);
});

test('on ok:false the accept arm prints detail and hint and a collision\'s files, and ends, and the sprint\'s branch is not deleted', () => {
  const acc = flat(step('accepted'));
  assert.match(acc, /On `ok:false` from any call, or when git refuses the switch or the commit, print `detail` and `hint`, one line each \(what git said, for git\), and for a collision each path in `files`, and end, unless the answer is merge-back's `collision`, which goes on to the route below after that print\. Retry nothing, abort nothing and resolve nothing/);
  assert.match(acc, /The sprint's branch is not deleted\. The run ends here and starts no other step/);
  assert.match(acc, /the retrospective is the sprint's next step/);
  assert.doesNotMatch(REVIEW, /branch -[dD]|git merge(?!-base)|git reset/);
});

// --- something isn't right (D-19, D-29): one ask, both choices, every time ---

const NOT_RIGHT = () => flat(step('not-right'));

test("something isn't right is one ask with send-back and fix-inside as its two options, and neither is marked recommended", () => {
  const s = NOT_RIGHT();
  assert.match(s, /Then ask once, through the ask-user seam, with no option recommended: - header: "Not right" - question: "Send sprint \{N\} back, or fix it inside the sprint\? Nothing is written until you answer\." - options: - "Send it back - [^"]*" - "Fix it inside the sprint - [^"]*"/);
  assert.equal(step('not-right').split('- header:').length - 1, 1);
  assert.match(s, /"Send it back - the stories you're satisfied with land on the release branch, the rest return to the backlog as ready, and the sprint ends"/);
  assert.match(s, /"Fix it inside the sprint - a fix story is added, and the sprint stays open until it's accepted"/);
  assert.doesNotMatch(REVIEW, /\(recommended\)/);
  assert.match(s, /"Send it back" goes to step 7 and "Fix it inside the sprint" goes to step 8/);
});

test("the user's own words, a story that is not done and a sprint the diff review holds all go to that one ask", () => {
  const s = NOT_RIGHT();
  assert.match(s, /from "Something isn't right" in step 4, from step 4's naming of stories that aren't done, and from step 4's naming of the findings the sprint's diff review holds\. All of them go to the one ask below/);
  const ask = flat(step('ask'));
  assert.match(ask, /- "Something isn't right - I'll say what"/);
  assert.equal((ask.match(/go to "something isn't right" in step 6/g) ?? []).length, 2);
  assert.match(s, /What isn't right is the user's to say, in their own words[^]*The run takes those words as they are and decides nothing from them/);
});

test('step 4 is the only way into the ask, and a sprint that came back from a fix is offered acceptance like any other (review 92e81093 finding 1)', () => {
  const s = NOT_RIGHT();
  // a fixed sprint routed here straight would never be offered "Accepted"
  assert.doesNotMatch(s, /on every later review of a sprint that came back from a fix/);
  assert.match(s, /Step 4 is the only way in: a later review of a sprint that came back from a fix is asked step 4's ask like any other, and comes here only by one of those three/);
});

test('the ask is made every time and the run never picks for the user', () => {
  const s = NOT_RIGHT();
  assert.match(s, /\*\*The ask is made every time\*\* \(D-19\), at every way into this step, and the run never picks for the user/);
  assert.match(s, /It asks even when the user's words already seem to name one of the two, and no setting, no earlier answer and no default answers for the user/);
});

test("a held story is named in the ask before the options: it can't be built in this sprint, only a send-back takes it out, and both options are still offered (D-29)", () => {
  const s = NOT_RIGHT();
  assert.match(s, /When a story in step 3's `stories` has a `held` reason, the question says, before the two options, which story is held, that it can't be built in this sprint while it is held, that `story unhold --id <story>` lifts a hold whose fix needs no split once that fix is made, and that only a send-back takes it out of the sprint\. Both options are still offered, and fixing inside stays a choice the user can make/);
  assert.ok(s.indexOf('A held story is named in the ask') > s.indexOf('- options:'));
});

test("the two choices' own steps follow the ask, and no arm is left as an unwritten line", () => {
  const lines = REVIEW.split('\n').filter((l) => l.includes("isn't written yet"));
  assert.equal(lines.length, UNWRITTEN);
  assert.ok(REVIEW.indexOf('<step name="not-right">') < REVIEW.indexOf('<step name="send-back">'));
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
  git(root, 'switch', '-q', 'release/v5.0');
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
  assert.deepEqual([got.ok, got.merged, got.release_branch], [true, true, 'release/v5.0'], JSON.stringify(got));
  assert.equal(git(w.root, 'branch', '--show-current'), 'release/v5.0');
  assert.equal(git(w.root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
  assert.equal(git(w.root, 'rev-parse', 'release/v5.0'), got.commit);
});

test('records tracked: the release branch holds the story\'s commit, its copy of the sprint\'s record reads in-review and accepted, and the next step is the retrospective', (t) => {
  const w = inReview(t, { tracked: true });
  assert.notEqual(configGet(w.root, 'planning.commit_docs'), false);
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(w.root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
  const mine = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  assert.deepEqual([mine.status, mine.review], ['in-review', 'accepted']);
  assert.deepEqual(JSON.parse(git(w.root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json')), mine);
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
  assert.equal(git(w.root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
});

test('a collision answers collision with that file and the release branch does not move', (t) => {
  const w = inReview(t, { tracked: true, release: (r, save) => { writeFileSync(join(r, 'f1.txt'), 'one\nrelease\nthree\n'); save('release edit'); } });
  writeFileSync(join(w.root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(w.root, 'add', '--', 'f1.txt');
  git(w.root, 'commit', '-q', '-m', 'sprint edit');
  const before = git(w.root, 'rev-parse', 'release/v5.0');
  const got = accept(w);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'collision', ['f1.txt']], JSON.stringify(got));
  assert.equal(git(w.root, 'rev-parse', 'release/v5.0'), before);
});

// --- the sprint's own diff review (D-11): step 2a, between the move and the read ---

const DIFF = () => flat(step('sprint-diff'));

test("the sprint's diff review sits after the move to in-review and before the sprint review call", () => {
  const at = REVIEW.indexOf('<step name="sprint-diff">');
  assert.ok(at > REVIEW.indexOf('<step name="move">') && at < REVIEW.indexOf('<step name="show">'));
  assert.ok(REVIEW.indexOf(MOVE) < at && at < REVIEW.indexOf(READ));
});

test('the review fires only at phase_end, and at any other value it fires nothing and says nothing', () => {
  const s = DIFF();
  assert.match(s, /config\.mjs" get review\.triggers\.diff\.when review\.triggers\.diff\.gate/);
  assert.match(s, /At `phase_end` the run fires one `diff` review over the sprint's branch now, before the sprint is shown\. At any other value, `null` included, it fires nothing, says nothing and goes on to step 3: at `per_plan` the build fired each story's review, unless the key was changed after the build \(below\)/);
  assert.match(s, /Risk reviews are not fired here, they stay per story in the build/);
});

test("the range is the merge-base of the release branch and the sprint's branch up to the sprint branch's tip", () => {
  const s = DIFF();
  assert.match(s, /agile\.mjs" release-branch/);
  assert.match(s, /git merge-base '<release branch>' '<sprint branch>' git rev-parse '<sprint branch>'/);
  assert.match(s, /The first line prints the base, the commit the sprint's branch was made at, and the second the head, the sprint branch's tip/);
  assert.ok(s.indexOf('release-branch') < s.indexOf('git merge-base'));
});

test("every scoped call the step names passes --sprint and no --story", () => {
  const raw = step('sprint-diff');
  assert.match(raw, /`--sprint <the sprint's file>` alone wherever a call takes a scope,\s+with no `--story`/);
  const calls = raw.split('\n').filter((l) => /planning\.mjs"|route\.mjs"/.test(l));
  assert.ok(calls.length >= 1);
  for (const line of calls) {
    // `deferred list` takes no scope: it names every member and the run picks the sprint's own by path
    if (/deferred list$/.test(line)) { assert.doesNotMatch(line, /--sprint|--story|--phase/, line); continue; }
    assert.match(line, /--sprint <the sprint's file>/, line);
    assert.doesNotMatch(line, /--story/, line);
  }
  assert.doesNotMatch(raw, /--story <|--phase/);
});

test('a settled record for the range stops a second fire at deferred, blocking and adjudicated, and a held fire\'s member does at blocking and adjudicated', () => {
  const s = DIFF();
  assert.match(s, /isn't fired a second time over the same range[^]*the fire's settled record for that base and head is in the sprint's records folder, `\.planning\/agile\/sprints\/<N>\/sprint\.json\.records\/`, and reads nothing in it/);
  assert.match(s, /- `blocking` and `adjudicated`: `ADJUDICATION-diff-<short base>-<short head>\.json`/);
  assert.match(s, /- `deferred`: the fire's queue member, `DEFERRED-diff-<short base>-<short head>\.json`/);
  assert.match(s, /`advisory` leaves no record, so it fires again/);
  assert.match(s, /At `blocking` and `adjudicated` the queue member a fire that held the sprint left for that base and head \(below\) stops a second fire too/);
  assert.match(s, /so the run goes on to step 3, and then to "something isn't right"/);
});

test("the review run makes no fix and writes the held sprint's findings as the fire's queue member before it shows the sprint (D-38)", () => {
  const s = DIFF();
  assert.match(s, /the review run never makes the fix itself \(D-13, D-31\)/);
  assert.match(s, /the fire holds the sprint, and the run does this before it goes on/);
  assert.match(s, /It writes the findings that hold the sprint to the sprint's records \(D-38\), as the fire's queue member/);
  assert.match(s, /planning\.mjs" deferred record --sprint <the sprint's file> --trigger diff --discriminator <short base>-<short head> --base <base> --head <head> --payload <the scratch directory>\/sprint-diff-findings\.json/);
  assert.match(s, /The read lists the member's findings under the sprint with the mark `deferred`/);
  assert.match(s, /An override the user gives under a blocking gate is recorded as that gate's own file states, and the review goes on to its ask/);
  // no sentence says a fire whose fix is still to come leaves no record; the one `no record` sentence is advisory's
  for (const sentence of flat(REVIEW).split(/(?<=\.)\s+/).filter((x) => /no record/.test(x))) assert.doesNotMatch(sentence, /fix|holds? the sprint|held/, sentence);
  // the member is written before the sprint is read, and the ask names it as open
  assert.ok(REVIEW.indexOf('deferred record') < REVIEW.indexOf(READ));
  assert.match(flat(step('ask')), /When the gate is `blocking` or `adjudicated` and step 2a's fire held the sprint, or found the queue member an earlier fire left for this range, make no ask\. Name that member's findings as open, say sprint N can't be accepted while they stand, and go to "something isn't right" in step 6/);
});

test("a key changed after the build fires the sprint's review for a story with no diff fire of its own, and a skip at any other value is tested first", () => {
  const s = DIFF();
  assert.match(s, /\*\*A key changed after the build\.\*\* At a value other than `phase_end`, with the gate read above at `deferred`, `blocking` or `adjudicated`/);
  assert.match(s, /makes step 3's call below, which writes nothing, and looks at each story in `stories` that isn't in `not_done` and whose `no_commit` is false/);
  assert.match(s, /When any of them has no `diff` fire of this sprint in its `fires`[^]*the run fires the sprint's review as at `phase_end`, over the same range/);
  assert.match(s, /When every one has a `diff` fire of this sprint, it skips as above/);
});

test("a diff fire covers a story only when its phase is this sprint's file, agile/sprints/<N>/sprint.json, so a story rebuilt here whose fires name another sprint has the sprint's review fired", () => {
  const s = flat(DIFF());
  assert.match(s, /a `diff` fire counts only when its `phase` is `agile\/sprints\/<N>\/sprint\.json`, and a story rebuilt here whose `diff` fires name another sprint or none has none/);
  assert.match(s, /says in one line which stories had none/);
});

test("step 4 makes no ask when, at blocking or adjudicated, the read names the settled record step 2a found as unreadable, and the run ends there rather than going to step 6", () => {
  const ask = flat(step('ask'));
  assert.match(ask, /When the gate is `blocking` or `adjudicated` and step 3's `unreadable` names the settled record step 2a's test found for this base and head, make no ask\. Name that file and its detail, say the review of that range has no ruling that reads, so sprint N can't be accepted yet, and say that repairing or removing the file lets the next run fire the review again\. End with nothing written\. This doesn't go to "something isn't right", since there is no finding to send back or fix\. At `deferred`, `advisory` and `off` the ask goes ahead/);
  assert.ok(ask.indexOf('step 3\'s `unreadable` names') < ask.indexOf('- Otherwise ask:'));
});

test("at deferred a member found for the range means the fire settled and the ask goes ahead (finding 2)", () => {
  assert.match(flat(step('ask')), /At `deferred` a member found for this range means the fire settled, and the ask goes ahead/);
});

test("the next fire settles its own range only: the held member stays until a later fire rules it, and nothing claims the next fire's gate settles it (finding 3)", () => {
  const s = DIFF();
  assert.match(s, /settles that range only\. The member this fire wrote stays in the queue, and step 3 keeps listing it as `deferred`, until a later fire rules it \(below\) or the sprint is sent back, and `\/cad-land` stops on it until then/);
  assert.doesNotMatch(s, /settles what this one held/);
});

test("a later fire rules the members an earlier one held, only at blocking and adjudicated, once its own fire settled without holding the sprint, and before the read call (D-38)", () => {
  const s = DIFF();
  assert.match(s, /\*\*A later fire rules what an earlier one held\*\* \(D-38\)\. At `blocking` and `adjudicated`, once the fire over the sprint's present range has settled without holding the sprint, because its gate passed or the user picked nothing to fix, the run rules the members earlier fires left, before step 3's call\. At any other gate, or when the present fire held the sprint, it rules none/);
  assert.ok(REVIEW.indexOf('A later fire rules what an earlier one held') > REVIEW.indexOf('<step name="sprint-diff">'));
  assert.ok(REVIEW.indexOf('A later fire rules what an earlier one held') < REVIEW.indexOf('<step name="show">'));
  assert.ok(REVIEW.indexOf('A later fire rules what an earlier one held') < REVIEW.indexOf(READ));
});

test("the settling names deferred list and an adjudication call that passes --sprint and no --story, at the member's own trigger, discriminator, base and head", () => {
  const raw = step('sprint-diff');
  const s = flat(raw);
  assert.match(raw, /planning\.mjs" deferred list$/m);
  assert.match(s, /Each entry of `members` whose `path` is in the sprint's records folder and whose discriminator is not the present range's is one/);
  const rule = raw.split('\n').filter((l) => /planning\.mjs" adjudication/.test(l));
  assert.equal(rule.length, 1);
  assert.match(rule[0], /--sprint <the sprint's file> --trigger diff --discriminator <the member's discriminator> --base <the member's base> --head <the member's head> --payload /);
  assert.doesNotMatch(rule[0], /--story|--phase/);
  assert.match(s, /Pass `--round <the member's round>` when it is not 1/);
  assert.match(s, /the later triage of a queue member that step 5 of `references\/review-triggers\.md` names, with the payload and the receipts as `references\/review-record\.md` states them, and `--sprint` alone, with no `--story`\. The record supersedes its member/);
});

test("a closed finding is ruled survived with its fixing commit, a wrong one refuted, the run makes no fix, and a finding with neither is left in the queue", () => {
  const s = DIFF();
  assert.match(s, /A finding the fix story closed is ruled `survived` with `fix_commit` naming the commit on the sprint's branch, made after the held fire's head, that closed it/);
  assert.match(s, /A finding that proved wrong is ruled `refuted` with its counter-evidence/);
  assert.match(s, /When the run can name neither for a finding, it writes no record for that member, says which finding is still unruled, and goes on: the member stays in the queue/);
  assert.match(s, /The run makes no fix here: the narrowed round and the fix dispatch a queue's triage can lead to are never taken in the review run \(D-13, D-31\), and a finding that still stands is the present fire's to hold/);
  assert.match(s, /Step 3's read then lists a settled finding once, from its record, as `fixed` with its commit/);
});

test("where the sprint is shown, a deferred finding of the sprint's own review is printed as open with the range of the fire that raised it", () => {
  assert.match(flat(step('show')), /A finding of `sprint_fires` marked `deferred` is printed as open, with the `range` of the fire that raised it/);
});

test("where the sprint is shown, an advisory fire's findings are printed as raised and not ruled on, never as open or fixed", () => {
  assert.match(flat(step('show')), /A fire whose `source` is `advisory` is an advisory review's: it has no ruling and no range, so print its findings as raised and not ruled on, and never call them open or fixed/);
});

test('the ask names the move to in-review and the sprint\'s diff review records as written before it, and no sentence says the move is the only write', () => {
  const ask = flat(step('ask'));
  assert.match(ask, /Before the ask, nothing has been written but the move to in-review and the records the sprint's own diff review wrote/);
  assert.doesNotMatch(REVIEW, /nothing but the move|only (?:write|move)|the move is the only/i);
});

// the run cases: a sprint branch with two story commits past the release branch, in a scratch repository

/** A project on its sprint branch `cadence/sprint-1`, two story commits past the release branch, records not tracked. */
function twoCommits(t) {
  const dir = startedAgile('cad-sprint-diff-', t);
  const root = dirname(dir);
  const save = (msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'f1.txt'), 'one\nbase\nthree\n');
  save('root');
  const file = join(dir, 'config.json');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(root, 'switch', '-q', 'release/v5.0');
  for (let n = 0; n < 2; n += 1) {
    assert.equal(agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `s${n}`, acceptance: ['works'], files: [`s${n}.mjs`], builds_on: [], epic: '', size: 'S' })).ok, true);
    assert.equal(agileCli(dir, 'story', 'move', '--id', `ST-${n + 1}`, '--to', 'ready').ok, true);
  }
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  const madeAt = git(root, 'rev-parse', 'release/v5.0');
  // the release branch moves on after the sprint's branch was made, so a base read off the release tip would be wrong
  writeFileSync(join(root, 'f1.txt'), 'one\nrelease\nthree\n');
  save('release edit');
  git(root, 'switch', '-q', 'cadence/sprint-1');
  for (let n = 0; n < 2; n += 1) { writeFileSync(join(root, `s${n}.mjs`), `export const s = ${n};\n`); save(`feat: story ${n}`); }
  return { dir, root, madeAt };
}
const PLANNING = join(ROOT, 'cadence-core', 'bin', 'planning.mjs');
const planningCall = (w, ...args) => JSON.parse(spawnSync('node', [PLANNING, ...args], { cwd: w.root, encoding: 'utf8', env: agileEnv(w.dir) }).stdout);
const SPRINT_FILE = '.planning/agile/sprints/1/sprint.json';
const SPRINT_HOME = 'sprints/1/sprint.json.records';

/** The step's two git lines, run as it states them, with the release branch's name from its call. */
function rangeOf(w) {
  const release = agileCli(w.dir, 'release-branch').branch;
  const base = git(w.root, 'merge-base', release, 'cadence/sprint-1');
  const head = git(w.root, 'rev-parse', 'cadence/sprint-1');
  const short = (ref) => git(w.root, 'rev-parse', '--short', ref);
  return { base, head, name: `${short(base)}-${short(head)}` };
}

test("the merge-base the step's git line prints is the commit the sprint's branch was made at, and an adjudication over it and the tip lands in the sprint's folder and is listed under the sprint (AC6)", (t) => {
  const w = twoCommits(t);
  const r = rangeOf(w);
  assert.equal(r.base, w.madeAt);
  assert.notEqual(r.base, git(w.root, 'rev-parse', 'release/v5.0'));
  assert.equal(git(w.root, 'rev-list', '--count', `${r.base}..${r.head}`), '2');
  const home = join(w.dir, 'agile', SPRINT_HOME);
  const file = `ADJUDICATION-diff-${r.name}.json`;
  assert.equal(existsSync(join(home, file)), false);
  const body = { voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings: [{ file: 's0.mjs', line: 1, severity: 'medium', claim: 'a claim', failure_scenario: 'a scenario' }] },
    rulings: [{ finding: 0, claim: 'a claim', failure_scenario: 'a scenario', ruling: 'survived' }] }] };
  const got = planningCall(w, 'adjudication', '--sprint', SPRINT_FILE, '--trigger', 'diff', '--discriminator', r.name, '--base', r.base, '--head', r.head, '--payload', payloadFile(w.dir, body));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record, `agile/${SPRINT_HOME}/${file}`);
  assert.equal(existsSync(join(home, file)), true);
  const shown = agileCli(w.dir, 'sprint', 'review', '--id', '1');
  assert.deepEqual(shown.sprint_fires.map((f) => [f.trigger, f.discriminator, f.findings.map((x) => x.mark)]), [['diff', r.name, ['survived']]]);
  assert.deepEqual(shown.stories.map((s) => s.fires), [[], []]);
});

test('a fire that holds the sprint leaves its findings as a queue member in the sprint\'s folder, and the review lists them under the sprint with the mark deferred and under no story (D-38)', (t) => {
  const w = twoCommits(t);
  const r = rangeOf(w);
  const finding = { file: 's1.mjs', line: 1, severity: 'high', claim: 'the story breaks', failure_scenario: 'a reader sees 1' };
  const got = planningCall(w, 'deferred', 'record', '--sprint', SPRINT_FILE, '--trigger', 'diff', '--discriminator', r.name, '--base', r.base, '--head', r.head, '--payload', payloadFile(w.dir, { findings: [finding] }));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record, `agile/${SPRINT_HOME}/DEFERRED-diff-${r.name}.json`);
  assert.equal(existsSync(join(w.dir, got.record)), true);
  const shown = agileCli(w.dir, 'sprint', 'review', '--id', '1');
  assert.deepEqual(shown.sprint_fires.map((f) => [f.source, f.trigger, f.findings.map((x) => [x.mark, x.severity, x.claim])]), [['queue', 'diff', [['deferred', 'high', 'the story breaks']]]]);
  assert.deepEqual(shown.stories.map((s) => s.fires), [[], []]);
  assert.deepEqual(shown.unreadable, []);
});

test("a held member is ruled survived with the commit that fixed it: the review lists the finding once as fixed with that commit, and the queue names no member (D-38)", (t) => {
  const w = twoCommits(t);
  const base = rangeOf(w).base;
  const [first, second] = git(w.root, 'rev-list', '--reverse', `${base}..cadence/sprint-1`).split('\n');
  const name = `${git(w.root, 'rev-parse', '--short', base)}-${git(w.root, 'rev-parse', '--short', first)}`;
  const finding = { file: 's0.mjs', line: 1, severity: 'high', claim: 'the story breaks', failure_scenario: 'a reader sees 0' };
  const held = planningCall(w, 'deferred', 'record', '--sprint', SPRINT_FILE, '--trigger', 'diff', '--discriminator', name, '--base', base, '--head', first, '--payload', payloadFile(w.dir, { findings: [finding] }));
  assert.equal(held.ok, true, JSON.stringify(held));
  const marks = () => agileCli(w.dir, 'sprint', 'review', '--id', '1').sprint_fires.flatMap((f) => f.findings.map((x) => [x.mark, x.claim, x.fix_commit]));
  assert.deepEqual(marks(), [['deferred', 'the story breaks', '']]);
  assert.equal(planningCall(w, 'deferred', 'list').members.length, 1);
  const body = { voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings: [finding] },
    rulings: [{ finding: 0, claim: finding.claim, failure_scenario: finding.failure_scenario, ruling: 'survived', fix_commit: second }] }] };
  const ruled = planningCall(w, 'adjudication', '--sprint', SPRINT_FILE, '--trigger', 'diff', '--discriminator', name, '--base', base, '--head', first, '--payload', payloadFile(w.dir, body));
  assert.equal(ruled.ok, true, JSON.stringify(ruled));
  assert.deepEqual(marks(), [['fixed', 'the story breaks', second]]);
  assert.deepEqual(planningCall(w, 'deferred', 'list').members, []);
});

// --- send it back (D-21): the outcome and its commit, the landing's four calls with the switches between them, then the records ---

const BACK = () => step('send-back');
const at = (text, needle) => { const i = text.indexOf(needle); assert.ok(i >= 0, `the send-back step lacks ${needle}`); return i; };
const LANDING = (name) => `agile.mjs" sprint landing-${name} --id <N>`;

test('the send-back step records the outcome and commits it before the landing starts', () => {
  const s = BACK();
  const order = [at(s, 'agile.mjs" sprint outcome --id <N> --to sent-back'), at(s, 'planning.commit_docs'), at(s, 'docs: review sprint'), at(s, LANDING('start'))];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(flat(s), /Commit it as step 5's call 2 does, on the sprint's branch: read `planning\.commit_docs`, and unless it is false, stage and commit the sprint's folder and the stories folder, by path, with the message `docs: review sprint <N>`, under the protected-branch guard\. The landing reads the committed record \(D-10\), so this commit comes before the start/);
});

test("the landing's four calls come in phase 5's order, with the switch to the landing branch before the pick and the switch to the release branch before the finish", () => {
  const s = BACK();
  const order = [at(s, LANDING('start')), at(s, "git switch --no-overwrite-ignore '<landing_branch>'"), at(s, LANDING('pick')), at(s, LANDING('suite')), at(s, "git switch --no-overwrite-ignore '<release_branch>'"), at(s, LANDING('finish'))];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(flat(s), /Print the answer's `going_back`, every story going back, naming apart any the user didn't name \(the script added it because it builds on one going back\), and its `accepted`/);
});

test('with nothing_to_land the send-back step makes no pick and no suite call, and the stories that are not done are always in --back', () => {
  const s = flat(BACK());
  assert.match(s, /Unless the answer's `nothing_to_land` is true, pick and prove the landing branch\. With `nothing_to_land` true the run makes no pick and no suite call, and goes to call 5/);
  assert.match(s, /Every story in step 3's `not_done` is always among them/);
  assert.match(s, /with every ID the user named and every story in `not_done`: ``` node "[^"]*agile\.mjs" sprint landing-start --id <N> --back <the IDs, comma separated>/);
  assert.match(s, /An ID the sprint doesn't list is named back to the user and asked for again, and nothing is written until the list stands/);
});

test("send-back asks which done stories aren't right in one open question that ends the turn, before the outcome is recorded (review 92e81093 finding 8)", () => {
  const s = flat(BACK());
  assert.match(s, /The run asks for them in one open question and ends the turn\. The question lists by ID each story in step 3's `stories` that isn't in `not_done`, asks which of those aren't right, and says that every story in `not_done` goes back whatever the answer\./);
  assert.match(s, /None is an answer only when `not_done` names a story, since a send-back needs one story going back\./);
  assert.ok(at(BACK(), 'one open question') < at(BACK(), 'agile.mjs" sprint outcome --id <N> --to sent-back'));
});

test('the records commit on the release branch takes the agile folder by path and is skipped when planning.commit_docs is false', () => {
  const s = flat(BACK());
  assert.match(s, /Unless `planning\.commit_docs` is false, stage and commit the agile folder, by path, on the release branch, with the message `docs: send sprint <N> back`, under the protected-branch guard \(`references\/git-guard\.md` rail 1\)/);
  assert.match(s, /so the commit takes the whole folder and not only the sprint's and the stories' folders/);
  const o = [at(BACK(), LANDING('finish')), at(BACK(), 'git add -- .planning/agile/'), at(BACK(), 'git diff --cached --quiet -- .planning/agile/'), at(BACK(), 'git commit -m "docs: send sprint <N> back" -- .planning/agile/')];
  assert.deepEqual(o, [...o].sort((a, b) => a - b));
});

test("on ok:false the send-back step prints detail, hint and the answer's files, and its report says the sprint stays in review as sent back and the retrospective is its next step", () => {
  const s = flat(BACK());
  assert.match(s, /On `ok:false` from any call but a pick's collision, a suite call's `suite-failed` or `suite-killed` and a finish's `collision`, `release-moved` or `sprint-branch-moved`, or when git refuses a switch or the commit, print `detail` and `hint`, one line each, and each path in `files` when the answer lists them, as the finish does for a file both branches changed \(D-30\), and end/);
  assert.match(s, /That the sprint stays in review as sent back, and that the retrospective is its next step \(D-22\)/);
  assert.match(s, /A held story is named as held, with refinement as where its hold is settled/);
  assert.match(s, /That the sprint's branch is deleted/);
  assert.match(s, /The run ends here and starts no other step \(D-06\)/);
  assert.doesNotMatch(REVIEW, /branch -[dD]|git merge(?!-base)|git reset/);
});

// the run cases: a sprint in review whose ST-1 and ST-3 are done, ST-2 builds on ST-1, and ST-4 is held

const callWith = (dir, env, ...args) => JSON.parse(spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: { ...agileEnv(dir), ...env } }).stdout);
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/**
 * A project on `cadence/sprint-1` with sprint 1 in review: ST-1 done, ST-2 done and building on ST-1, ST-3 done, ST-4 held (unless `held` is false, which leaves ST-4 out), each done story's commit built in that
 * order on the sprint's branch and its range recorded, and a backlog item added with `backlog add` on the sprint's branch while it was building. `tracked` keeps `.planning/`
 * in git and commits the item there; otherwise `planning.commit_docs` is off and git never sees the records.
 */
function sprintInReview(t, { tracked, clash = false, held = true, independent = false }) {
  const dir = startedAgile('cad-sendback-', t);
  const root = dirname(dir);
  const side = scratch('cad-sendback-side-', t);
  let seq = 0;
  const payload = (body) => { const f = join(side, `p-${seq++}.json`); writeFileSync(f, JSON.stringify(body)); return f; };
  const must = (answer) => { assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  const save = (msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); return git(root, 'rev-parse', 'HEAD'); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'base.txt'), 'base\n');
  save('root');
  if (!tracked) {
    const file = join(dir, 'config.json');
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  }
  must(agileCli(dir, 'release-branch'));
  git(root, 'switch', '-q', 'release/v5.0');
  const ids = held ? [1, 2, 3, 4] : [1, 2, 3];
  for (const n of ids) {
    must(agileCli(dir, 'story', 'add', '--payload', payload({ delivers: `s${n}`, acceptance: ['works'], files: [`s${n}.mjs`], builds_on: n === 2 && !independent ? ['ST-1'] : [], epic: '', size: 'S' })));
    must(agileCli(dir, 'story', 'move', '--id', `ST-${n}`, '--to', 'ready'));
  }
  must(agileCli(dir, 'sprint', 'add', '--payload', payload({ stories: ids.map((n) => `ST-${n}`) })));
  if (tracked) { git(root, 'add', '--', '.planning'); git(root, 'commit', '-q', '-m', 'docs: plan sprint 1'); }
  must(agileCli(dir, 'sprint', 'branch', '--id', '1'));
  if (clash) { writeFileSync(join(root, 's3.mjs'), 'export const s = 99;\n'); save('release edit'); }
  git(root, 'switch', '-q', 'cadence/sprint-1');
  must(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building'));
  for (const n of [1, 3, 2]) {
    const id = `ST-${n}`;
    const first = git(root, 'rev-parse', 'HEAD');
    for (const to of ['in-progress', 'review']) must(agileCli(dir, 'story', 'move', '--id', id, '--to', to));
    writeFileSync(join(root, `s${n}.mjs`), `export const s = ${n};\n`);
    const last = save(`feat: story ${n}`);
    const { acceptance } = agileCli(dir, 'story', 'show', '--id', id).record;
    must(agileCli(dir, 'story', 'result', '--id', id, '--payload', payload({ built: '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) })));
    const file = join(dir, 'agile', 'stories', `${id}.json`);
    writeFileSync(file, `${JSON.stringify({ ...readJson(file), range: [{ first, last }] }, null, 2)}\n`);
  }
  if (held) must(agileCli(dir, 'story', 'hold', '--id', 'ST-4', '--why', 'the build found it too big'));
  const item = must(agileCli(dir, 'backlog', 'add', '--payload', payload({ name: 'an idea from the sprint' }))).record;
  if (tracked) { git(root, 'add', '--', '.planning/agile/backlog.json'); git(root, 'commit', '-q', '-m', 'docs: capture an idea'); }
  must(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review'));
  const global = join(side, 'global.json');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  return { dir, root, side, item, env: { CADENCE_GLOBAL_CONFIG: global, CADENCE_TEST_SEAM: '1' } };
}

/** The send-back step's calls and git lines in the file's order. The answers, stopped at the first refusal. `settle` is what the collision step's agent does, between the pick and the settled pick. */
function sendBack(w, back, settle, { commitRecords = true } = {}) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const out = {};
  const stop = (name, answer) => { out[name] = answer; assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`); return answer; };
  stop('outcome', call('sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  const commitDocs = configGet(root, 'planning.commit_docs') !== false;
  // exit 1 is something staged; exit 0 is a commit an earlier run made
  const commit = (message, ...paths) => {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', message, '--', ...paths);
  };
  if (commitDocs) commit('docs: review sprint 1', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const started = stop('start', call('sprint', 'landing-start', '--id', '1', '--back', back));
  if (!started.nothing_to_land) {
    git(root, 'switch', started.landing_branch);
    let picked = call('sprint', 'landing-pick', '--id', '1');
    if (settle && picked.reason === 'collision') {
      out.collision = picked;
      settle(started);
      picked = call('sprint', 'landing-pick', '--id', '1', '--settled');
    }
    stop('pick', picked);
    stop('suite', call('sprint', 'landing-suite', '--id', '1'));
  }
  git(root, 'switch', started.release_branch);
  stop('finish', call('sprint', 'landing-finish', '--id', '1'));
  if (commitDocs && commitRecords) commit('docs: send sprint 1 back', '.planning/agile/');
  return out;
}

/** What the landing leaves on the release branch, read the same for a project that tracks its records and one that doesn't. */
function landed(w) {
  const { dir, root } = w;
  const order = readJson(join(dir, 'agile', 'backlog.json')).order;
  const story = (n) => readJson(join(dir, 'agile', 'stories', `ST-${n}.json`));
  return {
    files: git(root, 'ls-tree', '-r', '--name-only', 'release/v5.0').split('\n').filter((f) => /^s\d\.mjs$/.test(f)),
    subjects: git(root, 'log', '--format=%s', 'release/v5.0').split('\n').filter((m) => m.startsWith('feat:')),
    order, statuses: [1, 2, 3, 4].map((n) => story(n).status), held: story(4).held,
    branches: git(root, 'branch', '--list', 'cadence/sprint-1'),
  };
}

for (const tracked of [true, false]) {
  test(`records ${tracked ? '' : 'not '}tracked: sending back ST-1, with ST-4 in --back because it isn't done, lands ST-3 alone and returns ST-1, ST-2 and ST-4 to the top of the backlog as ready (AC3)`, (t) => {
    const w = sprintInReview(t, { tracked });
    assert.equal(configGet(w.root, 'planning.commit_docs') === false, !tracked);
    const got = sendBack(w, 'ST-1,ST-4');
    assert.deepEqual(got.start.going_back, ['ST-1', 'ST-2', 'ST-4']);
    assert.deepEqual(got.start.accepted.map((a) => a.story), ['ST-3']);
    assert.deepEqual([got.finish.merged, got.finish.sprint_branch_deleted], [true, true]);
    assert.equal(git(w.root, 'branch', '--show-current'), 'release/v5.0');
    const now = landed(w);
    assert.deepEqual(now.files, ['s3.mjs']);
    assert.deepEqual(now.subjects, ['feat: story 3']);
    assert.deepEqual([...now.order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
    assert.equal(now.order.includes(w.item.id), true);
    assert.deepEqual(now.statuses, ['ready', 'ready', 'done', 'ready']);
    assert.equal(now.held, 'the build found it too big');
    assert.equal(now.branches, '');
    if (tracked) {
      assert.equal(git(w.root, 'status', '--porcelain'), '');
      const there = JSON.parse(git(w.root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'));
      assert.deepEqual([there.status, there.review], ['in-review', 'sent-back']);
    }
    const next = agileCli(w.dir, 'step');
    assert.equal(next.step, 'retrospective', JSON.stringify(next));
  });
}

test('the landing ends with the same commits and the same backlog order whether the records are tracked or not', (t) => {
  const seen = [true, false].map((tracked) => { const w = sprintInReview(t, { tracked }); sendBack(w, 'ST-1,ST-4'); const { files, subjects, order, statuses } = landed(w); return { files, subjects, order: order.map((id) => (id === w.item.id ? 'ITEM' : id)), statuses }; });
  assert.deepEqual(seen[0], seen[1]);
});

// --- a collision in the landing's pick (D-21, D-28): an agent or the user fixes it ---

const COLLISION = () => step('collision');
const CONTRACT = readFileSync(join(ROOT, 'skills', 'cad-executor-contract', 'SKILL.md'), 'utf8');

test('a pick that answers collision goes to its own step, which prints the files and asks once with two options, neither recommended', () => {
  assert.match(flat(BACK()), /A pick that answers `collision` goes to step 7a/);
  assert.ok(REVIEW.indexOf('<step name="send-back">') < REVIEW.indexOf('<step name="collision">'));
  assert.ok(REVIEW.indexOf('<step name="collision">') < REVIEW.indexOf('<step name="fix-inside">'));
  const s = flat(COLLISION());
  assert.match(s, /Print the answer's `files`, then ask once, through the ask-user seam, with no option recommended: - header: "Collision" - question: "[^"]*Who fixes it\?" - options: - "An agent - [^"]*" - "I will - [^"]*"/);
  assert.doesNotMatch(s, /\(recommended\)|recommended -/i);
  assert.match(s, /offers no third option, such as sending the colliding story back/);
  assert.match(s, /settles no file itself and never resolves a conflict in the main session/);
});

test("the agent's arm writes one task on the landing branch, dispatches cad-executor with the sprint and no story, and names the dispatch and its report", () => {
  const raw = COLLISION();
  const s = flat(raw);
  assert.match(s, /### Task 1: Settle the landing's picks/);
  assert.equal((raw.match(/^### Task /gm) ?? []).length, 1);
  assert.match(s, /On the branch `<landing_branch>`, where HEAD is, cherry-pick these commits in this order with `git cherry-pick -x`, pick by pick/);
  assert.match(s, /each pick of step 7's start answer, taking its `accepted` entries in the answer's order/);
  assert.match(s, /Resolve the executor with the sprint alone/);
  assert.match(raw, /route\.mjs" resolve --role cad-executor --sprint <the sprint's file>\n/);
  assert.match(s, /"Landing-collision dispatch: sprint <N>, no story\."/);
  assert.match(s, /the report path `<the scratch directory>\/landing-report\.md`/);
  assert.match(s, /the plan by its absolute path, `<the scratch directory>\/landing-plan\.md`/);
  for (const line of raw.split('\n').filter((l) => /planning\.mjs"|route\.mjs"/.test(l))) {
    assert.match(line, /--sprint <the sprint's file>/, line);
    assert.doesNotMatch(line, /--story/, line);
  }
});

test("the agent's task takes in a file a later pick stops on, so a second collision isn't outside its files (review 92e81093 finding 4)", () => {
  const raw = COLLISION();
  assert.match(raw, /files:\n {2}- <each path in the answer's files>\n {2}- any file a later pick stops on\n/);
  assert.match(raw, /- \*\*Files:\*\* <each path in the answer's files>, and any file a later pick stops on\n/);
  assert.match(flat(raw), /The pick collides in the files above, and a later pick may stop on other files: settling those is this task too\./);
});

test('an open cherry-pick after the agent returns is aborted and ends the run, and the diff fire comes after the agent and before the settled pick', () => {
  const s = flat(COLLISION());
  assert.match(s, /run `git rev-parse -q --verify CHERRY_PICK_HEAD`\. A commit means a cherry-pick is still open: run `git cherry-pick --abort`, which leaves any pick the agent finished on the branch, put the landing branch back at its base as below, say the collision is unresolved, print the user's lines below and end/);
  const raw = COLLISION();
  const order = [at(raw, 'landing-plan.md'), at(raw, 'route.mjs" resolve --role cad-executor'), at(raw, 'CHERRY_PICK_HEAD`. A'), at(raw, 'fire the `diff` trigger'), at(raw, 'sprint landing-pick --id <N> --settled')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(s, /with the landing's base noted above as `base_ref` and `git rev-parse HEAD` as `head_ref`/);
  assert.match(s, /On `ok:false`, print `detail` and `hint`, one line each, and end\. On `ok:true`, go on as step 7 does from its suite call/);
});

const BACK_TO_BASE = "git switch --no-overwrite-ignore -C '<landing_branch>' '<the landing's base>'";

test('a fix the diff review holds puts the landing branch back at its base, with its tip printed to recover it, before the run ends (review 92e81093 finding 3)', () => {
  const raw = COLLISION();
  const s = flat(raw);
  assert.match(s, /print those findings, say the landing isn't going on, put the landing branch back at its base as below, and end\. A later `landing-pick --settled` then refuses `not-settled` rather than take the held tip/);
  assert.match(s, /\*\*Back at the base\.\*\* Print the tip the agent left, `git rev-parse HEAD`, as the commit its work can be recovered from, then move the landing branch to the base noted above, with HEAD on it: ``` git switch --no-overwrite-ignore -C '<landing_branch>' '<the landing's base>' ``` When git refuses, print what git said and end/);
  const order = [at(raw, 'fire the `diff` trigger'), at(raw, "say the landing isn't going on, put the landing branch back at its base"), at(raw, '`git rev-parse HEAD`, as the commit'), at(raw, BACK_TO_BASE), at(raw, 'sprint landing-pick --id <N> --settled')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("a held fix's landing branch, put back at its base by the step's line, leaves the settled pick refusing not-settled and the held tip still there to recover (review 92e81093 finding 3)", (t) => {
  assert.ok(COLLISION().includes(BACK_TO_BASE), 'step 7a has no line that puts the landing branch back at its base');
  const w = sprintInReview(t, { tracked: true, clash: true });
  const { root } = w;
  let base, branch, held;
  assert.throws(() => sendBack(w, 'ST-1,ST-4', (started) => {
    branch = started.landing_branch;
    base = git(root, 'rev-parse', 'HEAD');
    // the agent's fix, as the settled case above makes it; the review then holds it
    const picks = started.accepted.flatMap((a) => a.picks);
    spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', ...picks], { encoding: 'utf8' });
    writeFileSync(join(root, 's3.mjs'), "export const s = 'held';\n");
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    held = git(root, 'rev-parse', 'HEAD');
    git(root, ...BACK_TO_BASE.replace("'<landing_branch>'", branch).replace("'<the landing's base>'", base).split(' ').slice(1));
  }), /pick: .*"reason":"not-settled"/);
  assert.equal(git(root, 'branch', '--show-current'), branch);
  assert.equal(git(root, 'rev-parse', 'HEAD'), base);
  assert.notEqual(held, base);
  assert.equal(git(root, 'cat-file', '-t', held), 'commit');
});

test("the user's arm prints the git lines, names /cad-next as what takes the landing up, names no agile.mjs call and ends the run", () => {
  const raw = COLLISION();
  const arm = raw.slice(at(raw, '**The user.**'));
  assert.match(arm, /git switch --no-overwrite-ignore '<landing_branch>'\n\s*git cherry-pick -x <each pick, in the order the start's answer gives them>/);
  assert.match(flat(arm), /Then `\/cad-next` takes the landing up from the settled pick \(D-26\)/);
  assert.doesNotMatch(arm, /agile\.mjs/);
  assert.match(flat(arm), /prints no script call for the user to make/);
  assert.match(arm, /end the run/);
});

test("both by-hand replays carry the mark: the agent's task says -x, the start's order and an empty pick kept, and the user's lines say a pick without it is refused (D-36)", () => {
  const raw = COLLISION();
  const agent = flat(raw.slice(at(raw, '**Action:**'), at(raw, '- **Verify:**')));
  assert.match(agent, /cherry-pick these commits in this order with `git cherry-pick -x`, pick by pick, one per line: <each pick of step 7's start answer, taking its `accepted` entries in the answer's order>/);
  assert.match(agent, /Every pick has to end up on the branch: a pick that leaves nothing to commit is still committed, as an empty commit with `git commit --allow-empty --no-edit`, and never skipped/);
  const user = raw.slice(at(raw, '**The user.**'));
  assert.match(user, /git cherry-pick -x <each pick/);
  assert.match(flat(user), /every pick has to be there, and that a pick replayed without `-x`, skipped or left out is refused when `\/cad-next` takes the landing up/);
  assert.ok((REVIEW.match(/cherry-pick -x/g) ?? []).length >= 2);
});

test("an open pick the agent leaves is aborted and the landing branch put back at its base before the user's lines print (review 92e81093 finding 6)", () => {
  const raw = COLLISION();
  const order = [at(raw, 'run `git cherry-pick --abort`'), at(raw, 'put the landing branch back at its base as below, say the collision'), at(raw, '**Back at the base.**'), at(raw, BACK_TO_BASE), at(raw, '**The user.**')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("the user's arm says to git add and run cherry-pick --continue at each pick that stops, not a plain commit (review 92e81093 finding 7)", () => {
  const raw = COLLISION();
  const s = flat(raw.slice(at(raw, '**The user.**')));
  assert.match(s, /where a pick stops, the user settles its files, `git add`s them and runs `git cherry-pick --continue`, and does the same at each pick that stops after it, until the sequence finishes\. A plain `git commit` ends only the pick it stopped on and leaves the rest unpicked\./);
});

test("an agent that leaves a later pick open: the abort, the line back to the base and the user's lines with --continue land every accepted pick (review 92e81093 findings 6 and 7)", (t) => {
  assert.ok(COLLISION().includes(BACK_TO_BASE), 'step 7a has no line that puts the landing branch back at its base');
  const w = sprintInReview(t, { tracked: true, clash: true });
  const { root } = w;
  const settled = "export const s = 'settled';\n";
  const pick = (...args) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', ...args], { encoding: 'utf8' });
  const open = () => spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD']).status === 0;
  const got = sendBack(w, 'ST-4', (started) => {
    const base = git(root, 'rev-parse', 'HEAD');
    const picks = started.accepted.flatMap((a) => a.picks);
    assert.equal(picks.length, 3);
    // the agent picks one at a time: ST-1 goes in, ST-3 collides, and it comes back with that pick open
    assert.equal(pick(picks[0]).status, 0);
    assert.notEqual(pick(picks[1]).status, 0);
    assert.equal(open(), true);
    git(root, 'cherry-pick', '--abort');
    assert.notEqual(git(root, 'rev-parse', 'HEAD'), base, "the abort leaves the agent's first pick on the branch");
    git(root, ...BACK_TO_BASE.replace("'<landing_branch>'", started.landing_branch).replace("'<the landing's base>'", base).split(' ').slice(1));
    assert.equal(git(root, 'rev-parse', 'HEAD'), base);
    // the user's lines: every pick from the base, then add and --continue where it stops
    assert.notEqual(pick(...picks).status, 0);
    assert.deepEqual(git(root, 'diff', '--name-only', '--diff-filter=U').split('\n'), ['s3.mjs']);
    writeFileSync(join(root, 's3.mjs'), settled);
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    assert.equal(open(), false);
  });
  assert.deepEqual([got.pick.ok, got.suite.ok, got.finish.ok], [true, true, true]);
  assert.deepEqual(landed(w).files, ['s1.mjs', 's2.mjs', 's3.mjs']);
  assert.equal(git(root, 'show', 'release/v5.0:s3.mjs'), settled.trim());
});

test("the executor's contract skips the lease check on a landing-collision dispatch beside the /cad-task one, names a sprint and no story, and has the report at the path the dispatch names", () => {
  const c = flat(CONTRACT);
  assert.match(c, /Skip this step on a `\/cad-task` dispatch, which runs from `\.planning\/tasks\/<slug>\/`, where there is no lease, and on a landing-collision dispatch: the one a sprint's review makes with a sprint named and no story/);
  assert.match(c, /A story's dispatch, and a landing-collision dispatch, name their report path: write there, and derive nothing/);
  assert.match(c, /`lease-check --sprint <sprint> --story <story>`/);
  assert.ok(CONTRACT.split('\n').filter((l) => l.includes('landing')).length >= 2);
});

test('a collided pick settled by the agent goes on to the settled pick, the suite call and the finish, and the release branch holds the settled commit (AC3)', (t) => {
  const w = sprintInReview(t, { tracked: true, clash: true });
  const settled = "export const s = 'settled';\n";
  const { root } = w;
  const got = sendBack(w, 'ST-1,ST-4', (started) => {
    // what the agent's task states: cherry-pick the landing's picks in the start's order, settle the listed files, commit
    const picks = started.accepted.flatMap((a) => a.picks);
    const first = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', picks[0]], { encoding: 'utf8' });
    assert.notEqual(first.status, 0);
    writeFileSync(join(root, 's3.mjs'), settled);
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    if (picks.length > 1) git(root, 'cherry-pick', '-x', ...picks.slice(1));
    assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD']).status, 1);
  });
  assert.deepEqual([got.collision.reason, got.collision.files], ['collision', ['s3.mjs']]);
  assert.deepEqual([got.pick.ok, got.suite.ok, got.finish.ok], [true, true, true]);
  assert.equal(git(w.root, 'show', 'release/v5.0:s3.mjs'), settled.trim());
  assert.deepEqual(landed(w).subjects, ['feat: story 3']);
  assert.deepEqual([...landed(w).order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
});

// --- fixing inside the sprint (D-13): the sprint goes back to building and takes a standalone fix story ---

const FIX = () => step('fix-inside');
const FIX_CALL = /agile\.mjs" sprint fix-story --id <N> --payload <the story's file>$/;

test('the fix story is proposed and approved before the first write, and a size is only ever one the user approved', () => {
  const raw = FIX();
  const s = flat(raw);
  assert.match(s, /From what the user said isn't right, and from the findings the sprint's diff review holds when that is why the run is here \(step 3 lists them under the sprint as `deferred`\), propose one fix story: what it delivers, its acceptance lines with one check a line, the files it will change, the stories it builds on, and a size of S or M/);
  assert.match(s, /Work that would be an L is proposed as more than one fix story\. A fix story is standalone: it names no epic and comes from no backlog item/);
  assert.match(s, /Show each proposed story, then ask once, through the ask-user seam, whether to write them at those sizes or change them/);
  assert.match(s, /Nothing is written until the user approves, so a size in a record is always one the user approved/);
  const order = [at(s, 'propose one fix story'), at(s, 'then ask once'), at(s, 'Nothing is written until the user approves'), at(s, 'sprint fix-story --id <N> --payload <the story\'s file>')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("the approved fix stories are one sprint fix-story call holding `stories`, with the file written before it, no epic in it, and a later story naming an earlier one by its place (D-39)", () => {
  const raw = FIX();
  const s = flat(raw);
  assert.doesNotMatch(s, /one call for each approved fix story/);
  assert.match(s, /\*\*Then the writes,\*\* one call for the whole approved set/);
  assert.match(s, /write the stories to one file in it with the Write tool as one JSON object, `\{"stories": \[\.\.\.\]\}`, the stories in the order the user approved them, each with `delivers`, `acceptance`, `files`, `builds_on` and `size`, and no `epic`/);
  assert.match(s, /A fix story that builds on an earlier one of the set names that story's place in the list, a whole number from 1/);
  assert.match(s, /puts them last in the sprint in that order and moves a sprint in review back to building, which clears its outcome, all in one write \(D-39\)/);
  assert.ok(at(raw, 'Write tool') < at(raw, 'sprint fix-story --id <N>'));
  // the one sprint move is the nothing-to-fix path's, before the approval; the approved set's write moves nothing itself
  assert.doesNotMatch(raw.slice(at(raw, '**The user approves it.**')), /sprint move|story add|story move|add-story/);
  assert.doesNotMatch(raw, /story add|story move|add-story/);
});

test("a refused fix-story call wrote nothing: the sprint is in review with no fix story, and the records commit is skipped", () => {
  const s = flat(FIX());
  assert.match(s, /On `ok:false`, print `detail` and `hint`, one line each, and end\. The refused call wrote nothing: the sprint is in review still, with no fix story in it, and the records commit has nothing to commit and is skipped/);
  assert.doesNotMatch(s, /earlier fix stories/);
  assert.match(s, /Each story of the answer's `record` with its ID and size/);
});

test("no done story is reopened and the sprint's done-when lines stay as planned, and the step's agile.mjs calls are the nothing-to-fix move and the one fix-story call", () => {
  const raw = FIX();
  const s = flat(raw);
  assert.match(s, /No done story is reopened, edited or moved, and the sprint's "done when" lines are not touched \(D-08\)/);
  const calls = raw.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.equal(calls.length, 2);
  assert.match(calls[0], /agile\.mjs" sprint move --id <N> --to building$/, calls[0]);
  assert.match(calls[1], FIX_CALL, calls[1]);
  assert.match(s, /\*\*Nothing to fix\.\*\* When the user names nothing to fix, no finding holds the sprint and `not_done` names stories, those are held stories and stories that build on them[^]*The run drafts none and asks nothing more\. It moves the sprint back to building, which clears its outcome/);
  assert.match(s, /Then it makes the records commit below, and reports that the sprint is building again, that each held story builds once `story unhold --id <story>` lifts its hold, and that the build is the next step/);
  assert.ok(at(raw, '**Nothing to fix.**') < at(raw, '**The user approves it.**'));
  assert.match(s, /Unless it is false, stage and commit, by path, the backlog's file, the sprint's folder and the stories folder on the sprint's branch, with the message `docs: review sprint <N>`/);
  assert.match(s, /Each story of the answer's `record` with its ID and size, that the sprint is building again and stays open until it's accepted, and that the build is the next step\. The run ends here and starts no build \(D-06\)/);
  assert.doesNotMatch(raw, /isn't written yet/);
});

/** The fix step's calls in the file's order, for one fix story. The story's file is written the way the step has the Write tool do it. */
function fixInside(w, delivers) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const must = (answer) => { assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  const file = join(w.side, `fix-${delivers.replace(/\W/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ delivers, acceptance: ['the fix holds'], files: ['fix.mjs'], builds_on: [], size: 'S' }));
  const added = must(call('sprint', 'fix-story', '--id', '1', '--payload', file)).record;
  if (configGet(root, 'planning.commit_docs') !== false) {
    const paths = ['.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/'];
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', ...paths);
  }
  return added;
}

/** What a fix story's build ends with, as the build's run case ends a story: moves to review, the check's result with every line passed. */
function buildFix(w, id) {
  const { dir, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  for (const to of ['in-progress', 'review']) assert.equal(call('story', 'move', '--id', id, '--to', to).ok, true, `${id} to ${to}`);
  const { acceptance } = call('story', 'show', '--id', id).record;
  const file = join(w.side, `result-${id}.json`);
  writeFileSync(file, JSON.stringify({ built: '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) }));
  assert.equal(call('story', 'result', '--id', id, '--payload', file).ok, true, `${id} result`);
}

for (const tracked of [true, false]) {
  test(`records ${tracked ? '' : 'not '}tracked: fixing inside a sprint whose stories are all done leaves it building with a ready standalone fix story, no done story changed, and review again once the fix is done, twice over (AC4)`, (t) => {
    const w = sprintInReview(t, { tracked, held: false });
    const { dir, root } = w;
    const sprintJson = join(dir, 'agile', 'sprints', '1', 'sprint.json');
    const planned = [{ item: 'BL-9', lines: ['it works'] }];
    writeFileSync(sprintJson, `${JSON.stringify({ ...readJson(sprintJson), done_when: planned }, null, 2)}\n`);
    const storyFile = (id) => join(dir, 'agile', 'stories', `${id}.json`);
    const done = ['ST-1', 'ST-2', 'ST-3'];
    const before = Object.fromEntries(done.map((id) => [id, readFileSync(storyFile(id), 'utf8')]));
    assert.equal(agileCli(dir, 'step').step, 'review');
    for (const round of [1, 2]) {
      const fix = fixInside(w, `fix ${round}`);
      const shown = agileCli(dir, 'sprint', 'show', '--id', '1').record;
      assert.deepEqual([shown.status, shown.review], ['building', '']);
      assert.equal(shown.stories.length, 3 + round);
      assert.equal(shown.stories.at(-1), fix.id);
      assert.deepEqual(shown.done_when, planned);
      const made = readJson(storyFile(fix.id));
      assert.deepEqual([made.status, made.epic, made.item, made.size], ['ready', '', '', 'S']);
      for (const id of done) assert.equal(readFileSync(storyFile(id), 'utf8'), before[id], `${id} changed`);
      if (tracked) assert.equal(git(root, 'status', '--porcelain'), '');
      const next = agileCli(dir, 'step');
      assert.equal(next.step, 'build', JSON.stringify(next));
      assert.match(JSON.stringify(next), /"sprint":1\b/);
      buildFix(w, fix.id);
      assert.equal(agileCli(dir, 'step').step, 'review');
      assert.equal(callWith(dir, w.env, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
      assert.equal(agileCli(dir, 'step').step, 'review');
    }
  });
}

test('a fix story the call refuses leaves the sprint in review with no new story, and step still answers review (D-39)', (t) => {
  const w = sprintInReview(t, { tracked: false, held: false });
  const { dir, env } = w;
  const backlog = () => callWith(dir, env, 'backlog', 'show');
  const before = JSON.stringify(backlog());
  const file = join(w.side, 'fix-too-big.json');
  writeFileSync(file, JSON.stringify({ delivers: 'too much', acceptance: ['it holds'], files: ['fix.mjs'], builds_on: [], size: 'L' }));
  const got = callWith(dir, env, 'sprint', 'fix-story', '--id', '1', '--payload', file);
  assert.deepEqual([got.ok, got.reason], [false, 'not-refined'], JSON.stringify(got));
  assert.ok(got.detail && got.hint);
  const shown = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([shown.status, shown.stories.length], ['in-review', 3]);
  assert.equal(agileCli(dir, 'step').step, 'review');
  assert.equal(JSON.stringify(backlog()), before);
  assert.equal(existsSync(join(dir, 'agile', 'stories', 'ST-4.json')), false);
});

// --- a review that stopped is taken up again (D-26): step 0 and the accept arm it resumes ---

const STANDING_STEP = () => flat(step('standing'));

test('step 0 asks sprint standing first, goes on to step 1 only for a sprint with no outcome, and ends for a finished one with nothing written', () => {
  const s = STANDING_STEP();
  assert.match(s, /^ ?Step 0\. Where the review stands \(D-26\)\. The first call, which writes nothing:/);
  assert.match(s, /On `ok:false`, print `detail` and `hint`, one line each, and end\. The run acts on the answer's `standing` and never on its own reading of a record, a branch or the landing file/);
  assert.match(s, /- `no-outcome`: go on to step 1, with nothing changed there/);
  assert.match(s, /- `finished`: say that sprint N's review has finished and that the retrospective is next, and end with nothing written/);
  assert.equal(agileCalls().findIndex((l) => l.includes(STANDING)), 0);
  assert.equal(REVIEW.split(STANDING).length - 1, 1);
});

test('for an accepted sprint that is not merged the step asks nothing, shows nothing, fires nothing and records no outcome, and its calls come in order', () => {
  const raw = step('standing');
  const arm = flat(raw.slice(raw.indexOf('- `accepted-not-merged`'), raw.indexOf('- `sent-back-not-landed`')));
  assert.match(arm, /say that sprint N was accepted and that its merge didn't finish\. The user already accepted, so the run doesn't show the sprint again, fires no review, asks nothing and doesn't call `sprint outcome` again/);
  assert.doesNotMatch(arm, /sprint review|sprint outcome --id|sprint show|ask-user|header:|`diff`/);
  const at = (needle) => { const i = arm.indexOf(needle); assert.ok(i >= 0, `the arm lacks ${needle}`); return i; };
  const order = [at('git rev-parse -q --verify MERGE_HEAD'), at('git branch --show-current'), at("git switch --no-overwrite-ignore '<branch>'"), at('git status --porcelain -- .planning/agile/sprints/<N>/ .planning/agile/stories/'),
    at("step 5's call 2 commit, `docs: review sprint <N>`"), at("step 5's calls 3 and 4"), at('sprint merge-back --id <N>')];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('the records commit of the resumed accept arm is made only when the status line prints something, and never when planning.commit_docs is false', () => {
  const s = STANDING_STEP();
  assert.match(s, /Read `planning\.commit_docs` as step 5's call 2 does\. Unless it is false, run `git status --porcelain -- [^`]*`\. When it prints anything, make step 5's call 2 commit, `docs: review sprint <N>`, with its three lines and under its guard\. When it prints nothing, make no commit/);
});

test('the accept arm\'s refusal says /cad-next takes the sprint up again once what the answer names is settled', () => {
  assert.match(flat(step('accepted')), /Retry nothing, abort nothing and resolve nothing\. Once what the answer names is settled, `\/cad-next` takes the sprint up again\./);
});

// --- an accept's collision is settled on the sprint's branch through `sprint catch-up` (D-37) ---

/** The accept step's route for a merge-back that answers collision, from its heading to the report. */
const ROUTE = () => { const raw = step('accepted'); return raw.slice(raw.indexOf('**A merge-back that answers `collision`**'), raw.indexOf('On `ok:true`, report:')); };

test('after a merge-back that answers collision the accept arm prints the answer, switches to the sprint\'s branch and makes the catch-up call, in that order, and asks nothing', () => {
  const raw = step('accepted');
  const order = [raw.indexOf('which goes on to the route below after that print'), raw.indexOf('**A merge-back that answers `collision`**'), raw.indexOf("git switch --no-overwrite-ignore '<the sprint's branch>'"), raw.indexOf('agile.mjs" sprint catch-up --id <N>')];
  assert.ok(order.every((i) => i > 0), JSON.stringify(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.doesNotMatch(ROUTE(), /ask-user|ask once|header:|sprint outcome --id/);
  assert.match(flat(ROUTE()), /puts no question to the user, settles no file itself \(D-20\) and makes no `sprint outcome` call/);
});

test('an open merge prints the files and the renumbered items, says the backlog is settled and not to be edited, names git commit and /cad-next, and ends the run', () => {
  const s = flat(ROUTE());
  assert.match(s, /On `ok:true` with `open` true the merge is open: print each path in the answer's `files`, and for each item in `renumbered` the line `BL-<old> is now BL-<new>` \(D-32\)\. Say that the backlog is already settled and staged and isn't to be edited, that the listed files are settled, staged and committed with `git commit`, and that `\/cad-next` then takes the sprint up again/);
  assert.match(s, /On `ok:true` with `merged` true nothing else collided and the merge is made/);
  assert.match(s, /The run ends here, aborts nothing and starts no other step\./);
  assert.match(s, /On `ok:false`, or when git refuses the switch, print `detail` and `hint`, one line each \(what git said, for git\), and end/);
});

test('the first step\'s arm for an accepted sprint tests for an open merge before anything else, and ends the run on one with no abort and no commit', () => {
  const raw = step('standing');
  const arm = flat(raw.slice(raw.indexOf('- `accepted-not-merged`'), raw.indexOf('- `sent-back-not-landed`')));
  assert.match(arm, /1\. Test for an open merge before anything else, with `git rev-parse -q --verify MERGE_HEAD`\. When it prints a commit, step 5's catch-up merge is still open: say the collision isn't settled yet, print what `git diff --name-only --diff-filter=U` lists, and end\. The run aborts nothing and commits nothing, since the open merge holds the script's backlog and may hold the user's work\./);
  assert.ok(arm.indexOf('MERGE_HEAD') < arm.indexOf('git branch --show-current'));
});

test('a collided accept is settled through catch-up as the file orders it: the merge is open with the code file alone, the run stays accepted-not-merged until it is committed, and the next run merges with both items (AC2, AC3)', (t) => {
  const capture = (dir, name) => {
    const r = agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name }));
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const w = inReview(t, { tracked: true, release: (root, save) => {
    capture(join(root, '.planning'), 'captured on the release');
    git(root, 'add', '--', '.planning/agile/backlog.json');
    writeFileSync(join(root, 'f1.txt'), 'one\nrelease\nthree\n');
    save('release edit and capture');
  } });
  const { dir, root } = w;
  capture(dir, 'captured on the sprint');
  writeFileSync(join(root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(root, 'add', '--', 'f1.txt', '.planning/agile/backlog.json');
  git(root, 'commit', '-q', '-m', 'sprint edit and capture');
  const refused = accept(w);
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'collision', ['f1.txt']], JSON.stringify(refused));
  assert.match(refused.hint, /sprint catch-up --id 1/);
  // the route: the switch, then the call
  git(root, 'switch', 'cadence/sprint-1');
  const route = agileCli(dir, 'sprint', 'catch-up', '--id', '1');
  assert.deepEqual([route.ok, route.open, route.files, route.renumbered], [true, true, ['f1.txt'], [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(route));
  assert.equal(git(root, 'diff', '--name-only', '--diff-filter=U'), 'f1.txt');
  // a run taken up while the merge is open: the arm's first test prints a commit and ends the run
  assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD']).status, 0);
  const at = agileCli(dir, 'sprint', 'standing', '--id', '1');
  assert.deepEqual([at.ok, at.standing], [true, 'accepted-not-merged'], JSON.stringify(at));
  assert.equal(agileCli(dir, 'step').step, 'review');
  // the user settles the code file and commits
  writeFileSync(join(root, 'f1.txt'), 'one\nsettled\nthree\n');
  git(root, 'add', '--', 'f1.txt');
  git(root, 'commit', '-q', '--no-edit');
  // the next run: no merge is open, the status line prints nothing, so merge-back is the call
  const resumed = resume(w);
  assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD']).status, 1);
  assert.equal(resumed.committed, false);
  assert.deepEqual([resumed.got.ok, resumed.got.merged], [true, true], JSON.stringify(resumed.got));
  const names = JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/backlog.json')).items.map((i) => [i.id, i.name]);
  assert.deepEqual(names, [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  assert.deepEqual(['status', 'review'].map((k) => JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'))[k]), ['in-review', 'accepted']);
  assert.equal(git(root, 'show', 'release/v5.0:f1.txt'), 'one\nsettled\nthree');
  assert.equal(agileCli(dir, 'step').step, 'retrospective');
});

/** Step 0's accepted arm, with its calls and git lines in the file's order, then step 5's calls 3 and 4. `committed` is whether the records commit was made. */
function resume({ dir, root }) {
  const at = agileCli(dir, 'sprint', 'standing', '--id', '1');
  assert.equal(at.ok, true, JSON.stringify(at));
  assert.equal(at.standing, 'accepted-not-merged', JSON.stringify(at));
  if (git(root, 'branch', '--show-current') !== at.branch) git(root, 'switch', at.branch);
  const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
  let committed = false;
  if (configGet(root, 'planning.commit_docs') !== false && git(root, 'status', '--porcelain', '--', ...paths) !== '') {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) { git(root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', ...paths); committed = true; }
  }
  const found = agileCli(dir, 'release-branch');
  assert.equal(found.ok, true, JSON.stringify(found));
  git(root, 'switch', found.branch);
  return { committed, got: agileCli(dir, 'sprint', 'merge-back', '--id', '1') };
}

test('a merge that stopped on a collision is made by the next review run once the collision is settled (AC2)', (t) => {
  const w = inReview(t, { tracked: true, release: (r, save) => { writeFileSync(join(r, 'f1.txt'), 'one\nrelease\nthree\n'); save('release edit'); } });
  const { dir, root } = w;
  writeFileSync(join(root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(root, 'add', '--', 'f1.txt');
  git(root, 'commit', '-q', '-m', 'sprint edit');
  const refused = accept(w);
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'collision', ['f1.txt']], JSON.stringify(refused));
  assert.equal(agileCli(dir, 'step').step, 'review');
  // the user settles it: the release branch into the sprint's branch, the file as they want it, committed
  git(root, 'switch', 'cadence/sprint-1');
  assert.notEqual(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', 'release/v5.0'], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(root, 'f1.txt'), 'one\nsettled\nthree\n');
  git(root, 'add', '--', 'f1.txt');
  git(root, 'commit', '-q', '-m', 'settle the collision');
  assert.equal(agileCli(dir, 'step').step, 'review');
  const { committed, got } = resume(w);
  assert.equal(committed, false);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
  assert.equal(git(root, 'show', 'release/v5.0:f1.txt'), 'one\nsettled\nthree');
  assert.deepEqual(['status', 'review'].map((k) => JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'))[k]), ['in-review', 'accepted']);
  assert.equal(agileCli(dir, 'step').step, 'retrospective');
  assert.equal(agileCli(dir, 'sprint', 'standing', '--id', '1').standing, 'finished');
});

test('a run stopped before the records commit is taken up again: the commit is made, then the merge', (t) => {
  const w = inReview(t, { tracked: true });
  const { dir, root } = w;
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  assert.notEqual(git(root, 'status', '--porcelain', '--', '.planning/agile/sprints/1/'), '');
  assert.equal(JSON.parse(git(root, 'show', 'cadence/sprint-1:.planning/agile/sprints/1/sprint.json')).review, '');
  assert.equal(agileCli(dir, 'step').step, 'review');
  const { committed, got } = resume(w);
  assert.equal(committed, true);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json')).review, 'accepted');
  assert.equal(agileCli(dir, 'step').step, 'retrospective');
});

// --- a landing that stopped is finished from the call it stopped at (D-26, D-33): step 0's sent-back arm ---

/** The `sent-back-not-landed` arm's text, and one bullet of it, by its `next` name. */
const SENT_BACK_ARM = () => { const raw = step('standing'); return raw.slice(raw.indexOf('- `sent-back-not-landed`')); };
const bullet = (name) => {
  const arm = SENT_BACK_ARM();
  const from = arm.indexOf(`  - \`${name}\``);
  assert.ok(from >= 0, `the arm has no ${name}`);
  const rest = arm.slice(from + 4);
  const to = rest.search(/\n {2}- `|\n\n/);
  return flat(to < 0 ? rest : rest.slice(0, to));
};

test('the sent-back arm names what is next, goes into step 7 there, shows nothing again and asks no choice, and calls sprint outcome nowhere', () => {
  const arm = flat(SENT_BACK_ARM());
  assert.match(arm, /say that sprint N was sent back and that its landing didn't finish, name the answer's `next`, and go into step 7 from there\. The user already chose, so the run shows nothing again and doesn't ask which choice/);
  assert.match(arm, /Every later call, switch, commit and report is step 7's and step 7a's as written, and the run calls `sprint outcome` nowhere/);
  assert.match(arm, /a resumed run reads this answer's `landing` \(`landing_branch`, `landing_base`, `going_back`, `accepted`\) and its `release_branch`/);
  assert.doesNotMatch(SENT_BACK_ARM(), /sprint outcome --id|agile\.mjs"|header:/);
  assert.equal(REVIEW.split('\n').filter((l) => l.includes("isn't written yet")).length, 0);
});

test("each of the five landing calls the arm can name switches to the branch that call runs on and makes that call, and none calls sprint outcome", () => {
  const want = { 'landing-pick': ["git switch --no-overwrite-ignore '<landing_branch>'", '`landing-pick`'], 'landing-pick-settled': ["git switch --no-overwrite-ignore '<landing_branch>'", '`landing-pick --id <N> --settled`'],
    'landing-suite': ["git switch --no-overwrite-ignore '<landing_branch>'", '`landing-suite`'], 'landing-finish': ["git switch --no-overwrite-ignore '<release_branch>'", '`landing-finish`'], 'landing-start': ['Switch to the answer\'s `branch`', 'step 7d'] };
  for (const [name, [switched, call]] of Object.entries(want)) {
    const b = bullet(name);
    assert.ok(b.includes(switched), `${name} lacks ${switched}`);
    assert.ok(b.indexOf(call, b.indexOf(switched)) > 0, `${name} makes no ${call} after its switch`);
    assert.doesNotMatch(b, /sprint outcome/);
  }
  assert.match(bullet('landing-pick'), /A pick that answers `collision` goes to step 7a, as in any run/);
});

test('the records-commit arm switches to the release branch, commits the agile folder by path and makes no agile call before its report', () => {
  const b = bullet('records-commit');
  assert.match(b, /^`records-commit` \(D-33\): the finish ran and what it carried isn't committed\. `git switch --no-overwrite-ignore '<release_branch>'` when HEAD isn't on it, then step 7's call 6 as written, the agile folder by path with the message `docs: send sprint <N> back` and under the same guard, then a report of what the answer holds: that the records are committed and the sprint's branch is deleted, with no story lists and no merge commit/);
  assert.match(b, /The run makes no landing call here and reads no landing file\. A commit git refuses prints what git said and ends/);
  assert.doesNotMatch(b, /agile\.mjs|landing-(start|pick|suite|finish)|sprint outcome/);
  assert.ok(step('send-back').includes('git commit -m "docs: send sprint <N> back" -- .planning/agile/'));
});

test('the start arm commits only when the status line prints something, and then goes to the both-choices ask, since a dropped landing and one never started read the same (D-35)', () => {
  const b = bullet('landing-start');
  assert.match(b, /no landing is started, whether none ever was or one was dropped \(D-35\), which read the same\. Switch to the answer's `branch` when HEAD isn't on it\. Unless `planning\.commit_docs` is false, run the `git status --porcelain` line of the accepted arm, and make step 7's call 2 commit only when it prints anything\. Then make step 3's `sprint review --id <N>` call[^]*Then go to step 7d's both-choices ask, since the user's choice after a drop is still owed, and go on from there/);
  assert.ok(b.indexOf('git switch') < 0 && b.indexOf('Switch to') < b.indexOf('git status --porcelain') && b.indexOf('git status --porcelain') < b.indexOf('step 7d'));
  assert.doesNotMatch(b, /ask which stories/);
});

test('the settled-pick arm ends on an open cherry-pick without aborting it, and fires the diff review before the settled pick unless its record is there', () => {
  const b = bullet('landing-pick-settled');
  assert.match(b, /When `git rev-parse -q --verify CHERRY_PICK_HEAD` prints a commit, a cherry-pick is open: say the collision isn't settled yet and end, aborting nothing, since the open pick may be the user's work/);
  assert.doesNotMatch(b, /cherry-pick --abort|reset|branch -[dD]/);
  assert.match(b, /When HEAD is the `landing_base`, nothing is settled yet[^]*say so, fire nothing, and make the plain `landing-pick`, whose `collision` answer goes to step 7a as in any run/);
  assert.match(b, /Otherwise fire the `diff` trigger as step 7a fires it for an agent's fix, with its gate handling: a sprint's fire with `landing_base` as `base_ref` and HEAD as `head_ref`, unless that fire's settled record for that base and head is already in the sprint's records folder, tested as step 2a tests one\. Then `landing-pick --id <N> --settled`, the suite call, and on/);
  assert.ok(b.indexOf('CHERRY_PICK_HEAD') < b.indexOf('fire the `diff` trigger') && b.indexOf('fire the `diff` trigger') < b.indexOf('--settled'));
});

test('a refusal, a failed suite and the collision step\'s endings each say /cad-next takes the landing up', () => {
  const back = flat(step('send-back'));
  assert.match(back, /On `ok:false` from any call but a pick's collision, a suite call's `suite-failed` or `suite-killed` and a finish's `collision`, `release-moved` or `sprint-branch-moved`, or when git refuses a switch or the commit[^]*and end\. Every ending of this step that isn't its report says one more sentence: `\/cad-next` takes the landing up from there once what the answer names is settled/);
  const col = flat(COLLISION());
  assert.match(col, /Where this arm ends the run, on an open pick, a gate that holds the landing, a refused switch or a refused settled pick, it says one more sentence: `\/cad-next` takes the landing up from there once what was said is settled/);
  assert.match(col, /Then `\/cad-next` takes the landing up from the settled pick \(D-26\)/);
});

/**
 * Step 0's sent-back arm with its calls and git lines in the file's order, repeated from the call each run stopped at until the review has finished.
 * `back` is the stories the user names when the start is next. The order the `next` values came in is returned.
 */
function resumeBack(w, back) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const ok = (name, answer) => { assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`); return answer; };
  const on = (branch) => { if (git(root, 'branch', '--show-current') !== branch) git(root, 'switch', branch); };
  const commit = (message, ...paths) => {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', message, '--', ...paths);
  };
  const commitDocs = configGet(root, 'planning.commit_docs') !== false;
  const nexts = [];
  for (let round = 0; round < 8; round += 1) {
    const at = ok('standing', call('sprint', 'standing', '--id', '1'));
    if (at.standing === 'finished') return nexts;
    assert.equal(at.standing, 'sent-back-not-landed');
    nexts.push(at.next);
    const land = at.landing?.landing_branch;
    if (at.next === 'landing-start') {
      on(at.branch);
      const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
      if (commitDocs && git(root, 'status', '--porcelain', '--', ...paths) !== '') commit('docs: review sprint 1', ...paths);
      ok('start', call('sprint', 'landing-start', '--id', '1', '--back', back));
    } else if (at.next === 'landing-pick') {
      on(land);
      ok('pick', call('sprint', 'landing-pick', '--id', '1'));
    } else if (at.next === 'landing-pick-settled') {
      on(land);
      assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD']).status, 1, 'a cherry-pick is open');
      assert.notEqual(git(root, 'rev-parse', 'HEAD'), at.landing.landing_base);
      ok('settled pick', call('sprint', 'landing-pick', '--id', '1', '--settled'));
    } else if (at.next === 'landing-suite') {
      on(land);
      ok('suite', call('sprint', 'landing-suite', '--id', '1'));
    } else if (at.next === 'landing-finish') {
      on(at.release_branch);
      ok('finish', call('sprint', 'landing-finish', '--id', '1'));
    } else {
      assert.equal(at.next, 'records-commit');
      on(at.release_branch);
      if (commitDocs) commit('docs: send sprint 1 back', '.planning/agile/');
    }
  }
  assert.fail(`the review hadn't finished after eight calls: ${nexts.join(', ')}`);
}

/** What a landing of ST-1 and ST-4 going back leaves, once the records are committed: the same wherever the earlier run stopped. */
function endsAsALandingDoes(w) {
  const { root } = w;
  const now = landed(w);
  assert.deepEqual(now.files, ['s3.mjs']);
  assert.deepEqual(now.subjects, ['feat: story 3']);
  assert.deepEqual([...now.order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
  assert.deepEqual(now.statuses, ['ready', 'ready', 'done', 'ready']);
  assert.equal(now.branches, '');
  assert.equal(git(root, 'status', '--porcelain'), '');
  const there = JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'));
  assert.deepEqual([there.status, there.review], ['in-review', 'sent-back']);
  assert.equal(agileCli(w.dir, 'step').step, 'retrospective');
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'docs: send sprint 1 back');
}
const setSuite = (w, command) => writeFileSync(w.env.CADENCE_GLOBAL_CONFIG, JSON.stringify({ workflow: { test_command: command } }));

test('a landing whose suite failed is finished by the next review run once the suite passes: the finish merges and the records commit is made (AC3)', (t) => {
  const w = sprintInReview(t, { tracked: true });
  setSuite(w, 'exit 1');
  assert.throws(() => sendBack(w, 'ST-1,ST-4'), /suite: .*"reason":"suite-failed"/);
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  setSuite(w, 'exit 0');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['landing-suite', 'landing-finish', 'records-commit']);
  endsAsALandingDoes(w);
});

test('a landing whose pick collided and was settled by hand is finished by the next review run: the settled pick, the suite call and the finish (AC3)', (t) => {
  const w = sprintInReview(t, { tracked: true, clash: true });
  const { root } = w;
  assert.throws(() => sendBack(w, 'ST-1,ST-4', (started) => {
    const picks = started.accepted.flatMap((a) => a.picks);
    assert.notEqual(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', picks[0]], { encoding: 'utf8' }).status, 0);
    writeFileSync(join(root, 's3.mjs'), "export const s = 'settled';\n");
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    if (picks.length > 1) git(root, 'cherry-pick', '-x', ...picks.slice(1));
    throw new Error('the run stopped here');
  }), /the run stopped here/);
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['landing-pick-settled', 'landing-suite', 'landing-finish', 'records-commit']);
  assert.equal(git(root, 'show', 'release/v5.0:s3.mjs'), "export const s = 'settled';");
  endsAsALandingDoes(w);
});

test('a run that stopped before the landing started is taken up at the start: the records commit is made when owed, the stories are named again, and the landing runs whole', (t) => {
  const w = sprintInReview(t, { tracked: true });
  assert.equal(agileCli(w.dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back').ok, true);
  assert.notEqual(git(w.root, 'status', '--porcelain', '--', '.planning/agile/sprints/1/'), '');
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  assert.equal(agileCli(w.dir, 'sprint', 'standing', '--id', '1').next, 'landing-start');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['landing-start', 'landing-pick', 'landing-suite', 'landing-finish', 'records-commit']);
  endsAsALandingDoes(w);
});

test('a run that stopped after the finish and before the records commit is taken up at the records commit, which makes it and nothing else (AC3, D-33)', (t) => {
  const w = sprintInReview(t, { tracked: true });
  sendBack(w, 'ST-1,ST-4', undefined, { commitRecords: false });
  assert.notEqual(git(w.root, 'status', '--porcelain'), '');
  assert.deepEqual(git(w.root, 'status', '--porcelain').split('\n').map((l) => l.replace(/^\s*\S+\s+/, '')).filter((p) => !p.startsWith('.planning/agile/')), []);
  assert.equal(git(w.root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  const before = git(w.root, 'rev-parse', 'release/v5.0');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['records-commit']);
  assert.equal(git(w.root, 'rev-parse', 'HEAD~1'), before);
  endsAsALandingDoes(w);
});

// --- a landing that can't finish: the suite fails or the finish collides (D-35) ---

const SUITE_FAILED = () => step('suite-failed');
const COLLIDED = () => step('finish-collided');
const AGAIN = () => step('choose-again');
const DROP = 'agile.mjs" sprint landing-drop --id <N>';

test("a suite call that answers suite-failed or suite-killed prints the end of the output file the answer names and asks once, with two options and neither recommended", () => {
  const back = flat(BACK());
  assert.match(back, /A suite call that answers `suite-failed` or `suite-killed` goes to step 7b \(D-35\)/);
  const raw = SUITE_FAILED();
  const s = flat(raw);
  assert.match(s, /The suite call answered `suite-failed` or `suite-killed`, in a first run or in one taken up again, and HEAD is on the landing branch\. Print the answer's `detail`, then the end of what the test command printed, with the answer's `output_file` single-quoted/);
  assert.ok(raw.includes("tail -n 40 '<the answer's output_file>'"));
  assert.match(s, /Then ask once, through the ask-user seam, with no option recommended: - header: "Suite" - question: "[^"]*Run it again, or drop the landing and choose again\?[^"]*" - options: - "Run the suite again - [^"]*" - "Drop the landing - [^"]*"/);
  assert.equal(raw.split('- header:').length - 1, 1);
  assert.doesNotMatch(s, /\(recommended\)|recommended -/i);
  assert.match(s, /Make the suite call once more, with HEAD still on the landing branch\. When it passes, go on from step 7's call 5\. When it fails again, print the same output and ask the same question/);
  assert.ok(REVIEW.indexOf('<step name="collision">') < REVIEW.indexOf('<step name="suite-failed">') && REVIEW.indexOf('<step name="suite-failed">') < REVIEW.indexOf('<step name="fix-inside">'));
});

test("the drop's arm switches to the sprint's branch before landing-drop and goes to the both-choices ask after it", () => {
  const raw = SUITE_FAILED();
  const o = [raw.indexOf("git switch --no-overwrite-ignore '<the sprint's branch>'"), raw.indexOf(DROP), raw.indexOf('go to\nstep 7d')];
  assert.ok(o.every((n) => n > 0), JSON.stringify(o));
  assert.deepEqual(o, [...o].sort((a, b) => a - b));
  assert.match(flat(raw), /The landing branch can't go while HEAD is on it, so switch to the sprint's branch first/);
  assert.match(flat(raw), /On `ok:true`, go to step 7d with the answer's `going_back`/);
  assert.match(flat(raw), /On `ok:false`, print `detail` and `hint`, one line each, and end/);
});

test("from the both-choices ask, send-back makes no outcome call and commits only when the status line prints something, and fix-inside is step 8 as written", () => {
  const raw = AGAIN();
  const s = flat(raw);
  assert.match(s, /Ask once, through the ask-user seam, step 6's "Not right" ask: its header, its question and its two options, with no option recommended and no open question before it\. Before the two options the question says the landing was dropped and names the stories it was sending back/);
  assert.match(s, /The ask is made every time, as step 6 states, and the run never picks for the user/);
  assert.match(s, /The outcome is already recorded, so the run skips call 1\. Call 2's commit is made only when this prints anything, and never when `planning\.commit_docs` is false: `git status --porcelain -- \.planning\/agile\/sprints\/<N>\/ \.planning\/agile\/stories\/`\. Then `landing-start` with the set the user now names, and on from step 7's call 3/);
  assert.match(s, /\*\*Fix it inside from there\.\*\* Step 8 as written\. Its move back to building is what clears the `sent-back` outcome \(D-13\), and the run clears nothing itself/);
  assert.doesNotMatch(raw, /agile\.mjs"|header:/);
  assert.doesNotMatch(s, /\(recommended\)/);
});

test('no sentence of the file has the run commit on the landing branch', () => {
  assert.match(flat(SUITE_FAILED()), /The run commits nothing on the landing branch and fixes nothing there: a correction made there would land outside every story \(D-35\)/);
  for (const raw of [SUITE_FAILED(), COLLIDED(), AGAIN()]) assert.doesNotMatch(raw, /git commit|git add|stage and commit/);
});

test("a finish that answers collision goes to the arm, and the stop for an agile file both branches changed still prints its files and ends", () => {
  const back = flat(BACK());
  assert.match(back, /A finish that answers `collision`, `release-moved` or `sprint-branch-moved` goes to step 7c \(D-35\)\. One that answers `records-collision`, an agile file both branches changed \(D-30\), prints its `files` and ends, as the refusals below say/);
  assert.match(flat(COLLIDED()), /The stop for an agile file both branches changed has a reason of its own, `records-collision`, and ends as step 7's refusals say/);
  assert.match(flat(STANDING_STEP()), /a finish that answers `collision`, `release-moved` or `sprint-branch-moved` goes to step 7c, as in any run \(D-35\)/);
});

test("a finish that answers release-moved or sprint-branch-moved goes to step 7c from step 7's call 5 and from step 0's resumed arm, stays out of the refusals that end the run, and 7c names it beside collision", () => {
  const both = /`collision`, `release-moved` or `sprint-branch-moved`/;
  assert.match(flat(BACK()), /A finish that answers `collision`, `release-moved` or `sprint-branch-moved` goes to step 7c \(D-35\)/);
  assert.match(flat(BACK()), /a suite call's `suite-failed` or `suite-killed` and a finish's `collision`, `release-moved` or `sprint-branch-moved`, or when git refuses a switch or the commit/);
  assert.match(flat(STANDING_STEP()), both);
  const s = flat(COLLIDED());
  assert.match(s, /with the reason `collision`[^.]*or `release-moved` or `sprint-branch-moved`, the release branch or the sprint's branch moved since the start with or without a file in common/);
  assert.match(s, /`release-moved` and `sprint-branch-moved` list no `files`, so the run prints the answer's `detail` there/);
  assert.match(s, /A `collision` or `release-moved` asks nothing/);
});

test("a sprint-branch-moved finish asks the user before the landing is dropped and started again, a Stop drops it and chooses again on the sprint's branch, and a collision or release-moved asks nothing", () => {
  const raw = COLLIDED();
  const s = flat(raw);
  assert.match(s, /A `sprint-branch-moved` asks once first, through the ask-user seam, with no option recommended: header "Moved", question "The sprint's branch has commits you never saw in review, and an accepted story may land with them\. Start the landing again, or stop and choose again between sending stories back and fixing inside the sprint\?", options "Start again" and "Stop"\./);
  assert.match(s, /On "Stop", make the drop in call 1 below, switch to the sprint's branch \(step 1's `record\.branch`, or the standing answer's `branch` in a run taken up again\), single-quoted, and go to step 7d with the drop's `going_back`/);
  assert.match(s, /When git refuses the switch, print what git said and end\. Otherwise, with HEAD on the release branch/);
  assert.doesNotMatch(s, /on "Stop" end as the refusals do/);
  assert.match(flat(AGAIN()), /The run gets here after a drop in step 7b or on step 7c's "Stop", with the drop's `going_back`/);
  assert.ok(raw.indexOf('A `sprint-branch-moved` asks once first') < raw.indexOf(DROP));
});

test("the finish-collision arm drops, starts again with the stories the drop answered, then picks, runs the suite and finishes, and asks nothing", () => {
  const raw = COLLIDED();
  const s = flat(raw);
  const o = [raw.indexOf(DROP), raw.indexOf('agile.mjs" sprint landing-start --id <N> --back <the going_back the drop answered, comma separated>'), raw.indexOf("the switch to the new landing branch, the pick,\n   the suite call, the finish and the records commit")];
  assert.ok(o.every((n) => n > 0), JSON.stringify(o));
  assert.deepEqual(o, [...o].sort((a, b) => a - b));
  assert.match(s, /Print the answer's `files` and say that the release branch, or the sprint's branch, changed under the landing\. `release-moved` and `sprint-branch-moved` list no `files`, so the run prints the answer's `detail` there\. A `collision` or `release-moved` asks nothing, since the stories are the ones the user already sent back\. A `sprint-branch-moved` asks once first/);
  assert.match(s, /Go on as step 7 does from its call 4: the switch to the new landing branch, the pick, the suite call, the finish and the records commit/);
  assert.doesNotMatch(raw, /header:/);
  assert.match(s, /A finish that collides again takes this arm again/);
  assert.match(s, /The release branch is never merged into a landing branch: the picks are replayed on a new one/);
});

test("a collision in the new pick goes to the collision step, and a run that stops between the drop and the start is taken up as a sprint with no landing", () => {
  const s = flat(COLLIDED());
  assert.match(s, /A pick that collides in the new landing goes to step 7a, where an agent or the user fixes it/);
  assert.match(s, /A run that stops between the drop and the start is taken up as step 0's `landing-start` arm takes up a sprint with no landing/);
});

/** The suite command of the AC3 case: it fails whenever ST-2's file is there without ST-1's, and says why. */
function dependentSuite(w) {
  const script = join(w.side, 'suite.sh');
  writeFileSync(script, '#!/bin/sh\nif [ -f s2.mjs ] && [ ! -f s1.mjs ]; then echo "s2.mjs is here without s1.mjs, which it needs" >&2; exit 1; fi\n', { mode: 0o755 });
  setSuite(w, `sh '${script}'`);
}

/** The calls and git lines of step 7 and 7a-7d in their order, with the answers each leaves for a case to read. */
function landingRun(w) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const ok = (name, answer) => { assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`); return answer; };
  const commit = (message, ...paths) => {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', message, '--', ...paths);
  };
  const begin = (back) => {
    ok('outcome', call('sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
    commit('docs: review sprint 1', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    return ok('start', call('sprint', 'landing-start', '--id', '1', '--back', back));
  };
  return { call, ok, commit, begin, status: () => agileCli(dir, 'step').step };
}

test('a landing whose suite keeps failing is dropped, the review asks both choices again, and a send-back with a different set of stories lands (AC3)', (t) => {
  const w = sprintInReview(t, { tracked: true, held: false, independent: true });
  dependentSuite(w);
  const { root } = w;
  const run = landingRun(w);
  const started = run.begin('ST-1');
  assert.deepEqual([started.going_back, started.accepted.map((a) => a.story).sort()], [['ST-1'], ['ST-2', 'ST-3']]);
  git(root, 'switch', started.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  const failed = run.call('sprint', 'landing-suite', '--id', '1');
  assert.deepEqual([failed.ok, failed.reason], [false, 'suite-failed']);
  assert.match(readFileSync(join(root, failed.output_file), 'utf8'), /s2\.mjs is here without s1\.mjs/);
  assert.equal(run.status(), 'review');
  const again = run.call('sprint', 'landing-suite', '--id', '1');
  assert.deepEqual([again.ok, again.reason], [false, 'suite-failed']);
  // the drop's arm: the switch to the sprint's branch, then the drop
  git(root, 'switch', 'cadence/sprint-1');
  const dropped = run.ok('drop', run.call('sprint', 'landing-drop', '--id', '1'));
  assert.deepEqual(dropped.going_back, ['ST-1']);
  assert.equal(git(root, 'branch', '--list', started.landing_branch), '');
  assert.equal(existsSync(join(root, failed.output_file)), false);
  const standing = run.ok('standing', run.call('sprint', 'standing', '--id', '1'));
  assert.deepEqual([standing.standing, standing.next], ['sent-back-not-landed', 'landing-start']);
  assert.equal(run.status(), 'review');
  // the both-choices ask, then send back with a different set: no outcome call, a commit only when the status line prints something
  const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
  if (git(root, 'status', '--porcelain', '--', ...paths) !== '') run.commit('docs: review sprint 1', ...paths);
  const second = run.ok('start', run.call('sprint', 'landing-start', '--id', '1', '--back', 'ST-1,ST-2'));
  assert.deepEqual([second.going_back, second.accepted.map((a) => a.story)], [['ST-1', 'ST-2'], ['ST-3']]);
  git(root, 'switch', second.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', second.release_branch);
  run.ok('finish', run.call('sprint', 'landing-finish', '--id', '1'));
  run.commit('docs: send sprint 1 back', '.planning/agile/');
  assert.deepEqual(git(root, 'ls-tree', '-r', '--name-only', 'release/v5.0').split('\n').filter((f) => /^s\d\.mjs$/.test(f)), ['s3.mjs']);
  assert.deepEqual(git(root, 'log', '--format=%s', 'release/v5.0').split('\n').filter((m) => m.startsWith('feat:')), ['feat: story 3']);
  const order = readJson(join(w.dir, 'agile', 'backlog.json')).order;
  assert.deepEqual([...order.slice(0, 2)].sort(), ['ST-1', 'ST-2']);
  assert.deepEqual([1, 2, 3].map((n) => readJson(join(w.dir, 'agile', 'stories', `ST-${n}.json`)).status), ['ready', 'ready', 'done']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(run.status(), 'retrospective');
});

test('a finish that collides because the release branch moved is dropped and started again on its tip, the new pick collides, and settling it lets the landing finish (D-35)', (t) => {
  const w = sprintInReview(t, { tracked: true });
  const { root } = w;
  const run = landingRun(w);
  const started = run.begin('ST-1,ST-4');
  git(root, 'switch', started.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', started.release_branch);
  writeFileSync(join(root, 's3.mjs'), 'export const s = 99;\n');
  git(root, 'add', '--', 's3.mjs');
  git(root, 'commit', '-q', '-m', 'release changes story 3');
  const moved = git(root, 'rev-parse', 'HEAD');
  const first = run.call('sprint', 'landing-finish', '--id', '1');
  assert.deepEqual([first.ok, first.reason, first.files], [false, 'release-moved', undefined], JSON.stringify(first));
  assert.equal(git(root, 'rev-parse', 'HEAD'), moved);
  assert.equal(run.status(), 'review');
  const standing = run.ok('standing', run.call('sprint', 'standing', '--id', '1'));
  assert.equal(standing.next, 'landing-finish');
  assert.equal(run.call('sprint', 'landing-finish', '--id', '1').reason, 'release-moved');
  // the arm: the drop, then the start with the stories the drop answered
  const dropped = run.ok('drop', run.call('sprint', 'landing-drop', '--id', '1'));
  const again = run.ok('start', run.call('sprint', 'landing-start', '--id', '1', '--back', dropped.going_back.join(',')));
  assert.equal(git(root, 'rev-parse', again.landing_branch), moved);
  git(root, 'switch', again.landing_branch);
  const pick = run.call('sprint', 'landing-pick', '--id', '1');
  assert.deepEqual([pick.ok, pick.reason], [false, 'collision']);
  // the collision step's agent: replay the picks, settle the file, commit
  const picks = again.accepted.flatMap((a) => a.picks);
  assert.notEqual(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', picks[0]], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(root, 's3.mjs'), "export const s = 'settled';\n");
  git(root, 'add', '--', 's3.mjs');
  git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
  if (picks.length > 1) git(root, 'cherry-pick', '-x', ...picks.slice(1));
  run.ok('settled pick', run.call('sprint', 'landing-pick', '--id', '1', '--settled'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', again.release_branch);
  run.ok('finish', run.call('sprint', 'landing-finish', '--id', '1'));
  run.commit('docs: send sprint 1 back', '.planning/agile/');
  assert.equal(git(root, 'show', 'release/v5.0:s3.mjs'), "export const s = 'settled';");
  assert.equal(git(root, 'log', '--format=%s', 'release/v5.0').split('\n').includes('release changes story 3'), true);
  const order = readJson(join(w.dir, 'agile', 'backlog.json')).order;
  assert.deepEqual([...order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(join(w.dir, 'agile', 'stories', `ST-${n}.json`)).status), ['ready', 'ready', 'done', 'ready']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(run.status(), 'retrospective');
});

test('a finish refused release-moved for a commit that touches nothing of the landing is dropped and started again on the release tip, and the new landing lands the accepted story', (t) => {
  const w = sprintInReview(t, { tracked: true });
  const { root } = w;
  const run = landingRun(w);
  const started = run.begin('ST-1,ST-4');
  git(root, 'switch', started.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', started.release_branch);
  writeFileSync(join(root, 'other.txt'), 'the release branch moved\n');
  git(root, 'add', '--', 'other.txt');
  git(root, 'commit', '-q', '-m', 'release adds a file');
  const moved = git(root, 'rev-parse', 'HEAD');
  const first = run.call('sprint', 'landing-finish', '--id', '1');
  assert.deepEqual([first.ok, first.reason, first.files], [false, 'release-moved', undefined], JSON.stringify(first));
  assert.equal(typeof first.detail, 'string');
  const dropped = run.ok('drop', run.call('sprint', 'landing-drop', '--id', '1'));
  const again = run.ok('start', run.call('sprint', 'landing-start', '--id', '1', '--back', dropped.going_back.join(',')));
  assert.equal(git(root, 'rev-parse', again.landing_branch), moved);
  assert.equal(run.ok('standing', run.call('sprint', 'standing', '--id', '1')).landing.landing_base, moved);
  git(root, 'switch', again.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', again.release_branch);
  run.ok('finish', run.call('sprint', 'landing-finish', '--id', '1'));
  run.commit('docs: send sprint 1 back', '.planning/agile/');
  assert.deepEqual(git(root, 'ls-tree', '-r', '--name-only', 'release/v5.0').split('\n').filter((f) => /^s\d\.mjs$/.test(f)), ['s3.mjs']);
  assert.equal(git(root, 'show', 'release/v5.0:other.txt'), 'the release branch moved');
  assert.equal(run.status(), 'retrospective');
});

test("step 7's report prints a line for each held member the finish left behind, and step 2a says /cad-land stops on a held member until a later fire rules it or the sprint is sent back", () => {
  const report = flat(BACK().slice(BACK().indexOf('**The report.**')));
  assert.match(report, /When the answer's `left_behind` names members, print one line for each: those findings were about the sprint's branch, which is gone, and didn't come onto the release branch/);
  assert.ok(report.indexOf('`left_behind`') < report.indexOf("That the sprint's branch is deleted"));
  assert.match(flat(step('sprint-diff')), /until a later fire rules it \(below\) or the sprint is sent back, and `\/cad-land` stops on it until then/);
});

test("the start arm makes step 3's review call after its switch and commit and before step 7d, prints nothing from it, and keeps stories, not_done and held for step 7d and step 7", () => {
  const b = bullet('landing-start');
  assert.match(b, /Then make step 3's `sprint review --id <N>` call, which this run never made, and print nothing from it, since the user has seen the sprint\. Keep its answer's `stories`, `not_done` and each story's `held`: step 7d's ask and step 7's question for the stories read them\. On `ok:false`, print `detail` and `hint`, one line each, and end\. Then go to step 7d/);
  assert.ok(b.indexOf('git status --porcelain') < b.indexOf('`sprint review --id <N>`') && b.indexOf('`sprint review --id <N>`') < b.indexOf('step 7d'));
  assert.match(flat(SENT_BACK_ARM()), /the run shows nothing again/);
});

test('a sent-back sprint with no landing is answered landing-start with a null landing by sprint standing, and sprint review on it answers the stories and the not-done ones', (t) => {
  const w = sprintInReview(t, { tracked: true });
  const run = landingRun(w);
  run.ok('outcome', run.call('sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  run.commit('docs: review sprint 1', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const at = run.ok('standing', run.call('sprint', 'standing', '--id', '1'));
  assert.deepEqual([at.standing, at.next, at.landing], ['sent-back-not-landed', 'landing-start', null]);
  const read = run.ok('review', run.call('sprint', 'review', '--id', '1'));
  assert.deepEqual(read.stories.map((s) => s.id).sort(), ['ST-1', 'ST-2', 'ST-3', 'ST-4']);
  assert.ok(Array.isArray(read.not_done));
  assert.equal(read.stories.find((s) => s.id === 'ST-4').held !== undefined, true);
});

// --- an item the accept or the send-back renumbered is named in the report (D-32) ---

test('the accept report and the send-back report each print the items the call renumbered, old number and new, and nothing when there are none', () => {
  for (const [name, call] of [['accepted', 'merge-back'], ['send-back', 'landing-finish']]) {
    const prose = flat(step(name));
    assert.ok(prose.includes(call), `${name} makes ${call}`);
    assert.match(prose, /`renumbered` lists items/, name);
    assert.match(prose, /one line for each: `BL-<old> is now BL-<new>`, its number on the sprint's branch and its new one/, name);
    assert.match(prose, /lists none, (print )?nothing about it/i, name);
  }
});

test("a story's diff fire filed under sprint 1 is listed by the review of sprint 2 with the phase naming sprint 1's file, so the check as written finds none of sprint 2's", (t) => {
  const w = twoCommits(t);
  const r = rangeOf(w);
  const body = { voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings: [{ file: 's0.mjs', line: 1, severity: 'medium', claim: 'a claim', failure_scenario: 'a scenario' }] },
    rulings: [{ finding: 0, claim: 'a claim', failure_scenario: 'a scenario', ruling: 'survived' }] }] };
  const got = planningCall(w, 'adjudication', '--sprint', SPRINT_FILE, '--story', '.planning/agile/stories/ST-1.json', '--trigger', 'diff', '--discriminator', r.name, '--base', r.base, '--head', r.head, '--payload', payloadFile(w.dir, body));
  assert.equal(got.ok, true, JSON.stringify(got));
  // sprint 2 holds the same story, as a story sent back and rebuilt would be
  const one = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  mkdirSync(dirname(sprintFile(agileDir(w.dir), 2)), { recursive: true });
  writeFileSync(sprintFile(agileDir(w.dir), 2), `${JSON.stringify({ ...one, number: 2, stories: ['ST-1'] }, null, 2)}\n`);
  const shown = agileCli(w.dir, 'sprint', 'review', '--id', '2');
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.deepEqual(shown.stories[0].fires.map((f) => [f.trigger, f.phase]), [['diff', 'agile/sprints/1/sprint.json']]);
});
