// Zero-dep tests for agile.mjs release merge, release tag and release close, and the gather's `unfinished`: a written release reaches main as one merge commit with one annotated tag, its branch is deleted and never reused, and a run stopped anywhere in between is finished without a second merge or tag.
// Run: node --test tests/agile-release-git.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, agileEnv, nameRelease, startedAgile } from './planning.test.mjs';
import { agileDir, epicFile, releaseRecord, releasesDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { closeRelease, mergeRelease, tagRelease } from '../cadence-core/bin/lib/agile-release-write.mjs';

const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: agileEnv(dir) }).trim();
const record = (file, rec) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`); };
const addStory = (dir, id, o = {}) => record(storyRecord(agileDir(dir), id), { id, delivers: `delivers ${id}`, acceptance: ['it works'], files: ['src/a.mjs'], builds_on: [], epic: '', size: 'S', item: '', plan: '', result: '',
  status: 'done', range: [], no_commit: false, held: '', went_back: [], requirements: [], ...o });
const addSprint = (dir, number, stories) => record(sprintFile(agileDir(dir), number), { number, epic: '', stories, status: 'closed', review: 'accepted', branch: '', done_when: [] });
const addEpic = (dir, id, name) => record(epicFile(agileDir(dir), id), { id, name, outcome: 'o', status: 'open', requirements: [], spine_decisions: [], source: '' });

const RECORD = (v) => `.planning/agile/releases/${v}/release.json`;
const release = (dir, call, version = 'v1.0.0') => agileCli(dir, 'release', call, '--version', version);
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
const commitRecord = (dir, version = 'v1.0.0') => { git(dir, 'add', RECORD(version)); git(dir, 'commit', '-q', '-m', `release ${version}`); return rev(dir, 'HEAD'); };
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
  nameRelease(dir, 'release/v1.0.0');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  if (collide) commitFile(dir, 'f1.txt', 'main side\n');
  git(dir, 'switch', '-q', 'release/v1.0.0');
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
  const relTip = rev(dir, 'release/v1.0.0');
  const got = release(dir, 'merge');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.merged, got.version, got.release_branch, got.main, got.commit], [true, 'v1.0.0', 'release/v1.0.0', 'main', rev(dir, 'main')]);
  assert.deepEqual(parents(dir, 'main'), [before, relTip]);
  assert.match(git(dir, 'log', '-1', '--format=%s', 'main'), /1\.0\.0/);
  assert.equal(head(dir), 'main');
  git(dir, 'cat-file', '-e', `main:${RECORD('v1.0.0')}`);
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
  const count = merges(dir, before);
  const again = release(dir, 'merge');
  assert.deepEqual([again.ok, again.merged, again.commit], [true, false, null], JSON.stringify(again));
  assert.match(again.detail, /nothing was merged/);
  assert.equal(merges(dir, before), count);
});

test('a commit the release branch gains after the merge is no part of it, and a second run still merges nothing', (t) => {
  const { dir, before } = merged(t);
  git(dir, 'switch', '-q', 'release/v1.0.0');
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
  git(dir, 'switch', '-q', 'release/v1.0.0');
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
  assert.match(got.hint, /release write --version v1\.0\.0/);
  assert.deepEqual(got.files, ['sprint.txt']);
  assert.deepEqual(release(dir, 'merge'), got);
  assert.equal(rev(dir, 'main'), before);
});

test('a change main took after the cut and the release branch then undid is refused naming its file and the re-cut, though the cut and the pin look alike', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  commitFile(dir, 'late.txt');
  // main takes the commit outside Cadence, then the release branch undoes it and the record is committed
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/v1.0.0');
  git(dir, 'switch', '-q', 'release/v1.0.0');
  git(dir, 'rm', '-q', 'late.txt');
  git(dir, 'commit', '-q', '-m', 'undo late.txt');
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'release-changed'], JSON.stringify(got));
  assert.match(got.detail, /late\.txt/);
  assert.match(got.hint, /release write --version v1\.0\.0/);
  assert.equal(rev(dir, 'main'), before);
});

test('a main commit the release branch took in after the cut is no change the record misses: the merge is made, though the pin is no later than the cut by the merge base', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  // a fix lands on main, and the release branch takes it back in before the record is committed
  git(dir, 'switch', '-q', 'main');
  commitFile(dir, 'hotfix.txt');
  git(dir, 'switch', '-q', 'release/v1.0.0');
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
  for (const side of ['release/v1.0.0', 'a', 'b']) git(dir, 'merge', '-q', '--no-ff', '-m', `main takes ${side}`, side);
  git(dir, 'switch', '-q', 'release/v1.0.0');
  for (const side of ['a', 'b']) git(dir, 'merge', '-q', '--no-ff', '-m', `release takes ${side}`, side);
  commitFile(dir, 'f.txt', '0\n');
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  const before = rev(dir, 'main');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'release-changed'], JSON.stringify(got));
  assert.match(got.detail, /f\.txt/);
  assert.match(got.hint, /release write --version v1\.0\.0/);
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
  git(dir, 'switch', '-q', 'release/v1.0.0');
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
  const file = releaseRecord(agileDir(dir), 'v1.0.0');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.reason], [false, 'record-uncommitted'], JSON.stringify(got));
});

test('main fast-forwarded to the release\'s commit outside Cadence is merged already, the gather says tag next, and the tag names the release\'s commit', (t) => {
  const dir = written(t);
  const pin = rev(dir, 'release/v1.0.0');
  git(dir, 'merge', '-q', '--ff-only', 'release/v1.0.0');
  const got = release(dir, 'merge');
  assert.deepEqual([got.ok, got.merged], [true, false], JSON.stringify(got));
  assert.equal(gather(dir).unfinished.next, 'tag');
  const tag = release(dir, 'tag');
  assert.deepEqual([tag.ok, tag.made, tag.commit], [true, true, pin], JSON.stringify(tag));
  assert.equal(git(dir, 'rev-parse', 'v1.0.0^{commit}'), pin);
});

test('HEAD on the release branch, a version not the branch\'s, a version with no record and a collision are each refused, with main and the working tree as they were', (t) => {
  const dir = written(t);
  const before = rev(dir, 'main');
  git(dir, 'switch', '-q', 'release/v1.0.0');
  const wrong = release(dir, 'merge');
  assert.deepEqual([wrong.ok, wrong.reason], [false, 'wrong-branch'], JSON.stringify(wrong));
  assert.match(wrong.detail, /main/);
  assert.match(wrong.hint, /git switch --no-overwrite-ignore main/);
  git(dir, 'switch', '-q', 'main');
  const other = release(dir, 'merge', 'v2.0.0');
  assert.deepEqual([other.ok, other.reason], [false, 'not-the-branch-version'], JSON.stringify(other));
  assert.match(other.hint, /--version v1\.0\.0/);
  assert.equal(rev(dir, 'main'), before);
  const bare = project(t);
  git(bare, 'switch', '-q', 'main');
  const none = release(bare, 'merge');
  assert.deepEqual([none.ok, none.reason], [false, 'no-release'], JSON.stringify(none));
  assert.match(none.detail, /v1\.0\.0/);

  const clash = written(t, { collide: true });
  const was = rev(clash, 'main');
  const got = release(clash, 'merge');
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'collision', ['f1.txt']], JSON.stringify(got));
  assert.equal(git(clash, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(rev(clash, 'main'), was);
});

test('with commit_docs off the record stays in the working tree and the merge is made from its cut_at', (t) => {
  const dir = written(t, { docs: false });
  const cut = JSON.parse(readFileSync(releaseRecord(agileDir(dir), 'v1.0.0'), 'utf8')).cut_at;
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
  assert.equal(git(dir, 'cat-file', '-t', 'v1.0.0'), 'tag');
  assert.equal(git(dir, 'rev-parse', 'v1.0.0^{commit}'), rev(dir, 'main'));
  const notes = agileCli(dir, 'release', 'notes', '--version', 'v1.0.0').text;
  assert.ok(notes.startsWith('Release v1.0.0'));
  assert.equal(git(dir, 'tag', '-l', '--format=%(contents)', 'v1.0.0').trimEnd(), notes.trimEnd());
  const object = rev(dir, 'v1.0.0');
  const again = release(dir, 'tag');
  assert.deepEqual([again.ok, again.made, again.commit], [true, false, commit], JSON.stringify(again));
  assert.equal(rev(dir, 'v1.0.0'), object);
  assert.equal(head(dir), 'main');
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
});

test('the tag names the release\'s merge commit whatever lands on main or on the release branch between the merge and the tag', (t) => {
  const { dir, commit } = merged(t);
  commitFile(dir, 'on-main.txt');
  git(dir, 'switch', '-q', 'release/v1.0.0');
  commitFile(dir, 'on-release.txt');
  git(dir, 'switch', '-q', 'main');
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.made, got.commit], [true, true, commit], JSON.stringify(got));
  assert.equal(git(dir, 'rev-parse', 'v1.0.0^{commit}'), commit);
  assert.notEqual(commit, rev(dir, 'main'));
});

test('before any merge release tag is refused naming release merge, and no tag is made', (t) => {
  const dir = written(t);
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'not-merged'], JSON.stringify(got));
  assert.match(got.hint, /release merge --version v1\.0\.0/);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('a tag that is the version\'s name and not the release\'s is refused by tag and close naming both commits and git tag -d, and the gather names it', (t) => {
  const { dir, before, commit } = merged(t);
  git(dir, 'tag', 'v1.0.0', before);
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'stray-tag'], JSON.stringify(got));
  assert.ok(got.detail.includes(before) && got.detail.includes(commit), got.detail);
  assert.match(got.hint, /git tag -d 'v1\.0\.0'/);
  const next = gather(dir).unfinished;
  assert.deepEqual([next.version, next.next, next.stray], ['v1.0.0', 'tag', { kind: 'lightweight', commit: before }]);
  const closed = release(dir, 'close');
  assert.deepEqual([closed.ok, closed.reason], [false, 'stray-tag'], JSON.stringify(closed));
  assert.equal(rev(dir, 'v1.0.0'), before);
  git(dir, 'tag', '-d', 'v1.0.0');
  const made = release(dir, 'tag');
  assert.deepEqual([made.ok, made.made, made.commit], [true, true, commit], JSON.stringify(made));
  assert.equal(git(dir, 'cat-file', '-t', 'v1.0.0'), 'tag');
});

test('merge and tag report the signing error from Git', (t) => {
  const dir = written(t);
  git(dir, 'config', 'gpg.program', 'missing-test-signer');
  git(dir, 'config', 'commit.gpgsign', 'true');
  const before = rev(dir, 'HEAD');
  assert.match(release(dir, 'merge').detail, /missing-test-signer/);
  assert.equal(rev(dir, 'HEAD'), before);
  git(dir, 'config', 'commit.gpgsign', 'false');
  assert.equal(release(dir, 'merge').merged, true);
  git(dir, 'config', 'tag.gpgsign', 'true');
  assert.match(release(dir, 'tag').detail, /missing-test-signer/);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('release close clears a release branch name that is held in the project\'s section of the user\'s config', (t) => {
  const { dir } = merged(t);
  git(dir, 'config', '--local', 'cadence.releaseBranch', 'release/v1.0.0');
  assert.equal(release(dir, 'tag').ok, true);
  // the project's settings move into a section, and its own file goes
  const file = join(dir, 'config.json');
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(settings.git.release_branch_name, 'release/v1.0.0');
  const globalFile = join(dirname(dir), 'no-global.json');
  writeFileSync(globalFile, `${JSON.stringify({ workflow: { max_plan_tasks: 4 }, projects: { [realpathSync(dirname(dir))]: settings } }, null, 2)}\n`);
  rmSync(file);
  const got = release(dir, 'close');
  assert.equal(got.ok, true, JSON.stringify(got));
  const after = JSON.parse(readFileSync(globalFile, 'utf8'));
  assert.equal(after.projects[realpathSync(dirname(dir))].git.release_branch_name, undefined);
  assert.equal(after.projects[realpathSync(dirname(dir))].git.forge_repo, 'octo/toolshed', 'the rest of the section stays');
  assert.deepEqual(after.workflow, { max_plan_tasks: 4 }, 'the top level stays');
  assert.equal(existsSync(file), false, 'no project file came back');
  assert.equal(git(dir, 'config', '--local', '--get', '--default', '', 'cadence.releaseBranch'), '');
});

test('release close deletes the release branch, clears its name and checks nothing out, and after it no release is open', (t) => {
  const { dir } = merged(t);
  git(dir, 'config', '--local', 'cadence.releaseBranch', 'release/v1.0.0');
  assert.equal(release(dir, 'tag').ok, true);
  const got = release(dir, 'close');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.deleted, got.remote, got.remote_deleted], [true, null, false]);
  assert.equal(git(dir, 'branch', '--list', 'release/v1.0.0'), '');
  assert.equal(head(dir), 'main');
  assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).git.release_branch_name, undefined);
  assert.equal(git(dir, 'config', '--local', '--get', '--default', '', 'cadence.releaseBranch'), '');
  assert.equal(gather(dir).unfinished, null);
  assert.equal(agileCli(dir, 'release-branch').reason, 'release-version-unanswered');
  assert.equal(release(dir, 'close').reason, 'release-version-unanswered');
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes'), '');
});

test('release close deletes the branch on its remote too, and refuses one the remote moved past the tag', (t) => {
  const { dir } = merged(t);
  assert.equal(release(dir, 'tag').ok, true);
  const bare = join(dirname(dirname(dir)), `remote-${process.pid}.git`);
  execFileSync('git', ['init', '-q', '--bare', bare]);
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'push', '-q', 'origin', 'release/v1.0.0');
  const remoteHas = () => execFileSync('git', ['-C', bare, 'branch', '--list', 'release/v1.0.0'], { encoding: 'utf8' }).trim() !== '';
  // somebody pushed a commit the release doesn't hold
  git(dir, 'switch', '-q', 'release/v1.0.0');
  commitFile(dir, 'pushed.txt');
  git(dir, 'push', '-q', 'origin', 'release/v1.0.0');
  git(dir, 'reset', '-q', '--hard', 'HEAD~1');
  git(dir, 'switch', '-q', 'main');
  const ahead = release(dir, 'close');
  assert.deepEqual([ahead.ok, ahead.reason], [false, 'remote-diverged'], JSON.stringify(ahead));
  assert.deepEqual([remoteHas(), git(dir, 'branch', '--list', 'release/v1.0.0') !== ''], [true, true]);
  git(dir, 'push', '-q', '--force', 'origin', 'release/v1.0.0');
  const got = release(dir, 'close');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.deleted, got.remote, got.remote_deleted], [true, 'origin', true]);
  assert.deepEqual([remoteHas(), git(dir, 'branch', '--list', 'release/v1.0.0')], [false, '']);
});

test('release close is refused when the tag is not made, when HEAD is on the release branch, and for a release branch with a commit the tag lacks, which is kept', (t) => {
  const { dir } = merged(t);
  const early = release(dir, 'close');
  assert.deepEqual([early.ok, early.reason], [false, 'not-tagged'], JSON.stringify(early));
  assert.match(early.hint, /release tag/);
  assert.equal(release(dir, 'tag').ok, true);
  git(dir, 'switch', '-q', 'release/v1.0.0');
  const on = release(dir, 'close');
  assert.deepEqual([on.ok, on.reason], [false, 'wrong-branch'], JSON.stringify(on));
  assert.match(on.hint, /git switch --no-overwrite-ignore main/);
  commitFile(dir, 'later.txt');
  const moved = rev(dir, 'release/v1.0.0');
  git(dir, 'switch', '-q', 'main');
  const diverged = release(dir, 'close');
  assert.deepEqual([diverged.ok, diverged.reason], [false, 'release-diverged'], JSON.stringify(diverged));
  assert.equal(rev(dir, 'release/v1.0.0'), moved);
  assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).git.release_branch_name, 'release/v1.0.0');
});

test('the gather names the release at each state the three calls leave, and the calls left run to the end with one merge and one tag', (t) => {
  const dir = project(t);
  const base = rev(dir, 'main');
  assert.equal(gather(dir).unfinished, null);
  assert.equal(release(dir, 'write').ok, true);
  commitRecord(dir);
  assert.deepEqual(gather(dir).unfinished, { version: 'v1.0.0', next: 'merge', main: 'main', stories: 2 });
  // a second release is refused while this one is open on its branch, and makes no folder
  addStory(dir, 'ST-3');
  addSprint(dir, 3, ['ST-3']);
  const second = release(dir, 'write', 'v1.1.0');
  assert.deepEqual([second.ok, second.reason], [false, 'not-the-branch-version'], JSON.stringify(second));
  assert.equal(existsSync(join(releasesDir(agileDir(dir)), 'v1.1.0')), false);

  git(dir, 'switch', '-q', 'main');
  assert.equal(release(dir, 'merge').ok, true);
  // the release stopped after the merge and before the tag
  assert.equal(gather(dir).unfinished.next, 'tag');
  // main holds the release's commit, so a re-cut is refused like any other write
  const late = release(dir, 'write');
  assert.deepEqual([late.ok, late.reason], [false, 'version-taken'], JSON.stringify(late));
  assert.equal(release(dir, 'merge').merged, false);
  assert.equal(release(dir, 'tag').ok, true);
  assert.equal(gather(dir).unfinished.next, 'close');
  // a release-branch call now says the release is finished, and /cad-release goes to the close
  assert.deepEqual([agileCli(dir, 'release-branch').reason, agileCli(dir, 'release-branch').version], ['release-branch-released', 'v1.0.0']);
  assert.equal(release(dir, 'close').ok, true);
  assert.equal(gather(dir).unfinished, null);
  assert.equal(merges(dir, base), 1);
  assert.equal(git(dir, 'tag', '-l'), 'v1.0.0');
});

test('a release branch that moved after the merge changes nothing: the gather says tag, no second merge is made, and close keeps the branch until it is dealt with by hand', (t) => {
  const { dir, before } = merged(t);
  git(dir, 'switch', '-q', 'release/v1.0.0');
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  assert.equal(gather(dir).unfinished.next, 'tag');
  assert.equal(release(dir, 'merge').merged, false);
  assert.equal(release(dir, 'tag').ok, true);
  const kept = release(dir, 'close');
  assert.deepEqual([kept.ok, kept.reason], [false, 'release-diverged'], JSON.stringify(kept));
  assert.equal(merges(dir, before), 1);
  assert.equal(git(dir, 'tag', '-l'), 'v1.0.0');
  assert.equal(gather(dir).unfinished.next, 'close');
  // the later commit carried elsewhere and the branch deleted by hand: the close finds the tag and clears the name
  git(dir, 'branch', '-D', 'release/v1.0.0');
  const got = release(dir, 'close');
  assert.deepEqual([got.ok, got.deleted], [true, false], JSON.stringify(got));
  assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).git.release_branch_name, undefined);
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
  git(dir, 'switch', '-q', 'release/v1.0.0');
  const cut = rev(dir, 'HEAD');
  const recut = release(dir, 'write');
  assert.equal(recut.ok, true, JSON.stringify(recut));
  assert.equal(recut.record.cut_at, cut);
  assert.deepEqual(recut.record.epics.flatMap((e) => e.stories.map((s) => s.id)), ['ST-1', 'ST-2', 'ST-3']);
  assert.deepEqual(gather(dir).unfinished, { version: 'v1.0.0', next: 'merge', main: 'main', stories: 3 });
  commitRecord(dir);
  git(dir, 'switch', '-q', 'main');
  for (const call of ['merge', 'tag', 'close']) assert.equal(release(dir, call).ok, true, call);
  assert.equal(merges(dir, base), 1);
  const after = release(dir, 'write');
  assert.deepEqual([after.ok, after.reason], [false, 'release-version-unanswered'], JSON.stringify(after));
});

test('a clone that never fetched the tag still reads the release as merged: the gather says tag and the merge makes none', (t) => {
  const { dir, before } = merged(t);
  assert.equal(release(dir, 'tag').ok, true);
  git(dir, 'tag', '-d', 'v1.0.0');
  assert.equal(gather(dir).unfinished.next, 'tag');
  const again = release(dir, 'merge');
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
  assert.equal(merges(dir, before), 1);
});

test('a record committed on main by mistake is no release commit: merge, tag and close refuse it by name and change nothing', (t) => {
  const dir = project(t);
  // a sprint's work is on the release branch, so the cut is a commit main doesn't hold
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  git(dir, 'switch', '-q', 'main');
  commitRecord(dir);
  const before = rev(dir, 'main');
  for (const call of ['merge', 'tag', 'close']) {
    const got = release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'record-misplaced'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /release\/v1\.0\.0/);
  }
  assert.equal(rev(dir, 'main'), before);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('a record committed on main after main took the cut through a merge outside Cadence is no release commit either: merge, tag and close refuse it by name', (t) => {
  const dir = project(t);
  commitFile(dir, 'sprint.txt');
  assert.equal(release(dir, 'write').ok, true);
  // main holds the cut before the record is committed, so the commit on main holds it too
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/v1.0.0');
  commitRecord(dir);
  const before = rev(dir, 'main');
  for (const call of ['merge', 'tag', 'close']) {
    const got = release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'record-misplaced'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /release\/v1\.0\.0/);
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
  git(dir, 'branch', '-D', 'release/v1.0.0');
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
    branch: 'release/v1.0.0', main: 'main', commitDocs: false, current: () => 'main', tip: () => ({ ok: true, sha: 'c'.repeat(40) }),
    pin: (_v, cutAt) => ({ ok: true, sha: cutAt }), accept: (_v, _c, sha) => ({ ok: true, sha }), recordText: () => ({ ok: true, text: null }),
    mainTip: () => { asked.push('mainTip'); return { ok: true, sha: tip }; },
    standing: (_v, _p, at) => { asked.push(['standing', at]); return { ok: true, merged: false, merge: null, tag: { kind: 'none', commit: null }, own: false }; },
    contains: () => ({ ok: true, held: true }),
    outside: (at) => { asked.push(['outside', at]); return { ok: true, paths: [] }; },
    merge: (_sha, _v, at) => { asked.push(['merge', at]); return { ok: true, merged: true, commit: 'd'.repeat(40) }; },
    makeTag: () => ({ ok: true }), tagState: () => ({ ok: true, kind: 'annotated', commit: 'e'.repeat(40) }), remote: () => ({ ok: true, remote: null }),
    remoteTip: () => ({ ok: true, sha: null }), hasCommit: () => true, deleteRemote: () => ({ ok: true }), deleteLocal: () => ({ ok: true }), ...over,
  };
  return { g, asked, tip };
}

/** A project's agile folder holding the record for 1.0.0, cut at 'a' * 40. */
function cutAt(t) {
  const dir = startedAgile('cad-relgit-', t);
  record(releaseRecord(agileDir(dir), 'v1.0.0'), { version: 'v1.0.0', title: 'Release v1.0.0', cut_at: 'a'.repeat(40), epics: [] });
  return agileDir(dir);
}

test('the merge reads main once: where the release stands, what the merge would apply and the merge itself are all asked of that one commit', (t) => {
  const { g, asked, tip } = stubGit();
  const got = mergeRelease(cutAt(t), 'v1.0.0', g);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(asked, ['mainTip', ['standing', tip], ['outside', tip], ['merge', tip]]);
});

test('the commit a lookup found is the one judged, never a second lookup: a pin the release branch does not hold is refused by tag whatever a later lookup would answer', (t) => {
  const copy = JSON.stringify({ version: 'v1.0.0', title: 'Release v1.0.0', cut_at: 'a'.repeat(40), epics: [] });
  const looked = [];
  const { g } = stubGit({
    commitDocs: true,
    // the first lookup finds X, a later one would find Y: only the judging of X can refuse
    pin: () => { looked.push('pin'); return { ok: true, sha: (looked.length === 1 ? 'x' : 'y').repeat(40) }; },
    recordText: () => ({ ok: true, text: copy }),
    accept: (_v, _c, sha) => (sha === 'x'.repeat(40) ? { ok: false, reason: 'record-misplaced', detail: 'not on the release branch', hint: 'h' } : { ok: true, sha }),
  });
  // no working record, so the copy the found commit holds is the only one
  const got = tagRelease(agileDir(startedAgile('cad-relgit-', t)), 'v1.0.0', g);
  assert.deepEqual([got.ok, got.reason, looked.length], [false, 'record-misplaced', 1], JSON.stringify(got));
});

test('main holding the release through a merge made outside Cadence is refused the same way by merge, tag, close and the gather, and a tag made by hand finishes it', (t) => {
  const dir = written(t);
  git(dir, 'switch', '-q', 'release/v1.0.0');
  const pin = rev(dir, 'HEAD');
  // the branch gained a commit past the record's, and main took all of it with a merge of its own
  commitFile(dir, 'later.txt');
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'by hand', 'release/v1.0.0');
  const outside = rev(dir, 'main');
  assert.notEqual(parents(dir, 'main')[1], pin);
  for (const call of ['merge', 'tag', 'close', 'gather']) {
    const got = call === 'gather' ? gather(dir) : release(dir, call);
    assert.deepEqual([got.ok, got.reason], [false, 'merged-outside'], `${call} ${JSON.stringify(got)}`);
    assert.match(got.hint, /outside Cadence|by hand/);
  }
  assert.equal(git(dir, 'tag', '-l'), '');
  git(dir, 'tag', '-a', '-m', 'by hand', 'v1.0.0', outside);
  assert.deepEqual(gather(dir).unfinished.next, 'close');
  const tagged = release(dir, 'tag');
  assert.deepEqual([tagged.ok, tagged.made, tagged.commit], [true, false, outside], JSON.stringify(tagged));
  assert.equal(release(dir, 'merge').merged, false);
  assert.equal(release(dir, 'close').deleted, true);
  assert.equal(gather(dir).unfinished, null);
});

test('a record the release branch edited and then restored after the merge leaves the pin where it was: no second merge is made for the version', (t) => {
  const { dir, before } = merged(t);
  const file = join(dirname(dir), RECORD('v1.0.0'));
  const text = readFileSync(file, 'utf8');
  git(dir, 'switch', '-q', 'release/v1.0.0');
  writeFileSync(file, text.replace('Release v1.0.0', 'Release v1.0.0 edited'));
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
  const file = releaseRecord(agileDir(dir), 'v1.0.0');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Release v1.0.0', 'Release v1.0.0 edited'));
  const got = release(dir, 'tag');
  assert.deepEqual([got.ok, got.reason], [false, 'record-uncommitted'], JSON.stringify(got));
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('request merge: a release merged and tagged here, whose tagged commit a host then merges into the old main, closes, reads as finished, and lets the next version be written with its tag untouched', (t) => {
  const { dir, before } = merged(t);
  assert.equal(release(dir, 'tag').ok, true);
  const tag = rev(dir, 'v1.0.0');
  const tagged = rev(dir, 'v1.0.0^{commit}');
  // the host's request merge: main is back where it was, and the tagged commit comes in through a merge of its own
  git(dir, 'reset', '-q', '--hard', before);
  git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', tagged);
  assert.notEqual(rev(dir, 'main'), tagged);
  assert.equal(gather(dir).unfinished.next, 'close');
  const closed = release(dir, 'close');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(gather(dir).unfinished, null);
  // the next release: its own branch, and a finished sprint with a story the first release lacks
  git(dir, 'switch', '-q', '-c', 'release/v1.1.0');
  nameRelease(dir, 'release/v1.1.0');
  addStory(dir, 'ST-3');
  addSprint(dir, 3, ['ST-3']);
  const next = gather(dir);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.unfinished, null);
  assert.ok(JSON.stringify(next.epics).includes('ST-3'), JSON.stringify(next.epics));
  const wrote = release(dir, 'write', 'v1.1.0');
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  assert.equal(rev(dir, 'v1.0.0'), tag);
});

test('request merge: with the records not committed, a tag on a later commit of the release\'s side that main holds is the release\'s, though the release branch is gone', (t) => {
  const dir = written(t, { docs: false });
  const pin = rev(dir, 'release/v1.0.0');
  // the side line a host's request makes: the release's commit merged in, one more commit, the annotated tag, and main merging the line
  git(dir, 'switch', '-q', '-c', 'side');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'side takes the release', pin);
  commitFile(dir, 'after.txt');
  git(dir, 'tag', '-a', '-m', 'by hand', 'v1.0.0', 'HEAD');
  const tagged = rev(dir, 'v1.0.0^{commit}');
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #2', 'side');
  git(dir, 'branch', '-q', '-D', 'release/v1.0.0', 'side');
  nameRelease(dir, 'release/v1.1.0');
  assert.notEqual(rev(dir, 'main'), tagged);
  const got = gather(dir);
  assert.deepEqual([got.ok, got.unfinished], [true, null], JSON.stringify(got));
  assert.equal(rev(dir, 'v1.0.0^{commit}'), tagged);
});

test('request merge: an annotated tag on the release\'s own commit is the release\'s, whether main merged that very commit or a later commit of the branch', (t) => {
  for (const later of [false, true]) {
    const dir = written(t);
    git(dir, 'switch', '-q', 'release/v1.0.0');
    const pin = rev(dir, 'HEAD');
    if (later) commitFile(dir, 'later.txt');
    git(dir, 'switch', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #3', 'release/v1.0.0');
    git(dir, 'tag', '-a', '-m', 'by hand', 'v1.0.0', pin);
    const tag = rev(dir, 'v1.0.0');
    const label = later ? 'a later commit' : 'the release\'s commit';
    assert.equal(gather(dir).unfinished.next, 'close', label);
    const tagged = release(dir, 'tag');
    assert.deepEqual([tagged.ok, tagged.made, tagged.commit], [true, false, pin], `${label} ${JSON.stringify(tagged)}`);
    assert.equal(rev(dir, 'v1.0.0'), tag, label);
  }
});

test('request merge: a lightweight tag, a tag main does not hold and a tag that does not hold the release\'s commit are each no tag of the release, and are left where they were', (t) => {
  const tags = {
    'a lightweight tag on a commit of the branch main holds': (dir, pin, later) => { git(dir, 'tag', 'v1.0.0', later); },
    'an annotated tag on a commit main does not hold': (dir) => {
      git(dir, 'switch', '-q', 'release/v1.0.0');
      commitFile(dir, 'unmerged.txt');
      git(dir, 'tag', '-a', '-m', 'by hand', 'v1.0.0', 'HEAD');
      git(dir, 'switch', '-q', 'main');
    },
    'an annotated tag on a commit main held before the merge': (dir, pin, later, before) => { git(dir, 'tag', '-a', '-m', 'by hand', 'v1.0.0', before); },
  };
  for (const [label, tagIt] of Object.entries(tags)) {
    const dir = written(t);
    const before = rev(dir, 'main');
    git(dir, 'switch', '-q', 'release/v1.0.0');
    const pin = rev(dir, 'HEAD');
    commitFile(dir, 'later.txt');
    const later = rev(dir, 'HEAD');
    git(dir, 'switch', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #4', 'release/v1.0.0');
    tagIt(dir, pin, later, before);
    const tag = rev(dir, 'v1.0.0');
    for (const call of ['tag', 'gather']) {
      const got = call === 'gather' ? gather(dir) : release(dir, call);
      assert.deepEqual([got.ok, got.reason], [false, 'merged-outside'], `${label}: ${call} ${JSON.stringify(got)}`);
    }
    assert.equal(rev(dir, 'v1.0.0'), tag, label);
  }
});

test('a project that is not in a repository has no unfinished release to find, and the gather still answers', (t) => {
  const dir = startedAgile('cad-relgit-', t);
  record(releaseRecord(agileDir(dir), 'v1.0.0'), { version: 'v1.0.0', title: 'Release v1.0.0', cut_at: 'a'.repeat(40), epics: [] });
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

test('merge, tag and close refuse a version git takes as no tag, naming it, before they ask git anything', (t) => {
  const agile = cutAt(t);
  const silent = new Proxy({}, { get: () => () => { throw new Error('asked git'); } });
  for (const [call, run] of [['merge', mergeRelease], ['tag', tagRelease], ['close', closeRelease]]) {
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
    const got = mergeRelease(agile, 'v1.0.0', g);
    assert.deepEqual([got.ok, got.reason, got.hint], [false, `no-${read}`, 'try again'], read);
    if (read !== 'merge') assert.equal(asked.some((a) => a[0] === 'merge'), false, `${read}: merged after it failed`);
  }
});

test('the merge is refused with no main named, with no release branch, with HEAD on no branch and when the version is a tag main does not hold, and merges nothing', (t) => {
  const agile = cutAt(t);
  const refuse = (over) => {
    const { g, asked } = stubGit(over);
    const got = mergeRelease(agile, 'v1.0.0', g);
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
  assert.match(taken.hint, /git tag -d 'v1\.0\.0'/);
});

test('a record in the working tree that does not read valid is refused by merge, tag and close naming the file, and nothing is merged, tagged or deleted', (t) => {
  const agile = cutAt(t);
  const file = releaseRecord(agile, 'v1.0.0');
  writeFileSync(file, 'not json');
  for (const [call, run] of [['merge', mergeRelease], ['tag', tagRelease], ['close', closeRelease]]) {
    const { g, asked } = stubGit({ makeTag: () => { asked.push('tag'); return { ok: true }; }, deleteLocal: () => { asked.push('delete'); return { ok: true }; } });
    const got = run(agile, 'v1.0.0', g);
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
    const got = tagRelease(agile, 'v1.0.0', g);
    assert.deepEqual([got.ok, got.reason], [false, `no-${read}`], read);
    assert.equal(made.length, 0, `${read}: a tag was made`);
  }
  const { g } = stubGit(over);
  const got = tagRelease(agile, 'v1.0.0', g);
  assert.deepEqual([got.ok, got.made], [true, true], JSON.stringify(got));
  assert.deepEqual([made.length, made[0][0], made[0][1], made[0][2]], [1, 'v1.0.0', sha('e'), 'Release v1.0.0\n']);
});

test('a git read that fails refuses the close with that failure and deletes nothing, and a branch the tag does not hold is kept', (t) => {
  const agile = cutAt(t);
  const deleted = [];
  const over = { standing: taggedOwn, contains: () => ({ ok: true, held: true }), deleteLocal: (...args) => { deleted.push(['local', ...args]); return { ok: true }; },
    deleteRemote: (...args) => { deleted.push(['remote', ...args]); return { ok: true }; } };
  const cases = {
    tip: { tip: failed('no-tip') },
    contains: { contains: failed('no-contains') },
    remote: { remote: failed('no-remote') },
    remoteTip: { remote: () => ({ ok: true, remote: 'origin' }), remoteTip: failed('no-remoteTip') },
    deleteRemote: { remote: () => ({ ok: true, remote: 'origin' }), remoteTip: () => ({ ok: true, sha: sha('c') }), deleteRemote: failed('no-deleteRemote') },
    deleteLocal: { deleteLocal: failed('no-deleteLocal') },
  };
  for (const [read, extra] of Object.entries(cases)) {
    deleted.length = 0;
    const got = closeRelease(agile, 'v1.0.0', stubGit({ ...over, ...extra }).g);
    assert.deepEqual([got.ok, got.reason, got.hint], [false, `no-${read}`, 'try again'], read);
    // a remote that fails to delete leaves the local branch, so the next close finds it
    if (read !== 'deleteLocal') assert.equal(deleted.some((d) => d[0] === 'local'), false, read);
  }
  const unknown = closeRelease(agile, 'v1.0.0', stubGit({ ...over, remote: () => ({ ok: true, remote: 'origin' }), remoteTip: () => ({ ok: true, sha: sha('9') }), hasCommit: () => false }).g);
  assert.deepEqual([unknown.ok, unknown.reason], [false, 'remote-diverged'], 'a remote commit this repository lacks is no commit the tag holds');
  const onIt = closeRelease(agile, 'v1.0.0', stubGit({ ...over, main: undefined, current: () => 'release/v1.0.0' }).g);
  assert.deepEqual([onIt.ok, onIt.reason], [false, 'wrong-branch']);
  assert.match(onIt.hint, /git switch --no-overwrite-ignore main,/);
  deleted.length = 0;
  const diverged = closeRelease(agile, 'v1.0.0', stubGit({ ...over, contains: () => ({ ok: true, held: false }) }).g);
  assert.deepEqual([diverged.ok, diverged.reason], [false, 'release-diverged'], JSON.stringify(diverged));
  assert.equal(deleted.length, 0);
  const gone = closeRelease(agile, 'v1.0.0', stubGit({ ...over, tip: () => ({ ok: true, sha: null }), tagState: () => ({ ok: true, kind: 'lightweight', commit: sha('e') }) }).g);
  assert.deepEqual([gone.ok, gone.reason], [false, 'not-tagged'], 'with the branch gone only an annotated tag says it was released');
  const done = closeRelease(agile, 'v1.0.0', stubGit({ ...over, remote: () => ({ ok: true, remote: 'origin' }), remoteTip: () => ({ ok: true, sha: sha('c') }) }).g);
  assert.deepEqual([done.ok, done.deleted, done.remote, done.remote_deleted], [true, true, 'origin', true], JSON.stringify(done));
  assert.deepEqual(deleted, [['remote', 'origin', sha('c')], ['local', sha('c')]]);
});

test('a name with a tag under it is refused by close as no tag of the release, naming that main does not hold the release yet, and the tag is left', (t) => {
  const dir = written(t);
  git(dir, 'tag', 'v1.0.0/rc1');
  const got = release(dir, 'close');
  assert.deepEqual([got.ok, got.reason], [false, 'stray-tag'], JSON.stringify(got));
  assert.match(got.detail, /a name with a tag under it/);
  assert.match(got.detail, /main doesn't hold the release's commit yet/);
  assert.equal(git(dir, 'tag', '-l'), 'v1.0.0/rc1');
});
