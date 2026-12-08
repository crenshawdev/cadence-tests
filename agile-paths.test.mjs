// Zero-dep tests for the agile record layout and ID rules: where each record sits, and which spellings are IDs.
// Run: node --test tests/agile-paths.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename, dirname, join, relative } from 'node:path';
import {
  agileLockFile, backlogFile, convertArchive, convertListFile, epicFile, itemId, itemIdNumber, landingFile, landingGlob, pendingFile, rulesFile, sprintFile, sprintNumberOfDir, sprintRetroFile, storyId, storyIdNumber, storyIdOfFile,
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

test('the standing rules sit in a JSON file of the agile folder, never in PROJECT.md', () => {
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

test('the conversion archives inside the agile folder under a name of its own, and keeps its list beside the switch\'s', () => {
  const planning = join('/p', '.planning');
  const archive = convertArchive(AGILE);
  assert.equal(dirname(archive), AGILE);
  assert.ok(!relative(AGILE, archive).startsWith('..'));
  // oldPathName reads every top-level _archive-* folder as the old path's, and the switch already owns _archive-old-path
  assert.notEqual(basename(archive), basename(oldPathArchive(planning)));
  assert.equal(dirname(convertListFile(planning)), planning);
});
