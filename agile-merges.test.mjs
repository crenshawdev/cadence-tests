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
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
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

test('an ignored file where the merge needs a folder refuses the merge, and its bytes stay', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'cache/item', 'tracked by topic\n'); save(r, 'topic'); },
    release: (r) => { put(r, '.gitignore', 'cache\n'); save(r, 'release'); },
  });
  put(root, 'cache', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way']);
  assert.match(r.detail, /cache/);
  assert.equal(readFileSync(join(root, 'cache'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
});

test('an ignored file at a path the incoming side never touched does not refuse a merge that cannot reach it', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'f1.txt', lines('topic')); save(r, 'topic'); },
    release: (r) => { git(r, 'rm', '-q', 'f2.txt'); put(r, '.gitignore', 'f2.txt\n'); save(r, 'release drops f2'); },
  });
  put(root, 'f2.txt', 'mine, ignored\n');
  const r = merge(root);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(readFileSync(join(root, 'f2.txt'), 'utf8'), 'mine, ignored\n');
  assert.equal(readFileSync(join(root, 'f1.txt'), 'utf8'), lines('topic'));
});

test('a file the incoming side adds under a folder the release branch renamed lands where it was added, and an ignored file at the new place stays', (t) => {
  const root = scratch('cad-merges-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'old/a.txt', 'a\n');
  put(root, 'old/b.txt', 'b\n');
  save(root, 'base');
  git(root, 'switch', '-q', '-c', 'topic');
  put(root, 'old/report', 'from topic\n');
  save(root, 'topic');
  git(root, 'switch', '-q', '-c', 'release', 'main');
  git(root, 'mv', 'old', 'new');
  put(root, '.gitignore', 'new/report\n');
  save(root, 'release renames old');
  put(root, 'new/report', 'mine, ignored\n');
  const r = merge(root);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(readFileSync(join(root, 'new/report'), 'utf8'), 'mine, ignored\n');
  assert.equal(readFileSync(join(root, 'old/report'), 'utf8'), 'from topic\n');
});

test('a path whose name is not UTF-8 refuses the merge, and the ignored file under that name stays', (t) => {
  const named = (r) => Buffer.concat([Buffer.from(`${r}/local-`), Buffer.from([0xff])]);
  const root = scratch('cad-merges-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  save(root, 'base');
  git(root, 'switch', '-q', '-c', 'topic');
  try { writeFileSync(named(root), 'tracked by topic\n'); } catch { t.skip('this filesystem takes only UTF-8 names'); return; }
  save(root, 'topic');
  git(root, 'switch', '-q', '-c', 'release', 'main');
  put(root, '.gitignore', 'local-*\n');
  save(root, 'release');
  writeFileSync(named(root), 'secret of mine\n');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'unreadable-path']);
  assert.equal(readFileSync(named(root), 'utf8'), 'secret of mine\n');
});

test('a mergeOptions setting on the release branch cannot turn a collision into a quiet resolution', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'f1.txt', lines('topic')); save(r, 'topic'); },
    release: (r) => { put(r, 'f1.txt', lines('release')); save(r, 'release'); },
  });
  git(root, 'config', 'branch.release.mergeOptions', '-X theirs');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']]);
  assert.equal(sha(root, 'HEAD'), before);
});

test('a commit killed after it moved the branch is answered as the merge it made', (t) => {
  if (process.platform === 'win32') { t.skip('the hook is a POSIX shell script'); return; }
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const hook = join(root, '.git', 'hooks', 'post-commit');
  writeFileSync(hook, '#!/bin/sh\nkill -9 $PPID\n', { mode: 0o755 });
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.commit], [true, sha(root, 'HEAD')]);
  assert.deepEqual(git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1), [before, sha(root, 'topic')]);
});

test('a merge already running holds the next one off, and nothing merges', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  writeFileSync(join(root, '.git', 'cadence-merge.lock'), '');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'merge-locked']);
  assert.ok(r.detail && r.hint);
  assert.equal(sha(root, 'HEAD'), before);
});

// --- the merge-back call, on a started agile project ---

const gd = (dir, ...args) => git(dirname(dir), ...args);

/** A started agile project in a repository on main, with the release branch made and sprint 1 planned and its branch made; HEAD ends on the release branch. */
function sprintProject(t, { sprint = () => {}, release = () => {} } = {}) {
  const dir = startedAgile('cad-mergeback-', t);
  const root = dirname(dir);
  // the records here are not tracked, which is what planning.commit_docs false says, and merge-back then judges the working record
  const cfg = join(dir, 'config.json');
  writeFileSync(cfg, `${JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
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

// --- with the planning records committed (D-10): the outcome is written and committed on the sprint's branch, and merge-back judges that copy ---

const keep = (dir, msg) => { gd(dir, 'add', '-A', '--', '.planning'); gd(dir, 'commit', '-q', '-m', msg); };
/**
 * A project whose `.planning/` is tracked: sprint 1 is planned and committed on the release branch, its branch is made and named in its record there,
 * and on that branch the sprint goes to in-review (committed) and, with `outcome`, takes `accepted` and commits it. With `planned` false the sprint's record is
 * first committed on the sprint's branch, so the release branch's worktree has no copy of it. HEAD ends on the release branch,
 * where the working copy of the sprint's record still reads planned and names no branch.
 */
function trackedProject(t, { outcome = true, planned = true } = {}) {
  const dir = startedAgile('cad-mergeback-tracked-', t);
  const root = dirname(dir);
  gd(dir, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  gd(dir, 'add', 'f1.txt');
  gd(dir, 'commit', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  gd(dir, 'switch', '-q', 'release/5.0');
  assert.equal(agileCli(dir, 'epic', 'add', '--payload', payloadFile(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-02', stories: [] })).ok, true);
  if (planned) keep(dir, 'plan sprint 1');
  else { gd(dir, 'add', '-A', '--', '.planning', ':(exclude).planning/agile/sprints'); gd(dir, 'commit', '-q', '-m', 'plan, but not the sprint'); }
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  workOn(root);
  keep(dir, 'review sprint 1: in review');
  if (outcome) {
    assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
    keep(dir, 'docs: review sprint 1');
  }
  gd(dir, 'switch', '-q', 'release/5.0');
  return dir;
}
const recordOn = (dir, branch) => JSON.parse(gd(dir, 'show', `${branch}:.planning/agile/sprints/1/sprint.json`));

test('with the records committed, merge-back judges the sprint branch\'s own copy, and afterwards the release branch\'s record reads in-review and accepted', (t) => {
  const dir = trackedProject(t);
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.status, 'planned');
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.branch, r.release_branch], [true, true, 'cadence/sprint-1', 'release/5.0'], JSON.stringify(r));
  const now = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([now.status, now.review], ['in-review', 'accepted']);
  assert.deepEqual(recordOn(dir, 'release/5.0'), now);
  const again = back(dir);
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
});

test('an outcome written on the sprint\'s branch and not committed is refused not-accepted, the hint names the commit, and the release branch does not move', (t) => {
  const dir = trackedProject(t, { outcome: false });
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  gd(dir, 'stash', '-q');
  gd(dir, 'switch', '-q', 'release/5.0');
  const before = gd(dir, 'rev-parse', 'release/5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'not-accepted'], JSON.stringify(r));
  assert.match(r.hint, /commit/);
  assert.equal(gd(dir, 'rev-parse', 'release/5.0'), before);
});

test('a branch whose committed copy does not name it, with a working record that names none, is refused as before', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  const file = sprintFile(join(dir, 'agile'), 1);
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), status: 'in-review', review: 'accepted', branch: '' }, null, 2)}\n`);
  gd(dir, 'add', '-f', file);
  gd(dir, 'commit', '-q', '-m', 'copy that names no branch');
  gd(dir, 'switch', '-q', 'release/5.0');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${gd(dir, 'show', 'cadence/sprint-1:.planning/agile/sprints/1/sprint.json')}\n`);
  const before = gd(dir, 'rev-parse', 'release/5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'no-sprint-branch'], JSON.stringify(r));
  assert.equal(gd(dir, 'rev-parse', 'release/5.0'), before);
});

test('with the records committed, a sprint whose record exists only on its branch is judged from the branch', (t) => {
  const dir = trackedProject(t, { planned: false });
  assert.equal(existsSync(sprintFile(join(dir, 'agile'), 1)), false);
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged], [true, true], JSON.stringify(r));
  assert.deepEqual([recordOn(dir, 'release/5.0').status, recordOn(dir, 'release/5.0').review], ['in-review', 'accepted']);
});

test('with the records committed, a branch tip without a copy of the record is refused, though the release worktree holds an earlier landing\'s acceptance', (t) => {
  const dir = trackedProject(t);
  assert.equal(back(dir).merged, true);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  gd(dir, 'rm', '-q', '-r', '--', '.planning/agile/sprints/1');
  put(dirname(dir), 'unreviewed.txt', 'work nobody reviewed\n');
  gd(dir, 'add', '-A');
  gd(dir, 'commit', '-q', '-m', 'work after the landing, and the record dropped');
  gd(dir, 'switch', '-q', 'release/5.0');
  const mine = JSON.parse(readFileSync(sprintFile(join(dir, 'agile'), 1), 'utf8'));
  assert.deepEqual([mine.status, mine.review], ['in-review', 'accepted']);
  const before = gd(dir, 'rev-parse', 'release/5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'not-accepted'], JSON.stringify(r));
  assert.equal(gd(dir, 'rev-parse', 'release/5.0'), before);
  assert.equal(existsSync(join(dirname(dir), 'unreviewed.txt')), false);
});

test('with planning.commit_docs false the working record is judged, whatever stale copy the branch tip holds', (t) => {
  const dir = sprintProject(t);
  const file = sprintFile(join(dir, 'agile'), 1);
  gd(dir, 'add', '-f', file);
  gd(dir, 'commit', '-q', '-m', 'track the record');
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  gd(dir, 'merge', '-q', '--ff-only', 'release/5.0');
  workOn(dirname(dir));
  gd(dir, 'switch', '-q', 'release/5.0');
  setSprint(dir, 'in-review', 'accepted');
  gd(dir, 'commit', '-q', '-a', '-m', 'accept');
  assert.equal(JSON.parse(gd(dir, 'show', 'cadence/sprint-1:.planning/agile/sprints/1/sprint.json')).status, 'planned');
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged], [true, true], JSON.stringify(r));
});
