// Zero-dep tests for an old-path project: what replaces its state, which planning calls refuse it, and who reads the archive an earlier switch made.
// Run: node --test tests/agile-switch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, scratch } from './planning.test.mjs';
import { markAgile, readState } from '../cadence-core/bin/lib/project-state.mjs';
import { oldPathArchive } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const put = (dir, rel, text = 'x\n') => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
const CLOSED = { cycleOpen: false, cursor: null, phases: [{ n: 1, name: 'Catalog', description: 'List all tools', status: 'complete', plans: [] }], requirements: [] };

/** A project with a layout-1 state file and its own config.json. */
function phaseProject(t, state = CLOSED) {
  const dir = answerSetup(join(scratch('cad-agile-switch-', t), '.planning'));
  put(dir, 'records/state.json', `${JSON.stringify({ layout: 1, ...state }, null, 2)}\n`);
  put(dir, 'PROJECT.md', '# Toolshed\n');
  put(dir, 'ROADMAP.md', '# Roadmap: Toolshed\n\n## Phases\n');
  return dir;
}

test('the marker takes an old-path state\'s place only with a copy of its bytes beside it, and a marked project\'s copy is never written again', (t) => {
  const dir = phaseProject(t);
  const copy = join(oldPathArchive(dir), 'records', 'state.json');
  const old = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
  assert.equal(markAgile(dir).reason, 'state-present');
  assert.equal(readState(dir).kind, 'valid');
  mkdirSync(dirname(copy), { recursive: true });
  assert.deepEqual(markAgile(dir, copy), { ok: true, changed: true });
  assert.equal(readFileSync(copy, 'utf8'), old);
  assert.equal(readState(dir).reason, 'agile-path');
  assert.deepEqual(markAgile(dir, copy), { ok: true, changed: false });
  assert.equal(readFileSync(copy, 'utf8'), old);
});

test('the marker preserves an open cycle byte for byte in the archive', (t) => {
  const dir = phaseProject(t, { ...CLOSED, cycleOpen: true });
  const old = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
  const copy = join(oldPathArchive(dir), 'records', 'state.json');
  mkdirSync(dirname(copy), { recursive: true });
  const r = markAgile(dir, copy);
  assert.deepEqual(r, { ok: true, changed: true });
  assert.equal(readState(dir).reason, 'agile-path');
  assert.equal(readFileSync(copy, 'utf8'), old);
});

test('planning calls except setup scans, policy rendering and capture refuse a phase project, and only why.mjs reads the archive', (t) => {
  const dir = phaseProject(t);
  const planning = join(HERE, '..', 'cadence-core', 'bin', 'planning.mjs');
  const call = (args) => JSON.parse(spawnSync('node', [planning, ...args, '--dir', dir], { encoding: 'utf8' }).stdout);
  const commands = call([]).detail.match(/subcommand: (.*) \(got/)[1].split(' | ');
  const before = tree(dir);
  for (const name of commands.filter((n) => !['capture', 'detect-surfaces', 'detect-commands'].includes(n))) {
    const r = call([name]);
    assert.deepEqual([r.ok, r.reason], [false, 'old-path'], `${name}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /\/cad-agile/);
  }
  assert.deepEqual(tree(dir), before);
  // the archive has one reader: oldPathArchive is called in why.mjs alone, and only the module that spells it names the folder
  const bin = join(HERE, '..', 'cadence-core', 'bin');
  const sources = readdirSync(bin, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs'));
  const using = (needle) => sources.filter((f) => readFileSync(join(bin, f), 'utf8').includes(needle)).map((f) => f.split('\\').join('/')).sort();
  assert.deepEqual(using('oldPathArchive'), ['lib/agile-paths.mjs', 'why.mjs']);
  assert.deepEqual(using('_archive-old-path'), ['lib/agile-paths.mjs']);
});
