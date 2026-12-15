// Zero-dep tests for project checks before planning and agile calls.
// Run: node --test tests/agile-stops.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { statePath } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE = join(HERE, '..', 'cadence-core');
const tree = (root) => readdirSync(root, { recursive: true }).map(String).sort()
  .map((p) => [p, statSync(join(root, p)).mtimeMs, statSync(join(root, p)).isFile() ? readFileSync(join(root, p), 'utf8') : '']);

test('every kind of caller refuses a layout-2 agile project with a hint that names /cad-agile, and changes nothing', (t) => {
  const root = scratch('cad-stop-converting-', t);
  mkdirSync(join(root, '.planning', 'records'), { recursive: true });
  writeFileSync(statePath(join(root, '.planning')), '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  const calls = [['planning.mjs', 'trace', 'render', '--phase', '0'], ['agile.mjs', 'step'], ['agile.mjs', 'backlog', 'show'], ['agile.mjs', 'check']];
  for (const [script, ...args] of calls) {
    const before = tree(root);
    const r = JSON.parse(spawnSync('node', [join(CORE, 'bin', script), ...args], { cwd: root, encoding: 'utf8' }).stdout);
    assert.equal(r.ok, false, `${script} ${args.join(' ')}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /\/cad-agile/, `${script} ${args.join(' ')}: ${r.hint}`);
    assert.deepEqual(tree(root), before, `${script} ${args.join(' ')}`);
  }
});

const seam = (script, ...args) => JSON.parse(spawnSync('node', [join(CORE, 'bin', script), ...args], { encoding: 'utf8' }).stdout);

test('planning calls leave an agile project with a missing or damaged marker untouched', (t) => {
  const damage = (dir) => writeFileSync(statePath(dir), '<<<<\n');
  /** @type {[string, (dir: string) => void][]} */
  const cases = [
    ['the marker is gone', (d) => rmSync(statePath(d))],
    ['the records folder is gone', (d) => rmSync(dirname(statePath(d)), { recursive: true })],
    ['the marker is damaged', damage],
  ];
  for (const [name, spoil] of cases) {
    const dir = join(scratch('cad-stray-', t), '.planning');
    assert.equal(seam('agile.mjs', 'start', '--dir', answerSetup(dir)).ok, true);
    spoil(dir);
    const link = join(scratch('cad-stray-link-', t), '.planning');
    symlinkSync(dir, link);
    const before = tree(dir);
    const append = ['trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'abc1234'];
    for (const args of [['trace', 'render', '--phase', '0'], ['recall', 'tool'], append]) {
      for (const at of [dir, link]) {
        const r = seam('planning.mjs', ...args, '--dir', at);
        assert.deepEqual([r.ok, r.reason], [false, 'agile-path'], `${name}: ${args.join(' ')} at ${at}: ${JSON.stringify(r)}`);
        assert.match(r.hint, /\/cad-agile/);
      }
    }
    assert.deepEqual(tree(dir), before, name);
  }
});

test('phase files take precedence over a user-owned agile folder when the state is missing or damaged', (t) => {
  const dir = join(scratch('cad-own-agile-', t), '.planning');
  mkdirSync(join(dir, 'agile'), { recursive: true });
  writeFileSync(join(dir, 'agile', 'release.md'), 'mine\n');
  writeFileSync(join(dir, 'PROJECT.md'), '# Old\n');
  for (const damaged of [false, true]) {
    if (damaged) {
      mkdirSync(dirname(statePath(dir)));
      writeFileSync(statePath(dir), '<<<<\n');
    }
    const before = tree(dir);
    const r = seam('planning.mjs', 'trace', 'render', '--phase', '0', '--dir', dir);
    assert.deepEqual([r.ok, r.reason], [false, 'old-path'], JSON.stringify(r));
    assert.match(r.hint, /\/cad-agile/);
    assert.deepEqual(tree(dir), before);
  }
});
