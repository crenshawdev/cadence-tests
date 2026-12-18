// Zero-dep tests for the agile record layout and ID rules: where each record sits, and which spellings are IDs.
// Run: node --test tests/agile-paths.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import {
  agileLockFile, backlogFile, convertArchive, convertListFile, epicFile, gitJournalFile, gitTreeWithoutJournal, itemId, isRecordPath, itemIdNumber, landingFile, landingGlob, pendingFile, rulesFile, sprintFile, sprintNumberOfDir, sprintRetroFile, storyId, storyIdNumber, storyIdOfFile,
  oldPathArchive, storyRecord, storyRecordsDir, validEpicId, validItemId, validSprintNumber, validStoryId,
} from '../cadence-core/bin/lib/agile-paths.mjs';

const AGILE = join('/p', '.planning', 'agile');

test('each record sits where D-06 puts it', () => {
  assert.equal(storyRecord(AGILE, 'ST-3'), join(AGILE, 'stories', 'ST-3.json'));
  assert.equal(epicFile(AGILE, 'E-02'), join(AGILE, 'epics', 'E-02', 'epic.json'));
  assert.equal(sprintFile(AGILE, 4), join(AGILE, 'sprints', '4', 'sprint.json'));
  assert.equal(sprintRetroFile(AGILE, '4'), join(AGILE, 'sprints', '4', 'retro.json'));
  assert.equal(agileLockFile(AGILE), join(AGILE, 'agile'));
});

test('a sprint\'s landing working file sits beside its record, and one glob names every sprint\'s', () => {
  assert.equal(landingFile(AGILE, 4), join(AGILE, 'sprints', '4', 'landing.json'));
  assert.equal(landingGlob(AGILE), join(AGILE, 'sprints', '*', 'landing.json'));
});

test('standing rules live in agile/rules.json', () => {
  assert.equal(rulesFile(AGILE), join(AGILE, 'rules.json'));
});

test('a story record\'s fire records stay beside it', () => {
  const file = storyRecord(AGILE, 'ST-3');
  assert.equal(storyRecordsDir(file), `${file}.records`);
});

test('the story rule: ST- and a positive integer with no leading zero', () => {
  for (const ok of ['ST-1', 'ST-12']) assert.equal(validStoryId(ok), true, ok);
  for (const bad of ['ST-0', 'ST-01', 'ST-', 'st-1', 'E-03-2', 'ST-1.5', 1, null]) assert.equal(validStoryId(bad), false, String(bad));
  assert.equal(storyId(7), 'ST-7');
  assert.equal(storyIdNumber('ST-12'), 12);
  assert.equal(storyIdNumber('ST-01'), null);
});

test('the epic rule: E- and two or more digits', () => {
  for (const ok of ['E-02', 'E-123']) assert.equal(validEpicId(ok), true, ok);
  for (const bad of ['E-2', 'E-02-1', 'e-02', '']) assert.equal(validEpicId(bad), false, bad);
});

test('the sprint rule: a positive integer with no leading zero', () => {
  for (const ok of ['1', '12', 3]) assert.equal(validSprintNumber(ok), true, String(ok));
  for (const bad of ['0', '01', '-1', '1.5', '', 0, 1.5]) assert.equal(validSprintNumber(bad), false, String(bad));
});

test('a file name carries a story ID and a sprint folder\'s name carries a number, or neither', () => {
  assert.equal(storyIdOfFile('ST-3.json'), 'ST-3');
  for (const bad of ['ST-3.md', 'ST-03.json', 'sprint.json', 'ST-3.json.records']) assert.equal(storyIdOfFile(bad), null, bad);
  assert.equal(sprintNumberOfDir('12'), 12);
  for (const bad of ['0', '01', 'x', '']) assert.equal(sprintNumberOfDir(bad), null, bad);
});

test('the item rule: BL- and a positive integer with no leading zero', () => {
  for (const ok of ['BL-1', 'BL-12']) assert.equal(validItemId(ok), true, ok);
  for (const bad of ['BL-0', 'BL-01', 'BL-', 'bl-1', 'ST-1', 'BL-1.5', 1, null]) assert.equal(validItemId(bad), false, String(bad));
  assert.equal(itemId(7), 'BL-7');
  assert.equal(itemIdNumber('BL-12'), 12);
  assert.equal(itemIdNumber('BL-01'), null);
});

test('the backlog sits in the agile folder as backlog.json', () => {
  assert.equal(backlogFile(AGILE), join(AGILE, 'backlog.json'));
});

test('the redo journal sits in the agile folder as pending.json', () => {
  assert.equal(pendingFile(AGILE), join(AGILE, 'pending.json'));
});

test('the redo journal sits in the working tree\'s git folder, and only a git folder a commit cannot reach counts', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'cad-journal-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const name = (place) => `cadence-agile-journal-${createHash('sha256').update(place).digest('hex').slice(0, 16)}.json`;
  const agileIn = (root, ...up) => { const dir = join(root, ...up, '.planning', 'agile'); mkdirSync(dir, { recursive: true }); return dir; };
  // a .git folder: the journal is in it, named for where the agile folder sits, so two in one tree differ
  const plain = join(base, 'plain');
  mkdirSync(join(plain, '.git'), { recursive: true });
  assert.equal(gitJournalFile(agileIn(plain)), join(plain, '.git', name('.planning/agile')));
  assert.equal(gitJournalFile(agileIn(plain, 'sub')), join(plain, '.git', name('sub/.planning/agile')));
  assert.notEqual(gitJournalFile(agileIn(plain)), gitJournalFile(agileIn(plain, 'sub')));
  // a gitdir: file naming a folder outside the tree, as a linked worktree has
  const linked = join(base, 'linked');
  mkdirSync(join(base, 'main', '.git', 'worktrees', 'linked'), { recursive: true });
  mkdirSync(linked);
  writeFileSync(join(linked, '.git'), 'gitdir: ../main/.git/worktrees/linked\n');
  assert.equal(gitJournalFile(agileIn(linked)), join(base, 'main', '.git', 'worktrees', 'linked', name('.planning/agile')));
  // a gitdir: folder inside the tree is one a commit can fill, so it is skipped: with nothing above, no git folder
  const inside = join(base, 'inside');
  mkdirSync(join(inside, 'meta'), { recursive: true });
  writeFileSync(join(inside, '.git'), 'gitdir: meta\n');
  assert.equal(gitJournalFile(agileIn(inside)), null);
  assert.equal(gitTreeWithoutJournal(agileIn(inside)), true);
  assert.equal(gitTreeWithoutJournal(agileIn(plain)), false);
  assert.equal(gitTreeWithoutJournal(agileIn(linked)), false);
  // skipped for an enclosing repository, whose folder holds the journal, as does a malformed .git file
  for (const [dirName, text] of [['skipped', 'gitdir: meta\n'], ['garbled', 'not a git file\n']]) {
    const inner = join(plain, dirName);
    mkdirSync(join(inner, 'meta'), { recursive: true });
    writeFileSync(join(inner, '.git'), text);
    assert.equal(gitJournalFile(agileIn(inner)), join(plain, '.git', name(`${dirName}/.planning/agile`)), dirName);
  }
  // a .git symlink is judged by where it leads: into the tree a commit can fill it, so no journal; out of it, a journal place as any outside folder is
  const canLink = (target, at) => { try { symlinkSync(target, at, 'dir'); return true; } catch { return false; } };
  const linkIn = join(base, 'link-in');
  mkdirSync(join(linkIn, 'admin'), { recursive: true });
  if (canLink('admin', join(linkIn, '.git'))) {
    assert.equal(gitJournalFile(agileIn(linkIn)), null);
    assert.equal(gitTreeWithoutJournal(agileIn(linkIn)), true);
  }
  const linkOut = join(base, 'link-out');
  mkdirSync(join(base, 'elsewhere'));
  mkdirSync(linkOut);
  if (canLink(join(base, 'elsewhere'), join(linkOut, '.git'))) {
    assert.equal(gitJournalFile(agileIn(linkOut)), join(linkOut, '.git', name('.planning/agile')));
    assert.equal(gitTreeWithoutJournal(agileIn(linkOut)), false);
  }
  // a gitdir: value is read as git reads it: only the trailing CR and LF are cut, so a newline inside the folder's name stays (a Windows name can't hold one)
  if (process.platform !== 'win32') {
    const split = join(base, 'split');
    const outer = join(base, 'meta\nstore');
    mkdirSync(split);
    mkdirSync(outer);
    writeFileSync(join(split, '.git'), `gitdir: ${outer}\r\n\n`);
    assert.equal(gitJournalFile(agileIn(split)), join(outer, name('.planning/agile')));
    assert.equal(gitTreeWithoutJournal(agileIn(split)), false);
    const splitIn = join(base, 'split-in');
    mkdirSync(join(splitIn, 'meta\nstore'), { recursive: true });
    writeFileSync(join(splitIn, '.git'), 'gitdir: meta\nstore\n');
    assert.equal(gitJournalFile(agileIn(splitIn)), null);
    assert.equal(gitTreeWithoutJournal(agileIn(splitIn)), true);
  }
  // no .git anywhere above
  const bare = join(base, 'bare');
  assert.equal(gitJournalFile(agileIn(bare)), null);
  assert.equal(gitTreeWithoutJournal(agileIn(bare)), false);
  // an in-tree git folder below a real one still has a journal place above it, so the tree is not walled
  assert.equal(gitTreeWithoutJournal(agileIn(join(plain, 'skipped'))), false);
});

test('a record path is one of the files Cadence keeps, exact in case, and nothing else', () => {
  for (const ok of ['backlog.json', 'rules.json', 'project.md', 'REQUIREMENTS.md', 'filed.md', 'declined.md', 'stories/ST-1.json', 'stories/./ST-12.json', 'stories\\ST-1.json', 'sprints/3/sprint.json',
    'sprints/3/retro.json', 'epics/E-02/epic.json', 'releases/6.0.1/release.json', './backlog.json']) assert.equal(isRecordPath(ok), true, ok);
  for (const bad of ['notes.txt', 'x/.git/config', '.git/config', 'Backlog.json', 'BACKLOG.json', 'requirements.md', 'pending.json', 'stories/ST-1.txt', 'stories/ST-01.json', 'stories/ST-1.json/x', 'stories/ST-1.json.records/REVIEW-1.md',
    'sprints/0/sprint.json', 'sprints/03/sprint.json', 'sprints/3/landing.json', 'epics/E-2/epic.json', 'epics/E-02/epic.md', 'releases/..bad/release.json', 'releases/6.0.1/release.md', 'releases/6.0.1/.git/release.json',
    'stories//ST-1.json', 'stories/../backlog.json', '', '.', 'releases/6.0.1/x/release.json', null, 5]) assert.equal(isRecordPath(bad), false, String(bad));
});

test('the conversion archives inside the agile folder under a name of its own, and keeps its list beside the switch\'s', () => {
  const planning = join('/p', '.planning');
  const archive = convertArchive(AGILE);
  assert.equal(dirname(archive), AGILE);
  assert.ok(!relative(AGILE, archive).startsWith('..'));
  // oldPathName reads every top-level _archive-* folder as the old path's, and the switch already owns _archive-old-path
  assert.notEqual(basename(archive), basename(oldPathArchive(planning)));
  assert.equal(dirname(convertListFile(planning)), planning);
});
