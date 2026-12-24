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

test('planning checks the suggestion, asks, then checks a free pick before adding the sprint', () => {
  const calls = [...PLANNING.matchAll(/agile\.mjs"? ([^`\n]+)/g)].map(m => m[1]);
  assert.deepEqual(calls, ['sprint ready', 'sprint ready --set <story IDs, comma separated>',
    'story unhold --id <story>', 'sprint add --payload <file>']);
  assert.match(PLANNING, /sprint ready\n[^]*sprint ready --set[^]*header: "Sprint"[^]*Test a free pick[^]*same call[^]*sprint add --payload/);
  assert.doesNotMatch(PLANNING.slice(0, PLANNING.indexOf('header:')), /sprint add|git add|git commit|--payload/);
  assert.doesNotMatch(PLANNING, /sprint branch|sprint move|add-story|story move|backlog (add|cut|move)|story (add|edit|split)|build\.md|\b(hours?|days?)\b/i);
});

test('invalid picks are retried and empty picks write nothing', () => {
  assert.match(step('list'), /no story[^.]*end/);
  assert.match(flat(step('suggest')), /ok:false[^.]*test again[^]*no set passes[^]*nothing written/);
  assert.match(flat(step('ask')), /ok:false[^.]*ask again[^]*picks none[^.]*nothing written/);
  assert.match(flat(step('write')), /`epic` the test answered[^]*backlog order[^]*sprint add[^]*ok:false[^]*hint[^]*end/);
});

test('the planned sprint and backlog commit together under the branch guard', () => {
  const write = flat(step('write'));
  assert.match(write, /planning\.commit_docs` is false[^]*git-guard\.md[^]*config\.mjs" get planning\.commit_docs/);
  const paths = '.planning/agile/backlog.json .planning/agile/sprints/';
  assert.ok(write.includes(`git add -- ${paths} git commit -m "docs: plan sprint <N>" -- ${paths}`));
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
