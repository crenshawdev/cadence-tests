// Zero-dep tests for the landing of a sent-back sprint: its start settles what lands in a file git ignores, its pick cherry-picks onto a landing branch, its suite call proves the tip, its finish merges what passed.
// The fixture commits .planning/ as a project does by default, so a tracked write would show.
// Run: node --test tests/agile-landing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { branchHolds, deleteBranchAt, pickOnto, treeEnd } from '../cadence-core/bin/lib/agile-git.mjs';
import { projectNames } from '../cadence-core/bin/lib/config-merge.mjs';
import { AGILE_BIN, WHO, agileCli, agileEnv, answerSetup, fileTree, payloadFile, projectSettings, scratch, startedAgile } from './planning.test.mjs';

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO });

const REL = 'release/v5.0';
const LAND = 'cadence/sprint-1-landing';
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const sha = (root, ref) => git(root, 'rev-parse', ref);
const put = (root, file, text) => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), text); };
const save = (root, msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); };
const lines = (mid) => `one\n${mid}\nthree\n`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One agile.mjs call, answered as the JSON object it prints. */
const cli = (dir, env, ...args) => JSON.parse(spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: { ...agileEnv(dir), ...env } }).stdout);
const start = (dir, back, env = {}) => cli(dir, env, 'sprint', 'landing-start', '--id', '1', '--back', back);
const pick = (dir, env = {}) => cli(dir, env, 'sprint', 'landing-pick', '--id', '1');
const suite = (dir, env = {}) => cli(dir, env, 'sprint', 'landing-suite', '--id', '1');
const retry = (dir, env) => cli(dir, env, 'sprint', 'landing-suite', '--id', '1', '--retry');
const finish = (dir, env = {}) => cli(dir, env, 'sprint', 'landing-finish', '--id', '1');

const storyFile = (dir, n) => join(dir, 'agile', 'stories', `ST-${n}.json`);
const sprintRecord = (dir) => join(dir, 'agile', 'sprints', '1', 'sprint.json');
const landingRecord = (dir) => join(dir, 'agile', 'sprints', '1', 'landing.json');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const json = (rec) => `${JSON.stringify(rec, null, 2)}\n`;
const OLD_NOTE = '.planning/agile/notes/old.md';
const BUILDS_ON = { 'ST-2': ['ST-1'], 'ST-4': ['ST-3'] };
const storyRec = (id, status, range) => ({ id, delivers: 'd', acceptance: ['a'], files: [], builds_on: BUILDS_ON[id] ?? [], epic: '', size: '', item: '', plan: '', result: '', status, range, no_commit: false, held: '' });
const sprintRec = (over) => ({ number: 1, epic: '', stories: ['ST-4', 'ST-3', 'ST-2', 'ST-1'], status: 'in-review', review: 'sent-back', branch: 'cadence/sprint-1', ...over });
const rewrite = (file, over) => writeFileSync(file, `${JSON.stringify({ ...readJson(file), ...over }, null, 2)}\n`);

/** `startedAgile` with the project one folder below the scratch folder, which is where the repository goes: its planning folder. */
function startedBelow(prefix, t) {
  const dir = answerSetup(join(scratch(prefix, t), 'proj', '.planning'));
  assert.equal(agileCli(dir, 'start').ok, true);
  return dir;
}

/**
 * A started agile project on main with sprint 1 sent back in review: four done stories, ST-2 building on ST-1 and ST-4 on ST-3, the sprint listing them
 * ST-4, ST-3, ST-2, ST-1, and their ranges seeded (D-25), each a list of one, ending on the sprint's branch in the order ST-3, ST-2, ST-1, ST-4. Everything under .planning/
 * is committed on the release branch, where HEAD ends. With `merged`, ST-3 was built on a branch of its own that merged the sprint's branch in, carrying ST-1's
 * commit, between its two commits. `grow` adds commits to the sprint's branch after those, and `ranges` answers the lists a story's file holds in place of its one range.
 * With `tracked` the base commit holds the records as planning leaves them (the sprint planned, ST-1 to ST-4 ready with no range, and ST-9, which no sprint lists), and the
 * sprint's branch ends in a commit of the records as built: the release branch's working copy still reads planned and ready. The outcome sent-back is in that commit
 * unless `outcome` is false. `onSprint(root, dir)` adds to that commit, on the sprint's branch. `atBase` is what the base commit's sprint record reads. `c.tip` is the sprint branch's tip.
 */
function project(t, { sub = false, merged = false, release = () => {}, grow = () => {}, ranges = () => ({}), tracked = false, outcome = true, onSprint = () => {}, atBase = { status: 'planned', review: '', branch: '' }, baseCapture = '' } = {}) {
  const dir = sub ? startedBelow('cad-landing-', t) : startedAgile('cad-landing-', t);
  const root = dirname(dir);
  git(sub ? dirname(root) : root, 'init', '-q', '-b', 'main');
  put(root, 'shared.txt', lines('base'));
  put(root, 'base.txt', 'base\n');
  save(root, 'base');
  if (tracked) {
    mkdirSync(join(dir, 'agile', 'stories'), { recursive: true });
    mkdirSync(join(dir, 'agile', 'sprints', '1'), { recursive: true });
    for (const n of [1, 2, 3, 4, 9]) writeFileSync(storyFile(dir, n), json(storyRec(`ST-${n}`, n === 9 ? 'backlog' : 'ready', [])));
    writeFileSync(sprintRecord(dir), json(sprintRec(atBase)));
    put(root, OLD_NOTE, 'a note the sprint will drop\n');
    if (baseCapture) capture(dir, baseCapture);
    git(root, 'add', '.planning');
    git(root, 'commit', '-q', '-m', 'planning');
  }
  assert.equal(cli(dir, {}, 'release-branch').ok, true);
  git(root, 'switch', '-q', '-c', 'cadence/sprint-1', REL);
  const c = { R: sha(root, 'HEAD') };
  const make = (files, msg) => { for (const [f, text] of Object.entries(files)) put(root, f, text); save(root, msg); return sha(root, 'HEAD'); };
  const st3a = () => { c.c3a = make({ 'shared.txt': lines('st3'), 'st3-a.txt': 'a\n' }, 'st3 a'); };
  const st3b = () => { c.c3b = make({ 'st3-b.txt': 'b\n' }, 'st3 b'); };
  if (!merged) {
    st3a();
    st3b();
    c.c2 = make({ 'st2.txt': '2\n' }, 'st2');
    c.c1 = make({ 'st1.txt': '1\n' }, 'st1');
    c.c4 = make({ 'st4.txt': '4\n' }, 'st4');
    c.start = { 'ST-3': c.R, 'ST-2': c.c3b, 'ST-1': c.c2, 'ST-4': c.c1 };
  } else {
    c.c1 = make({ 'st1.txt': '1\n' }, 'st1');
    git(root, 'switch', '-q', '-c', 'st3', c.R);
    st3a();
    git(root, 'merge', '-q', '--no-ff', '-m', 'bring the sprint in', 'cadence/sprint-1');
    c.m = sha(root, 'HEAD');
    st3b();
    git(root, 'switch', '-q', 'cadence/sprint-1');
    git(root, 'merge', '-q', '--no-ff', '-m', 'st3 lands', 'st3');
    c.n = sha(root, 'HEAD');
    c.c2 = make({ 'st2.txt': '2\n' }, 'st2');
    c.c4 = make({ 'st4.txt': '4\n' }, 'st4');
    c.start = { 'ST-3': c.R, 'ST-1': c.R, 'ST-2': c.n, 'ST-4': c.c2 };
  }
  grow(c, make);
  const last = { 'ST-3': c.c3b, 'ST-2': c.c2, 'ST-1': c.c1, 'ST-4': c.c4 };
  const over = ranges(c);
  mkdirSync(join(dir, 'agile', 'stories'), { recursive: true });
  for (const n of [1, 2, 3, 4]) {
    const id = `ST-${n}`;
    writeFileSync(storyFile(dir, n), json(storyRec(id, 'done', over[id] ?? [{ first: c.start[id], last: last[id] }])));
  }
  mkdirSync(join(dir, 'agile', 'sprints', '1'), { recursive: true });
  writeFileSync(sprintRecord(dir), json(sprintRec({ review: outcome ? 'sent-back' : '' })));
  if (tracked) {
    onSprint(root, dir);
    git(root, 'add', '.planning');
    git(root, 'commit', '-q', '-m', 'the sprint\'s records');
    c.tip = sha(root, 'HEAD');
  }
  git(root, 'switch', '-q', REL);
  release(root);
  git(root, 'add', '.planning');
  if (git(root, 'status', '--porcelain', '--untracked-files=no') !== '') git(root, 'commit', '-q', '-m', 'records');
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  return { dir, root, c };
}

const quiet = (root) => {
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(git(root, 'ls-files', '--others', '--exclude-standard', '--', '.planning'), '');
};
const excludeFile = (root) => git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
const exclude = (root) => (existsSync(excludeFile(root)) ? readFileSync(excludeFile(root), 'utf8') : '');
const branches = (root) => git(root, 'branch', '--list', LAND);
const picked = (a) => Object.fromEntries(a.accepted.map((s) => [s.story, s.picks]));

test('sending back ST-1 sends ST-2 with it, lands ST-3 then ST-4 with their own commits, and leaves HEAD on the release branch', (t) => {
  const { dir, root, c } = project(t);
  const r = start(dir, 'ST-1');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.going_back, ['ST-1', 'ST-2']);
  assert.deepEqual(r.accepted.map((s) => s.story), ['ST-3', 'ST-4']);
  assert.deepEqual(picked(r), { 'ST-3': [c.c3a, c.c3b], 'ST-4': [c.c4] });
  assert.deepEqual([r.landing_branch, r.release_branch, r.nothing_to_land], [LAND, REL, false]);
  assert.equal(sha(root, LAND), sha(root, REL));
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), REL);
});

test('a start changes no file git tracks: its one working file is ignored through the repository exclude file, once', (t) => {
  const { dir, root } = project(t);
  const sprintBytes = readFileSync(sprintRecord(dir));
  const before = exclude(root);
  const first = start(dir, 'ST-1');
  assert.equal(first.ok, true, JSON.stringify(first));
  quiet(root);
  assert.equal(git(root, 'ls-files', '--others', '--ignored', '--exclude-standard', '--', '.planning/agile'), '.planning/agile/sprints/1/landing.json');
  assert.doesNotMatch(git(root, 'status', '--porcelain'), /\.gitignore/);
  assert.deepEqual(readFileSync(sprintRecord(dir)), sprintBytes);
  const after = exclude(root);
  assert.equal(after.startsWith(before), true);
  assert.equal(after.slice(before.length).split('\n').filter(Boolean).length, 1);
  const file = readFileSync(landingRecord(dir));
  const second = start(dir, 'ST-1');
  assert.deepEqual(second, first);
  assert.equal(exclude(root), after);
  assert.deepEqual(readFileSync(landingRecord(dir)), file);
});

test('a start from a linked worktree reaches the shared exclude file and changes no tracked file there', (t) => {
  const { dir, root } = project(t);
  const wt = join(scratch('cad-landing-wt-', t), 'wt');
  git(root, 'worktree', 'add', '-q', '--detach', wt, REL);
  const r = start(join(wt, '.planning'), 'ST-1');
  assert.equal(r.ok, true, JSON.stringify(r));
  quiet(wt);
  assert.equal(existsSync(landingRecord(join(wt, '.planning'))), true);
  assert.equal(existsSync(landingRecord(dir)), false);
});

test('sending back ST-4 lands ST-3, ST-1, ST-2: by where a range ends, and a story after the one it builds on', (t) => {
  const { dir } = project(t);
  const r = start(dir, 'ST-4');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.going_back, ['ST-4']);
  assert.deepEqual(r.accepted.map((s) => s.story), ['ST-3', 'ST-1', 'ST-2']);
});

test('a merge inside a range brings nothing of the story that built the merged commits, and is never a pick itself', (t) => {
  const { dir, c } = project(t, { merged: true });
  const r = start(dir, 'ST-1');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(picked(r)['ST-3'], [c.c3a, c.c3b]);
  const all = r.accepted.flatMap((s) => s.picks);
  assert.equal(all.includes(c.c1), false);
  assert.equal(all.includes(c.m), false);
});

test('a range that is not a first-parent line, or that the sprint does not hold, is refused naming its story', (t) => {
  const off = project(t, { merged: true, ranges: (c) => ({ 'ST-3': [{ first: c.c1, last: c.c3b }] }) });
  const r = start(off.dir, 'ST-1');
  assert.deepEqual([r.ok, r.reason], [false, 'bad-range']);
  assert.match(r.detail, /ST-3/);
  const absent = project(t, { ranges: () => ({ 'ST-4': [{ first: '1'.repeat(40), last: '2'.repeat(40) }] }) });
  const g = start(absent.dir, 'ST-1');
  assert.deepEqual([g.ok, g.reason], [false, 'bad-range']);
  assert.match(g.detail, /ST-4/);
  for (const p of [off, absent]) { assert.equal(branches(p.root), ''); assert.equal(existsSync(landingRecord(p.dir)), false); }
});

test('a story a landing sent back, rebuilt in a later sprint and accepted in its partial send-back, lands with its new range', (t) => {
  const { dir, root } = project(t);
  const sent = cli(dir, {}, 'story', 'move', '--id', 'ST-1', '--to', 'ready', '--sprint', '1');
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual(readJson(storyFile(dir, 1)).range, []);
  git(root, 'switch', '-q', '-c', 'cadence/sprint-2', REL);
  const first = sha(root, 'HEAD');
  put(root, 'st1-again.txt', 'again\n');
  save(root, 'st1 again');
  const again = sha(root, 'HEAD');
  put(root, 'st5.txt', '5\n');
  save(root, 'st5');
  git(root, 'switch', '-q', REL);
  rewrite(storyFile(dir, 1), { status: 'done', range: [{ first, last: again }] });
  writeFileSync(storyFile(dir, 5), json(storyRec('ST-5', 'done', [{ first: again, last: sha(root, 'cadence/sprint-2') }])));
  mkdirSync(join(dir, 'agile', 'sprints', '2'), { recursive: true });
  writeFileSync(join(dir, 'agile', 'sprints', '2', 'sprint.json'), json(sprintRec({ number: 2, stories: ['ST-1', 'ST-5'], branch: 'cadence/sprint-2' })));
  git(root, 'add', '.planning');
  git(root, 'commit', '-q', '-m', 'sprint 2 records');
  const r = cli(dir, {}, 'sprint', 'landing-start', '--id', '2', '--back', 'ST-5');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.accepted.map((a) => a.story), ['ST-1']);
  assert.deepEqual(picked(r), { 'ST-1': [again] });
});

/** The project with ST-3 given a fix after the others: a `docs:` commit and then the fix, on the sprint's branch after ST-4. */
const withFix = (ranges = () => ({})) => ({
  grow: (c, make) => { c.docs = make({ 'docs.txt': 'notes\n' }, 'docs: notes'); c.fix = make({ 'st3-fix.txt': 'f\n' }, 'st3 fix'); },
  ranges,
});

test('a story with two ranges is picked first range then second, oldest first, and not the commits between them', (t) => {
  const { dir, c } = project(t, withFix((x) => ({ 'ST-3': [{ first: x.R, last: x.c3b }, { first: x.docs, last: x.fix }] })));
  const r = start(dir, 'ST-1');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(picked(r)['ST-3'], [c.c3a, c.c3b, c.fix]);
  const all = r.accepted.flatMap((s) => s.picks);
  for (const other of [c.c2, c.c1, c.docs]) assert.equal(picked(r)['ST-3'].includes(other), false);
  assert.equal(all.includes(c.docs), false);
});

test('a story whose second range is off its last first-parent line, or whose last range is open, is refused bad-range naming it', (t) => {
  const off = project(t, withFix((x) => ({ 'ST-3': [{ first: x.R, last: x.c3b }, { first: x.fix, last: x.docs }] })));
  const open = project(t, withFix((x) => ({ 'ST-3': [{ first: x.R, last: x.c3b }, { first: x.docs, last: '' }] })));
  const first = project(t, { ranges: (x) => ({ 'ST-3': [{ first: x.R, last: '' }] }) });
  for (const [p, why] of [[off, /ST-3 \(range 2\).*first-parent/], [open, /ST-3 \(range 2\).*hasn't come back/], [first, /ST-3: its build hasn't come back/]]) {
    const r = start(p.dir, 'ST-1');
    assert.deepEqual([r.ok, r.reason], [false, 'bad-range']);
    assert.match(r.detail, why);
    assert.equal(branches(p.root), '');
    assert.equal(existsSync(landingRecord(p.dir)), false);
  }
});

test('an accepted story with no range and the no-commit mark is left out of the picks, and the same story without the mark is refused no-range', (t) => {
  const marked = project(t);
  rewrite(storyFile(marked.dir, 3), { range: [], no_commit: true });
  const r = start(marked.dir, 'ST-1');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.accepted.map((s) => s.story), ['ST-4']);
  const bare = project(t);
  rewrite(storyFile(bare.dir, 3), { range: [] });
  const g = start(bare.dir, 'ST-1');
  assert.deepEqual([g.ok, g.reason], [false, 'no-range']);
  assert.match(g.detail, /ST-3/);
});

test('when every accepted story built no commit there is nothing to land', (t) => {
  const { dir, root } = project(t);
  rewrite(storyFile(dir, 3), { range: [], no_commit: true });
  const r = start(dir, 'ST-1,ST-4');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.nothing_to_land, r.landing_branch, r.accepted], [true, null, []]);
  assert.equal(branches(root), '');
});

test('with every story going back there is nothing to land: no branch is made, and the file and the answer say so', (t) => {
  const { dir, root } = project(t);
  const r = start(dir, 'ST-1,ST-2,ST-3,ST-4');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.nothing_to_land, r.landing_branch, r.accepted], [true, null, []]);
  assert.equal(branches(root), '');
  assert.equal(readJson(landingRecord(dir)).landing_branch, '');
  quiet(root);
});

test('a start that cannot land what it was asked answers ok:false and writes nothing', (t) => {
  const cases = [
    ['an accepted sprint', 'ST-1', (d) => rewrite(sprintRecord(d), { review: 'accepted' })],
    ['a sprint still building', 'ST-1', (d) => rewrite(sprintRecord(d), { status: 'building', review: '' })],
    ['a story the sprint does not list', 'ST-9', () => {}],
    ['an empty list', '', () => {}],
    ['an accepted story with no range', 'ST-1', (d) => rewrite(storyFile(d, 3), { range: [] })],
    ['a sprint with no branch', 'ST-1', (d) => rewrite(sprintRecord(d), { branch: '' })],
    ['a sprint whose branch is gone', 'ST-1', (d) => rewrite(sprintRecord(d), { branch: 'cadence/gone' })],
  ];
  for (const [what, back, spoil] of cases) {
    const { dir, root } = project(t);
    spoil(dir);
    const before = exclude(root);
    const r = start(dir, back);
    assert.equal(r.ok, false, what + ': ' + JSON.stringify(r));
    assert.ok(r.reason && r.detail && r.hint, what);
    assert.equal(branches(root), '', what);
    assert.equal(existsSync(landingRecord(dir)), false, what);
    assert.equal(exclude(root), before, what);
  }
});

test('different stories after the landing branch moved are refused, and before it moved they replace the first answer', (t) => {
  const { dir, root } = project(t);
  assert.equal(start(dir, 'ST-1').ok, true);
  const again = start(dir, 'ST-4');
  assert.deepEqual([again.ok, again.going_back], [true, ['ST-4']]);
  git(root, 'switch', '-q', LAND);
  put(root, 'x.txt', 'x\n');
  save(root, 'moved');
  git(root, 'switch', '-q', REL);
  const r = start(dir, 'ST-1');
  assert.deepEqual([r.ok, r.reason], [false, 'landing-moved']);
});

test('the same stories again answer as the first start did and write nothing, until the sprint\'s branch moves: then the start is refused landing-moved', (t) => {
  const { dir, root } = project(t);
  const first = start(dir, 'ST-1');
  assert.equal(first.ok, true, JSON.stringify(first));
  const bytes = readFileSync(landingRecord(dir));
  assert.deepEqual(start(dir, 'ST-1'), first);
  assert.deepEqual(readFileSync(landingRecord(dir)), bytes);
  const landAt = sha(root, LAND);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  put(root, 'fix.txt', 'a correction made after the start\n');
  save(root, 'a correction');
  git(root, 'switch', '-q', REL);
  const r = start(dir, 'ST-1');
  assert.deepEqual([r.ok, r.reason], [false, 'landing-moved'], JSON.stringify(r));
  assert.match(r.hint, /landing-drop/);
  assert.deepEqual(readFileSync(landingRecord(dir)), bytes);
  assert.equal(sha(root, LAND), landAt);
});

test('a sprint record whose branch is another one, or a protected one, is refused by the start, and no landing is made', (t) => {
  for (const name of ['cadence/other', 'main']) {
    const { dir, root } = project(t);
    git(root, 'branch', '-f', name, 'cadence/sprint-1');
    rewrite(sprintRecord(dir), { branch: name });
    const r = start(dir, 'ST-1,ST-2,ST-3,ST-4');
    assert.deepEqual([r.ok, r.reason], [false, 'not-sprint-branch'], name + ': ' + JSON.stringify(r));
    assert.ok(r.detail.includes(name), name);
    assert.match(r.hint, /nothing was written/, name);
    assert.equal(existsSync(landingRecord(dir)), false, name);
  }
});

// --- the records the sprint's branch committed (D-10) ---

test('with the records committed, a start on the release branch judges the sprint branch\'s copy and answers as a start on the sprint\'s branch', (t) => {
  const { dir, root, c } = project(t, { tracked: true });
  assert.deepEqual([readJson(sprintRecord(dir)).status, readJson(storyFile(dir, 1)).status, readJson(storyFile(dir, 1)).range], ['planned', 'ready', []]);
  const there = start(dir, 'ST-1');
  assert.equal(there.ok, true, JSON.stringify(there));
  assert.deepEqual(there.going_back, ['ST-1', 'ST-2']);
  assert.deepEqual(picked(there), { 'ST-3': [c.c3a, c.c3b], 'ST-4': [c.c4] });
  assert.equal(readJson(landingRecord(dir)).sprint_tip, c.tip);
  quiet(root);
  unlinkSync(landingRecord(dir));
  git(root, 'branch', '-D', LAND);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  assert.deepEqual(start(dir, 'ST-1'), there);
  assert.equal(readJson(landingRecord(dir)).sprint_tip, c.tip);
});

test('a start whose outcome is not committed on the sprint\'s branch is refused, its hint names the commit, and nothing is made', (t) => {
  const { dir, root } = project(t, { tracked: true, outcome: false });
  const refused = (where) => {
    const r = start(dir, 'ST-1');
    assert.deepEqual([r.ok, r.reason], [false, 'bad-move'], where);
    assert.match(r.hint, /commit it there first/, where);
    assert.equal(branches(root), '', where);
    assert.equal(existsSync(landingRecord(dir)), false, where);
  };
  refused('release branch');
  git(root, 'switch', '-q', 'cadence/sprint-1');
  rewrite(sprintRecord(dir), { review: 'sent-back' });
  refused('sprint branch, outcome only in the working file');
});

// --- the pick ---

/** A project with ST-1 sent back, HEAD on the landing branch. */
function started(t, o) {
  const p = project(t, o);
  assert.equal(start(p.dir, 'ST-1').ok, true);
  git(p.root, 'switch', '-q', LAND);
  return p;
}

test('a pick already present on the release branch becomes one empty commit', (t) => {
  const { dir, root } = started(t, { release: (r) => { put(r, 'st4.txt', '4\n'); save(r, 'already here'); } });
  const result = pick(dir);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(git(root, 'rev-list', '--count', `${REL}..${LAND}`), '3');
  assert.equal(sha(root, 'HEAD^{tree}'), sha(root, 'HEAD~1^{tree}'));
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'st4');
});

test('the pick lands ST-3 then ST-4 on the release branch commit, none of ST-1 or ST-2, and a second pick moves nothing', (t) => {
  const { dir, root } = started(t);
  const before = sha(root, REL);
  const r = pick(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.tip, sha(root, LAND));
  assert.equal(git(root, 'log', '--reverse', '--format=%s', `${before}..${LAND}`), 'st3 a\nst3 b\nst4');
  const tree = git(root, 'ls-tree', '-r', '--name-only', LAND).split('\n');
  assert.deepEqual(['st3-a.txt', 'st3-b.txt', 'st4.txt'].filter((f) => !tree.includes(f)), []);
  assert.deepEqual(['st1.txt', 'st2.txt'].filter((f) => tree.includes(f)), []);
  assert.equal(git(root, 'merge-base', LAND, REL), before);
  quiet(root);
  const again = pick(dir);
  assert.deepEqual([again.ok, again.picked, again.tip], [true, 0, r.tip]);
  assert.equal(sha(root, LAND), r.tip);
});

test('a story whose branch merged ST-1 in leaves none of ST-1 on the landing branch', (t) => {
  const { dir, root } = started(t, { merged: true });
  const r = pick(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const tree = git(root, 'ls-tree', '-r', '--name-only', LAND).split('\n');
  assert.equal(tree.includes('st1.txt'), false);
  assert.equal(tree.includes('st3-b.txt'), true);
});

test('a conflicting pick answers the file, and leaves the landing branch, the tree, the sprint branch and the stories as they were', (t) => {
  const { dir, root, c } = started(t, { release: (r) => { put(r, 'shared.txt', lines('release')); save(r, 'release edit'); } });
  const base = sha(root, LAND);
  const r = pick(dir);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'collision', ['shared.txt']]);
  assert.equal(sha(root, LAND), base);
  quiet(root);
  assert.equal(existsSync(join(root, '.git', 'CHERRY_PICK_HEAD')), false);
  assert.equal(sha(root, 'cadence/sprint-1'), c.c4);
  for (const n of [1, 2, 3, 4]) assert.equal(readJson(storyFile(dir, n)).status, 'done');
  assert.equal(readJson(landingRecord(dir)).picked_tip, '');
});

test('a landing branch something else moved is left alone', (t) => {
  const { dir, root } = started(t);
  put(root, 'x.txt', 'x\n');
  save(root, 'not the landing');
  const tip = sha(root, LAND);
  const r = pick(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'landing-moved']);
  assert.equal(sha(root, LAND), tip);
});

test('an ignored file at a path a pick adds refuses the pick, and its bytes stay', (t) => {
  const { dir, root } = started(t);
  writeFileSync(excludeFile(root), `${exclude(root)}st3-b.txt\n`);
  put(root, 'st3-b.txt', 'mine\n');
  const base = sha(root, LAND);
  const r = pick(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way']);
  assert.equal(readFileSync(join(root, 'st3-b.txt'), 'utf8'), 'mine\n');
  assert.equal(sha(root, LAND), base);
});

test('in a project below the repository\'s top, an ignored file at a path a pick adds refuses the pick, and its bytes stay', (t) => {
  const { dir, root } = started(t, { sub: true });
  writeFileSync(excludeFile(root), `${exclude(root)}st3-b.txt\n`);
  put(root, 'st3-b.txt', 'mine\n');
  const base = sha(root, LAND);
  const r = pick(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /\bst3-b\.txt\b/);
  assert.equal(readFileSync(join(root, 'st3-b.txt'), 'utf8'), 'mine\n');
  assert.equal(sha(root, LAND), base);
});

test('an untracked file at a path a later pick adds is refused even when an earlier pick of the same run ignores it, and its bytes stay', (t) => {
  const root = scratch('cad-landing-ignore-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'base.txt', 'base\n');
  save(root, 'base');
  const base = sha(root, 'HEAD');
  git(root, 'switch', '-q', '-c', 'land');
  put(root, '.gitignore', 'x.txt\n');
  save(root, 'ignores x');
  const a = sha(root, 'HEAD');
  put(root, 'x.txt', 'theirs\n');
  git(root, 'add', '-f', 'x.txt');
  git(root, 'commit', '-q', '-m', 'tracks x');
  const b = sha(root, 'HEAD');
  git(root, 'switch', '-q', 'main');
  git(root, 'switch', '-q', '-c', 'landing', base);
  put(root, 'x.txt', 'mine\n');
  const r = pickOnto(root, { branch: 'landing', base, done: '', picks: [a, b] });
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way']);
  assert.equal(readFileSync(join(root, 'x.txt'), 'utf8'), 'mine\n');
  assert.equal(sha(root, 'HEAD'), base);
});

test('an untracked file in a folder where a later pick adds a file is refused even when an earlier pick of the same run ignores the folder, and its bytes stay', (t) => {
  const root = scratch('cad-landing-ignore-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'base.txt', 'base\n');
  save(root, 'base');
  const base = sha(root, 'HEAD');
  git(root, 'switch', '-q', '-c', 'land');
  put(root, '.gitignore', 'out\n');
  save(root, 'ignores out');
  const a = sha(root, 'HEAD');
  put(root, 'out', 'theirs\n');
  git(root, 'add', '-f', 'out');
  git(root, 'commit', '-q', '-m', 'tracks out');
  const b = sha(root, 'HEAD');
  git(root, 'switch', '-q', 'main');
  git(root, 'switch', '-q', '-c', 'landing', base);
  put(root, 'out/notes', 'mine\n');
  const r = pickOnto(root, { branch: 'landing', base, done: '', picks: [a, b] });
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way']);
  assert.equal(readFileSync(join(root, 'out', 'notes'), 'utf8'), 'mine\n');
  assert.equal(sha(root, 'HEAD'), base);
});

test('the pick refuses from the wrong branch, with no start, and with a tracked file changed', (t) => {
  const none = project(t);
  const a = pick(none.dir);
  assert.deepEqual([a.ok, a.reason], [false, 'no-landing']);
  const { dir, root } = started(t);
  git(root, 'switch', '-q', REL);
  const b = pick(dir);
  assert.deepEqual([b.ok, b.reason], [false, 'wrong-branch']);
  assert.match(b.hint, /git switch cadence\/sprint-1-landing/);
  git(root, 'switch', '-q', LAND);
  put(root, 'base.txt', 'edited\n');
  const c = pick(dir);
  assert.deepEqual([c.ok, c.reason], [false, 'dirty-tree']);
  assert.equal(sha(root, LAND), sha(root, REL));
});

test('with every story going back the pick has nothing to pick, whatever HEAD is on, and no branch is made', (t) => {
  const { dir, root } = project(t);
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const r = pick(dir);
  assert.deepEqual([r.ok, r.picked, r.nothing_to_land], [true, 0, true]);
  assert.equal(branches(root), '');
});

// --- a pick settled by hand (D-28) ---

const settle = (dir, env = {}) => cli(dir, env, 'sprint', 'landing-pick', '--id', '1', '--settled');
/** A cherry-pick that collides, with git's own words kept out of the test output. */
const collides = (root, sha, mark = true) => assert.notEqual(spawnSync('git', ['-C', root, 'cherry-pick', ...(mark ? ['-x'] : []), sha], { encoding: 'utf8' }).status, 0);
const nothingHappened = (dir, bytes) => assert.deepEqual(readFileSync(landingRecord(dir)), bytes);
/** A started project whose release branch changed shared.txt, so the pick collides; HEAD on the landing branch. */
function collided(t) {
  const p = started(t, { release: (r) => { put(r, 'shared.txt', lines('release')); save(r, 'release edit'); } });
  const r = pick(p.dir);
  assert.deepEqual([r.ok, r.reason], [false, 'collision']);
  return p;
}
/** The landing's picks cherry-picked on the landing branch by hand, ST-3's first one settled in shared.txt, then committed. With `mark` false the picks go without -x, and with `only` just that many go. */
function settleByHand({ dir, root }, { mark = true, only } = {}) {
  const picks = readJson(landingRecord(dir)).accepted.flatMap((a) => a.picks);
  collides(root, picks[0], mark);
  put(root, 'shared.txt', lines('settled'));
  git(root, 'add', 'shared.txt');
  git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
  const rest = picks.slice(1, only);
  if (rest.length) git(root, 'cherry-pick', ...(mark ? ['-x'] : []), ...rest);
  return picks;
}

test('a collided pick settled by hand is taken by --settled, and the suite call and the finish go on as after any pick', (t) => {
  const p = collided(t);
  settleByHand(p);
  const tip = sha(p.root, LAND);
  const r = settle(p.dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.tip, r.picked], [tip, 3]);
  assert.equal(readJson(landingRecord(p.dir)).picked_tip, tip);
  const again = settle(p.dir);
  assert.deepEqual([again.ok, again.picked, again.tip], [true, 0, tip]);
  const global = join(scratch('cad-landing-global-', t), 'config.json');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  const env = { CADENCE_GLOBAL_CONFIG: global, CADENCE_TEST_SEAM: '1' };
  const s = suite(p.dir, env);
  assert.deepEqual([s.ok, s.commit], [true, tip]);
  git(p.root, 'switch', '-q', REL);
  const f = finish(p.dir, env);
  assert.equal(f.ok, true, JSON.stringify(f));
  assert.equal(git(p.root, 'merge-base', '--is-ancestor', tip, REL) === '', true);
  assert.equal(git(p.root, 'show', `${REL}:shared.txt`), lines('settled').trim());
});

test('--settled takes a hand-settled pick only when every recorded pick is on the landing branch, marked and in order, and names the ones that are missing (D-36)', (t) => {
  const part = collided(t);
  const bytes = readFileSync(landingRecord(part.dir));
  const picks = settleByHand(part, { only: 1 });
  assert.equal(picks.length, 3);
  const short = (sha) => sha.slice(0, 10);
  const first = settle(part.dir);
  assert.deepEqual([first.ok, first.reason], [false, 'picks-missing']);
  assert.ok(first.detail.includes(short(picks[1])) && first.detail.includes(short(picks[2])), first.detail);
  assert.ok(!first.detail.includes(short(picks[0])), first.detail);
  assert.match(first.hint, /git cherry-pick -x, in the landing's order/);
  nothingHappened(part.dir, bytes);
  git(part.root, 'cherry-pick', '-x', ...picks.slice(1));
  const tip = sha(part.root, LAND);
  const done = settle(part.dir);
  assert.deepEqual([done.ok, done.tip], [true, tip]);

  const bare = collided(t);
  const bareBytes = readFileSync(landingRecord(bare.dir));
  const all = settleByHand(bare, { mark: false });
  const unmarked = settle(bare.dir);
  assert.deepEqual([unmarked.ok, unmarked.reason], [false, 'picks-missing']);
  assert.ok(all.every((sha) => unmarked.detail.includes(short(sha))), unmarked.detail);
  nothingHappened(bare.dir, bareBytes);

  const swapped = started(t);
  const swapBytes = readFileSync(landingRecord(swapped.dir));
  const order = readJson(landingRecord(swapped.dir)).accepted.flatMap((a) => a.picks);
  git(swapped.root, 'cherry-pick', '-x', ...[...order].reverse());
  const out = settle(swapped.dir);
  assert.deepEqual([out.ok, out.reason], [false, 'picks-missing']);
  assert.match(out.detail, /not in the landing's order/);
  nothingHappened(swapped.dir, swapBytes);

  const extra = collided(t);
  settleByHand(extra);
  put(extra.root, 'extra.txt', 'a fix after the replay\n');
  save(extra.root, 'settles a file after the replay');
  const tail = sha(extra.root, LAND);
  const kept = settle(extra.dir);
  assert.deepEqual([kept.ok, kept.reason], [false, 'extra-commit']);
  assert.ok(kept.detail.includes(tail));
  assert.equal(readJson(landingRecord(extra.dir)).picked_tip, '');
});

test('--settled is refused, and the landing file keeps its bytes, with the branch at its base, HEAD elsewhere, a tracked file changed, a pick open, or no landing', (t) => {
  const base = collided(t);
  const bytes = readFileSync(landingRecord(base.dir));
  const open = settle(base.dir);
  assert.deepEqual([open.ok, open.reason], [false, 'not-settled']);
  nothingHappened(base.dir, bytes);

  collides(base.root, readJson(landingRecord(base.dir)).accepted[0].picks[0]);
  const pending = settle(base.dir);
  assert.deepEqual([pending.ok, pending.reason], [false, 'pick-open']);
  nothingHappened(base.dir, bytes);
  git(base.root, 'cherry-pick', '--abort');

  const p = collided(t);
  settleByHand(p);
  const settledBytes = readFileSync(landingRecord(p.dir));
  put(p.root, 'base.txt', 'edited\n');
  const dirty = settle(p.dir);
  assert.deepEqual([dirty.ok, dirty.reason], [false, 'dirty-tree']);
  git(p.root, 'checkout', '-q', '--', 'base.txt');
  const plain = pick(p.dir);
  assert.deepEqual([plain.ok, plain.reason], [false, 'landing-moved']);
  git(p.root, 'switch', '-q', REL);
  const away = settle(p.dir);
  assert.deepEqual([away.ok, away.reason], [false, 'wrong-branch']);
  nothingHappened(p.dir, settledBytes);
  assert.equal(readJson(landingRecord(p.dir)).picked_tip, '');

  const none = project(t);
  const gone = settle(none.dir);
  assert.deepEqual([gone.ok, gone.reason], [false, 'no-landing']);
  assert.equal(existsSync(landingRecord(none.dir)), false);
});

// --- the suite call ---

/** A project with ST-1 sent back and its pick done, HEAD on the landing branch, and the test command in a scratch user-global config. */
function pickedProject(t, command, { command: brought, settings, ...o } = {}) {
  const p = started(t, o);
  assert.equal(pick(p.dir).ok, true);
  const global = join(scratch('cad-landing-global-', t), 'config.json');
  // `brought` is a command in the project's own section, which a clone can bring and which is never run; `settings` is the rest of that section
  const own = { ...settings, ...(brought === undefined ? {} : { workflow: { test_command: brought } }) };
  const file = { ...(command === undefined ? {} : { workflow: { test_command: command } }), ...(Object.keys(own).length ? { projects: { [projectNames(p.root).path]: own } } : {}) };
  if (Object.keys(file).length) writeFileSync(global, JSON.stringify(file));
  return { ...p, global, env: { CADENCE_GLOBAL_CONFIG: global, CADENCE_TEST_SEAM: '1' } };
}
const marker = (root) => join(root, 'marker.txt');

test('a passing suite is recorded against the commit the pick made, and nothing tracked changes', (t) => {
  const { dir, root, env } = pickedProject(t, 'echo ok > marker.txt');
  const sprintBytes = readFileSync(sprintRecord(dir));
  const heads = [REL, 'cadence/sprint-1'].map((b) => sha(root, b));
  const r = suite(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.commit, sha(root, LAND));
  assert.equal(readJson(landingRecord(dir)).passed, r.commit);
  assert.equal(existsSync(marker(root)), true);
  assert.deepEqual(readFileSync(sprintRecord(dir)), sprintBytes);
  assert.deepEqual([REL, 'cadence/sprint-1'].map((b) => sha(root, b)), heads);
  quiet(root);
});

test('a failing suite records no pass, and the last run is the one that counts', (t) => {
  const { dir, root, env, global } = pickedProject(t, 'exit 0');
  const heads = [REL, LAND, 'cadence/sprint-1'].map((b) => sha(root, b));
  assert.equal(suite(dir, env).ok, true);
  assert.notEqual(readJson(landingRecord(dir)).passed, '');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 1' } }));
  const r = suite(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'suite-failed']);
  assert.match(r.hint, /cadence\/sprint-1-landing/);
  assert.equal(readJson(landingRecord(dir)).passed, '');
  assert.deepEqual([REL, LAND, 'cadence/sprint-1'].map((b) => sha(root, b)), heads);
});

test('a suite that changes a tracked file, or switches the branch, while it runs records no pass', (t) => {
  for (const [what, command] of [['a tracked file', 'echo more >> base.txt'], ['the branch', `git switch -q ${REL}`]]) {
    const { dir, root, env } = pickedProject(t, command);
    const r = suite(dir, env);
    assert.deepEqual([r.ok, r.reason], [false, 'stale-run'], what + ': ' + JSON.stringify(r));
    assert.match(r.hint, /again/, what);
    assert.equal(readJson(landingRecord(dir)).passed, '', what);
    git(root, 'checkout', '-q', '--', '.');
  }
});

test('a suite whose pick was skipped holds no pass, and its command does not run', (t) => {
  const p = started(t);
  const global = join(scratch('cad-landing-global-', t), 'config.json');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'echo ok > marker.txt' } }));
  const r = suite(p.dir, { CADENCE_GLOBAL_CONFIG: global });
  assert.deepEqual([r.ok, r.reason], [false, 'pick-not-done']);
  assert.match(r.hint, /landing-pick/);
  assert.equal(existsSync(marker(p.root)), false);
  assert.equal(readJson(landingRecord(p.dir)).passed, '');
});

test('a suite killed at its bound answers a reason of its own, and no pass is recorded', (t) => {
  const { dir, env } = pickedProject(t, "sh -c 'sleep 30 & wait'");
  const began = Date.now();
  const r = suite(dir, { ...env, CADENCE_SUITE_TIMEOUT_MS: '500', CADENCE_SUITE_GRACE_MS: '300' });
  assert.deepEqual([r.ok, r.reason], [false, 'suite-killed']);
  assert.ok(Date.now() - began < 6000, 'took ' + (Date.now() - began));
  assert.equal(readJson(landingRecord(dir)).passed, '');
});

test('a suite that ignores the first signal is stopped, and writes nothing once the call has answered', async (t) => {
  const { dir, root, env } = pickedProject(t, `sh -c 'trap "" TERM; while :; do date >> ticks; sleep 1; done'`);
  const began = Date.now();
  const r = suite(dir, { ...env, CADENCE_SUITE_TIMEOUT_MS: '700', CADENCE_SUITE_GRACE_MS: '700' });
  assert.deepEqual([r.ok, r.reason], [false, 'suite-killed']);
  assert.ok(Date.now() - began < 6000, 'took ' + (Date.now() - began));
  const size = statSync(join(root, 'ticks')).size;
  await sleep(3000);
  assert.equal(statSync(join(root, 'ticks')).size, size);
});

test('what ends a suite at its bound is taskkill over the whole tree on Windows and the group signal elsewhere', () => {
  assert.deepEqual(treeEnd('win32', 4242, 'SIGTERM'), { command: 'taskkill', args: ['/pid', '4242', '/T', '/F'] });
  for (const platform of ['linux', 'darwin']) assert.deepEqual(treeEnd(platform, 4242, 'SIGKILL'), { pid: -4242, signal: 'SIGKILL' });
});

test('a suite that ran while the landing was picked again records no pass', (t) => {
  const { dir, env, global } = pickedProject(t, 'exit 0');
  const fake = 'f'.repeat(40);
  const edit = `sed -i 's/"picked_tip": "[0-9a-f]*"/"picked_tip": "${fake}"/' ${landingRecord(dir)}`;
  writeFileSync(global, JSON.stringify({ workflow: { test_command: edit } }));
  const r = suite(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'stale-run']);
  assert.equal(readJson(landingRecord(dir)).passed, '');
});

test('a suite that prints more than 2 MiB and exits 0 passes', (t) => {
  const { dir, env } = pickedProject(t, 'head -c 3000000 /dev/zero | tr "\\0" x');
  assert.equal(suite(dir, env).ok, true);
});

test('a failed suite leaves what the command printed in a file the answer names, ignored by git, and each run starts the file again', (t) => {
  const { dir, root, env, global } = pickedProject(t, 'echo OUT-ONE; echo ERR-ONE >&2; exit 1');
  const a = suite(dir, env);
  assert.deepEqual([a.ok, a.reason], [false, 'suite-failed']);
  assert.equal(a.output_file, '.planning/agile/sprints/1/landing-suite.log');
  const first = readFileSync(join(root, a.output_file), 'utf8');
  assert.match(first, /OUT-ONE/);
  assert.match(first, /ERR-ONE/);
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), '');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'echo OUT-THREE; exit 1' } }));
  const stopped = suite(dir, env);
  assert.equal(stopped.reason, 'suite-failed');
  assert.equal(readFileSync(join(root, stopped.output_file), 'utf8'), first);
  const b = retry(dir, env);
  assert.equal(b.output_file, a.output_file);
  const second = readFileSync(join(root, b.output_file), 'utf8');
  assert.match(second, /OUT-THREE/);
  assert.doesNotMatch(second, /OUT-ONE|ERR-ONE/);
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), '');
});

test('a suite that prints more than 2 MiB and then fails is failed, not killed, and its file ends with the last line', (t) => {
  const { dir, root, env } = pickedProject(t, 'head -c 3000000 /dev/zero | tr "\\0" x; echo; echo LAST-MARKER; exit 1');
  const r = suite(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'suite-failed']);
  const log = readFileSync(join(root, r.output_file), 'utf8');
  assert.equal(log.endsWith('LAST-MARKER\n'), true);
  assert.equal(log.length <= 256 * 1024, true, `the file keeps the tail, not the ${log.length} bytes the command printed`);
});

test('with no command in the user-global config the call refuses and says how to set it, and a command a clone brought is not run', (t) => {
  const none = pickedProject(t, undefined);
  const a = suite(none.dir, none.env);
  assert.deepEqual([a.ok, a.reason], [false, 'no-command']);
  assert.match(a.hint, /workflow\.test_command/);
  const clone = pickedProject(t, undefined, { command: 'echo ran > marker.txt' });
  const b = suite(clone.dir, clone.env);
  assert.deepEqual([b.ok, b.reason], [false, 'no-command']);
  assert.equal(existsSync(marker(clone.root)), false);
});

test('the suite call refuses from the release branch and with a tracked file changed, and runs nothing', (t) => {
  const { dir, root, env } = pickedProject(t, 'echo ok > marker.txt');
  put(root, 'base.txt', 'edited\n');
  const a = suite(dir, env);
  assert.deepEqual([a.ok, a.reason], [false, 'dirty-tree']);
  git(root, 'checkout', '-q', '--', 'base.txt');
  git(root, 'switch', '-q', REL);
  const b = suite(dir, env);
  assert.deepEqual([b.ok, b.reason], [false, 'wrong-branch']);
  assert.equal(existsSync(marker(root)), false);
});

test('the suite call refuses an untracked file git does not ignore outside the planning folder, runs nothing, and takes one that is ignored or under .planning/', (t) => {
  const { dir, root, env } = pickedProject(t, 'echo ok > marker.txt');
  put(root, 'needed.txt', 'a file no commit holds\n');
  put(root, 'src/also.txt', 'another\n');
  const a = suite(dir, env);
  assert.deepEqual([a.ok, a.reason], [false, 'untracked-files'], JSON.stringify(a));
  assert.match(a.detail, /needed\.txt/);
  assert.match(a.detail, /src\/also\.txt/);
  assert.match(a.hint, /no pass was recorded|nothing was run/);
  assert.equal(existsSync(marker(root)), false);
  assert.equal(readJson(landingRecord(dir)).passed, '');
  writeFileSync(excludeFile(root), `${exclude(root)}/needed.txt\n/src/\n`);
  put(root, '.planning/notes.md', 'a note\n');
  const b = suite(dir, env);
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(existsSync(marker(root)), true);
});

test('the suite call from a project below the repository top refuses an untracked file elsewhere in the repository, and takes one under the planning folder', (t) => {
  const { dir, root, env } = pickedProject(t, 'echo ok > marker.txt', { sub: true });
  const top = dirname(root);
  put(top, 'fixtures/x.txt', 'a file the project reads from a sibling folder\n');
  put(root, '.planning/notes.md', 'a note\n');
  const a = suite(dir, env);
  assert.deepEqual([a.ok, a.reason], [false, 'untracked-files'], JSON.stringify(a));
  assert.match(a.detail, /fixtures\/x\.txt/);
  assert.doesNotMatch(a.detail, /notes\.md/);
  assert.equal(existsSync(marker(root)), false);
  unlinkSync(join(top, 'fixtures', 'x.txt'));
  const b = suite(dir, env);
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(existsSync(marker(root)), true);
});

test('a landing with nothing to land passes the suite call with HEAD on the release branch and no command', (t) => {
  const { dir } = project(t);
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const r = suite(dir, { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') });
  assert.deepEqual([r.ok, r.nothing_to_land], [true, true]);
});

/** A pick and a suite call done on the landing branch with the command given, then HEAD back on the release branch. `s` is the suite call's answer. */
function landedProject(t, command, o) {
  const p = pickedProject(t, command, o);
  const s = suite(p.dir, p.env);
  git(p.root, 'switch', '-q', REL);
  return { ...p, s };
}
const parents = (root, ref) => git(root, 'rev-list', '--parents', '--max-count=1', ref).split(' ');
const mergeOpen = (root) => existsSync(join(root, '.git', 'MERGE_HEAD'));

test('a passing suite lets the finish merge the commit it passed on, and a second finish merges nothing', (t) => {
  const { dir, root, env, s } = landedProject(t, 'exit 0');
  assert.equal(s.ok, true, JSON.stringify(s));
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.merged, true);
  const [head, first, second] = parents(root, REL);
  assert.deepEqual([first, second, r.commit], [before, s.commit, head]);
  const tree = git(root, 'ls-tree', '-r', '--name-only', REL).split('\n');
  assert.deepEqual(['st3-a.txt', 'st3-b.txt', 'st4.txt'].filter((f) => !tree.includes(f)), []);
  assert.deepEqual(['st1.txt', 'st2.txt'].filter((f) => tree.includes(f)), []);
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged, again.commit], [true, false, null]);
  assert.equal(sha(root, REL), head);
});

test('a finish where the config names another release branch than the landing\'s is refused before the merge, naming both', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  const other = 'release/6.0';
  git(root, 'branch', other, REL);
  git(root, 'switch', '-q', other);
  git(root, 'config', '--local', 'cadence.releaseBranch', other);
  const heads = [REL, other, 'cadence/sprint-1', LAND].map((b) => sha(root, b));
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'wrong-release-branch'], JSON.stringify(r));
  assert.ok(r.detail.includes(REL) && r.detail.includes(other), r.detail);
  assert.match(r.hint, /nothing was merged/);
  assert.deepEqual([REL, other, 'cadence/sprint-1', LAND].map((b) => sha(root, b)), heads);
});

test('a failing suite holds the finish back, and so does no suite call at all', (t) => {
  const bad = landedProject(t, 'exit 1');
  assert.equal(bad.s.ok, false);
  const before = sha(bad.root, REL);
  const a = finish(bad.dir, bad.env);
  assert.deepEqual([a.ok, a.reason], [false, 'no-pass']);
  assert.equal(sha(bad.root, REL), before);
  assert.notEqual(git(bad.root, 'branch', '--list', 'cadence/sprint-1'), '');

  const none = pickedProject(t, 'exit 0');
  git(none.root, 'switch', '-q', REL);
  const noneBefore = sha(none.root, REL);
  const b = finish(none.dir, none.env);
  assert.deepEqual([b.ok, b.reason], [false, 'no-pass']);
  assert.equal(sha(none.root, REL), noneBefore);
});

test('a pick refuses an ignored file at the name a file/directory conflict would move a file to, and the file keeps its bytes', (t) => {
  const root = scratch('cad-pick-conflict-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'node', 'a file\n');
  save(root, 'base');
  const base = sha(root, 'HEAD');
  git(root, 'switch', '-q', '-c', 'side');
  git(root, 'rm', '-q', 'node');
  put(root, 'node/leaf', 'a folder now\n');
  save(root, 'the file becomes a folder');
  const a = sha(root, 'HEAD');
  git(root, 'switch', '-q', '-c', 'landing', base);
  put(root, 'node', 'a file, changed here\n');
  put(root, '.gitignore', 'node~*\n');
  save(root, 'the landing changes the file and ignores the names');
  const at = sha(root, 'HEAD');
  put(root, 'node~HEAD', 'secret of mine\n');
  const r = pickOnto(root, { branch: 'landing', base: at, done: '', picks: [a] });
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.match(r.detail, /node~HEAD/);
  assert.equal(readFileSync(join(root, 'node~HEAD'), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), at);
});

test('a pick refuses an ignored file at the name git gives an incoming file that meets a folder, the start of its ID and its subject, and the file keeps its bytes', (t) => {
  const root = scratch('cad-pick-conflict-', t);
  git(root, 'init', '-q', '-b', 'main');
  put(root, 'node/leaf', 'a folder\n');
  save(root, 'base');
  const base = sha(root, 'HEAD');
  git(root, 'switch', '-q', '-c', 'side');
  git(root, 'rm', '-q', '-r', 'node');
  put(root, 'node', 'a file now\n');
  save(root, 'the folder becomes a file');
  const a = sha(root, 'HEAD');
  git(root, 'switch', '-q', '-c', 'landing', base);
  put(root, 'node/leaf2', 'a second leaf\n');
  put(root, '.gitignore', 'node~*\n');
  save(root, 'the landing adds a leaf and ignores the names');
  const at = sha(root, 'HEAD');
  const named = `node~${a.slice(0, 7)} (the folder becomes a file)`;
  put(root, named, 'secret of mine\n');
  const r = pickOnto(root, { branch: 'landing', base: at, done: '', picks: [a] });
  assert.deepEqual([r.ok, r.reason], [false, 'ignored-in-the-way'], JSON.stringify(r));
  assert.equal(readFileSync(join(root, named), 'utf8'), 'secret of mine\n');
  assert.equal(sha(root, 'HEAD'), at);
});

test('a skipped pick leaves nothing to merge: the suite call refuses and the finish does too', (t) => {
  const { dir, root, c } = started(t);
  const s = suite(dir, { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') });
  assert.equal(s.ok, false);
  git(root, 'switch', '-q', REL);
  const before = sha(root, REL);
  const r = finish(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'pick-not-done']);
  assert.equal(sha(root, REL), before);
  assert.equal(sha(root, 'cadence/sprint-1'), c.c4);
});

test('a commit made after the pass is not merged', (t) => {
  const { dir, root, env } = pickedProject(t, 'exit 0');
  assert.equal(suite(dir, env).ok, true);
  put(root, 'after.txt', 'late\n');
  save(root, 'after the pass');
  git(root, 'switch', '-q', REL);
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'pass-stale']);
  assert.equal(sha(root, REL), before);
});

test('a collision at the merge answers the files and leaves the release branch and the tree as they were', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  put(root, 'shared.txt', lines('release'));
  save(root, 'release changes the line');
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'release-moved', undefined]);
  assert.equal(sha(root, REL), before);
  assert.equal(mergeOpen(root), false);
  quiet(root);
});

test('a release branch that moved since the landing started refuses the finish with nothing merged, however little the commit touches', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0');
  put(root, 'unrelated.txt', 'a file no pick touches\n');
  save(root, 'release moves on');
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], JSON.stringify(r));
  assert.match(r.detail, new RegExp(before.slice(0, 10)));
  assert.match(r.hint, /landing-drop/);
  assert.match(r.hint, /nothing was merged/);
  assert.equal(sha(root, REL), before);
  assert.equal(mergeOpen(root), false);
  keptBack(dir, root, c.c4);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['done', 'done', 'done', 'done']);
});

test('a sprint branch that moved since the landing started refuses the finish before the merge, and no story moves', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0');
  git(root, 'switch', '-q', 'cadence/sprint-1');
  put(root, 'late-fix.txt', 'a fix made after the start\n');
  save(root, 'sprint branch moves on');
  const moved = sha(root, 'HEAD');
  git(root, 'switch', '-q', REL);
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'sprint-branch-moved'], JSON.stringify(r));
  assert.match(r.detail, new RegExp(moved.slice(0, 10)));
  assert.match(r.detail, new RegExp(c.c4.slice(0, 10)));
  assert.match(r.hint, /nothing was merged/);
  assert.equal(sha(root, REL), before);
  assert.equal(sha(root, 'cadence/sprint-1'), moved);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['done', 'done', 'done', 'done']);
  assert.deepEqual(r.commits, [moved]);
  const saved = cli(dir, env, 'sprint', 'landing-drop', '--id', '1');
  assert.deepEqual(saved.commits, [moved]);
  assert.notEqual(saved.saved_branch, 'cadence/sprint-1');
  assert.equal(sha(root, saved.saved_branch), moved);
  assert.equal(sha(root, 'cadence/sprint-1'), moved);
});

test('a release branch and a sprint branch that both moved since the start answer sprint-branch-moved, the one the review asks about, and nothing is merged', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0');
  put(root, 'unrelated.txt', 'a file no pick touches\n');
  save(root, 'release moves on');
  git(root, 'switch', '-q', 'cadence/sprint-1');
  put(root, 'late-fix.txt', 'a fix made after the start\n');
  save(root, 'sprint branch moves on');
  const moved = sha(root, 'HEAD');
  git(root, 'switch', '-q', REL);
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'sprint-branch-moved'], JSON.stringify(r));
  assert.match(r.detail, new RegExp(moved.slice(0, 10)));
  assert.equal(sha(root, REL), before);
  assert.equal(sha(root, 'cadence/sprint-1'), moved);
  assert.equal(mergeOpen(root), false);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['done', 'done', 'done', 'done']);
  assert.notEqual(c.c4, moved);
});

test('with every story going back, a sprint branch that moved since the start refuses the finish before any record is written', (t) => {
  const { dir, root } = project(t);
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const env = { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') };
  git(root, 'switch', '-q', 'cadence/sprint-1');
  put(root, 'late-fix.txt', 'a fix made after the start\n');
  save(root, 'sprint branch moves on');
  const moved = sha(root, 'HEAD');
  git(root, 'switch', '-q', REL);
  const records = readFileSync(storyFile(dir, 1), 'utf8');
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'sprint-branch-moved'], JSON.stringify(r));
  assert.match(r.detail, new RegExp(moved.slice(0, 10)));
  assert.match(r.hint, /nothing was merged/);
  assert.equal(sha(root, 'cadence/sprint-1'), moved);
  assert.equal(readFileSync(storyFile(dir, 1), 'utf8'), records);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['done', 'done', 'done', 'done']);
});

test('a commit that lands on the release branch after the finish\'s checks and before its merge is refused release-moved, and nothing is merged', async (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0');
  const lock = join(root, '.git', 'cadence-merge.lock');
  // the merge lock held, the finish's checks pass and its merge waits on the lock: the commit goes in there. No seam sits between the two inside one call, so the wait is timed
  writeFileSync(lock, '');
  const child = spawn('node', [AGILE_BIN, 'sprint', 'landing-finish', '--id', '1', '--dir', dir], { env: { ...process.env, ...agileEnv(dir), ...env } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const exited = new Promise((res) => child.on('close', res));
  await sleep(1000);
  put(root, 'late.txt', 'a commit between the checks and the merge\n');
  save(root, 'release moves under the finish');
  const moved = sha(root, REL);
  unlinkSync(lock);
  await exited;
  const r = JSON.parse(out);
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], out);
  assert.match(r.hint, /nothing was merged/);
  assert.equal(sha(root, REL), moved);
  assert.equal(mergeOpen(root), false);
  keptBack(dir, root, c.c4);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['done', 'done', 'done', 'done']);
});

test('a release branch that took a commit of the landing and undid it is release-moved, though its tip differs from the start in no file', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0');
  const base = sha(root, REL);
  const [first] = git(root, 'rev-list', '--reverse', `${base}..${LAND}`).split('\n');
  git(root, 'merge', '-q', '--no-ff', '-m', 'take a pick by hand', first);
  git(root, 'revert', '-m', '1', '--no-edit', 'HEAD');
  assert.equal(git(root, 'diff', '--name-only', base, REL), '');
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], JSON.stringify(r));
  assert.equal(sha(root, REL), before);
  assert.equal(mergeOpen(root), false);
  keptBack(dir, root, c.c4);
});

test('a submodule bump on the release branch outside the records folder is release-moved, with diff.ignoreSubmodules set to all', (t) => {
  const link = (root, at) => git(root, 'update-index', '--add', '--cacheinfo', `160000,${at},vendor/dep`);
  const { dir, root, env, c } = landedProject(t, 'exit 0', { release: (root) => { mkdirSync(join(root, 'vendor', 'dep'), { recursive: true }); link(root, '1'.repeat(40)); git(root, 'commit', '-q', '-m', 'a submodule'); } });
  git(root, 'config', 'diff.ignoreSubmodules', 'all');
  link(root, '2'.repeat(40));
  git(root, 'commit', '-q', '-m', 'bump the submodule');
  assert.equal(git(root, 'diff', '--name-only', 'HEAD~1', 'HEAD'), '');
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], JSON.stringify(r));
  assert.equal(sha(root, REL), before);
  keptBack(dir, root, c.c4);
});

test('the finish refuses from the landing branch and with no start made', (t) => {
  const { dir, root, env } = pickedProject(t, 'exit 0');
  assert.equal(suite(dir, env).ok, true);
  const a = finish(dir, env);
  assert.deepEqual([a.ok, a.reason], [false, 'wrong-branch']);
  assert.equal(sha(root, REL) === sha(root, LAND), false);
  assert.equal(a.hint, `run git switch --no-overwrite-ignore ${REL}, then re-run; nothing was merged`);

  const none = project(t);
  const b = finish(none.dir);
  assert.deepEqual([b.ok, b.reason], [false, 'no-landing']);
});

test('a sprint that is not in review with the outcome sent-back is not merged', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  rewrite(sprintRecord(dir), { review: 'accepted' });
  const before = sha(root, REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'bad-move']);
  assert.equal(sha(root, REL), before);
});

test('with nothing to land the finish merges nothing and asks for no suite, on the release branch alone', (t) => {
  const { dir, root } = project(t);
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const before = sha(root, REL);
  const env = { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') };
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.merged, r.nothing_to_land], [true, false, true]);
  assert.equal(sha(root, REL), before);
  git(root, 'branch', '-f', 'main', REL);
  git(root, 'switch', '-q', 'main');
  const off = finish(dir, env);
  assert.deepEqual([off.ok, off.reason], [false, 'wrong-branch']);
});

const status = (dir) => readJson(storyFile(dir, 1)).status;
const dirtyPaths = (root) => git(root, 'status', '--porcelain', '--untracked-files=no').split('\n').filter((l) => l !== '').map((l) => l.replace(/^\s*\S+\s+/, ''));
/** What a finish that stopped before its merge leaves: the sprint's branch where it was and ST-1 still done. */
const keptBack = (dir, root, branchAt) => {
  assert.equal(sha(root, 'cadence/sprint-1'), branchAt);
  assert.equal(status(dir), 'done');
};

test('the whole landing: the stories go back to ready at the top of the backlog, the sprint\'s branch goes last, and only agile records change', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.moved, r.sprint_branch_deleted], [true, ['ST-2', 'ST-1'], true]);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['ready', 'ready', 'done', 'done']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  const paths = dirtyPaths(root);
  assert.notEqual(paths.length, 0);
  assert.deepEqual(paths.filter((p) => !p.startsWith('.planning/agile/')), []);
  assert.deepEqual(cli(dir, {}, 'backlog', 'show').record.map((e) => e.id).slice(0, 2), ['ST-1', 'ST-2']);
});

// --- the records the finish carries (D-30) ---

const REVIEW = '.planning/agile/stories/ST-3.json.records/REVIEW-1.md';
const SPRINT_FILE = '.planning/agile/sprints/1/sprint.json';
// The sprint adds a review and a backlog item, drops a note and keeps ST-3 without a held field.
const captured = (root, dir) => {
  const { held, ...older } = readJson(storyFile(dir, 3));
  writeFileSync(storyFile(dir, 3), json(older));
  put(root, REVIEW, '# review\n\nfound nothing\n');
  unlinkSync(join(root, OLD_NOTE));
  const body = payloadFile(dir, { name: 'captured on the sprint' });
  assert.equal(cli(dir, {}, 'backlog', 'add', '--payload', body).ok, true);
  unlinkSync(body);
};
const shown = (root, tip, path) => git(root, 'show', `${tip}:${path}`);
const ST9 = '.planning/agile/stories/ST-9.json';

test('in a project below the repository\'s top, the finish brings the sprint branch\'s committed records to the release branch', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0', { sub: true, tracked: true });
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.moved], [true, ['ST-2', 'ST-1']]);
  for (const file of [SPRINT_FILE, '.planning/agile/stories/ST-3.json']) assert.equal(readFileSync(join(root, file), 'utf8'), `${git(root, 'show', `${c.tip}:./${file}`)}\n`, file);
  assert.deepEqual([readJson(sprintRecord(dir)).status, readJson(sprintRecord(dir)).review], ['in-review', 'sent-back']);
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged, again.commit], [true, false, null]);
});

const OWN_DIR = '.planning/agile/sprints/1/sprint.json.records';
const DIFF = '1111111111111111-2222222222222222';
const OWN_REVIEW = `${OWN_DIR}/REVIEW-diff-${DIFF}.md`;
const finding = { severity: 'high', file: 'lib/a.js', line: 2, claim: 'wrong result' };

test('a resumed landing checks the committed sprint diff before picking any story that holds the file', (t) => {
  const { root, dir } = project(t, { tracked: true, onSprint: (r, d) => {
    rewrite(storyFile(d, 3), { files: ['lib/'] });
    rewrite(storyFile(d, 4), { files: [finding.file] });
    put(r, OWN_REVIEW, json({ findings: [finding] }));
  } });
  const refused = start(dir, 'ST-1');
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'open-finding', ['lib/a.js']], JSON.stringify(refused));
  assert.deepEqual(refused.stories.sort(), ['ST-3', 'ST-4']);
  assert.equal(refused.finding.claim, finding.claim);
  assert.equal(existsSync(landingRecord(dir)), false);
  assert.equal(branches(root), '');
  const ok = start(dir, 'ST-3');
  assert.deepEqual(ok.going_back, ['ST-3', 'ST-4']);
});

test('a restart reads the latest committed diff even when an older review sorts last', (t) => {
  const { dir } = project(t, { tracked: true, onSprint: (r, d) => {
    rewrite(storyFile(d, 3), { files: [finding.file] });
    put(r, `${OWN_DIR}/REVIEW-diff-ffffffffffffffff-eeeeeeeeeeeeeeee.md`, json({ findings: [finding] }));
    git(r, 'add', OWN_DIR);
    git(r, 'commit', '-qm', 'first review');
    put(r, OWN_REVIEW, json({ findings: [] }));
  } });
  const got = start(dir, 'ST-1');
  assert.equal(got.ok, true, JSON.stringify(got));
});

test('a sprint review in the working tree blocks until overridden and stays in its own folder', (t) => {
  const { root, dir } = project(t);
  rewrite(storyFile(dir, 3), { files: ['docs/lib/'] });
  put(root, OWN_REVIEW, json({ repo: 'docs', findings: [{ ...finding, severity: 'blocker' }] }));
  const blocked = start(dir, 'ST-1');
  assert.deepEqual([blocked.reason, blocked.files], ['open-finding', ['docs/lib/a.js']]);
  const ruling = { phase: 'agile/sprints/1/sprint.json', repo: 'docs', trigger: 'diff', discriminator: DIFF, round: 1,
    entries: [{ ...finding, severity: 'blocker', ruling: 'survived', overridden: true }] };
  put(root, `${OWN_DIR}/ADJUDICATION-diff-${DIFF}.json`, json(ruling));
  const bytes = readFileSync(join(root, OWN_REVIEW));
  assert.equal(start(dir, 'ST-1').ok, true);
  assert.deepEqual(readFileSync(join(root, OWN_REVIEW)), bytes);
});

test('a send-back carries the sprint review and leaves the file intact across a second finish', (t) => {
  const text = json({ findings: [finding] });
  const { dir, root, env } = landedProject(t, 'exit 0', { tracked: true, onSprint: (r, d) => {
    rewrite(storyFile(d, 1), { files: [finding.file] });
    put(r, OWN_REVIEW, text);
  } });
  const result = finish(dir, env);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(readFileSync(join(root, OWN_REVIEW), 'utf8'), text);
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
  git(root, 'add', '--', '.planning/agile/');
  git(root, 'commit', '-q', '-m', 'docs: send sprint 1 back');
  assert.equal(git(root, 'show', `${REL}:${OWN_REVIEW}`), text.trim());
});

test('an untracked review stays beside the sprint record after a send-back', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0', { settings: { planning: { commit_docs: false } } });
  const text = json({ findings: [finding] });
  put(root, OWN_REVIEW, text);
  for (let i = 0; i < 2; i++) {
    assert.equal(finish(dir, env).ok, true);
    assert.equal(readFileSync(join(root, OWN_REVIEW), 'utf8'), text);
  }
});

test('the landing refuses a link in place of the sprint review folder and leaves the target alone', (t) => {
  const { dir, root } = project(t);
  const other = join(scratch('cad-landing-beside-', t), 'elsewhere');
  mkdirSync(other);
  symlinkSync(other, join(root, OWN_DIR));
  const r = start(dir, 'ST-1');
  assert.deepEqual([r.ok, r.reason], [false, 'invalid-record'], JSON.stringify(r));
  assert.deepEqual(readdirSync(other), []);
  assert.equal(branches(root), '');
});

test('the landing refuses an unreadable records folder before making a branch', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads any folder');
  const { dir, root } = project(t);
  put(root, OWN_REVIEW, json({ findings: [finding] }));
  chmodSync(join(root, OWN_DIR), 0o000);
  let r;
  try { r = start(dir, 'ST-1'); } finally { chmodSync(join(root, OWN_DIR), 0o755); }
  assert.deepEqual([r.ok, r.reason], [false, 'invalid-record'], JSON.stringify(r));
  assert.match(r.detail, /EACCES/);
  assert.equal(branches(root), '');
});

test('with the records committed, the finish brings the sprint branch\'s agile files to the release branch, and the next step is the retrospective', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0', { tracked: true, onSprint: captured });
  const st9 = readFileSync(join(root, ST9));
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.moved, r.sprint_branch_deleted], [true, ['ST-2', 'ST-1'], true]);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  const at = (path) => readFileSync(join(root, path), 'utf8');
  assert.equal(at(SPRINT_FILE), `${shown(root, c.tip, SPRINT_FILE)}\n`);
  assert.deepEqual([readJson(sprintRecord(dir)).status, readJson(sprintRecord(dir)).review], ['in-review', 'sent-back']);
  for (const n of [3, 4]) assert.equal(at(`.planning/agile/stories/ST-${n}.json`), `${shown(root, c.tip, `.planning/agile/stories/ST-${n}.json`)}\n`, `ST-${n}`);
  for (const n of [1, 2]) {
    const file = `.planning/agile/stories/ST-${n}.json`;
    const built = JSON.parse(shown(root, c.tip, file));
    const went = { sprint: 1, range: built.range, no_commit: built.no_commit, result: built.result };
    assert.equal(at(file), json({ ...built, status: 'ready', range: [], no_commit: false, result: '', went_back: [went], requirements: [], planned: false }), `ST-${n}`);
  }
  assert.equal(at(REVIEW), `${shown(root, c.tip, REVIEW)}\n`);
  assert.equal(existsSync(join(root, OLD_NOTE)), false);
  const entries = cli(dir, {}, 'backlog', 'show').record;
  assert.deepEqual(entries.map((e) => e.id).slice(0, 2), ['ST-1', 'ST-2']);
  assert.equal(entries.some((e) => e.record?.name === 'captured on the sprint'), true);
  assert.deepEqual(readFileSync(join(root, ST9)), st9);
  assert.deepEqual(dirtyPaths(root).filter((p) => !p.startsWith('.planning/agile/')), []);
  assert.equal(git(root, 'status', '--porcelain', '--', ':(exclude).planning/agile'), '');

  const tree = fileTree(join(dir, 'agile'));
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged, again.commit], [true, false, null]);
  assert.deepEqual(fileTree(join(dir, 'agile')), tree);

  git(root, 'add', '.planning');
  git(root, 'commit', '-q', '-m', 'the landing\'s records');
  const step = cli(dir, {}, 'step');
  assert.deepEqual([step.step, step.sprint], ['retrospective', 1]);
});

/** One story edited through `story edit`, the payload file gone again so the tree holds only records. */
const edit = (dir, id, delivers) => {
  const body = payloadFile(dir, { delivers });
  assert.equal(cli(dir, {}, 'story', 'edit', '--id', id, '--payload', body).ok, true);
  unlinkSync(body);
};
const commitRecords = (root, msg) => { git(root, 'add', '.planning'); git(root, 'commit', '-q', '-m', msg); };

test('a record both branches changed stops the finish with the file listed and nothing changed, and goes on once the release branch\'s change is reverted', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0', {
    tracked: true,
    onSprint: (_, d) => edit(d, 'ST-9', 'the sprint\'s edit'),
    release: (r) => { edit(join(r, '.planning'), 'ST-9', 'the release branch\'s edit'); commitRecords(r, 'release edits ST-9'); },
  });
  const before = sha(root, REL);
  const tree = fileTree(join(dir, 'agile'));
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'records-collision', [ST9]]);
  assert.match(r.detail, /cadence\/sprint-1/);
  assert.match(r.detail, /release\/v5\.0/);
  assert.match(r.hint, /git revert/);
  assert.doesNotMatch(r.hint, /put it on/);
  assert.equal(sha(root, REL), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.deepEqual(fileTree(join(dir, 'agile')), tree);
  assert.equal(sha(root, 'cadence/sprint-1'), c.tip);

  git(root, 'revert', '--no-edit', git(root, 'log', '-1', '--format=%H', '--grep', 'release edits ST-9'));
  const again = finish(dir, env);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(readJson(storyFile(dir, 9)).delivers, 'the sprint\'s edit');
});

test('a backlog item added only on the release branch stays through the finish, which carries only what the sprint\'s branch changed', (t) => {
  const { dir, env } = landedProject(t, 'exit 0', {
    tracked: true,
    release: (r) => {
      const d = join(r, '.planning');
      const body = payloadFile(d, { name: 'added on the release branch' });
      assert.equal(cli(d, {}, 'backlog', 'add', '--payload', body).ok, true);
      unlinkSync(body);
      commitRecords(r, 'release adds an item');
    },
  });
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  const entries = cli(dir, {}, 'backlog', 'show').record;
  assert.equal(entries.some((e) => e.record?.name === 'added on the release branch'), true);
  assert.deepEqual(entries.map((e) => e.id).slice(0, 2), ['ST-1', 'ST-2']);
});

// --- what the carry can refuse is refused before the merge ---

const NOTES = '.planning/agile/notes';
const GUIDE = `${NOTES}/guide`;
const GUIDE_INDEX = `${GUIDE}/index.md`;
/** A finish that stopped before its merge: the release branch where it was, the sprint's branch kept, the tree and the agile folder as they were, and no journal left. */
const stoppedBefore = (p, r, reason) => {
  assert.deepEqual([r.ok, r.reason], [false, reason], JSON.stringify(r));
  assert.match(r.hint, /nothing was merged/);
  assert.equal(sha(p.root, REL), p.before);
  assert.equal(git(p.root, 'branch', '--list', 'cadence/sprint-1') === '', false);
  assert.equal(existsSync(join(p.dir, 'agile', 'pending.json')), false);
};

test('a link under the agile folder on the sprint\'s branch is refused before the merge, and the hint\'s word is true', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true, onSprint: (root) => symlinkSync('../stories/ST-1.json', join(root, NOTES, 'link.md')) });
  p.before = sha(p.root, REL);
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'carry-unsupported');
  assert.match(r.hint, /landing-start/);
  assert.equal(git(p.root, 'status', '--porcelain'), '');
});

test('a file on the release branch where the sprint adds a folder of that name is a records collision, and no journal is left', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true, onSprint: (root) => put(root, GUIDE_INDEX, 'guide\n'), release: (root) => { put(root, GUIDE, 'a file\n'); commitRecords(root, 'release adds a file'); } });
  p.before = sha(p.root, REL);
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'records-collision');
  assert.deepEqual(r.files.map((f) => f.replace(/^.*notes\//, '')).sort((a, b) => a.localeCompare(b)), ['guide', 'guide/index.md']);
});

test('a file the sprint turned into a folder is carried: the file goes before the folder is made', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0', { tracked: true, onSprint: (r) => { unlinkSync(join(r, OLD_NOTE)); put(r, `${OLD_NOTE}/x.md`, 'x\n'); } });
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(readFileSync(join(root, OLD_NOTE, 'x.md'), 'utf8'), 'x\n');
  assert.equal(existsSync(join(dir, 'agile', 'pending.json')), false);
});

test('an untracked file the release branch holds where the carry would write a folder is refused before the merge, and the store is not wedged', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true, onSprint: (r) => put(r, GUIDE_INDEX, 'guide\n') });
  p.before = sha(p.root, REL);
  put(p.root, GUIDE, 'mine\n');
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'carry-blocked');
  assert.deepEqual(r.files, [GUIDE]);
  assert.equal(readFileSync(join(p.root, GUIDE), 'utf8'), 'mine\n');
  edit(p.dir, 'ST-9', 'still writable');
  assert.equal(readJson(storyFile(p.dir, 9)).delivers, 'still writable');
});

test('a path under the journal\'s name on the sprint\'s branch is refused before the merge, and the hint\'s way on works', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true, onSprint: (root) => put(root, '.planning/agile/pending.json/note.md', 'x\n') });
  p.before = sha(p.root, REL);
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'carry-reserved');
  assert.match(r.hint, /landing-start/);
  assert.equal(r.hint.includes(landingRecord(p.dir)), true);
  edit(p.dir, 'ST-9', 'still writable');
  assert.equal(readJson(storyFile(p.dir, 9)).delivers, 'still writable');

  // the hint: fix it on the sprint's branch, remove the landing file and branch, start again
  git(p.root, 'stash', '-q');
  git(p.root, 'switch', '-q', 'cadence/sprint-1');
  git(p.root, 'rm', '-rq', '.planning/agile/pending.json');
  git(p.root, 'commit', '-q', '-m', 'take the journal\'s name off the branch');
  git(p.root, 'switch', '-q', REL);
  git(p.root, 'stash', 'pop', '-q');
  commitRecords(p.root, 'release records');
  unlinkSync(landingRecord(p.dir));
  git(p.root, 'branch', '-D', LAND);
  assert.equal(start(p.dir, 'ST-1').ok, true);
  git(p.root, 'switch', '-q', LAND);
  assert.equal(pick(p.dir).ok, true);
  assert.equal(suite(p.dir, p.env).ok, true);
  git(p.root, 'switch', '-q', REL);
  const again = finish(p.dir, p.env);
  assert.equal(again.ok, true, JSON.stringify(again));
});

test('a story name that differs from a record\'s only in letter case is refused before the merge, as the journal would refuse it after', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true, onSprint: (root) => put(root, '.planning/agile/stories/st-9.json', '{}\n') });
  p.before = sha(p.root, REL);
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'carry-unwritable');
  assert.match(r.hint, /landing-start/);
  assert.equal(git(p.root, 'status', '--porcelain'), '');
  edit(p.dir, 'ST-9', 'still writable');
  assert.equal(readJson(storyFile(p.dir, 9)).delivers, 'still writable');
});

test('a story file no sprint lists that is not a valid story is refused before the merge', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true, onSprint: (root) => put(root, '.planning/agile/stories/ST-77.json', 'not json\n') });
  p.before = sha(p.root, REL);
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'carry-unwritable');
  assert.match(r.detail, /ST-77\.json/);
  assert.match(r.hint, /landing-start/);
  assert.equal(git(p.root, 'status', '--porcelain'), '');
});

test('a story record the release branch holds uncommitted is kept and the finish refused before the merge, on the first run too', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true });
  p.before = sha(p.root, REL);
  rewrite(storyFile(p.dir, 1), { delivers: 'mine, not committed' });
  const bytes = readFileSync(storyFile(p.dir, 1));
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'unsaved-records');
  assert.deepEqual(r.files, ['.planning/agile/stories/ST-1.json']);
  assert.deepEqual(readFileSync(storyFile(p.dir, 1)), bytes);
});

test('a folder the sprint turned into a file is carried from a clean tree, and a finish run again after a file turned into a folder ends in the same place', (t) => {
  const folder = landedProject(t, 'exit 0', { tracked: true, onSprint: (r) => { unlinkSync(join(r, OLD_NOTE)); rmdirSync(join(r, NOTES)); put(r, NOTES, 'now a file\n'); } });
  const a = finish(folder.dir, folder.env);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(readFileSync(join(folder.root, NOTES), 'utf8'), 'now a file\n');
  assert.equal(finish(folder.dir, folder.env).ok, true);

  const file = landedProject(t, 'exit 0', { tracked: true, onSprint: (r) => { unlinkSync(join(r, OLD_NOTE)); put(r, `${OLD_NOTE}/x.md`, 'x\n'); } });
  assert.equal(finish(file.dir, file.env).ok, true);
  const tree = fileTree(join(file.dir, 'agile'));
  const again = finish(file.dir, file.env);
  assert.deepEqual([again.ok, again.merged], [true, false], JSON.stringify(again));
  assert.deepEqual(fileTree(join(file.dir, 'agile')), tree);
});

test('a checkout that converts line endings is not unsaved records', (t) => {
  const p = landedProject(t, 'exit 0', { tracked: true });
  git(p.root, 'config', 'core.autocrlf', 'true');
  const file = join(p.root, SPRINT_FILE);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
  // what a checkout that converts leaves: the index holds the file as it stands, and the blob is the same
  git(p.root, 'add', '--', SPRINT_FILE);
  assert.equal(git(p.root, 'status', '--porcelain', '--untracked-files=no'), '');
  const r = finish(p.dir, p.env);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('an untracked file at a path the sprint deleted is kept and the finish refused before the merge', (t) => {
  const p = landedProject(t, 'exit 0', {
    tracked: true,
    onSprint: (root) => unlinkSync(join(root, OLD_NOTE)),
    release: (root) => { git(root, 'rm', '-q', OLD_NOTE); commitRecords(root, 'release drops the note'); },
  });
  p.before = sha(p.root, REL);
  put(p.root, OLD_NOTE, 'mine\n');
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'unsaved-records');
  assert.deepEqual(r.files, [OLD_NOTE]);
  assert.equal(readFileSync(join(p.root, OLD_NOTE), 'utf8'), 'mine\n');
});

test('a sprint record the release branch changed and the sprint\'s branch did not is checked before the merge, since the stories move on it', (t) => {
  const p = landedProject(t, 'exit 0', {
    tracked: true,
    atBase: { status: 'in-review', review: 'sent-back', branch: 'cadence/sprint-1' },
    release: (root) => { rewrite(join(root, SPRINT_FILE), { review: 'accepted' }); commitRecords(root, 'release rules on the sprint'); },
  });
  p.before = sha(p.root, REL);
  const r = finish(p.dir, p.env);
  stoppedBefore(p, r, 'bad-move');
  assert.deepEqual(readJson(storyFile(p.dir, 1)).status, 'ready');
});

test('a committed sprint record that does not read is refused by the start, naming the file, and nothing is made', (t) => {
  const { dir, root } = project(t, { tracked: true, onSprint: (r) => writeFileSync(join(r, SPRINT_FILE), '{ not json') });
  const r = start(dir, 'ST-1');
  assert.deepEqual([r.ok, r.reason], [false, 'invalid-record'], JSON.stringify(r));
  assert.match(r.detail, /sprint\.json/);
  assert.match(r.detail, /JSON/);
  assert.equal(branches(root), '');
  assert.equal(existsSync(landingRecord(dir)), false);
});

test('a finish that stops before its merge leaves the sprint\'s branch and every story where they were', (t) => {
  const bad = landedProject(t, 'exit 1');
  assert.equal(finish(bad.dir, bad.env).ok, false);
  keptBack(bad.dir, bad.root, bad.c.c4);

  const none = pickedProject(t, 'exit 0');
  git(none.root, 'switch', '-q', REL);
  assert.equal(finish(none.dir, none.env).ok, false);
  keptBack(none.dir, none.root, none.c.c4);

  const skipped = started(t);
  git(skipped.root, 'switch', '-q', REL);
  assert.equal(finish(skipped.dir).ok, false);
  keptBack(skipped.dir, skipped.root, skipped.c.c4);

  const late = pickedProject(t, 'exit 0');
  assert.equal(suite(late.dir, late.env).ok, true);
  put(late.root, 'after.txt', 'late\n');
  save(late.root, 'after the pass');
  git(late.root, 'switch', '-q', REL);
  assert.equal(finish(late.dir, late.env).ok, false);
  keptBack(late.dir, late.root, late.c.c4);

  const clash = landedProject(t, 'exit 0');
  put(clash.root, 'shared.txt', lines('release'));
  save(clash.root, 'release changes the line');
  assert.equal(finish(clash.dir, clash.env).reason, 'release-moved');
  keptBack(clash.dir, clash.root, clash.c.c4);

  const unsigned = landedProject(t, 'exit 0');
  git(unsigned.root, 'config', 'commit.gpgsign', 'true');
  git(unsigned.root, 'config', 'gpg.program', 'false');
  const before = sha(unsigned.root, REL);
  assert.equal(finish(unsigned.dir, unsigned.env).ok, false);
  assert.equal(sha(unsigned.root, REL), before);
  assert.equal(mergeOpen(unsigned.root), false);
  keptBack(unsigned.dir, unsigned.root, unsigned.c.c4);
});

test('run again over an uncommitted tree, a finish deletes the branch put back and leaves each story\'s file as it was', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0');
  assert.equal(finish(dir, env).ok, true);
  const bytes = [1, 2, 3, 4].map((n) => readFileSync(storyFile(dir, n)));
  git(root, 'branch', 'cadence/sprint-1', readJson(landingRecord(dir)).sprint_tip);
  assert.equal(sha(root, 'cadence/sprint-1'), c.c4);
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged, again.sprint_branch_deleted], [true, false, true]);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.deepEqual([1, 2, 3, 4].map((n) => readFileSync(storyFile(dir, n))), bytes);
});

test('a finish run again after its carry keeps a backlog change made since and not committed, and puts no story back twice', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0', { tracked: true, onSprint: captured });
  assert.equal(finish(dir, env).ok, true);
  git(root, 'branch', 'cadence/sprint-1', readJson(landingRecord(dir)).sprint_tip);
  capture(dir, 'added after the first run');
  const again = finish(dir, env);
  assert.equal(again.ok, true, JSON.stringify(again));
  const entries = cli(dir, {}, 'backlog', 'show').record;
  assert.equal(entries.some((e) => e.record?.name === 'added after the first run'), true);
  assert.deepEqual(entries.map((e) => e.id).slice(0, 2), ['ST-1', 'ST-2']);
  assert.equal(entries.filter((e) => e.id === 'ST-1' || e.id === 'ST-2').length, 2);
  assert.deepEqual([1, 2].map((n) => readJson(storyFile(dir, n)).status), ['ready', 'ready']);
});

test('a landing file that names another branch than the sprint\'s own is refused before the merge, and that branch stays where it was', (t) => {
  for (const name of ['cadence/other', 'main']) {
    const { dir, root, env } = landedProject(t, 'exit 0');
    const tip = readJson(landingRecord(dir)).sprint_tip;
    git(root, 'branch', '-f', name, tip);
    rewrite(landingRecord(dir), { sprint_branch: name });
    const heads = [REL, name, 'cadence/sprint-1'].map((b) => sha(root, b));
    const r = finish(dir, env);
    assert.deepEqual([r.ok, r.reason], [false, 'not-sprint-branch'], name + ': ' + JSON.stringify(r));
    assert.ok(r.detail.includes(name), name);
    assert.match(r.hint, /nothing was merged/, name);
    assert.deepEqual([REL, name, 'cadence/sprint-1'].map((b) => sha(root, b)), heads, name);
    assert.equal(sha(root, name), tip, name);
  }
});

test('a branch of the sprint\'s name that points anywhere else is kept, and the finish says so', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  assert.equal(finish(dir, env).ok, true);
  git(root, 'switch', '-q', '-c', 'cadence/sprint-1', REL);
  put(root, 'other.txt', 'other\n');
  save(root, 'something else');
  const other = sha(root, 'HEAD');
  git(root, 'switch', '-q', REL);
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason], [false, 'sprint-branch-kept']);
  assert.equal(r.detail.includes(other.slice(0, 10)), true);
  assert.equal(sha(root, 'cadence/sprint-1'), other);
});

test('with every story sent back nothing merges, all four go back and the sprint\'s branch is deleted', (t) => {
  const { dir, root } = project(t);
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const before = sha(root, REL);
  const r = finish(dir, { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.moved, r.sprint_branch_deleted], [false, ['ST-4', 'ST-3', 'ST-2', 'ST-1'], true]);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['ready', 'ready', 'ready', 'ready']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(sha(root, REL), before);
});

test('the release branch holds a commit by its own ref, not by where HEAD is', (t) => {
  const { root } = pickedProject(t, 'exit 0');
  const tip = sha(root, LAND);
  assert.deepEqual(branchHolds(root, REL, tip), { ok: true, held: false });
  assert.deepEqual(branchHolds(root, LAND, tip), { ok: true, held: true });
  git(root, 'switch', '-q', REL);
  git(root, 'merge', '-q', '--no-ff', '-m', 'in', LAND);
  git(root, 'switch', '-q', LAND);
  assert.deepEqual(branchHolds(root, REL, tip), { ok: true, held: true });
});

test('a branch checked out in another worktree is kept, one at the commit the landing read goes, one anywhere else stays', (t) => {
  const { root, c } = landedProject(t, 'exit 0');
  const tree = join(scratch('cad-landing-tree-', t), 'wt');
  git(root, 'worktree', 'add', '-q', tree, 'cadence/sprint-1');
  const out = deleteBranchAt(root, 'cadence/sprint-1', c.c4);
  assert.deepEqual([out.ok, out.reason], [false, 'sprint-branch-checked-out']);
  assert.equal(sha(root, 'cadence/sprint-1'), c.c4);
  git(root, 'worktree', 'remove', '--force', tree);
  const moved = deleteBranchAt(root, 'cadence/sprint-1', c.c1);
  assert.deepEqual([moved.ok, moved.reason], [false, 'sprint-branch-kept']);
  assert.equal(sha(root, 'cadence/sprint-1'), c.c4);
  assert.deepEqual(deleteBranchAt(root, 'cadence/sprint-1', c.c4), { ok: true, deleted: true });
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
});

// --- a story that never started goes back with its held mark (D-12) ---

const HELD = 'too big: the build found a migration and a rewrite in one story';
/** project() with its four story records replaced by what `make` answers for the commits the fixture made and the sprint listing `listed`, committed with the rest, so a landing runs on them. */
function rewritten(t, make, listed) {
  const p = project(t);
  const recs = make(p.c);
  for (const n of [1, 2, 3, 4]) unlinkSync(storyFile(p.dir, n));
  for (const r of recs) writeFileSync(storyFile(p.dir, Number(r.id.slice(3))), json(r));
  rewrite(sprintRecord(p.dir), { stories: listed });
  git(p.root, 'add', '.planning');
  git(p.root, 'commit', '-q', '-m', 'held stories');
  return p;
}
const heldRec = (id, builds_on, held = '') => ({ ...storyRec(id, 'ready', []), builds_on, held });
const orderOf = (dir) => readJson(join(dir, 'agile', 'backlog.json')).order;
/** The start, the pick and the suite call for what goes back, then HEAD on the release branch. */
function landed(t, p, back) {
  const global = join(scratch('cad-landing-global-', t), 'config.json');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  const env = { CADENCE_GLOBAL_CONFIG: global, CADENCE_TEST_SEAM: '1' };
  const s = start(p.dir, back);
  assert.equal(s.ok, true, JSON.stringify(s));
  git(p.root, 'switch', '-q', LAND);
  assert.equal(pick(p.dir, env).ok, true);
  assert.equal(suite(p.dir, env).ok, true);
  git(p.root, 'switch', '-q', REL);
  return { env, s };
}

test('landing and gathering list the nested commits they leave in place, and the retrospective counts them', (t) => {
  const p = project(t);
  const { root, dir } = p;
  const clone = join(root, 'docs');
  mkdirSync(clone);
  git(clone, 'init', '-q', '-b', 'main');
  git(clone, 'commit', '--allow-empty', '-qm', 'base');
  const first = sha(clone, 'HEAD');
  git(clone, 'commit', '--allow-empty', '-qm', 'document ST-3');
  const last = sha(clone, 'HEAD');
  put(root, '.gitignore', 'docs/\n');
  const file = storyFile(dir, 3);
  rewrite(file, { range: [...readJson(file).range, { repo: 'docs', first, last }] });
  git(root, 'add', '.gitignore', '.planning');
  git(root, 'commit', '-qm', 'record the nested range');
  const expected = [{ repo: 'docs', story: 'ST-3', commits: [last] }];
  const review = cli(dir, {}, 'sprint', 'review', '--id', '1');
  assert.deepEqual(review.ranges, [{ repo: 'docs', story: 'ST-3', first, last }], JSON.stringify(review));
  const { s, env } = landed(t, p, 'ST-1');
  assert.deepEqual(s.not_moved, expected);
  const finished = finish(dir, env);
  assert.deepEqual(finished.not_moved, expected, JSON.stringify(finished));
  git(root, 'add', '.planning/agile');
  git(root, 'commit', '-qm', 'record the landing');
  const gathered = cli(dir, {}, 'release', 'gather');
  assert.deepEqual(gathered.not_moved, expected, JSON.stringify(gathered));
  const retro = cli(dir, {}, 'sprint', 'retro', '--id', '1');
  assert.equal(retro.evidence.stories.find((story) => story.id === 'ST-3').commits, 3);
  assert.equal(sha(clone, 'HEAD'), last);
});

test('a twice-failed story reaches review, stays out of the picks and goes back with its range archived', (t) => {
  const held = 'failed its check twice: lines 1';
  const p = rewritten(t, (c) => [
    { ...storyRec('ST-1', 'in-progress', [{ first: c.start['ST-1'], last: c.c1 }]), held },
    heldRec('ST-2', ['ST-1']),
  ], ['ST-1', 'ST-2']);
  const { dir, root } = p;
  rewrite(sprintRecord(dir), { status: 'building', review: '' });
  const review = cli(dir, {}, 'sprint', 'review', '--id', '1');
  assert.deepEqual([review.done, review.held, review.not_done], [[], ['ST-1'], ['ST-1', 'ST-2']]);
  assert.equal(review.next, 'review');
  assert.equal(review.next, cli(dir, {}, 'step').step);
  assert.equal(cli(dir, {}, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  assert.equal(cli(dir, {}, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back').ok, true);
  git(root, 'commit', '-qam', 'review');
  const saved = start(dir, 'ST-2');
  assert.deepEqual([saved.accepted, saved.going_back], [[], ['ST-1', 'ST-2']]);
  assert.equal(finish(dir).ok, true);
  const story = readJson(storyFile(dir, 1));
  assert.equal(story.status, 'ready');
  assert.equal(story.went_back[0].range[0].last, p.c.c1);
});

test('a held story and the story that builds on it go back to the top of the backlog as ready, the held reason as written, and a second finish puts nothing twice', (t) => {
  const p = rewritten(t, (c) => [storyRec('ST-1', 'done', [{ first: c.start['ST-1'], last: c.c1 }]), heldRec('ST-2', ['ST-1'], HELD), heldRec('ST-3', ['ST-2'])], ['ST-3', 'ST-2', 'ST-1']);
  const { dir, root } = p;
  const st2 = readFileSync(storyFile(dir, 2));
  const st3 = readFileSync(storyFile(dir, 3));
  assert.equal(existsSync(join(dir, 'agile', 'backlog.json')), false);
  const { env, s } = landed(t, p, 'ST-2');
  assert.deepEqual([s.going_back, s.accepted.map((a) => a.story)], [['ST-2', 'ST-3'], ['ST-1']]);
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.moved], [true, ['ST-3', 'ST-2']]);
  assert.deepEqual(orderOf(dir).slice(0, 2).sort(), ['ST-2', 'ST-3']);
  assert.deepEqual([2, 3].map((n) => readJson(storyFile(dir, n)).status), ['ready', 'ready']);
  assert.equal(readJson(storyFile(dir, 2)).held, HELD);
  assert.deepEqual([readFileSync(storyFile(dir, 2)), readFileSync(storyFile(dir, 3))], [st2, st3]);
  assert.equal(readJson(storyFile(dir, 1)).status, 'done');
  assert.equal(git(root, 'show', `${REL}:st1.txt`), '1');
  const order = orderOf(dir);
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged], [true, false]);
  assert.deepEqual(orderOf(dir), order);
  assert.deepEqual(['ST-2', 'ST-3'].map((id) => order.filter((e) => e === id).length), [1, 1]);
});

test('with every story held or building on a held one the landing has nothing to land, the finish merges nothing, and all of them are in the order', (t) => {
  const p = rewritten(t, () => [heldRec('ST-1', [], HELD), heldRec('ST-2', ['ST-1']), heldRec('ST-3', ['ST-2'])], ['ST-3', 'ST-2', 'ST-1']);
  const before = sha(p.root, REL);
  const s = start(p.dir, 'ST-1');
  assert.deepEqual([s.ok, s.nothing_to_land, s.going_back], [true, true, ['ST-1', 'ST-2', 'ST-3']]);
  const r = finish(p.dir, { CADENCE_GLOBAL_CONFIG: join(dirname(p.dir), 'absent.json') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.merged, r.moved], [false, ['ST-3', 'ST-2', 'ST-1']]);
  assert.equal(sha(p.root, REL), before);
  assert.deepEqual(orderOf(p.dir).slice(0, 3).sort(), ['ST-1', 'ST-2', 'ST-3']);
  assert.equal(readJson(storyFile(p.dir, 1)).held, HELD);
});

// --- a stopped landing (D-26, D-33): `step` answers review until the landing has finished, and `sprint standing` names the call that comes next ---

const stepOf = (dir) => cli(dir, {}, 'step');
const standingOf = (dir) => cli(dir, {}, 'sprint', 'standing', '--id', '1');
const refs = (root) => git(root, 'for-each-ref');
/** The two read-only calls at the point the last call left the project: both are made, neither writes, `step` says review exactly when the review hasn't finished, and the next call is the one named. */
function reads(dir, root, next, where) {
  const files = fileTree(join(dir, 'agile'));
  const heads = refs(root);
  const s = stepOf(dir);
  const at = standingOf(dir);
  assert.equal(at.ok, true, `${where}: ${JSON.stringify(at)}`);
  assert.equal(at.next, next, where);
  assert.equal(s.step, next === null ? 'retrospective' : 'review', where);
  assert.equal(s.step === 'review', at.standing !== 'finished', where);
  assert.deepEqual(fileTree(join(dir, 'agile')), files, `${where}: the calls wrote under the agile folder`);
  assert.equal(refs(root), heads, `${where}: the calls moved a ref`);
  return at;
}

for (const tracked of [true, false]) {
  const kind = tracked ? 'on the tracked repository' : 'on the untracked fixture';
  test(`${kind}, a sent-back outcome with no landing started is review from the release branch (and, tracked, from the sprint's branch), and the start is next`, (t) => {
    const { dir, root } = project(t, { tracked });
    const at = reads(dir, root, 'landing-start', 'release branch');
    assert.deepEqual([at.standing, at.outcome, at.branch, at.release_branch, at.landing], ['sent-back-not-landed', 'sent-back', 'cadence/sprint-1', REL, null]);
    // the untracked fixture commits .planning/ on the release branch alone, so there is no records folder to read once HEAD is on the sprint's branch
    if (!tracked) return;
    git(root, 'switch', '-q', 'cadence/sprint-1');
    reads(dir, root, 'landing-start', 'sprint branch');
  });

  test(`${kind}, a pick that collided, a settled pick and a failed suite each leave review, and each names the call that comes next`, (t) => {
    const p = started(t, { tracked, release: (r) => { put(r, 'shared.txt', lines('release')); save(r, 'release edit'); } });
    const { dir, root } = p;
    const at = reads(dir, root, 'landing-pick', 'after the start');
    assert.deepEqual([at.landing.landing_branch, at.landing.landing_base, at.landing.nothing_to_land, at.landing.going_back], [LAND, sha(root, LAND), false, ['ST-1', 'ST-2']]);
    const r = pick(dir);
    assert.deepEqual([r.ok, r.reason], [false, 'collision']);
    reads(dir, root, 'landing-pick', 'after a pick that collided, HEAD on the landing branch');
    settleByHand(p);
    reads(dir, root, 'landing-pick-settled', 'after the collision was settled by hand');
    assert.equal(settle(dir).ok, true);
    reads(dir, root, 'landing-suite', 'after the settled pick');
    const global = join(scratch('cad-landing-global-', t), 'config.json');
    writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 1' } }));
    const env = { CADENCE_GLOBAL_CONFIG: global, CADENCE_TEST_SEAM: '1' };
    assert.equal(suite(dir, env).ok, false);
    const stopped = reads(dir, root, 'suite-failed', 'after a suite that failed');
    assert.equal(stopped.landing.output_file, '.planning/agile/sprints/1/landing-suite.log');
    writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 0' } }));
    assert.equal(suite(dir, env).reason, 'suite-failed');
    assert.equal(retry(dir, env).ok, true);
    reads(dir, root, 'landing-finish', 'after a suite that passed');
    git(root, 'switch', '-q', REL);
    reads(dir, root, 'landing-finish', 'after the suite, HEAD on the release branch');
  });
}

test('on the tracked repository, a pick that ran clean names the suite call, and the finish leaves review until the records it carried are committed', (t) => {
  const { dir, root, env } = pickedProject(t, 'exit 0', { tracked: true });
  const picked = reads(dir, root, 'landing-suite', 'after a pick that ran clean');
  assert.deepEqual([picked.landing.landing_branch, picked.landing.accepted.map((a) => a.story)], [LAND, ['ST-3', 'ST-4']]);
  assert.equal(suite(dir, env).ok, true);
  reads(dir, root, 'landing-finish', 'after the suite passed');
  git(root, 'switch', '-q', REL);
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.notEqual(dirtyPaths(root).length, 0);
  const at = reads(dir, root, 'records-commit', 'after the finish, the records uncommitted');
  assert.deepEqual([at.standing, at.outcome], ['sent-back-not-landed', 'sent-back']);
  git(root, 'add', '.planning');
  git(root, 'commit', '-q', '-m', 'the landing\'s records');
  assert.equal(reads(dir, root, null, 'after the records were committed').standing, 'finished');
});

test('on the untracked fixture, the finish that deletes the sprint\'s branch is the end of the review, from the release branch', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  reads(dir, root, 'landing-finish', 'before the finish');
  assert.equal(finish(dir, env).ok, true);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(reads(dir, root, null, 'after the finish').standing, 'finished');
});

test('with every story going back the finish is next right after the start, and with planning.commit_docs false the review is over right after the finish, with nothing committed', (t) => {
  const { dir, root } = project(t, { tracked: true });
  projectSettings(dir, (own) => { own.planning = { commit_docs: false }; });
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const at = reads(dir, root, 'landing-finish', 'every story going back');
  assert.deepEqual([at.landing.landing_branch, at.landing.nothing_to_land], [null, true]);
  const env = { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') };
  assert.equal(finish(dir).ok, true);
  assert.notEqual(dirtyPaths(root).length, 0);
  assert.equal(reads(dir, root, null, 'commit_docs false, after the finish').standing, 'finished');

  const on = project(t, { tracked: true });
  assert.equal(start(on.dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  assert.equal(finish(on.dir, env).ok, true);
  reads(on.dir, on.root, 'records-commit', 'commit_docs on, after the finish');
});

test('with planning.commit_docs on and no commit holding the sprint\'s record, a finished landing names the records commit as next, until the records are committed', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  git(root, 'rm', '-q', '--cached', '.planning/agile/sprints/1/sprint.json');
  git(root, 'commit', '-q', '-m', 'no commit holds the sprint\'s record');
  assert.equal(finish(dir, env).ok, true);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  const at = reads(dir, root, 'records-commit', 'after the finish, no commit holds the record');
  assert.deepEqual([at.standing, at.outcome], ['sent-back-not-landed', 'sent-back']);
  git(root, 'add', '.planning');
  git(root, 'commit', '-q', '-m', 'the landing\'s records');
  assert.equal(reads(dir, root, null, 'after the records were committed').standing, 'finished');
});

test('with no commit holding the sprint\'s record, the owed commit is answered from the release branch only: from another branch that ignores the record it is refused', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0');
  git(root, 'rm', '-q', '--cached', '.planning/agile/sprints/1/sprint.json');
  git(root, 'commit', '-q', '-m', 'no commit holds the sprint\'s record');
  assert.equal(finish(dir, env).ok, true);
  git(root, 'switch', '-q', '-c', 'elsewhere');
  for (const got of [standingOf(dir), stepOf(dir)]) assert.deepEqual([got.ok, got.reason], [false, 'wrong-branch'], JSON.stringify(got));
  for (const got of [standingOf(dir), stepOf(dir)]) assert.equal(got.hint, `run git switch --no-overwrite-ignore ${REL}, then re-run; nothing was written`, JSON.stringify(got));
  put(root, '.gitignore', '.planning/agile/sprints/1/sprint.json\n');
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-q', '-m', 'this branch ignores the record');
  assert.equal(standingOf(dir).reason, 'wrong-branch');
  const ignored = stepOf(dir);
  assert.equal(ignored.reason, 'setup-open');
  assert.match(ignored.detail, /records/);
  git(root, 'switch', '-q', REL);
  assert.equal(reads(dir, root, 'records-commit', 'back on the release branch').standing, 'sent-back-not-landed');
});

test('sprint standing is refused for a sprint with no landing file only when the sprint has no record, and a landing file that does not read is refused', (t) => {
  const { dir } = project(t, { tracked: true });
  assert.deepEqual([cli(dir, {}, 'sprint', 'standing', '--id', '9').ok, cli(dir, {}, 'sprint', 'standing', '--id', '9').reason], [false, 'no-record']);
  assert.equal(start(dir, 'ST-1').ok, true);
  writeFileSync(landingRecord(dir), '{ not json');
  assert.equal(standingOf(dir).ok, false);
});

// --- a backlog both branches changed is combined (D-32) ---

const BACKLOG = '.planning/agile/backlog.json';
const capture = (dir, name) => {
  const body = payloadFile(dir, { name });
  const r = cli(dir, {}, 'backlog', 'add', '--payload', body);
  assert.equal(r.ok, true, JSON.stringify(r));
  unlinkSync(body);
};
const names = (dir) => cli(dir, {}, 'backlog', 'show').record.filter((e) => e.record?.name !== undefined).map((e) => [e.id, e.record.name]);
/** An item captured on the sprint's branch and another on the release branch after it, so both hold BL-1 under different names. */
const twoCaptures = { tracked: true, onSprint: (_, d) => capture(d, 'captured on the sprint'), release: (r) => { capture(join(r, '.planning'), 'captured on the release'); commitRecords(r, 'release captures'); } };

test('a backlog both branches captured an item in is combined by the finish: both items stay, the sprint\'s under the next number', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0', twoCaptures);
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.renumbered, [{ from: 'BL-1', to: 'BL-2' }]);
  assert.deepEqual(names(dir), [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  const order = cli(dir, {}, 'backlog', 'show').record.map((e) => e.id);
  assert.deepEqual(order, ['ST-1', 'ST-2', 'ST-9', 'BL-1', 'BL-2']);

  const bytes = readFileSync(join(root, BACKLOG), 'utf8');
  const again = finish(dir, env);
  assert.deepEqual([again.ok, again.merged, again.renumbered], [true, false, [{ from: 'BL-1', to: 'BL-2' }]]);
  assert.equal(readFileSync(join(root, BACKLOG), 'utf8'), bytes);

  commitRecords(root, 'the landing\'s records');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(cli(dir, {}, 'backlog', 'show').ok, true);
});

test('a records-only commit that lands on the release branch while the finish reads it is refused release-moved, so the carry is never combined against an older tip', (t) => {
  const { dir, root, env } = landedProject(t, 'exit 0', twoCaptures);
  const tools = scratch('cad-gitshim-', t);
  const edit = join(tools, 'late.mjs');
  writeFileSync(edit, `import { readFileSync, writeFileSync } from 'node:fs';
const file = ${JSON.stringify(join(root, BACKLOG))};
const b = JSON.parse(readFileSync(file, 'utf8'));
b.items.push({ id: 'BL-2', name: 'late on the release', epic: '', done_when: [], outcome: '', requirements: [], spine_decisions: [] });
b.order.push('BL-2');
writeFileSync(file, JSON.stringify(b, null, 2) + '\\n');
`);
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const mark = join(tools, 'done');
  // the commit goes in right after the finish's carry checks end with their release-branch read, which is the gap a read of the tip made later would sit in
  writeFileSync(join(tools, 'git'), `#!/bin/sh
'${real}' "$@"
code=$?
case "$*" in
  "rev-list --max-count=1 "*" ^refs/heads/${REL} --")
    if [ ! -e '${mark}' ]; then
      : > '${mark}'
      '${process.execPath}' '${edit}' && '${real}' -C '${root}' add .planning/agile/backlog.json && '${real}' -C '${root}' commit -q -m 'a late item, records only'
    fi;;
esac
exit $code
`, { mode: 0o755 });
  const r = finish(dir, { ...env, PATH: `${tools}:${process.env.PATH}` });
  assert.equal(existsSync(mark), true);
  assert.deepEqual([r.ok, r.reason], [false, 'release-moved'], JSON.stringify(r));
  assert.equal(mergeOpen(root), false);
  assert.equal(git(root, 'log', '-1', '--format=%s', REL), 'a late item, records only');
  assert.equal(names(dir).some(([, n]) => n === 'late on the release'), true);
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '');
});

test('a finish that renumbers nothing says so', (t) => {
  const { dir, env } = landedProject(t, 'exit 0', { tracked: true, onSprint: (_, d) => capture(d, 'captured on the sprint') });
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.renumbered], [true, []]);
});

test('a story cut from the item the finish renumbers names the new number, and nothing else in its record changes', (t) => {
  const cut = (_, d) => {
    capture(d, 'captured on the sprint');
    const body = payloadFile(d, { stories: [{ delivers: 'cut delivers', acceptance: ['it works'], files: ['a.mjs'], builds_on: [] }] });
    const made = cli(d, {}, 'backlog', 'cut', '--id', 'BL-1', '--payload', body);
    assert.equal(made.ok, true, JSON.stringify(made));
    unlinkSync(body);
  };
  const { dir, root, env, c } = landedProject(t, 'exit 0', { ...twoCaptures, onSprint: cut });
  const file = '.planning/agile/stories/ST-10.json';
  const theirs = JSON.parse(shown(root, c.tip, file));
  assert.equal(theirs.item, 'BL-1');
  const r = finish(dir, env);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(readJson(storyFile(dir, 10)), { ...theirs, item: 'BL-2' });
  assert.equal(readFileSync(join(root, file), 'utf8'), json({ ...theirs, item: 'BL-2' }));
});

test('another record both branches changed still stops the finish with that file listed and not the backlog, and nothing changes', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0', {
    tracked: true,
    onSprint: (_, d) => { capture(d, 'captured on the sprint'); edit(d, 'ST-9', 'the sprint\'s edit'); },
    release: (r) => { const d = join(r, '.planning'); capture(d, 'captured on the release'); edit(d, 'ST-9', 'the release branch\'s edit'); commitRecords(r, 'release captures and edits'); },
  });
  const before = sha(root, REL);
  const tree = fileTree(join(dir, 'agile'));
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'records-collision', [ST9]]);
  assert.equal(sha(root, REL), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.deepEqual(fileTree(join(dir, 'agile')), tree);
  assert.equal(sha(root, 'cadence/sprint-1'), c.tip);
});

test('a committed backlog that isn\'t valid refuses the finish as invalid-record naming the file, with no files and nothing merged or written', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0', { tracked: true, onSprint: (_, d) => capture(d, 'captured on the sprint') });
  put(root, BACKLOG, '{"order": ["BL-7"], "items": []}\n');
  commitRecords(root, 'a backlog edited by hand');
  const before = sha(root, REL);
  const tree = fileTree(join(dir, 'agile'));
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'invalid-record', undefined], JSON.stringify(r));
  assert.match(r.detail, /backlog\.json/);
  assert.equal(sha(root, REL), before);
  assert.equal(mergeOpen(root), false);
  assert.deepEqual(fileTree(join(dir, 'agile')), tree);
  assert.equal(sha(root, 'cadence/sprint-1'), c.tip);
});

test('a sprint branch that deleted the backlog the release branch changed refuses the finish, and the release branch keeps its backlog', (t) => {
  const { dir, root, env, c } = landedProject(t, 'exit 0', { tracked: true, baseCapture: 'captured at the base', onSprint: (_, d) => unlinkSync(join(d, 'agile', 'backlog.json')) });
  // the base holds the backlog the sprint's branch deleted
  assert.match(git(root, 'show', `${c.R}:${BACKLOG}`), /items/);
  capture(dir, 'captured on the release');
  commitRecords(root, 'release captures');
  const [before, bytes] = [sha(root, REL), readFileSync(join(root, BACKLOG), 'utf8')];
  const r = finish(dir, env);
  assert.deepEqual([r.ok, r.reason, r.files], [false, 'records-collision', [BACKLOG]], JSON.stringify(r));
  assert.equal(sha(root, REL), before);
  assert.equal(readFileSync(join(root, BACKLOG), 'utf8'), bytes);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

// --- dropping a started landing (D-35) ---

// the drop runs with HEAD on the sprint's branch, which holds the records only when they are committed there
const TRACKED = { tracked: true };
const drop = (dir, env = {}) => cli(dir, env, 'sprint', 'landing-drop', '--id', '1');
const asRecorded = (dir) => { const r = cli(dir, {}, 'sprint', 'show', '--id', '1').record; return [r.status, r.review]; };

test('a drop after a clean pick removes the landing branch and file and nothing else, and the same start with another set then lands', (t) => {
  const { dir, root, c } = started(t, TRACKED);
  assert.equal(pick(dir).ok, true);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  const refused = start(dir, 'ST-1,ST-4');
  assert.deepEqual([refused.ok, refused.reason], [false, 'landing-moved']);
  const heads = [REL, 'cadence/sprint-1'].map((b) => sha(root, b));
  const sprintBytes = readFileSync(sprintRecord(dir));
  const r = drop(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.going_back, r.landing_branch_deleted], [['ST-1', 'ST-2'], true]);
  assert.equal(existsSync(landingRecord(dir)), false);
  assert.equal(branches(root), '');
  assert.deepEqual([REL, 'cadence/sprint-1'].map((b) => sha(root, b)), heads);
  assert.deepEqual(readFileSync(sprintRecord(dir)), sprintBytes);
  assert.deepEqual(asRecorded(dir), ['in-review', 'sent-back']);
  quiet(root);
  const again = start(dir, 'ST-1,ST-4');
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(again.going_back, ['ST-1', 'ST-2', 'ST-4']);
  assert.equal(sha(root, LAND), sha(root, REL));
  const second = drop(dir);
  assert.deepEqual([second.ok, second.reason], [true, undefined]);
  const third = drop(dir);
  assert.deepEqual([third.ok, third.reason], [false, 'no-landing']);
});

test('a landing branch holding commits made by hand with no pick recorded is dropped the same way', (t) => {
  const { dir, root } = started(t, TRACKED);
  put(root, 'by-hand.txt', 'x\n');
  save(root, 'by hand');
  git(root, 'switch', '-q', 'cadence/sprint-1');
  const r = drop(dir);
  assert.deepEqual([r.ok, r.landing_branch_deleted], [true, true], JSON.stringify(r));
  assert.deepEqual([existsSync(landingRecord(dir)), branches(root)], [false, '']);
});

test('a drop after a failed suite removes the suite\'s output file too', (t) => {
  const { dir, root, env } = pickedProject(t, 'echo WHY; exit 1', TRACKED);
  const s = suite(dir, env);
  assert.equal(existsSync(join(root, s.output_file)), true);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(drop(dir).ok, true);
  assert.equal(existsSync(join(root, s.output_file)), false);
  assert.equal(existsSync(landingRecord(dir)), false);
});

test('a drop is refused with HEAD on the landing branch, in another worktree, with no landing, and once the merge is made, and nothing changes', (t) => {
  const kept = (p, reason, bytes, at) => {
    const r = drop(p.dir);
    assert.deepEqual([r.ok, r.reason], [false, reason], JSON.stringify(r));
    assert.ok(r.hint);
    assert.deepEqual(readFileSync(landingRecord(p.dir)), bytes);
    assert.equal(sha(p.root, LAND), at);
  };
  const on = started(t, TRACKED);
  assert.equal(pick(on.dir).ok, true);
  kept(on, 'on-landing-branch', readFileSync(landingRecord(on.dir)), sha(on.root, LAND));

  git(on.root, 'switch', '-q', 'cadence/sprint-1');
  const wt = join(scratch('cad-landing-drop-wt-', t), 'wt');
  git(on.root, 'worktree', 'add', '-q', wt, LAND);
  kept(on, 'landing-checked-out', readFileSync(landingRecord(on.dir)), sha(on.root, LAND));

  const none = project(t, TRACKED);
  const r = drop(none.dir);
  assert.deepEqual([r.ok, r.reason], [false, 'no-landing']);
  assert.equal(existsSync(landingRecord(none.dir)), false);

  const done = landedProject(t, 'exit 0', TRACKED);
  assert.equal(finish(done.dir, done.env).ok, true);
  const bytes = readFileSync(landingRecord(done.dir));
  const at = sha(done.root, LAND);
  kept(done, 'landing-merged', bytes, at);
});

test('with the merge lock held the drop answers merge-locked, and the branch and the file stay', (t) => {
  const { dir, root } = started(t, TRACKED);
  assert.equal(pick(dir).ok, true);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  const bytes = readFileSync(landingRecord(dir));
  const at = sha(root, LAND);
  writeFileSync(join(root, '.git', 'cadence-merge.lock'), '');
  const r = drop(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'merge-locked']);
  assert.deepEqual(readFileSync(landingRecord(dir)), bytes);
  assert.equal(sha(root, LAND), at);
});

// --- a landing can't be dropped while its finish is writing ---

test('a drop made while the finish of a landing with nothing to land is deleting the sprint\'s branch is refused, and the finish goes on', (t) => {
  const { dir, root } = project(t);
  assert.equal(start(dir, 'ST-1,ST-2,ST-3,ST-4').ok, true);
  const answer = join(dirname(dir), 'drop-answer.json');
  const hook = join(root, '.git', 'hooks', 'reference-transaction');
  mkdirSync(dirname(hook), { recursive: true });
  // acts only at prepared while the sprint's branch is still there; at committed it is gone and the drop would be refused for that reason alone
  writeFileSync(hook, `#!/bin/sh
[ "$1" = prepared ] || exit 0
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
git show-ref --verify --quiet refs/heads/cadence/sprint-1 || exit 0
[ -e '${answer}' ] && exit 0
'${process.execPath}' '${AGILE_BIN}' sprint landing-drop --id 1 --dir '${dir}' > '${answer}'
exit 0
`, { mode: 0o755 });
  const r = finish(dir, { CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'absent.json') });
  assert.equal(r.ok, true, JSON.stringify(r));
  const dropped = JSON.parse(readFileSync(answer, 'utf8'));
  assert.equal(dropped.ok, false, JSON.stringify(dropped));
  assert.deepEqual([r.moved, r.sprint_branch_deleted], [['ST-4', 'ST-3', 'ST-2', 'ST-1'], true]);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(storyFile(dir, n)).status), ['ready', 'ready', 'ready', 'ready']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(existsSync(landingRecord(dir)), true);
});
