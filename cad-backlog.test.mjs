// Zero-dep tests for /cad-backlog on the Cadence 7 database, one for each acceptance criterion.
// Run: node --test tests/cad-backlog.test.mjs   (needs cargo)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { query, roundOf, rows, start } from './database.mjs';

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
  // the typed line is looked at before anything is asked, and that alone can't start the project
  assert.equal((await backlog.run('line', project, { typed })).needs, 'questions');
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

/** A project whose backlog holds these items, numbered from 1, all in its one epic. */
async function filled(t, ...titles) {
  const project = start(t);
  await addEpic(project, 'Exports');
  for (const title of titles) await round(project, `add --bug ${title}`);
  return project;
}

const refused = (typed, because) => (dir) => assert.rejects(round(dir, typed), ({ refusal }) => because.test(refusal.detail) && /no change was saved|Nothing was changed/.test(refusal.hint));

test('the list is printed top first without the window, and one line moves an item or says why it changes nothing', async (t) => {
  const project = await filled(t, 'One', 'Two', 'Three', 'Four');
  const { other, epic } = await elsewhere(project);
  const { item: foreign } = await round(other, `add --bug --epic ${epic} Not ours`);
  const print = async () => (await backlog.run('print', project, {})).text;
  assert.equal(await print(), '1  bug  One  1 Exports\n2  bug  Two  1 Exports\n3  bug  Three  1 Exports\n4  bug  Four  1 Exports');

  const order = async () => (await backlog.run('line', project, {})).items.map((item) => item.id);
  for (const [typed, place, after] of [['3 to top', 1, [3, 1, 2, 4]], ['3 to 3', 3, [1, 2, 3, 4]], ['4 before 2', 2, [1, 4, 2, 3]], ['1 after 2', 3, [4, 2, 1, 3]]]) {
    assert.match((await round(project, typed)).saved, new RegExp(`^Moved item ${typed[0]}, "\\w+", to place ${place}$`));
    assert.deepEqual(await order(), after, typed);
  }
  await refused(`${foreign} to top`, /isn't an open item of this project/)(project);
  await refused(`1 before ${foreign}`, /isn't an open item of this project/)(project);
  await refused('1 to 5', /no place 5/)(project);
  await refused('1 after 1', /itself/)(project);
  await refused('1 up a bit', /can't read "1 up a bit"/)(project);
  assert.deepEqual(await order(), [4, 2, 1, 3]);
});

test('drop shows the title and deletes only after a yes, and never an item with tasks', async (t) => {
  const project = await filled(t, 'Reset links expire too early', 'Slow page');
  const { asked } = await round(project, 'drop 1');
  assert.equal(asked.Drop.ask, 'Drop item 1, "Reset links expire too early"? This deletes it.');
  const left = () => rows('backlog').map((row) => row.id);
  await round(project, 'drop 1', { answers: { Drop: 'No' } });
  assert.deepEqual(left(), [1, 2]);
  await round(project, 'drop 1', { answers: { Drop: 'Yes' } });
  assert.deepEqual(left(), [2]);

  query("INSERT INTO task (backlog_id, state_id, \"order\", description) VALUES (2, 1, 1, 'Measure it')");
  for (const more of [{}, { answers: { Drop: 'Yes' } }]) {
    await assert.rejects(round(project, 'drop 2', more), ({ refusal }) => /"Slow page", has tasks/.test(refusal.detail));
  }
  assert.deepEqual(left(), [2]);
});

test('an edit saves its flags at once, and new text only after a yes to the two versions the user saw', async (t) => {
  const project = await filled(t, 'Reset links expire too early');
  const second = await addEpic(project, 'Logins');
  const item = () => rows('backlog')[0];
  assert.equal((await round(project, `edit 1 --spike --epic ${second}`)).done, true);
  assert.deepEqual([item().type_id, item().epic_id], [3, second]);
  assert.equal((await roundOf(agile.run, project, { typed: 'edit 1 --catch-all yes --review 2027-03-01' }, {})).done, true);
  assert.deepEqual([rows('epic')[0].catch_all, rows('epic')[0].review_date], [1, '2027-03-01']);

  query(`UPDATE backlog SET acceptance_criteria = '[{"text":"It lasts a day","met":true}]'`);
  const typed = 'edit 1 --bug say how long';
  const { write } = await round(project, typed);
  assert.deepEqual(write, { words: 'say how long', now: { title: 'Reset links expire too early', description: '', acceptance_criteria: ['It lasts a day'] } });
  const text = { description: 'After ten minutes.', acceptance_criteria: ['It lasts a day', 'The mail says so'] };
  const { asked, hash } = await round(project, typed, { text });
  for (const part of ['It lasts a day', 'After ten minutes.', 'The mail says so']) assert.ok(asked['Save this'].reasons.includes(part), part);

  const yes = { answers: { 'Save this': 'Yes' }, hash };
  assert.ok((await round(project, typed, { ...yes, text: { description: 'Something else' } })).asked['Save this']);
  query("UPDATE backlog SET description = 'From another session'");
  const again = await round(project, typed, { ...yes, text });
  assert.match(again.asked['Save this'].reasons, /From another session/);
  assert.equal(item().description, 'From another session');

  assert.equal((await round(project, typed, { ...yes, text, hash: again.hash })).done, true);
  assert.equal(item().description, 'After ten minutes.');
  assert.deepEqual(JSON.parse(item().acceptance_criteria), [{ text: 'It lasts a day', met: true }, { text: 'The mail says so', met: false }]);
});
