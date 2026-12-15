// Zero-dep tests for sprint-planning.md: the order of its steps, nothing written before the pick, the pick checked before it is written, and the end state of the calls it names.
// Run: node --test tests/agile-sprint-planning.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { WHO, answerSetup, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PLANNING = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'sprint-planning.md'), 'utf8');

/** One of the workflow's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(PLANNING);
  assert.ok(m, `sprint-planning.md has no step ${name}`);
  return m[1];
};
const flat = (s) => s.replace(/\s+/g, ' ');
const LIST = 'agile.mjs" sprint ready\n';
const CHECK = 'agile.mjs" sprint ready --set';
const ADD = 'agile.mjs" sprint add --payload';

test('every agile.mjs call it names is the listing, its set check or sprint add, and no later step or backlog write is named', () => {
  const calls = PLANNING.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.equal(calls.length, 4, 'the workflow names the listing, the check twice and sprint add');
  for (const line of calls) assert.match(line, /agile\.mjs" (sprint ready|sprint add --payload)/, line.trim());
  assert.doesNotMatch(PLANNING, /sprint branch|sprint move|add-story|story move|backlog (add|cut|move)|story (add|edit|split)/);
});

test('the listing is the first call, the suggestion is checked before the ask, the ask comes before the check of the pick, and that comes before sprint add', () => {
  const list = PLANNING.indexOf(LIST);
  const suggest = PLANNING.indexOf(CHECK);
  const ask = PLANNING.indexOf('- header: "Sprint"');
  const pick = PLANNING.indexOf(CHECK, ask);
  const add = PLANNING.indexOf(ADD);
  assert.ok(list > 0 && list < suggest && suggest < ask && ask < pick && pick < add, `order: ${[list, suggest, ask, pick, add]}`);
  assert.doesNotMatch(PLANNING.slice(0, ask), /sprint add|git add|git commit|--payload/, 'a write is named ahead of the ask');
});

test('a pick of zero stories ends with nothing written, and step 6\'s check, not the ask, refuses an ID the listing doesn\'t hold', () => {
  const ask = flat(step('ask'));
  assert.match(ask, /A pick of zero stories ends the run with nothing written\. Step 6's check refuses any picked ID the listing doesn't hold, a held story included/);
  assert.doesNotMatch(ask, /The free pick takes only IDs the listing holds/);
});

test('the write step checks the pick before sprint add, prints detail and hint and ends on ok:false, and takes the epic from that answer', () => {
  const write = flat(step('write'));
  assert.ok(write.indexOf('sprint ready --set') < write.indexOf('sprint add --payload'));
  assert.match(write, /Check the pick first, whichever option the user took/);
  assert.match(write, /On `ok:false`, print `detail` and `hint`, one line each, and end with nothing written\. On `ok:true`, the epic is the one this answer names, empty when every picked story is standalone, and never the suggestion's epic/);
  assert.match(write, /On `ok:false`, print `detail` and `hint`, one line each, and end: that call wrote nothing/);
});

test('nothing is shown as suggested until a set passes, the suggested stories are marked with their reason, and a set\'s size is its count of S and M stories', () => {
  const suggest = flat(step('suggest'));
  assert.match(suggest, /Nothing is shown as suggested until a set passes the check/);
  assert.match(suggest, /mark the suggested stories in the listing and give the reason/);
  assert.match(flat(step('size')), /A set's size is its count of S and M stories/);
});

test('the show step names what each story shows: ID, what it delivers, size, epic or standalone, builds-on and its dependency problem', () => {
  const show = flat(step('show'));
  for (const part of ['its ID', 'what it delivers', 'its size', 'its epic or that it is standalone', 'the stories it builds on', 'its dependency problem']) {
    assert.ok(show.includes(part), `the show step doesn't name ${part}`);
  }
});

test('the commit step reads planning.commit_docs and is skipped when it is false, stages the backlog and the whole sprints folder by path, carries docs: plan sprint and names the guard', () => {
  const commit = flat(step('commit'));
  assert.match(commit, /Read `planning\.commit_docs`: ```[^`]*config\.mjs" get planning\.commit_docs ```/);
  assert.match(commit, /Unless `planning\.commit_docs` is false, stage and commit `\.planning\/agile\/backlog\.json` and `\.planning\/agile\/sprints\/`, by path, which also takes a closed sprint record an earlier stopped run left uncommitted/);
  assert.match(commit, /git add -- \.planning\/agile\/backlog\.json \.planning\/agile\/sprints\/ git commit/);
  assert.match(commit, /git commit -m "docs: plan sprint N" -- \.planning\/agile\/backlog\.json \.planning\/agile\/sprints\/ /);
  assert.doesNotMatch(commit, /sprints\/N\//);
  assert.match(commit, /git-guard\.md` rail 1/);
});

test('it ends at a planned sprint: the report names the build as next and starts no other step, and no size is given in hours or days', () => {
  assert.match(flat(step('report')), /that the build is the next step[^]*starts no other step/);
  assert.doesNotMatch(PLANNING, /\b(hours?|days?)\b/i);
});

const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO });
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) }).stdout);
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};
/** Every path under the agile folder with its bytes. @param {string} root @param {string} [rel] */
function tree(root, rel = '') {
  /** @type {Record<string, string>} */
  const out = {};
  for (const name of readdirSync(join(root, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(root, p)).isDirectory()) Object.assign(out, { [`${p}/`]: '' }, tree(root, p));
    else out[p] = readFileSync(join(root, p), 'utf8');
  }
  return out;
}

test('the calls the workflow names, run in its order on the release branch, plan a free pick as sprint 1 and commit only the backlog and the sprint folder', (t) => {
  const dir = answerSetup(join(scratch('cad-sprint-planning-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: ENV(dir) }).trim();
  git('init', '-q', '-b', 'release/v5.0');
  git('config', '--local', 'user.name', 'A');
  git('config', '--local', 'user.email', 'a@b.c');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(cli(dir, 'start').ok, true);
  for (const id of ['E-01', 'E-02']) assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id, name: id, outcome: 'o' })).ok, true);
  const made = (epic, size) => {
    const add = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: `${epic || 'standalone'} ${size}`, acceptance: ['it works'], files: ['f.mjs'], builds_on: [], epic, size }));
    assert.equal(add.ok, true, JSON.stringify(add));
    assert.equal(cli(dir, 'story', 'move', '--id', add.record.id, '--to', 'ready').ok, true);
    return add.record.id;
  };
  const [a1, a2, b1, b2, solo] = [made('E-01', 'S'), made('E-01', 'M'), made('E-02', 'S'), made('E-02', 'M'), made('', 'S')];
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', 'docs: stories');
  const before = tree(agileDir(dir));

  // the listing, then the check of the suggested set: a pick of zero stories writes nothing
  const listed = cli(dir, 'sprint', 'ready');
  assert.deepEqual(listed.stories.map((s) => s.id), [a1, a2, b1, b2, solo]);
  const suggested = cli(dir, 'sprint', 'ready', '--set', [a1, a2, solo].join(','));
  assert.deepEqual([suggested.ok, suggested.epic], [true, 'E-01']);
  assert.deepEqual(tree(agileDir(dir)), before);

  // a free pick that isn't the suggestion: the other epic's stories and the standalone one
  const pick = [b1, b2, solo];
  const checked = cli(dir, 'sprint', 'ready', '--set', pick.join(','));
  assert.deepEqual([checked.ok, checked.epic], [true, 'E-02']);
  const sprint = cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: pick }));
  assert.deepEqual([sprint.ok, sprint.record.number, sprint.record.status, sprint.record.epic], [true, 1, 'planned', 'E-02']);
  const order = cli(dir, 'backlog', 'show').record.map((e) => e.id);
  assert.deepEqual(order, [a1, a2]);

  // the commit step's two commands
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
  assert.equal(git('log', '-1', '--format=%s'), 'docs: plan sprint 1');
  const files = git('show', '--name-only', '--format=', 'HEAD').split('\n');
  assert.ok(files.every((f) => f === '.planning/agile/backlog.json' || f.startsWith('.planning/agile/sprints/1/')), files.join(', '));
  assert.ok(files.includes('.planning/agile/backlog.json'));
  assert.equal(git('branch', '--list', '--format=%(refname:short)'), 'release/v5.0');
  for (const id of pick) assert.equal(cli(dir, 'story', 'show', '--id', id).record.status, 'ready');
});
