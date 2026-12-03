// Zero-dep tests for the agile path's build workflow: the order of its opening, its two stops and the state its calls leave.
// Run: node --test tests/agile-build.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHO, agileCli, payloadFile, startedAgile } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'build.md'), 'utf8');
const FLAT = BUILD.replace(/\s+/g, ' ');

/** One of build.md's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(BUILD);
  assert.ok(m, `build.md has no step ${name}`);
  return m[1].replace(/\s+/g, ' ');
};
const calls = () => [...BUILD.matchAll(/agile\.mjs" ([a-z-]+ [a-z-]+)/g)].map((m) => m[1]);

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
const tip = (dir, branch) => git(dir, 'rev-parse', `refs/heads/${branch}`);

// ---- the opening ----

test('the first call is the sprint branch call, and the switch is made only when on_branch is false, with the branch quoted', () => {
  assert.equal(calls()[0], 'sprint branch');
  const s = step('branch');
  assert.match(s, /Switch only when the answer's `on_branch` is false/);
  assert.match(s, /git switch '<branch>'/);
  assert.match(s, /`branch` single-quoted/);
  assert.match(s, /if git refuses, print what git said and end/);
});

test('a run from the release branch is told apart by nothing but on_branch, and the file never deletes or renames a branch', () => {
  assert.match(step('branch'), /Nothing else tells the cases apart/);
  assert.match(step('branch'), /never deletes or renames a branch/);
  assert.doesNotMatch(BUILD, /git branch (-[dDmM]|--delete|--move)/);
});

test('the wave call comes after the switch and before the move, and the move to building is made only for a planned sprint', () => {
  assert.deepEqual(calls().slice(0, 3), ['sprint branch', 'sprint wave', 'sprint move']);
  assert.match(step('wave'), /After the switch/);
  assert.match(step('first'), /`sprint_status` is `planned`/);
  assert.match(step('first'), /sprint move --id <N> --to building/);
  assert.match(step('first'), /A `building` sprint makes no move/);
  assert.equal([...BUILD.matchAll(/--to building/g)].length, 1);
});

test('each ok:false prints detail and hint and ends, and an answer with no story ends with nothing written', () => {
  for (const name of ['branch', 'wave', 'first']) {
    assert.match(step(name), /On `ok:false`, print `detail` and `hint`, one line each, and end/, name);
  }
  assert.match(step('nothing'), /holds no story[^.]*each story in `left_out` with its `reason`[^.]*and end with nothing written/);
});

test('an answer with none left out says the sprint\'s review is next, and a held story is named as held with the sprint\'s review as where it is split', () => {
  const s = step('nothing');
  assert.match(s, /With no story left out, every story is done: say the sprint's review is next and to run `\/cad-next` again/);
  assert.match(s, /A story marked `held` is named as held, with why/);
  assert.match(s, /the sprint's review is where it goes back to be split/);
  assert.match(s, /every story left is held or builds on a held one[^.]*`\/cad-next` keeps answering the build step for this sprint until the sprint's review is built/);
});

// ---- the calls, in the file's order, on a scratch repository ----

/** A project at the top of a git repository whose planning records are tracked: the release branch holds a planned sprint 1 of two stories that share no file, HEAD on it. */
function project(t) {
  const dir = startedAgile('cad-build-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/5.0');
  const ids = ['a.mjs', 'b.mjs'].map((file) => {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
    return made.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  return dir;
}

test('the opening makes the branch, switches, takes the wave and moves the sprint to building, and leaves the release branch where it was', (t) => {
  const dir = project(t);
  const release = tip(dir, 'release/5.0');
  const branch = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([branch.ok, branch.branch, branch.created, branch.on_branch], [true, 'cadence/sprint-1', true, false], JSON.stringify(branch));
  git(dir, 'switch', '-q', branch.branch);
  assert.equal(head(dir), 'cadence/sprint-1');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.ok, wave.kind, wave.sprint_status, wave.stories.map((s) => s.id), wave.left_out], [true, 'wave', 'planned', ['ST-1', 'ST-2'], []], JSON.stringify(wave));
  const moved = agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building');
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(agileCli(dir, 'step').step, 'build');
  assert.equal(tip(dir, 'release/5.0'), release);
  const again = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([again.ok, again.branch, again.created, again.on_branch], [true, 'cadence/sprint-1', false, true], JSON.stringify(again));
});

test('a second start from the release branch switches to the sprint\'s branch and its wave says the sprint is building, so no move is made', (t) => {
  const dir = project(t);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').created, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 building');
  git(dir, 'switch', '-q', 'release/5.0');

  const got = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([got.ok, got.branch, got.on_branch, got.hint], [true, 'cadence/sprint-1', false, undefined], JSON.stringify(got));
  git(dir, 'switch', '-q', got.branch);
  assert.equal(head(dir), 'cadence/sprint-1');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.ok, wave.sprint_status], [true, 'building'], JSON.stringify(wave));
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
});
