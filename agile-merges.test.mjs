// Zero-dep tests for the shared merge into the release branch: its merge commit, its stop on a collision and the three refusals that keep a trial from running where it can't be undone.
// Run: node --test tests/agile-merges.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { mergeInto } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, agileCli, payloadFile, scratch, startedAgile } from './planning.test.mjs';

// the lib's git children read this process's environment, so the dev's own git config stays out of them
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO });

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const put = (root, file, text) => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), text); };
const lines = (mid) => `one\n${mid}\nthree\n`;
const save = (root, msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); };
const sha = (root, ref) => git(root, 'rev-parse', ref);
const merge = (root, into = 'release', ref = 'topic') => mergeInto(root, { into, sha: sha(root, ref), name: ref });

/** A repository on main with f1.txt and f2.txt, then `topic` and `release` branched from there; HEAD ends on release. */
function repo(t, { topic = () => {}, release = () => {} } = {}) {
  const root = scratch('cad-merges-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  put(root, 'f2.txt', lines('base'));
  save(root, 'base');
  git(root, 'switch', '-q', '-c', 'topic');
  topic(root);
  git(root, 'switch', '-q', '-c', 'release', 'main');
  release(root);
  return root;
}
const status = (root) => git(root, 'status', '--porcelain');

test('a merge is a merge commit even where a fast-forward was possible, and a second one has nothing to merge', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const before = sha(root, 'HEAD');
  const first = merge(root);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual([first.merged, first.commit], [true, sha(root, 'HEAD')]);
  git(root, 'merge-base', '--is-ancestor', sha(root, 'topic'), 'HEAD');
  assert.deepEqual(git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' '), [sha(root, 'HEAD'), before, sha(root, 'topic')]);
  const second = merge(root);
  assert.deepEqual([second.ok, second.merged, second.commit], [true, false, null]);
  assert.equal(git(root, 'rev-list', '--count', `${before}..HEAD`), '2');
});

test('told HEAD must be elsewhere, the merge refuses and names the branch to switch to', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  git(root, 'switch', '-q', 'main');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'wrong-branch']);
  assert.match(r.hint, /git switch release/);
  assert.equal(sha(root, 'HEAD'), sha(root, 'main'));
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('a collision answers exactly the conflicted files and leaves HEAD, the index, the tree and any merge as they were', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'f1.txt', lines('topic')); put(r, 'f2.txt', lines('topic')); put(r, 'f3.txt', 'clean'); save(r, 'topic'); },
    release: (r) => { put(r, 'f1.txt', lines('release')); put(r, 'f2.txt', lines('release')); save(r, 'release'); },
  });
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'collision']);
  assert.deepEqual([...r.files].sort(), ['f1.txt', 'f2.txt']);
  assert.equal(status(root), '');
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
  assert.equal(readFileSync(join(root, 'f1.txt'), 'utf8'), lines('release'));
  assert.equal(existsSync(join(root, 'f3.txt')), false);
});

test('a tracked file modified and not committed refuses the merge, and its bytes stay', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  put(root, 'f1.txt', 'my own edit\n');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'dirty-tree']);
  assert.match(r.detail, /f1\.txt/);
  assert.equal(readFileSync(join(root, 'f1.txt'), 'utf8'), 'my own edit\n');
  assert.equal(existsSync(join(root, 'f3.txt')), false);
});

test('an ignored file at a path the incoming commit tracks refuses the merge, and its bytes stay', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'local.env', 'tracked by topic\n'); put(r, 'f1.txt', lines('topic')); save(r, 'topic'); },
    release: (r) => { put(r, '.gitignore', 'local.env\n'); put(r, 'f1.txt', lines('release')); save(r, 'release'); },
  });
  put(root, 'local.env', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way']);
  assert.match(r.detail, /local\.env/);
  assert.equal(readFileSync(join(root, 'local.env'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
});

test('what merges is the commit the call was handed, even when the branch moved after', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const handed = sha(root, 'topic');
  git(root, 'switch', '-q', 'topic');
  put(root, 'f4.txt', 'later');
  save(root, 'moved after the check');
  const later = sha(root, 'topic');
  git(root, 'switch', '-q', 'release');
  const r = mergeInto(root, { into: 'release', sha: handed, name: 'topic' });
  assert.equal(r.ok, true, JSON.stringify(r));
  git(root, 'merge-base', '--is-ancestor', handed, 'HEAD');
  assert.throws(() => git(root, 'merge-base', '--is-ancestor', later, 'HEAD'));
  assert.equal(existsSync(join(root, 'f4.txt')), false);
});

test('a commit that cannot be made is answered as a git failure, not a collision, and no merge is left open', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  git(root, 'config', 'commit.gpgsign', 'true');
  git(root, 'config', 'gpg.program', 'false');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'git-failed']);
  assert.equal('files' in r, false);
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(status(root), '');
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
  assert.equal(existsSync(join(root, 'f3.txt')), false);
});

// --- the merge-back call, on a started agile project ---

const gd = (dir, ...args) => git(dirname(dir), ...args);

/** A started agile project in a repository on main, with the release branch made and sprint 1 planned and its branch made; HEAD ends on the release branch. */
function sprintProject(t, { sprint = () => {}, release = () => {} } = {}) {
  const dir = startedAgile('cad-mergeback-', t);
  const root = dirname(dir);
  gd(dir, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  gd(dir, 'add', 'f1.txt');
  gd(dir, 'commit', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  assert.equal(agileCli(dir, 'epic', 'add', '--payload', payloadFile(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-02', stories: [] })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  sprint(root);
  gd(dir, 'switch', '-q', 'release/5.0');
  release(root);
  return dir;
}
const workOn = (r) => { put(r, 'sprint.txt', 'sprint work\n'); save(r, 'sprint work'); };
/** Writes the sprint's status and review straight into its record, since the call that records an acceptance is a later phase's. */
function setSprint(dir, status, review) {
  const file = sprintFile(join(dir, 'agile'), 1);
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, `${JSON.stringify({ ...rec, status, review }, null, 2)}\n`);
}
const back = (dir) => agileCli(dir, 'sprint', 'merge-back', '--id', '1');

test('merge-back refuses a sprint that is not in review and accepted, and the release branch does not move', (t) => {
  for (const [status, review] of [['building', ''], ['in-review', ''], ['in-review', 'sent-back']]) {
    const dir = sprintProject(t, { sprint: workOn });
    setSprint(dir, status, review);
    const before = gd(dir, 'rev-parse', 'release/5.0');
    const r = back(dir);
    assert.deepEqual([r.ok, r.reason], [false, 'not-accepted'], `${status}/${review}: ${JSON.stringify(r)}`);
    assert.ok(r.detail && r.hint);
    assert.equal(gd(dir, 'rev-parse', 'release/5.0'), before);
  }
});

test('merge-back merges an accepted sprint into the release branch, and a second call has nothing to merge', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.branch, r.release_branch], [true, true, 'cadence/sprint-1', 'release/5.0'], JSON.stringify(r));
  gd(dir, 'merge-base', '--is-ancestor', gd(dir, 'rev-parse', 'cadence/sprint-1'), 'release/5.0');
  const again = back(dir);
  assert.deepEqual([again.ok, again.merged], [true, false]);
  assert.equal(gd(dir, 'rev-parse', 'release/5.0'), r.commit);
});

test('merge-back from any other branch refuses and names the release branch to switch to', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  gd(dir, 'switch', '-q', 'main');
  const before = gd(dir, 'rev-parse', 'release/5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'wrong-branch']);
  assert.match(r.hint, /git switch release\/5\.0/);
  assert.equal(gd(dir, 'rev-parse', 'release/5.0'), before);
});

test('merge-back answers a collision with exactly the conflicted path, and the release branch does not move', (t) => {
  const dir = sprintProject(t, {
    sprint: (r) => { put(r, 'f1.txt', lines('sprint')); save(r, 'sprint edit'); },
    release: (r) => { put(r, 'f1.txt', lines('release')); save(r, 'release edit'); },
  });
  setSprint(dir, 'in-review', 'accepted');
  const before = gd(dir, 'rev-parse', 'release/5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']]);
  assert.equal(gd(dir, 'rev-parse', 'release/5.0'), before);
  assert.equal(gd(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(existsSync(join(dirname(dir), '.git', 'MERGE_HEAD')), false);
});
