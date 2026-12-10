// Zero-dep tests for `agile.mjs convert`: a project the 4.5.x agile path made is converted once, and a conversion stopped partway is finished by the next run.
// Run: node --test tests/agile-conversion.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGILE_BIN, agileCli, agileEnv, answerSetup, fileTree, scratch } from './planning.test.mjs';
import { write45, writeBetween } from './agile-convert.test.mjs';
import { applyMove, applyWrite, convertPlan, holdList } from '../cadence-core/bin/lib/agile-convert.mjs';
import { agileDir, convertArchive, convertListFile, oldPathArchive } from '../cadence-core/bin/lib/agile-paths.mjs';
import { ensureRecordsIgnore } from '../cadence-core/bin/lib/planning-store.mjs';
import { convertAgile, markAgile, readState, statePath, writeState } from '../cadence-core/bin/lib/project-state.mjs';

const LAYOUT_2 = '{\n  "layout": 2,\n  "path": "agile"\n}\n';

/** A project the 4.5.x agile path made: its setup answered, the layout-2 marker, a code map and `fill` in its agile folder. */
function project45(t, fill = write45) {
  const dir = answerSetup(join(scratch('cad-agile-convert-', t), '.planning'));
  fill(agileDir(dir));
  mkdirSync(join(dir, 'records', 'codemap'), { recursive: true });
  writeFileSync(join(dir, 'records', 'codemap', 'index.json'), '{"files":[]}\n');
  writeFileSync(statePath(dir), LAYOUT_2);
  // a 4.5.x start wrote the records folder's own ignore file, as a start on this path does
  ensureRecordsIgnore(dir);
  return dir;
}

const convert = (dir) => agileCli(dir, 'convert');
const names = (dir) => agileCli(dir, 'backlog', 'show').record.map((e) => e.record.name);

/** What `markAgile` writes in a fresh folder. @param {import('node:test').TestContext} t */
function markerBytes(t) {
  const fresh = join(scratch('cad-agile-marker-', t), '.planning');
  mkdirSync(fresh);
  assert.equal(markAgile(fresh).ok, true);
  return readFileSync(statePath(fresh), 'utf8');
}

/** The tree a conversion leaves with nothing stopping it, of the same fixture. */
const cleanTree = (t, fill = write45) => {
  const dir = project45(t, fill);
  assert.equal(convert(dir).ok, true);
  return fileTree(dir);
};

test('a 4.5.x project converts once: the epic and its items, the archive, what stays, and the marker 4.5.1 refuses', async (t) => {
  const dir = project45(t);
  const agile = agileDir(dir);
  const old = fileTree(agile);
  const stays = Object.fromEntries(['tasks/fix-typo/RECORD.md', 'filed.md', 'declined.md'].map((rel) => [rel, readFileSync(join(agile, rel), 'utf8')]));
  const config = readFileSync(join(dir, 'config.json'), 'utf8');
  // a command that isn't the conversion still refuses the project, and changes nothing
  const before = fileTree(dirname(dir));
  assert.equal(agileCli(dir, 'start').reason, 'agile-needs-converting');
  assert.deepEqual(fileTree(dirname(dir)), before);

  const r = convert(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.epic, r.items, r.finished], ['E-06', 5, undefined]);
  assert.deepEqual(r.archived, ['epics', 'releases', 'release.md', 'project.md', 'backlog.md', 'REQUIREMENTS.md']);
  assert.equal(r.archive, convertArchive(agile));
  assert.equal(agileCli(dir, 'epic', 'show', '--id', 'E-06').record.status, 'open');
  assert.deepEqual(names(dir), ['Lending desk', 'Return', 'Renew', 'Late fees', 'label the shelves']);

  const now = fileTree(agile);
  for (const [rel, text] of Object.entries(old)) {
    if (rel.endsWith('/') || (!/^(epics|releases)\//.test(rel) && !['release.md', 'project.md', 'backlog.md'].includes(rel))) continue;
    assert.equal(now[`_archive-4.5/${rel}`], text, `${rel} is in the archive with the bytes it had`);
    assert.equal(now[rel], undefined, `${rel} is not left at its old place`);
  }
  assert.deepEqual(Object.keys(now).filter((p) => /^epics\//.test(p)), ['epics/', 'epics/E-06/', 'epics/E-06/epic.json']);
  for (const [rel, text] of Object.entries(stays)) assert.equal(readFileSync(join(agile, rel), 'utf8'), text, rel);
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), config);
  assert.equal(readFileSync(join(dir, 'records', 'codemap', 'index.json'), 'utf8'), '{"files":[]}\n');
  assert.match(readFileSync(join(agile, 'REQUIREMENTS.md'), 'utf8'), /\*\*CAT-04\*\*/);
  // the open release's requirements text, which the rewrite leaves out for what is done, stays in the archive
  assert.equal(now['_archive-4.5/REQUIREMENTS.md'], old['REQUIREMENTS.md']);
  assert.match(old['REQUIREMENTS.md'], /\*\*LOAN-08\*\*/);

  assert.equal(readState(dir).reason, 'agile-path');
  assert.equal(readFileSync(statePath(dir), 'utf8'), markerBytes(t));
  // the marker phase 1's UAT showed 4.5.1 refusing, when that plugin is on this machine
  const old451 = join(homedir(), '.claude', 'plugins', 'cache', 'foundation', 'cadence', '4.5.1', 'cadence-core', 'bin', 'lib', 'project-state.mjs');
  if (existsSync(old451)) assert.equal((await import(pathToFileURL(old451).href)).readState(dir).reason, 'newer-layout');
  else t.diagnostic('4.5.1 is not on this machine, so its own reader was not asked');
  assert.equal(agileCli(dir, 'step').ok, true);
  assert.equal(existsSync(convertListFile(dir)), false);
});

/** One stop each: the conversion's own steps run by hand as far as the stop says, never past it. [name, moves made, writes made] */
const STOPS = [
  ['the list down and nothing else', 0, 0],
  ['some moves made', 2, 0],
  ['every move made', Infinity, 0],
  ['the epic and the backlog written', Infinity, 2],
  ['the requirements file rewritten', Infinity, Infinity],
];

function stopAt(dir, moves, writes, marker = false) {
  const planned = convertPlan(dir);
  assert.equal(planned.ok, true);
  holdList(dir, planned.plan);
  for (const m of planned.plan.moves.slice(0, moves)) applyMove(dir, m);
  for (const w of planned.plan.writes.slice(0, writes)) applyWrite(dir, w);
  if (marker) assert.equal(convertAgile(dir).ok, true);
}

test('a conversion stopped after each kind of write is finished by the next run to the tree a clean one leaves, each item once', (t) => {
  const clean = cleanTree(t);
  for (const [name, moves, writes] of STOPS) {
    const dir = project45(t);
    stopAt(dir, moves, writes);
    const r = convert(dir);
    assert.deepEqual([r.ok, r.finished, r.epic, r.items], [true, true, 'E-06', 5], `${name}: ${JSON.stringify(r)}`);
    assert.deepEqual(fileTree(dir), clean, name);
    assert.deepEqual(names(dir), ['Lending desk', 'Return', 'Renew', 'Late fees', 'label the shelves'], name);
  }
  // the marker is down and the list is still there: a start drops it and answers as it does for a project already on the path
  const marked = project45(t);
  stopAt(marked, Infinity, Infinity, true);
  assert.equal(readState(marked).reason, 'agile-path');
  assert.equal(existsSync(convertListFile(marked)), true);
  const s = agileCli(marked, 'start');
  assert.deepEqual([s.ok, s.action], [true, 'already'], JSON.stringify(s));
  assert.deepEqual(fileTree(marked), clean);
  assert.deepEqual(names(marked), ['Lending desk', 'Return', 'Renew', 'Late fees', 'label the shelves']);
});

test('a close stopped partway is finished by a conversion that was itself stopped after its writes, to the tree a clean one leaves', (t) => {
  const fill = (agile) => writeBetween(agile, true);
  const clean = cleanTree(t, fill);
  assert.ok(Object.hasOwn(clean, 'agile/_archive-4.5/releases/1.1.0/REQUIREMENTS.md'), 'the close finished into releases/1.1.0 and went to the archive with it');
  assert.equal(Object.keys(clean).some((p) => p.includes('.closing-')), false);
  // the rewritten requirements file sits where the close's own was, and a resumed run must not move it into a folder that no longer exists
  const dir = project45(t, fill);
  stopAt(dir, Infinity, Infinity);
  const r = convert(dir);
  assert.deepEqual([r.ok, r.finished], [true, true], JSON.stringify(r));
  assert.deepEqual(fileTree(dir), clean);
  assert.match(readFileSync(join(agileDir(dir), 'REQUIREMENTS.md'), 'utf8'), /\*\*CAT-04\*\*/);
});

test('two conversions started together each answer with one JSON object, one converts, and the tree is the clean one with each item once', async (t) => {
  const clean = cleanTree(t);
  const dir = project45(t);
  const call = () => new Promise((resolve) => {
    const child = spawn('node', [AGILE_BIN, 'convert', '--dir', dir], { env: agileEnv(dir) });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
  const calls = await Promise.all([call(), call()]);
  const answers = calls.map((c) => JSON.parse(c.out));
  assert.ok(answers.some((a) => a.ok === true), JSON.stringify(answers));
  assert.equal(answers.filter((a) => a.ok === true && a.finished === undefined).length, 1, JSON.stringify(answers));
  assert.deepEqual(fileTree(dir), clean);
  assert.deepEqual(names(dir), ['Lending desk', 'Return', 'Renew', 'Late fees', 'label the shelves']);
});

test('a project that is not a 4.5.x one is refused and left byte for byte, and so is one already converted', (t) => {
  const old = answerSetup(join(scratch('cad-agile-convert-', t), '.planning'));
  writeFileSync(join(old, 'PROJECT.md'), '# Toolshed\n');
  assert.equal(writeState(old, { cycleOpen: false, cursor: { phase: 1, status: 'ready to plan', next: '/cad-phase add', updated: '2026-11-25' }, phases: [], requirements: [] }).ok, true);
  const empty = join(scratch('cad-agile-convert-', t), '.planning');
  mkdirSync(empty);
  const started = answerSetup(join(scratch('cad-agile-convert-', t), '.planning'));
  assert.equal(agileCli(started, 'start').ok, true);
  const done = project45(t);
  assert.equal(convert(done).ok, true);
  const cases = [['an old-path project', old, 'old-path'], ['an empty folder', empty, 'no-state'], ['a project a start marked', started, 'already-converted'], ['a project already converted', done, 'already-converted']];
  for (const [name, dir, reason] of cases) {
    const before = fileTree(dirname(dir));
    const r = convert(dir);
    assert.deepEqual([r.ok, r.reason], [false, reason], `${name}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /nothing was written$/, name);
    assert.deepEqual(fileTree(dirname(dir)), before, name);
  }
  const gone = spawnSync('node', [AGILE_BIN, 'convert', '--dir', join(scratch('cad-agile-convert-', t), 'missing')], { encoding: 'utf8', env: agileEnv(old) });
  assert.equal(JSON.parse(gone.stdout).reason, 'no-state');
});

test('a list holding a line no conversion writes is refused naming the list, and nothing moves', (t) => {
  const planned = (dir) => convertPlan(dir).plan;
  const lists = [
    ['text that is no JSON', () => 'archive tasks\n'],
    ['a move no conversion makes', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: [{ from: 'tasks', to: '_archive-4.5/tasks' }], writes: p.writes })],
    ['a write outside the three a conversion makes', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: p.moves, writes: [{ path: 'filed.md', text: '' }] })],
    ['a move out of the agile folder', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: [{ from: 'epics', to: '../epics' }], writes: p.writes })],
    ['JSON that is no object', () => '[]'],
    ['a list with a line more than a conversion writes', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: p.moves, writes: p.writes, more: 1 })],
    ['an epic no epic folder is named', (p) => JSON.stringify({ convert: 1, epic: '../E-06', items: 5, moves: p.moves, writes: p.writes })],
    ['a count of items that is no count', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: -1, moves: p.moves, writes: p.writes })],
    ['moves that are no list', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: 'all', writes: p.writes })],
    ['writes that are no list', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: p.moves, writes: 'all' })],
    ['a write with a line more than a path and a text', (p) => JSON.stringify({ convert: 1, epic: p.epic.id, items: 5, moves: p.moves, writes: [{ ...p.writes[0], mode: 'x' }] })],
  ];
  for (const [name, make] of lists) {
    const dir = project45(t);
    writeFileSync(convertListFile(dir), make(planned(dir)));
    const before = fileTree(dirname(dir));
    const r = convert(dir);
    assert.deepEqual([r.ok, r.reason], [false, 'convert-list'], `${name}: ${JSON.stringify(r)}`);
    assert.ok(r.detail.includes(convertListFile(dir)), name);
    assert.match(r.hint, /nothing was moved$/, name);
    assert.deepEqual(fileTree(dirname(dir)), before, name);
  }
});

test('stage-switch after a conversion stages the archived copies and names what moved and what was written, and once it is committed names nothing', (t) => {
  const dir = project45(t);
  const root = dirname(dir);
  const env = agileEnv(dir);
  const git = (...args) => spawnSync('git', ['--literal-pathspecs', ...args], { cwd: root, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', '4.5.x').status, 0);
  const tracked = git('ls-files', '-z', '--', '.planning/agile').stdout.split('\0').filter(Boolean);
  // the user's own, never tracked: a note beside an epic that the conversion moves with it
  writeFileSync(join(agileDir(dir), 'epics', 'E-04', 'note.md'), 'mine\n');
  assert.deepEqual(agileCli(dir, 'stage-switch'), { ok: true, staged: 0, paths: [] }, 'nothing is converted yet, so nothing is staged');

  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.ok(staged.paths.length > 0 && staged.staged > 0, JSON.stringify(staged));
  assert.deepEqual(staged.paths, ['.planning/agile/REQUIREMENTS.md', '.planning/agile/backlog.md', '.planning/agile/epics', '.planning/agile/project.md', '.planning/agile/release.md',
    '.planning/agile/releases', '.planning/agile/_archive-4.5', '.planning/agile/backlog.json', '.planning/agile/epics/E-06/epic.json']);
  const index = git('diff', '--cached', '--name-only').stdout;
  assert.deepEqual(agileCli(dir, 'stage-switch'), staged, 'a run stopped before the commit stages the same again');
  assert.equal(git('diff', '--cached', '--name-only').stdout, index);

  const committed = git('commit', '-q', '-m', 'x', '--', '.planning/records/state.json', ...staged.paths);
  assert.equal(committed.status, 0, committed.stderr);
  const files = git('show', '--no-renames', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean);
  const gone = tracked.filter((p) => /^\.planning\/agile\/(epics\/|releases\/|release\.md$|project\.md$|backlog\.md$)/.test(p));
  assert.ok(gone.length >= 10, `the fixture tracked the old files: ${gone.length}`);
  for (const p of gone) {
    assert.ok(files.includes(p), `${p} is committed gone`);
    assert.ok(files.includes(p.replace('.planning/agile/', '.planning/agile/_archive-4.5/')), `${p} is committed at its archived place`);
  }
  for (const p of ['.planning/agile/epics/E-06/epic.json', '.planning/agile/backlog.json', '.planning/agile/REQUIREMENTS.md', '.planning/records/state.json',
    '.planning/agile/_archive-4.5/REQUIREMENTS.md']) assert.ok(files.includes(p), p);
  const note = '.planning/agile/_archive-4.5/epics/E-04/note.md';
  assert.equal(existsSync(join(root, note)), true, 'the note moved with its epic');
  assert.ok(!files.includes(note));
  assert.match(git('status', '--porcelain', '--', note).stdout, /^\?\? /);
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'nothing tracked under .planning is left changed');
  assert.deepEqual(agileCli(dir, 'stage-switch'), { ok: true, staged: 0, paths: [] }, 'once committed there is nothing to stage');
});

/** A git repository over the project's folder with everything committed, and the git call that runs in it. */
function committed(dir) {
  const root = dirname(dir);
  const env = agileEnv(dir);
  const git = (...args) => spawnSync('git', ['--literal-pathspecs', ...args], { cwd: root, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', '4.5.x').status, 0);
  return git;
}

test('stage-switch leaves the copies git ignores out and stages the rest, where it used to fail at git add', (t) => {
  const dir = project45(t);
  const git = committed(dir);
  writeFileSync(join(dirname(dir), '.gitignore'), '/.planning/agile/_archive-4.5/\n');
  assert.equal(git('add', '.gitignore').status, 0);
  assert.equal(git('commit', '-q', '-m', 'ignore the archive').status, 0);
  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  assert.equal(staged.ok, true, JSON.stringify(staged));
  const index = git('diff', '--cached', '--name-only').stdout.split('\n').filter(Boolean);
  assert.ok(index.includes('.planning/agile/backlog.json'), index.join(' '));
  assert.deepEqual(index.filter((p) => p.startsWith('.planning/agile/_archive-4.5/')), [], 'nothing git ignores is staged');
});

test('stage-switch takes a conversion\'s writes too where 4.5.0\'s switch left its own archive in the project', (t) => {
  const dir = project45(t);
  mkdirSync(oldPathArchive(dir), { recursive: true });
  writeFileSync(join(oldPathArchive(dir), 'ROADMAP.md'), '# old\n');
  const git = committed(dir);
  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  for (const p of ['.planning/agile/REQUIREMENTS.md', '.planning/agile/backlog.json', '.planning/agile/epics/E-06/epic.json', '.planning/agile/_archive-4.5']) {
    assert.ok(staged.paths.includes(p), `${p} in ${JSON.stringify(staged)}`);
  }
  assert.equal(git('commit', '-q', '-m', 'x', '--', '.planning/records/state.json', ...staged.paths).status, 0);
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), []);
  assert.deepEqual(agileCli(dir, 'stage-switch'), { ok: true, staged: 0, paths: [] });
});

test('stage-switch takes the archived copies of a close that was under way, which the conversion moved into its folder first', (t) => {
  const dir = project45(t, (agile) => writeBetween(agile, true));
  const root = dirname(dir);
  const git = committed(dir);
  const tracked = git('ls-files', '-z', '--', '.planning/agile').stdout.split('\0').filter(Boolean);
  assert.ok(tracked.includes('.planning/agile/epics/E-03/epic.md') && tracked.includes('.planning/agile/releases/.closing-1.1.0/REQUIREMENTS.md'));
  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.equal(git('commit', '-q', '-m', 'x', '--', '.planning/records/state.json', ...staged.paths).status, 0);
  const files = git('show', '--no-renames', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean);
  for (const [was, now] of [['epics/E-03/epic.md', 'releases/1.1.0/epics/E-03/epic.md'], ['release.md', 'releases/1.1.0/release.md'],
    ['releases/.closing-1.1.0/REQUIREMENTS.md', 'releases/1.1.0/REQUIREMENTS.md']]) {
    assert.ok(files.includes(`.planning/agile/${was}`), `${was} is committed gone`);
    assert.ok(files.includes(`.planning/agile/_archive-4.5/${now}`), `${now} is committed`);
    assert.equal(existsSync(join(root, '.planning/agile/_archive-4.5', now)), true);
  }
  assert.ok(files.includes('.planning/agile/REQUIREMENTS.md'), 'the rewritten requirements file');
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'nothing tracked under .planning is left changed');
  assert.deepEqual(agileCli(dir, 'stage-switch'), { ok: true, staged: 0, paths: [] });
});

test('stage-switch leaves a closed release\'s untracked file out of the commit, though a tracked top-level file has its name', (t) => {
  const dir = project45(t, (agile) => writeBetween(agile, true));
  const git = committed(dir);
  // releases/1.0.0 is a tracked close, E-03 is the stopped close's epic: this file is the user's, never tracked
  const mine = join(agileDir(dir), 'releases', '1.0.0', 'epics', 'E-03', 'epic.md');
  mkdirSync(dirname(mine), { recursive: true });
  writeFileSync(mine, 'mine\n');
  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  assert.equal(staged.ok, true, JSON.stringify(staged));
  const index = git('diff', '--cached', '--name-only').stdout.split('\n');
  assert.ok(index.includes('.planning/agile/_archive-4.5/releases/1.1.0/epics/E-03/epic.md'), 'the close that was under way is staged');
  assert.ok(!index.includes('.planning/agile/_archive-4.5/releases/1.0.0/epics/E-03/epic.md'), 'the closed release\'s untracked file is not');
  assert.match(git('status', '--porcelain', '--', '.planning/agile/_archive-4.5/releases/1.0.0/epics/E-03').stdout, /^\?\? /);
});

test('stage-switch leaves a wholly untracked closed release out of the commit, though a tracked top-level file has each of its names', (t) => {
  const dir = project45(t);
  const agile = agileDir(dir);
  // a closed release the user never committed, holding files named like the open release's tracked ones
  writeFileSync(join(agile, 'releases', '1.0.0', 'release.md'), '# Release 1.0.0 mine\n');
  const git = committed(dir);
  assert.equal(git('rm', '-r', '-q', '--cached', '--', '.planning/agile/releases/1.0.0').status, 0);
  assert.equal(git('commit', '-q', '-m', 'untrack').status, 0);
  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  assert.equal(staged.ok, true, JSON.stringify(staged));
  const index = git('diff', '--cached', '--name-only').stdout.split('\n');
  assert.ok(index.includes('.planning/agile/_archive-4.5/release.md') && index.includes('.planning/agile/_archive-4.5/REQUIREMENTS.md'), 'the open release\'s own copies are staged');
  for (const name of ['release.md', 'REQUIREMENTS.md']) {
    const mine = `.planning/agile/_archive-4.5/releases/1.0.0/${name}`;
    assert.equal(existsSync(join(dirname(dir), mine)), true, mine);
    assert.ok(!index.includes(mine), `${mine} is the user's, and stays out`);
    assert.match(git('status', '--porcelain', '--', mine).stdout, /^\?\? /);
  }
});

test('stage-switch takes a conversion\'s writes in a project below the top of its repository, whatever the top\'s own requirements file holds', (t) => {
  const top = scratch('cad-agile-convert-', t);
  const dir = answerSetup(join(top, 'sub', '.planning'));
  write45(agileDir(dir));
  mkdirSync(dirname(statePath(dir)), { recursive: true });
  writeFileSync(statePath(dir), LAYOUT_2);
  ensureRecordsIgnore(dir);
  // the repository's own .planning carries the heading a conversion writes, which the project's file at the same path from the top must not be mistaken for
  mkdirSync(join(top, '.planning', 'agile'), { recursive: true });
  writeFileSync(join(top, '.planning', 'agile', 'REQUIREMENTS.md'), '# Requirements\n\n## Highest IDs carried from the old path\n');
  const env = agileEnv(dir);
  const git = (...args) => spawnSync('git', ['--literal-pathspecs', ...args], { cwd: top, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', '4.5.x').status, 0);
  assert.equal(convert(dir).ok, true);
  const staged = agileCli(dir, 'stage-switch');
  assert.equal(staged.ok, true, JSON.stringify(staged));
  for (const p of ['.planning/agile/backlog.json', '.planning/agile/epics/E-06/epic.json']) {
    assert.ok(staged.paths.includes(p), `${p} in ${JSON.stringify(staged)}`);
    assert.ok(git('diff', '--cached', '--name-only').stdout.split('\n').includes(`sub/${p}`), p);
  }
});

test('a stopped conversion refuses a link planted where its replay would write, and moves nothing', (t) => {
  const dir = project45(t);
  stopAt(dir, Infinity, 0);
  const target = join(dirname(dir), 'elsewhere');
  mkdirSync(target);
  symlinkSync(target, join(agileDir(dir), 'epics'));
  const before = fileTree(dirname(dir));
  const r = convert(dir);
  assert.deepEqual([r.ok, r.reason], [false, 'convert-agile-dir'], JSON.stringify(r));
  assert.ok(r.detail.includes(join(agileDir(dir), 'epics')), r.detail);
  assert.deepEqual(fileTree(dirname(dir)), before);
  assert.equal(existsSync(join(target, 'E-06')), false, 'nothing was written through the link');
  // with the link gone the next run finishes
  rmSync(join(agileDir(dir), 'epics'));
  assert.deepEqual([convert(dir).ok, readState(dir).reason], [true, 'agile-path']);
});

// ---- /cad-agile's offer: the workflow as prose, and its own lines run for a yes and for a stop ----

const PLUGIN_ROOT = dirname(dirname(dirname(AGILE_BIN)));
const agileMd = () => readFileSync(join(PLUGIN_ROOT, 'cadence-core', 'workflows', 'agile.md'), 'utf8');
/** One step of agile.md, the tags to the close. @param {string} md @param {string} name */
function stepOf(md, name) {
  const from = md.indexOf(`<step name="${name}">`);
  assert.ok(from >= 0, `agile.md has the ${name} step`);
  return md.slice(from, md.indexOf('</step>', from));
}
/** A step's fenced blocks, in order. @param {string} step */
const blocksOf = (step) => step.split('```').filter((_, i) => i % 2 === 1).map((b) => b.replace(/^\n/, ''));

test('/cad-agile lets a project that needs converting through to one Convert-or-Stop question, converts after the setup ask and before the start, and reports it', () => {
  const md = agileMd();
  assert.match(stepOf(md, 'check'), /stop, except for reason `agile-needs-converting`, which goes on to the ask/);
  const ask = stepOf(md, 'ask');
  assert.equal((ask.match(/header: "Convert"/g) ?? []).length, 1, 'one convert question');
  const question = ask.slice(ask.indexOf('header: "Convert"'));
  assert.match(question, /- "Convert - /);
  assert.match(question, /- "Stop - nothing is written"/);
  assert.match(ask.slice(0, ask.indexOf('header: "Convert"')), /one epic[^]*backlog items[^]*archived inside\s+`\.planning\/agile\/`/);
  const setupAsk = md.search(/agile-setup\.md` and run its ask\s+step/);
  const convertAt = md.indexOf('agile.mjs" convert');
  const startAt = md.indexOf('agile.mjs" start');
  assert.ok(setupAsk > 0 && setupAsk < convertAt && convertAt > 0 && convertAt < startAt, 'the setup ask, then convert, then start');
  assert.match(stepOf(md, 'report'), /^Converted: epic \{convert's epic\}, \{convert's items\} backlog items, \{N of convert's archived\} paths archived/m);
});

/** The workflow's lines for one step, run in the project's folder as the session runs them. @param {string} dir @param {string} block */
function sh(dir, block) {
  return spawnSync('sh', ['-c', block], { cwd: dirname(dir), encoding: 'utf8', env: { ...agileEnv(dir), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT } });
}

test('/cad-agile on a project that needs converting: its own lines for a stop write nothing, and for a yes end in one commit holding the marker and the conversion', (t) => {
  const dir = project45(t);
  const root = dirname(dir);
  const git = (...args) => spawnSync('git', ['--literal-pathspecs', ...args], { cwd: root, encoding: 'utf8', env: agileEnv(dir) });
  git('init', '-q', '-b', 'main');
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', '4.5.x').status, 0);
  const md = agileMd();

  // the check alone is the stop path: the answer is the refusal's, and nothing is written
  const before = fileTree(dir);
  const status = git('status', '--porcelain').stdout;
  const checked = sh(dir, blocksOf(stepOf(md, 'check'))[0]);
  const answer = JSON.parse(checked.stdout.split('\n')[0]);
  assert.deepEqual([answer.ok, answer.reason], [false, 'agile-needs-converting'], checked.stdout);
  assert.deepEqual(fileTree(dir), before);
  assert.equal(git('status', '--porcelain').stdout, status);

  // a yes: convert, then the start without the digest the check never gave, then the commit step
  const [convertBlock, startBlock, initBlock] = blocksOf(stepOf(md, 'start'));
  const converted = sh(dir, convertBlock);
  assert.equal(JSON.parse(converted.stdout).ok, true, converted.stdout + converted.stderr);
  const started = sh(dir, startBlock.replace(" --expect <the check's digest>", ''));
  assert.deepEqual([JSON.parse(started.stdout).ok, JSON.parse(started.stdout).action], [true, 'already'], started.stdout);
  assert.equal(sh(dir, initBlock).status, 0);
  const commit = stepOf(md, 'commit');
  const [stageBlock, commitBlock] = blocksOf(commit);
  const staged = sh(dir, stageBlock);
  assert.match(staged.stdout, /^UNCOMMITTED$/m, 'the marker changed');
  const paths = JSON.parse(staged.stdout.split('\n').filter((l) => l.startsWith('{')).pop() ?? '{}').paths;
  assert.ok(paths.includes('.planning/agile/backlog.json'), JSON.stringify(paths));
  const message = commit.match(/"(docs: convert[^"]*)"/)?.[1];
  assert.ok(message, 'the commit step gives a message of its own for a conversion');
  const lines = commitBlock.replace('"docs: move to the agile path"', `"${message}"`).replace("'<each path stage-switch named>'", paths.map((p) => `'${p}'`).join(' '));
  const committed = sh(dir, lines);
  assert.equal(committed.status, 0, committed.stderr);

  assert.equal(git('rev-list', '--count', 'HEAD').stdout.trim(), '2', 'one new commit');
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), message);
  const files = git('show', '--no-renames', '--name-only', '--format=', 'HEAD').stdout.split('\n');
  for (const p of ['.planning/records/state.json', '.planning/agile/backlog.json', '.planning/agile/epics/E-06/epic.json']) assert.ok(files.includes(p), `${p} in ${files}`);
  assert.deepEqual([agileCli(dir, 'check').action], ['already']);
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'no tracked change left');
});

test('the README, the guide, the command list and the skill say a switch waits for a landed release and copies the open work, and that a 4.5.0 to 4.7.0 project is offered a conversion', () => {
  const read = (...p) => readFileSync(join(PLUGIN_ROOT, ...p), 'utf8');
  const readme = read('README.md');
  const section = readme.slice(readme.indexOf('## The agile path'));
  const agile = section.slice(0, section.indexOf('\n## ', 1) < 0 ? undefined : section.indexOf('\n## ', 1));
  assert.ok(!/isn't built/.test(readme), 'the README says something isn\'t built');
  assert.match(agile, /`\/cadence:cad-agile` offers to convert it/);
  assert.match(agile, /4\.5\.0 to 4\.7\.0/);
  assert.match(agile, /waits until[^.]*landed[^.]*`\/cadence:cad-land`/);
  assert.match(agile, /open captures become backlog items/);
  const guide = read('docs', 'guide', 'reference', 'commands.md').split('\n').find((l) => l.startsWith('| `/cadence:cad-agile` '));
  assert.ok(guide, 'the guide has the cad-agile row');
  assert.match(guide, /offers to convert/);
  assert.match(guide, /4\.5\.0 to 4\.7\.0/);
  assert.match(guide, /waits until[^.]*landed[^.]*`\/cadence:cad-land`/);
  assert.match(guide, /open captures become backlog items/);
  const row = read('cadence-core', 'references', 'COMMANDS.md').split('\n').find((l) => l.startsWith('| `/cad-agile '));
  const description = read('skills', 'cad-agile', 'SKILL.md').match(/^description: "(.*)"$/m)?.[1];
  for (const [name, text] of [['the COMMANDS row', row], ['the skill description', description]]) {
    assert.ok(text, `${name} is there`);
    assert.match(text, /conversion/, name);
    assert.match(text, /cop(y|ies|ied)/, name);
    assert.match(text, /landed/, name);
  }
});
