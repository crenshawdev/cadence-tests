// Zero-dep tests for lib/project-state.mjs - the one reader and writer of .planning/records/state.json.
// Run: node --test tests/project-state.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGILE_LAYOUT, CURSOR_WORDS, STAMP_KEY, STATE_LAYOUT, convertAgile, markAgile, readState, rebuildState, recordsReady, statePath, updateState, writeState,
} from '../cadence-core/bin/lib/project-state.mjs';
import { CURSOR_STATUSES } from '../cadence-core/bin/lib/planning-files.mjs';

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'lib', 'project-state.mjs');
const TEXT_UTIL = join(dirname(LIB), 'text-util.mjs');
// each test's root sits under one per-file root that goes when the file ends
const TMP = mkdtempSync(join(tmpdir(), 'cad-pstate-'));
after(() => rmSync(TMP, { recursive: true, force: true }));
const tmp = () => mkdtempSync(join(TMP, 'root-'));

const NEXT = `${'a long next step, word for word. '.repeat(20)}end`;
const sample = () => ({
  cycleOpen: true,
  cursor: { phase: 2.1, status: 'paused', next: NEXT, updated: '2026-11-12', plan: { k: 2, j: 3, name: 'The thing' } },
  phases: [
    { n: 1, name: 'First', description: 'does one', status: 'complete', plans: [{ file: 'PLAN.md', finished: true }] },
    { n: 2.1, name: 'Inserted', description: '', status: 'planned',
      plans: [{ file: 'PLAN-1.md', finished: true }, { file: 'PLAN-2.md', finished: false }] },
  ],
  requirements: [{ id: 'REQ-1', phase: 1, status: 'Complete' }, { id: 'REQ-2', phase: null, status: 'Deferred' }],
});

test('the lifecycle words are the ones planning-files names', () => {
  assert.deepEqual([...CURSOR_WORDS], CURSOR_STATUSES);
});

test('an unwritten project reads as absent, with or without a records folder', () => {
  const root = tmp();
  assert.deepEqual(readState(root), { kind: 'absent' });
  mkdirSync(join(root, 'records'));
  assert.deepEqual(readState(root), { kind: 'absent' });
});

test('a written state reads back with every field, under a stamp that is neither version nor generation', () => {
  const root = tmp();
  assert.deepEqual(writeState(root, sample()), { ok: true, changed: true });
  const got = readState(root);
  assert.equal(got.kind, 'valid');
  assert.deepEqual(got.state, sample());
  const onDisk = JSON.parse(readFileSync(statePath(root), 'utf8'));
  assert.equal(onDisk[STAMP_KEY], STATE_LAYOUT);
  assert.ok(!['version', 'generation'].includes(STAMP_KEY));
  assert.ok(!('version' in onDisk) && !('generation' in onDisk));
});

test('a cycle with no cursor and no phases round-trips, and says no cycle is open', () => {
  const root = tmp();
  const empty = { cycleOpen: false, cursor: null, phases: [], requirements: [] };
  assert.equal(writeState(root, empty).ok, true);
  assert.deepEqual(readState(root), { kind: 'valid', state: empty });
});

test('an unchanged state rewrites to the same bytes and touches nothing; key order does not matter to the caller', () => {
  const root = tmp();
  writeState(root, sample());
  const before = readFileSync(statePath(root), 'utf8');
  const mtime = statSync(statePath(root)).mtimeMs;
  assert.ok(before.endsWith('}\n'));
  // the same facts in another key order
  const s = sample();
  const shuffled = { requirements: s.requirements, phases: s.phases, cursor: s.cursor, cycleOpen: s.cycleOpen };
  assert.deepEqual(writeState(root, shuffled), { ok: true, changed: false });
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
  put(JSON.stringify({ ...sample(), [STAMP_KEY]: STATE_LAYOUT, phases: 'none' }));
  assert.equal(reason(), 'bad-shape');
  put(JSON.stringify({ ...sample(), [STAMP_KEY]: 'one' }));
  assert.equal(reason(), 'bad-shape');
  const wrongCursor = sample();
  wrongCursor.cursor.status = 'thinking';
  put(JSON.stringify({ [STAMP_KEY]: STATE_LAYOUT, ...wrongCursor }));
  const r = readState(root);
  assert.match(r.detail, /cursor\.status/);
});

test('an unreadable file is a value, not a throw', { skip: process.getuid?.() === 0 }, () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  writeFileSync(statePath(root), '{}');
  chmodSync(statePath(root), 0o000);
  assert.equal(readState(root).reason, 'unreadable');
});

test('a bad-shaped state is refused on write and nothing is created', () => {
  const root = tmp();
  const r = writeState(root, { ...sample(), cycleOpen: 'yes' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad-shape');
  assert.ok(!existsSync(join(root, 'records')));
});

test('a state file of a newer layout is refused and left byte-identical', () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  const newer = JSON.stringify({ [STAMP_KEY]: STATE_LAYOUT + 1, future: true });
  writeFileSync(statePath(root), newer);
  const r = writeState(root, sample());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'newer-layout');
  assert.equal(readFileSync(statePath(root), 'utf8'), newer);
  assert.equal(updateState(root, (s) => s).reason, 'state-invalid');
  assert.equal(readFileSync(statePath(root), 'utf8'), newer);
});

test('a marked project reads as on the agile path, and nothing the old path does replaces the marker', () => {
  const root = tmp();
  assert.deepEqual(markAgile(root), { ok: true, changed: true });
  const marker = readFileSync(statePath(root), 'utf8');
  // the number is pinned: 4.5.1 reads layout 2 as its own agile marker, so a new path's marker must sit above it
  assert.equal(AGILE_LAYOUT, 3);
  assert.equal(marker, '{\n  "layout": 3,\n  "path": "agile"\n}\n');
  assert.equal(readState(root).reason, 'agile-path');
  assert.deepEqual(markAgile(root), { ok: true, changed: false });
  assert.equal(writeState(root, sample()).reason, 'agile-path');
  assert.equal(updateState(root, (s) => s).why, 'agile-path');
  assert.equal(rebuildState(root, sample()).reason, 'agile-path');
  assert.equal(readFileSync(statePath(root), 'utf8'), marker);
});

test('marking refuses any state file that is already there and leaves its bytes', () => {
  const root = tmp();
  writeState(root, sample());
  for (const bytes of [readFileSync(statePath(root), 'utf8'), '{torn', JSON.stringify({ [STAMP_KEY]: AGILE_LAYOUT })]) {
    writeFileSync(statePath(root), bytes);
    assert.equal(markAgile(root).reason, 'state-present');
    assert.equal(readFileSync(statePath(root), 'utf8'), bytes);
  }
});

test('a state that holds nothing is no old-path project, so marking replaces it', () => {
  const root = tmp();
  writeState(root, { cycleOpen: false, cursor: null, phases: [], requirements: [] });
  assert.deepEqual(markAgile(root), { ok: true, changed: true });
  assert.equal(readState(root).reason, 'agile-path');
});

test('an old-path save never takes either agile marker\'s layout number', () => {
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
  assert.equal(writeState(root, sample()).reason, 'agile-needs-converting');
  assert.deepEqual([updateState(root, (s) => s).reason, updateState(root, (s) => s).why], ['state-invalid', 'agile-needs-converting']);
  assert.equal(rebuildState(root, sample()).reason, 'agile-needs-converting');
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
  writeState(valid, sample());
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

test('a damaged file is replaced by a write, which is how it is rebuilt', () => {
  const root = tmp();
  mkdirSync(join(root, 'records'));
  writeFileSync(statePath(root), '{torn');
  assert.deepEqual(writeState(root, sample()), { ok: true, changed: true });
  assert.equal(readState(root).kind, 'valid');
});

test('the lock excludes a second writer: a held lock is a refusal with its own reason, and the file is untouched', () => {
  const root = tmp();
  writeState(root, sample());
  const before = readFileSync(statePath(root), 'utf8');
  writeFileSync(`${statePath(root)}.lock`, '');
  const other = sample();
  other.cycleOpen = false;
  const r = writeState(root, other);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'state-locked');
  assert.equal(readFileSync(statePath(root), 'utf8'), before);
});

test('update on a project with no state is a refusal and creates nothing', () => {
  const root = tmp();
  const r = updateState(root, (s) => s);
  assert.equal(r.reason, 'state-absent');
  assert.ok(!existsSync(join(root, 'records')));
});

test('two interleaved updates of different facts both land', async () => {
  const root = tmp();
  writeState(root, sample());
  // each child holds its read for 150ms before writing: without the lock held across read and write, one erases the other
  const child = (code) => new Promise((resolve) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code, LIB, root], { stdio: 'inherit' });
    c.on('close', resolve);
  });
  const body = (change) => `
    import { updateState } from ${JSON.stringify(LIB)};
    import { sleep } from ${JSON.stringify(TEXT_UTIL)};
    const root = ${JSON.stringify(root)};
    const r = updateState(root, (s) => { sleep(150); ${change}; return s; });
    process.exit(r.ok ? 0 : 3);
  `;
  const codes = await Promise.all([
    child(body("s.phases[0].status = 'executed'")),
    child(body("s.requirements[0].status = 'Pending'")),
  ]);
  assert.deepEqual(codes, [0, 0]);
  const got = readState(root).state;
  assert.equal(got.phases[0].status, 'executed');
  assert.equal(got.requirements[0].status, 'Pending');
});

test('afterWrite runs once the state is down and gets it as written; its throw is a failure that says the state landed', () => {
  const root = tmp();
  writeState(root, sample());
  let seen = null;
  const ok = updateState(root, (s) => { s.phases[0].status = 'executed'; return s; }, (s) => {
    seen = { onDisk: readState(root).state.phases[0].status, given: s.phases[0].status };
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(seen, { onDisk: 'executed', given: 'executed' });

  const bad = updateState(root, (s) => { s.phases[0].status = 'complete'; return s; }, () => { throw new Error('view write failed'); });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'write-failed');
  assert.equal(bad.stateWritten, true);
  assert.equal(readState(root).state.phases[0].status, 'complete');

  // a change the shape refuses never reaches the hook
  let ran = false;
  const refused = updateState(root, (s) => ({ ...s, cycleOpen: 'yes' }), () => { ran = true; });
  assert.equal(refused.reason, 'bad-shape');
  assert.equal(ran, false);
});

test('a file at .planning/state.json is never opened or changed', () => {
  const root = tmp();
  const rust = '{"version":1,"generation":4,"state":"leftover"}';
  writeFileSync(join(root, 'state.json'), rust);
  assert.deepEqual(readState(root), { kind: 'absent' });
  writeState(root, sample());
  updateState(root, (s) => s);
  assert.equal(readFileSync(join(root, 'state.json'), 'utf8'), rust);
  assert.equal(statePath(root), join(root, 'records', 'state.json'));
});

test('the lib imports node: builtins and the write module and nothing else', () => {
  const src = readFileSync(LIB, 'utf8');
  const specs = [...src.matchAll(/^import[^;]*?from '([^']+)';/gms)].map((m) => m[1]);
  assert.ok(specs.length >= 2);
  for (const s of specs) assert.ok(s.startsWith('node:') || s === './planning-store.mjs', `unexpected import ${s}`);
});
