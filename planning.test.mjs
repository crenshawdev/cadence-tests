import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, realpathSync, statSync, lstatSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stampEmpty, markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { projectNames } from '../cadence-core/bin/lib/config-merge.mjs';

export function isEntryFile(url = import.meta.url) {
  const argv1 = process.argv[1];
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  try {
    return pathToFileURL(realpathSync(argv1)).href === pathToFileURL(realpathSync(fileURLToPath(url))).href;
  } catch { return false; }
}

/** `node:test`'s `test` when run directly, a no-op when imported. */
const test = isEntryFile() ? nodeTest : () => {};

export const PLANNING = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'planning.mjs');
export const PLANNING_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'planning');

// Read the entry point and each command module for source checks.
export const seamSource = () => [PLANNING, ...readdirSync(PLANNING_DIR)
  .filter((f) => f.endsWith('.mjs')).sort().map((f) => join(PLANNING_DIR, f))]
  .map((f) => readFileSync(f, 'utf8')).join('\n');

// Give the project a roadmap for the old-path check.
export function ensureRoadmap(dir) {
  const file = join(dir, 'ROADMAP.md');
  if (existsSync(file)) return;
  let names = [];
  try { names = readdirSync(join(dir, 'phases')); } catch { /* no folders, an empty list is a closed roadmap */ }
  const legal = names.filter((n) => /^[1-9]\d*(?:\.[1-9]\d*)?$/.test(n)).sort((a, b) => Number(a) - Number(b));
  const lines = legal.map((n) => `- [ ] **Phase ${n}: Phase ${n}** - fixture`);
  writeFileSync(file, `# Roadmap: Fixture\n\n## Phases\n\n${lines.join('\n')}${lines.length ? '\n' : ''}`);
}

/** Stamp a planning directory with the empty state file, as if an earlier seam call had met it. */
export function stampState(dir) {
  const r = stampEmpty(dir);
  if (r.ok !== true) throw new Error(`stampState: ${r.reason} ${r.detail}`);
}

/** Give a planning directory the state file a phase project carries, its cycle open. */
export function phaseState(dir) {
  mkdirSync(join(dir, 'records'), { recursive: true });
  writeFileSync(join(dir, 'records', 'state.json'), `${JSON.stringify({ layout: 1, cycleOpen: true, cursor: null,
    phases: [{ n: 1, name: 'One', description: '', status: 'planned', plans: [] }], requirements: [] }, null, 2)}\n`);
}

/** Every path under `dir`, folders included, as path -> bytes ('dir' for a folder): both sides of a byte-identical check. */
export function treeOf(dir) {
  return Object.fromEntries(readdirSync(dir, { recursive: true }).map(String).sort()
    .map((p) => [p, statSync(join(dir, p)).isDirectory() ? 'dir' : readFileSync(join(dir, p), 'utf8')]));
}

export function scratch(prefix, t) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t?.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** The user's own config file the calls of a test read: the one `agileEnv` names, beside the planning folder. @param {string} dir the planning folder */
export const globalFileFor = (dir) => join(dirname(dir), 'no-global.json');

/**
 * Reads, and with `edit` changes, a project's own settings wherever they are: its section of the user's file while it
 * has one, else its old `.planning/config.json` while that is there, else a section made for it. `edit(settings)`
 * changes the object in place and what it holds then is written back. The settings are returned, as they are after.
 * @param {string} dir the planning folder @param {(settings: any) => void} [edit]
 */
export function projectSettings(dir, edit) {
  const old = join(dir, 'config.json');
  const file = globalFileFor(dir);
  const names = projectNames(dirname(dir));
  const top = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const sections = top.projects ?? {};
  const name = [names.repo, names.path].find((n) => n && Object.hasOwn(sections, n));
  if (name === undefined && existsSync(old)) {
    const settings = JSON.parse(readFileSync(old, 'utf8'));
    if (edit) {
      edit(settings);
      writeFileSync(old, `${JSON.stringify(settings, null, 2)}\n`);
    }
    return settings;
  }
  const settings = name === undefined ? {} : sections[name];
  if (edit) {
    edit(settings);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...top, projects: { ...sections, [name ?? names.repo ?? names.path]: settings } }, null, 2)}\n`);
  }
  return settings;
}

/**
 * Reads, and with `edit` changes, the top of the user's file a test's calls read, and leaves the project sections in it as they are.
 * @param {string} dir the planning folder @param {(top: any) => void} [edit]
 */
export function topSettings(dir, edit) {
  const file = globalFileFor(dir);
  const whole = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const { projects, ...top } = whole;
  if (edit) {
    edit(top);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(projects === undefined ? top : { ...top, projects }, null, 2)}\n`);
  }
  return top;
}

/**
 * A planning folder whose project has the setup answers an agile start asks for: its section of the user's file, and the
 * testing policy in its policy file. With `old`, the answers are in an old `.planning/config.json` instead, as a test
 * that is about converting it needs them.
 * @param {string} dir the planning folder, made when it isn't there @param {{old?: boolean}} [how]
 */
export function answerSetup(dir, { old = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const settings = {
    git: { forge_provider: 'github', forge_repo: 'octo/toolshed', release_branch_name: 'release/v5.0' },
    review: { reviewers: ['claude-subagent'], triggers: { risk_surface: { surfaces: ['auth', 'secrets'] } } },
  };
  if (old) {
    writeFileSync(join(dir, 'config.json'), `${JSON.stringify({ ...settings, testing: { scope: 'focused' } }, null, 2)}\n`);
    return dir;
  }
  projectSettings(dir, (s) => Object.assign(s, settings));
  const policy = join(dirname(dir), '.github', 'cadence', 'coverage-policy.json');
  mkdirSync(dirname(policy), { recursive: true });
  writeFileSync(policy, `${JSON.stringify({ scope: 'focused' }, null, 2)}\n`);
  return dir;
}

/** Names the open release's branch in the project's settings, as release-branch --version records it. @param {string} dir @param {string} name */
export function nameRelease(dir, name) {
  projectSettings(dir, (s) => { s.git = { ...s.git, release_branch_name: name }; });
}

// The agile.mjs test harness: the agile-* siblings import these rather than each carrying a copy.
export const AGILE_BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'agile.mjs');
export const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };
export const agileEnv = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO });

/** One agile.mjs call, answered as the JSON object it prints. */
export function agileCli(dir, ...args) {
  return JSON.parse(spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: agileEnv(dir) }).stdout);
}

/** Keeps the files a test writes beside its planning folder (payloads, the user-global config, the testing policy answerSetup writes) out of git's untracked list, as a real run's scratch folder is: the landing's suite refuses any other. */
export function ignoreScratch(dir) {
  const root = dirname(dir);
  const file = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim();
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, '/payload-*.json\n/no-global.json\n/.github/cadence/\n');
}

let payloadSeq = 0;
/** A JSON file for `--payload`, written beside the planning folder; its path. */
export function payloadFile(dir, body) {
  const file = join(dirname(dir), `payload-${payloadSeq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
}

/** Puts a project on the agile path, with its agile folder made. */
export function startAgile(dir) {
  mkdirSync(join(dir, 'agile'), { recursive: true });
  assert.equal(markAgile(dir).ok, true);
}

/** A scratch project with its setup answered, on the agile path; its planning folder. */
export function startedAgile(prefix, t) {
  const dir = answerSetup(join(scratch(prefix, t), '.planning'));
  startAgile(dir);
  return dir;
}

/** Epic E-01 with its rough items, by the script's own calls. No call takes an item's other fields, such as its requirements, so those go straight into backlog.json. */
export function addEpicWithItems(dir, { name, outcome, items }) {
  const add = (kind, body) => { const got = agileCli(dir, kind, 'add', '--payload', payloadFile(dir, body)); assert.equal(got.ok, true, JSON.stringify(got)); };
  add('epic', { id: 'E-01', name, outcome });
  for (const item of items) add('backlog', { name: item.name, epic: 'E-01', done_when: item.done_when });
  const file = join(dir, 'agile', 'backlog.json');
  const backlog = JSON.parse(readFileSync(file, 'utf8'));
  backlog.items.forEach((item, i) => Object.assign(item, items[i]));
  writeFileSync(file, `${JSON.stringify(backlog, null, 2)}\n`);
}

/** Every path under `root` with its bytes, a link as its target; null when there's nothing there. */
export function fileTree(root, rel = '') {
  if (!lstatSync(root, { throwIfNoEntry: false })) return null;
  const out = {};
  for (const name of readdirSync(join(root, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    const st = lstatSync(join(root, p));
    if (st.isSymbolicLink()) out[p] = `-> ${readlinkSync(join(root, p))}`;
    else if (st.isDirectory()) Object.assign(out, { [`${p}/`]: '' }, fileTree(root, p));
    else out[p] = readFileSync(join(root, p), 'utf8');
  }
  return out;
}

// Write the same sprint and story records read by lease, trace and risk checks.
export function writeSprint(dir, stories = [{}], number = 1) {
  mkdirSync(join(dir, 'agile', 'sprints', String(number)), { recursive: true });
  mkdirSync(join(dir, 'agile', 'stories'), { recursive: true });
  assert.equal(markAgile(dir).ok, true);
  const sprint = 'agile/sprints/' + number + '/sprint.json';
  const ids = stories.map((entry, i) => entry.id ?? 'ST-' + (i + 1));
  writeFileSync(join(dir, sprint), JSON.stringify({
    number, epic: '', status: 'building', review: '', stories: ids, branch: '', done_when: [],
  }));
  for (const [i, entry] of stories.entries()) {
    writeFileSync(join(dir, 'agile', 'stories', ids[i] + '.json'), JSON.stringify({
      id: ids[i], delivers: 'Build the feature', acceptance: ['It works'], files: ['src.js'],
      builds_on: [], epic: '', size: 'S', plan: '', result: '', status: 'in-progress', range: [], ...entry,
    }));
  }
  return sprint;
}

// Build a planning folder for CLI and project gate tests.
export function makeTree(spec, t) {
  const dir = join(scratch('cad-planning-', t), '.planning');
  mkdirSync(dir, { recursive: true });

  if (spec.roadmap) {
    const lines = spec.roadmap.map((p) =>
      `- [${p.checked ? 'x' : ' '}] **Phase ${p.n}: ${p.name}** - ${p.desc || 'desc'}`);
    const details = spec.roadmap.map((p) =>
      `### Phase ${p.n}: ${p.name}\n**Goal:** goal ${p.n}\n**Depends on:** ${p.n === 1 ? 'Nothing' : `Phase ${p.n - 1}`}\n`);
    writeFileSync(join(dir, 'ROADMAP.md'),
      `# Roadmap: Fixture\n\n## Overview\n\nx\n\n## Phases\n\n${lines.join('\n')}\n\n## Phase Details\n\n${details.join('\n')}`);
  }

  for (const [n, ph] of Object.entries(spec.phases || {})) {
    const pdir = join(dir, 'phases', n);
    mkdirSync(pdir, { recursive: true });
    const plans = ph.plan === true ? ['PLAN.md'] : (ph.plan || []);
    for (const f of plans) writeFileSync(join(pdir, f), '# Plan\n');
  }

  if (spec.config) writeFileSync(join(dir, 'config.json'), JSON.stringify(spec.config));
  return dir;
}

export function run(args, dir, stdin, env) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, ...args, '--dir', dir],
      { encoding: 'utf8',
        ...(stdin !== undefined ? { input: stdin } : {}),
        ...(env ? { env: { ...process.env, ...env } } : {}) });
  } catch (e) {
    stdout = e.stdout; code = e.status;
  }
  return { ...JSON.parse(stdout), _exit: code };
}

export const today = () => new Date().toISOString().slice(0, 10);

const BLANK_DIRS = [
  { name: '--dir with nothing after it', args: ['--dir'] },
  { name: 'an empty --dir ""', args: ['--dir', ''] },
  { name: 'a whitespace-only --dir', args: ['--dir', '   '] },
  { name: 'a flag-shaped --dir value', args: ['--dir', '--events'] },
];

for (const row of BLANK_DIRS) {
  test(`trace render: ${row.name} is bad-args naming the flag, and stderr stays empty`, () => {
    const r = spawnSync('node', [PLANNING, 'trace', 'render', ...row.args], { encoding: 'utf8' });
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, false, r.stdout);
    assert.equal(body.reason, 'bad-args', r.stdout);
    assert.match(body.detail, /--dir/);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, '', `stderr: ${r.stderr}`);
  });
}

test('trace render: an absent --dir still defaults to ./.planning', (t) => {
  const dir = makeTree({}, t);
  const r = spawnSync('node', [PLANNING, 'trace', 'render'], { encoding: 'utf8', cwd: dirname(dir) });
  const trace = JSON.parse(r.stdout);
  assert.equal(trace.ok, true);
  assert.deepEqual(trace.outcomes, []);
  assert.equal(trace.file, join('.planning', 'records', 'trace.jsonl'));
  assert.equal(r.status, 0);
});

test('a folder with no project in it gets the empty stamp, so the run record can append', (t) => {
  const dir = makeTree({}, t);
  assert.equal(run(['trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'abc1234'], dir).written, true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'records', 'state.json'), 'utf8')).layout, 1);
});

for (const [name, spec] of [
  ['with its state file', { stamp: true }],
  ['with no state file', {}],
  ['whose state file is damaged', { text: '{not json' }],
]) {
  test(`a phase project ${name} is sent to /cad-agile and left as it was`, (t) => {
    const dir = makeTree({ roadmap: [{ n: 1, name: 'One' }], phases: { 1: { plan: true } } }, t);
    if (spec.stamp) phaseState(dir);
    if (spec.text) { mkdirSync(join(dir, 'records')); writeFileSync(join(dir, 'records', 'state.json'), spec.text); }
    const before = treeOf(dir);
    const r = run(['trace', 'render'], dir);
    assert.equal(r.reason, 'old-path', JSON.stringify(r));
    assert.match(r.hint, /\/cad-agile/);
    assert.deepEqual(treeOf(dir), before);
  });
}

test('a capture goes to Cadence\'s own queue, so it runs in a phase project too', (t) => {
  const dir = makeTree({ roadmap: [{ n: 1, name: 'One' }] }, t);
  const queue = join(dirname(dir), 'queue', 'CAPTURE.md');
  assert.equal(run(['capture', '--kind', 'note', '--text', 'a thing', '--file', queue], dir).ok, true);
  assert.match(readFileSync(queue, 'utf8'), /a thing/);
  assert.equal(run(['capture', '--kind', 'note', '--text', 'a thing'], dir).reason, 'bad-args');
});

test('setup can scan surfaces and commands before moving a phase project', (t) => {
  const dir = makeTree({ roadmap: [{ n: 1, name: 'One' }] }, t);
  const before = treeOf(dir);
  for (const cmd of ['detect-surfaces', 'detect-commands']) {
    assert.equal(run([cmd, '--root', dirname(dir)], dir).ok, true);
  }
  assert.deepEqual(treeOf(dir), before);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ testing: { scope: 'focused' } }));
  assert.equal(run(['test-policy', 'render', '--root', dirname(dir)], dir).ok, true);
  assert.equal(run(['test-policy', 'check', '--root', dirname(dir)], dir).reason, 'old-path');
});

test('an agile folder whose marker is gone is refused, never stamped as an empty project', (t) => {
  const dir = makeTree({}, t);
  mkdirSync(join(dir, 'agile'));
  assert.equal(run(['trace', 'render'], dir).reason, 'agile-path');
  assert.equal(existsSync(join(dir, 'records')), false);
});

test('a newer layout and a state file that does not parse are refused by name', (t) => {
  for (const [text, hint] of [['{"layout":9}', /update the plugin/], ['{', /put the state file back/]]) {
    const dir = makeTree({}, t);
    mkdirSync(join(dir, 'records'));
    writeFileSync(join(dir, 'records', 'state.json'), text);
    const r = run(['trace', 'render'], dir);
    assert.equal(r.reason, 'invalid-state');
    assert.match(r.hint, hint);
  }
});

test('--phase takes 0 for a task and nothing else', (t) => {
  const dir = makeTree({}, t);
  for (const n of ['1', '2.1', '00']) {
    const r = run(['trace', 'append', '--phase', n, '--family', 'lifecycle', '--event', 'phase_start'], dir);
    assert.equal(r.reason, 'bad-args', n);
  }
});
