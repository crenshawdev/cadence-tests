// Zero-dep tests for /cad-agile on the Cadence 7 database, one for each acceptance criterion.
// Run: node --test tests/cad-agile.test.mjs   (needs cargo)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'cadence-core', 'bin', 'cad-agile.mjs');

// built before HOME changes, because cargo keeps its downloads there
execFileSync('cargo', ['build', '--release', '--quiet'], { cwd: join(ROOT, 'database'), stdio: 'inherit' });

// no settings, keys or git identity of this machine's, and no lookup that could reach the network
for (const name of ['XDG_CONFIG_HOME', 'EMAIL', ...Object.keys(process.env).filter((key) => /^GIT_|_API_KEY$/.test(key))]) delete process.env[name];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', CADENCE_GLOBAL_CONFIG: join(tmpdir(), 'cad-agile-no-settings.json') });
const { look } = await import(SCRIPT);
const { bodyExcerpt } = await import('../cadence-core/bin/review-provider.mjs');

/** A new home folder, so a new database, and a project folder beside it. */
function start(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cad-agile-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  process.env.HOME = join(base, 'home');
  const project = join(base, 'project');
  for (const folder of [process.env.HOME, project]) mkdirSync(folder);
  return project;
}

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });

/** A repository in the folder, with an address when one is given. */
function repository(dir, address) {
  git(dir, 'init', '-q');
  if (address) git(dir, 'remote', 'add', 'origin', address);
}

const model = (id, tier, high_effort = false) => ({ id, tier, high_effort });
const ANSWERED = { ok: true, models: [model('small-1', 'cheap'), model('big-1', 'flagship'), model('big-2', 'flagship', true), model('big-3', 'flagship', true), model('mid-1', 'balanced'), model('mid-2', 'balanced')] };
const failed = (reason, detail = null) => ({ ok: false, reason, detail });
const NO_CONNECTION = failed('transport', 'getaddrinfo ENOTFOUND');
const REFUSED = failed('http', { status: 401, body: '{"error":"bad key"}' });
const GEMINI_REFUSED = failed('http', { status: 400, body: bodyExcerpt(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT',
  details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }] } }, null, 2)) });
const LOOKUPS = { openai: ANSWERED, gemini: GEMINI_REFUSED, deepseek: failed('no-key'), deepinfra: failed('http', { status: 503, body: 'down for repairs' }) };

/** What a first look asks, by question name, with the lookups handed in. */
async function asked(dir, lookups = LOOKUPS) {
  const { ask } = await look(dir, async () => lookups);
  return Object.fromEntries((ask?.questions ?? []).map((q) => [q.name, q]));
}
const settings = (row = 0) => JSON.parse(rows('project')[row].settings);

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

const SETUP = ['Reviewers', 'Code host', 'Risky areas', 'Tests'];

test('the first look asks the setup questions, and answered ones are never asked again below the project or in another clone', async (t) => {
  const project = start(t);
  const address = 'https://git.example.com/team/app.git';
  repository(project, address);
  const first = await asked(project);
  for (const name of SETUP) assert.ok(first[name], `${name} wasn't asked`);
  for (const name of ['Reviewers', 'Code host', 'Tests']) assert.ok(first[name].reasons && first[name].downside, name);
  assert.deepEqual(first.Reviewers.recommended, [first.Reviewers.choices[0]]);

  const saved = call(project, 'save-setup', Object.fromEntries(SETUP.map((name) => [name, first[name].choices[0]])));
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const below = join(project, 'src', 'deep');
  mkdirSync(below, { recursive: true });
  const clone = join(dirname(project), 'clone');
  mkdirSync(clone);
  repository(clone, address);
  for (const dir of [below, clone]) {
    const again = await asked(dir);
    assert.deepEqual(SETUP.filter((name) => again[name]), [], dir);
  }
});

test('every reviewer that could not be looked up is named with its reason, also when none is left to ask about', async (t) => {
  const project = start(t);
  const some = await look(project, async () => LOOKUPS);
  assert.deepEqual(some.failures, [
    { reviewer: 'gemini', why: 'the key was refused' },
    { reviewer: 'deepseek', why: 'no key' },
    { reviewer: 'deepinfra', why: 'it answered 503: down for repairs' },
  ]);
  const none = await look(project, async () => ({ ...LOOKUPS, openai: REFUSED, deepinfra: NO_CONNECTION }));
  assert.deepEqual(none.failures.map((f) => f.why), ['the key was refused', 'the key was refused', 'no key', 'no connection']);
  assert.ok(!none.ask.questions.some((q) => q.name === 'Reviewers'));
});

test('the models shown are the models saved, no keys saves Claude alone, and only failed lookups save nothing', async (t) => {
  const project = start(t);
  const { Reviewers } = await asked(project);
  assert.deepEqual(Reviewers.choices, ['openai - flagship big-2, balanced mid-1, cheap small-1', 'Claude alone']);
  call(project, 'save-setup', { Reviewers: Reviewers.choices[0] });
  assert.deepEqual(settings(), {
    'review.reviewers': ['claude-subagent', 'openai'],
    'review.providers.openai.tiers.flagship': 'big-2',
    'review.providers.openai.tiers.balanced': 'mid-1',
    'review.providers.openai.tiers.cheap': 'small-1',
  });

  const keyless = start(t);
  assert.equal((await asked(keyless, Object.fromEntries(Object.keys(LOOKUPS).map((name) => [name, failed('no-key')])))).Reviewers, undefined);
  call(keyless, 'save-setup', {});
  assert.deepEqual(settings(), { 'review.reviewers': ['claude-subagent'] });

  const offline = start(t);
  process.env.OPENAI_API_KEY = 'not-a-real-key';
  t.after(() => delete process.env.OPENAI_API_KEY);
  assert.equal((await asked(offline, { ...LOOKUPS, openai: NO_CONNECTION })).Reviewers, undefined);
  call(offline, 'save-setup', {});
  assert.deepEqual(settings(), {});
  assert.ok((await asked(offline)).Reviewers);
});

test('git says why it cannot name who commits, and without a repository there is no such question', async (t) => {
  const project = start(t);
  repository(project);
  git(project, 'config', 'user.useConfigOnly', 'true');
  const inside = await asked(project);
  for (const name of ['Git name', 'Git email']) assert.match(inside[name].reasons, /fatal: no (name|email) was given/);

  const plain = await asked(start(t));
  assert.deepEqual([plain['Git name'], plain['Git email']], [undefined, undefined]);
});

test('a GitHub address is saved with no question, any other is asked about, and None is an answer', async (t) => {
  const known = start(t);
  repository(known, 'git@github.com:team/app.git');
  assert.equal((await asked(known))['Code host'], undefined);
  call(known, 'save-setup', {});
  assert.equal(settings()['git.forge_provider'], 'github');
  assert.equal(settings()['git.forge_repo'], 'team/app');

  const unknown = start(t);
  repository(unknown, 'https://git.example.com/team/app.git');
  assert.ok((await asked(unknown))['Code host']);
  call(unknown, 'save-setup', { 'Code host': 'None' });
  assert.equal(settings()['git.forge_provider'], 'none');
  assert.equal((await asked(unknown))['Code host'], undefined);
});

test('any of nine risky areas can be picked, or none, and nothing is recommended', async (t) => {
  const project = start(t);
  const areas = (await asked(project))['Risky areas'];
  assert.equal(areas.choices.length, 10);
  for (const choice of areas.choices.slice(0, 9)) assert.match(choice, /^[a-z_]+ - .+/);
  assert.equal(areas.choices[9], 'None');
  assert.equal(areas.recommended, undefined);
  assert.match(areas.reasons, /extra review.*uses tokens[^]*https:\/\/cwe\.mitre\.org\/top25\/$/);

  call(project, 'save-setup', { 'Risky areas': [areas.choices[0], areas.choices[8]].join('; ') });
  const other = join(dirname(project), 'other');
  mkdirSync(other);
  call(other, 'save-setup', { 'Risky areas': 'None' });
  assert.deepEqual([0, 1].map((row) => settings(row)['review.triggers.risk_surface.surfaces']), [['auth', 'memory'], []]);
});

test('the save command in agile.md keeps the title exactly as typed, and the new initiative is offered next time', async (t) => {
  const project = start(t);
  const title = `"Exports" and 'imports' \\ \`touch ran\` $(touch ran) $HOME`;
  const workflow = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'agile.md'), 'utf8');
  const [, command, end] = /```\n(node [^\n]* add-epic <<'(\w+)'\n)/.exec(workflow);
  const epic = { title, description: '', catch_all: false, review_date: null, initiative: { title: 'Version 7', description: 'The rewrite' } };
  const run = spawnSync('bash', ['-c', `${command}${JSON.stringify(epic)}\n${end}\n`], { cwd: project, encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT } });
  assert.equal(JSON.parse(run.stdout).ok, true, run.stdout);
  assert.deepEqual(rows('epic').map((row) => row.title), [title]);
  assert.equal(existsSync(join(project, 'ran')), false);
  const { initiatives } = await look(project, async () => LOOKUPS);
  assert.deepEqual(initiatives, [{ id: 1, title: 'Version 7' }]);
});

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
