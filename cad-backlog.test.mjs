// Zero-dep tests for /cad-backlog on the Cadence 7 database, one for each acceptance criterion.
// Run: node --test tests/cad-backlog.test.mjs   (needs cargo)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { roundOf, rows, start } from './database.mjs';

const agile = await import('../cadence-core/bin/cad-agile.mjs');
const backlog = await import('../cadence-core/bin/cad-backlog.mjs');

const round = (dir, typed, more = {}) => roundOf(backlog.run, dir, { typed, ...more }, {});

const SETUP = { 'Code host': 'None', 'Risky areas': 'None', Tests: 'Yes' };
const EPIC = { Description: '', 'Catch-all': 'No', Initiative: 'None' };
const addEpic = async (dir, title) => (await roundOf(agile.run, dir, { typed: title, answers: { ...SETUP, ...EPIC } }, {})).epic;

/** Another project in the same database, with one epic. */
async function elsewhere(project) {
  const other = join(dirname(project), 'other');
  mkdirSync(other);
  return { other, epic: await addEpic(other, 'Not ours') };
}

test('a line with its type and epic is saved as typed at the bottom, and only what is missing or unusable is asked', async (t) => {
  const project = start(t);
  const line = `Reset "links"  expire --bug \\ $(too) early `;
  await addEpic(project, 'Exports');
  assert.match((await round(project, 'add --spike Look into CSV')).saved, /Saved Epic: 1, Exports \(the only open one\)/);
  const second = await addEpic(project, 'Logins');
  const { epic: foreign } = await elsewhere(project);

  const { asked, done, item } = await round(project, `add --epic ${second} --bug ${line}`);
  assert.deepEqual([asked, done, item], [{}, true, 2]);
  assert.deepEqual(rows('backlog').map((row) => [row.title, row.epic_id, row.order]), [['Look into CSV', 1, 1], [line, second, 2]]);

  assert.deepEqual(Object.keys((await round(project, 'add --bug Slow page')).asked), ['Epic']);
  assert.deepEqual(Object.keys((await round(project, 'add --epic 1 Slow page')).asked), ['Type']);
  const { Epic } = (await round(project, `add --bug --epic ${foreign} Slow page`)).asked;
  assert.match(Epic.reasons, new RegExp(`^"${foreign}" isn't the number of an open epic of this project[^]*- 1: Exports\n- ${second}: Logins$`));
  assert.equal(rows('backlog').length, 2);
});

test('with no epic the epic questions come with the item, after the setup questions in a new project, and both are saved together', async (t) => {
  const project = start(t);
  const typed = 'add --bug Reset links expire too early';
  assert.deepEqual(Object.keys((await round(project, typed)).asked), Object.keys(SETUP));
  const { asked } = await round(project, typed, { answers: SETUP });
  assert.deepEqual(Object.keys(asked), ['Title', 'Description', 'Catch-all', 'Initiative']);
  const half = { ...SETUP, ...EPIC, Title: 'Logins', 'Catch-all': 'Yes' };
  assert.deepEqual(Object.keys((await round(project, typed, { answers: half })).asked), ['Review date']);
  assert.deepEqual([rows('epic'), rows('backlog')], [[], []]);
  const { done } = await round(project, typed, { answers: { ...half, 'Review date': '2027-03-01' } });
  assert.equal(done, true);
  assert.deepEqual([rows('epic').map((row) => row.title), rows('backlog').map((row) => [row.title, row.epic_id])], [['Logins'], [['Reset links expire too early', 1]]]);
});
