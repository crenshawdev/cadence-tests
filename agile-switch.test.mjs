// Zero-dep tests for an old-path project: which planning calls refuse it, and who reads the archive an earlier switch made.
// Run: node --test tests/agile-switch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, scratch } from './planning.test.mjs';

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

test('planning calls except setup scans, policy rendering and capture refuse a phase project, and only why.mjs reads the archive', (t) => {
  const dir = phaseProject(t);
  const planning = join(HERE, '..', 'cadence-core', 'bin', 'planning.mjs');
  const call = (args) => JSON.parse(spawnSync('node', [planning, ...args, '--dir', dir], { encoding: 'utf8' }).stdout);
  const commands = call([]).detail.match(/subcommand: (.*) \(got/)[1].split(' | ');
  const before = tree(dir);
  for (const name of commands.filter((n) => !['capture', 'detect-surfaces', 'detect-commands'].includes(n))) {
    const r = call([name]);
    assert.deepEqual([r.ok, r.reason], [false, 'old-path'], `${name}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /starts fresh/);
  }
  assert.deepEqual(tree(dir), before);
  // the archive has one reader: oldPathArchive is called in why.mjs alone, and only the module that spells it names the folder
  const bin = join(HERE, '..', 'cadence-core', 'bin');
  const sources = readdirSync(bin, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs'));
  const using = (needle) => sources.filter((f) => readFileSync(join(bin, f), 'utf8').includes(needle)).map((f) => f.split('\\').join('/')).sort();
  assert.deepEqual(using('oldPathArchive'), ['lib/agile-paths.mjs', 'why.mjs']);
  assert.deepEqual(using('_archive-old-path'), ['lib/agile-paths.mjs']);
});