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
const { run } = await import(SCRIPT);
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

/** One round of the panel's call, with the lookups handed in and what it asks by question name too. */
async function round(dir, request = {}, lookups = LOOKUPS) {
  const answer = await run('panel', dir, request, async () => lookups);
  return { ...answer, asked: Object.fromEntries((answer.ask?.questions ?? []).map((q) => [q.name, q])) };
}
const asked = async (dir, lookups) => (await round(dir, {}, lookups)).asked;
const settings = (row = 0) => JSON.parse(rows('project')[row].settings);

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

  const { saved } = await round(project, { answers: Object.fromEntries(SETUP.map((name) => [name, first[name].choices[0]])) });
  for (const name of SETUP) assert.match(saved, new RegExp(`Saved ${name}: `));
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
  const some = await round(project);
  assert.deepEqual(some.missing.split('\n'), [
    "gemini can't review: the key was refused",
    "deepseek can't review: no key",
    "deepinfra can't review: it answered 503: down for repairs",
  ]);
  const none = await round(project, {}, { ...LOOKUPS, openai: REFUSED, deepinfra: NO_CONNECTION });
  assert.deepEqual(none.missing.split('\n').map((line) => line.split(': ')[1]), ['the key was refused', 'the key was refused', 'no key', 'no connection']);
  assert.equal(none.asked.Reviewers, undefined);
});

test('the models shown are the models saved, no keys saves Claude alone, and only failed lookups save nothing', async (t) => {
  const project = start(t);
  const { Reviewers } = await asked(project);
  assert.deepEqual(Reviewers.choices, ['openai - flagship big-2, balanced mid-1, cheap small-1', 'Claude alone']);
  await round(project, { answers: { Reviewers: Reviewers.choices[0] } });
  assert.deepEqual(settings(), {
    'review.reviewers': ['claude-subagent', 'openai'],
    'review.providers.openai.tiers.flagship': 'big-2',
    'review.providers.openai.tiers.balanced': 'mid-1',
    'review.providers.openai.tiers.cheap': 'small-1',
  });

  const keyless = start(t);
  const noKeys = Object.fromEntries(Object.keys(LOOKUPS).map((name) => [name, failed('no-key')]));
  assert.equal((await asked(keyless, noKeys)).Reviewers, undefined);
  await round(keyless, { answers: {} }, noKeys);
  assert.deepEqual(settings(), { 'review.reviewers': ['claude-subagent'] });

  const offline = start(t);
  process.env.OPENAI_API_KEY = 'not-a-real-key';
  t.after(() => delete process.env.OPENAI_API_KEY);
  const down = { ...LOOKUPS, openai: NO_CONNECTION };
  assert.equal((await asked(offline, down)).Reviewers, undefined);
  await round(offline, { answers: {} }, down);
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
  await round(known, { answers: {} });
  assert.equal(settings()['git.forge_provider'], 'github');
  assert.equal(settings()['git.forge_repo'], 'team/app');

  const unknown = start(t);
  repository(unknown, 'https://git.example.com/team/app.git');
  assert.ok((await asked(unknown))['Code host']);
  await round(unknown, { answers: { 'Code host': 'None' } });
  assert.equal(settings()['git.forge_provider'], 'none');
  assert.equal((await asked(unknown))['Code host'], undefined);
});

test('any of nine risky areas can be picked, or none, in the panel, in the question box and from printed questions', async (t) => {
  const project = start(t);
  const { choices, reasons, recommended } = (await asked(project))['Risky areas'];
  assert.equal(choices.length, 10);
  for (const choice of choices.slice(0, 9)) assert.match(choice, /^[a-z_]+ - .+/);
  assert.equal(choices[9], 'None');
  assert.equal(recommended, undefined);
  assert.match(reasons, /extra review.*uses tokens[^]*https:\/\/cwe\.mitre\.org\/top25\/$/);

  const { text } = await run('print', project, {}, async () => LOOKUPS);
  for (const part of [...choices, 'What is this epic called?', 'Is this epic part of an initiative?']) assert.ok(text.includes(part), part);

  const { calls } = await run('box', project, {}, async () => LOOKUPS);
  for (const { questions } of calls) {
    assert.ok(questions.length <= 4);
    for (const { header, options } of questions) assert.ok(header.length <= 12 && options.length >= 2 && options.length <= 4, header);
  }
  const parts = calls.map(({ questions }) => questions.filter((q) => q.header.startsWith('Risky'))).filter((some) => some.length);
  assert.equal(parts.length, 1);
  assert.deepEqual(new Set(parts[0].flatMap((q) => q.options.map((o) => o.label))), new Set(choices));

  const [first, second, third] = parts[0].map((q) => q.header);
  const picks = {
    panel: [choices[0], choices[8]].join('; '),
    box: { [first]: `${choices[0]}, ${choices[1]}`, [second]: choices[3], [third]: 'None' },
    none: { [first]: 'None', [second]: 'None', [third]: 'None' },
  };
  const saved = [];
  for (const [row, [name, answer]] of Object.entries(picks).entries()) {
    const dir = join(dirname(project), name);
    mkdirSync(dir);
    await round(dir, { answers: typeof answer === 'string' ? { 'Risky areas': answer } : answer });
    saved.push(settings(row)['review.triggers.risk_surface.surfaces']);
  }
  assert.deepEqual(saved, [['auth', 'memory'], ['auth', 'migrations', 'concurrency'], []]);
});

test('the call in agile.md keeps the title exactly as typed and never asks for it, and an initiative is offered once there is one', async (t) => {
  const project = start(t);
  const title = `"Exports" and 'imports' \\ \`touch ran\` $(touch ran) $HOME`;
  const workflow = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'agile.md'), 'utf8');
  const [, command, end] = /```\n(node [^\n]* box <<'(\w+)'\n)/.exec(workflow);
  const call = (answers) => {
    const run = spawnSync('bash', ['-c', `${command}${JSON.stringify({ title, answers })}\n${end}\n`], { cwd: project, encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT } });
    return JSON.parse(run.stdout);
  };
  const { calls, text } = call({ Description: '' });
  assert.deepEqual(calls.flatMap(({ questions }) => questions.map((q) => q.header)), ['Catch-all', 'Initiative']);
  assert.equal(text, '');
  assert.ok(!JSON.stringify(calls).includes('One you already have'));

  const { epic } = call({ Description: '', 'Catch-all': 'No (recommended)', Initiative: 'A new one', 'New title': 'Version 7', 'New purpose': 'The rewrite' });
  assert.equal(epic, 1);
  assert.deepEqual(rows('epic').map((row) => row.title), [title]);
  assert.equal(existsSync(join(project, 'ran')), false);
  const { Initiative } = (await round(project, { answers: { Description: '' } })).asked;
  assert.ok(Initiative.choices.includes('One you already have'));
});

test('a catch-all epic asks for its review date, one that does not exist is asked again with the reason, and nothing is saved', async (t) => {
  const project = start(t);
  const answers = { Description: '', 'Catch-all': 'Yes', Initiative: 'A new one', 'New title': 'Upkeep', 'New purpose': '' };
  const { asked: first } = await round(project, { title: 'Small fixes', answers });
  assert.deepEqual(Object.keys(first), ['Review date']);
  const { asked: again } = await round(project, { title: 'Small fixes', answers: { ...answers, 'Review date': '2027-02-30' } });
  assert.deepEqual(Object.keys(again), ['Review date']);
  assert.match(again['Review date'].reasons, /^"2027-02-30" isn't a real date/);
  assert.deepEqual([rows('epic'), rows('initiative')], [[], []]);
});
