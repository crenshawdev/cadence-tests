// Bad input must not look like a fresh answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './planning.test.mjs';

const core = join(import.meta.dirname, '..', 'cadence-core');
const read = (file) => readFileSync(join(core, file), 'utf8');

test('a stale menu token cannot return settings from another run', (t) => {
  const cwd = scratch('cad-catalog-', t);
  writeFileSync(join(cwd, 'run-token'), 'other');
  writeFileSync(join(cwd, 'catalog.json'), JSON.stringify({ settings: [{ key: 'one', value: 1 }] }));
  writeFileSync(join(cwd, 'terms.json'), '["one"]');
  const [, body] = read('workflows/config-menu.md').match(/^node -e '([^']+)'/m);
  const run = (script) => spawnSync(process.execPath, ['-e', script, cwd, 'mine'], { encoding: 'utf8' });
  const guarded = run(body);
  assert.equal(guarded.status, 1);
  assert.match(guarded.stderr, /scratch-stale/);
  assert.equal(guarded.stdout, '');
  // The same input leaks the other run's result when the token check is removed.
  const unguarded = run(body.replace(/if\(tok!==process\.argv\[2\]\)\{[^}]+\}/, ''));
  assert.equal(unguarded.status, 0, unguarded.stderr);
  assert.match(unguarded.stdout, /^one\t/);
});
