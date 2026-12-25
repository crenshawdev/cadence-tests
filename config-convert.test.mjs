// Zero-dep tests for lib/config-convert.mjs: the first Cadence command in a project moves its old .planning/config.json
// into the project's section of the user's one file. Everything runs through the real commands on scratch projects, each
// with a user's file of its own; none of it works on this repository's own settings.
// Run: node --test tests/config-convert.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { planConversion } from '../cadence-core/bin/lib/config-convert.mjs';
import { startAgile, writeSprint } from './planning.test.mjs';
import { fill } from '../cadence-core/bin/planning/testing-policy.mjs';
import { localGitEnv } from '../cadence-core/bin/lib/publish-authorization.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const SCHEMA = JSON.parse(readFileSync(join(BIN, '..', 'config.schema.json'), 'utf8')).keys;
const KEYS = Object.keys(SCHEMA);
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cad-convert-')));
after(() => rmSync(tmp, { recursive: true, force: true }));

const HERMETIC = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };
const POLICY = join('.github', 'cadence', 'coverage-policy.json');
const MOVED = /^Moved this project's settings/;
let seq = 0;

/** What a call leaves for `converting` to move: stays as it is, since the first command would move it. */
const NOT_NOW = { CADENCE_CONVERT: 'off' };

/** A scratch project: a git repository on main, `origin` when given, and its old settings file when `settings` is. `g` is its own user's file. */
function project(t, { settings, raw, origin, top, git = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmp, `p${++seq}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (git) {
    execFileSync('git', ['init', '-q', '-b', 'main', root], { env: { ...localGitEnv(), ...HERMETIC } });
    if (origin) execFileSync('git', ['-C', root, 'remote', 'add', 'origin', origin], { env: { ...localGitEnv(), ...HERMETIC } });
  }
  mkdirSync(join(root, '.planning'));
  const file = join(root, '.planning', 'config.json');
  if (raw !== undefined) writeFileSync(file, raw);
  else if (settings !== undefined) writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  const g = join(tmp, `g${seq}.json`);
  if (top !== undefined) writeFileSync(g, `${JSON.stringify(top, null, 2)}\n`);
  return { root, planning: join(root, '.planning'), file, g, policy: join(root, POLICY) };
}

const envOf = (g, extra = {}) => ({ ...localGitEnv(), ...HERMETIC, CADENCE_GLOBAL_CONFIG: g, ...extra });
/** One script call, answered as the JSON line it prints. */
function call(p, script, args, extra = {}, cwd = p.root) {
  const r = spawnSync('node', [join(BIN, script), ...args], { cwd, encoding: 'utf8', env: envOf(p.g, extra) });
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}
const get = (p, keys, extra) => call(p, 'config.mjs', ['get', ...keys], extra);
const bytes = (file) => (existsSync(file) ? readFileSync(file) : null);
/** Every file a conversion touches, as bytes or null, and the planning folder's listing. */
const state = (p) => ({ old: bytes(p.file), bak: bytes(`${p.file}.bak`), global: bytes(p.g), policy: bytes(p.policy), listing: readdirSync(p.planning).sort() });
const sectionsOf = (p) => JSON.parse(readFileSync(p.g, 'utf8')).projects ?? {};
const gitIn = (p, ...args) => execFileSync('git', ['-C', p.root, ...args], { encoding: 'utf8', env: { ...localGitEnv(), ...HERMETIC } }).trim();

/** The first command's reading of every schema key in a project. */
const valuesOf = (p, extra) => get(p, KEYS, extra).values;

test('a project file with equal, different, default, null, retired, unknown and testing settings answers every key the same once moved', (t) => {
  const old = {
    workflow: { max_plan_tasks: 5, config_menu: true, bogus: 1 },
    parallelization: { max_concurrent_agents: 3 },
    git: { base_branch: null, create_tag: true, release_branch_name: 'release/v7.0' },
    review: { reviewers: ['claude-subagent'], consult: { tier: 'cheap' } },
    risk: { override: { auth: 'x' } },
    stakes: { plan: 'high' },
    testing: { scope: 'focused', coverage: { lines: 70 } },
  };
  const top = { workflow: { max_plan_tasks: 6, config_menu: true }, git: { base_branch: 'develop' }, review: { consult: { tier: 'cheap' } } };
  const p = project(t, { settings: old, top });
  const original = bytes(p.file);
  const before = valuesOf(p, NOT_NOW);
  assert.equal(existsSync(p.file), true, 'a call told not to convert leaves the file');

  const first = get(p, KEYS);
  assert.deepEqual(first.values, before, 'every schema key answers what it answered');
  assert.equal(first.warnings.length, 1);
  assert.match(first.warnings[0], MOVED);
  assert.equal(existsSync(p.file), false, 'the original is gone');
  assert.deepEqual(bytes(`${p.file}.bak`), original, 'a backup beside it holds the same bytes');
  assert.deepEqual(sectionsOf(p), { [p.root]: {
    workflow: { max_plan_tasks: 5 },
    git: { base_branch: null, release_branch_name: 'release/v7.0' },
    review: { reviewers: ['claude-subagent'] },
  } }, 'the section holds only what has to be there: not the equal, the default or the dropped');
  assert.deepEqual(JSON.parse(readFileSync(p.g, 'utf8')).workflow, top.workflow, 'the top is as it was');
  // the same answers with a policy file this time: testing lives there alone
  assert.deepEqual(JSON.parse(readFileSync(p.policy, 'utf8')).coverage.lines, 70);
  const c = first.converted;
  assert.deepEqual([c.from, c.to, c.section, c.backup, c.removed, c.tracked, c.policy], [p.file, p.g, p.root, `${p.file}.bak`, true, false, p.policy]);
  assert.deepEqual(c.dropped.sort(), ['risk.override.auth (retired)', 'stakes.plan', 'workflow.bogus']);
  assert.match(first.warnings[0], /workflow\.bogus/);
  assert.match(first.warnings[0], /\/cad-config --roles/, 'a dropped stakes names the way back');
  assert.match(first.warnings[0], new RegExp(`${POLICY.replaceAll('\\', '\\\\')}.*commit it too`));
});

test('a second run changes no byte, and says nothing', (t) => {
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 }, testing: { scope: 'focused' } } });
  assert.match(get(p, ['workflow.max_plan_tasks']).warnings[0], MOVED);
  const done = state(p);
  const again = get(p, ['workflow.max_plan_tasks']);
  assert.deepEqual([again.values, again.warnings, again.converted], [{ 'workflow.max_plan_tasks': 3 }, undefined, undefined]);
  assert.deepEqual(state(p), done);
});

test('git.protected_branches written as the default stays in the section, and so do the other settings code reads the presence of', (t) => {
  const p = project(t, { settings: {
    git: { protected_branches: ['main', 'master'] },
    review: { reviewers: ['claude-subagent'], triggers: { plan: { gate: 'advisory' } } },
  } });
  get(p, ['git.protected_branches']);
  assert.deepEqual(sectionsOf(p)[p.root], {
    git: { protected_branches: ['main', 'master'] },
    review: { reviewers: ['claude-subagent'], triggers: { plan: { gate: 'advisory' } } },
  });
});

test('the global-only keys did nothing in a project file, so they are named and left out', (t) => {
  const p = project(t, { settings: { workflow: { test_command: 'make', lint_command: null }, review: { key_file: '/k' } } });
  const r = get(p, ['workflow.test_command', 'review.key_file']);
  assert.deepEqual(r.values, { 'workflow.test_command': null, 'review.key_file': null });
  assert.deepEqual(sectionsOf(p), { [p.root]: {} }, 'an empty section still means converted');
  assert.deepEqual(r.converted.left_out.sort(), ['review.key_file', 'workflow.test_command']);
  assert.match(r.warnings[0], /did nothing in a project file/);
});

test('route: a story that touches a risk surface routes the same plan review before and after converting', (t) => {
  const body = `export const FIXTURE_${'API'}_${'KEY'} = read();\n`;
  for (const [gate, want] of [['advisory', 'advisory'], [undefined, 'blocking']]) {
    const triggers = { risk_surface: { surfaces: ['secrets'] }, ...(gate ? { plan: { gate } } : {}) };
    const p = project(t, { settings: { review: { triggers } } });
    mkdirSync(join(p.root, 'src'));
    writeFileSync(join(p.root, 'src', 'load.mjs'), body);
    writeSprint(p.planning, [{ files: ['src/load.mjs'] }]);
    const args = ['resolve', '--role', 'cad-reviewer', '--sprint', join(p.planning, 'agile/sprints/1/sprint.json'), '--story', join(p.planning, 'agile/stories/ST-1.json')];
    // a relative path for the user's file keeps the first run from converting
    const before = call(p, 'route.mjs', args, { CADENCE_GLOBAL_CONFIG: 'absent.json' });
    assert.equal(existsSync(p.file), true);
    assert.equal(before.review.plan, want, `before, gate ${gate}`);
    const after = call(p, 'route.mjs', args);
    assert.equal(existsSync(p.file), false, 'route converts the project it works on');
    assert.match(after.warnings[0], MOVED);
    assert.equal(after.review.plan, want, `after, gate ${gate}`);
  }
});

test('git.release_files true in both files: release files still sets the version after converting', (t) => {
  const p = project(t, { settings: { git: { release_files: true, release_branch_name: 'release/v1.2.0' } }, top: { git: { release_files: true } } });
  writeFileSync(join(p.root, 'package.json'), '{\n  "name": "toolshed",\n  "version": "0.9.0"\n}\n');
  gitIn(p, 'add', 'package.json');
  gitIn(p, 'commit', '-q', '-m', 'root');
  const agile = (...args) => call(p, 'agile.mjs', [...args, '--dir', p.planning]);
  startAgile(p.planning);
  const first = agile('backlog', 'show');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(existsSync(p.file), false, 'the first agile call converted');
  assert.equal(sectionsOf(p)[p.root].git.release_files, true, 'its yes stays: agile reads it from the project\'s layer alone');
  gitIn(p, 'branch', 'release/v1.2.0');
  gitIn(p, 'switch', '-q', 'release/v1.2.0');
  const done = agile('release', 'files', '--version', 'v1.2.0');
  assert.deepEqual([done.ok, done.changed], [true, ['package.json']], JSON.stringify(done));
  assert.match(readFileSync(join(p.root, 'package.json'), 'utf8'), /"version": "1\.2\.0"/);
});

test('git.auto_close and git.guard_bypass are on only when both files said yes, before and after, and an old file that comes back changes nothing', (t) => {
  const on = (p, key, extra) => call(p, 'config.mjs', ['layers', '--key', key], extra).row.value;
  for (const key of ['git.auto_close', 'git.guard_bypass']) {
    const [section, name] = key.split('.');
    const cases = [['both', true, true], ['project only', false, true], ['top only', true, false]];
    for (const [label, atTop, atProject] of cases) {
      const p = project(t, { settings: { [section]: { [name]: atProject } }, ...(atTop ? { top: { [section]: { [name]: true } } } : {}) });
      const before = on(p, key, NOT_NOW);
      assert.equal(before, atTop && atProject, `${key} ${label}: before`);
      assert.equal(on(p, key), before, `${key} ${label}: after`);
      assert.equal(existsSync(p.file), false);
      // a yes that did nothing is left out, so a yes the top gets later can't turn it on
      assert.equal(sectionsOf(p)[p.root]?.[section]?.[name], atProject && atTop ? true : undefined, `${key} ${label}: the section`);
      assert.equal(call(p, 'config.mjs', ['set', '--global', `${key}=true`]).ok, true);
      assert.equal(on(p, key), atTop && atProject, `${key} ${label}: the top says yes now`);
      // the old file comes back from a pull: it is not read
      writeFileSync(p.file, JSON.stringify({ [section]: { [name]: true } }));
      assert.equal(on(p, key), atTop && atProject, `${key} ${label}: an old file that came back`);
      // a yes that matches what is in effect says the file can be deleted; one that doesn't is named
      assert.match(get(p, [key]).warnings.join(' '), atTop && atProject ? /can be deleted/ : new RegExp(`${key.replace('.', '\\.')} \\(true there, false here\\)`));
    }
  }
});

test('testing: an old file that differs from the policy file is not converted and the message names both values; one that agrees converts and leaves the policy alone', (t) => {
  const policy = `${JSON.stringify({ scope: 'focused', coverage: { lines: 95 } }, null, 2)}\n`;
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 }, testing: { scope: 'focused', coverage: { lines: 80 } } } });
  mkdirSync(dirname(p.policy), { recursive: true });
  writeFileSync(p.policy, policy);
  const was = state(p);
  const r = get(p, ['workflow.max_plan_tasks', 'testing.coverage.lines']);
  assert.deepEqual(r.values, { 'workflow.max_plan_tasks': 3, 'testing.coverage.lines': 80 }, 'the old file is still what answers');
  assert.deepEqual(state(p), was, 'no file changed');
  assert.equal(r.converted, undefined);
  assert.match(r.warnings[0], /testing\.coverage\.lines is 80 in \.planning\/config\.json and 95 in/);
  assert.match(r.warnings[0], /\/cad-config --testing/);

  // settled with /cad-config --testing, which writes both copies: the next command converts
  writeFileSync(p.file, `${JSON.stringify({ workflow: { max_plan_tasks: 3 }, testing: { scope: 'focused', coverage: { lines: 95 } } })}\n`);
  const next = get(p, ['workflow.max_plan_tasks', 'testing.coverage.lines']);
  assert.match(next.warnings[0], MOVED);
  assert.deepEqual(next.values, { 'workflow.max_plan_tasks': 3, 'testing.coverage.lines': 95 });
  assert.equal(readFileSync(p.policy, 'utf8'), policy, 'the policy file\'s bytes stay');
  assert.equal(next.converted.policy, null);
});

test('testing: a policy file that can\'t be read stops the conversion, and an old file with no testing leaves the policy file alone', (t) => {
  const bad = project(t, { settings: { testing: { scope: 'focused' } } });
  mkdirSync(dirname(bad.policy), { recursive: true });
  writeFileSync(bad.policy, '[1]');
  const was = state(bad);
  const r = get(bad, ['testing.scope']);
  assert.match(r.warnings[0], /can't be read as a JSON object/);
  assert.deepEqual(state(bad), was);

  const quiet = project(t, { settings: { workflow: { max_plan_tasks: 4 } } });
  mkdirSync(dirname(quiet.policy), { recursive: true });
  writeFileSync(quiet.policy, '{"scope":"strict"}\n');
  get(quiet, ['workflow.max_plan_tasks']);
  assert.equal(readFileSync(quiet.policy, 'utf8'), '{"scope":"strict"}\n');
});

test('a conversion that can\'t finish leaves both files as they were, leaves no backup, and the command answers from the old file', (t) => {
  const settings = { workflow: { max_plan_tasks: 3 }, testing: { scope: 'focused' } };
  // the user's file can't be written: its parent is a file
  const noParent = project(t, { settings });
  const blocker = join(tmp, `blocker-${seq}`);
  writeFileSync(blocker, 'a file');
  noParent.g = join(blocker, 'g.json');
  const a = state(noParent);
  const r1 = get(noParent, ['workflow.max_plan_tasks']);
  assert.equal(r1.values['workflow.max_plan_tasks'], 3);
  assert.match(r1.warnings.join(' '), /could not be moved/);
  assert.deepEqual(state(noParent), a);
  assert.equal(r1.converted, undefined);

  // the policy file can't be written: .github is a file; the backup and the user's file are put back
  const noPolicy = project(t, { settings, top: { workflow: { config_menu: true } } });
  writeFileSync(join(noPolicy.root, '.github'), 'a file');
  const b = state(noPolicy);
  const r2 = get(noPolicy, ['workflow.max_plan_tasks', 'workflow.config_menu']);
  assert.deepEqual(r2.values, { 'workflow.max_plan_tasks': 3, 'workflow.config_menu': true });
  assert.match(r2.warnings[0], /could not be moved/);
  assert.deepEqual(state(noPolicy), b);
  assert.equal(existsSync(`${noPolicy.file}.bak`), false);
});

test('a backup never goes over a different file already there, and one cut off earlier with the same bytes is the backup', (t) => {
  const settings = { workflow: { max_plan_tasks: 3 } };
  const other = project(t, { settings });
  writeFileSync(`${other.file}.bak`, 'somebody else\'s');
  const r = get(other, ['workflow.max_plan_tasks']);
  assert.equal(r.converted.backup, `${other.file}.bak.1`);
  assert.equal(readFileSync(`${other.file}.bak`, 'utf8'), 'somebody else\'s');
  assert.deepEqual(bytes(`${other.file}.bak.1`), Buffer.from(`${JSON.stringify(settings, null, 2)}\n`));

  const again = project(t, { settings });
  writeFileSync(`${again.file}.bak`, `${JSON.stringify(settings, null, 2)}\n`);
  assert.equal(get(again, ['workflow.max_plan_tasks']).converted.backup, `${again.file}.bak`);
  assert.equal(existsSync(`${again.file}.bak.1`), false);
});

test('a project with an origin keeps its settings after its folder moves, and one with none is found by its folder path', (t) => {
  const withOrigin = project(t, { settings: { workflow: { max_plan_tasks: 3 } }, origin: 'git@github.com:Octo/ToolShed.git' });
  const r = get(withOrigin, ['workflow.max_plan_tasks']);
  assert.equal(r.converted.section, 'github.com/octo/toolshed');
  const moved = join(tmp, `moved-${seq}`);
  renameSync(withOrigin.root, moved);
  t.after(() => rmSync(moved, { recursive: true, force: true }));
  const found = call(withOrigin, 'config.mjs', ['get', 'workflow.max_plan_tasks'], {}, moved);
  assert.deepEqual([found.values['workflow.max_plan_tasks'], found.section], [3, 'github.com/octo/toolshed']);

  const bare = project(t, { settings: { workflow: { max_plan_tasks: 4 } } });
  assert.equal(get(bare, ['workflow.max_plan_tasks']).converted.section, bare.root);
  assert.deepEqual(get(bare, ['workflow.max_plan_tasks']).values, { 'workflow.max_plan_tasks': 4 });
  const elsewhere = join(tmp, `elsewhere-${seq}`);
  renameSync(bare.root, elsewhere);
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  assert.equal(call(bare, 'config.mjs', ['get', 'workflow.max_plan_tasks'], {}, elsewhere).values['workflow.max_plan_tasks'], 8, 'a folder that moved with no remote needs its section renamed');
});

test('two projects converting at the same moment both end up with their section', async (t) => {
  for (let round = 0; round < 3; round++) {
    const a = project(t, { settings: { workflow: { max_plan_tasks: 2 } } });
    const b = project(t, { settings: { workflow: { max_plan_tasks: 3 } } });
    b.g = a.g;
    const run = (p) => new Promise((resolve) => {
      const child = spawn('node', [join(BIN, 'config.mjs'), 'get', 'workflow.max_plan_tasks'], { cwd: p.root, env: envOf(p.g) });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', () => resolve(JSON.parse(out)));
    });
    const [ra, rb] = await Promise.all([run(a), run(b)]);
    assert.deepEqual([ra.values['workflow.max_plan_tasks'], rb.values['workflow.max_plan_tasks']], [2, 3]);
    assert.deepEqual(Object.keys(sectionsOf(a)).sort(), [a.root, b.root].sort(), `round ${round}`);
    assert.deepEqual([existsSync(a.file), existsSync(b.file)], [false, false]);
  }
});

test('a linked worktree is read in place and left alone, and the file git tracks is named in the message', (t) => {
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 } } });
  writeFileSync(join(p.root, 'f.txt'), 'x');
  gitIn(p, 'add', '-A');
  gitIn(p, 'commit', '-q', '-m', 'root');
  const wt = join(tmp, `wt-${seq}`);
  gitIn(p, 'worktree', 'add', '-q', '-b', 'side', wt);
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  const inTree = call(p, 'config.mjs', ['get', 'workflow.max_plan_tasks'], {}, realpathSync(wt));
  assert.equal(inTree.values['workflow.max_plan_tasks'], 3, 'it reads the branch\'s own copy');
  assert.equal(inTree.converted, undefined);
  assert.equal(existsSync(join(wt, '.planning', 'config.json')), true);
  assert.equal(existsSync(p.g), false);

  const r = get(p, ['workflow.max_plan_tasks']);
  assert.equal(r.converted.tracked, true);
  assert.match(r.warnings[0], /git tracks .*config\.json, so its removal has to be committed/);
  assert.match(r.warnings[0], /everyone else on this project and your other machines should run a Cadence command here.*falls back to their top and the defaults.*still in git's history/);
  assert.match(gitIn(p, 'status', '--porcelain'), /^ ?D .planning\/config\.json/m, 'nothing is committed for the user');
});

test('agile.mjs, config.mjs and route.mjs convert, and a reader, preview, keys, check, validate and a file elsewhere never do', (t) => {
  const settings = { workflow: { max_plan_tasks: 3 } };
  const agile = project(t, { settings });
  const step = call(agile, 'agile.mjs', ['step', '--dir', agile.planning]);
  assert.match(step.warnings[0], MOVED);
  assert.equal(existsSync(agile.file), false);

  for (const args of [['validate'], ['keys'], ['check', 'workflow.max_plan_tasks=3'], ['preview', 'workflow.max_plan_tasks=4'],
    ['get', '--file', join(tmp, 'elsewhere.json')]]) {
    const p = project(t, { settings });
    call(p, 'config.mjs', args);
    assert.equal(existsSync(p.file), true, args.join(' '));
    assert.equal(existsSync(p.g), false, args.join(' '));
  }
  const guard = project(t, { settings });
  spawnSync('node', [join(BIN, 'git-guard.mjs')], { cwd: guard.root, input: JSON.stringify({ tool_input: { command: 'git status' }, cwd: guard.root }), encoding: 'utf8', env: envOf(guard.g) });
  assert.equal(existsSync(guard.file), true, 'a hook only reads');

  for (const cmd of ['layers', 'catalog']) {
    const p = project(t, { settings });
    call(p, 'config.mjs', [cmd]);
    assert.equal(existsSync(p.file), false, cmd);
  }
  const unset = project(t, { settings });
  assert.equal(call(unset, 'config.mjs', ['unset', 'workflow.max_plan_tasks']).ok, true);
  assert.equal(existsSync(unset.file), false);
});

test('a project that can\'t be converted as it stands is read where it is, without a word', (t) => {
  const ok = { workflow: { max_plan_tasks: 3 } };
  const cases = {
    'a torn project file': { raw: '{', extra: {} },
    'a project file that is no object': { raw: '[1]', extra: {} },
    'a torn user\'s file': { settings: ok, top: '{', extra: {} },
    'a user\'s file whose projects is no object': { settings: ok, top: { projects: [] }, extra: {} },
    'a relative path for the user\'s file': { settings: ok, extra: { CADENCE_GLOBAL_CONFIG: 'absent.json' } },
    'the old file as the user\'s file': { settings: ok, extra: 'self' },
    'a project already in its section': { settings: ok, top: 'section', extra: {} },
    'a call told not to convert': { settings: ok, extra: NOT_NOW },
  };
  for (const [label, spec] of Object.entries(cases)) {
    const { extra, top, ...rest } = spec;
    const p = project(t, rest);
    if (top === '{') writeFileSync(p.g, '{');
    else if (top === 'section') writeFileSync(p.g, JSON.stringify({ projects: { [p.root]: {} } }));
    else if (top !== undefined) writeFileSync(p.g, JSON.stringify(top));
    const was = state(p);
    const r = call(p, 'config.mjs', ['get', 'workflow.max_plan_tasks'], extra === 'self' ? { CADENCE_GLOBAL_CONFIG: p.file } : extra);
    assert.equal(r.converted, undefined, label);
    assert.equal(existsSync(`${p.file}.bak`), false, label);
    if (extra !== 'self') assert.deepEqual(state(p), was, label);
    else assert.equal(existsSync(p.file), true, label);
  }
});

test('the plan keeps what code reads the presence of, names what did nothing, and refuses a move that would change an answer', () => {
  const schema = SCHEMA;
  const policy = { exists: false, value: undefined, readable: true };
  const plan = (oldObj, topObj = {}, beforeOn = {}) => planConversion({ oldObj, topObj, schema, policy, beforeOn });

  const kept = plan({ review: { reviewers: ['claude-subagent'] }, git: { protected_branches: ['main', 'master'], auto_close: true } }, {}, { 'git.auto_close': false });
  assert.deepEqual(kept.section, { review: { reviewers: ['claude-subagent'] }, git: { protected_branches: ['main', 'master'] } });
  assert.match(kept.leftOut[0], /git\.auto_close \(its yes did nothing/);
  // a presence key the top already has is judged by value like any other
  const judged = plan({ review: { reviewers: ['claude-subagent'] } }, { review: { reviewers: ['claude-subagent'] } });
  assert.deepEqual(judged.section, {});
  // a null that hides a top-level value stays
  assert.deepEqual(plan({ git: { base_branch: null } }, { git: { base_branch: 'develop' } }).section, { git: { base_branch: null } });
  // an old file whose testing isn't an object is named; one that is only defaults needs no policy file
  assert.ok(plan({ testing: 'oops' }).dropped.includes('testing'));
  assert.equal(plan({ testing: { scope: 'focused' } }).policyToWrite.scope, 'focused');
  assert.equal(plan({ testing: {} }).policyToWrite, null);
  // the old file's own testing is compared with the policy, defaults filled
  const same = planConversion({ oldObj: { testing: { scope: 'focused' } }, topObj: {}, schema, beforeOn: {},
    policy: { exists: true, readable: true, value: fill({ scope: 'focused' }) } });
  assert.equal(same.ok, true);
  assert.equal(same.policyToWrite, null);
  const clash = planConversion({ oldObj: { testing: { scope: 'focused' } }, topObj: {}, schema, beforeOn: {},
    policy: { exists: true, readable: true, value: { scope: 'strict' } } });
  assert.deepEqual([clash.ok, /testing\.scope is "focused".*"strict"/.test(clash.why)], [false, true]);
});

// --- fix round 1 -----------------------------------------------------------------------------------------------------

const MODULE = (name) => pathToFileURL(join(BIN, 'lib', name)).href;

test('a fixture\'s git calls never reach the repository or index the shell exported', (t) => {
  const had = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE };
  const decoy = join(tmp, `decoy-${++seq}`);
  process.env.GIT_DIR = join(decoy, 'repo.git');
  process.env.GIT_INDEX_FILE = join(decoy, 'index');
  t.after(() => {
    for (const [name, value] of [['GIT_DIR', had.dir], ['GIT_INDEX_FILE', had.index]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 } }, origin: 'git@github.com:o/decoy.git' });
  writeFileSync(join(p.root, 'f.txt'), 'x');
  gitIn(p, 'add', '-A');
  assert.equal(gitIn(p, 'remote', 'get-url', 'origin'), 'git@github.com:o/decoy.git', 'the remote went to the fixture');
  assert.match(gitIn(p, 'ls-files'), /f\.txt/, 'the fixture\'s own index took the file');
  assert.equal(existsSync(decoy), false, 'nothing was made where the shell pointed');
});

/** `config.mjs` run while another writer holds the user's file's lock, which then writes a section from what it read first, as a conversion or another project's save would. */
async function overlapping(p, args, section) {
  const lock = `${p.g}.lock`;
  writeFileSync(lock, '', { flag: 'wx' });
  const stale = JSON.parse(readFileSync(p.g, 'utf8'));
  const child = spawn('node', [join(BIN, 'config.mjs'), ...args], { cwd: p.root, env: envOf(p.g) });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const closed = new Promise((resolve) => child.on('close', resolve));
  // a call that ignores the lock has finished by now; one that waits for it has not
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 600))]);
  writeFileSync(p.g, `${JSON.stringify({ ...stale, projects: { ...stale.projects, [section]: { workflow: { max_plan_tasks: 2 } } } }, null, 2)}\n`);
  rmSync(lock);
  await closed;
  return JSON.parse(out.trim().split('\n').at(-1));
}

test('set --global and unset --global overlapping a conversion or another project\'s save leave both results in the file', async (t) => {
  const p = project(t, { top: { review: { consult: { tier: 'cheap' } }, workflow: { config_menu: true } } });
  const set = await overlapping(p, ['set', '--global', 'workflow.max_plan_tasks=4'], '/somebody/else');
  assert.equal(set.ok, true, JSON.stringify(set));
  const afterSet = JSON.parse(readFileSync(p.g, 'utf8'));
  assert.equal(afterSet.workflow.max_plan_tasks, 4, 'the set is there');
  assert.deepEqual(afterSet.projects, { '/somebody/else': { workflow: { max_plan_tasks: 2 } } }, 'so is the section that landed meanwhile');

  const q = project(t, { top: { review: { consult: { tier: 'cheap' } }, workflow: { config_menu: true } } });
  const unset = await overlapping(q, ['unset', '--global', 'workflow.config_menu'], '/somebody/else');
  assert.equal(unset.ok, true, JSON.stringify(unset));
  assert.deepEqual(unset.removed, ['workflow.config_menu']);
  const afterUnset = JSON.parse(readFileSync(q.g, 'utf8'));
  assert.deepEqual(afterUnset, { review: { consult: { tier: 'cheap' } }, workflow: {}, projects: { '/somebody/else': { workflow: { max_plan_tasks: 2 } } } });
});

test('set --global through a symlinked user file writes the file it points at, and leaves the link', (t) => {
  const p = project(t, { top: { workflow: { config_menu: true } } });
  const real = join(tmp, `real-${seq}.json`);
  renameSync(p.g, real);
  symlinkSync(real, p.g);
  assert.equal(call(p, 'config.mjs', ['set', '--global', 'workflow.max_plan_tasks=4']).ok, true);
  assert.equal(JSON.parse(readFileSync(real, 'utf8')).workflow.max_plan_tasks, 4);
  assert.equal(readFileSync(p.g, 'utf8'), readFileSync(real, 'utf8'), 'still a link');
});

/** `config.mjs` run while the lock on the first target is held, with the user's file, a link, pointed at the second one while it waits. */
async function repointing(p, args, first, second) {
  const lock = `${first}.lock`;
  writeFileSync(lock, '', { flag: 'wx' });
  const child = spawn('node', [join(BIN, 'config.mjs'), ...args], { cwd: p.root, env: envOf(p.g) });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const closed = new Promise((resolve) => child.on('close', resolve));
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 600))]);
  rmSync(p.g);
  symlinkSync(second, p.g);
  rmSync(lock);
  await closed;
  return JSON.parse(out.trim().split('\n').at(-1));
}

test('set --global and unset --global read the file the lock is on, not the link again, when the link is repointed while they wait', async (t) => {
  const mine = { review: { consult: { tier: 'cheap' } }, workflow: { config_menu: true }, projects: { '/my/project': { workflow: { max_plan_tasks: 2 } } } };
  const other = { workflow: { config_menu: true, max_plan_tasks: 9 }, projects: { '/other/project': { workflow: { max_plan_tasks: 5 } } } };
  for (const args of [['set', '--global', 'workflow.max_plan_tasks=4'], ['unset', '--global', 'workflow.config_menu']]) {
    const p = project(t, { top: {} });
    rmSync(p.g);
    const first = join(tmp, `first-${seq}.json`);
    const second = join(tmp, `second-${seq}.json`);
    writeFileSync(first, `${JSON.stringify(mine, null, 2)}\n`);
    writeFileSync(second, `${JSON.stringify(other, null, 2)}\n`);
    const secondBefore = readFileSync(second);
    symlinkSync(first, p.g);
    const r = await repointing(p, args, first, second);
    assert.equal(r.ok, true, `${args[0]}: ${JSON.stringify(r)}`);
    const kept = JSON.parse(readFileSync(first, 'utf8'));
    assert.deepEqual(kept.projects, mine.projects, `${args[0]}: the first file kept its section`);
    assert.deepEqual(kept.review, mine.review, `${args[0]}: and its other settings`);
    if (args[0] === 'set') assert.equal(kept.workflow.max_plan_tasks, 4);
    else assert.deepEqual(kept.workflow, {});
    assert.deepEqual(readFileSync(second), secondBefore, `${args[0]}: the file the link moved to is not touched`);
  }
});

test('a conversion that fails after the user\'s file was written rolls back while the lock is still held, and leaves every file as it was', (t) => {
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 }, testing: { scope: 'focused' } }, top: { workflow: { config_menu: true } } });
  const was = state(p);
  // the delete of the old file fails, as it would in a folder that can't be written to; each rename onto the user's file notes whether its lock is there
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const [file, glob] = process.argv.slice(1);
    const unlink = fs.unlinkSync; const rename = fs.renameSync; const lockHeld = [];
    fs.unlinkSync = (path) => { if (path === file) throw Object.assign(new Error('EACCES: simulated'), { code: 'EACCES' }); return unlink(path); };
    fs.renameSync = (from, to) => { if (to === glob) lockHeld.push(fs.existsSync(glob + '.lock')); return rename(from, to); };
    syncBuiltinESMExports();
    const { convertProject } = await import(${JSON.stringify(MODULE('config-convert.mjs'))});
    process.stdout.write(JSON.stringify({ result: convertProject(file), lockHeld }));`;
  const r = spawnSync('node', ['--input-type=module', '-e', script, p.file, p.g], { cwd: p.root, encoding: 'utf8', env: envOf(p.g) });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.deepEqual(got.result, { converted: false, skipped: 'failed' });
  assert.deepEqual(got.lockHeld, [true, true], 'the section was written under the lock, and so was the put-back');
  assert.deepEqual(state(p), was, 'every file as it was, and no backup');
  assert.equal(existsSync(`${p.file}.bak`), false);
});

test('a project whose .planning is a symlink to another project\'s is read in place, and neither answers differently nor changes a file', (t) => {
  const sib = project(t, { settings: { parallelization: { enabled: false } } });
  const co = project(t, {});
  co.g = sib.g;
  rmSync(co.planning, { recursive: true });
  symlinkSync(join('..', basename(sib.root), '.planning'), co.planning);
  const key = ['parallelization.enabled'];
  const before = [get(sib, key, NOT_NOW).values, get(co, key, NOT_NOW).values];
  assert.deepEqual(before, [{ 'parallelization.enabled': false }, { 'parallelization.enabled': false }]);
  const kept = state(sib);
  const answered = get(co, key);
  assert.deepEqual(answered.values, { 'parallelization.enabled': false });
  assert.equal(answered.converted, undefined);
  assert.deepEqual(state(sib), kept, 'the sibling\'s file and everything beside it is untouched');
  assert.equal(existsSync(sib.g), false, 'nothing was written to the user\'s file');
  assert.deepEqual([get(sib, key, NOT_NOW).values, get(co, key, NOT_NOW).values], before);
});

test('a project reached through a symlink higher up still converts', (t) => {
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 } } });
  const holder = realpathSync(mkdtempSync(join(tmp, `holder-${seq}-`)));
  const via = join(holder, 'via');
  symlinkSync(p.root, via);
  const r = call(p, 'config.mjs', ['get', 'workflow.max_plan_tasks'], {}, via);
  assert.equal(r.values['workflow.max_plan_tasks'], 3);
  assert.match(r.warnings[0], MOVED);
  assert.equal(existsSync(p.file), false);
});

/** `layers --key` answers a two-yes key as one value. */
const isOn = (p, key, extra) => call(p, 'config.mjs', ['layers', '--key', key], extra).row.value;
const REMOTE = 'git@github.com:Octo/ToolShed.git';

test('a checkout whose leftover file says no stays off for git.auto_close and git.guard_bypass when another checkout of the clone converts first', (t) => {
  for (const key of ['git.auto_close', 'git.guard_bypass']) {
    const [section, name] = key.split('.');
    const top = { [section]: { [name]: true } };
    const a = project(t, { settings: { [section]: { [name]: true } }, origin: REMOTE, top });
    const b = project(t, { settings: { [section]: { [name]: false } }, origin: REMOTE });
    b.g = a.g;
    assert.equal(isOn(b, key, NOT_NOW), false, `${key}: b says no today`);
    assert.equal(isOn(a, key), true, `${key}: a converts and is on`);
    assert.equal(existsSync(b.file), true);
    assert.equal(isOn(b, key), false, `${key}: b is still off`);
    const answered = get(b, [key]);
    assert.equal(answered.values[key], false);
    assert.match(answered.warnings.join(' '), new RegExp(`no keeps ${key.replace('.', '\\.')} off`));
    assert.match(call(b, 'config.mjs', ['preview', `${key}=true`]).files[0].pairs[0].after.toString(), /false/);
    assert.equal(existsSync(b.file), true, 'the leftover is never touched');
    // once the file says yes, or goes, b is on
    writeFileSync(b.file, JSON.stringify({ [section]: { [name]: true } }));
    assert.equal(isOn(b, key), true, `${key}: a yes beside a section that says yes changes nothing`);
    rmSync(b.file);
    assert.equal(isOn(b, key), true, `${key}: with the file gone`);
  }
});

test('a yes in a leftover file beside a section with no yes turns nothing on, and the warning names it', (t) => {
  for (const key of ['git.auto_close', 'git.guard_bypass']) {
    const [section, name] = key.split('.');
    const p = project(t, { settings: { workflow: { max_plan_tasks: 3 } }, top: { [section]: { [name]: true } } });
    get(p, [key]);
    writeFileSync(p.file, JSON.stringify({ [section]: { [name]: true } }));
    assert.equal(isOn(p, key), false, key);
    const w = get(p, [key]).warnings.join(' ');
    assert.match(w, new RegExp(`${key.replace('.', '\\.')} \\(true there, false here\\)`));
    assert.doesNotMatch(w, /keeps/, 'a yes keeps nothing');
  }
});

test('a leftover file that differs in another setting is named and not read, and one that matches says it can be deleted', (t) => {
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 } } });
  get(p, ['workflow.max_plan_tasks']);
  writeFileSync(p.file, JSON.stringify({ workflow: { max_plan_tasks: 5, config_menu: false }, git: { auto_close: false }, testing: { scope: 'focused' }, workflow_bogus: 1 }));
  const r = get(p, ['workflow.max_plan_tasks']);
  assert.equal(r.values['workflow.max_plan_tasks'], 3, 'not read');
  assert.match(r.warnings.join(' '), /workflow\.max_plan_tasks \(5 there, 3 here\)/);
  assert.doesNotMatch(r.warnings.join(' '), /config_menu|testing|bogus|keeps/, 'a default that matches, testing and an unknown key are not news, and the no keeps nothing');
  writeFileSync(p.file, JSON.stringify({ workflow: { max_plan_tasks: 3 } }));
  const same = get(p, ['workflow.max_plan_tasks']);
  assert.match(same.warnings.join(' '), /can be deleted/);
  writeFileSync(p.file, '{ torn');
  const torn = get(p, ['workflow.max_plan_tasks']);
  assert.equal(torn.values['workflow.max_plan_tasks'], 3, 'not read');
  assert.doesNotMatch(torn.warnings.join(' '), /can be deleted/, 'a file whose no is not known is not one to simply delete');
  assert.match(torn.warnings.join(' '), /could not be checked for a no/);
});

test('a leftover file that is there but can\'t be read or parsed keeps git.auto_close and git.guard_bypass off for get, layers and preview, and the warning names it', (t) => {
  for (const key of ['git.auto_close', 'git.guard_bypass']) {
    const [section, name] = key.split('.');
    const yes = { [section]: { [name]: true } };
    const a = project(t, { settings: yes, origin: REMOTE, top: yes });
    assert.equal(isOn(a, key), true, `${key}: converts and is on`);
    assert.equal(existsSync(a.file), false);
    for (const [what, make] of [['a torn file', () => writeFileSync(a.file, '{ "git": { "auto_close": false')],
      ['a file that is not an object', () => writeFileSync(a.file, '[false]')],
      ['a folder at the path', () => { rmSync(a.file, { force: true }); mkdirSync(a.file); }]]) {
      make();
      const answered = get(a, [key]);
      assert.equal(answered.values[key], false, `${key}, ${what}: get`);
      assert.equal(isOn(a, key), false, `${key}, ${what}: layers`);
      const w = answered.warnings.join(' ');
      assert.ok(w.includes('.planning/config.json'), `${key}, ${what}: names the file: ${w}`);
      assert.match(w, /could not be checked for a no to git\.auto_close or git\.guard_bypass/);
      assert.match(w, /stay off in this checkout/);
      assert.match(w, /Repair that file or delete it/);
      assert.doesNotMatch(w, /can be deleted/);
      assert.match(call(a, 'config.mjs', ['preview', `${key}=true`]).files[0].pairs[0].after.toString(), /false/, `${key}, ${what}: preview`);
      assert.deepEqual(readdirSync(a.planning).filter((f) => f === 'config.json'), ['config.json'], 'the leftover is never touched');
    }
    rmSync(a.file, { recursive: true });
    assert.equal(isOn(a, key), true, `${key}: with nothing at the path`);
    assert.equal((get(a, [key]).warnings || []).join(' ').includes('could not be checked'), false);
  }
});

test('a leftover file that can\'t be read changes nothing but the warning while neither key is at yes in both places', (t) => {
  const p = project(t, { settings: { workflow: { max_plan_tasks: 3 }, git: { auto_close: true } }, origin: REMOTE, top: { git: { guard_bypass: true } } });
  get(p, KEYS);
  const before = get(p, KEYS);
  assert.equal(existsSync(p.file), false, 'converted by the first call');
  mkdirSync(p.file);
  const after = get(p, KEYS);
  assert.deepEqual(after.values, before.values);
  assert.equal(after.warnings.length, (before.warnings || []).length + 1);
  assert.equal(isOn(p, 'git.auto_close'), false);
  assert.equal(isOn(p, 'git.guard_bypass'), false);
});
