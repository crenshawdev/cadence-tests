// Zero-dep tests for the refusals and edge cases of agile.mjs, agile-records.mjs and agile-git.mjs that no other file reaches: bad and missing flags,
// projects off the path or outside git, unreadable records and journals, committed copies that don't read, and the git reads' own edges.
// Run: node --test tests/agile-core-branches.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AGILE_BIN, WHO, agileEnv, answerSetup } from './planning.test.mjs';
import { agileDir, backlogFile, landingFile, pendingFile, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import {
  combineCopies, copyBranchOf, copyOf, copyRead, copyStoryOf, cutBacklogItem, dropBacklogItem, dropLanding, editBacklogItem, followRenumbering, holdStory,
  makeFixStory, moveBacklogEntry, putBackStory, readLanding, recordSprintBranch, recordSprintOutcome, recordStoryResult, splitBacklogStory, underAgileLock,
  unholdStory, updateLanding,
} from '../cadence-core/bin/lib/agile-records.mjs';
import {
  appliedOutside, changedOnlyUnder, commitsPast, deleteBranchAt, dirtyOutside, ensureReleaseBranch, ignoreLandingFiles, makeBranch, makeFixBranch, makeTag,
  mergeBaseOf, deleteLocalBranch, newestChange, pathsOutside, rangeLine, rangeSubjects, readBranch, readCommit, readMain, untrackedOutside,
} from '../cadence-core/bin/lib/agile-git.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO });

const ROOT = mkdtempSync(join(tmpdir(), 'cad-core-branches-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const cli = (dir, ...args) => {
  const r = spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: agileEnv(dir), cwd: existsSync(dirname(dir)) ? dirname(dir) : ROOT });
  try { return JSON.parse(r.stdout); } catch { throw new Error(`agile.mjs ${args.join(' ')} printed no JSON (status ${r.status}): ${r.stderr}`); }
};
const write = (file, rec) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof rec === 'string' ? rec : `${JSON.stringify(rec, null, 2)}\n`); };
let seq = 0;
const payload = (body) => { const f = join(ROOT, `payload-${seq++}.json`); writeFileSync(f, JSON.stringify(body)); return f; };

/** A planning folder marked for the agile path with its agile folder made, as a start leaves it; no repository. */
function agileProject(name) {
  const dir = answerSetup(join(ROOT, name, '.planning'));
  assert.equal(markAgile(dir).ok, true);
  mkdirSync(agileDir(dir), { recursive: true });
  return dir;
}

/** A repository at `at` with two commits on main; their IDs. */
function repoAt(at) {
  mkdirSync(at, { recursive: true });
  git(at, 'init', '-q', '-b', 'main');
  writeFileSync(join(at, 'a.txt'), 'one\n');
  git(at, 'add', 'a.txt');
  git(at, 'commit', '-q', '-m', 'first');
  const first = git(at, 'rev-parse', 'HEAD');
  writeFileSync(join(at, 'a.txt'), 'two\n');
  git(at, 'commit', '-q', '-am', 'second');
  return { first, second: git(at, 'rev-parse', 'HEAD') };
}

const STORY = { delivers: 'd', acceptance: ['it works'], files: ['f.txt'], builds_on: [] };
const storyRec = (id, status) => ({ id, ...STORY, epic: '', size: 'S', item: '', plan: '', result: '', status, range: [], no_commit: false });
const OFF = join(ROOT, 'off', '.planning');

// --- agile.mjs ---

test('every record, landing and release call refuses a project off the agile path and makes no folder', () => {
  const calls = [
    ['release', 'notes', '--version', '1.0.0'], ['release', 'write', '--version', '1.0.0'], ['release', 'merge', '--version', '1.0.0'],
    ['sprint', 'retro-write', '--id', '1', '--payload', 'p.json'], ['sprint', 'promote', '--id', '1', '--lesson', '1', '--commit', 'abc'],
    ['story', 'brief', '--id', 'ST-1', '--sprint', '1', '--role', 'story'], ['story', 'size', '--id', 'ST-1'],
    ['sprint', 'branch', '--id', '1'], ['sprint', 'merge-back', '--id', '1'], ['pull-in'],
    ['sprint', 'landing-start', '--id', '1', '--back', 'ST-1'], ['sprint', 'landing-pick', '--id', '1'], ['sprint', 'landing-suite', '--id', '1'],
    ['sprint', 'landing-finish', '--id', '1'], ['sprint', 'landing-drop', '--id', '1'],
    ['sprint', 'wave-state', '--id', '1', '--stories', 'ST-1'], ['sprint', 'plan-step', '--id', '1', '--out-dir', ROOT, '--story', 'ST-1', '--step', 'write'],
  ];
  for (const args of calls) assert.equal(cli(OFF, ...args).reason, 'not-agile', args.join(' '));
  assert.equal(existsSync(dirname(OFF)), false);
  // a --dir of the filesystem's root keeps its one slash
  assert.match(cli('/', 'story', 'show', '--id', 'ST-1').detail, /^\/ is not on the agile path/);
});

test('a missing or malformed flag is refused by name before the project is read', () => {
  const cases = [
    [['release', 'notes'], 'missing-flag'], [['release', 'write'], 'missing-flag'], [['release', 'tag'], 'missing-flag'],
    [['story', 'size'], 'missing-flag'], [['sprint', 'branch'], 'missing-flag'], [['sprint', 'branch', '--id', 'one'], 'bad-id'],
    [['sprint', 'merge-back', '--id', 'one'], 'bad-id'], [['sprint', 'landing-start'], 'missing-flag'], [['sprint', 'landing-start', '--id', '1'], 'missing-flag'],
    [['sprint', 'landing-start', '--id', '1', '--back', ' , '], 'no-stories'], [['sprint', 'landing-start', '--id', '1', '--back', 'ST-1,story-2'], 'bad-id'],
    [['sprint', 'landing-pick', '--id', 'one'], 'bad-id'], [['sprint', 'landing-suite'], 'missing-flag'], [['sprint', 'landing-finish'], 'missing-flag'],
    [['sprint', 'landing-drop'], 'missing-flag'], [['fix-branch'], 'missing-flag'], [['story', 'frobnicate'], 'usage'],
  ];
  for (const [args, reason] of cases) assert.equal(cli(OFF, ...args).reason, reason, args.join(' '));
  assert.match(cli(OFF, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1,story-2').detail, /"story-2"/);
});

test('a marked project whose agile folder is gone is told to put it back', () => {
  const dir = agileProject('gone');
  rmSync(agileDir(dir), { recursive: true });
  const got = cli(dir, 'story', 'show', '--id', 'ST-1');
  assert.equal(got.reason, 'no-agile-folder');
  assert.match(got.hint, /put the folder back/);
});

test('outside a repository the calls that read git refuse as not-git, and the record calls refuse what they can\'t find', () => {
  const dir = agileProject('nogit');
  for (const args of [['story', 'tree-check', '--id', 'ST-1'], ['sprint', 'promote', '--id', '1', '--lesson', '1', '--commit', 'abc'],
    ['sprint', 'landing-pick', '--id', '1'], ['story', 'range', '--id', 'ST-1', '--start']]) {
    assert.equal(cli(dir, ...args).reason, 'not-git', args.join(' '));
  }
  assert.equal(cli(dir, 'story', 'size', '--id', 'ST-9').reason, 'no-record');
  assert.equal(cli(dir, 'release', 'notes', '--version', '1.0.0').reason, 'no-release');
  assert.equal(cli(dir, 'sprint', 'outcome', '--id', '9', '--to', 'accepted').reason, 'no-record');
  assert.equal(cli(dir, 'sprint', 'fix-story', '--id', '9', '--payload', payload({ ...STORY, size: 'S' })).reason, 'no-record');
  assert.equal(cli(dir, 'sprint', 'wave-prep', '--id', '1').reason, 'bad-args');
  assert.equal(cli(dir, 'sprint', 'wave-settle', '--id', '1', '--out-dir', ROOT, '--pre', 'a'.repeat(40)).reason, 'bad-args');
  // a payload that is a folder, or not JSON, is refused before anything is read
  const notJson = join(ROOT, 'not-json.json');
  writeFileSync(notJson, '{ name: ');
  for (const file of [ROOT, notJson]) {
    assert.equal(cli(dir, 'backlog', 'add', '--payload', file).reason, 'payload');
  }
  assert.equal(existsSync(backlogFile(agileDir(dir))), false);
});

test('an accepted outcome waits for a held story, and a put-back takes only a ready story of a sent-back sprint', () => {
  const dir = agileProject('held');
  const agile = agileDir(dir);
  for (const id of ['ST-1', 'ST-2']) assert.equal(cli(dir, 'story', 'add', '--payload', payload({ ...STORY, size: 'S' })).record.id, id);
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(cli(dir, 'sprint', 'add', '--payload', payload({ stories: ['ST-1'] })).ok, true);
  assert.equal(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(cli(dir, 'story', 'hold', '--id', 'ST-1', '--why', 'its file is outside the lease').ok, true);
  // a held story doesn't stop the review, but it isn't done, so nothing can accept the sprint
  assert.equal(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  const accepted = cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted');
  assert.equal(accepted.reason, 'not-done');
  assert.match(accepted.detail, /ST-1/);
  assert.equal(putBackStory(agile, 'ST-9', 1).reason, 'no-record');
  assert.equal(putBackStory(agile, 'ST-2', 1).reason, 'bad-move');
  assert.match(putBackStory(agile, 'ST-1', 1).detail, /not sent-back/);
});

test('an epic can\'t close while the backlog still lists one of its items uncut', () => {
  const dir = agileProject('epic');
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload({ id: 'E-01', name: 'Epic', outcome: 'It ships' })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload({ name: 'An item', epic: 'E-01' })).record.id, 'BL-1');
  const got = cli(dir, 'epic', 'close', '--id', 'E-01');
  assert.equal(got.reason, 'not-done');
  assert.match(got.detail, /BL-1/);
});

test('a backlog that doesn\'t read refuses every call that reads it, and none of them writes', () => {
  const dir = agileProject('badlog');
  const agile = agileDir(dir);
  assert.equal(cli(dir, 'story', 'add', '--payload', payload({ ...STORY, size: 'S' })).ok, true);
  writeFileSync(backlogFile(agile), '{ not json');
  const calls = [
    ['backlog', 'show'], ['backlog', 'add', '--payload', payload({ name: 'x' })], ['backlog', 'move', '--id', 'BL-1', '--to', 'top'],
    ['backlog', 'drop', '--id', 'BL-1'], ['backlog', 'edit', '--id', 'BL-1', '--payload', payload({ done_when: ['a'] })],
    ['backlog', 'cut', '--id', 'BL-1', '--payload', payload({ stories: [STORY] })], ['sprint', 'add', '--payload', payload({})],
    ['story', 'split', '--id', 'ST-1', '--payload', payload({ rev: 'x', stories: [STORY, STORY] })],
  ];
  for (const args of calls) {
    const got = cli(dir, ...args);
    assert.equal(got.ok, false, args.join(' '));
    assert.match(got.detail, /backlog\.json/, args.join(' '));
  }
  assert.equal(readFileSync(backlogFile(agile), 'utf8'), '{ not json');
  assert.equal(existsSync(sprintFile(agile, 1)), false);
});

test('a backlog edit refuses while a sprint record doesn\'t read, since its copy of the lines can\'t be found', () => {
  const dir = agileProject('badsprint');
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload({ name: 'An item', done_when: ['old'] })).ok, true);
  write(sprintFile(agileDir(dir), 1), '[]');
  const got = cli(dir, 'backlog', 'edit', '--id', 'BL-1', '--payload', payload({ done_when: ['new'] }));
  assert.equal(got.reason, 'invalid-record');
  assert.deepEqual(JSON.parse(readFileSync(backlogFile(agileDir(dir)), 'utf8')).items[0].done_when, ['old']);
});

test('a split\'s rev must be text', () => {
  const dir = agileProject('splitrev');
  assert.equal(cli(dir, 'story', 'add', '--payload', payload({ ...STORY, size: 'S' })).ok, true);
  assert.match(cli(dir, 'story', 'split', '--id', 'ST-1', '--payload', payload({ rev: 7, stories: [STORY, STORY] })).detail, /rev must be text/);
});

// --- agile.mjs against a repository ---

const REPO_DIR = agileProject('repo');
const REPO = dirname(REPO_DIR);
const { first: REPO_FIRST } = repoAt(REPO);

test('a fix branch is made from main once, and its name is taken after', () => {
  assert.deepEqual(cli(REPO_DIR, 'fix-branch', '--slug', 'login-timeout'), { ok: true, branch: 'cadence/fix-login-timeout', from: 'main', warnings: [] });
  assert.equal(readBranch(REPO, 'cadence/fix-login-timeout').sha, git(REPO, 'rev-parse', 'main'));
  assert.equal(cli(REPO_DIR, 'fix-branch', '--slug', 'login-timeout').reason, 'branch-taken');
});

test('with no release branch yet a landing start and a release say so, and a range takes only an ignored clone as its repo', () => {
  assert.equal(cli(REPO_DIR, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1').reason, 'no-release-branch');
  assert.equal(cli(REPO_DIR, 'story', 'range', '--id', 'ST-1', '--start', '--repo', 'nope').reason, 'bad-repo');
  // a release is written on the release branch and merged from it, so neither runs from main
  assert.equal(cli(REPO_DIR, 'release', 'write', '--version', 'v5.0').reason, 'wrong-branch');
  assert.equal(cli(REPO_DIR, 'release', 'merge', '--version', 'v5.0').reason, 'no-release-branch');
});

test('a merge-back refuses a sprint record that doesn\'t read, not as a missing one', () => {
  write(sprintFile(agileDir(REPO_DIR), 7), '{ broken');
  try {
    assert.equal(cli(REPO_DIR, 'sprint', 'merge-back', '--id', '7').reason, 'invalid-record');
  } finally { rmSync(dirname(sprintFile(agileDir(REPO_DIR), 7)), { recursive: true }); }
});

test('the move to in-progress still moves the story when its tree snapshot can\'t be written, and warns', { skip: process.getuid?.() === 0 && 'root writes through a read-only folder' }, () => {
  const agile = agileDir(REPO_DIR);
  write(storyRecord(agile, 'ST-1'), storyRec('ST-1', 'ready'));
  write(sprintFile(agile, 1), { number: 1, epic: '', stories: ['ST-1'], status: 'building', review: '', branch: '', done_when: [] });
  // the snapshot's folder is there and takes no new file
  const folder = join(REPO, '.git', 'cadence');
  mkdirSync(folder);
  chmodSync(folder, 0o555);
  let got;
  try { got = cli(REPO_DIR, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress'); } finally { chmodSync(folder, 0o755); }
  assert.equal(got.ok, true);
  assert.equal(got.record.status, 'in-progress');
  assert.match(got.warnings[0], /^no tree snapshot was taken for ST-1/);
});

test('a landing with nothing to land has no settled pick, and a suite call with no landing names the start', () => {
  write(landingFile(agileDir(REPO_DIR), 1), { sprint: 1, release_branch: 'release/v5.0', landing_branch: '', landing_base: '', sprint_branch: 'cadence/sprint-1',
    sprint_tip: REPO_FIRST, going_back: ['ST-1'], accepted: [], picked_tip: '', passed: '' });
  assert.equal(cli(REPO_DIR, 'sprint', 'landing-pick', '--id', '1', '--settled').reason, 'nothing-to-land');
  const none = cli(REPO_DIR, 'sprint', 'landing-suite', '--id', '2');
  assert.equal(none.reason, 'no-landing');
  assert.match(none.hint, /landing-start --id 2/);
});

// --- agile-records.mjs ---

test('each record writer refuses a malformed ID before it touches the agile folder', () => {
  const agile = join(ROOT, 'nowhere', 'agile');
  const step = () => assert.fail('the step ran');
  const got = [
    makeFixStory(agile, 'one', STORY), holdStory(agile, 'story', 'why'), unholdStory(agile, 'story'), recordStoryResult(agile, 'story', {}),
    recordSprintOutcome(agile, 'one', 'accepted'), recordSprintBranch(agile, 'one', step), readLanding(agile, 'one'), updateLanding(agile, 'one', step),
    dropLanding(agile, 'one', step), moveBacklogEntry(agile, 'item', { to: 'top' }), dropBacklogItem(agile, 'item'), editBacklogItem(agile, 'item', { done_when: [] }),
    cutBacklogItem(agile, 'item', { stories: [STORY] }), splitBacklogStory(agile, 'thing', { rev: 'x', stories: [STORY, STORY] }),
  ];
  for (const [i, r] of got.entries()) assert.equal(r.reason, 'bad-id', `call ${i}`);
  assert.equal(existsSync(dirname(agile)), false);
});

test('a journal that doesn\'t validate refuses the locked call before it runs, and stays for the user', () => {
  const agile = join(ROOT, 'journal', 'agile');
  mkdirSync(agile, { recursive: true });
  writeFileSync(join(agile, 'stories'), 'a file where the stories folder goes\n');
  const bad = {
    'is not a JSON object': [],
    'has a field it shouldn\'t: extra': { writes: [], extra: 1 },
    'lacks a writes list': {},
    'holds a write that is not {path, text}': { writes: [5] },
    'stands in the way of': { writes: [{ path: 'stories/ST-1.json', text: '{}' }] },
  };
  for (const [said, journal] of Object.entries(bad)) {
    writeFileSync(pendingFile(agile), JSON.stringify(journal));
    const got = underAgileLock(agile, () => assert.fail('the call ran'));
    assert.equal(got.reason, 'invalid-journal', said);
    assert.ok(got.detail.includes(said), got.detail);
    assert.equal(readFileSync(pendingFile(agile), 'utf8'), JSON.stringify(journal));
  }
  rmSync(pendingFile(agile));
  mkdirSync(pendingFile(agile));
  assert.match(underAgileLock(agile, () => assert.fail('the call ran')).detail, /is a link or folder, not a journal/);
});

test('a committed copy that isn\'t a valid record of that sprint or story reads as none, and says why', () => {
  const sprint = (n) => JSON.stringify({ number: n, epic: '', stories: [], status: 'planned', review: '', branch: 'cadence/sprint-1' });
  assert.equal(copyRead(sprint(1), 1).record.number, 1);
  assert.equal(copyRead('[1]', 1).problem, 'is not a JSON object');
  assert.match(copyRead('{"number":1}', 1).problem, /^isn't a valid sprint record/);
  assert.equal(copyRead(sprint(2), 1).problem, 'is sprint 2\'s record, not sprint 1\'s');
  assert.equal(copyOf('{', 1), null);
  assert.equal(copyBranchOf(sprint(2), 1), null);
  assert.equal(copyBranchOf(sprint(1), 1), 'cadence/sprint-1');
  const story = JSON.stringify(storyRec('ST-1', 'done'));
  assert.equal(copyStoryOf(story, 'ST-1').id, 'ST-1');
  for (const [text, id] of [['{', 'ST-1'], ['[]', 'ST-1'], [story, 'ST-2']]) assert.equal(copyStoryOf(text, id), null);
});

test('a renumbering is followed only through a record that reads, and a sprint\'s other entries stay as they were', () => {
  const agile = join(ROOT, 'renumber', 'agile');
  const moved = [{ from: 'BL-1', to: 'BL-2' }];
  for (const text of ['{ not json', '[]']) assert.equal(followRenumbering(agile, 'stories/ST-1.json', text, moved), text);
  const sprint = { number: 1, done_when: ['loose', { item: 'BL-1', lines: ['a'] }, { item: 'BL-3', lines: [] }] };
  assert.deepEqual(JSON.parse(followRenumbering(agile, 'sprints/1/sprint.json', JSON.stringify(sprint), moved)).done_when,
    ['loose', { item: 'BL-2', lines: ['a'] }, { item: 'BL-3', lines: [] }]);
});

test('two branches that captured one item under the same number from no backlog still combine, renumbering one', () => {
  const labels = { base: 'base', release: 'release', sprint: 'sprint' };
  const one = JSON.stringify({ order: ['BL-1'], items: [{ id: 'BL-1', name: 'x', epic: '', done_when: [], outcome: '' }] });
  const both = combineCopies({ base: null, release: one, sprint: one }, 'backlog.json', labels);
  assert.equal(both.ok, true);
  assert.equal(both.renumbered.length, 1);
  assert.equal(JSON.parse(both.text).order.length, 2);
  // the same unreadable text on both sides adds nothing, and an unreadable side that differs is refused naming where it came from
  assert.deepEqual(combineCopies({ base: one, release: '{', sprint: '{' }, 'backlog.json', labels), { ok: true, text: null, renumbered: [] });
  const bad = combineCopies({ base: null, release: one, sprint: '{' }, 'backlog.json', labels);
  assert.equal(bad.reason, 'invalid-record');
  assert.match(bad.detail, /^backlog\.json at sprint isn't JSON/);
});

test('a landing file that holds its fields at odds is refused, and no step runs on it', () => {
  const agile = join(ROOT, 'landings', 'agile');
  const sha = (c) => c.repeat(40);
  const good = (n) => ({ sprint: n, release_branch: 'release/v5.0', landing_branch: `cadence/sprint-${n}-landing`, landing_base: sha('a'), sprint_branch: `cadence/sprint-${n}`,
    sprint_tip: sha('b'), going_back: ['ST-2'], accepted: [{ story: 'ST-1', picks: [sha('c')] }], picked_tip: sha('d'), passed: sha('d') });
  const odd = [
    [(r) => ({ ...r, landing_base: '' }), /a landing branch and the commit it was made at together/],
    [(r) => ({ ...r, landing_branch: '', landing_base: '' }), /holds picks but no landing branch/],
    [(r) => ({ ...r, passed: sha('e') }), /a pass on a commit the pick did not record/],
    [(r) => ({ ...r, going_back: ['ST-1'] }), /both going back and accepted/],
  ];
  write(landingFile(agile, 1), good(1));
  assert.equal(readLanding(agile, 1).ok, true);
  for (const [i, [change, said]] of odd.entries()) {
    write(landingFile(agile, i + 2), change(good(i + 2)));
    assert.match(readLanding(agile, i + 2).detail, said);
  }
  const step = () => assert.fail('the step ran');
  assert.equal(updateLanding(agile, 2, step).reason, 'invalid-record');
  assert.equal(dropLanding(agile, 2, step).reason, 'invalid-record');
  assert.equal(existsSync(landingFile(agile, 2)), true);
});

// --- agile-git.mjs ---

const G = join(ROOT, 'git');
const { first: A, second: B } = repoAt(G);
const OUTSIDE = join(ROOT, 'no-repo');
mkdirSync(OUTSIDE);

test('a branch is made once at the commit asked, and a name git can\'t take is refused before git is asked', () => {
  assert.deepEqual(makeBranch(G, 'made', A), { ok: true, created: true, sha: A });
  assert.deepEqual(makeBranch(G, 'made', B), { ok: true, created: false, sha: A });
  for (const got of [readBranch(G, 'bad..name'), makeBranch(G, 'bad..name', A), makeFixBranch(G, 'bad..name', A), ensureReleaseBranch(G, 'bad..name', 'main'),
    deleteBranchAt(G, 'bad..name', A)]) {
    assert.equal(got.reason, 'git-failed');
  }
  assert.equal(readMain(G, 'bad..name', 'start from').reason, 'no-main');
});

test('a branch is deleted only at the commit it was read at, and never while it is checked out', () => {
  assert.equal(deleteLocalBranch(G, 'main', A).reason, 'branch-checked-out');
  assert.equal(makeBranch(G, 'to-delete', A).created, true);
  assert.equal(deleteLocalBranch(G, 'to-delete', B).reason, 'git-failed');
  assert.deepEqual(deleteLocalBranch(G, 'to-delete', A), { ok: true });
  assert.equal(readBranch(G, 'to-delete').sha, null);
});

test('a tag is never moved, and its message file never stays behind', () => {
  assert.deepEqual(makeTag(G, '9.9.9', A, 'notes\n'), { ok: true });
  assert.equal(makeTag(G, '9.9.9', B, 'other\n').reason, 'git-failed');
  assert.equal(git(G, 'rev-parse', '9.9.9^{commit}'), A);
  assert.equal(existsSync(join(G, '.git', `cadence-tag-${process.pid}.msg`)), false);
});

test('two histories that share no commit meet nowhere', () => {
  assert.deepEqual(mergeBaseOf(G, A, B), { ok: true, sha: A });
  const orphan = git(G, 'commit-tree', `${A}^{tree}`, '-m', 'unrelated');
  assert.deepEqual(mergeBaseOf(G, B, orphan), { ok: true, sha: '' });
});

test('the range and history reads answer a commit they can\'t use as empty or refused, never a guess', () => {
  assert.deepEqual(readCommit(G, '-x'), { ok: false, why: '"-x" names no commit' });
  // a first commit off the last one's line holds nothing of it
  assert.deepEqual(rangeLine(G, { first: 'f'.repeat(40), last: B }), { ok: true, ids: [], merges: [] });
  assert.deepEqual(commitsPast(G, { last: A, built: 'short', agile: join(G, '.planning', 'agile') }), { ok: true, holds: false, commits: [] });
  assert.match(rangeSubjects(G, A, { first: A, last: B }).why, /doesn't hold/);
  assert.equal(newestChange(G, 'no-such-ref', 'a.txt').reason, 'git-failed');
  assert.equal(appliedOutside(G, { mainTip: 'no-such-ref', cutAt: A, pin: B, dir: '.planning/agile/releases/1.0.0', version: '1.0.0' }).reason, 'git-failed');
  assert.equal(changedOnlyUnder(G, { from: 'no-such-ref', to: B, dir: '.planning' }).reason, 'git-failed');
  assert.equal(pathsOutside(G, { from: 'no-such-ref', to: B, dir: '.planning' }).reason, 'git-failed');
});

test('the working-tree reads refuse a folder outside any repository', () => {
  for (const got of [dirtyOutside(OUTSIDE, ''), untrackedOutside(OUTSIDE, '', 'run'), changedOnlyUnder(OUTSIDE, { from: A, to: B, dir: 'x' }),
    pathsOutside(OUTSIDE, { from: A, to: B, dir: 'x' })]) {
    assert.equal(got.reason, 'git-failed');
  }
});

test('the clean-tree read lists a rename\'s source with it and marks a link by its target', () => {
  const at = join(ROOT, 'renames');
  repoAt(at);
  git(at, 'mv', 'a.txt', 'b.txt');
  symlinkSync('b.txt', join(at, 'link'));
  const got = dirtyOutside(at, '');
  assert.equal(got.ok, true);
  const byPath = Object.fromEntries(got.paths.map((p) => [p.path, p]));
  assert.deepEqual(Object.keys(byPath).sort(), ['a.txt', 'b.txt', 'link']);
  assert.equal(byPath['a.txt'].hash, 'deleted');
  assert.equal(byPath['b.txt'].tracked, true);
  assert.deepEqual(byPath.link, { path: 'link', tracked: false, hash: 'link:b.txt' });
  // with no planning folder named, the landing's rule speaks of the planning folder
  const loose = untrackedOutside(at, '', 'run');
  assert.equal(loose.reason, 'untracked-files');
  assert.match(loose.detail, /^untracked files outside the planning folder, .*: link$/);
});

test('the landing\'s ignore line goes on a line of its own after an exclude file with no last newline, once', () => {
  const at = join(ROOT, 'exclude');
  repoAt(at);
  const file = join(at, '.git', 'info', 'exclude');
  writeFileSync(file, '*.tmp');
  assert.deepEqual(ignoreLandingFiles(at, '.planning/agile/sprints/*/landing.json'), { ok: true, added: true });
  assert.deepEqual(ignoreLandingFiles(at, '.planning/agile/sprints/*/landing.json'), { ok: true, added: false });
  assert.equal(readFileSync(file, 'utf8'), '*.tmp\n/.planning/agile/sprints/*/landing.json\n');
});
