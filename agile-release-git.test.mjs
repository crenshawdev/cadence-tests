// Zero-dep tests for agile.mjs release merge, release tag and release forward, and the gather's `unfinished`: a written release reaches main as one merge commit with one annotated tag, the release branch starts again from main, and a run stopped anywhere in between is finished without a second merge or tag.
// Run: node --test tests/agile-release-git.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, agileEnv, startedAgile } from './planning.test.mjs';
import { agileDir, epicFile, releaseRecord, releasesDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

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
