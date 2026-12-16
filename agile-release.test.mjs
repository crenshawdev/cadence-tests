// Zero-dep tests for agile.mjs release gather, release write and release notes: which stories a release ships, which requirements it ships and leaves open, the record it stores and the notes rendered from it.
// Run: node --test tests/agile-release.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AGILE_BIN, agileCli, agileEnv, fileTree, nameRelease, payloadFile, projectSettings, scratch, startedAgile } from './planning.test.mjs';
import { releaseGather } from '../cadence-core/bin/lib/agile-release.mjs';
import { writeRelease } from '../cadence-core/bin/lib/agile-release-write.mjs';
import { agileDir, epicFile, epicsDir, releaseRecord, releasesDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: agileEnv(dir) }).trim();
const record = (file, rec) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`); };
const edit = (file, change) => record(file, { ...JSON.parse(readFileSync(file, 'utf8')), ...change });

const addStory = (dir, id, o = {}) => record(storyRecord(agileDir(dir), id), { id, delivers: `delivers ${id}`, acceptance: ['it works'], files: ['src/a.mjs'], builds_on: [], epic: '', size: 'S', item: '', plan: '', result: '',
  status: 'done', range: [], no_commit: false, held: '', went_back: [], requirements: [], ...o });
const addSprint = (dir, number, stories, status = 'closed', review = 'accepted') => record(sprintFile(agileDir(dir), number), { number, epic: '', stories, status, review, branch: '', done_when: [] });
const addEpic = (dir, id, name, requirements = []) => record(epicFile(agileDir(dir), id), { id, name, outcome: 'o', status: 'open', requirements, spine_decisions: [], source: '' });
const addRelease = (dir, version, epics) => record(releaseRecord(agileDir(dir), version), { version, title: `Release ${version}`, cut_at: 'a'.repeat(40), epics });

const gather = (dir) => agileCli(dir, 'release', 'gather');
/** The call, after checking it changed nothing under the planning folder. */
function seen(dir) {
  const before = fileTree(dir);
  const got = gather(dir);
  assert.deepEqual(fileTree(dir), before, 'the call wrote under the planning folder');
  return got;
}
const ids = (answer) => answer.epics.map((e) => [e.id, e.stories.map((s) => s.id)]);

/** A started project with epic E-02 named Lending. */
function project(t) {
  const dir = startedAgile('cad-release-', t);
  addEpic(dir, 'E-02', 'Lending');
  return dir;
}

/** A project in a repository on main with the release branch made and HEAD on it, and sprint 1's branch made at the release branch's commit. */
function repoProject(t) {
  const dir = project(t);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dirname(dir), 'f1.txt'), 'base\n');
  git(dir, 'add', 'f1.txt');
  git(dir, 'commit', '-q', '-m', 'root');
  nameRelease(dir, 'release/v1.0.0');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v1.0.0');
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: 'E-02', stories: [] })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  writeFileSync(join(dirname(dir), 'sprint.txt'), 'sprint work\n');
  git(dir, 'add', 'sprint.txt');
  git(dir, 'commit', '-q', '-m', 'sprint work');
  git(dir, 'switch', '-q', 'release/v1.0.0');
  return dir;
}

test('the done stories of the closed sprints are grouped under their epic with what each delivers and covers, and a sprint still building ships none', (t) => {
  const dir = project(t);
  addStory(dir, 'ST-1', { epic: 'E-02', requirements: ['LEND-01'] });
  addStory(dir, 'ST-2', { epic: 'E-02', status: 'ready' });
  addStory(dir, 'ST-3', { epic: 'E-02' });
  addStory(dir, 'ST-4');
  addStory(dir, 'ST-5', { epic: 'E-02' });
  addSprint(dir, 1, ['ST-1', 'ST-2']);
  addSprint(dir, 2, ['ST-3', 'ST-4']);
  addSprint(dir, 3, ['ST-5'], 'building', '');
  const got = seen(dir);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(ids(got), [['E-02', ['ST-1', 'ST-3']], ['', ['ST-4']]]);
  assert.equal(got.epics[0].name, 'Lending');
  assert.deepEqual(got.epics[0].stories[0], { id: 'ST-1', delivers: 'delivers ST-1', requirements: ['LEND-01'] });
  assert.equal(got.epics[1].name, '');
});

test('an accepted sprint ships its done stories once it is merged into the release branch, and not before', (t) => {
  const dir = repoProject(t);
  addStory(dir, 'ST-1');
  edit(sprintFile(agileDir(dir), 1), { stories: ['ST-1'], status: 'in-review', review: 'accepted' });
  assert.deepEqual(ids(seen(dir)), []);
  const merged = agileCli(dir, 'sprint', 'merge-back', '--id', '1');
  assert.equal(merged.merged, true, JSON.stringify(merged));
  assert.deepEqual(ids(seen(dir)), [['', ['ST-1']]]);
});

test('a sent-back sprint ships its done stories once it has landed, and not the ones that went back', (t) => {
  const dir = repoProject(t);
  addStory(dir, 'ST-1');
  addStory(dir, 'ST-2', { status: 'ready' });
  edit(sprintFile(agileDir(dir), 1), { stories: ['ST-1', 'ST-2'], status: 'in-review', review: 'sent-back' });
  projectSettings(dir, (cfg) => { cfg.planning = { commit_docs: false }; });
  assert.deepEqual(ids(seen(dir)), [], 'the sprint branch is still there, so the landing is owed');
  git(dir, 'branch', '-q', '-D', 'cadence/sprint-1');
  assert.deepEqual(ids(seen(dir)), [['', ['ST-1']]]);
});

test('a story sent back and done in a later sprint ships once that sprint\'s review has finished, and only once', (t) => {
  const dir = project(t);
  addStory(dir, 'ST-1');
  addSprint(dir, 1, ['ST-1']);
  addSprint(dir, 2, ['ST-1'], 'in-review', '');
  assert.deepEqual(ids(seen(dir)), []);
  edit(sprintFile(agileDir(dir), 2), { status: 'closed', review: 'accepted' });
  assert.deepEqual(ids(seen(dir)), [['', ['ST-1']]]);
});

test('the stories an earlier release lists are left out, and with no record everything accepted ships', (t) => {
  const dir = project(t);
  addStory(dir, 'ST-1');
  addStory(dir, 'ST-2');
  addSprint(dir, 1, ['ST-1']);
  addSprint(dir, 2, ['ST-2']);
  assert.deepEqual(ids(seen(dir)), [['', ['ST-1', 'ST-2']]]);
  addRelease(dir, 'v1.0.0', [{ id: '', name: '', stories: [{ id: 'ST-1', delivers: 'delivers ST-1', requirements: [] }] }]);
  assert.deepEqual(ids(seen(dir)), [['', ['ST-2']]]);
});

test('a release folder that is no version or holds no release.json is named and ships nothing, and one whose release.json is not JSON refuses the gather', (t) => {
  const dir = project(t);
  addStory(dir, 'ST-1');
  addSprint(dir, 1, ['ST-1']);
  mkdirSync(join(releasesDir(agileDir(dir)), 'v1.0.0'), { recursive: true });
  mkdirSync(join(releasesDir(agileDir(dir)), '.closing-0.9'), { recursive: true });
  const got = seen(dir);
  assert.deepEqual(ids(got), [['', ['ST-1']]]);
  assert.deepEqual(got.skipped.map((s) => s.name), ['.closing-0.9', 'v1.0.0']);
  const file = releaseRecord(agileDir(dir), 'v1.0.0');
  writeFileSync(file, 'not json');
  const before = fileTree(dir);
  const refused = gather(dir);
  assert.deepEqual([refused.ok, refused.reason], [false, 'invalid-record']);
  assert.ok(refused.detail.includes(file), refused.detail);
  assert.deepEqual(fileTree(dir), before);
});

test('a project off the agile path and a story record that is not JSON are each refused with nothing written', (t) => {
  const off = join(scratch('cad-release-off-', t), '.planning');
  mkdirSync(off, { recursive: true });
  const none = gather(off);
  assert.deepEqual([none.ok, none.reason], [false, 'not-agile']);
  assert.deepEqual(readdirSync(off), []);
  const dir = project(t);
  addStory(dir, 'ST-1');
  addSprint(dir, 1, ['ST-1']);
  writeFileSync(storyRecord(agileDir(dir), 'ST-1'), 'not json');
  const before = fileTree(dir);
  const refused = gather(dir);
  assert.deepEqual([refused.ok, refused.reason], [false, 'invalid-record']);
  assert.ok(refused.detail.includes('ST-1.json'), refused.detail);
  assert.deepEqual(fileTree(dir), before);
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
});

/** A release.json that is wrong in one way each, refused by the gather and by the notes alike, naming the file: passing it over would put its stories into the next release (D-08). */
test('a release.json that is not the shape a release has is refused by the gather and the notes naming the file, and nothing is written', (t) => {
  const dir = project(t);
  addStory(dir, 'ST-1');
  addSprint(dir, 1, ['ST-1']);
  const file = releaseRecord(agileDir(dir), 'v1.0.0');
  const good = { version: 'v1.0.0', title: 'Release v1.0.0', cut_at: 'a'.repeat(40), epics: [] };
  const wrong = { 'an extra key': { ...good, note: 'mine' }, 'a cut_at that is no full commit': { ...good, cut_at: 'abc123' }, 'epics that are no list': { ...good, epics: {} } };
  for (const [what, rec] of Object.entries(wrong)) {
    record(file, rec);
    const before = fileTree(dir);
    const gathered = gather(dir);
    assert.deepEqual([gathered.ok, gathered.reason], [false, 'invalid-record'], what);
    assert.ok(gathered.detail.includes(file), `${what}: ${gathered.detail}`);
    const read = agileCli(dir, 'release', 'notes', '--version', 'v1.0.0');
    assert.deepEqual([read.ok, read.reason], [false, 'invalid-record'], `${what}: notes ${JSON.stringify(read)}`);
    assert.deepEqual(fileTree(dir), before, what);
  }
});

test('a record that cannot be read is refused by the gather naming it, not read as no release', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, (t) => {
  const dir = project(t);
  addStory(dir, 'ST-1');
  addSprint(dir, 1, ['ST-1']);
  addRelease(dir, 'v1.0.0', []);
  const file = releaseRecord(agileDir(dir), 'v1.0.0');
  chmodSync(file, 0o000);
  let got;
  try { got = gather(dir); } finally { chmodSync(file, 0o644); }
  assert.deepEqual([got.ok, got.reason], [false, 'invalid-record'], JSON.stringify(got));
  assert.ok(got.detail.includes(file), got.detail);
});

/** Each break is a record the gather needs and cannot read, and each is refused naming it rather than answered from what is left: a release that skipped it would ship or leave open the wrong requirements. */
test('a records folder, an epic, the backlog, a story no sprint lists or the requirements file that cannot be read refuses the gather naming it, and nothing is written', (t) => {
  const breaks = {
    'releases is a file': (dir) => writeFileSync(releasesDir(agileDir(dir)), 'not a folder'),
    'epics is a file': (dir) => { rmSync(epicsDir(agileDir(dir)), { recursive: true }); writeFileSync(epicsDir(agileDir(dir)), 'not a folder'); },
    'an epic that is not JSON': (dir) => writeFileSync(epicFile(agileDir(dir), 'E-02'), 'not json'),
    'a backlog that is not JSON': (dir) => writeFileSync(join(agileDir(dir), 'backlog.json'), 'not json'),
    'a story no sprint lists that is not JSON': (dir) => { backlogOf(dir, []); writeFileSync(storyRecord(agileDir(dir), 'ST-9'), 'not json'); },
    'REQUIREMENTS.md is a folder': (dir) => mkdirSync(join(agileDir(dir), 'REQUIREMENTS.md')),
  };
  const named = { 'releases is a file': 'releases', 'epics is a file': 'epics', 'an epic that is not JSON': 'E-02', 'a backlog that is not JSON': 'backlog.json', 'a story no sprint lists that is not JSON': 'ST-9', 'REQUIREMENTS.md is a folder': 'REQUIREMENTS.md' };
  for (const [what, make] of Object.entries(breaks)) {
    const dir = project(t);
    addStory(dir, 'ST-1');
    addSprint(dir, 1, ['ST-1']);
    make(dir);
    const before = fileTree(dir);
    const got = gather(dir);
    assert.deepEqual([got.ok, got.reason], [false, 'invalid-record'], `${what}: ${JSON.stringify(got)}`);
    assert.ok(got.detail.includes(named[what]), `${what}: ${got.detail}`);
    assert.deepEqual(fileTree(dir), before, what);
  }
});

/** The unfinished release is read from git (D-18), so a git read that fails refuses the gather with that failure; only a project with no main has none to find. */
test('a git read that fails while the unfinished release is looked for refuses the gather with that failure, and a project with no main has none to find', (t) => {
  const dir = project(t);
  addRelease(dir, 'v1.0.0', []);
  const agile = agileDir(dir);
  const sha = 'a'.repeat(40);
  const failed = { ok: false, reason: 'git-failed', detail: 'git said no' };
  const own = { ok: true, own: true, merged: true, merge: sha, tag: { kind: 'annotated', commit: sha } };
  const reads = (over = {}) => () => ({ releaseTip: sha, main: 'main', pin: (_v, cutAt) => ({ ok: true, sha: cutAt }), standing: () => own, ...over });
  const done = releaseGather(agile, reads());
  assert.deepEqual([done.ok, done.unfinished], [true, null], JSON.stringify(done));
  assert.deepEqual(releaseGather(agile, () => failed), failed, 'the reads themselves');
  assert.deepEqual(releaseGather(agile, reads({ pin: () => failed })), failed, 'the release\'s commit');
  assert.deepEqual(releaseGather(agile, reads({ standing: () => failed })), failed, 'where it stands');
  const open = releaseGather(agile, reads({ release: 'release/v1.0.0' }));
  assert.deepEqual([open.unfinished?.version, open.unfinished?.next], ['v1.0.0', 'close'], 'tagged with its own branch still there, only the close is left');
  assert.equal(releaseGather(agile, reads({ release: 'release/v2.0.0' })).unfinished, null, 'another release\'s branch leaves this one finished');
  const noMain = releaseGather(agile, reads({ standing: () => ({ ok: false, reason: 'no-main', detail: 'no main' }) }));
  assert.deepEqual([noMain.ok, noMain.unfinished], [true, null], JSON.stringify(noMain));
});

// --- the requirements report (D-10, D-15): shipped by the stories any release ships, open by everything else that names an ID ---

const backlogOf = (dir, items) => record(join(agileDir(dir), 'backlog.json'), { order: items.map((i) => i.id), items: items.map((i) => ({ outcome: '', requirements: [], spine_decisions: [], epic: '', done_when: [], ...i })) });
const requirementsFile = (dir, text) => writeFileSync(join(agileDir(dir), 'REQUIREMENTS.md'), text);

test('a shared requirement stays open until the last story naming it lands', (t) => {
  const dir = project(t);
  for (const id of ['ST-1', 'ST-2']) addStory(dir, id, { requirements: ['LEND-01'] });
  addSprint(dir, 1, ['ST-1']);
  addSprint(dir, 2, ['ST-2'], 'building', '');
  assert.deepEqual(seen(dir).requirements, { shipped: [], open: ['LEND-01'] });
  addRelease(dir, 'v1', seen(dir).epics);
  addSprint(dir, 2, ['ST-2']);
  assert.deepEqual(seen(dir).requirements, { shipped: ['LEND-01'], open: [] });
});

test('an ID on a shipped story is shipped, and an ID only an epic, a backlog item, an unshipped story or the requirements file names is open', (t) => {
  const dir = project(t);
  addEpic(dir, 'E-02', 'Lending', ['LEND-01', 'LEND-02', 'LEND-03']);
  addStory(dir, 'ST-1', { epic: 'E-02', requirements: ['LEND-01'] });
  addStory(dir, 'ST-2', { status: 'ready', requirements: ['LEND-05'] });
  addSprint(dir, 1, ['ST-1']);
  addSprint(dir, 2, ['ST-2'], 'building', '');
  assert.deepEqual(seen(dir).requirements, { shipped: ['LEND-01'], open: ['LEND-02', 'LEND-03', 'LEND-05'] });
  backlogOf(dir, [{ id: 'BL-1', name: 'later', requirements: ['LEND-04'] }]);
  requirementsFile(dir, '# Requirements\n\n## Active\n\n- [ ] **LEND-06**: a file-only ID\n');
  assert.deepEqual(seen(dir).requirements, { shipped: ['LEND-01'], open: ['LEND-02', 'LEND-03', 'LEND-04', 'LEND-05', 'LEND-06'] });
});

test('an ID an earlier release\'s record lists on a story is shipped, though this gather ships no story covering it', (t) => {
  const dir = project(t);
  addEpic(dir, 'E-02', 'Lending', ['LEND-07', 'LEND-08']);
  addStory(dir, 'ST-1', { epic: 'E-02', requirements: ['LEND-07'] });
  addSprint(dir, 1, ['ST-1']);
  addRelease(dir, 'v1.0.0', [{ id: 'E-02', name: 'Lending', stories: [{ id: 'ST-1', delivers: 'delivers ST-1', requirements: ['LEND-07'] }] }]);
  const got = seen(dir);
  assert.deepEqual(got.epics, []);
  assert.deepEqual(got.requirements, { shipped: ['LEND-07'], open: ['LEND-08'] });
});

test('an ID in a code fence of the requirements file and a bold span that is no requirement ID are in neither list, and a report with every ID open still answers ok', (t) => {
  const dir = project(t);
  const none = seen(dir);
  assert.deepEqual([none.ok, none.requirements], [true, { shipped: [], open: [] }]);
  requirementsFile(dir, '- **Note**: not an ID\n- **LEND-09**: real\n\n```\n- **LEND-10**: an example\n```\n');
  const got = seen(dir);
  assert.deepEqual([got.ok, got.epics, got.requirements], [true, [], { shipped: [], open: ['LEND-09'] }]);
});

// --- release write (D-11, D-16, D-18, D-20): the record, from the gather's stories, on the release branch ---

const write = (dir, version) => agileCli(dir, 'release', 'write', '--version', version);
/** The release branch's project with sprint 1 (ST-1 under E-02) and sprint 2 (ST-2 on its own) closed. */
function finished(t) {
  const dir = repoProject(t);
  addStory(dir, 'ST-1', { epic: 'E-02', requirements: ['LEND-01'] });
  addStory(dir, 'ST-2');
  addSprint(dir, 1, ['ST-1']);
  addSprint(dir, 2, ['ST-2']);
  return dir;
}
/** Everything but the releases folder, as bytes: a write that is only a release's must leave all of it as it was. */
const records = (dir) => Object.fromEntries(Object.entries(fileTree(agileDir(dir))).filter(([path]) => !path.startsWith('releases') && !path.startsWith('pending')));

test('the write stores the stories the gather listed, the version, its title and the release branch\'s commit, and changes no other record', (t) => {
  const dir = finished(t);
  const listed = gather(dir);
  const cut = git(dir, 'rev-parse', 'release/v1.0.0');
  const before = records(dir);
  const got = write(dir, 'v1.0.0');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.main, 'main');
  const stored = JSON.parse(readFileSync(releaseRecord(agileDir(dir), 'v1.0.0'), 'utf8'));
  assert.deepEqual(stored, { version: 'v1.0.0', title: 'Release v1.0.0', cut_at: cut, epics: listed.epics });
  assert.deepEqual(got.record, stored);
  assert.deepEqual(gather(dir).epics, []);
  assert.deepEqual(records(dir), before);
  assert.deepEqual(readdirSync(join(releasesDir(agileDir(dir)), 'v1.0.0')), ['release.json']);
});

test('a version git takes as no tag is refused naming it, and no releases folder is made', (t) => {
  const dir = finished(t);
  for (const bad of ['1..0', 'v1/2', '1.0.lock']) {
    const got = write(dir, bad);
    assert.deepEqual([got.ok, got.reason], [false, 'bad-version'], bad);
    assert.ok(got.detail.includes(bad), got.detail);
  }
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
});

test('a version that is already a tag, and one that is already a releases folder, are each refused naming it and left as they were', (t) => {
  const dir = finished(t);
  git(dir, 'tag', 'v1.0.0');
  const tagged = write(dir, 'v1.0.0');
  assert.deepEqual([tagged.ok, tagged.reason], [false, 'version-taken']);
  assert.ok(tagged.detail.includes('v1.0.0'), tagged.detail);
  assert.equal(git(dir, 'tag', '--list'), 'v1.0.0');
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
  const other = finished(t);
  const folder = join(releasesDir(agileDir(other)), 'v1.0.0');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'keep'), 'mine');
  const taken = write(other, 'v1.0.0');
  assert.deepEqual([taken.ok, taken.reason], [false, 'version-taken']);
  assert.ok(taken.detail.includes('v1.0.0'), taken.detail);
  assert.deepEqual(readdirSync(folder), ['keep']);
});

test('a version with a tag under it as a child ref is refused as taken, and nothing is written', (t) => {
  const dir = finished(t);
  git(dir, 'tag', 'v1.0.0/rc1');
  const got = write(dir, 'v1.0.0');
  assert.deepEqual([got.ok, got.reason], [false, 'version-taken']);
  assert.ok(got.detail.includes('v1.0.0'), got.detail);
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
  assert.equal(git(dir, 'tag', '--list'), 'v1.0.0/rc1');
});

test('with HEAD on main the write is refused naming the release branch, and with nothing accepted it is refused and makes no folder', (t) => {
  const dir = finished(t);
  git(dir, 'switch', '-q', 'main');
  const wrong = write(dir, 'v1.0.0');
  assert.deepEqual([wrong.ok, wrong.reason], [false, 'wrong-branch']);
  assert.ok(wrong.detail.includes('release/v1.0.0') && wrong.hint.includes('git switch release/v1.0.0'), JSON.stringify(wrong));
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
  git(dir, 'switch', '-q', 'release/v1.0.0');
  assert.equal(write(dir, 'v1.0.0').ok, true);
  const mismatch = write(dir, 'v1.1.0');
  assert.deepEqual([mismatch.ok, mismatch.reason], [false, 'not-the-branch-version'], 'a release ships under its own branch\'s version');
  assert.deepEqual(readdirSync(releasesDir(agileDir(dir))), ['v1.0.0']);
  const empty = repoProject(t);
  const again = write(empty, 'v1.0.0');
  assert.deepEqual([again.ok, again.reason], [false, 'nothing-to-release']);
  assert.match(again.detail, /nothing has been accepted since the last release/);
  assert.equal(existsSync(releasesDir(agileDir(empty))), false);
});

test('two writes started at the same moment: one answers ok and the other is refused, and the record on disk is the first\'s', async (t) => {
  const dir = finished(t);
  const run = () => new Promise((resolve) => {
    const child = spawn('node', [AGILE_BIN, 'release', 'write', '--version', 'v1.0.0', '--dir', dir], { env: agileEnv(dir) });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => resolve(JSON.parse(out)));
  });
  const [a, b] = await Promise.all([run(), run()]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true], JSON.stringify([a, b]));
  const winner = a.ok ? a : b;
  assert.deepEqual(JSON.parse(readFileSync(releaseRecord(agileDir(dir), 'v1.0.0'), 'utf8')), winner.record);
});

test('a release branch that moves on, or a HEAD switched away, between the gather and the record is refused with nothing written', (t) => {
  const dir = finished(t);
  const cut = git(dir, 'rev-parse', 'release/v1.0.0');
  const gitFor = () => ({ release: 'release/v1.0.0', releaseTip: cut });
  const reads = (over) => ({ branch: 'release/v1.0.0', current: () => git(dir, 'branch', '--show-current'), tagged: () => ({ ok: true, exists: false }),
    tip: () => ({ ok: true, sha: git(dir, 'rev-parse', 'release/v1.0.0') }), ...over });

  const moved = writeRelease(agileDir(dir), 'v1.0.0', gitFor, reads({ tip: () => { git(dir, 'commit', '-q', '--allow-empty', '-m', 'a merge-back'); return { ok: true, sha: git(dir, 'rev-parse', 'release/v1.0.0') }; } }));
  assert.deepEqual([moved.ok, moved.reason], [false, 'release-moved'], JSON.stringify(moved));
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);

  let looks = 0;
  const switched = writeRelease(agileDir(dir), 'v1.0.0', () => ({ release: 'release/v1.0.0', releaseTip: git(dir, 'rev-parse', 'release/v1.0.0') }), reads({ current: () => (++looks === 1 ? 'release/v1.0.0' : 'main') }));
  assert.deepEqual([switched.ok, switched.reason], [false, 'wrong-branch'], JSON.stringify(switched));
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
});

test('a tag that appears for the version while the gather runs is refused as taken, with nothing written', (t) => {
  const dir = finished(t);
  const cut = git(dir, 'rev-parse', 'release/v1.0.0');
  let asked = 0;
  const reads = { branch: 'release/v1.0.0', current: () => 'release/v1.0.0', tip: () => ({ ok: true, sha: cut }), tagged: () => ({ ok: true, exists: ++asked > 1 }) };
  const got = writeRelease(agileDir(dir), 'v1.0.0', () => ({ release: 'release/v1.0.0', releaseTip: cut }), reads);
  assert.deepEqual([got.ok, got.reason], [false, 'version-taken'], JSON.stringify(got));
  assert.ok(got.detail.includes('v1.0.0'), got.detail);
  assert.equal(asked, 2);
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
});

test('the gather asks the release branch\'s captured commit whether it holds a sprint, so a ref that moves back and forward mid-gather changes nothing', (t) => {
  const dir = repoProject(t);
  addStory(dir, 'ST-1');
  edit(sprintFile(agileDir(dir), 1), { stories: ['ST-1'], status: 'in-review', review: 'accepted' });
  const root = dirname(dir);
  const base = git(dir, 'rev-parse', 'release/v1.0.0');
  git(dir, 'merge', '-q', '--ff-only', 'cadence/sprint-1');
  const tip = git(dir, 'rev-parse', 'release/v1.0.0');
  assert.deepEqual(ids(seen(dir)), [['', ['ST-1']]], 'the release branch holds the sprint, so it ships');
  // a git in front of the real one: the first rev-list runs with the release branch back at its base, and the ref is put forward again after it
  const shim = join(root, 'shim');
  mkdirSync(shim);
  writeFileSync(join(shim, 'git'), `#!/bin/sh
real=$(PATH="$REAL_PATH" command -v git)
if [ "$1" = rev-list ] && [ ! -e "$SHIM_MARK" ]; then
  : > "$SHIM_MARK"
  "$real" update-ref refs/heads/release/v1.0.0 "$BASE_SHA"
  "$real" "$@"; rc=$?
  "$real" update-ref refs/heads/release/v1.0.0 "$TIP_SHA"
  exit $rc
fi
exec "$real" "$@"
`);
  chmodSync(join(shim, 'git'), 0o755);
  const env = { ...agileEnv(dir), REAL_PATH: process.env.PATH, PATH: `${shim}:${process.env.PATH}`, SHIM_MARK: join(root, 'shim-mark'), BASE_SHA: base, TIP_SHA: tip };
  const got = JSON.parse(spawnSync('node', [AGILE_BIN, 'release', 'gather', '--dir', dir], { encoding: 'utf8', env }).stdout);
  assert.equal(existsSync(env.SHIM_MARK), true, 'the shim never saw a rev-list');
  assert.equal(git(dir, 'rev-parse', 'release/v1.0.0'), tip);
  assert.deepEqual(ids(got), [['', ['ST-1']]], JSON.stringify(got));
});

test('a git read that fails, or a release branch with no commit, refuses the write with that failure and makes no folder', (t) => {
  const dir = finished(t);
  const cut = git(dir, 'rev-parse', 'release/v1.0.0');
  const failed = { ok: false, reason: 'git-failed', detail: 'git said no', hint: 'try again' };
  const gitFor = () => ({ release: 'release/v1.0.0', releaseTip: cut });
  const reads = (over = {}) => ({ branch: 'release/v1.0.0', current: () => 'release/v1.0.0', tagged: () => ({ ok: true, exists: false }), tip: () => ({ ok: true, sha: cut }), ...over });
  const second = () => { let asked = 0; return () => (++asked > 1 ? failed : { ok: true, exists: false }); };
  const cases = {
    'the tag lookup': [gitFor, reads({ tagged: () => failed })],
    'the commit the branch is at': [() => failed, reads()],
    'the branch\'s commit after the gather': [gitFor, reads({ tip: () => failed })],
    'the tag lookup after the gather': [gitFor, reads({ tagged: second() })],
  };
  for (const [what, [from, at]] of Object.entries(cases)) {
    assert.deepEqual(writeRelease(agileDir(dir), 'v1.0.0', from, at), failed, what);
    assert.equal(existsSync(releasesDir(agileDir(dir))), false, what);
  }
  const bare = writeRelease(agileDir(dir), 'v1.0.0', () => ({ release: 'release/v1.0.0', releaseTip: null }), reads());
  assert.deepEqual([bare.ok, bare.reason], [false, 'no-release-branch'], JSON.stringify(bare));
  assert.match(bare.hint, /release-branch/);
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
});

test('a write whose gather cannot read the records is refused with that, and a folder already there is not called taken before the earlier releases read', (t) => {
  const dir = finished(t);
  writeFileSync(sprintFile(agileDir(dir), 2), 'not json');
  const unread = write(dir, 'v1.0.0');
  assert.deepEqual([unread.ok, unread.reason], [false, 'invalid-record'], JSON.stringify(unread));
  assert.ok(unread.detail.includes('2.json') || unread.detail.includes('sprint'), unread.detail);
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);

  const other = finished(t);
  const folder = join(releasesDir(agileDir(other)), 'v1.0.0');
  mkdirSync(folder, { recursive: true });
  const earlier = releaseRecord(agileDir(other), 'v0.9.0');
  mkdirSync(dirname(earlier), { recursive: true });
  writeFileSync(earlier, 'not json');
  const before = fileTree(other);
  const held = write(other, 'v1.0.0');
  assert.deepEqual([held.ok, held.reason], [false, 'invalid-record'], JSON.stringify(held));
  assert.ok(held.detail.includes(earlier), held.detail);
  assert.deepEqual(fileTree(other), before);
});

// --- release notes (D-11, D-15): rendered from the stored record alone ---

const notes = (dir, version) => agileCli(dir, 'release', 'notes', '--version', version);
const mdFiles = (dir) => Object.keys(fileTree(releasesDir(agileDir(dir)))).filter((p) => p.endsWith('.md'));

test('the notes open with the title and a blank line, list each epic once with its stories and their requirement IDs, and hold nothing unshipped or only open', (t) => {
  const dir = finished(t);
  addEpic(dir, 'E-02', 'Lending', ['LEND-01', 'LEND-99']);
  addStory(dir, 'ST-9', { epic: 'E-02', status: 'ready', requirements: ['LEND-98'] });
  addSprint(dir, 3, ['ST-9'], 'building', '');
  assert.equal(write(dir, 'v1.0.0').ok, true);
  const before = fileTree(dir);
  const got = notes(dir, 'v1.0.0');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(fileTree(dir), before);
  assert.deepEqual(mdFiles(dir), []);
  const lines = got.text.split('\n');
  assert.deepEqual([lines[0], lines[1]], ['Release v1.0.0', '']);
  assert.equal(lines.filter((l) => l.startsWith('E-02')).length, 1);
  assert.ok(got.text.includes('E-02: Lending'), got.text);
  assert.ok(got.text.includes('- ST-1: delivers ST-1 (LEND-01)'), got.text);
  assert.ok(got.text.includes('Stories on their own\n- ST-2: delivers ST-2'), got.text);
  for (const left of ['ST-9', 'LEND-98', 'LEND-99']) assert.equal(got.text.includes(left), false, `${left} is in the notes`);
  assert.equal(got.text.endsWith('\n') && !got.text.endsWith('\n\n'), true);
});

test('the notes come from the record alone: a story edited afterwards leaves them as they were', (t) => {
  const dir = finished(t);
  assert.equal(write(dir, 'v1.0.0').ok, true);
  const first = notes(dir, 'v1.0.0').text;
  const edited = agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { delivers: 'something else entirely' }));
  assert.equal(JSON.parse(readFileSync(storyRecord(agileDir(dir), 'ST-1'), 'utf8')).delivers, 'something else entirely', JSON.stringify(edited));
  assert.equal(notes(dir, 'v1.0.0').text, first);
});

test('notes for a version with no record, and for one that is no tag name, are refused naming it', (t) => {
  const dir = finished(t);
  const none = notes(dir, '9.9.9');
  assert.deepEqual([none.ok, none.reason], [false, 'no-release']);
  assert.ok(none.detail.includes('9.9.9'), none.detail);
  const bad = notes(dir, '1..0');
  assert.deepEqual([bad.ok, bad.reason], [false, 'bad-version']);
  assert.ok(bad.detail.includes('1..0'), bad.detail);
  assert.equal(existsSync(releasesDir(agileDir(dir))), false);
});
