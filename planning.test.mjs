// Helpers other test files share, and planning.mjs's own dispatch.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function isEntryFile(url = import.meta.url) {
  const argv1 = process.argv[1];
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  try {
    return pathToFileURL(realpathSync(argv1)).href === pathToFileURL(realpathSync(fileURLToPath(url))).href;
  } catch { return false; }
}

/** `node:test`'s `test` when this file is run, a no-op when a helper is imported from it. */
const test = isEntryFile() ? nodeTest : () => {};

export const PLANNING = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'planning.mjs');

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

test('a call it does not have is answered with the ones it has', () => {
  const r = spawnSync(process.execPath, [PLANNING, 'trace', 'render'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.stdout), { ok: false, reason: 'usage', detail: 'subcommand: detect-commands | detect-surfaces (got: trace)' });
});
