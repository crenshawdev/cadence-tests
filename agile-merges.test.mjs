// Zero-dep tests for the shared merge into the release branch: its merge commit, its stop on a collision and the three refusals that keep a trial from running where it can't be undone.
// Run: node --test tests/agile-merges.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { changedSince, mergeInto } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, scratch } from './planning.test.mjs';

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
