// Zero-dep tests for the shared merge into the release branch: its merge commit, its stop on a collision and the three refusals that keep a trial from running where it can't be undone.
// Run: node --test tests/agile-merges.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { changedByBoth, changedPaths, changedSince, copiesAt, mergeInto } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, agileCli, answerSetup, payloadFile, scratch, startedAgile } from './planning.test.mjs';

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

test('a merge keeps its own subject only where the caller names one, and every other caller\'s stays Merge <name> into <into>', (t) => {
  const topic = (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); };
  const plain = repo(t, { topic });
  assert.equal(merge(plain).ok, true);
  assert.equal(git(plain, 'log', '-1', '--format=%s'), 'Merge topic into release');
  const named = repo(t, { topic });
  const got = mergeInto(named, { into: 'release', sha: sha(named, 'topic'), name: 'topic', subject: 'Release 1.0.0: merge topic into release' });
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(named, 'log', '-1', '--format=%s'), 'Release 1.0.0: merge topic into release');
});

test('a merge judged against a commit of the branch HEAD is on refuses when HEAD is no longer there, and merges when it is', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const judged = sha(root, 'HEAD');
  put(root, 'f4.txt', 'y');
  save(root, 'moved after it was judged');
  const moved = sha(root, 'HEAD');
  const stale = mergeInto(root, { into: 'release', sha: sha(root, 'topic'), name: 'topic', intoAt: judged });
  assert.deepEqual([stale.ok, stale.reason], [false, 'main-moved'], JSON.stringify(stale));
  assert.match(stale.hint, /nothing was merged/);
  assert.deepEqual([sha(root, 'HEAD'), status(root)], [moved, '']);
  const fresh = mergeInto(root, { into: 'release', sha: sha(root, 'topic'), name: 'topic', intoAt: moved });
  assert.deepEqual([fresh.ok, fresh.merged], [true, true], JSON.stringify(fresh));
});

test('a branch that moves after the merge was judged, while the trial runs, is never merged into: main-moved, nothing landed and the ref where the other writer put it', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const judged = sha(root, 'HEAD');
  const moved = git(root, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'another writer');
  // a git that moves the branch right after the trial merge ran, as a writer outside Cadence would between the call's reads and its commit
  const bin = scratch('cad-merges-bin-', t);
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const wrapper = join(bin, 'git');
  writeFileSync(wrapper, `#!/bin/sh\n'${real}' "$@"\nrc=$?\ncase " $* " in *" --no-commit "*) '${real}' update-ref refs/heads/release "$MOVE_TO" ;; esac\nexit $rc\n`, { mode: 0o755 });
  const path = process.env.PATH;
  Object.assign(process.env, { PATH: `${bin}:${path}`, MOVE_TO: moved });
  let got;
  try { got = mergeInto(root, { into: 'release', sha: sha(root, 'topic'), name: 'topic', intoAt: judged }); } finally { Object.assign(process.env, { PATH: path }); delete process.env.MOVE_TO; }
  assert.deepEqual([got.ok, got.reason], [false, 'main-moved'], JSON.stringify(got));
  assert.match(got.hint, /nothing was merged/);
  assert.equal(sha(root, 'release'), moved);
  assert.equal(git(root, 'rev-list', '--merges', '--count', 'release'), '0');
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
});

test('a merge judged against the commit HEAD is at lands on it with the same tree, index and working tree git commit would leave, and no merge left open', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); }, release: (r) => { put(r, 'f4.txt', 'y'); save(r, 'release work'); } });
  const judged = sha(root, 'HEAD');
  const got = mergeInto(root, { into: 'release', sha: sha(root, 'topic'), name: 'topic', intoAt: judged, subject: 'Release 1.0.0: merge topic into release' });
  assert.deepEqual([got.ok, got.merged, got.commit], [true, true, sha(root, 'HEAD')], JSON.stringify(got));
  assert.deepEqual(git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1), [judged, sha(root, 'topic')]);
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'Release 1.0.0: merge topic into release');
  assert.equal(status(root), '');
  assert.equal(git(root, 'show', 'HEAD:f3.txt'), 'x');
  assert.equal(git(root, 'show', 'HEAD:f4.txt'), 'y');
  assert.equal(git(root, 'diff', 'HEAD'), '');
  assert.equal(readFileSync(join(root, 'f3.txt'), 'utf8'), 'x');
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
  assert.equal(git(root, 'reflog', '-1', '--format=%gs'), 'commit (merge): Release 1.0.0: merge topic into release');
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

test('an ignored file inside a folder where the incoming side adds a file refuses the merge, and its bytes stay', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'p', 'a file where release has a folder\n'); save(r, 'topic'); },
    release: (r) => { put(r, '.gitignore', 'p/mine.env\n'); save(r, 'release'); },
  });
  put(root, 'p/mine.env', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /\bp\b/);
  assert.equal(readFileSync(join(root, 'p', 'mine.env'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
});

/** `repo`, with the project one folder below the repository's top: the root answered is `proj/`, holding f1.txt. */
function subRepo(t, { topic = () => {}, release = () => {}, folder = 'proj' } = {}) {
  const top = scratch('cad-merges-sub-', t);
  const root = join(top, folder);
  git(top, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'base');
  git(top, 'switch', '-q', '-c', 'topic');
  topic(top);
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'topic');
  git(top, 'switch', '-q', '-c', 'release', 'main');
  release(top);
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'release');
  return root;
}

test('in a project below the repository\'s top, an ignored file at a path the incoming side tracks refuses the merge, and its bytes stay', (t) => {
  const root = subRepo(t, {
    topic: (top) => put(top, 'proj/secret.env', 'tracked by topic\n'),
    release: (top) => put(top, 'proj/.gitignore', 'secret.env\n'),
  });
  put(root, 'secret.env', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /\bsecret\.env\b.*from the project's folder/);
  assert.equal(readFileSync(join(root, 'secret.env'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(existsSync(join(root, '..', '.git', 'MERGE_HEAD')), false);
});

test('in a project below the repository\'s top, an ignored file outside it that the incoming side tracks refuses the merge, and its bytes stay', (t) => {
  const root = subRepo(t, {
    topic: (top) => put(top, 'outside.env', 'tracked by topic\n'),
    release: (top) => put(top, '.gitignore', 'outside.env\n'),
  });
  put(join(root, '..'), 'outside.env', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /\.\.\/outside\.env/);
  assert.equal(readFileSync(join(root, '..', 'outside.env'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
});

// --- the guard's holes the diff review of plan 4 found (9.1-4) ---

test('a file/directory conflict that moves a file to <path>~HEAD refuses the merge when an ignored file holds that name, and its bytes stay', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'slot/child', 'dir on topic\n'); save(r, 'topic'); },
    release: (r) => { put(r, 'slot', 'a file on release\n'); put(r, '.gitignore', 'slot~*\n'); save(r, 'release'); },
  });
  put(root, 'slot~HEAD', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /slot~HEAD/);
  assert.equal(readFileSync(join(root, 'slot~HEAD'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
});

test('a file/directory conflict that moves the incoming file to <path>~<commit> refuses the merge when an ignored file holds that name, and its bytes stay', (t) => {
  const root = repo(t, {
    topic: (r) => { put(r, 'slot', 'a file on topic\n'); save(r, 'topic'); },
    release: (r) => { put(r, 'slot/child', 'dir on release\n'); put(r, '.gitignore', 'slot~*\n'); save(r, 'release'); },
  });
  const named = `slot~${sha(root, 'topic')}`;
  put(root, named, 'secret of mine\n');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.equal(readFileSync(join(root, named), 'utf8'), 'secret of mine\n');
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
});

test('a file/directory conflict whose conflict name is past the tenth taken one refuses the merge when an ignored file holds it, and its bytes stay', (t) => {
  const taken = ['slot~HEAD', ...Array.from({ length: 10 }, (_, n) => `slot~HEAD_${n}`)];
  const root = repo(t, {
    topic: (r) => { put(r, 'slot/child', 'dir on topic\n'); save(r, 'topic'); },
    release: (r) => {
      put(r, 'slot', 'a file on release\n');
      for (const name of taken) put(r, name, 'tracked on release\n');
      save(r, 'release');
      put(r, '.gitignore', 'slot~*\n');
      save(r, 'release ignores the names');
    },
  });
  put(root, 'slot~HEAD_10', 'secret of mine\n');
  const before = sha(root, 'HEAD');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /slot~HEAD_10/);
  assert.equal(readFileSync(join(root, 'slot~HEAD_10'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
});

test('where the filesystem folds case, an ignored file that differs from an incoming path only in case refuses the merge', (t) => {
  // core.ignorecase stands in for the volume here: a folding volume finds Build.cache for build.cache, and this volume doesn't, so the guard has to look by name
  const root = repo(t, {
    topic: (r) => { put(r, 'build.cache', 'tracked by topic\n'); save(r, 'topic'); },
    release: (r) => { put(r, '.gitignore', 'Build.cache\n'); save(r, 'release'); },
  });
  git(root, 'config', 'core.ignorecase', 'true');
  put(root, 'Build.cache', 'secret of mine\n');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /Build\.cache/);
  assert.equal(readFileSync(join(root, 'Build.cache'), 'utf8'), 'secret of mine\n');
});

test('where two branches merged each other\'s side commits, an ignored file at a path the merge adds relative to either best base refuses the merge', (t) => {
  const root = scratch('cad-crisscross-', t);
  git(root, 'init', '-q', '-b', 'release');
  put(root, 'f1.txt', 'one\n');
  put(root, 'f2.txt', 'two\n');
  save(root, 'base');
  git(root, 'switch', '-q', '-c', 'x');
  git(root, 'rm', '-q', 'f1.txt');
  save(root, 'x drops f1');
  git(root, 'switch', '-q', '-c', 'y', 'release');
  git(root, 'rm', '-q', 'f2.txt');
  save(root, 'y drops f2');
  const [x, y] = [sha(root, 'x'), sha(root, 'y')];
  git(root, 'switch', '-q', 'release');
  git(root, 'merge', '-q', '--no-ff', '-m', 'release takes x and y', x, y);
  put(root, '.gitignore', 'f1.txt\nf2.txt\n');
  save(root, 'release ignores both');
  git(root, 'switch', '-q', '-c', 'sprint', y);
  git(root, 'merge', '-q', '--no-ff', '--no-commit', x);
  git(root, 'checkout', '-q', x, '--', 'f2.txt');
  git(root, 'checkout', '-q', 'release~1^1', '--', 'f1.txt');
  git(root, 'commit', '-q', '-m', 'sprint takes both back');
  git(root, 'switch', '-q', 'release');
  assert.equal(git(root, 'merge-base', '--all', 'release', 'sprint').split('\n').length, 2);
  put(root, 'f1.txt', 'secret one\n');
  put(root, 'f2.txt', 'secret two\n');
  const before = sha(root, 'HEAD');
  const r = mergeInto(root, { into: 'release', sha: sha(root, 'sprint'), name: 'sprint' });
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /f1\.txt/);
  assert.match(r.detail, /f2\.txt/);
  assert.equal(readFileSync(join(root, 'f1.txt'), 'utf8'), 'secret one\n');
  assert.equal(readFileSync(join(root, 'f2.txt'), 'utf8'), 'secret two\n');
  assert.equal(sha(root, 'HEAD'), before);
});

test('a repository whose path holds a line feed is read whole, so an ignored file there refuses the merge', (t) => {
  const outer = scratch('cad-merges-lf-', t);
  const root = join(outer, 'one\ntwo');
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  save(root, 'base');
  git(root, 'switch', '-q', '-c', 'topic');
  put(root, 'local.env', 'tracked by topic\n');
  save(root, 'topic');
  git(root, 'switch', '-q', '-c', 'release', 'main');
  put(root, '.gitignore', 'local.env\n');
  save(root, 'release');
  put(root, 'local.env', 'secret of mine\n');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.equal(readFileSync(join(root, 'local.env'), 'utf8'), 'secret of mine\n');
});

test('a project folder whose name starts with a space is read from where it is, so the branch\'s change under it is seen', (t) => {
  const root = subRepo(t, { folder: ' proj', topic: (top) => put(top, ' proj/sub/new.txt', 'from topic\n'), release: (top) => put(top, 'elsewhere.txt', 'on release\n') });
  const r = changedSince(root, { tip: sha(root, 'topic'), dir: 'sub' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.files.map((f) => f.path), ['new.txt']);
});

test('under diff.relative, a project below the repository\'s top still has its guard looked up from the top', (t) => {
  const root = subRepo(t, {
    topic: (top) => put(top, 'proj/secret.env', 'tracked by topic\n'),
    release: (top) => put(top, 'proj/.gitignore', 'secret.env\n'),
  });
  git(root, 'config', 'diff.relative', 'true');
  put(root, 'secret.env', 'secret of mine\n');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.equal(readFileSync(join(root, 'secret.env'), 'utf8'), 'secret of mine\n');
});

test('under diff.relative, a collision in a project below the repository\'s top names its file from the project\'s folder', (t) => {
  const root = subRepo(t, {
    topic: (top) => put(top, 'proj/f1.txt', lines('topic')),
    release: (top) => put(top, 'proj/f1.txt', lines('release')),
  });
  git(root, 'config', 'diff.relative', 'true');
  const r = merge(root);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']], JSON.stringify(r));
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
  gd(dir, 'switch', '-q', 'release/v5.0');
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
    const before = gd(dir, 'rev-parse', 'release/v5.0');
    const r = back(dir);
    assert.deepEqual([r.ok, r.reason], [false, 'not-accepted'], `${status}/${review}: ${JSON.stringify(r)}`);
    assert.ok(r.detail && r.hint);
    assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
  }
});

test('merge-back merges an accepted sprint into the release branch, and a second call has nothing to merge', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.branch, r.release_branch], [true, true, 'cadence/sprint-1', 'release/v5.0'], JSON.stringify(r));
  gd(dir, 'merge-base', '--is-ancestor', gd(dir, 'rev-parse', 'cadence/sprint-1'), 'release/v5.0');
  const again = back(dir);
  assert.deepEqual([again.ok, again.merged], [true, false]);
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), r.commit);
});

test('merge-back from any other branch refuses and names the release branch to switch to', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  gd(dir, 'switch', '-q', 'main');
  const before = gd(dir, 'rev-parse', 'release/v5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'wrong-branch']);
  assert.match(r.hint, /git switch release\/v5\.0/);
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
});

test('merge-back answers a collision with exactly the conflicted path, and the release branch does not move', (t) => {
  const dir = sprintProject(t, {
    sprint: (r) => { put(r, 'f1.txt', lines('sprint')); save(r, 'sprint edit'); },
    release: (r) => { put(r, 'f1.txt', lines('release')); save(r, 'release edit'); },
  });
  setSprint(dir, 'in-review', 'accepted');
  const before = gd(dir, 'rev-parse', 'release/v5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']]);
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
  assert.equal(gd(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(existsSync(join(dirname(dir), '.git', 'MERGE_HEAD')), false);
});

// --- with the planning records committed (D-10): the outcome is written and committed on the sprint's branch, and merge-back judges that copy ---

/** `startedAgile` with the project one folder below the scratch folder, which is where the repository goes: its planning folder. */
function startedBelow(prefix, t) {
  const dir = answerSetup(join(scratch(prefix, t), 'proj', '.planning'));
  assert.equal(agileCli(dir, 'start').ok, true);
  return dir;
}
const keep = (dir, msg) => { gd(dir, 'add', '-A', '--', '.planning'); gd(dir, 'commit', '-q', '-m', msg); };
/**
 * A project whose `.planning/` is tracked: sprint 1 is planned and committed on the release branch, its branch is made and named in its record there,
 * and on that branch the sprint goes to in-review (committed) and, with `outcome`, takes `accepted` and commits it. With `planned` false the sprint's record is
 * first committed on the sprint's branch, so the release branch's worktree has no copy of it. HEAD ends on the release branch,
 * where the working copy of the sprint's record still reads planned and names no branch.
 */
function trackedProject(t, { sub = false, outcome = true, planned = true, onSprint = () => {}, onRelease = () => {}, onBase = () => {} } = {}) {
  const dir = sub ? startedBelow('cad-mergeback-tracked-', t) : startedAgile('cad-mergeback-tracked-', t);
  const root = dirname(dir);
  git(sub ? dirname(root) : root, 'init', '-q', '-b', 'main');
  put(root, 'f1.txt', lines('base'));
  gd(dir, 'add', 'f1.txt');
  gd(dir, 'commit', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  gd(dir, 'switch', '-q', 'release/v5.0');
  assert.equal(agileCli(dir, 'epic', 'add', '--payload', payloadFile(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-02', stories: [] })).ok, true);
  onBase(dir);
  if (planned) keep(dir, 'plan sprint 1');
  else { gd(dir, 'add', '-A', '--', '.planning', ':(exclude).planning/agile/sprints'); gd(dir, 'commit', '-q', '-m', 'plan, but not the sprint'); }
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  workOn(root);
  onSprint(dir);
  keep(dir, 'review sprint 1: in review');
  if (outcome) {
    assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
    keep(dir, 'docs: review sprint 1');
  }
  gd(dir, 'switch', '-q', 'release/v5.0');
  onRelease(dir);
  return dir;
}
const recordOn = (dir, branch) => JSON.parse(gd(dir, 'show', `${branch}:.planning/agile/sprints/1/sprint.json`));

test('with the records committed, merge-back judges the sprint branch\'s own copy, and afterwards the release branch\'s record reads in-review and accepted', (t) => {
  const dir = trackedProject(t);
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.status, 'planned');
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.branch, r.release_branch], [true, true, 'cadence/sprint-1', 'release/v5.0'], JSON.stringify(r));
  const now = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([now.status, now.review], ['in-review', 'accepted']);
  assert.deepEqual(recordOn(dir, 'release/v5.0'), now);
  const again = back(dir);
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
});

test('an outcome written on the sprint\'s branch and not committed is refused not-accepted, the hint names the commit, and the release branch does not move', (t) => {
  const dir = trackedProject(t, { outcome: false });
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  gd(dir, 'stash', '-q');
  gd(dir, 'switch', '-q', 'release/v5.0');
  const before = gd(dir, 'rev-parse', 'release/v5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'not-accepted'], JSON.stringify(r));
  assert.match(r.hint, /commit/);
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
});

test('a branch whose committed copy does not name it, with a working record that names none, is refused as before', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  const file = sprintFile(join(dir, 'agile'), 1);
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), status: 'in-review', review: 'accepted', branch: '' }, null, 2)}\n`);
  gd(dir, 'add', '-f', file);
  gd(dir, 'commit', '-q', '-m', 'copy that names no branch');
  gd(dir, 'switch', '-q', 'release/v5.0');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${gd(dir, 'show', 'cadence/sprint-1:.planning/agile/sprints/1/sprint.json')}\n`);
  const before = gd(dir, 'rev-parse', 'release/v5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'no-sprint-branch'], JSON.stringify(r));
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
});

test('with the records committed, a sprint whose record exists only on its branch is judged from the branch\'s copy', (t) => {
  const dir = trackedProject(t, { planned: false });
  assert.equal(existsSync(sprintFile(join(dir, 'agile'), 1)), false);
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged], [true, true], JSON.stringify(r));
  assert.deepEqual([recordOn(dir, 'release/v5.0').status, recordOn(dir, 'release/v5.0').review], ['in-review', 'accepted']);
});

test('a sprint with no record in the worktree and none on its branch is refused no-record', (t) => {
  const dir = trackedProject(t, { planned: false });
  gd(dir, 'branch', '-q', '-D', 'cadence/sprint-1');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'no-record'], JSON.stringify(r));
});

// --- a stopped review (D-26): `step` answers review until the accepted sprint is merged, and `sprint standing` says where it stands ---

const stepOf = (dir) => agileCli(dir, 'step');
const standingOf = (dir) => agileCli(dir, 'sprint', 'standing', '--id', '1');
/** Every file under the agile folder with its bytes, and every ref: what a read-only call must leave as it was. */
function digest(dir) {
  const walk = (rel) => readdirSync(join(dir, rel)).sort().flatMap((name) => {
    const p = `${rel}/${name}`;
    return lstatSync(join(dir, p)).isDirectory() ? walk(p) : [`${p}\n${readFileSync(join(dir, p), 'utf8')}`];
  });
  return `${walk('agile').join('\n')}\n${gd(dir, 'for-each-ref')}`;
}
/** The sprint's branch and the release branch changed one file two ways, so the merge-back collides. */
const clash = (dir) => {
  const root = dirname(dir);
  put(root, 'sprint.txt', 'the release branch wrote this\n');
  save(root, 'release edit');
};

test('records not tracked: step answers review once the outcome is recorded, until the merge-back is made', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['review', 'no-outcome']);
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  const before = digest(dir);
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['review', 1]);
  const at = standingOf(dir);
  assert.deepEqual([at.ok, at.standing, at.outcome, at.branch, at.release_branch, at.next, at.landing], [true, 'accepted-not-merged', 'accepted', 'cadence/sprint-1', 'release/v5.0', null, null]);
  assert.equal(digest(dir), before);
  assert.equal(back(dir).merged, true);
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['retrospective', 'finished']);
  assert.equal(digest(dir).includes('"review": "accepted"'), true);
});

test('records tracked: an accepted outcome committed on the sprint\'s branch makes step answer review from the release branch, through a collision, until the merge is made', (t) => {
  const dir = trackedProject(t);
  const root = dirname(dir);
  assert.equal(agileCli(dir, 'sprint', 'show', '--id', '1').record.status, 'planned');
  const got = stepOf(dir);
  assert.deepEqual([got.step, got.sprint], ['review', 1]);
  const at = standingOf(dir);
  assert.deepEqual([at.standing, at.branch, at.outcome], ['accepted-not-merged', 'cadence/sprint-1', 'accepted']);
  clash(dir);
  const refused = back(dir);
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'collision', ['sprint.txt']]);
  assert.equal(stepOf(dir).step, 'review');
  assert.equal(standingOf(dir).standing, 'accepted-not-merged');
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(stepOf(dir).step, 'review');
  assert.throws(() => gd(dir, 'merge', '-q', 'release/v5.0'));
  put(root, 'sprint.txt', 'settled\n');
  gd(dir, 'add', 'sprint.txt');
  gd(dir, '-c', 'core.editor=true', 'commit', '-q', '--no-edit');
  assert.equal(stepOf(dir).step, 'review');
  gd(dir, 'switch', '-q', 'release/v5.0');
  const merged = back(dir);
  assert.deepEqual([merged.ok, merged.merged], [true, true], JSON.stringify(merged));
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['retrospective', 'finished']);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['retrospective', 'finished']);
  gd(dir, 'switch', '-q', 'release/v5.0');
  gd(dir, 'branch', '-q', '-D', 'cadence/sprint-1');
  assert.equal(stepOf(dir).step, 'retrospective');
});

test('a merged sprint whose branch was then deleted with git branch -D answers retrospective, and an unmerged one with no branch does too', (t) => {
  const dir = trackedProject(t);
  assert.equal(back(dir).merged, true);
  gd(dir, 'branch', '-q', '-D', 'cadence/sprint-1');
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['retrospective', 'finished']);
});

test('a release branch with no local ref leaves an accepted, unmerged sprint reading review, and a merged-and-gone branch still finished', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  gd(dir, 'branch', '-D', 'release/v5.0');
  const at = standingOf(dir);
  assert.deepEqual([stepOf(dir).step, at.ok, at.standing, at.tip], ['review', true, 'accepted-not-merged', undefined]);
  assert.equal(back(dir).reason, 'no-release-branch');
  gd(dir, 'switch', '-q', 'main');
  gd(dir, 'branch', '-D', 'cadence/sprint-1');
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['retrospective', 'finished']);
});

test('a closed sprint reads finished from its record, even when git cannot list the release branch', (t) => {
  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'closed', 'accepted');
  const ok = standingOf(dir);
  assert.deepEqual([ok.ok, ok.standing, ok.outcome], [true, 'finished', 'accepted']);
  writeFileSync(join(dirname(dir), '.git', 'packed-refs'), 'not a ref line\n');
  const at = standingOf(dir);
  assert.deepEqual([at.ok, at.standing, at.outcome, at.next], [true, 'finished', 'accepted', null], JSON.stringify(at));
});

test('sprint standing says no outcome yet for a sprint in review that has none, naming the branch the release branch\'s record doesn\'t', (t) => {
  const dir = trackedProject(t, { outcome: false });
  const at = standingOf(dir);
  assert.deepEqual([at.ok, at.standing, at.outcome, at.next, at.branch], [true, 'no-outcome', '', null, 'cadence/sprint-1']);
  assert.equal(stepOf(dir).step, 'build');
});

test('sprint standing is refused for no --id, a bad one, a sprint with no record, and a project off the agile path', (t) => {
  const dir = trackedProject(t);
  const refused = (...args) => agileCli(dir, 'sprint', 'standing', ...args);
  assert.deepEqual([refused().ok, refused().reason], [false, 'missing-flag']);
  assert.deepEqual([refused('--id', 'x').ok, refused('--id', 'x').reason], [false, 'bad-id']);
  assert.equal(refused('--id', '7').ok, false);
  const off = join(scratch('cad-standing-off-', t), '.planning');
  mkdirSync(off, { recursive: true });
  const r = agileCli(off, 'sprint', 'standing', '--id', '1');
  assert.deepEqual([r.ok, r.reason], [false, 'not-agile']);
});

// --- a backlog both branches changed is combined by the merge (D-32) ---

const BACKLOG = '.planning/agile/backlog.json';
const capture = (dir, name) => {
  const body = payloadFile(dir, { name });
  const r = agileCli(dir, 'backlog', 'add', '--payload', body);
  assert.equal(r.ok, true, JSON.stringify(r));
  unlinkSync(body);
};
const itemNames = (dir) => agileCli(dir, 'backlog', 'show').record.filter((e) => e.record?.name !== undefined).map((e) => [e.id, e.record.name]);
/** An item captured on the sprint's branch and another on the release branch after the sprint's branch was made: both hold BL-1, under different names. */
const bothCaptured = {
  onSprint: (dir) => capture(dir, 'captured on the sprint'),
  onRelease: (dir) => { capture(dir, 'captured on the release'); keep(dir, 'release captures'); },
};

test('in a project below the repository\'s top, merge-back judges the sprint branch\'s committed record and makes the merge', (t) => {
  const dir = trackedProject(t, { sub: true });
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.branch, r.release_branch], [true, true, 'cadence/sprint-1', 'release/v5.0'], JSON.stringify(r));
  const now = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([now.status, now.review], ['in-review', 'accepted']);
});

test('in a project below the repository\'s top, merge-back settles a backlog both branches captured an item in, and reports no collision', (t) => {
  const dir = trackedProject(t, { sub: true, ...bothCaptured });
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.renumbered], [true, true, [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(r));
  assert.deepEqual(itemNames(dir), [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
});

test('merge-back combines a backlog both branches captured an item in: both stay, the sprint\'s under the next number, and the merge commit holds them', (t) => {
  const dir = trackedProject(t, bothCaptured);
  const [relTip, sprintTip] = [gd(dir, 'rev-parse', 'release/v5.0'), gd(dir, 'rev-parse', 'cadence/sprint-1')];
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.renumbered], [true, true, [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(r));
  assert.deepEqual(itemNames(dir), [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  assert.deepEqual(gd(dir, 'rev-list', '--parents', '--max-count=1', 'release/v5.0').split(' '), [r.commit, relTip, sprintTip]);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
  const now = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([now.status, now.review], ['in-review', 'accepted']);

  const bytes = readFileSync(join(dirname(dir), BACKLOG), 'utf8');
  const again = back(dir);
  assert.deepEqual([again.ok, again.merged, again.renumbered], [true, false, []], JSON.stringify(again));
  assert.equal(readFileSync(join(dirname(dir), BACKLOG), 'utf8'), bytes);
});

test('merge-back with a story cut from the renumbered item names the new number in the merge commit\'s copy of the story', (t) => {
  const dir = trackedProject(t, {
    ...bothCaptured,
    onSprint: (d) => {
      capture(d, 'captured on the sprint');
      const body = payloadFile(d, { stories: [{ delivers: 'cut delivers', acceptance: ['it works'], files: ['a.mjs'], builds_on: [] }] });
      const made = agileCli(d, 'backlog', 'cut', '--id', 'BL-1', '--payload', body);
      assert.equal(made.ok, true, JSON.stringify(made));
      unlinkSync(body);
    },
  });
  const file = '.planning/agile/stories/ST-1.json';
  const theirs = JSON.parse(gd(dir, 'show', `cadence/sprint-1:${file}`));
  assert.equal(theirs.item, 'BL-1');
  const r = back(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(JSON.parse(gd(dir, 'show', `release/v5.0:${file}`)), { ...theirs, item: 'BL-2' });
  assert.equal(gd(dir, 'status', '--porcelain'), '');
});

test('merge-back keeps both items when each branch captured the same sentence under the same number, and answers the renumbering', (t) => {
  const dir = trackedProject(t, {
    onSprint: (d) => capture(d, 'the same sentence'),
    onRelease: (d) => { capture(d, 'the same sentence'); keep(d, 'release captures'); },
  });
  assert.equal(gd(dir, 'show', `release/v5.0:${BACKLOG}`), gd(dir, 'show', `cadence/sprint-1:${BACKLOG}`));
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.renumbered], [true, true, [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(r));
  assert.deepEqual(itemNames(dir), [['BL-1', 'the same sentence'], ['BL-2', 'the same sentence']]);
});

test('merge-back with the same reorder made on both branches and no item added answers no renumbering and one copy of each entry', (t) => {
  const reorder = (d) => {
    const ids = agileCli(d, 'backlog', 'show').record.map((e) => e.id);
    assert.equal(ids.length >= 2, true, ids.join(','));
    assert.equal(agileCli(d, 'backlog', 'move', '--id', ids.at(-1), '--to', 'top').ok, true);
  };
  const dir = trackedProject(t, { onBase: (d) => { capture(d, 'first'); capture(d, 'second'); }, onSprint: reorder, onRelease: (d) => { reorder(d); keep(d, 'release reorders'); } });
  const want = gd(dir, 'show', `release/v5.0:${BACKLOG}`);
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.renumbered], [true, true, []], JSON.stringify(r));
  assert.equal(gd(dir, 'show', `release/v5.0:${BACKLOG}`), want);
  const ids = agileCli(dir, 'backlog', 'show').record.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('merge-back with a code file both branches changed on one line answers that collision alone, and nothing moves', (t) => {
  const dir = trackedProject(t, {
    onSprint: (d) => { capture(d, 'captured on the sprint'); put(dirname(d), 'f1.txt', lines('sprint')); save(dirname(d), 'sprint edit'); },
    onRelease: (d) => { capture(d, 'captured on the release'); put(dirname(d), 'f1.txt', lines('release')); save(dirname(d), 'release edit'); keep(d, 'release captures'); },
  });
  const before = gd(dir, 'rev-parse', 'release/v5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']], JSON.stringify(r));
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(dirname(dir), '.git', 'MERGE_HEAD')), false);
});

test('merge-back with an item added on the sprint\'s branch alone leaves the release branch\'s backlog the sprint\'s copy, byte for byte', (t) => {
  const dir = trackedProject(t, { onSprint: (d) => capture(d, 'captured on the sprint') });
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged, r.renumbered], [true, true, []], JSON.stringify(r));
  assert.equal(gd(dir, 'show', `release/v5.0:${BACKLOG}`), gd(dir, 'show', `cadence/sprint-1:${BACKLOG}`));
});

test('texts worked out against another commit than the one HEAD is at are refused, and the branch does not move', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const before = sha(root, 'HEAD');
  const r = mergeInto(root, { into: 'release', sha: sha(root, 'topic'), name: 'topic', settled: { at: sha(root, 'topic'), files: [{ path: 'f3.txt', text: 'settled\n' }] } });
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], JSON.stringify(r));
  assert.match(r.hint, /nothing was merged/);
  assert.equal(sha(root, 'HEAD'), before);
  assert.equal(status(root), '');
});

const editSprint = (dir, over) => {
  const file = sprintFile(join(dir, 'agile'), 1);
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...over }, null, 2)}\n`);
};

test('merge-back refuses a sprint record both branches changed that names a renumbered item, with that file listed and nothing moved', (t) => {
  const dir = trackedProject(t, {
    onSprint: (d) => { capture(d, 'captured on the sprint'); editSprint(d, { done_when: [{ item: 'BL-1', lines: ['it works'] }] }); },
    onRelease: (d) => { capture(d, 'captured on the release'); editSprint(d, { epic: '' }); keep(d, 'release captures and edits the sprint'); },
  });
  const before = gd(dir, 'rev-parse', 'release/v5.0');
  const r = back(dir);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'records-collision', ['.planning/agile/sprints/1/sprint.json']], JSON.stringify(r));
  assert.match(r.hint, /nothing was merged/);
  assert.equal(gd(dir, 'rev-parse', 'release/v5.0'), before);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(dirname(dir), '.git', 'MERGE_HEAD')), false);
});

test('merge-back keeps a sprint record both branches changed that names no renumbered item, for git to merge', (t) => {
  const dir = trackedProject(t, {
    onSprint: (d) => capture(d, 'captured on the sprint'),
    onRelease: (d) => { editSprint(d, { epic: '' }); keep(d, 'release edits the sprint'); },
  });
  const r = back(dir);
  assert.deepEqual([r.ok, r.merged], [true, true], JSON.stringify(r));
});

test('a merge whose files were worked out against the commit HEAD is at goes on with no file settled, and one worked out against another is refused', (t) => {
  const root = repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });
  const stale = sha(root, 'topic');
  const before = sha(root, 'HEAD');
  const r = mergeInto(root, { into: 'release', sha: stale, name: 'topic', settled: { at: stale, files: [] } });
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], JSON.stringify(r));
  assert.equal(sha(root, 'HEAD'), before);
  const ok = mergeInto(root, { into: 'release', sha: stale, name: 'topic', settled: { at: before, files: [] } });
  assert.deepEqual([ok.ok, ok.merged], [true, true], JSON.stringify(ok));
});

test('a release branch and a sprint branch that merged each other\'s side commits have no one commit they left at, and the four reads that need it refuse', (t) => {
  const root = scratch('cad-crisscross-', t);
  git(root, 'init', '-q', '-b', 'release');
  put(root, 'f.txt', 'base\n');
  save(root, 'base');
  git(root, 'switch', '-q', '-c', 'sprint');
  put(root, 'b.txt', 'b\n');
  save(root, 'b');
  git(root, 'switch', '-q', 'release');
  put(root, 'a.txt', 'a\n');
  save(root, 'a');
  const a = sha(root, 'HEAD');
  git(root, 'merge', '-q', '--no-ff', '-m', 'release takes b', 'sprint');
  git(root, 'switch', '-q', 'sprint');
  git(root, 'merge', '-q', '--no-ff', '-m', 'sprint takes a', a);
  git(root, 'switch', '-q', 'release');
  assert.equal(git(root, 'merge-base', '--all', 'release', 'sprint').split('\n').length, 2);
  const tip = sha(root, 'sprint');
  const answers = [copiesAt(root, { release: 'release', tip, path: 'f.txt' }), changedPaths(root, { release: 'release', tip, dir: '.' }), changedByBoth(root, { tip, dir: '.' }), changedSince(root, { tip, dir: '.' })];
  for (const r of answers) {
    assert.deepEqual([r.ok, r.reason], [false, 'ambiguous-base'], JSON.stringify(r));
    assert.match(r.hint, /nothing was merged/);
  }
});

// --- an accept's collision is settled on the sprint's branch, with the script's backlog in it (D-37) ---

const catchUp = (dir) => agileCli(dir, 'sprint', 'catch-up', '--id', '1');
/** Both branches captured an item (BL-1 under two names), and a code file changed on one line on each. */
const codeCollision = {
  onSprint: (d) => { capture(d, 'captured on the sprint'); put(dirname(d), 'f1.txt', lines('sprint')); save(dirname(d), 'sprint edit'); },
  onRelease: (d) => { capture(d, 'captured on the release'); put(dirname(d), 'f1.txt', lines('release')); save(dirname(d), 'release edit'); keep(d, 'release captures'); },
};
const unmerged = (dir) => gd(dir, 'diff', '--name-only', '--diff-filter=U');
const settleCode = (dir) => {
  put(dirname(dir), 'f1.txt', lines('settled'));
  gd(dir, 'add', 'f1.txt');
  gd(dir, 'commit', '-q', '--no-edit');
};

test('a code collision on an accept is settled by catch-up on the sprint\'s branch: the backlog is combined and staged, only the code file is left, and the merge-back after ends with both items', (t) => {
  const dir = trackedProject(t, codeCollision);
  const refused = back(dir);
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'collision', ['f1.txt']], JSON.stringify(refused));
  assert.match(refused.hint, /sprint catch-up --id 1/);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  const r = catchUp(dir);
  assert.deepEqual([r.ok, r.merged, r.open, r.files, r.renumbered], [true, false, true, ['f1.txt'], [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(r));
  assert.equal(unmerged(dir), 'f1.txt');
  const staged = gd(dir, 'show', `:${BACKLOG}`);
  assert.deepEqual(JSON.parse(staged).items.map((i) => [i.id, i.name]), [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  assert.equal(readFileSync(join(dirname(dir), BACKLOG), 'utf8').trim(), staged);

  settleCode(dir);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
  gd(dir, 'switch', '-q', 'release/v5.0');
  const merged = back(dir);
  assert.deepEqual([merged.ok, merged.merged, merged.renumbered], [true, true, []], JSON.stringify(merged));
  assert.deepEqual(itemNames(dir), [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
  assert.equal(stepOf(dir).step, 'retrospective');
});

test('catch-up with a story cut from the renumbered item commits a record that names the new number', (t) => {
  const dir = trackedProject(t, {
    ...codeCollision,
    onSprint: (d) => {
      codeCollision.onSprint(d);
      const body = payloadFile(d, { stories: [{ delivers: 'cut delivers', acceptance: ['it works'], files: ['a.mjs'], builds_on: [] }] });
      assert.equal(agileCli(d, 'backlog', 'cut', '--id', 'BL-1', '--payload', body).ok, true);
      unlinkSync(body);
    },
  });
  const file = '.planning/agile/stories/ST-1.json';
  const theirs = JSON.parse(gd(dir, 'show', `cadence/sprint-1:${file}`));
  assert.equal(theirs.item, 'BL-1');
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(catchUp(dir).open, true);
  settleCode(dir);
  assert.deepEqual(JSON.parse(gd(dir, 'show', `HEAD:${file}`)), { ...theirs, item: 'BL-2' });
});

test('catch-up with no other collision makes the merge, merge-back then ends with both items, and a second catch-up has nothing to bring in', (t) => {
  const dir = trackedProject(t, bothCaptured);
  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  const relTip = gd(dir, 'rev-parse', 'release/v5.0');
  const r = catchUp(dir);
  assert.deepEqual([r.ok, r.merged, r.open, r.files, r.renumbered], [true, true, false, [], [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(r));
  assert.deepEqual(gd(dir, 'rev-list', '--parents', '--max-count=1', 'HEAD').split(' ').slice(0, 1), [r.commit]);
  assert.equal(gd(dir, 'rev-list', '--parents', '--max-count=1', 'HEAD').split(' ')[2], relTip);
  assert.equal(gd(dir, 'status', '--porcelain'), '');
  const again = catchUp(dir);
  assert.deepEqual([again.ok, again.merged, again.open, again.commit], [true, false, false, null], JSON.stringify(again));
  gd(dir, 'switch', '-q', 'release/v5.0');
  const merged = back(dir);
  assert.deepEqual([merged.ok, merged.merged], [true, true], JSON.stringify(merged));
  assert.deepEqual(itemNames(dir), [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
});

test('catch-up is refused from the release branch, for a sprint that is not accepted and with a tracked file changed, and nothing moves', (t) => {
  const moved = (dir) => `${gd(dir, 'for-each-ref')}\n${gd(dir, 'status', '--porcelain')}`;
  const dir = trackedProject(t, codeCollision);
  let before = moved(dir);
  const away = catchUp(dir);
  assert.deepEqual([away.ok, away.reason], [false, 'wrong-branch'], JSON.stringify(away));
  assert.match(away.hint, /git switch cadence\/sprint-1/);
  assert.equal(moved(dir), before);

  gd(dir, 'switch', '-q', 'cadence/sprint-1');
  put(dirname(dir), 'f1.txt', 'my own edit\n');
  before = moved(dir);
  const dirty = catchUp(dir);
  assert.deepEqual([dirty.ok, dirty.reason], [false, 'dirty-tree'], JSON.stringify(dirty));
  assert.equal(moved(dir), before);
  assert.equal(readFileSync(join(dirname(dir), 'f1.txt'), 'utf8'), 'my own edit\n');

  const open = trackedProject(t, { ...codeCollision, outcome: false });
  gd(open, 'switch', '-q', 'cadence/sprint-1');
  before = moved(open);
  const early = catchUp(open);
  assert.deepEqual([early.ok, early.reason], [false, 'not-accepted'], JSON.stringify(early));
  assert.equal(moved(open), before);

  for (const [args, reason] of [[[], 'missing-flag'], [['--id', 'x'], 'bad-id']]) {
    const got = agileCli(dir, 'sprint', 'catch-up', ...args);
    assert.deepEqual([got.ok, got.reason], [false, reason], JSON.stringify(got));
  }
});

test('a commit added to an accepted sprint\'s branch after its merge does not reopen the review, with the records committed or not', (t) => {
  for (const tracked of [true, false]) {
    const dir = tracked ? trackedProject(t) : sprintProject(t, { sprint: workOn });
    if (!tracked) {
      setSprint(dir, 'in-review', 'accepted');
      const file = join(dir, 'config.json');
      writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
    }
    const root = dirname(dir);
    assert.equal(back(dir).merged, true, `tracked ${tracked}`);
    gd(dir, 'switch', '-q', 'cadence/sprint-1');
    put(root, 'later.txt', 'added after the merge\n');
    save(root, 'later work');
    gd(dir, 'switch', '-q', 'release/v5.0');
    assert.throws(() => gd(dir, 'merge-base', '--is-ancestor', 'cadence/sprint-1', 'release/v5.0'));
    const at = standingOf(dir);
    assert.deepEqual([stepOf(dir).step, at.standing], ['retrospective', 'finished'], `tracked ${tracked}: ${JSON.stringify(at)}`);
  }
});

test('a fix story is refused for a sprint whose branch was merged back, so the old merge never stands for the fix work, and goes in while the sprint is only accepted', (t) => {
  const fix = (d) => agileCli(d, 'sprint', 'fix-story', '--id', '1', '--payload', payloadFile(d, { delivers: 'the fix', acceptance: ['it holds'], files: ['fix.mjs'], builds_on: [], size: 'S' }));
  const open = sprintProject(t, { sprint: workOn });
  setSprint(open, 'in-review', 'accepted');
  const ok = fix(open);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual([ok.sprint.status, ok.sprint.review], ['building', '']);

  const dir = sprintProject(t, { sprint: workOn });
  setSprint(dir, 'in-review', 'accepted');
  assert.equal(back(dir).merged, true);
  const before = digest(dir);
  const r = fix(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'already-merged'], JSON.stringify(r));
  assert.match(r.detail, /merged back/);
  assert.match(r.hint, /nothing was written/);
  assert.equal(digest(dir), before);
  assert.equal(standingOf(dir).standing, 'finished');
});

/** An accepted sprint, in review, with its record written straight in, in a project that tracks no records. */
function acceptedUntracked(t, o) {
  const dir = sprintProject(t, o);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  return dir;
}

test('a sprint and the release branch that each merged a third branch\'s commit, the sprint never merged back, read accepted-not-merged until the merge-back is made', (t) => {
  const dir = acceptedUntracked(t, {
    sprint: (r) => {
      workOn(r);
      git(r, 'switch', '-q', '-c', 'third', 'release/v5.0');
      put(r, 'third.txt', 'third\n');
      save(r, 'third');
      git(r, 'switch', '-q', 'cadence/sprint-1');
      git(r, 'merge', '--no-ff', '-q', '-m', 'the sprint takes third', 'third');
    },
    release: (r) => git(r, 'merge', '--no-ff', '-q', '-m', 'the release takes third', 'third'),
  });
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['review', 'accepted-not-merged']);
  assert.equal(back(dir).merged, true);
  assert.deepEqual([stepOf(dir).step, standingOf(dir).standing], ['retrospective', 'finished']);
});

test('the merge read for an accepted sprint is made against the release tip commit it read, never the branch name again', (t) => {
  const dir = acceptedUntracked(t, { sprint: workOn });
  const bin = scratch('cad-gitshim-', t);
  const log = join(bin, 'calls.log');
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.equal(standingOf(dir).standing, 'accepted-not-merged');
  } finally {
    process.env.PATH = path;
  }
  const reads = readFileSync(log, 'utf8').split('\n').filter((c) => c.includes('--merges'));
  assert.equal(reads.length, 1, reads.join('\n'));
  assert.ok(reads[0].includes(gd(dir, 'rev-parse', 'release/v5.0')), reads[0]);
  assert.equal(reads[0].includes('refs/heads/release/v5.0'), false, reads[0]);
});

/** A hook script in `dir`, run by git as `name`. */
const hook = (dir, name, body) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
/** The release merge as the release call makes it: judged against HEAD, made onto it. */
const judgedMerge = (root) => mergeInto(root, { into: 'release', sha: sha(root, 'topic'), name: 'topic', intoAt: sha(root, 'HEAD'), subject: 'Release 1.0.0: merge topic into release' });
const hookRepo = (t) => repo(t, { topic: (r) => { put(r, 'f3.txt', 'x'); save(r, 'topic work'); } });

test('a merge made onto a judged commit is refused by name, trial aborted and the branch unmoved, when a pre-merge-commit hook fails', (t) => {
  const root = hookRepo(t);
  hook(join(root, '.git', 'hooks'), 'pre-merge-commit', 'echo "secret found" >&2; exit 1');
  const before = sha(root, 'HEAD');
  const got = judgedMerge(root);
  assert.deepEqual([got.ok, got.reason], [false, 'hook-refused'], JSON.stringify(got));
  assert.match(got.detail, /pre-merge-commit/);
  assert.match(got.detail, /secret found/);
  assert.match(got.hint, /nothing was merged/);
  assert.deepEqual([sha(root, 'HEAD'), status(root)], [before, '']);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
  assert.equal(existsSync(join(root, 'f3.txt')), false);
});

test('a failing commit-msg hook refuses the same way, found through core.hooksPath', (t) => {
  const root = hookRepo(t);
  const dir = scratch('cad-merges-hooks-', t);
  git(root, 'config', 'core.hooksPath', dir);
  hook(dir, 'commit-msg', 'grep -q "Release" "$1" && { echo "no release merges" >&2; exit 1; }; exit 0');
  const before = sha(root, 'HEAD');
  const got = judgedMerge(root);
  assert.deepEqual([got.ok, got.reason], [false, 'hook-refused'], JSON.stringify(got));
  assert.match(got.detail, /commit-msg/);
  assert.match(got.hint, /nothing was merged/);
  assert.deepEqual([sha(root, 'HEAD'), status(root)], [before, '']);
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
  assert.equal(git(root, 'rev-list', '--merges', '--count', 'release'), '0');
});

test('passing hooks run in a merge commit\'s order, commit-msg\'s rewrite of the message is the commit\'s, and the merge lands', (t) => {
  const root = hookRepo(t);
  const dir = join(root, '.git', 'hooks');
  const log = join(root, '.git', 'hooks-ran');
  for (const name of ['pre-merge-commit', 'prepare-commit-msg', 'post-commit', 'post-merge']) hook(dir, name, `echo "${name} $*" | sed "s|/.*/||" >> '${log}'`);
  hook(dir, 'commit-msg', `echo commit-msg >> '${log}'; printf '\\nChecked-by: hook\\n' >> "$1"`);
  const before = sha(root, 'HEAD');
  const got = judgedMerge(root);
  assert.deepEqual([got.ok, got.merged, got.commit], [true, true, sha(root, 'HEAD')], JSON.stringify(got));
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map((l) => l.trim()), ['pre-merge-commit', 'prepare-commit-msg COMMIT_EDITMSG merge', 'commit-msg', 'post-commit', 'post-merge 0']);
  assert.deepEqual(git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1), [before, sha(root, 'topic')]);
  assert.match(git(root, 'log', '-1', '--format=%B'), /^Release 1\.0\.0: merge topic into release\n\nChecked-by: hook$/);
  assert.equal(status(root), '');
});
