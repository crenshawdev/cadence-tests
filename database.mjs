// What the tests of the Cadence 7 commands share: the built database program, an empty home for each test, and a look in its tables.
// Import it before the command's program, because that reads where the settings are when it loads.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// built before HOME changes, because cargo keeps its downloads there
execFileSync('cargo', ['build', '--release', '--quiet'], { cwd: join(ROOT, 'database'), stdio: 'inherit' });

// no settings, keys or git identity of this machine's, and no lookup that could reach the network
for (const name of ['XDG_CONFIG_HOME', 'EMAIL', ...Object.keys(process.env).filter((key) => /^GIT_|_API_KEY$/.test(key))]) delete process.env[name];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', CADENCE_GLOBAL_CONFIG: join(tmpdir(), 'cad-agile-no-settings.json') });

/** A new home folder, so a new database, and a project folder beside it. */
export function start(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cad-agile-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  process.env.HOME = join(base, 'home');
  const project = join(base, 'project');
  for (const folder of [process.env.HOME, project]) mkdirSync(folder);
  return project;
}

/** Run one statement on the test's own database. */
export function query(statement) {
  const database = new DatabaseSync(join(process.env.HOME, '.claude', 'cadence', 'cadence.db'));
  try { return database.prepare(statement).all(); } finally { database.close(); }
}

/** Every row of a table in the test's own database. */
export const rows = (table) => query(`SELECT * FROM ${table}`);

/** One round of a command's panel call, with the lookups handed in and what it asks by question name too. */
export async function roundOf(run, dir, request, lookups) {
  const answer = await run('panel', dir, request, async () => lookups);
  return { ...answer, asked: Object.fromEntries((answer.ask?.questions ?? []).map((q) => [q.name, q])) };
}
