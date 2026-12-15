// Zero-dep tests for agile.mjs start and the state it leaves behind.
// Run: node --test tests/agile-start.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, phaseState, scratch } from './planning.test.mjs';
import { markAgile, readState } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const MARKER = '{\n  "layout": 3,\n  "path": "agile"\n}\n';
const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };

const run = (dir, sub) => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  const r = spawnSync('node', [AGILE, sub, '--dir', dir], { encoding: 'utf8', env });
  return { ...JSON.parse(r.stdout), _exit: r.status };
};
const start = (dir) => run(dir, 'start');
const planning = (t) => join(scratch('cad-agile-', t), '.planning');

const files = (root) => Object.keys(tree(root)).filter((p) => !p.endsWith('/'));

test('a start in a folder with no .planning makes it, marks it and leaves the agile folder ready', (t) => {
  const dir = planning(t);
  const r = start(dir);
  assert.deepEqual([r.ok, r.action], [true, 'mark'], JSON.stringify(r));
  assert.deepEqual(Object.keys(tree(dir)), ['agile/', 'records/', 'records/.gitignore', 'records/state.json']);
  assert.equal(readState(dir).reason, 'agile-path');
});

test('a start leaves what the user already keeps in .planning alone', (t) => {
  const dir = answerSetup(planning(t));
  mkdirSync(join(dir, 'seldon'), { recursive: true });
  writeFileSync(join(dir, 'seldon', 'brief.md'), 'mine\n');
  writeFileSync(join(dir, 'notes.txt'), 'mine too\n');
  const before = tree(dir);
  assert.equal(start(dir).ok, true);
  const after = tree(dir);
  for (const [p, bytes] of Object.entries(before)) assert.equal(after[p], bytes, p);
  assert.deepEqual(files(dir), ['config.json', 'notes.txt', 'records/.gitignore', 'records/state.json', 'seldon/brief.md']);
});

test('every refusal names its next step and leaves the tree exactly as it was', (t) => {
  const put = (dir, name, text = 'x\n') => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); };
  /** @type {[string, string, (dir: string) => void][]} */
  const cases = [
    ['a torn state file', 'old-path', (d) => put(d, 'records/state.json', '{torn')],
    ['a 4.5.1 agile project', 'agile-needs-converting', (d) => put(d, 'records/state.json', '{\n  "layout": 2,\n  "path": "agile"\n}\n')],
    ['an agile folder with no marker', 'unmarked', (d) => put(d, 'agile/release.md')],
    ['an agile folder with a torn marker', 'unmarked', (d) => { put(d, 'agile/release.md'); put(d, 'records/state.json', '{torn'); }],
    ['an agile folder that is a link', 'agile-dir', (d) => { mkdirSync(d); symlinkSync(scratch('cad-agile-away-', t), join(d, 'agile')); }],
    ['an agile folder that is a file', 'agile-dir', (d) => put(d, 'agile')],
    ['a marked project whose records folder is a link', 'records-dir', (d) => {
      const real = join(scratch('cad-agile-real-', t), 'records');
      mkdirSync(real);
      writeFileSync(join(real, 'state.json'), MARKER);
      mkdirSync(d);
      symlinkSync(real, join(d, 'records'));
    }],
    ['a file where .planning goes', 'planning-dir', (d) => writeFileSync(d, 'x')],
    ['a linked .planning', 'planning-dir', (d) => symlinkSync(scratch('cad-agile-elsewhere-', t), d)],
  ];
  for (const name of ['a linked .planning', 'an agile folder with no marker']) {
    const found = cases.find((c) => c[0] === name);
    cases.push([`${name}, spelled with a trailing slash`, found[1], found[2], '/']);
  }
  for (const [name, reason, build, slash = ''] of cases) {
    const dir = planning(t);
    build(dir);
    const root = dirname(dir);
    const before = tree(root);
    for (const sub of ['start', 'check']) {
      const r = run(dir + slash, sub);
      assert.deepEqual([r.ok, r._exit, r.reason], [false, 1, reason], `${name} (${sub}): ${JSON.stringify(r)}`);
      assert.ok(r.hint, name);
    }
    assert.deepEqual(tree(root), before, name);
  }
});

test('a bare planning folder gets an empty stamp and starts fresh, while an open cycle switches', (t) => {
  const dir = planning(t);
  mkdirSync(join(dir, 'seldon'), { recursive: true });
  const probe = spawnSync('node', [join(dirname(AGILE), 'planning.mjs'), 'trace', 'render', '--phase', '0', '--dir', dir], { encoding: 'utf8' });
  assert.equal(JSON.parse(probe.stdout).ok, true, probe.stdout);
  assert.deepEqual(readState(dir), { kind: 'valid', state: { layout: 1, cycleOpen: false, cursor: null, phases: [], requirements: [] } });
  assert.equal(start(dir).action, 'mark');
  assert.equal(readState(dir).reason, 'agile-path');

  const open = planning(t);
  phaseState(open);
  const before = tree(open);
  assert.equal(run(open, 'check').action, 'switch');
  assert.deepEqual(tree(open), before);
  assert.equal(start(open).action, 'switch');
  assert.equal(readState(open).reason, 'agile-path');
});

test('a start killed as it made the records folder still leaves its ignore file', (t) => {
  const dir = planning(t);
  mkdirSync(join(dir, 'records'), { recursive: true });
  assert.equal(start(dir).ok, true);
  assert.deepEqual(files(dir), ['records/.gitignore', 'records/state.json']);
});

test('a marked project whose agile folder is gone gets it back, and a start after that changes nothing', (t) => {
  const dir = planning(t);
  mkdirSync(dir);
  assert.equal(markAgile(dir).ok, true);
  const made = start(dir);
  assert.deepEqual([made.ok, made.action], [true, 'already'], JSON.stringify(made));
  assert.equal(lstatSync(join(dir, 'agile')).isDirectory(), true);
  assert.equal(lstatSync(join(dir, 'records', '.gitignore')).isFile(), true);
  const before = tree(dir);
  assert.equal(start(dir).action, 'already');
  assert.deepEqual(tree(dir), before);
});
