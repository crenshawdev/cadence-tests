// Zero-dep test that Cadence 4.5.1 refuses the agile path's marker, run against 4.5.1's own project-state.mjs from its tag.
// Run: node --test tests/agile-marker.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { markAgile, statePath } from '../cadence-core/bin/lib/project-state.mjs';

const TAG = 'v4.5.1';
const AGILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'agile.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = 'cadence-core/bin/lib';
const TMP = mkdtempSync(join(tmpdir(), 'cad-marker-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

/** A file of the tag's tree. A missing tag fails the test and names the tag, never skips it. */
function atTag(path) {
  try {
    return execFileSync('git', ['-C', REPO, 'show', `${TAG}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    assert.fail(`tag ${TAG} is not in this checkout (git show ${TAG}:${path} failed) - fetch the tags: ${e.stderr || e.message}`);
  }
}

/** The tag's project-state.mjs and every local module it reaches, written as they were into a scratch folder. */
function oldCadence() {
  const seen = new Set();
  const take = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = atTag(`${LIB}/${name}`);
    mkdirSync(join(TMP, LIB), { recursive: true });
    writeFileSync(join(TMP, LIB, name), text);
    for (const m of text.matchAll(/from '(\.\/[^']+\.mjs)'/g)) take(posix.basename(m[1]));
  };
  take('project-state.mjs');
  return import(pathToFileURL(join(TMP, LIB, 'project-state.mjs')).href);
}

test('Cadence 4.5.1 refuses the marker markAgile writes today as a newer layout, and leaves its bytes', async () => {
  const old = await oldCadence();
  const root = mkdtempSync(join(TMP, 'planning-'));
  assert.deepEqual(markAgile(root), { ok: true, changed: true });
  const marker = readFileSync(statePath(root), 'utf8');

  const read = old.readState(root);
  assert.deepEqual([read.kind, read.reason], ['invalid', 'newer-layout']);
  const empty = { cycleOpen: false, cursor: null, phases: [], requirements: [] };
  assert.equal(old.writeState(root, empty).ok, false);
  assert.equal(old.markAgile(root).ok, false);
  assert.equal(old.recordsReady(root).ok, false);
  assert.equal(readFileSync(statePath(root), 'utf8'), marker);
});

test('Cadence 4.5.1 refuses what agile.mjs start leaves, on a switched project and in a folder with no .planning', async () => {
  const old = await oldCadence();
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const begin = (dir) => JSON.parse(spawnSync('node', [AGILE, 'start', '--dir', dir], { encoding: 'utf8', env }).stdout);
  const landed = join(mkdtempSync(join(TMP, 'landed-')), '.planning');
  mkdirSync(join(landed, 'records'), { recursive: true });
  writeFileSync(join(landed, 'PROJECT.md'), '# Toolshed\n');
  writeFileSync(statePath(landed), `${JSON.stringify({ layout: 1, cycleOpen: false, cursor: null, phases: [], requirements: [] }, null, 2)}\n`);
  const bare = join(mkdtempSync(join(TMP, 'bare-')), '.planning');
  for (const [dir, action] of [[landed, 'switch'], [bare, 'mark']]) {
    assert.equal(begin(dir).action, action);
    const read = old.readState(dir);
    assert.deepEqual([read.kind, read.reason], ['invalid', 'newer-layout'], dir);
    assert.equal(JSON.parse(readFileSync(statePath(dir), 'utf8')).layout, 3);
  }
});
