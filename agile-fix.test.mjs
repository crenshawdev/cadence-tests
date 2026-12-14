// Zero-dep tests for the agile path's fix calls: a fix's branch made off main, and main pulled into the release branch.
// Run: node --test tests/agile-fix.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { WHO, agileCli, answerSetup, scratch, startedAgile } from './planning.test.mjs';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const tip = (dir, branch) => git(dir, 'rev-parse', `refs/heads/${branch}`);
const heads = (dir) => git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads');
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
const lines = (mid) => `one\n${mid}\nthree\n`;
/** One commit that writes `files` on the branch HEAD is on; .planning stays out of it. */
function save(dir, files, msg) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dirname(dir), name)), { recursive: true });
    writeFileSync(join(dirname(dir), name), text);
  }
  git(dir, 'add', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', msg);
}

/** A started agile project in a repository on main with f1.txt, the release branch made at main and moved two commits ahead; HEAD on the release branch. */
function project(t, { release_branch_name } = {}) {
  const dir = startedAgile('cad-fix-', t);
  if (release_branch_name === null) {
    const file = join(dir, 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    delete cfg.git.release_branch_name;
    writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  }
  git(dir, 'init', '-q', '-b', 'main');
  save(dir, { 'f1.txt': lines('base') }, 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, release_branch_name !== null);
  if (release_branch_name === null) return dir;
  git(dir, 'switch', '-q', 'release/v5.0');
  save(dir, { 'r1.txt': 'one' }, 'release one');
  save(dir, { 'r2.txt': 'two' }, 'release two');
  return dir;
}

test('a fix\'s branch is made at main\'s commit, not the release branch\'s, and HEAD stays', (t) => {
  const dir = project(t);
  const r = agileCli(dir, 'fix-branch', '--slug', 'login-timeout');
  assert.deepEqual([r.ok, r.branch, r.from], [true, 'cadence/fix-login-timeout', 'main'], JSON.stringify(r));
  assert.equal(tip(dir, 'cadence/fix-login-timeout'), tip(dir, 'main'));
  assert.notEqual(tip(dir, 'cadence/fix-login-timeout'), tip(dir, 'release/v5.0'));
  assert.equal(head(dir), 'release/v5.0');
});

test('a second call with the same slug refuses, and the branch stays where it was', (t) => {
  const dir = project(t);
  assert.equal(agileCli(dir, 'fix-branch', '--slug', 'login-timeout').ok, true);
  git(dir, 'switch', '-q', 'cadence/fix-login-timeout');
  save(dir, { 'fix.txt': 'fix' }, 'the fix');
  git(dir, 'switch', '-q', 'release/v5.0');
  const at = tip(dir, 'cadence/fix-login-timeout');
  const r = agileCli(dir, 'fix-branch', '--slug', 'login-timeout');
  assert.deepEqual([r.ok, r.reason], [false, 'branch-taken']);
  assert.ok(r.detail && r.hint);
  assert.equal(tip(dir, 'cadence/fix-login-timeout'), at);
});

test('a fix branch main already holds is refused with agile.mjs pull-in as what is left, and one main does not hold, or that has no commit yet, keeps the old hint', (t) => {
  const dir = project(t);
  const refused = (slug) => {
    const before = heads(dir);
    const r = agileCli(dir, 'fix-branch', '--slug', slug);
    assert.deepEqual([r.ok, r.reason], [false, 'branch-taken'], JSON.stringify(r));
    assert.equal(heads(dir), before);
    return r.hint;
  };
  for (const slug of ['merged', 'unmerged', 'empty']) assert.equal(agileCli(dir, 'fix-branch', '--slug', slug).ok, true);
  for (const slug of ['merged', 'unmerged']) {
    git(dir, 'switch', '-q', `cadence/fix-${slug}`);
    save(dir, { [`${slug}.txt`]: slug }, `fix: ${slug}`);
  }
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '--no-ff', '-q', '-m', 'fix: merge the merged one', 'cadence/fix-merged');
  git(dir, 'switch', '-q', 'release/v5.0');
  assert.match(refused('merged'), /agile\.mjs pull-in/);
  assert.match(refused('merged'), /delete the branch cadence\/fix-merged/);
  for (const slug of ['unmerged', 'empty']) {
    const hint = refused(slug);
    assert.match(hint, /finish that fix, or give the task another name/);
    assert.doesNotMatch(hint, /pull-in/);
  }
});

test('a slug that is not lowercase letters and digits with single dashes is refused and nothing is made', (t) => {
  const dir = project(t);
  const before = heads(dir);
  for (const slug of ['-x', 'a..b', 'A b', '', 'a--b', 'x-']) {
    const r = agileCli(dir, 'fix-branch', '--slug', slug);
    assert.equal(r.ok, false, JSON.stringify(slug));
    assert.equal(heads(dir), before, JSON.stringify(slug));
  }
});

test('with no release open the fix-branch call still makes the fix from main and the pull-in merges nothing; an old-path project is refused', (t) => {
  const bare = project(t, { release_branch_name: null });
  const made = agileCli(bare, 'fix-branch', '--slug', 'x');
  assert.deepEqual([made.ok, made.branch, made.from], [true, 'cadence/fix-x', 'main'], JSON.stringify(made));
  assert.equal(tip(bare, 'cadence/fix-x'), tip(bare, 'main'));
  const before = heads(bare);
  const pulled = agileCli(bare, 'pull-in');
  assert.deepEqual([pulled.ok, pulled.branch, pulled.merged], [true, null, false], JSON.stringify(pulled));
  assert.equal(heads(bare), before);
  const old = answerSetup(join(scratch('cad-fix-old-', t), '.planning'));
  git(old, 'init', '-q', '-b', 'main');
  save(old, { 'f1.txt': 'x' }, 'root');
  assert.deepEqual([agileCli(old, 'fix-branch', '--slug', 'x').ok, heads(old).includes('cadence/fix-')], [false, false]);
});

/** A fix made on its branch with `files`, merged into main by the test with git merge, HEAD back on the release branch. */
function fixedMain(dir, files) {
  assert.equal(agileCli(dir, 'fix-branch', '--slug', 'login-timeout').ok, true);
  git(dir, 'switch', '-q', 'cadence/fix-login-timeout');
  save(dir, files, 'the fix');
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'merge the fix', 'cadence/fix-login-timeout');
  git(dir, 'switch', '-q', 'release/v5.0');
}

test('the pull-in merges main, with its fix, into the release branch, and a second call has nothing to merge', (t) => {
  const dir = project(t);
  fixedMain(dir, { 'fix.txt': 'fix' });
  const r = agileCli(dir, 'pull-in');
  assert.deepEqual([r.ok, r.merged, r.branch, r.from], [true, true, 'release/v5.0', 'main'], JSON.stringify(r));
  git(dir, 'merge-base', '--is-ancestor', tip(dir, 'cadence/fix-login-timeout'), 'release/v5.0');
  git(dir, 'merge-base', '--is-ancestor', tip(dir, 'main'), 'release/v5.0');
  const at = tip(dir, 'release/v5.0');
  const again = agileCli(dir, 'pull-in');
  assert.deepEqual([again.ok, again.merged], [true, false]);
  assert.equal(tip(dir, 'release/v5.0'), at);
});

test('the pull-in answers a collision with exactly the conflicted path and leaves the release branch as it was', (t) => {
  const dir = project(t);
  save(dir, { 'f1.txt': lines('sprint work') }, 'sprint work on the same lines');
  fixedMain(dir, { 'f1.txt': lines('fix'), 'fix.txt': 'second file' });
  const before = tip(dir, 'release/v5.0');
  const r = agileCli(dir, 'pull-in');
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['f1.txt']], JSON.stringify(r));
  assert.equal(tip(dir, 'release/v5.0'), before);
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(existsSync(join(dirname(dir), '.git', 'MERGE_HEAD')), false);
  assert.equal(existsSync(join(dirname(dir), 'fix.txt')), false);
});

test('the pull-in refuses and merges nothing with the release branch gone, and with HEAD on main', (t) => {
  const dir = project(t);
  fixedMain(dir, { 'fix.txt': 'fix' });
  git(dir, 'switch', '-q', 'main');
  const away = agileCli(dir, 'pull-in');
  assert.deepEqual([away.ok, away.reason], [false, 'wrong-branch']);
  assert.match(away.hint, /git switch release\/v5\.0/);
  const before = tip(dir, 'main');
  git(dir, 'branch', '-q', '-D', 'release/v5.0');
  const gone = agileCli(dir, 'pull-in');
  assert.deepEqual([gone.ok, gone.reason], [false, 'no-release-branch']);
  assert.equal(tip(dir, 'main'), before);
  assert.equal(head(dir), 'main');
});

const has = (dir, ancestor, branch) => {
  try { git(dir, 'merge-base', '--is-ancestor', ancestor, branch); return true; } catch { return false; }
};

/**
 * task.md's agile arm run by hand in its order, HEAD on the branch the run starts on: the two branch calls, one commit on the fix's branch, the
 * switch to main and the merge line, then the pull-in on the release branch and the switch back. `merge: false` leaves the merge line out, as a
 * refusing hook does; `beforeMerge` is main gaining a commit while the fix is made; `stopped` is what the arm reads when git stops the merge.
 */
function urgentFix(dir, { files = { 'fix.txt': 'fix' }, merge = true, beforeMerge = () => {} } = {}) {
  const start = head(dir);
  const release = agileCli(dir, 'release-branch');
  const fix = agileCli(dir, 'fix-branch', '--slug', 'second-fix');
  assert.deepEqual([release.ok, fix.ok], [true, true], JSON.stringify([release, fix]));
  git(dir, 'switch', '-q', fix.branch);
  save(dir, files, 'fix: the second fix');
  beforeMerge();
  git(dir, 'switch', '-q', fix.from);
  let stopped = null;
  if (merge) {
    try {
      git(dir, 'merge', '--no-ff', '-m', 'fix: merge the second fix', fix.branch);
    } catch {
      stopped = git(dir, 'diff', '--name-only', '--diff-filter=U');
      git(dir, 'merge', '--abort');
    }
  }
  git(dir, 'switch', '-q', release.branch);
  const pull = agileCli(dir, 'pull-in');
  git(dir, 'switch', '-q', start);
  return { fix, pull, stopped, start };
}

test('the arm\'s calls and git lines, in order, put the fix in main and main in the release branch, and HEAD ends where it started', (t) => {
  const dir = project(t);
  const run = urgentFix(dir);
  assert.equal(run.stopped, null);
  assert.deepEqual([has(dir, tip(dir, run.fix.branch), 'main'), has(dir, tip(dir, 'main'), 'release/v5.0'), head(dir)], [true, true, 'release/v5.0']);
  assert.equal(run.pull.ok, true, JSON.stringify(run.pull));
});

test('with the merge into main refused, the pull-in still brings main\'s earlier fix in, the fix stays on its branch, and HEAD ends where it started', (t) => {
  const dir = project(t);
  fixedMain(dir, { 'earlier.txt': 'earlier' });
  const run = urgentFix(dir, { merge: false });
  assert.deepEqual([run.pull.ok, run.pull.merged], [true, true], JSON.stringify(run.pull));
  assert.deepEqual([has(dir, tip(dir, 'main'), 'release/v5.0'), has(dir, tip(dir, run.fix.branch), 'main'), head(dir)], [true, false, 'release/v5.0']);
});

test('with the merge into main stopped by a conflict, the abort leaves no merge on main and the arm\'s later lines run to the end', (t) => {
  const dir = project(t);
  const root = dirname(dir);
  let main;
  const run = urgentFix(dir, {
    files: { 'f1.txt': lines('fix') },
    beforeMerge: () => {
      const was = head(dir);
      git(dir, 'switch', '-q', 'main');
      save(dir, { 'f1.txt': lines('main') }, 'main changes the same line');
      main = tip(dir, 'main');
      git(dir, 'switch', '-q', was);
    },
  });
  assert.equal(run.stopped, 'f1.txt');
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
  assert.equal(tip(dir, 'main'), main);
  assert.deepEqual([has(dir, tip(dir, run.fix.branch), 'main'), has(dir, main, 'release/v5.0'), head(dir)], [false, true, 'release/v5.0']);
});

test('the command docs say /cad-task on an agile project is the urgent-fix flow task.md runs, and that it pushes nothing', () => {
  const root = new URL('..', import.meta.url);
  const read = (...p) => readFileSync(new URL(p.join('/'), root), 'utf8');
  const task = read('cadence-core', 'workflows', 'task.md');
  assert.match(task, /agile\.mjs" fix-branch/);
  assert.match(task, /agile\.mjs" pull-in/);
  assert.match(task, /Nothing is pushed/);
  assert.match(task, /goes to \/cad-capture/);
  const docs = { COMMANDS: read('cadence-core', 'references', 'COMMANDS.md'), README: read('README.md'), guide: read('docs', 'guide', 'reference', 'commands.md') };
  for (const [name, text] of Object.entries(docs)) {
    const row = text.split('\n').filter((l) => /cad-task/.test(l) && /agile/i.test(l)).join('\n');
    assert.match(row, /off main/i, name);
    assert.match(row, /into main/i, name);
    assert.match(row, /release branch/, name);
    assert.match(row, /cad-capture/, name);
    assert.match(row, /pushes nothing/i, name);
    assert.doesNotMatch(text, /merge-back|merges back|cherry-pick/i, name);
  }
});
