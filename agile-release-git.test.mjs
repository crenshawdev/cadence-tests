// Zero-dep tests for agile.mjs release merge, release tag and release forward, and the gather's `unfinished`: a written release reaches main as one merge commit with one annotated tag, the release branch starts again from main, and a run stopped anywhere in between is finished without a second merge or tag.
// Run: node --test tests/agile-release-git.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, agileEnv, startedAgile } from './planning.test.mjs';
import { agileDir, epicFile, releaseRecord, releasesDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { forwardRelease, mergeRelease, tagRelease } from '../cadence-core/bin/lib/agile-release-write.mjs';

const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: agileEnv(dir) }).trim();
const record = (file, rec) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`); };
const addStory = (dir, id, o = {}) => record(storyRecord(agileDir(dir), id), { id, delivers: `delivers ${id}`, acceptance: ['it works'], files: ['src/a.mjs'], builds_on: [], epic: '', size: 'S', item: '', plan: '', result: '',
  status: 'done', range: [], no_commit: false, held: '', went_back: [], requirements: [], ...o });
const addSprint = (dir, number, stories) => record(sprintFile(agileDir(dir), number), { number, epic: '', stories, status: 'closed', review: 'accepted', branch: '', done_when: [] });
const addEpic = (dir, id, name) => record(epicFile(agileDir(dir), id), { id, name, outcome: 'o', status: 'open', requirements: [], spine_decisions: [], source: '' });

const RECORD = (v) => `.planning/agile/releases/${v}/release.json`;
const release = (dir, call, version = '1.0.0') => agileCli(dir, 'release', call, '--version', version);
const gather = (dir) => agileCli(dir, 'release', 'gather');
const rev = (dir, ref) => git(dir, 'rev-parse', ref);
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
const parents = (dir, ref) => git(dir, 'rev-list', '--parents', '-n', '1', ref).split(' ').slice(1);
/** A commit of one file on the branch HEAD is on. */
function commitFile(dir, name, text = 'x\n') {
  writeFileSync(join(dirname(dir), name), text);
  git(dir, 'add', name);
  git(dir, 'commit', '-q', '-m', `add ${name}`);
}
/** The record's commit, on the release branch HEAD is on. */
const commitRecord = (dir, version = '1.0.0') => { git(dir, 'add', RECORD(version)); git(dir, 'commit', '-q', '-m', `release ${version}`); return rev(dir, 'HEAD'); };
/** Merges, by first parent, that main holds since `from`. */
const merges = (dir, from) => Number(git(dir, 'rev-list', '--first-parent', '--merges', '--count', `${from}..main`));

/**
 * A repository on main with the release branch made, two closed sprints (ST-1 under E-02 and ST-2 on its own) and HEAD on the release branch; `docs: false` turns commit_docs off.
 * `collide` puts a different change to f1.txt on main and on the release branch.
 */
function project(t, { docs = true, collide = false } = {}) {
  const dir = startedAgile('cad-relgit-', t);
  addEpic(dir, 'E-02', 'Lending');
  if (!docs) {
    const file = join(dir, 'config.json');
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  }
  git(dir, 'init', '-q', '-b', 'main');
  commitFile(dir, 'f1.txt', 'base\n');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  if (collide) commitFile(dir, 'f1.txt', 'main side\n');
  git(dir, 'switch', '-q', 'release/5.0');
  if (collide) commitFile(dir, 'f1.txt', 'release side\n');
  // the record is the release branch's only commit past main when the records are committed; with them off the branch needs a commit of its own
  if (!docs) commitFile(dir, 'rel.txt');
  addStory(dir, 'ST-1', { epic: 'E-02', requirements: ['LEND-01'] });
  addStory(dir, 'ST-2');
  addSprint(dir, 1, ['ST-1']);
  addSprint(dir, 2, ['ST-2']);
  return dir;
}

/** `project` with the record for 1.0.0 written and committed, and HEAD switched to main. */
function written(t, o = {}) {
  const dir = project(t, o);
  const got = release(dir, 'write');
  assert.equal(got.ok, true, JSON.stringify(got));
  if (o.docs !== false) commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  return dir;
}

/** `written` and the merge made. */
function merged(t, o = {}) {
  const dir = written(t, o);
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.equal(got.ok, true, JSON.stringify(got));
  return { dir, before, commit: got.commit };
}

test('release merge makes one merge commit that names the version, with the release\'s commit as its second parent, and a second run merges nothing', (t) => {
  const dir = written(t);
  const before = rev(dir, 'main');
  const relTip = rev(dir, 'release/5.0');
  const got = release(dir, 'merge');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.merged, got.version, got.release_branch, got.main, got.commit], [true, '1.0.0', 'release/5.0', 'main', rev(dir, 'main')]);
  assert.deepEqual(parents(dir, 'main'), [before, relTip]);
  assert.match(git(dir, 'log', '-1', '--format=%s', 'main'), /1\.0\.0/);
  assert.equal(head(dir), 'main');
  git(dir, 'cat-file', '-e', `main:${RECORD('1.0.0')}`);
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
  const count = merges(dir, before);
  const again = release(dir, 'merge');
  assert.deepEqual([again.ok, again.merged, again.commit], [true, false, null], JSON.stringify(again));
  assert.match(again.detail, /nothing was merged/);
  assert.equal(merges(dir, before), count);
});

test('a commit the release branch gains after the merge is no part of it, and a second run still merges nothing', (t) => {
  const { dir, before } = merged(t);
  git(dir, 'switch', '-q', 'release/5.0');
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  const tip = rev(dir, 'main');
  const again = release(dir, 'merge');
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
  assert.equal(rev(dir, 'main'), tip);
  assert.equal(merges(dir, before), 1);
  assert.equal(existsSync(join(dirname(dir), 'later.txt')), false);
  assert.throws(() => git(dir, 'cat-file', '-e', 'main:later.txt'));
});

test('a commit added to the release branch after the record\'s commit and before any merge is left out, the record\'s commit being the second parent', (t) => {
  const dir = written(t);
  git(dir, 'switch', '-q', 'release/5.0');
  const pin = rev(dir, 'HEAD');
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(parents(dir, 'main')[1], pin);
  assert.throws(() => git(dir, 'cat-file', '-e', 'main:later.txt'));
});

test('a commit the release branch gained between the write and the record\'s commit is refused naming its file and the re-cut, and main has not moved', (t) => {
  const dir = project(t);
  assert.equal(release(dir, 'write').ok, true);
  commitFile(dir, 'sprint.txt');
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'release-changed'], JSON.stringify(got));
  assert.match(got.detail, /sprint\.txt/);
  assert.match(got.hint, /release write --version 1\.0\.0/);
  assert.equal(rev(dir, 'main'), before);
});

test('a change main took after the cut and the release branch then undid is refused naming its file and the re-cut, though the cut and the pin look alike', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  commitFile(dir, 'late.txt');
  // main takes the commit outside Cadence, then the release branch undoes it and the record is committed
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/5.0');
  git(dir, 'switch', '-q', 'release/5.0');
  git(dir, 'rm', '-q', 'late.txt');
  git(dir, 'commit', '-q', '-m', 'undo late.txt');
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'release-changed'], JSON.stringify(got));
  assert.match(got.detail, /late\.txt/);
  assert.match(got.hint, /release write --version 1\.0\.0/);
  assert.equal(rev(dir, 'main'), before);
});

test('a main commit the release branch took in after the cut is no change the record misses: the merge is made, though the pin is no later than the cut by the merge base', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  // a fix lands on main, and the release branch takes it back in before the record is committed
  git(dir, 'switch', '-q', 'main');
  commitFile(dir, 'hotfix.txt');
  git(dir, 'switch', '-q', 'release/5.0');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'take main in', 'main');
  const pin = commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(parents(dir, 'main')[1], pin);
});

test('a change both sides took after the cut and the release branch then undid is refused, though git has two merge bases and neither alone shows the undo', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  commitFile(dir, 'f.txt', '0\n');
  assert.equal(release(dir, 'write').ok, true);
  // A (nothing) and B (f.txt becomes 1) are two commits off the cut
  git(dir, 'branch', 'a');
  git(dir, 'branch', 'b');
  git(dir, 'switch', '-q', 'a');
  // A is the newer of the two, so the one merge base `git merge-base` names is A, whose f.txt is still 0
  execFileSync('git', ['-C', dirname(dir), 'commit', '-q', '--allow-empty', '-m', 'A'], { env: { ...agileEnv(dir), GIT_AUTHOR_DATE: '2099-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2099-01-01T00:00:00Z' } });
  git(dir, 'switch', '-q', 'b');
  commitFile(dir, 'f.txt', '1\n');
  // main and the release branch each take both, in their own merges: main holds the cut and f.txt is 1 there
  git(dir, 'switch', '-q', 'main');
  for (const side of ['release/5.0', 'a', 'b']) git(dir, 'merge', '-q', '--no-ff', '-m', `main takes ${side}`, side);
  git(dir, 'switch', '-q', 'release/5.0');
  for (const side of ['a', 'b']) git(dir, 'merge', '-q', '--no-ff', '-m', `release takes ${side}`, side);
  commitFile(dir, 'f.txt', '0\n');
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'release-changed'], JSON.stringify(got));
  assert.match(got.detail, /f\.txt/);
  assert.match(got.hint, /release write --version 1\.0\.0/);
  assert.equal(rev(dir, 'main'), before);
});

test('a collision the release branch settled after the cut is refused as a change the record misses, and the re-cut finishes it', (t) => {
  const dir = project(t, { collide: true });
  assert.equal(release(dir, 'write').ok, true);
  // the release branch takes main in after the cut, settling f1.txt in a way of its own
  assert.throws(() => git(dir, 'merge', '-q', '--no-ff', '-m', 'take main in', 'main'));
  commitFile(dir, 'f1.txt', 'settled\n');
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'release-changed'], JSON.stringify(got));
  assert.match(got.detail, /f1\.txt/);
  assert.equal(rev(dir, 'main'), before);
  git(dir, 'switch', '-q', 'release/5.0');
  assert.equal(release(dir, 'write').ok, true);
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  assert.deepEqual([release(dir, 'merge').ok, merges(dir, before)], [true, 1]);
});

test('with the records committed, a record that is not committed is refused naming the commit step', (t) => {
  const dir = project(t);
  assert.equal(release(dir, 'write').ok, true);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'record-uncommitted'], JSON.stringify(got));
  assert.match(got.hint, /commit step/);
  assert.equal(rev(dir, 'main'), before);
});

test('a record changed in the working tree after its commit is as uncommitted as one never committed', (t) => {
  const { dir } = merged(t);
  const file = releaseRecord(agileDir(dir), '1.0.0');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'record-uncommitted'], JSON.stringify(got));
});

test('main fast-forwarded to the release\'s commit outside Cadence is merged already, the gather says tag next, and the tag names the release\'s commit', (t) => {
  const dir = written(t);
  const pin = rev(dir, 'release/5.0');
  git(dir, 'merge', '-q', '--ff-only', 'release/5.0');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.merged], [true, false], JSON.stringify(got));
  assert.equal(gather(dir).unfinished.next, 'tag');
  const tag = release(dir, 'tag');
  assert.deepEqual([tag.ok, tag.made, tag.commit], [true, true, pin], JSON.stringify(tag));
  assert.equal(git(dir, 'rev-parse', '1.0.0^{commit}'), pin);
});

test('HEAD on the release branch, a version with no record and a collision are each refused, with main and the working tree as they were', (t) => {
  const dir = written(t);
  const before = rev(dir, 'main');
  git(dir, 'switch', '-q', 'release/5.0');
  const wrong = release(dir, 'merge');
  assert.deepEqual([wrong.ok, wrong.reason], [false, 'wrong-branch'], JSON.stringify(wrong));
  assert.match(wrong.detail, /main/);
  assert.match(wrong.hint, /git switch --no-overwrite-ignore main/);
  git(dir, 'switch', '-q', 'main');
  const none = release(dir, 'merge', '2.0.0');
  assert.deepEqual([none.ok, none.reason], [false, 'no-release'], JSON.stringify(none));
  assert.match(none.detail, /2\.0\.0/);
  assert.equal(rev(dir, 'main'), before);

  const clash = written(t, { collide: true });
  const was = rev(clash, 'main');
  const got = release(clash, 'merge');
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'collision', ['f1.txt']], JSON.stringify(got));
  assert.equal(git(clash, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(rev(clash, 'main'), was);
});

test('with commit_docs off the record stays in the working tree and the merge is made from its cut_at', (t) => {
  const dir = written(t, { docs: false });
  const cut = JSON.parse(readFileSync(releaseRecord(agileDir(dir), '1.0.0'), 'utf8')).cut_at;
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(parents(dir, 'main')[1], cut);
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
});

test('release tag makes an annotated tag on the release\'s merge commit with the notes as its message, and a second run makes none', (t) => {
  const { dir, commit } = merged(t);
  const got = release(dir, 'tag');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.made, got.commit], [true, commit]);
  assert.equal(git(dir, 'cat-file', '-t', '1.0.0'), 'tag');
  assert.equal(git(dir, 'rev-parse', '1.0.0^{commit}'), rev(dir, 'main'));
  const notes = agileCli(dir, 'release', 'notes', '--version', '1.0.0').text;
  assert.ok(notes.startsWith('Release 1.0.0'));
  assert.equal(git(dir, 'tag', '-l', '--format=%(contents)', '1.0.0').trimEnd(), notes.trimEnd());
  const object = rev(dir, '1.0.0');
  const again = release(dir, 'tag');
  assert.deepEqual([again.ok, again.made, again.commit], [true, false, commit], JSON.stringify(again));
  assert.equal(rev(dir, '1.0.0'), object);
  assert.equal(head(dir), 'main');
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
});

test('the tag names the release\'s merge commit whatever lands on main or on the release branch between the merge and the tag', (t) => {
  const { dir, commit } = merged(t);
  commitFile(dir, 'on-main.txt');
  git(dir, 'switch', '-q', 'release/5.0');
  commitFile(dir, 'on-release.txt');
  git(dir, 'switch', '-q', 'main');
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.made, got.commit], [true, true, commit], JSON.stringify(got));
  assert.equal(git(dir, 'rev-parse', '1.0.0^{commit}'), commit);
  assert.notEqual(commit, rev(dir, 'main'));
});

test('before any merge release tag is refused naming release merge, and no tag is made', (t) => {
  const dir = written(t);
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'not-merged'], JSON.stringify(got));
  assert.match(got.hint, /release merge --version 1\.0\.0/);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('a tag that is the version\'s name and not the release\'s is refused by tag and forward naming both commits and git tag -d, and the gather names it', (t) => {
  const { dir, before, commit } = merged(t);
  git(dir, 'tag', '1.0.0', before);
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'stray-tag'], JSON.stringify(got));
  assert.ok(got.detail.includes(before) && got.detail.includes(commit), got.detail);
  assert.match(got.hint, /git tag -d '1\.0\.0'/);
  const next = gather(dir).unfinished;
  assert.deepEqual([next.version, next.next, next.stray], ['1.0.0', 'tag', { kind: 'lightweight', commit: before }]);
  const fwd = release(dir, 'forward');
  assert.deepEqual([fwd.ok, fwd.reason], [false, 'stray-tag'], JSON.stringify(fwd));
  assert.equal(rev(dir, '1.0.0'), before);
  git(dir, 'tag', '-d', '1.0.0');
  const made = release(dir, 'tag');
  assert.deepEqual([made.ok, made.made, made.commit], [true, true, commit], JSON.stringify(made));
  assert.equal(git(dir, 'cat-file', '-t', '1.0.0'), 'tag');
});

test('release forward moves the release branch to the tagged commit, keeps its name, checks nothing out and a second run moves nothing', (t) => {
  const { dir, commit } = merged(t);
  assert.equal(release(dir, 'tag').ok, true);
  const got = release(dir, 'forward');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.moved, got.commit], [true, commit]);
  assert.equal(rev(dir, 'release/5.0'), rev(dir, '1.0.0^{commit}'));
  assert.equal(head(dir), 'main');
  const again = release(dir, 'forward');
  assert.deepEqual([again.ok, again.moved], [true, false], JSON.stringify(again));
  assert.equal(agileCli(dir, 'release-branch').created, false);
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
});

test('release forward is refused when the tag is not made, when HEAD is on the release branch, and for a release branch with a commit main lacks, which pull-in settles', (t) => {
  const { dir } = merged(t);
  const early = release(dir, 'forward');
  assert.deepEqual([early.ok, early.reason], [false, 'not-tagged'], JSON.stringify(early));
  assert.match(early.hint, /release tag/);
  assert.equal(release(dir, 'tag').ok, true);
  git(dir, 'switch', '-q', 'release/5.0');
  const on = release(dir, 'forward');
  assert.deepEqual([on.ok, on.reason], [false, 'wrong-branch'], JSON.stringify(on));
  assert.match(on.hint, /git switch --no-overwrite-ignore main/);
  commitFile(dir, 'later.txt');
  const moved = rev(dir, 'release/5.0');
  git(dir, 'switch', '-q', 'main');
  const diverged = release(dir, 'forward');
  assert.deepEqual([diverged.ok, diverged.reason], [false, 'release-diverged'], JSON.stringify(diverged));
  assert.match(diverged.hint, /pull-in/);
  assert.equal(rev(dir, 'release/5.0'), moved);
});

test('the gather names the release at each state the three calls leave, and the calls left run to the end with one merge and one tag', (t) => {
  const dir = project(t);
  const base = rev(dir, 'main');
  assert.equal(gather(dir).unfinished, null);
  assert.equal(release(dir, 'write').ok, true);
  commitRecord(dir);
  assert.deepEqual(gather(dir).unfinished, { version: '1.0.0', next: 'merge', main: 'main', stories: 2 });
  // a second release is refused while this one is unfinished, and makes no folder
  addStory(dir, 'ST-3');
  addSprint(dir, 3, ['ST-3']);
  const second = release(dir, 'write', '1.1.0');
  assert.deepEqual([second.ok, second.reason], [false, 'release-unfinished'], JSON.stringify(second));
  assert.ok(second.detail.includes('1.0.0'), second.detail);
  assert.match(second.hint, /release merge --version 1\.0\.0/);
  assert.equal(existsSync(join(releasesDir(agileDir(dir)), '1.1.0')), false);

  git(dir, 'switch', '-q', 'main');
  assert.equal(release(dir, 'merge').ok, true);
  // the release stopped after the merge and before the tag
  assert.equal(gather(dir).unfinished.next, 'tag');
  // main holds the release's commit, so a re-cut is refused like any other write
  const late = release(dir, 'write');
  assert.deepEqual([late.ok, late.reason], [false, 'version-taken'], JSON.stringify(late));
  assert.equal(release(dir, 'merge').merged, false);
  assert.equal(release(dir, 'tag').ok, true);
  assert.equal(gather(dir).unfinished.next, 'forward');
  assert.equal(release(dir, 'forward').ok, true);
  assert.equal(gather(dir).unfinished, null);
  assert.equal(merges(dir, base), 1);
  assert.equal(git(dir, 'tag', '-l'), '1.0.0');
});

test('a release branch that moved after the merge changes nothing: the gather says tag, no second merge is made, and forward is refused until pull-in', (t) => {
  const { dir, before } = merged(t);
  git(dir, 'switch', '-q', 'release/5.0');
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  assert.equal(gather(dir).unfinished.next, 'tag');
  assert.equal(release(dir, 'merge').merged, false);
  assert.equal(release(dir, 'tag').ok, true);
  const fwd = release(dir, 'forward');
  assert.deepEqual([fwd.ok, fwd.reason], [false, 'release-diverged'], JSON.stringify(fwd));
  assert.match(fwd.hint, /pull-in/);
  assert.equal(merges(dir, before), 1);
  assert.equal(git(dir, 'tag', '-l'), '1.0.0');
  assert.equal(gather(dir).unfinished.next, 'forward');
  git(dir, 'switch', '-q', 'release/5.0');
  const pulled = agileCli(dir, 'pull-in');
  assert.equal(pulled.ok, true, JSON.stringify(pulled));
  assert.equal(gather(dir).unfinished, null);
});

test('a record trapped by a branch that moved before its commit is re-cut in place, lists the later sprint too, and finishes with one merge', (t) => {
  const dir = project(t);
  const base = rev(dir, 'main');
  assert.equal(release(dir, 'write').ok, true);
  // a sprint merged into the release branch between the write and the record's commit
  commitFile(dir, 'sprint3.txt');
  addStory(dir, 'ST-3');
  addSprint(dir, 3, ['ST-3']);
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  assert.equal(release(dir, 'merge').reason, 'release-changed');
  git(dir, 'switch', '-q', 'release/5.0');
  const cut = rev(dir, 'HEAD');
  const recut = release(dir, 'write');
  assert.equal(recut.ok, true, JSON.stringify(recut));
  assert.equal(recut.record.cut_at, cut);
  assert.deepEqual(recut.record.epics.flatMap((e) => e.stories.map((s) => s.id)), ['ST-1', 'ST-2', 'ST-3']);
  assert.deepEqual(gather(dir).unfinished, { version: '1.0.0', next: 'merge', main: 'main', stories: 3 });
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  for (const call of ['merge', 'tag', 'forward']) assert.equal(release(dir, call).ok, true, call);
  assert.equal(merges(dir, base), 1);
  git(dir, 'switch', '-q', 'release/5.0');
  const after = release(dir, 'write');
  assert.deepEqual([after.ok, after.reason], [false, 'version-taken'], JSON.stringify(after));
});

test('a clone that never fetched the tag still reads the release as merged: the gather says tag and the merge makes none', (t) => {
  const { dir, before } = merged(t);
  assert.equal(release(dir, 'tag').ok, true);
  git(dir, 'tag', '-d', '1.0.0');
  assert.equal(gather(dir).unfinished.next, 'tag');
  const again = release(dir, 'merge');
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
  assert.equal(merges(dir, before), 1);
});

test('a record committed on main by mistake is no release commit: merge, tag and forward refuse it by name and change nothing', (t) => {
  const dir = project(t);
  // a sprint's work is on the release branch, so the cut is a commit main doesn't hold
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  git(dir, 'switch', '-q', 'main');
  commitRecord(dir);
  const before = rev(dir, 'main');
  for (const call of ['merge', 'tag', 'forward']) {
    const got = release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'record-misplaced'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /release\/5\.0/);
  }
  assert.equal(rev(dir, 'main'), before);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('a record committed on main after main took the cut through a merge outside Cadence is no release commit either: merge, tag and forward refuse it by name', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  // main holds the cut before the record is committed, so the commit on main holds it too
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/5.0');
  commitRecord(dir);
  const before = rev(dir, 'main');
  for (const call of ['merge', 'tag', 'forward']) {
    const got = release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'record-misplaced'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /release\/5\.0/);
  }
  assert.equal(rev(dir, 'main'), before);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('with no release branch a record committed on main alone is no release commit for tag, whose refusal names the branch and makes no tag; the gather still answers', (t) => {
  const dir = project(t);
  assert.equal(release(dir, 'write').ok, true);
  // main holds the cut, so a record committed there holds it too, and with the branch gone nothing can say it was made elsewhere
  git(dir, 'switch', '-q', 'main');
  commitRecord(dir);
  git(dir, 'branch', '-D', 'release/5.0');
  const before = rev(dir, 'main');
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'no-release-branch'], JSON.stringify(got));
  assert.equal(git(dir, 'tag', '-l'), '');
  assert.equal(rev(dir, 'main'), before);
  assert.equal(gather(dir).ok, true);
});

/** A release call's git with every answer fixed, recording what each asks about. */
function stubGit(over = {}) {
  const asked = [];
  const tip = 'b'.repeat(40);
  const g = {
    branch: 'release/5.0', main: 'main', commitDocs: false, current: () => 'main', tip: () => ({ ok: true, sha: 'c'.repeat(40) }),
    pin: (_v, cutAt) => ({ ok: true, sha: cutAt }), accept: (_v, _c, sha) => ({ ok: true, sha }), recordText: () => ({ ok: true, text: null }),
    mainTip: () => { asked.push('mainTip'); return { ok: true, sha: tip }; },
    standing: (_v, _p, at) => { asked.push(['standing', at]); return { ok: true, merged: false, merge: null, tag: { kind: 'none', commit: null }, own: false }; },
    contains: () => ({ ok: true, held: true }),
    outside: (at) => { asked.push(['outside', at]); return { ok: true, paths: [] }; },
    merge: (_sha, _v, at) => { asked.push(['merge', at]); return { ok: true, merged: true, commit: 'd'.repeat(40) }; },
    makeTag: () => ({ ok: true }), move: () => ({ ok: true }), ...over,
  };
  return { g, asked, tip };
}

/** A project's agile folder holding the record for 1.0.0, cut at 'a' * 40. */
function cutAt(t) {
  const dir = startedAgile('cad-relgit-', t);
  record(releaseRecord(agileDir(dir), '1.0.0'), { version: '1.0.0', title: 'Release 1.0.0', cut_at: 'a'.repeat(40), epics: [] });
  return agileDir(dir);
}

test('the merge reads main once: where the release stands, what the merge would apply and the merge itself are all asked of that one commit', (t) => {
  const { g, asked, tip } = stubGit();
  const got = mergeRelease(cutAt(t), '1.0.0', g);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(asked, ['mainTip', ['standing', tip], ['outside', tip], ['merge', tip]]);
});

test('the commit a lookup found is the one judged, never a second lookup: a pin the release branch does not hold is refused by tag whatever a later lookup would answer', (t) => {
  const copy = JSON.stringify({ version: '1.0.0', title: 'Release 1.0.0', cut_at: 'a'.repeat(40), epics: [] });
  const looked = [];
  const { g } = stubGit({
    commitDocs: true,
    // the first lookup finds X, a later one would find Y: only the judging of X can refuse
    pin: () => { looked.push('pin'); return { ok: true, sha: (looked.length === 1 ? 'x' : 'y').repeat(40) }; },
    recordText: () => ({ ok: true, text: copy }),
    accept: (_v, _c, sha) => (sha === 'x'.repeat(40) ? { ok: false, reason: 'record-misplaced', detail: 'not on the release branch', hint: 'h' } : { ok: true, sha }),
  });
  // no working record, so the copy the found commit holds is the only one
  const got = tagRelease(agileDir(startedAgile('cad-relgit-', t)), '1.0.0', g);
  assert.deepEqual([got.ok, got.reason, looked.length], [false, 'record-misplaced', 1], JSON.stringify(got));
});

test('main holding the release through a merge made outside Cadence is refused the same way by merge, tag, forward and the gather, and a tag made by hand finishes it', (t) => {
  const dir = written(t);
  git(dir, 'switch', '-q', 'release/5.0');
  const pin = rev(dir, 'HEAD');
  // the branch gained a commit past the record's, and main took all of it with a merge of its own
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/5.0');
  const outside = rev(dir, 'main');
  assert.notEqual(parents(dir, 'main')[1], pin);
  for (const call of ['merge', 'tag', 'forward', 'gather']) {
    const got = call === 'gather' ? gather(dir) : release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'merged-outside'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /outside Cadence|by hand/);
  }
  assert.equal(git(dir, 'tag', '-l'), '');
  git(dir, 'tag', '-a', '-m', 'by hand', '1.0.0', outside);
  assert.deepEqual(gather(dir).unfinished.next, 'forward');
  const tagged = release(dir, 'tag');
  assert.deepEqual([tagged.ok, tagged.made, tagged.commit], [true, false, outside], JSON.stringify(tagged));
  assert.equal(release(dir, 'merge').merged, false);
  assert.equal(release(dir, 'forward').moved, true);
  assert.equal(gather(dir).unfinished, null);
});

test('a record the release branch edited and then restored after the merge leaves the pin where it was: no second merge is made for the version', (t) => {
  const { dir, before } = merged(t);
  const file = join(dirname(dir), RECORD('1.0.0'));
  const text = readFileSync(file, 'utf8');
  git(dir, 'switch', '-q', 'release/5.0');
  writeFileSync(file, text.replace('Release 1.0.0', 'Release 1.0.0 edited'));
  git(dir, 'commit', '-q', '-am', 'edit the record');
  writeFileSync(file, text);
  git(dir, 'commit', '-q', '-am', 'restore the record');
  git(dir, 'switch', '-q', 'main');
  const tip = rev(dir, 'main');
  const again = release(dir, 'merge');
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
  assert.equal(rev(dir, 'main'), tip);
  assert.equal(merges(dir, before), 1);
  assert.equal(release(dir, 'tag').commit, tip);
});

test('release tag renders the notes from the committed record: a working copy edited since is refused and no tag is made, whatever the copy says', (t) => {
  const { dir } = merged(t);
  const file = releaseRecord(agileDir(dir), '1.0.0');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Release 1.0.0', 'Release 1.0.0 edited'));
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'record-uncommitted'], JSON.stringify(got));
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('an annotated tag by hand on the release\'s own commit is no release tag when main took a later commit of the branch: it is not on main\'s first-parent line', (t) => {
  const dir = written(t);
  git(dir, 'switch', '-q', 'release/5.0');
  const pin = rev(dir, 'HEAD');
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/5.0');
  git(dir, 'tag', '-a', '-m', 'by hand', '1.0.0', pin);
  for (const call of ['tag', 'forward', 'gather']) {
    const got = call === 'gather' ? gather(dir) : release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'merged-outside'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /first-parent/);
  }
  assert.equal(git(dir, 'tag', '-l'), '1.0.0');
  assert.equal(rev(dir, '1.0.0^{commit}'), pin);
});

test('a project that is not in a repository has no unfinished release to find, and the gather still answers', (t) => {
  const dir = startedAgile('cad-relgit-', t);
  record(releaseRecord(agileDir(dir), '1.0.0'), { version: '1.0.0', title: 'Release 1.0.0', cut_at: 'a'.repeat(40), epics: [] });
  const got = gather(dir);
  assert.deepEqual([got.ok, got.unfinished], [true, null], JSON.stringify(got));
});

// --- the calls' refusals and failed git reads: each answers with what it found and does nothing after it ---

const failed = (reason) => () => ({ ok: false, reason, detail: `${reason}: git said no`, hint: 'try again' });
const sha = (c) => c.repeat(40);
/** Main holds the release's merge commit, and the version is no tag yet. */
const mergedNoTag = () => ({ ok: true, merged: true, merge: sha('e'), tag: { kind: 'none', commit: null }, own: false });
/** The release's own annotated tag is made, on its merge commit. */
const taggedOwn = () => ({ ok: true, merged: true, merge: sha('e'), tag: { kind: 'annotated', commit: sha('e') }, own: true });

test('merge, tag and forward refuse a version git takes as no tag, naming it, before they ask git anything', (t) => {
  const agile = cutAt(t);
  const silent = new Proxy({}, { get: () => () => { throw new Error('asked git'); } });
  for (const [call, run] of [['merge', mergeRelease], ['tag', tagRelease], ['forward', forwardRelease]]) {
    const got = run(agile, '1..0', silent);
    assert.deepEqual([got.ok, got.reason], [false, 'bad-version'], call);
    assert.ok(got.detail.includes('1..0'), got.detail);
  }
});

test('a git read that fails refuses the merge with that failure, and no merge is made after it', (t) => {
  const agile = cutAt(t);
  const reads = { tip: {}, mainTip: {}, standing: {}, outside: {}, merge: {}, recordText: { commitDocs: true } };
  for (const [read, extra] of Object.entries(reads)) {
    const { g, asked } = stubGit({ ...extra, [read]: failed(`no-${read}`) });
    const got = mergeRelease(agile, '1.0.0', g);
    assert.deepEqual([got.ok, got.reason, got.hint], [false, `no-${read}`, 'try again'], read);
    if (read !== 'merge') assert.equal(asked.some((a) => a[0] === 'merge'), false, `${read}: merged after it failed`);
  }
});

test('the merge is refused with no main named, with no release branch, with HEAD on no branch and when the version is a tag main does not hold, and merges nothing', (t) => {
  const agile = cutAt(t);
  const refuse = (over) => {
    const { g, asked } = stubGit(over);
    const got = mergeRelease(agile, '1.0.0', g);
    assert.equal(asked.some((a) => a[0] === 'merge'), false, JSON.stringify(got));
    return got;
  };
  const noMain = refuse({ main: undefined });
  assert.deepEqual([noMain.ok, noMain.reason], [false, 'no-main']);
  assert.match(noMain.hint, /git\.protected_branches/);
  const noBranch = refuse({ tip: () => ({ ok: true, sha: null }) });
  assert.deepEqual([noBranch.ok, noBranch.reason], [false, 'no-release-branch']);
  assert.match(noBranch.hint, /release-branch/);
  const detached = refuse({ current: () => '' });
  assert.deepEqual([detached.ok, detached.reason], [false, 'wrong-branch']);
  assert.match(detached.detail, /HEAD is on no branch/);
  const taken = refuse({ standing: () => ({ ok: true, merged: false, merge: null, tag: { kind: 'lightweight', commit: sha('f') }, own: false }) });
  assert.deepEqual([taken.ok, taken.reason], [false, 'version-taken']);
  assert.match(taken.hint, /git tag -d '1\.0\.0'/);
});

test('a record in the working tree that does not read valid is refused by merge, tag and forward naming the file, and nothing is merged, tagged or moved', (t) => {
  const agile = cutAt(t);
  const file = releaseRecord(agile, '1.0.0');
  writeFileSync(file, 'not json');
  for (const [call, run] of [['merge', mergeRelease], ['tag', tagRelease], ['forward', forwardRelease]]) {
    const { g, asked } = stubGit({ makeTag: () => { asked.push('tag'); return { ok: true }; }, move: () => { asked.push('move'); return { ok: true }; } });
    const got = run(agile, '1.0.0', g);
    assert.deepEqual([got.ok, got.reason], [false, 'invalid-record'], call);
    assert.ok(got.detail.includes(file), got.detail);
    assert.deepEqual(asked, [], `${call} went on to ask or act`);
  }
});

test('a git read that fails refuses the tag with that failure, and no tag is made after it', (t) => {
  const agile = cutAt(t);
  const made = [];
  const over = { standing: mergedNoTag, makeTag: (...args) => { made.push(args); return { ok: true }; } };
  const cases = { tip: {}, recordText: { commitDocs: true }, makeTag: {} };
  for (const [read, extra] of Object.entries(cases)) {
    const { g } = stubGit({ ...over, ...extra, [read]: failed(`no-${read}`) });
    const got = tagRelease(agile, '1.0.0', g);
    assert.deepEqual([got.ok, got.reason], [false, `no-${read}`], read);
    assert.equal(made.length, 0, `${read}: a tag was made`);
  }
  const { g } = stubGit(over);
  const got = tagRelease(agile, '1.0.0', g);
  assert.deepEqual([got.ok, got.made], [true, true], JSON.stringify(got));
  assert.deepEqual([made.length, made[0][0], made[0][1], made[0][2]], [1, '1.0.0', sha('e'), 'Release 1.0.0\n']);
});

test('a git read that fails refuses the forward with that failure and moves nothing, and a release branch that cannot be found or is not a fast-forward is refused naming the call that settles it', (t) => {
  const agile = cutAt(t);
  const moved = [];
  const over = { standing: taggedOwn, contains: () => ({ ok: true, held: false }), move: (...args) => { moved.push(args); return { ok: true }; } };
  // the release branch is at 'c', the tagged commit is 'e': the first containment asks whether 'c' holds 'e', the second whether 'e' holds 'c'
  const cases = {
    tip: { tip: failed('no-tip') },
    'the first containment': { contains: failed('no-contains') },
    'the second containment': { contains: (tip) => (tip === sha('c') ? { ok: true, held: false } : failed('no-contains')()) },
    move: { contains: (tip) => ({ ok: true, held: tip === sha('e') }), move: failed('no-move') },
  };
  for (const [read, extra] of Object.entries(cases)) {
    const got = forwardRelease(agile, '1.0.0', stubGit({ ...over, ...extra }).g);
    assert.deepEqual([got.ok, got.reason, got.hint], [false, read === 'tip' ? 'no-tip' : read === 'move' ? 'no-move' : 'no-contains', 'try again'], read);
  }
  assert.equal(moved.length, 0);
  const bare = forwardRelease(agile, '1.0.0', stubGit({ ...over, tip: () => ({ ok: true, sha: null }) }).g);
  assert.deepEqual([bare.ok, bare.reason], [false, 'no-release-branch'], JSON.stringify(bare));
  // no main named: the hints fall back to main, the branch the release was cut from
  const onIt = forwardRelease(agile, '1.0.0', stubGit({ ...over, main: undefined, current: () => 'release/5.0' }).g);
  assert.deepEqual([onIt.ok, onIt.reason], [false, 'wrong-branch']);
  assert.match(onIt.hint, /git switch --no-overwrite-ignore main,/);
  const diverged = forwardRelease(agile, '1.0.0', stubGit({ ...over, main: undefined }).g);
  assert.deepEqual([diverged.ok, diverged.reason], [false, 'release-diverged'], JSON.stringify(diverged));
  assert.match(diverged.hint, /merges main into it/);
  assert.equal(moved.length, 0);
});

test('a name with a tag under it is refused by forward as no tag of the release, naming that main does not hold the release yet, and the tag is left', (t) => {
  const dir = written(t);
  git(dir, 'tag', '1.0.0/rc1');
  const got = release(dir, 'forward');
  assert.deepEqual([got.ok, got.reason], [false, 'stray-tag'], JSON.stringify(got));
  assert.match(got.detail, /a name with a tag under it/);
  assert.match(got.detail, /main doesn't hold the release's commit yet/);
  assert.equal(git(dir, 'tag', '-l'), '1.0.0/rc1');
});
