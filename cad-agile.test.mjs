// Zero-dep tests for /cad-agile on the Cadence 7 database, one for each acceptance criterion.
// Run: node --test tests/cad-agile.test.mjs   (needs cargo)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'cadence-core', 'bin', 'cad-agile.mjs');

// built before HOME changes, because cargo keeps its downloads there
execFileSync('cargo', ['build', '--release', '--quiet'], { cwd: join(ROOT, 'database'), stdio: 'inherit' });

/** A new home folder, so a new database, and a project folder beside it. */
function start(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cad-agile-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  process.env.HOME = join(base, 'home');
  const project = join(base, 'project');
  execFileSync('mkdir', [process.env.HOME, project]);
  return project;
}

/** Run one call of the script as /cad-agile does. */
function call(dir, name, answers) {
  const run = spawnSync('node', [SCRIPT, name], { cwd: dir, encoding: 'utf8', input: JSON.stringify(answers) });
  return JSON.parse(run.stdout);
}

/** Every row of a table in the test's own database. */
function rows(table) {
  const database = new DatabaseSync(join(process.env.HOME, '.claude', 'cadence', 'cadence.db'), { readOnly: true });
  try { return database.prepare(`SELECT * FROM ${table}`).all(); } finally { database.close(); }
}

test('a catch-all epic with no review date, or one that does not exist, is refused and nothing is saved', (t) => {
  const project = start(t);
  const epic = { title: 'Small fixes', description: '', catch_all: true, initiative: { title: 'Upkeep', description: '' } };
  const none = call(project, 'add-epic', { ...epic, review_date: null });
  assert.equal(none.ok, false);
  assert.match(none.detail, /needs a review date/);
  const unreal = call(project, 'add-epic', { ...epic, review_date: '2027-02-30' });
  assert.equal(unreal.ok, false);
  assert.match(unreal.detail, /2027-02-30.* isn't a real date/);
  assert.deepEqual([rows('epic'), rows('initiative')], [[], []]);
});
