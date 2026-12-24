import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGILE_LAYOUT, STAMP_KEY, STATE_LAYOUT, convertAgile, markAgile, readState, recordsReady, stampEmpty, statePath,
} from '../cadence-core/bin/lib/project-state.mjs';

import { phaseState } from './planning.test.mjs';

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'lib', 'project-state.mjs');
// each test's root sits under one per-file root that goes when the file ends
const TMP = mkdtempSync(join(tmpdir(), 'cad-pstate-'));
after(() => rmSync(TMP, { recursive: true, force: true }));
const tmp = () => mkdtempSync(join(TMP, 'root-'));

test('an unwritten project reads as absent, with or without a records folder', () => {
  const root = tmp();
  assert.deepEqual(readState(root), { kind: 'absent' });
  mkdirSync(join(root, 'records'));
  assert.deepEqual(readState(root), { kind: 'absent' });
});

test('a written state reads back with every field, under a stamp that is neither version nor generation', () => {
  const root = tmp();
  assert.deepEqual(stampEmpty(root), { ok: true, changed: true });
  const got = readState(root);
  assert.equal(got.kind, 'valid');
  assert.deepEqual(got.state, { layout: STATE_LAYOUT, cycleOpen: false, cursor: null, phases: [], requirements: [] });
  const onDisk = JSON.parse(readFileSync(statePath(root), 'utf8'));
  assert.equal(onDisk[STAMP_KEY], STATE_LAYOUT);
  assert.ok(!['version', 'generation'].includes(STAMP_KEY));
  assert.ok(!('version' in onDisk) && !('generation' in onDisk));
});

test('a cycle with no cursor and no phases round-trips, and says no cycle is open', () => {
  const root = tmp();
  const empty = { layout: STATE_LAYOUT, cycleOpen: false, cursor: null, phases: [], requirements: [] };
  assert.equal(stampEmpty(root).ok, true);
  assert.deepEqual(readState(root), { kind: 'valid', state: empty });
});

test('stamping a second time preserves the bytes and modification time', () => {
  const root = tmp();
  stampEmpty(root);
  const before = readFileSync(statePath(root), 'utf8');
  const mtime = statSync(statePath(root)).mtimeMs;
  assert.deepEqual(stampEmpty(root), { ok: true, changed: false });
  assert.ok(before.endsWith('}\n'));
  assert.equal(readFileSync(statePath(root), 'utf8'), before);
  assert.equal(statSync(statePath(root)).mtimeMs, mtime);
});

test('the four invalid-file reasons are each answered as a value', () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  const put = (text) => writeFileSync(statePath(root), text);
  const reason = () => { const r = readState(root); assert.equal(r.kind, 'invalid'); return r.reason; };

  put('{not json');
  assert.equal(reason(), 'not-json');
  // the Rust-era shape
  put('{"version":1,"generation":7}');
  assert.equal(reason(), 'no-stamp');
  put('[1]');
  assert.equal(reason(), 'no-stamp');
  put(JSON.stringify({ [STAMP_KEY]: STATE_LAYOUT + 1, cycleOpen: true }));
  assert.equal(reason(), 'newer-layout');
  put(JSON.stringify({ [STAMP_KEY]: 'one' }));
  assert.equal(reason(), 'bad-shape');
});

test('an unreadable file is a value, not a throw', { skip: process.getuid?.() === 0 }, () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  writeFileSync(statePath(root), '{}');
  chmodSync(statePath(root), 0o000);
  assert.equal(readState(root).reason, 'unreadable');
});

test('a state file of a newer layout is detected and left byte-identical', () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  const newer = JSON.stringify({ [STAMP_KEY]: STATE_LAYOUT + 1, future: true });
  writeFileSync(statePath(root), newer);
  assert.equal(readState(root).reason, 'newer-layout');
  assert.deepEqual(stampEmpty(root), { ok: true, changed: false });
  assert.equal(markAgile(root).reason, 'state-present');
  assert.equal(readFileSync(statePath(root), 'utf8'), newer);
});

test('an agile marker survives a second start and an empty stamp', () => {
  const root = tmp();
  assert.deepEqual(markAgile(root), { ok: true, changed: true });
  const marker = readFileSync(statePath(root), 'utf8');
  // the number is pinned: 4.5.1 reads layout 2 as its own agile marker, so a new path's marker must sit above it
  assert.equal(AGILE_LAYOUT, 3);
  assert.equal(marker, '{\n  "layout": 3,\n  "path": "agile"\n}\n');
  assert.equal(readState(root).reason, 'agile-path');
  assert.deepEqual(markAgile(root), { ok: true, changed: false });
  assert.deepEqual(stampEmpty(root), { ok: true, changed: false });
  assert.equal(readFileSync(statePath(root), 'utf8'), marker);
});

test('marking leaves a populated or unreadable state file untouched', () => {
  const root = tmp();
  phaseState(root);
  for (const bytes of [readFileSync(statePath(root), 'utf8'), '{torn', JSON.stringify({ [STAMP_KEY]: AGILE_LAYOUT })]) {
    writeFileSync(statePath(root), bytes);
    assert.equal(markAgile(root).reason, 'state-present');
    assert.equal(readFileSync(statePath(root), 'utf8'), bytes);
  }
});

test('a state that holds nothing is no old-path project, so marking replaces it', () => {
  const root = tmp();
  stampEmpty(root);
  assert.deepEqual(markAgile(root), { ok: true, changed: true });
  assert.equal(readState(root).reason, 'agile-path');
});

test('an empty stamp never takes either agile marker\'s layout number', () => {
  assert.ok(![2, AGILE_LAYOUT].includes(STATE_LAYOUT));
});

test('a layout-2 agile marker is a 4.5.1 project that needs converting: its own reason, never replaced, never ready for the logs', () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  const legacy = '{\n  "layout": 2,\n  "path": "agile"\n}\n';
  writeFileSync(statePath(root), legacy);
  const got = readState(root);
  assert.deepEqual([got.kind, got.reason], ['invalid', 'agile-needs-converting']);
  assert.match(got.detail, /needs converting/);
  assert.match(got.detail, /4\.5\.0 to 4\.7\.0/);
  assert.doesNotMatch(got.detail, /4\.5\.1/);
  assert.equal(markAgile(root).reason, 'state-present');
  assert.equal(recordsReady(root).ok, false);
  assert.equal(readFileSync(statePath(root), 'utf8'), legacy);
  // layout 2 without the path word is not 4.5.1's marker
  writeFileSync(statePath(root), '{"layout": 2}');
  assert.equal(readState(root).reason, 'newer-layout');
});

test('a conversion turns the layout-2 marker into the layout-3 one a new project gets, once, and refuses every other state untouched', () => {
  const fresh = tmp();
  markAgile(fresh);
  const marker = readFileSync(statePath(fresh), 'utf8');
  const root = tmp();
  mkdirSync(join(root, 'records'));
  writeFileSync(statePath(root), '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  assert.deepEqual(convertAgile(root), { ok: true, changed: true });
  assert.equal(readState(root).reason, 'agile-path');
  assert.equal(readFileSync(statePath(root), 'utf8'), marker);
  const before = statSync(statePath(root)).mtimeMs;
  assert.deepEqual(convertAgile(root), { ok: true, changed: false });
  assert.equal(statSync(statePath(root)).mtimeMs, before);

  const valid = tmp();
  phaseState(valid);
  const refused = [[valid, null, 'old-path'], [tmp(), null, 'state-absent']];
  for (const bytes of ['{"layout": 2}', '{"layout": 9, "path": "agile"}']) {
    const r = tmp();
    mkdirSync(join(r, 'records'));
    writeFileSync(statePath(r), bytes);
    refused.push([r, bytes, readState(r).reason]);
  }
  for (const [r, bytes, reason] of refused) {
    const was = existsSync(statePath(r)) ? readFileSync(statePath(r), 'utf8') : null;
    const got = convertAgile(r);
    assert.equal(got.ok, false);
    assert.equal(got.reason, reason);
    assert.ok(got.detail.length > 0);
    assert.equal(existsSync(statePath(r)) ? readFileSync(statePath(r), 'utf8') : null, bytes ?? was);
  }
  // an absent state leaves no records folder behind either
  assert.equal(existsSync(join(refused[1][0], 'records')), false);
});

test('the lock excludes a second writer: a held lock is a refusal with its own reason, and the file is untouched', () => {
  const root = tmp();
  stampEmpty(root);
  const before = readFileSync(statePath(root), 'utf8');
  writeFileSync(`${statePath(root)}.lock`, '');
  const r = markAgile(root);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'state-locked');
  assert.equal(readFileSync(statePath(root), 'utf8'), before);
});

test('a file at .planning/state.json is never opened or changed', () => {
  const root = tmp();
  const rust = '{"version":1,"generation":4,"state":"leftover"}';
  writeFileSync(join(root, 'state.json'), rust);
  assert.deepEqual(readState(root), { kind: 'absent' });
  stampEmpty(root);
  assert.equal(readFileSync(join(root, 'state.json'), 'utf8'), rust);
  assert.equal(statePath(root), join(root, 'records', 'state.json'));
});

test('the lib imports node: builtins and the write module and nothing else', () => {
  const src = readFileSync(LIB, 'utf8');
  const specs = [...src.matchAll(/^import[^;]*?from '([^']+)';/gms)].map((m) => m[1]);
  assert.ok(specs.length >= 2);
  for (const s of specs) assert.ok(s.startsWith('node:') || s === './planning-store.mjs', `unexpected import ${s}`);
});
