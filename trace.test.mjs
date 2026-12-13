// Zero-dep tests for lib/trace.mjs and the `planning.mjs trace` seam.
// Run: node --test 'tests/*.test.mjs'
//
// Two layers, matching the rest of the suite: the lib is exercised directly on
// scratch planning roots (it does guarded I/O, so a fixture directory IS the
// input), and the CLI is exercised through planning.mjs so the one JSON line
// and the exit code a caller actually sees are what get asserted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  mkdirSync, writeFileSync, readFileSync, appendFileSync, readdirSync,
  copyFileSync, symlinkSync, lstatSync, existsSync, chmodSync, accessSync, constants,
  statSync, linkSync, utimesSync, rmSync,
} from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  appendEvent, correlationId, renderTrace, tracePath, rotatedTracePath,
  rotationClaimPath,
  MAX_TRACE_BYTES, ROTATED_TRACE_FILE, ROTATION_CLAIM_FILE, FAMILIES,
  ANCHOR, ROTATION, CYCLE,
} from '../cadence-core/bin/lib/trace.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { ensureRoadmap, scratch, stampState, treeOf, v40Project } from './planning.test.mjs';
import { statePath } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const TESTS = dirname(fileURLToPath(import.meta.url));
const PLANNING = join(HERE, 'planning.mjs');
const REPO = join(HERE, '..', '..');

/** A fresh, empty planning root, stamped: the appender writes nothing into a project with no valid state. */
function root(t) {
  const dir = join(scratch('cad-trace-', t), '.planning');
  mkdirSync(dir, { recursive: true });
  stampState(dir);
  return dir;
}

/** Run the seam and parse its one JSON line, ok:false included. */
function run(dir, args) {
  try {
    return JSON.parse(execFileSync('node', [PLANNING, '--dir', dir, ...args],
      { encoding: 'utf8' }));
  } catch (e) {
    return JSON.parse(e.stdout);
  }
}

const lines = (dir) => readFileSync(tracePath(dir), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));

// --- the derived correlation id (D-06) ---------------------------------------

test('correlationId: two calls in the same phase with an anchor derive the same id', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  assert.equal(correlationId(dir, 1), '1-abc1234');
  assert.equal(correlationId(dir, 1), correlationId(dir, 1));
  // The string spelling a CLI producer might hold is the same worker key.
  assert.equal(correlationId(dir, '1'), '1-abc1234');
});

test('correlationId: with NO anchor both calls fall back to the phase alone', (t) => {
  const dir = root(t);
  assert.equal(correlationId(dir, 2), '2');
  appendEvent(dir, { phase: 2, family: 'routing', event: 'resolve' });
  assert.equal(correlationId(dir, 2), '2');
  assert.equal(correlationId(dir, 2), correlationId(dir, 2));
});

test('correlationId: the id changes when the anchor sha changes (a re-run)', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'aaa1111' });
  const first = correlationId(dir, 1);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'bbb2222' });
  const second = correlationId(dir, 1);
  assert.equal(first, '1-aaa1111');
  assert.equal(second, '1-bbb2222');
  assert.notEqual(first, second);
});

test('correlationId: another phase\'s anchor never answers for this phase', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  assert.equal(correlationId(dir, 2), '2');
});

test('the anchor event carries the id it anchors, not the phase-only fallback', (t) => {
  // Otherwise the lifecycle family splits across two ids and "all four families
  // under ONE correlation id" is unreachable by construction.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  const corrs = [...new Set(lines(dir).map((e) => e.corr))];
  assert.deepEqual(corrs, ['1-abc1234']);
});

// --- the append contract (D-07) ----------------------------------------------

test('appendEvent: keys land in the fixed order, one JSON object per line', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'dispatch', plan: '1' });
  const [e] = lines(dir);
  assert.deepEqual(Object.keys(e), ['corr', 'phase', 'ts', 'family', 'event', 'plan']);
  assert.match(e.ts, /^\d{4}-\d{2}-\d{2}T/);
});

test('appendEvent: an interleaved write sequence keeps every event, in order', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  // Two "concurrent producers" writing between each other's appends: the append
  // mode is what makes this lossless, where a read-modify-write would drop one.
  for (let i = 0; i < 10; i++) {
    appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', role: `a${i}` });
    appendEvent(dir, { phase: 1, family: 'provider', event: 'request', role: `b${i}` });
  }
  const got = lines(dir);
  assert.equal(got.length, 21);
  assert.deepEqual(got.filter((e) => e.family === 'routing').map((e) => e.role),
    Array.from({ length: 10 }, (_, i) => `a${i}`));
  assert.equal(new Set(got.map((e) => e.corr)).size, 1);
});

// --- the bound ROTATES rather than refusing (TRC-08) -------------------------

/**
 * Every file in the planning root whose name starts with the trace's own.
 *
 * The prefix filter DELIBERATELY covers the claim sidecar, which is why
 * `ROTATION_CLAIM_FILE` had to keep the record's own `trace.` prefix: a sidecar
 * leaked on an arm that still HOLDS the claim shows up in these assertions
 * rather than being filtered out of them, and the six-writer race row below is
 * what proves the release still holds under contention.
 */
const siblings = (dir) => readdirSync(recordsDir(dir)).filter((e) => e.startsWith('trace.')).sort();

/** What a COMPLETED rotation leaves on disk: the pair, plus the inert sidecar. */
const ROTATED_SET = [ROTATED_TRACE_FILE, ROTATION_CLAIM_FILE, 'trace.jsonl'];

/**
 * Pad the record to ONE BYTE under the bound, so the next append of any size
 * has to rotate. Padding to the bound itself would test the inherited-excess
 * arm instead, which is a different criterion and has its own test.
 */
function padToBound(dir) {
  let at = 0;
  try { at = readFileSync(tracePath(dir)).length; } catch { at = 0; }
  appendFileSync(tracePath(dir), `${'x'.repeat(MAX_TRACE_BYTES - at - 2)}\n`);
  assert.equal(readFileSync(tracePath(dir)).length, MAX_TRACE_BYTES - 1);
}

/**
 * A root at the bound whose rotation claim was taken and never released - the
 * state a claimant killed or timed out mid-rotation leaves behind (TRC-09).
 *
 * Constructed DIRECTLY: no kill, no signal, no child process. A `linkSync` and
 * a dated sidecar reproduce the whole state a SIGKILL produces - `nlink 2`, the
 * full 250 ms budget on every append, and a record growing past the bound with
 * every one of them - and a spawned holder is reserved for the multi-writer
 * race the `writer()` helper already runs.
 *
 * @param {string} dir
 * @param {number|null} agoMs how long ago the claim was dated, or `null` for a
 *   claim carrying NO sidecar at all - the shape every claim taken before
 *   TRC-09 shipped has.
 */
function killedClaim(dir, agoMs) {
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  linkSync(tracePath(dir), rotatedTracePath(dir));
  if (agoMs === null) return;
  writeFileSync(rotationClaimPath(dir), 'held\n');
  const at = (Date.now() - agoMs) / 1000;
  utimesSync(rotationClaimPath(dir), at, at);
}

test('appendEvent: a record at the bound rotates, and the append lands', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  // Under the bound before the append, over it with the append: the trigger is
  // "this line would reach the bound", not "the file already did".
  padToBound(dir);
  const carried = readFileSync(tracePath(dir), 'utf8');

  const res = appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  assert.deepEqual(res, { written: true, corr: '1-abc1234' },
    'the record at its bound must accept the event, not report size-cap');

  // The event is IN the live record afterwards - the whole of AC1.
  const got = lines(dir);
  assert.equal(got.filter((e) => e.family === 'outcome' && e.event === 'gate_pass').length, 1);
  // The anchor came with it, so the run in flight still derives its own id.
  assert.equal(got.filter((e) => e.event === ANCHOR).length, 1);
  assert.equal(correlationId(dir, 1), '1-abc1234');

  // Exactly one rotated generation, and it is the bytes that were carried away
  // rather than a freshly written file.
  assert.deepEqual(siblings(dir), ROTATED_SET);
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), carried);

  // Neither file exceeds the bound, the live one having been under it before.
  for (const f of [tracePath(dir), rotatedTracePath(dir)]) {
    assert.ok(readFileSync(f).length < MAX_TRACE_BYTES, `${f} is over the bound`);
  }
  // A rotated record is not a CAPPED read: the live file is small and whole.
  assert.equal(renderTrace(dir, 1).capped, false);
});

test('appendEvent: the rotation marker SEALS the generation it carried away', (t) => {
  // `carried_bytes` is what tells the writer that destroys this generation
  // where this cut stopped accounting. A sealed size that did not match the
  // file would send that writer's rescue at the wrong offset, so it is
  // asserted against `statSync` of the sibling rather than against a constant.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);

  const markers = lines(dir).filter((e) => e.event === ROTATION);
  assert.equal(markers.length, 1);
  assert.equal(typeof markers[0].carried_bytes, 'number');
  assert.equal(markers[0].carried_bytes, statSync(rotatedTracePath(dir)).size,
    'the sealed size is not the generation the claim carried away');

  // The new field rides the RECORD and reaches no envelope: `rotated` is still
  // exactly `{file, ts}` (D-11 leaves that derivation alone)...
  const r = renderTrace(dir, 1);
  assert.deepEqual(Object.keys(r.rotated).sort(), ['file', 'ts']);
  // ...and the marker is still one ordinary lifecycle line of the record.
  assert.equal(r.events.filter((e) => e.event === ROTATION).length, 1);
  assert.equal(r.counts.lifecycle, lines(dir).filter((e) => e.family === 'lifecycle').length);
});

test('appendEvent: a completed rotation RELEASES the claim and leaves the sidecar inert', (t) => {
  // The positive `rotateTrace`'s `finally` owes (TRC-09). The rotation the row
  // above exercises, read for the one thing that row cannot see: whether the
  // claim was let go. A sibling that still shared the live record's inode
  // satisfies every size and content assertion in this file and is a STANDING
  // claim - the very state a killed rotation leaves behind.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);

  assert.notEqual(statSync(tracePath(dir)).ino, statSync(rotatedTracePath(dir)).ino,
    'the claim is still standing: the sibling is a second name for the live record');

  // The sidecar SURVIVES on purpose: `held` is already false while the
  // carry-back loop runs, so a claimant that unlinked it unconditionally would
  // delete the sidecar of a second claimant that legitimately took the claim in
  // that window - leaving a claim no reclaim could ever age out. What makes the
  // residue safe is that it is INERT: the inodes differ, so `rotationInFlight`
  // is false, no arm consults its age, and the next append rotates nothing.
  assert.equal(existsSync(rotationClaimPath(dir)), true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), generation,
    'the leftover sidecar drove a rotation of a record nowhere near the bound');
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: an ABANDONED claim is reclaimed and the record rotates (TRC-09)', (t) => {
  // 60 s dates the claim clear of the 30 s bound with margin on either side.
  const dir = root(t);
  killedClaim(dir, 60_000);

  const res = appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  assert.deepEqual(res, { written: true, corr: '1-abc1234' });

  // THE ASSERTION THAT CANNOT BE DROPPED. A sibling still sharing the live
  // record's inode satisfies every size and content assertion in this file and
  // is a STANDING claim - which is the defect, not the fix.
  assert.notEqual(statSync(tracePath(dir)).ino, statSync(rotatedTracePath(dir)).ino,
    'the abandoned claim was never broken: the sibling is still the live record');

  assert.ok(readFileSync(tracePath(dir)).length < MAX_TRACE_BYTES,
    'the record is still over the bound, so the next append pays the budget again');
  // The sibling holds the PRIOR generation, oldest events first.
  const rotated = readFileSync(rotatedTracePath(dir), 'utf8');
  assert.equal(JSON.parse(rotated.split('\n')[0]).event, ANCHOR);
  // ...and the event that triggered the reclaim is in the LIVE record.
  assert.equal(lines(dir).filter((e) => e.event === 'gate_pass').length, 1);
  assert.equal(correlationId(dir, 1), '1-abc1234');
  // The pair plus the reclaimer's own sidecar, and nothing else: no `.evict.`
  // and no `.rotate.` file left behind on the way through.
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: after the reclaim the next append stops paying the budget', (t) => {
  const dir = root(t);
  killedClaim(dir, 60_000);
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 1, 'a claim is still standing on the record');

  // 252, 252 and 255 ms per append were measured on 2026-08-27 while the claim
  // stood, each one returning `{written:true}` into a record that kept growing.
  // 50 ms is a five-fold margin under the cheapest of those, not a benchmark of
  // the append itself - what it detects is a claim still being waited out.
  const t0 = Date.now();
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  const ms = Date.now() - t0;
  assert.ok(ms < 50, `the append still paid the rotation budget: ${ms}ms`);
});

test('appendEvent: a losing append does NOT restart the abandoned claim clock (TRC-09)', (t) => {
  // The reclaim's evidence is the sidecar's age, and the stamp that dates a
  // claim is written BEFORE the link - so every append that loses the claim had
  // just overwritten the only evidence the dead claimant left. On a record
  // appended more often than the 30 s bound that restarts the clock on every
  // append, and the abandoned claim never ages into a reclaim at all: the
  // permanent disable TRC-09 exists to remove, on exactly the busy record it
  // exists for.
  const dir = root(t);
  killedClaim(dir, 20_000);
  const before = statSync(rotationClaimPath(dir)).mtimeMs;

  // This append LOSES - 20 s is inside the bound - and must leave the claim
  // dated where it found it.
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 2, 'the claim was broken inside the bound');
  const after = statSync(rotationClaimPath(dir)).mtimeMs;
  assert.equal(after, before,
    `the losing append refreshed the claim: it aged ${Math.round(Date.now() - after)}ms, not ${Math.round(Date.now() - before)}ms`);

  // And the clock it preserved is the one that reclaims: date the SAME sidecar
  // past the bound and the next append rotates, where an append that had reset
  // it would have to start the 30 s over.
  const at = (Date.now() - 60_000) / 1000;
  utimesSync(rotationClaimPath(dir), at, at);
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 1, 'the abandoned claim was never reclaimed');
});

test('appendEvent: a losing append leaves a sidecar-less claim sidecar-less (D-02)', (t) => {
  // The same restore, on the arm where there was nothing to restore. A claim
  // taken before TRC-09 shipped carries no sidecar, D-02 reads that as LIVE,
  // and a losing append that left its own stamp behind would date a live claim
  // it does not hold - handing the next reader a 30 s countdown to breaking it.
  const dir = root(t);
  killedClaim(dir, null);
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 2, 'the claim was evicted on missing evidence');
  assert.equal(existsSync(rotationClaimPath(dir)), false,
    'the losing append dated a claim it never held');
});

test('rotateTrace: a claim whose sidecar reads LIVE is left standing (TRC-09)', async (t) => {
  // The other side of the discriminator, and the reason it is a sidecar at all.
  // Breaking a claim a rotation is genuinely holding costs the whole record,
  // not one rotation: the holder's `readFileSync(sibling)` then returns ENOENT,
  // `carried` falls back to '', and it swaps a record holding only the rotation
  // marker over the live path while the evictor's `finally` unlinks the last
  // remaining name of the old inode.
  //
  // `rotateTrace` DIRECTLY rather than through `appendEvent`, the way the
  // stale-stat row above does, so what is asserted is the rotation's own answer.
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  killedClaim(dir, 0);
  const live = readFileSync(tracePath(dir), 'utf8');

  // Roughly ROTATE_WAIT_MS in wall clock, because a live claim still waits out
  // the budget before handing the caller back to its append. That is what the
  // budget is FOR and must not be "fixed" by shortening it.
  assert.deepEqual(rotateTrace(dir, 120), { rotated: false });
  assert.equal(statSync(tracePath(dir)).ino, statSync(rotatedTracePath(dir)).ino,
    'a LIVE claim was broken - the whole record, not one rotation');
  assert.equal(readFileSync(tracePath(dir), 'utf8'), live);
  assert.equal(siblings(dir).filter((e) => e.includes('.evict.')).length, 0);
});

test('rotateTrace: a claim with NO sidecar at all is left standing (TRC-09)', async (t) => {
  // D-02's fail-live posture, and today's behaviour deliberately preserved
  // rather than new behaviour: a claim taken by the code that shipped before
  // TRC-09 carries no sidecar, and missing evidence must read as LIVE. It is
  // what makes the change safe to ship before every claim in the wild has one.
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  killedClaim(dir, null);

  assert.deepEqual(rotateTrace(dir, 120), { rotated: false });
  const held = statSync(tracePath(dir));
  assert.equal(held.ino, statSync(rotatedTracePath(dir)).ino);
  assert.equal(held.nlink, 2, 'the claim was evicted on missing evidence');
});

test('appendEvent: a LEFTOVER eviction that cannot confirm its claim puts the generation back (D-02)', (t) => {
  // The leftover arm's own discriminator - `rotationInFlight` - is read BEFORE
  // the eviction rename, so a writer that links in between has a LIVE claim
  // renamed away with nothing to put it back. That costs the whole record, not
  // one rotation. The confirm has to run on this arm too.
  //
  // Driven by a sidecar path `publish` cannot write, which is the same answer a
  // stolen claim gives: this call cannot prove the claim it is about to break
  // is its own.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');

  // A DIRECTORY where the sidecar goes: the publish rename cannot land, so
  // `mine` stays null and no re-stat can ever answer with it.
  rmSync(rotationClaimPath(dir), { force: true });
  mkdirSync(rotationClaimPath(dir));

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'b' }).written, true,
    "the writer lost its own event to a rotation that refused itself");
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), generation,
    'the generation was destroyed by an eviction that could not confirm its claim');
  assert.equal(siblings(dir).filter((e) => e.includes('.evict.')).length, 0,
    'an evicted generation was left at its private path');
  assert.equal(carrying(tracePath(dir), 'b'), 1,
    "the writer's own event is not in the live record");
});

test('appendEvent: a record already PAST the bound rotates, and its sibling keeps the excess', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  appendFileSync(tracePath(dir), `${'x'.repeat(MAX_TRACE_BYTES * 2)}\n`);
  const carried = readFileSync(tracePath(dir), 'utf8');
  assert.ok(carried.length > MAX_TRACE_BYTES);

  const res = appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  assert.equal(res.written, true, 'an already-over-bound record must still accept the event');

  // AC4 binds what rotation PRODUCES, not what it INHERITS: the sibling is
  // byte-identical to the file the claim carried away, never head-trimmed,
  // because trimming it is the read-modify-write D-04 prohibits.
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), carried);
  assert.ok(readFileSync(tracePath(dir)).length < MAX_TRACE_BYTES,
    'the file rotation PRODUCED must be under the bound');
});

test('appendEvent: a tail bigger than the bound is carried anyway, never refused', (t) => {
  // The degenerate arm: one run has written a bound's worth of its OWN events
  // since its own anchor, so nothing post-anchor may be dropped - every line
  // is a bracket half AC2 counts. Rotation carries them and lets the fresh
  // record sit over the bound rather than refusing the append or dropping a
  // half.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  let bulk = '';
  let n = 0;
  while (Buffer.byteLength(bulk) < MAX_TRACE_BYTES) {
    bulk += `${JSON.stringify({ corr: '1-abc1234', phase: 1, ts: '2026-08-26T00:00:00.000Z', family: 'lifecycle', event: 'dispatch', plan: n, role: 'cad-executor' })}\n`;
    bulk += `${JSON.stringify({ corr: '1-abc1234', phase: 1, ts: '2026-08-26T00:00:01.000Z', family: 'lifecycle', event: 'return', plan: n, role: 'cad-executor' })}\n`;
    n += 1;
  }
  appendFileSync(tracePath(dir), bulk);
  // the files themselves, not a render: both are over the bound, so a render reads each only to its cap
  const own = () => lines(dir).filter((e) => e.corr === '1-abc1234' && e.event !== ROTATION).length;
  const before = own();

  const res = appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  assert.equal(res.written, true, 'the degenerate arm must not re-create the refusal');
  assert.ok(existsSync(rotatedTracePath(dir)), 'it still rotated');
  assert.equal(renderTrace(dir, 1).corr, '1-abc1234');
  assert.equal(own(), before + 1, 'an event of the run in flight was dropped to fit the bound');
});

test('appendEvent: a record with no anchor carries nothing forward', (t) => {
  const dir = root(t);
  padToBound(dir);
  const res = appendEvent(dir, { phase: 7, family: 'routing', event: 'resolve' });
  assert.equal(res.written, true);
  // `correlationId` already returns the bare phase where no anchor exists, so
  // carrying nothing degrades nothing.
  assert.equal(res.corr, '7');
  const got = lines(dir);
  // The rotation marker and the appended event, and nothing carried forward:
  // `correlationId` already returns the bare phase where no anchor exists, so
  // carrying nothing degrades nothing.
  assert.equal(got.length, 2, 'a record with no anchor carried a tail forward');
  assert.equal(got[0].event, ROTATION);
  assert.equal('phase' in got[0], false, 'a rotation with no run carried a phase');
  assert.equal(got[1].event, 'resolve');
});

// --- the claim, when two writers race (D-03) ---------------------------------

/** One child process appending one event through the real `appendEvent`. */
function writer(dir, name) {
  const code = `const { appendEvent } = await import(${'`'}${'$'}{process.env.CAD_LIB}${'`'});`
    + " const r = appendEvent(process.env.CAD_DIR, { phase: 1, family: 'routing',"
    + " event: 'resolve', writer: process.env.CAD_W });"
    + ' if (!r.written) { console.error(r.reason); process.exit(1); }';
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        CAD_LIB: pathToFileURL(join(HERE, 'lib', 'trace.mjs')).href,
        CAD_DIR: dir,
        CAD_W: name,
      },
    });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('exit', (c) => (c === 0 ? resolve(name) : reject(new Error(`${name}: ${err.trim()}`))));
  });
}

test('appendEvent: writers racing at the bound leave ONE generation and lose no event', async (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  const names = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'];
  await Promise.all(names.map((n) => writer(dir, n)));

  // (a) EVERY writer's event is in the LIVE record: exactly one writer can win
  // the claim, and the losers must not lose their event to the file it carried
  // away.
  const got = lines(dir);
  assert.deepEqual(got.filter((e) => e.writer).map((e) => e.writer).sort(), names,
    `a racing writer's event is missing: ${JSON.stringify(got.map((e) => e.writer))}`);
  // ...under the run in flight's own id, because the anchor came across too.
  for (const e of got) {
    if (e.writer) assert.equal(e.corr, '1-abc1234');
  }

  // Exactly one rotated generation, and no claim or temp file left behind on
  // any arm - `.planning/` holds nothing else named after the record.
  assert.deepEqual(siblings(dir), ROTATED_SET,
    `a claim or temp file was left behind: ${JSON.stringify(readdirSync(dir))}`);

  // The generation is UNDER the bound and carries the OLDEST events - the
  // anchor line is the first thing in it.
  const rotated = readFileSync(rotatedTracePath(dir), 'utf8');
  assert.ok(Buffer.byteLength(rotated) < MAX_TRACE_BYTES,
    `the rotated generation is over the bound: ${Buffer.byteLength(rotated)}`);
  assert.equal(JSON.parse(rotated.split('\n')[0]).event, ANCHOR);
});

test('appendEvent: a second append after a rotation does not rotate again', async (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');

  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'b' }).written, true);
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), generation,
    'the second append rotated again and destroyed the generation');
  assert.deepEqual(lines(dir).filter((e) => e.writer).map((e) => e.writer), ['a', 'b']);
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: a writer holding a STALE stat is refused the claim, not corrected after it', async (t) => {
  // The interleaving `EEXIST` alone cannot see, forced deterministically. A
  // rotates and writes a fresh live file; B is still holding the stat that sent
  // it to rotate, and calls the claim on a live path that exists again. A
  // REPLACING rename would succeed silently there - A's generation destroyed,
  // A's event carried off into the sibling, and exactly one sibling still on
  // disk so a count would call it healthy. The claim must REFUSE.
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');
  const live = readFileSync(tracePath(dir), 'utf8');

  const late = rotateTrace(dir, 120);
  assert.equal(late.rotated, false, 'a writer with a stale stat was allowed to rotate');
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), generation,
    "the late writer destroyed the generation the first writer's rotation made");
  assert.equal(readFileSync(tracePath(dir), 'utf8'), live,
    "the late writer carried away the first writer's own event");
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: a SECOND rotation replaces the generation, so the pair stays bounded', (t) => {
  // D-05's other half: the rotated path is fixed, so there is never a
  // `trace.2.jsonl` - and the record has to be able to rotate twice, or the
  // live file grows without a bound after the first cut.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const first = readFileSync(rotatedTracePath(dir), 'utf8');

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'b' }).written, true);
  assert.notEqual(readFileSync(rotatedTracePath(dir), 'utf8'), first,
    'the second rotation kept the FIRST generation, so the live record never got its room back');
  assert.deepEqual(siblings(dir), ROTATED_SET);
  for (const f of [tracePath(dir), rotatedTracePath(dir)]) {
    assert.ok(readFileSync(f).length < MAX_TRACE_BYTES, `${f} is over the bound`);
  }
  // The run in flight survives the second cut as it survived the first: its
  // anchor and its own events are what the tail carries, and only the padding
  // under no corr of its own is dropped.
  assert.deepEqual(lines(dir).filter((e) => e.writer).map((e) => e.writer), ['a', 'b']);
});

/** One well-formed event line of the run in flight, as a racing writer wrote it. */
const planted = (writer) => `${JSON.stringify({
  corr: '1-abc1234', phase: 1, ts: '2026-08-30T00:00:00.000Z',
  family: 'routing', event: 'resolve', writer,
})}\n`;

/** A root that has rotated ONCE, with the run in flight anchored under it. */
function rotatedOnce(dir) {
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
}

/** How many lines of a file carry this writer's name. */
const carrying = (f, writer) => (existsSync(f)
  ? readFileSync(f, 'utf8').split('\n').filter((l) => l.includes(`"${writer}"`)).length
  : 0);

test('appendEvent: a second rotation carries back the event that only reached the generation', (t) => {
  // The two-step loss (D-05). Rotation 1's carry-back stops the instant the
  // sibling stops growing, so a writer that appended into the old inode a
  // moment later left its bytes ONLY in the generation. Rotation 2 destroys
  // that generation - and before this phase the event was then in NEITHER file.
  const dir = root(t);
  rotatedOnce(dir);
  appendFileSync(rotatedTracePath(dir), planted('racer'));

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'b' }).written, true);

  const live = carrying(tracePath(dir), 'racer');
  const generation = carrying(rotatedTracePath(dir), 'racer');
  assert.equal(live + generation, 1,
    `the racing writer's event is in ${live + generation === 0 ? 'NEITHER file' : 'both files'}`);
  assert.equal(live, 1, 'the rescue put it somewhere other than the record readers read');
  // The rescued line parses as an ordinary event of the run in flight.
  assert.equal(lines(dir).filter((e) => e.writer === 'racer').length, 1);
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: the rescue never puts back a line the live record already carries', (t) => {
  // Rotation 1's own carry-back leaves a duplicate copy in the generation on
  // purpose - "a duplicate copy in a file nothing reads costs nothing". The
  // rescue reads that same delta, and a second copy in the LIVE record is not
  // free: a bracket half counted twice changes what `renderTrace` reports.
  const dir = root(t);
  rotatedOnce(dir);
  const dup = readFileSync(tracePath(dir), 'utf8').split('\n')
    .filter(Boolean).find((l) => l.includes('"writer":"a"'));
  assert.ok(dup, 'fixture: the live record must already carry the line being planted');
  appendFileSync(rotatedTracePath(dir), `${dup}\n`);

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', writer: 'b' }).written, true);

  assert.equal(lines(dir).filter((e) => e.writer === 'a').length, 1,
    'the rescue re-appended a line the record already held');
});

test('rotateTrace: a rescue that cannot READ the generation STATES the tail it cut', async (t) => {
  // A rescue that fails must not be SILENT. It never changes whether the
  // rotation rotated - `reason` is for a rotation that failed outright - but
  // the bytes it could not carry are stated, and they come off the stat rather
  // than off a read that never established a count.
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  rotatedOnce(dir);
  appendFileSync(rotatedTracePath(dir), planted('racer'));

  const marker = lines(dir).find((e) => e.event === ROTATION);
  const beyond = statSync(rotatedTracePath(dir)).size - marker.carried_bytes;
  assert.ok(beyond > 0, 'fixture: the generation must have grown past its seal');

  chmodSync(rotatedTracePath(dir), 0o000);
  // Running as root defeats the mode bits; the row would then assert nothing.
  try {
    accessSync(rotatedTracePath(dir), constants.R_OK);
    chmodSync(rotatedTracePath(dir), 0o600);
    return;
  } catch { /* not root, carry on */ }

  padToBound(dir);
  const res = rotateTrace(dir, 120);
  assert.equal(res.rotated, true, 'a failed rescue changed whether the rotation rotated');
  assert.equal('reason' in res, false, 'a failed rescue was reported as a failed rotation');
  assert.equal(res.shortfall, beyond,
    'the cut tail was destroyed silently, or counted from a read that never happened');
  assert.equal(carrying(tracePath(dir), 'racer') + carrying(rotatedTracePath(dir), 'racer'), 0,
    'fixture: the shortfall must be stating a tail that really was cut');
});

test('rotateTrace: a generation whose marker carries NO seal states an UNKNOWN shortfall', async (t) => {
  // The pre-upgrade shape, and the one that fires on the FIRST rotation after
  // an upgrade rather than only in theory: a generation sealed by the code that
  // shipped before `carried_bytes`. No offset can be guessed, so nothing is
  // rescued - but the generation is destroyed either way, and destroying it
  // with no field at all is the one silence the `shortfall` contract forbids.
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  rotatedOnce(dir);
  appendFileSync(rotatedTracePath(dir), planted('racer'));

  // Strip the field this phase added off the marker the FIRST cut wrote, which
  // is the line the rescue reads its offset from. A corrupt marker line reaches
  // the same arm by the same route - neither yields a number.
  const live = readFileSync(tracePath(dir), 'utf8').split('\n');
  const at = live.findIndex((l) => l && JSON.parse(l).event === ROTATION);
  assert.ok(at >= 0, 'fixture: the first cut must have written a marker to strip');
  const marker = JSON.parse(live[at]);
  assert.equal(typeof marker.carried_bytes, 'number',
    'fixture: the marker must be carrying a seal, or this row proves nothing');
  delete marker.carried_bytes;
  live[at] = JSON.stringify(marker);
  writeFileSync(tracePath(dir), live.join('\n'));

  padToBound(dir);
  const res = rotateTrace(dir, 120);
  assert.equal(res.rotated, true, 'a rescue that could not START changed whether the rotation rotated');
  assert.equal('reason' in res, false, 'a rescue that could not start was reported as a failed rotation');
  assert.equal('shortfall' in res, true, 'the generation was destroyed with nothing stated at all');
  assert.equal(res.shortfall, null, 'an unguessable seal states the unknown, never a byte count');
  assert.equal(carrying(tracePath(dir), 'racer') + carrying(rotatedTracePath(dir), 'racer'), 0,
    'fixture: the shortfall must be stating a tail that really was cut');
});

// --- the rotation, on both reader envelopes (D-06) ---------------------------

/** A planning root whose record has just rotated, with `plan` paired under it. */
function rotatedRoot(t) {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'dispatch', plan: 1, role: 'cad-executor' });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'return', plan: 1, role: 'cad-executor', tokens: 10 });
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'rearm', detail: 'risk_surface' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' }).written, true);
  return dir;
}

test('renderTrace: a record that never rotated carries no rotation key at all', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  const r = renderTrace(dir, 1);
  assert.equal('rotated' in r, false,
    'a record that never rotated must render byte-identically for every reader');
});

test('renderTrace: after a rotation the envelope names the sibling, and capped is false', (t) => {
  const dir = rotatedRoot(t);
  const r = renderTrace(dir, 1);
  assert.deepEqual(Object.keys(r.rotated).sort(), ['file', 'ts']);
  assert.equal(r.rotated.file, rotatedTracePath(dir));
  assert.match(r.rotated.ts, /^\d{4}-\d{2}-\d{2}T/);
  // NOT `capped`: that one means this READ was truncated at the ceiling, and a
  // healthy rotated record is not truncated - reusing it would make three
  // shipped prose surfaces say events are missing about a record that is whole.
  assert.equal(r.capped, false);
  assert.equal(r.file, tracePath(dir));
});

test('renderTrace: the rotation reports on the RECORD, not on the --phase scope', (t) => {
  const dir = rotatedRoot(t);
  // A phase that never appears in the record at all. The cut took events of
  // EVERY phase away, so the answer cannot depend on which one was asked about.
  const r = renderTrace(dir, 9);
  assert.equal(r.rotated.file, rotatedTracePath(dir));
  assert.equal(r.counts.lifecycle, 0, 'the scope filter itself still holds');
  assert.equal(renderTrace(dir).rotated.file, rotatedTracePath(dir), 'unscoped too');
});

test('appendEvent: one line that reaches the bound by itself is refused, and nothing moves', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  const before = readFileSync(tracePath(dir), 'utf8');
  const res = appendEvent(dir, { phase: 1, family: 'routing', event: 'resolve', detail: 'y'.repeat(MAX_TRACE_BYTES) });
  // Its OWN reason, distinguishable from the `size-cap` this arm replaces:
  // rotating here throws the record away for an event that still would not fit,
  // and the next append would do it again.
  assert.deepEqual(res, { written: false, reason: 'oversized-event' });
  assert.equal(readFileSync(tracePath(dir), 'utf8'), before);
  assert.deepEqual(siblings(dir), ['trace.jsonl'], 'nothing was rotated');
});

/** Append one phase-7 event whose rendered line is exactly `bytes` long. */
function sized(dir, bytes) {
  const skeleton = `${JSON.stringify({
    corr: '7', phase: 7, ts: new Date().toISOString(),
    family: 'routing', event: 'resolve', detail: '',
  })}\n`;
  const n = bytes - Buffer.byteLength(skeleton);
  assert.ok(n >= 0, 'fixture: the skeleton is already longer than the requested line');
  return appendEvent(dir, { phase: 7, family: 'routing', event: 'resolve', detail: 'y'.repeat(n) });
}

test('appendEvent: an event with no room BESIDE the marker is refused, not rotated for', (t) => {
  // The rotation always writes its marker into the fresh record too, so an
  // event that fits under the bound alone but not beside the marker used to
  // rotate and then land a record over its bound on the first write (measured
  // 2026-08-30: 105 B over). It is refused now - the deliberate band D-09 names.
  const dir = root(t);
  padToBound(dir);
  const before = readFileSync(tracePath(dir), 'utf8');

  const res = sized(dir, MAX_TRACE_BYTES - 8);
  assert.deepEqual(res, { written: false, reason: 'oversized-event' });
  assert.equal(readFileSync(tracePath(dir), 'utf8'), before,
    'the record it would have rotated is not byte-identical');
  assert.deepEqual(siblings(dir), ['trace.jsonl'], 'nothing was rotated');
});

test('appendEvent: an event that DOES fit beside the marker rotates under the bound (AC2)', (t) => {
  // The reserve has to be the line the rotation actually writes, so the size
  // this row admits is MEASURED off a real rotation rather than assumed: same
  // record size, same absent anchor, so the same marker.
  const probe = root(t);
  padToBound(probe);
  assert.equal(appendEvent(probe, { phase: 7, family: 'routing', event: 'resolve' }).written, true);
  const line = readFileSync(tracePath(probe), 'utf8').split('\n').find((l) => l.includes(ROTATION));
  assert.ok(line, 'fixture: the probe rotation wrote no marker');
  const owed = Buffer.byteLength(`${line}\n`);

  // One byte inside the new threshold, which is the tightest admission there is.
  const dir = root(t);
  padToBound(dir);
  assert.equal(sized(dir, MAX_TRACE_BYTES - owed - 1).written, true,
    'the reserve is wider than the marker the rotation writes');
  assert.ok(existsSync(rotatedTracePath(dir)), 'it still rotated');
  assert.ok(statSync(tracePath(dir)).size <= MAX_TRACE_BYTES,
    `the rotation's FIRST write left the record ${statSync(tracePath(dir)).size - MAX_TRACE_BYTES} B over its bound`);
});

test('renderTrace: an oversized file is read bounded, not whole', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  // Four times the cap of syntactically VALID events. Whole-file reads count
  // them all; a bounded read cannot, because it never sees past the ceiling.
  // The writer would refuse these - this is the corrupted / hand-edited /
  // foreign-producer file the read side has to survive on its own.
  const fat = JSON.stringify({ phase: 1, family: 'outcome', event: 'gate_pass', corr: '1-abc1234' }) + '\n';
  appendFileSync(tracePath(dir), fat.repeat(Math.ceil((MAX_TRACE_BYTES * 4) / fat.length)));
  const onDisk = readFileSync(tracePath(dir), 'utf8').split('\n').length;
  assert.ok(onDisk > (MAX_TRACE_BYTES * 3) / fat.length, 'fixture must exceed the cap severalfold');

  const r = renderTrace(dir, 1);
  assert.equal(r.capped, true, 'an over-cap file must report capped');
  // The falsifier: unbounded, outcome counts every line on disk. Bounded, it
  // cannot exceed what fits under the ceiling.
  assert.ok(r.counts.outcome < onDisk - 1,
    `bounded read must not count every line: got ${r.counts.outcome} of ${onDisk}`);
  assert.ok(r.counts.outcome <= Math.ceil(MAX_TRACE_BYTES / fat.length),
    'bounded read must not exceed the byte ceiling');
  assert.equal(r.counts.lifecycle, 1, 'the head is kept, so the anchor survives');
});

test('appendEvent: an unwritable planning root returns written:false and throws nothing', (t) => {
  // .planning is a REGULAR FILE, so every fs call under it fails ENOTDIR for
  // any uid - deterministic where a chmod is not (a root test runner ignores it).
  const base = scratch('cad-trace-bad-', t);
  const dir = join(base, '.planning');
  writeFileSync(dir, 'not a directory');
  const res = appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  assert.equal(res.written, false);
  assert.equal(res.reason, 'ENOTDIR');
  // ...and the reader is just as quiet about it.
  const r = renderTrace(dir, 1);
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.counts, { lifecycle: 0, outcome: 0 });
});

test('appendEvent: a non-object event is refused rather than written', (t) => {
  const dir = root(t);
  assert.deepEqual(appendEvent(dir, null), { written: false, reason: 'bad-event' });
  assert.deepEqual(appendEvent(dir, ['x']), { written: false, reason: 'bad-event' });
});

// --- the reader ---------------------------------------------------------------

test('renderTrace: an absent trace file is an empty render, never an error', (t) => {
  const dir = root(t);
  const r = renderTrace(dir, 1);
  assert.deepEqual(r.counts, { lifecycle: 0, outcome: 0 });
  assert.deepEqual(r.events, []);
  assert.equal(r.capped, false);
  assert.equal(r.corr, '1');
});

test('renderTrace: a PRE-ANCHOR event joins its phase\'s next anchor at read time', (t) => {
  const dir = root(t);
  // /cad-plan's review outcomes are written before /cad-execute writes the anchor, so
  // they took the bare `<phase>` form while everything after it took
  // `<phase>-<sha>` - one phase, two ids, and the record joined nothing across
  // the moment a phase begins. The repair is READ-time (D-01): the line on disk
  // still says `"corr":"1"`.
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass', trigger: 'plan' });
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'adjudication', trigger: 'plan' });
  appendEvent(dir, { phase: 2, family: 'outcome', event: 'gate_pass', trigger: 'plan' });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: ANCHOR, sha: 'abc1234' });
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'rearm', trigger: 'plan' });
  assert.deepEqual(lines(dir).map((e) => e.corr), ['1', '1', '2', '1-abc1234', '1-abc1234'],
    'the file is untouched by the repair - it is a reader change, not a rewrite');

  const r = renderTrace(dir, 1);
  assert.deepEqual(r.events.map((e) => e.corr), ['1-abc1234', '1-abc1234', '1-abc1234', '1-abc1234'],
    'every phase-1 event renders under the anchor ahead of it, bare form gone');
  // Phase 2 never got an anchor, so its event has nothing to join to and keeps
  // the bare form - the same state a head-truncated read leaves behind.
  assert.deepEqual(renderTrace(dir, 2).events.map((e) => e.corr), ['2']);
});

test('renderTrace: events after a NO-SHA anchor stay with that run, never the next', (t) => {
  // A no-sha anchor derives the bare form, so its run's events legitimately
  // carry `"1"` - indistinguishable at the corr field from the NEXT run's
  // pre-anchor events. Repairing them forward would join run 1's outcomes to
  // run 2; the fence is that a bare event whose most recent PRECEDING anchor is
  // bare is already correct as written.
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: ANCHOR });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'dispatch', plan: '1', role: 'cad-executor' });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: ANCHOR, sha: 'bbb' });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'return', plan: '1', role: 'cad-executor', tokens: 9 });
  const r = renderTrace(dir, 1);
  assert.deepEqual(r.events.map((e) => e.corr), ['1', '1', '1-bbb', '1-bbb'],
    'the no-sha run keeps the bare id; only genuinely pre-anchor events repair forward');
});

test('renderTrace: a malformed line is skipped and counted, the rest still read', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  appendFileSync(tracePath(dir), 'not json\n');
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'uat_verdict' });
  const r = renderTrace(dir, 1);
  assert.equal(r.malformed, 1);
  assert.equal(r.counts.outcome, 2);
});

test('renderTrace: --phase restricts the record to that phase', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'outcome', event: 'gate_pass' });
  appendEvent(dir, { phase: 2, family: 'outcome', event: 'gate_pass' });
  assert.equal(renderTrace(dir, 1).counts.outcome, 1);
  assert.equal(renderTrace(dir).counts.outcome, 2);
  assert.equal(renderTrace(dir).corr, null);
});

// --- the seam -----------------------------------------------------------------

test('seam: append then render joins both events under the derived id', (t) => {
  const dir = root(t);
  const a = run(dir, ['trace', 'append', '--phase', '1', '--family', 'lifecycle',
    '--event', 'phase_start', '--sha', 'abc1234']);
  assert.equal(a.ok, true);
  assert.equal(a.written, true);
  assert.equal(a.corr, '1-abc1234');
  const b = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'rearm', '--plan', '1']);
  assert.equal(b.corr, '1-abc1234');
  const r = run(dir, ['trace', 'render', '--phase', '1', '--events']);
  assert.equal(r.ok, true);
  assert.equal(r.corr, '1-abc1234');
  assert.equal(r.capped, false);
  assert.deepEqual(r.counts, { lifecycle: 1, outcome: 1 });
  assert.deepEqual(r.events.map((e) => e.corr), ['1-abc1234', '1-abc1234']);
});

test('seam: every family is accepted and nothing else is', (t) => {
  const dir = root(t);
  for (const family of FAMILIES) {
    assert.equal(run(dir, ['trace', 'append', '--phase', '1',
      '--family', family, '--event', family === 'lifecycle' ? ANCHOR : 'e']).ok, true, family);
  }
  for (const family of ['routing', 'provider']) {
    const bad = run(dir, ['trace', 'append', '--phase', '1', '--family', family, '--event', 'e']);
    assert.equal(bad.reason, 'bad-args', family);
  }
  // the anchor is the one lifecycle event prose may write
  for (const event of ['dispatch', 'return', 'checkpoint', 'escalation']) {
    assert.equal(run(dir, ['trace', 'append', '--phase', '1', '--family', 'lifecycle', '--event', event]).reason, 'bad-args', event);
  }
});

test('seam: a malformed call is ok:false, an unwritten append is ok:true', (t) => {
  const dir = root(t);
  assert.equal(run(dir, ['trace', 'append', '--family', 'outcome', '--event', 'e']).reason,
    'bad-args');
  assert.equal(run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome']).reason,
    'bad-args');
  assert.equal(run(dir, ['trace', 'nonsense']).reason, 'usage');

  const base = scratch('cad-trace-seam-', t);
  const bad = join(base, '.planning');
  writeFileSync(bad, 'not a directory');
  const r = run(bad, ['trace', 'append', '--phase', '1', '--family', 'outcome', '--event', 'e']);
  assert.equal(r.ok, true);      // best effort: the record may not block the run
  assert.equal(r.written, false);
  assert.equal(r.reason, 'ENOTDIR');
});

test('seam: 1.1 and 1.10 are two phases, not one trace key (D-02)', (t) => {
  // The defect recalled from phase 1's queue: `--phase` was read as a NUMBER, so
  // `1.10` normalized to `1.1` and both sub-phases shared one key and one
  // correlation id - the record joined two phases into one story.
  const dir = root(t);
  const a = run(dir, ['trace', 'append', '--phase', '1.1', '--family', 'lifecycle',
    '--event', 'phase_start', '--sha', 'aaa1111']);
  const b = run(dir, ['trace', 'append', '--phase', '1.10', '--family', 'lifecycle',
    '--event', 'phase_start', '--sha', 'bbb2222']);
  assert.equal(a.corr, '1.1-aaa1111');
  assert.equal(b.corr, '1.10-bbb2222');

  const ten = run(dir, ['trace', 'render', '--phase', '1.10', '--events']);
  assert.equal(ten.corr, '1.10-bbb2222');
  assert.equal(ten.events.length, 1, JSON.stringify(ten.events));
  assert.equal(ten.events[0].phase, '1.10');

  const one = run(dir, ['trace', 'render', '--phase', '1.1', '--events']);
  assert.equal(one.corr, '1.1-aaa1111');
  assert.equal(one.events.length, 1, JSON.stringify(one.events));
  assert.equal(one.events[0].phase, '1.1');
});

test('seam: render on an absent trace file is ok:true with an empty record', (t) => {
  const dir = root(t);
  const r = run(dir, ['trace', 'render', '--phase', '1']);
  assert.equal(r.ok, true);
  assert.deepEqual(r.outcomes, []);
  assert.ok(!('events' in r));
  // ...and the raw array is still reachable, still empty.
  assert.deepEqual(run(dir, ['trace', 'render', '--phase', '1', '--events']).events, []);
});

// --- the bounded render (D-08, D-09) -----------------------------------------
//
// The CLI response is what gets read into a model's context; the FUNCTION's
// return is what `trace suggest` prices a run from. So the bound is on the
// response alone, and what replaces `events` is the paired bracket rows plus
// every `outcome` event - never a tail-N, because triage-gate's one-re-arm cap
// looks up a `rearm` outcome in this payload and a truncated one makes it miss.

/** A dispatch/terminal pair `a`..`b` minutes apart, with a token figure. */
function billed(dir, plan, role, a, b, tokens, event = 'return') {
  appendEvent(dir, { phase: 9, family: 'lifecycle', event: 'dispatch', plan, role, ts: at(a) });
  appendEvent(dir, { phase: 9, family: 'lifecycle', event, plan, role, tokens, ts: at(b) });
}

test('seam: triage-gate\'s `rearm` lookup still finds its event in the bounded response', (t) => {
  const dir = root(t);
  // The one-re-arm cap on the only BLOCKING trigger reads this payload for a
  // `rearm` outcome under the current `corr`. A tail-N bound would drop it
  // behind the phase's lifecycle traffic and the cap would fail OPEN.
  appendEvent(dir, { phase: 9, family: 'lifecycle', event: ANCHOR, sha: 'abc1234', ts: at(0) });
  appendEvent(dir, { phase: 9, family: 'outcome', event: 'rearm', detail: 'risk_surface', ts: at(1) });
  for (let i = 0; i < 40; i++) billed(dir, `p${i}`, 'cad-executor', 2 + i, 3 + i, 1000);
  const r = run(dir, ['trace', 'render', '--phase', '9']);
  const rearm = r.outcomes.filter((e) => e.event === 'rearm' && e.corr === r.corr);
  assert.equal(rearm.length, 1);
  assert.equal(rearm[0].detail, 'risk_surface');
});

// --- the provider-spend fold (CST-04) ----------------------------------------
//
// The cross-model panel's cost reaches the CLI response FOLDED, for the same
// reason the raw array is withheld: 293 `provider/request` events sit on this
// repository's own record and the response is read into a model's context. It
// is a different denomination from `roles.tokens` - an input+output count off
// the wire against a host-reported final-window proxy - so it never reaches a
// `roles` total (D-01), and a call whose event carried no usage raises
// `unrecorded` rather than folding in as a zero (D-11).

/**
 * One `provider/request` event `m` minutes in, with or without a usage pair.
 * `extra` overrides the two fields the fold SELECTS on - the seam writes this
 * same event shape for its other two commands and for a call it refused before
 * sending anything, and those are what must not be priced as reviews.
 */
function provider(dir, m, usage, extra) {
  appendEvent(dir, {
    phase: 9, family: 'provider', event: 'request', command: 'review',
    provider: 'openai', outcome: 'ok', ts: at(m), ...(usage ? { usage } : {}),
    ...extra,
  });
}

// --- what a dispatch COST: --tokens, --role, --read --------------------------

/** The trace file's exact bytes, or null when it does not exist yet. */
function traceBytes(dir) {
  try { return readFileSync(tracePath(dir), 'utf8'); } catch { return null; }
}

test('seam: --raised rides an adjudication event as a NUMBER', (t) => {
  const dir = root(t);
  const r = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 0 survivors; voices openai',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised', '9']);
  assert.equal(r.ok, true);
  assert.equal(r.written, true);
  const [e] = lines(dir);
  assert.equal(e.raised, 9);
  // A NUMBER for the same reason `--tokens` is one: the kill count is summed
  // by trace suggest without type-checking it first.
  assert.equal(typeof e.raised, 'number');
  assert.match(traceBytes(dir), /"raised":9/);
});

test('seam: --raised 0 is a recorded figure, not an omission', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 0 survivors',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised', '0']);
  const [e] = lines(dir);
  assert.equal(e.raised, 0);
  // `0 of 0` and "nobody recorded it" are different fires, and this key is what
  // separates them: an omitted `raised` reads downstream as UNKNOWN.
  assert.ok('raised' in e);
});

test('seam: an append with no --raised is byte-identical to today\'s', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 2 survivors',
    '--survivors', '2', '--downgraded', '0', '--refuted', '0']);
  const [e] = lines(dir);
  assert.equal('raised' in e, false, JSON.stringify(e));
});

test('seam: a malformed --raised appends NOTHING at all', (t) => {
  const dir = root(t);
  // No comma-grouping exception here, unlike `--tokens`: a finding count is
  // never PRINTED grouped, so `1,234` is a typo rather than a transcription.
  for (const bad of ['abc', '-1', '1.5', '', '1,234']) {
    const before = traceBytes(dir);
    const r = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
      '--event', 'adjudication', '--detail', 'plan: 0 survivors',
      '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised', bad]);
    assert.equal(r.ok, false, bad);
    assert.equal(r.reason, 'bad-args', bad);
    assert.equal(traceBytes(dir), before, bad);
  }
  assert.equal(traceBytes(dir), null);
  // A bare `--raised` (parsed as boolean true) is refused the same way.
  const bare = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised']);
  assert.equal(bare.ok, false);
  assert.equal(bare.reason, 'bad-args');
  assert.equal(traceBytes(dir), null);
});

// --- the settled counts, and the record they are recounted against (AC4) -----
//
// D-01's cross-check is between two INDEPENDENT artifacts: the committed
// `ADJUDICATION-*.json` and this receipt. The figures on the receipt are
// DERIVED by the `adjudication` seam and copied here by hand, so the receipt is
// where a mistyped one enters the record - and `.planning/trace.jsonl` is
// gitignored, so the trace is the local cross-check and the record is what
// carries custody. Every fixture below therefore builds its record by running
// the REAL seam rather than hand-writing the JSON: a check against a shape the
// writer never emits proves nothing about the writer.

/** A scratch git repo with `.planning/phases/<phase>/` and two commits. */
function fireRepo(t, phase = 2) {
  const repo = scratch('cad-fire-', t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  const dir = join(repo, '.planning');
  mkdirSync(join(dir, 'phases', String(phase)), { recursive: true });
  ensureRoadmap(dir);
  writeFileSync(join(repo, 'src.js'), 'let x = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  writeFileSync(join(repo, 'src.js'), 'let x = 2;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  return { repo, dir, base: git('rev-parse', 'HEAD~1'), head: git('rev-parse', 'HEAD') };
}

/** One voice, one finding per ruling, each ruling carrying what its arm needs.
 *
 *  Every finding here is raised at `high`, which is what makes the
 *  unconditional `fix_commit` below correct rather than incidental: the
 *  requirement `buildEntries` applies is gated on the RAISED severity, and high
 *  is one of the two it is gated to. A fixture raising at medium would have to
 *  drop the commit. */
function firePayload(rulings) {
  const findings = rulings.map((_, i) => ({
    file: 'src.js', line: i + 1, severity: 'high',
    claim: `claim ${i}`, failure_scenario: `scenario ${i}`,
  }));
  return {
    voices: [{
      voice: 'openai',
      model: 'gpt-5',
      returned: { findings },
      rulings: rulings.map((ruling, i) => ({
        finding: i,
        ruling,
        claim: `claim ${i}`,
        failure_scenario: `scenario ${i}`,
        ...(ruling === 'survived' ? { fix_commit: 'abcdef1' } : {}),
        ...(ruling === 'refuted'
          ? { counter_evidence: { file: 'src.js', line: 1, note: 'the branch is unreachable' } }
          : {}),
      })),
    }],
  };
}

/** Write one record through the REAL seam and answer its envelope. */
function fireRecord(repo, dir, { phase = 2, trigger = 'plan', discriminator = 'plan-1',
  round = 1, rulings, base = 'HEAD~1', head = 'HEAD' }) {
  const payload = join(repo, `payload-${trigger}-${discriminator}-${round}.json`);
  writeFileSync(payload, `${JSON.stringify(firePayload(rulings))}\n`);
  const args = ['adjudication', '--phase', String(phase), '--trigger', trigger,
    '--discriminator', discriminator, '--base', base, '--head', head,
    '--payload', payload, ...(round > 1 ? ['--round', String(round)] : [])];
  let stdout;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, ...args],
      { encoding: 'utf8', cwd: repo });
  } catch (e) { stdout = e.stdout; }
  const r = JSON.parse(stdout);
  assert.equal(r.ok, true, stdout);
  return r;
}

/** The receipt a settle point copies, minus the counts. The EVENT is a
 *  parameter because one arm below spawns a receipt carrying no settled figure
 *  at all, and that shape belongs on an event which settles nothing. `ends` is
 *  the range: a recount fixture passes its record's real base and head, since a
 *  `plan-<k>` record is only read for a receipt whose two ends match its ids. */
const receipt = (extra, event = 'adjudication', ends = { base: 'HEAD~1', head: 'deadbee' }) => [
  'trace', 'append', '--phase', '2',
  '--family', 'outcome', '--event', event, '--trigger', 'plan', '--plan', '1',
  '--base', ends.base, '--sha', ends.head, ...extra];

test('seam: the three settled counts ride an outcome event as NUMBERS', (t) => {
  const dir = root(t);
  const r = run(dir, receipt(['--survivors', '2', '--downgraded', '1', '--refuted', '6']));
  assert.equal(r.ok, true, JSON.stringify(r));
  const [e] = lines(dir);
  assert.deepEqual([e.survivors, e.downgraded, e.refuted], [2, 1, 6]);
  // NUMBERS, for the reason `--raised` beside them is one: a reader sums these
  // without type-checking them first.
  assert.deepEqual([typeof e.survivors, typeof e.downgraded, typeof e.refuted],
    ['number', 'number', 'number']);
  assert.match(traceBytes(dir), /"survivors":2/);
});

test('seam: a settled count of 0 is a recorded figure, an absent one omits the key', (t) => {
  const dir = root(t);
  run(dir, receipt(['--survivors', '0', '--downgraded', '0', '--refuted', '9']));
  const [e] = lines(dir);
  // `0 survivors of 9` and "nobody counted" are different fires, and the key is
  // what separates them - the same distinction `--turns` and `--raised` state.
  assert.equal(e.survivors, 0);
  assert.ok('survivors' in e);

  const other = root(t);
  // On `rearm` rather than `adjudication`: what this half proves is that an
  // append carrying no settled figure writes none of the keys, and a re-arm is
  // the shipped receipt that carries none by contract.
  run(other, receipt([], 'rearm'));
  const [bare] = lines(other);
  for (const key of ['survivors', 'downgraded', 'refuted', 'round']) {
    assert.equal(key in bare, false, `${key}: ${JSON.stringify(bare)}`);
  }
});

test('seam: a malformed settled count appends NOTHING at all', (t) => {
  for (const flag of ['--survivors', '--downgraded', '--refuted', '--round']) {
    const dir = root(t);
    // `--round` is not itself one of the three settled figures, so its receipts
    // carry one: the subject of every row here is the malformed VALUE, and a
    // settle receipt naming no figure at all is a different call entirely.
    const settle = flag === '--round' ? ['--survivors', '0'] : [];
    // No comma-grouping exception, unlike `--tokens`: a finding count is never
    // PRINTED grouped, so `1,234` is a typo rather than a transcription.
    for (const bad of ['abc', '-1', '1.5', '', '1,234']) {
      const r = run(dir, receipt([...settle, flag, bad]));
      assert.equal(r.ok, false, `${flag} ${bad}`);
      assert.equal(r.reason, 'bad-args', `${flag} ${bad}`);
      assert.equal(traceBytes(dir), null, `${flag} ${bad}`);
    }
    // `--round 0` is malformed for a flag whose rounds start at 1.
    if (flag === '--round') {
      assert.equal(run(dir, receipt([...settle, flag, '0'])).ok, false);
      assert.equal(traceBytes(dir), null);
    }
    // A bare flag (parsed as boolean true) is refused the same way.
    const r = run(dir, receipt([...settle, flag]));
    assert.equal(r.ok, false, flag);
    assert.equal(r.reason, 'bad-args', flag);
    assert.equal(traceBytes(dir), null, flag);
  }
});

test('recount: counts matching the record\'s rulings append normally', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  const written = fireRecord(repo, dir, { rulings: ['survived', 'refuted', 'downgraded', 'refuted'] });
  assert.deepEqual(written.counts, { raised: 4, survived: 1, downgraded: 1, refuted: 2 });
  const r = run(dir, receipt(['--survivors', '1', '--downgraded', '1', '--refuted', '2'], undefined, { base, head }));
  assert.equal(r.ok, true, JSON.stringify(r));
  const [e] = lines(dir);
  assert.deepEqual([e.survivors, e.downgraded, e.refuted], [1, 1, 2]);
});

test('recount: a --survivors one higher than the rulings is REFUSED, trace untouched', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  fireRecord(repo, dir, { rulings: ['survived', 'refuted', 'downgraded', 'refuted'] });
  // One receipt already on disk, so the assertion is that the file is
  // byte-identical afterwards rather than merely absent.
  run(dir, ['trace', 'append', '--phase', '2', '--family', 'lifecycle', '--event', 'phase_start']);
  const before = traceBytes(dir);

  const r = run(dir, receipt(['--survivors', '2', '--downgraded', '1', '--refuted', '2'], undefined, { base, head }));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'count-disagreement');
  // BOTH figures named: the one typed and the one the rulings count.
  assert.match(r.detail, /--survivors says 2/);
  assert.match(r.detail, /gives 1/);
  assert.match(r.detail, /ADJUDICATION-plan-plan-1\.json/);
  assert.equal(traceBytes(dir), before);
});

test('recount: the same call against a fire with NO record appends and stores the flags', (t) => {
  const { dir, base, head } = fireRepo(t);
  // The check is a cross-artifact guard, never a requirement that a record
  // exist: a fire predating the format, and the advisory arm that writes none,
  // both reach this arm.
  const r = run(dir, receipt(['--survivors', '2', '--downgraded', '1', '--refuted', '2'], undefined, { base, head }));
  assert.equal(r.ok, true, JSON.stringify(r));
  const [e] = lines(dir);
  assert.deepEqual([e.survivors, e.downgraded, e.refuted], [2, 1, 2]);
});

test('recount: a partial count set is stored unchecked - there is nothing to recount', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  fireRecord(repo, dir, { rulings: ['survived', 'refuted'] });
  const r = run(dir, receipt(['--survivors', '9'], undefined, { base, head }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(lines(dir)[0].survivors, 9);
});

test('recount: the ROUND decides which record is read, so a re-arm cannot pass on round one', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  // DIFFERENT rulings per round, which is what makes the round load-bearing:
  // against identical rounds a wrong resolution passes on a coincidence.
  fireRecord(repo, dir, { rulings: ['survived', 'refuted', 'refuted'] });
  fireRecord(repo, dir, { round: 2, rulings: ['downgraded', 'refuted'] });
  assert.deepEqual(
    readdirSync(join(dir, 'phases', '2', 'records')).filter((f) => f.startsWith('ADJUDICATION')).sort(),
    ['ADJUDICATION-plan-plan-1-r2.json', 'ADJUDICATION-plan-plan-1.json']);

  const two = ['--survivors', '0', '--downgraded', '1', '--refuted', '1'];
  const ok2 = run(dir, receipt([...two, '--round', '2'], undefined, { base, head }));
  assert.equal(ok2.ok, true, JSON.stringify(ok2));
  assert.equal(lines(dir)[0].round, 2);

  // The SAME figures with no --round resolve round ONE's record, whose rulings
  // are different - so the settle that forgot its round reddens instead of
  // passing against stale rulings.
  const before = traceBytes(dir);
  const bad = run(dir, receipt(two, undefined, { base, head }));
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.equal(bad.reason, 'count-disagreement');
  assert.equal(traceBytes(dir), before);
});

test('recount: a fire with no --plan resolves its record by trigger and head sha', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  // `/cad-debug`, `/cad-task` and `/cad-verify` fire without a plan, and their
  // discriminator is `<command>-<short head sha>` - so the receipt matches on
  // the trigger, the round and the head the discriminator ends with.
  fireRecord(repo, dir,
    { trigger: 'risk_surface', discriminator: `cad-task-${head.slice(0, 7)}`, rulings: ['refuted'] });
  const args = ['trace', 'append', '--phase', '2', '--family', 'outcome',
    '--event', 'gate_pass', '--trigger', 'risk_surface', '--base', base, '--sha', head];
  const bad = run(dir, [...args, '--survivors', '1', '--downgraded', '0', '--refuted', '0']);
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.equal(bad.reason, 'count-disagreement');
  assert.equal(traceBytes(dir), null);

  const good = run(dir, [...args, '--survivors', '0', '--downgraded', '0', '--refuted', '1']);
  assert.equal(good.ok, true, JSON.stringify(good));
});

test('recount: a record that is not readable as JSON is refused, never appended past', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  const written = fireRecord(repo, dir, { rulings: ['survived'] });
  // Truncated or edited - which is the tampering the cross-check exists to
  // surface, so appending a figure nothing can check would bury it.
  const file = join(dir, written.record);
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, 40));
  const r = run(dir, receipt(['--survivors', '1', '--downgraded', '0', '--refuted', '0'], undefined, { base, head }));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-record');
  assert.equal(traceBytes(dir), null);
});

// --- a record named by its range (D-03, D-12, D-13) ---------------------------
//
// A fire over a committed range is filed under `<short base>-<short head>`, and
// a receipt resolves only the record with its own two ends. Three commits give
// three ranges: A..B and B..C differ at both ends, A..C and B..C share a head.

/** fireRepo plus a third commit, answering the three full shas A, B and C. */
function rangeRepo(t) {
  const { repo, dir } = fireRepo(t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
  writeFileSync(join(repo, 'src.js'), 'let x = 3;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'third');
  const [a, b, c] = ['HEAD~2', 'HEAD~1', 'HEAD'].map((ref) => git('rev-parse', ref));
  return { repo, dir, a, b, c };
}

/** The discriminator a range fire composes from its two ends. */
const rangeName = (base, head) => `${base.slice(0, 7)}-${head.slice(0, 7)}`;

/** A per-plan risk_surface settle receipt over base..head with the three counts. */
const rangeReceipt = (base, head, [s, d, r], extra = []) => ['trace', 'append', '--phase', '2',
  '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface', '--plan', '1',
  '--base', base, '--sha', head, '--survivors', String(s), '--downgraded', String(d),
  '--refuted', String(r), ...extra];

test('range: two round-1 fires of one plan resolve each receipt to its own range\'s record', (t) => {
  const { repo, dir, a, b, c } = rangeRepo(t);
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(a, b),
    base: a, head: b, rulings: ['survived', 'refuted'] });
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(b, c),
    base: b, head: c, rulings: ['downgraded', 'downgraded', 'refuted'] });
  const first = [1, 0, 1];
  const second = [0, 2, 1];

  assert.equal(run(dir, rangeReceipt(a, b, first)).ok, true);
  const wrong1 = run(dir, rangeReceipt(a, b, second));
  assert.equal(wrong1.reason, 'count-disagreement', JSON.stringify(wrong1));
  assert.match(wrong1.detail, new RegExp(rangeName(a, b)));

  assert.equal(run(dir, rangeReceipt(b, c, second)).ok, true);
  const wrong2 = run(dir, rangeReceipt(b, c, first));
  assert.equal(wrong2.reason, 'count-disagreement', JSON.stringify(wrong2));
  assert.match(wrong2.detail, new RegExp(rangeName(b, c)));
});

test('range: a receipt whose two ends match no record appends with its counts unchecked', (t) => {
  const { repo, dir, a, b, c } = rangeRepo(t);
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(a, b),
    base: a, head: b, rulings: ['survived'] });
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(b, c),
    base: b, head: c, rulings: ['refuted'] });
  const r = run(dir, rangeReceipt(a, c, [7, 0, 0]));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(lines(dir)[0].survivors, 7);
});

test('range: two ranges sharing a head each resolve their own record, never by the head alone', (t) => {
  const { repo, dir, a, b, c } = rangeRepo(t);
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(a, c),
    base: a, head: c, rulings: ['survived', 'survived'] });
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(b, c),
    base: b, head: c, rulings: ['refuted'] });
  assert.equal(run(dir, rangeReceipt(a, c, [2, 0, 0])).ok, true);
  assert.equal(run(dir, rangeReceipt(a, c, [0, 0, 1])).reason, 'count-disagreement');
  assert.equal(run(dir, rangeReceipt(b, c, [0, 0, 1])).ok, true);
  assert.equal(run(dir, rangeReceipt(b, c, [2, 0, 0])).reason, 'count-disagreement');
});

test('range: a legacy plan-1 record is read only for a receipt whose two ends match its ids', (t) => {
  const { repo, dir, a, b, c } = rangeRepo(t);
  // the old grammar beside the new: plan-1 stores A..B, and a second fire of plan 1 runs over B..C
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: 'plan-1',
    base: a, head: b, rulings: ['survived'] });
  const other = run(dir, rangeReceipt(b, c, [0, 0, 5]));
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.equal(lines(dir)[0].refuted, 5);

  const own = run(dir, rangeReceipt(a, b, [0, 0, 5]));
  assert.equal(own.reason, 'count-disagreement', JSON.stringify(own));
  assert.match(own.detail, /ADJUDICATION-risk_surface-plan-1\.json/);
  assert.equal(run(dir, rangeReceipt(a, b, [1, 0, 0])).ok, true);
});

test('range: a `<base>-<head>-r2` record is never a range record, with or without --round 2', (t) => {
  const { repo, dir, a, b } = rangeRepo(t);
  fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(a, b),
    base: a, head: b, round: 2, rulings: ['survived'] });
  for (const extra of [[], ['--round', '2']]) {
    const r = run(dir, rangeReceipt(a, b, [0, 0, 4], extra));
    assert.equal(r.ok, true, `${JSON.stringify(extra)}: ${JSON.stringify(r)}`);
    assert.equal(lines(dir).at(-1).refuted, 4);
  }
});

// --- the fix pass is a SECOND executor bracket under the same key (AC5) -----
//
// `workflows/execute.md`'s blocking FAIL arm dispatches a continuation
// `cad-executor` under the plan's OWN worker key `<k>`, so the fix lands inside
// a second bracket for that key instead of in the coordinator's own turn. This
// is the proof of that, on a fixture phase built in-test - `fireRepo` already
// returns an `mkdtempSync` git repo carrying `.planning/phases/<phase>/`, so no
// phase directory is checked in (phase-1 D-16) - and driven through the REAL
// seams, never by hand-writing JSON lines, for the reason this section's own
// comment states: a check against a shape the writer never emits proves nothing
// about the writer.
//
// WHAT IT DOES NOT PROVE (phase-1 D-05). It shows that a WORKER authored the
// commit inside its own bracket. It does NOT show that nothing else wrote: a
// coordinator `Edit` landing in the same window would not be caught here, and
// nothing else would catch it either, because `.planning/reads.jsonl` records
// only the five read-shaped tools (`hooks/hooks.json` matches
// `Read|Grep|Glob|Bash|NotebookRead`, and `lib/read-trace.mjs`'s
// `RECORDED_TOOLS` is the same five) and so structurally cannot show a write.
// That is the accepted weakness, recorded rather than papered over.

test('seam: a bare --plan, --sha or --base still appends, key omitted', (t) => {
  // The OTHER half of D-05, pinned beside the refusal above so the two
  // dispositions this one body runs cannot silently collapse into each other.
  // These three declare `bare: 'fallback'`: the flag reads as absent and the
  // caller's own key-omission answers.
  const dir = root(t);
  const appended = run(dir, ['trace', 'append', '--phase', '4', '--family', 'outcome',
    '--event', 'rearm', '--trigger', 'diff', '--plan', '--sha', '--base']);
  assert.equal(appended.ok, true, JSON.stringify(appended));
  const [e] = lines(dir);
  for (const k of ['plan', 'sha', 'base']) assert.equal(k in e, false, JSON.stringify(e));
  // The trigger still rides, so this is the fallback arm and not a refusal that happened to write nothing.
  assert.equal(e.trigger, 'diff');
});

test('seam: --trigger stores the review trigger an event belongs to, as a string', (t) => {
  // GAT-04/D-12: an `outcome` receipt is only joinable to the fire that
  // produced it if the trigger it names is STRUCTURED. Measured on this
  // repository's 35 `outcome/adjudication` events the trigger is spelled four
  // different ways inside the free-text `--detail`, and lib/trace-suggest.mjs
  // discards that text entirely.
  const dir = root(t);
  const r = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication', '--plan', '2', '--trigger', 'risk_surface',
    '--survivors', '1', '--downgraded', '0', '--refuted', '0',
    '--detail', 'risk_surface plan-2: 1 survivor']);
  assert.equal(r.ok, true, JSON.stringify(r));
  const [e] = lines(dir);
  assert.equal(e.trigger, 'risk_surface');
  assert.equal(typeof e.trigger, 'string');
  // Beside `--detail`, never instead of it: the detail stays the human's line
  // and lib/trace-suggest.mjs still parses its own trigger out of it.
  assert.equal(e.detail, 'risk_surface plan-2: 1 survivor');
  assert.equal(e.plan, '2');
});

test('seam: --trigger is stored VERBATIM, trimmed, with no vocabulary of its own', (t) => {
  // Event-agnostic like every other flag IN THIS SEAM: planning/trace.mjs
  // couples no flag to an event NAME and mints no refusal keyed to one. A
  // trigger the seam does not recognise is the caller's business, exactly as
  // `--reviewer` treats a backend name.
  //
  // The sentence is about the SEAM and not about the CLI in front of it. The
  // argument door in planning.mjs does know three event names - it refuses a
  // settle receipt carrying none of the figures it settles on, off
  // lib/arg-contract.mjs's `PRESENCE_RULES` - which is why the call below
  // carries all three. The two layers are the point: the seam stays
  // event-agnostic, the declaration at the door holds the event knowledge.
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'gate_pass', '--survivors', '0', '--downgraded', '0', '--refuted', '0',
    '--trigger', '  risk_surface  ']);
  assert.equal(lines(dir)[0].trigger, 'risk_surface');
});

test('seam: a bare or blank --trigger appends NOTHING at all', (t) => {
  // A bare flag parses as boolean `true` and would store the literal `true` as
  // a trigger name - a receipt that joins to a fire nobody made, which is worse
  // than the missing field it stands in for. Nothing is appended, the rule
  // `--tokens`, `--raised` and `--reviewer` already hold.
  const dir = root(t);
  for (const args of [['--trigger'], ['--trigger', ''], ['--trigger', '  ']]) {
    const r = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
      '--event', 'adjudication', '--plan', '2',
      '--survivors', '0', '--downgraded', '0', '--refuted', '0', ...args]);
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.equal(r.reason, 'bad-args', JSON.stringify(args));
  }
  assert.equal(traceBytes(dir), null);
});

test('seam: an append with no --trigger is byte-identical to today\'s', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 2 survivors',
    '--survivors', '2', '--downgraded', '0', '--refuted', '0']);
  const [e] = lines(dir);
  assert.equal('trigger' in e, false, JSON.stringify(e));
});

// --- --anchor: the window a receipt settles, when the run has moved past it ---
//
// `correlationId` derives a run's id off the phase's NEWEST
// `lifecycle/phase_start`, so a settlement written after a phase re-anchored is
// stamped with the new window and can never settle the fire that ran under the
// old one - GH-227 Case A, repaired today by hand-appending the line.
// `renderEvent` already prefers an explicit non-empty `corr`, so the whole of
// the fix is a flag that supplies one.

/** A settle receipt for phase 1, plus whatever extra args a case needs. */
const settle = (...extra) => ['trace', 'append', '--phase', '1', '--family', 'outcome',
  '--event', 'gate_pass', '--trigger', 'risk_surface', '--plan', '1',
  '--base', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  '--sha', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  '--survivors', '0', '--downgraded', '0', '--refuted', '0', ...extra];

/** A phase whose window has already re-anchored: two `phase_start` lines. */
function reAnchored(t) {
  const dir = root(t);
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'aaa1111' });
  appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'phase_start', sha: 'bbb2222' });
  return dir;
}

test('seam: --anchor stamps the receipt with the window it names, not the newest one', (t) => {
  const dir = reAnchored(t);
  const r = run(dir, settle('--anchor', 'aaa1111'));
  assert.equal(r.ok, true, JSON.stringify(r));
  const e = lines(dir).at(-1);
  // The VALUE is a sha and the id is DERIVED from it, through the one
  // derivation in the tree - so a receipt can only ever name a window of the
  // phase it already declares.
  assert.equal(e.corr, '1-aaa1111');
  assert.equal(correlationId(dir, 1), '1-bbb2222', 'the newest anchor is still the run\'s own');
});

test('seam: the same receipt WITHOUT --anchor takes the newest anchor, as it always did', (t) => {
  const dir = reAnchored(t);
  assert.equal(run(dir, settle()).ok, true);
  const e = lines(dir).at(-1);
  assert.equal(e.corr, '1-bbb2222');
});

test('seam: a bare or blank --anchor appends NOTHING at all', (t) => {
  // The `--trigger` disposition and for its reason: a blank anchor would read
  // as "no anchor" while the caller believes the receipt was bound to a window.
  const dir = root(t);
  for (const extra of [['--anchor'], ['--anchor', ''], ['--anchor', '  ']]) {
    const r = run(dir, settle(...extra));
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.equal(r.reason, 'bad-args', JSON.stringify(extra));
  }
  assert.equal(traceBytes(dir), null);
});

test('seam: render still lists the flagged event - the pre-anchor repair leaves it alone', (t) => {
  // D-11: the repair at lib/trace.mjs fires only where `e.corr === <phase>`,
  // the BARE form, so an event carrying an explicit earlier id is not rewritten
  // forward onto the newest anchor - which is the one way shape (a) could have
  // been silently undone by a reader.
  const dir = reAnchored(t);
  assert.equal(run(dir, settle('--anchor', 'aaa1111')).ok, true);
  const rendered = run(dir, ['trace', 'render', '--phase', '1', '--events']);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  const receipt = rendered.events.find((e) => e.event === 'gate_pass');
  assert.ok(receipt, 'the flagged receipt vanished from the phase render');
  assert.equal(receipt.corr, '1-aaa1111');
});

test('seam: --anchor rides no other event - an append without it is byte-identical', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 2 survivors',
    '--survivors', '2', '--downgraded', '0', '--refuted', '0']);
  const [e] = lines(dir);
  assert.equal(e.corr, '1', 'no anchor at all still derives the phase-only form');
});

// --- --authorization-id: which human answer a receipt descends from -----------
//
// One authorization applied to two ranges is two receipts by construction, and
// nothing on either said they came from one decision (GH-220). The id is MINTED
// by the coordinator when the engineer answers, never derived from the reason
// text: measured over nine shipped `outcome/override` events, grouping by exact
// `--detail` text collapses the two duplicate pairs and misses the trio of
// three distinct texts written on one standing authorization (D-02).

/** An override receipt over one range, plus whatever extra args a case needs. */
const override = (sha, ...extra) => ['trace', 'append', '--phase', '1', '--family', 'outcome',
  '--event', 'override', '--trigger', 'risk_surface', '--plan', '1',
  '--base', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '--sha', sha,
  '--survivors', '1', '--downgraded', '0', '--refuted', '0',
  '--detail', 'the engineer accepted the risk', ...extra];

const HEAD_A = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HEAD_B = 'cccccccccccccccccccccccccccccccccccccccc';

test('seam: two receipts on ONE authorization carry the same id', (t) => {
  const dir = root(t);
  assert.equal(run(dir, override(HEAD_A, '--authorization-id', 'auth-7')).ok, true);
  assert.equal(run(dir, override(HEAD_B, '--authorization-id', 'auth-7')).ok, true);
  const [first, second] = lines(dir);
  assert.equal(first.authorization_id, 'auth-7');
  assert.equal(second.authorization_id, 'auth-7');
  // The two are still DIFFERENT receipts over different ranges: the id labels
  // the pair, it does not merge them.
  assert.notEqual(first.sha, second.sha);
});

test('seam: two receipts on TWO authorizations carry different ids', (t) => {
  const dir = root(t);
  assert.equal(run(dir, override(HEAD_A, '--authorization-id', 'auth-7')).ok, true);
  assert.equal(run(dir, override(HEAD_B, '--authorization-id', 'auth-8')).ok, true);
  const [first, second] = lines(dir);
  assert.notEqual(first.authorization_id, second.authorization_id);
});

test('seam: an append with no --authorization-id carries NO such key at all', (t) => {
  // Absence, never an empty string: every event written before this flag
  // existed carries no key, and a stored `''` would read as a labelled one.
  const dir = root(t);
  assert.equal(run(dir, override(HEAD_A)).ok, true);
  const [e] = lines(dir);
  assert.equal('authorization_id' in e, false, JSON.stringify(e));
});

test('seam: a bare or blank --authorization-id appends NOTHING at all', (t) => {
  // The `--agent-id` disposition and for its reason: a blank id would read as
  // "no id" while the caller believes the receipt was labelled.
  const dir = root(t);
  for (const extra of [['--authorization-id'], ['--authorization-id', ''],
    ['--authorization-id', '  ']]) {
    const r = run(dir, override(HEAD_A, ...extra));
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.equal(r.reason, 'bad-args', JSON.stringify(extra));
  }
  assert.equal(traceBytes(dir), null);
});

test('seam: the authorization id is stored TRIMMED - a padded copy is one decision', (t) => {
  const dir = root(t);
  assert.equal(run(dir, override(HEAD_A, '--authorization-id', '  auth-7  ')).ok, true);
  assert.equal(lines(dir)[0].authorization_id, 'auth-7');
});

// --- trace close: the CLOSE half in one subcommand ---------------------------
//
// Ten dispatch moments used to restate two alternative `trace append` spellings
// each - twenty lines of prose stating the family and picking the event name.
// `trace close` takes both off the site: the family is fixed and the arm is
// inferred from `--detail`.

// --- the OTHER term the bill is made of: --turns (MSR-01) --------------------
//
// A run's price is turns times window, and the record carried only what a
// worker RETURNED. `--turns` is the tool-call count on the same subagent return
// `--tokens` is read off, so the two travel together at every close site.

// --- the THIRD figure on the same return: --duration-ms (TRC-02) -------------
//
// How long the WORKER took, which is not the dispatch-to-close span renderTrace
// derives off the two timestamps: that one includes the orchestrator's own time
// between the two writes. The flag takes the host's own formatted spelling
// because that is the only one an orchestrator can copy off a return.

// --- --detail-file: the path transport for a caller-derived detail -----------
//
// `--detail "<text>"` puts the value inside a double-quoted shell word, so a
// detail carrying `$(...)` or a backtick executes before Node starts - and a
// close detail is exactly the caller-derived kind (a reviewer's verdict, a
// worker's reason for coming back). The path transport is the fix; the inline
// form stays for a human typing at a shell. The reader and its four refusals
// live in lib/text-flag-file.mjs and are unit-tested there; these rows assert
// what the SEAM does with them - above all that a refusal appends nothing.

/** A file holding `body` inside the planning root, and its path. */
function valueFile(dir, body, name = 'detail.txt') {
  const file = join(dir, name);
  writeFileSync(file, body);
  return file;
}

test('seam: --detail-file carries a detail no shell could expand', (t) => {
  const dir = root(t);
  const payload = 'reviewer said $(touch /tmp/cad-trace-should-not-exist) and `id`';
  const r = run(dir, ['trace', 'append', '--phase', '4', '--family', 'outcome',
    '--event', 'adjudication', '--survivors', '0', '--downgraded', '0', '--refuted', '0',
    '--detail-file', valueFile(dir, `${payload}\n`)]);
  assert.equal(r.ok, true);
  // Byte-equal to the file's trimmed contents: nothing between the file and the
  // record may touch the value.
  assert.equal(lines(dir)[0].detail, payload);
  assert.equal(existsSync('/tmp/cad-trace-should-not-exist'), false, 'the payload executed');
});

test('seam: --detail-file and --detail write the SAME record for the same value', (t) => {
  const dir = root(t);
  const text = 'came back empty';
  run(dir, ['trace', 'append', '--phase', '4', '--family', 'outcome', '--event', 'uat_verdict', '--plan', '1',
    '--detail', text]);
  run(dir, ['trace', 'append', '--phase', '4', '--family', 'outcome', '--event', 'uat_verdict', '--plan', '2',
    '--detail-file', valueFile(dir, text)]);
  const [inline, viaFile] = lines(dir);
  assert.equal(viaFile.detail, inline.detail);
  assert.equal(viaFile.event, inline.event);
});

test('seam: every --detail-file refusal is bad-args and appends NOTHING at all', (t) => {
  const dir = root(t);
  const present = valueFile(dir, 'a real detail');
  const cases = [
    // valueless: `--detail-file "$F"` with F unset parses as boolean true
    { name: 'valueless', args: ['--detail-file'] },
    { name: 'missing path', args: ['--detail-file', join(dir, 'absent.txt')] },
    { name: 'empty file', args: ['--detail-file', valueFile(dir, '\n \n', 'blank.txt')] },
    { name: 'both forms', args: ['--detail', 'from the flag', '--detail-file', present] },
  ];
  for (const c of cases) {
    const r = run(dir, ['trace', 'append', '--phase', '4', '--family', 'lifecycle',
      '--event', 'return', '--plan', '1', ...c.args]);
    assert.equal(r.ok, false, c.name);
    assert.equal(r.reason, 'bad-args', c.name);
    assert.equal(traceBytes(dir), null, `${c.name} wrote to the record`);
  }
});

test('seam: an UNREADABLE --detail-file is refused and NAMES the read error', (t) => {
  const dir = root(t);
  const file = valueFile(dir, 'a real detail');
  chmodSync(file, 0o000);
  try {
    // Running as root defeats the mode bits; the row would then assert nothing.
    try { accessSync(file, constants.R_OK); return; } catch { /* not root, carry on */ }
    const r = run(dir, ['trace', 'append', '--phase', '4', '--family', 'outcome', '--event', 'uat_verdict', '--plan', '1', '--detail-file', file]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad-args');
    assert.match(String(r.detail), /EACCES/, 'the read error was swallowed');
    assert.equal(traceBytes(dir), null);
  } finally {
    chmodSync(file, 0o600);
  }
});

// --- --read-file: the same comma grammar through the path transport ----------

// --- per-role totals ----------------------------------------------------------

// --- per-role TURNS, and their own unrecorded counter (MSR-01, D-03) ---------

// --- two writers, one bracket: the worker-key dedup (TRC-03) -----------------
//
// The host's `SubagentStop` hook and the orchestrator's hand-written `trace
// close` both close a dispatch, and neither may assume it ran first. The replay
// guard cannot fold them - it keys on the millisecond, which two independent
// writers never share - so the dedup is on the worker key.

const DISP = '2026-08-20T10:00:00.000Z';
const SHUT = '2026-08-20T10:05:00.000Z';
/** The figureless writer's close: a bracket and nothing else. */
const bare = { phase: 5, family: 'lifecycle', event: 'return', plan: 'p', role: 'cad-executor', ts: SHUT };
/** The writer that read the return: every figure, and the checkpoint arm. */
const rich = {
  phase: 5, family: 'lifecycle', event: 'checkpoint', plan: 'p', role: 'cad-executor', ts: SHUT,
  tokens: 1200, turns: 9, duration_ms: 83000, detail: 'needs a decision',
};

/** One dispatch closed twice, in the order the two closes are given. */
function twice(t, first, second) {
  const dir = root(t);
  appendEvent(dir, { phase: 5, family: 'lifecycle', event: 'dispatch', plan: 'p', role: 'cad-executor', ts: DISP });
  appendEvent(dir, first);
  appendEvent(dir, second);
  return renderTrace(dir, 5);
}

// --- the producer census ------------------------------------------------------
//
// A regression guard: the two families are written from prose, so a prose edit could delete their writers and
// every other test would stay green. It also holds the prose to the record that remains: the one lifecycle
// event prose writes is the phase anchor, and nothing closes a worker.

/** Every shipped prose surface a `trace append` invocation may live in. */
function proseSurfaces() {
  /** @param {string[]} parts @param {(n: string) => boolean} keep */
  const filesIn = (parts, keep) => {
    const dir = join(REPO, ...parts);
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return entries.filter((d) => d.isFile() && keep(d.name)).map((d) => join(dir, d.name));
  };
  const md = (n) => n.endsWith('.md');
  const skillDirs = (() => {
    try {
      return readdirSync(join(REPO, 'skills'), { withFileTypes: true })
        .filter((d) => d.isDirectory()).map((d) => join(REPO, 'skills', d.name, 'SKILL.md'));
    } catch { return []; }
  })();
  return [
    ...filesIn(['cadence-core', 'workflows'], md),
    ...filesIn(['cadence-core', 'references'], md),
    ...filesIn(['agents'], md),
    ...skillDirs,
  ].filter((f) => { try { readFileSync(f, 'utf8'); return true; } catch { return false; } });
}

/** Each `trace <verb>` invocation's `--family` and `--event`, with shell continuations joined. @param {string} text @param {string} verb */
function traceCalls(text, verb) {
  const joined = text.replace(/\\\r?\n\s*/g, ' ');
  const flag = (line, name) => { const m = new RegExp(`--${name}\\s+(\\S+)`).exec(line); return m ? m[1] : null; };
  const call = new RegExp(`\\btrace\\s+${verb}\\b`);
  return joined.split('\n').filter((line) => call.test(line) && line.includes('planning.mjs'))
    .map((line) => ({ family: flag(line, 'family'), event: flag(line, 'event') }));
}

test('census: every trace family has a prose producer, lifecycle writes only the anchor, and nothing closes a worker', () => {
  const producers = new Map(FAMILIES.map((f) => [f, []]));
  for (const file of proseSurfaces()) {
    const where = relative(REPO, file);
    const text = readFileSync(file, 'utf8');
    for (const a of traceCalls(text, 'append')) {
      assert.ok(FAMILIES.includes(String(a.family)), `${where}: --family ${a.family} is not one of ${FAMILIES.join(', ')}`);
      if (a.family === 'lifecycle') assert.equal(a.event, ANCHOR, `${where}: a lifecycle append writes --event ${a.event}`);
      producers.get(String(a.family)).push(where);
    }
    assert.equal(traceCalls(text, 'close').length, 0, `${where}: runs \`trace close\`, which is gone`);
  }
  for (const [family, where] of producers) assert.ok(where.length > 0, `no prose surface writes the ${family} family`);
});

// --- the committed fixture: what the readers say about it TODAY -------------
//
// `fixtures/verbatim.trace.jsonl` is verbatim's own run record, copied
// byte-for-byte out of a Rust project with no Cadence history and committed
// unredacted (D-12). It is the calibration input for every reader change in
// this phase, and this test is what makes "a trace written before this phase is
// unchanged in both readers" falsifiable rather than hopeful.
//
// The values are LITERALS, measured before the coordinator work landed. Deriving
// them from the fixture would be a self-comparison: it would go green on the day
// the renderer started reading the file differently, which is the one day it
// exists to fail. Scoped to phase 1 because that is the phase every acceptance
// criterion in this phase names.
//
// Two of these values are load-bearing beyond their arithmetic. The unpaired
// `cad-reviewer` row is what the read-time pre-anchor repair MOVED, and is the
// only rendered figure it moved: 17 of these events were written before the
// phase's anchor and carried the bare `1`, so their worker keys sat in a
// namespace of their own, and the 12:24:57 dispatch was stranded there. Joined
// to `1-573f325`, that dispatch pairs with the first post-anchor reviewer close
// and the 13:51:44 dispatch is the one left open instead - same count, same
// role, same tokens. Every `roles` figure above is byte-identical to what it was
// before the repair, and a changed one would mean the repair moved accounting,
// which it must not (D-06). And the one `unrecorded` reviewer dispatch is the
// bracket that contributes no span at all to any residue, because it never
// closed.

const MIN = 60000;
/** An ISO timestamp `m` minutes after a fixed origin. */
const at = (m) => new Date(Date.UTC(2026, 7, 12, 10, 0, 0) + m * MIN).toISOString();

const cyc = (m) => new Date(Date.UTC(2026, 7, 12, 10, m)).toISOString();
const cycEv = (corr, m, event, extra = {}) => ({ corr, phase: 1, ts: cyc(m), family: 'lifecycle', event, ...extra });
const FIRST = [
  cycEv('1-aaa1111', 0, ANCHOR, { sha: 'aaa1111' }),
  cycEv('1-aaa1111', 1, 'dispatch', { plan: '1', role: 'cad-executor' }),
  cycEv('1-aaa1111', 5, 'return', { plan: '1', tokens: 900000 }),
];
const MARKER = { corr: '', ts: cyc(10), family: 'lifecycle', event: CYCLE };
const SECOND = [
  cycEv('1-bbb2222', 11, ANCHOR, { sha: 'bbb2222' }),
  cycEv('1-bbb2222', 12, 'dispatch', { plan: '1', role: 'cad-planner' }),
  cycEv('1-bbb2222', 15, 'return', { plan: '1', tokens: 200 }),
];

/** A stamped root whose trace is exactly these events, one line each. */
function traced(t, events) {
  const dir = root(t);
  mkdirSync(recordsDir(dir), { recursive: true });
  writeFileSync(tracePath(dir), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  return dir;
}

/** A render or a CLI answer with its root's paths taken out, so two roots' answers compare. */
const unrooted = (dir, v) => JSON.parse(JSON.stringify(v).replaceAll(dir, '<root>'));

test('cycle boundary: a phase-scoped render holds only the events after the newest marker, an unscoped one holds all', (t) => {
  const dir = traced(t, [...FIRST, MARKER, ...SECOND]);
  const only = traced(t, SECOND);
  const r = renderTrace(dir, 1);
  assert.deepEqual(r.events.map((e) => e.corr), ['1-bbb2222', '1-bbb2222', '1-bbb2222']);
  assert.deepEqual(r.counts, { lifecycle: 3, outcome: 0 });
  assert.equal(r.corr, '1-bbb2222', 'the anchor taken is the one after the marker');
  assert.deepEqual(unrooted(dir, r), unrooted(only, renderTrace(only, 1)));
  const all = renderTrace(dir);
  assert.equal(all.events.length, FIRST.length + 1 + SECOND.length);
  assert.deepEqual(all.counts, { lifecycle: 7, outcome: 0 });
});

test('cycle boundary: an anchor only before the marker leaves a phase-scoped read on the bare id', (t) => {
  const dir = traced(t, [...FIRST, MARKER, ...SECOND.slice(1)]);
  const r = renderTrace(dir, 1);
  assert.equal(r.corr, '1');
  assert.equal(r.events.length, 2);
});

test('cycle boundary: trace render --phase 1 answers as on a record of the later cycle alone', (t) => {
  const dir = traced(t, [...FIRST, MARKER, ...SECOND]);
  const only = traced(t, SECOND);
  const marked = run(dir, ['trace', 'render', '--phase', '1', '--events']);
  assert.equal(marked.ok, true);
  assert.deepEqual(unrooted(dir, marked), unrooted(only, run(only, ['trace', 'render', '--phase', '1', '--events'])));
});

test('cycle boundary: with the marker line removed the render still reads both cycles\' phase 1', (t) => {
  const dir = traced(t, [...FIRST, ...SECOND]);
  const rendered = run(dir, ['trace', 'render', '--phase', '1', '--events']);
  assert.equal(rendered.corr, '1-bbb2222');
  assert.equal(rendered.events.length, 6);
});

// D-22: the writer's `correlationId` stops at the same marker the reader does. Between a new cycle's marker and
// that phase's own `phase_start`, the writer stamped the old cycle's `1-aaa1111` while the reader answered `1`.

test('cycle boundary: a rearm written before the new cycle\'s anchor is counted by the re-arm cap\'s read', (t) => {
  const dir = traced(t, [...FIRST, MARKER]);
  const wrote = run(dir, ['trace', 'append', '--phase', '1', '--family', 'outcome', '--event', 'rearm',
    '--trigger', 'plan', '--plan', '1', '--base', 'aaa1111', '--sha', 'ccc3333', '--detail', 'plan']);
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  const r = run(dir, ['trace', 'render', '--phase', '1']);
  // the filter references/triage-gate-blocking.md's cap runs on this payload
  const rearms = r.outcomes.filter((o) => o.event === 'rearm' && o.trigger === 'plan' && o.corr === r.corr && (o.plan ?? '') === '1');
  assert.equal(rearms.length, 1, `render corr ${r.corr}, outcomes ${JSON.stringify(r.outcomes)}`);
});

test('cycle boundary: an event written and a phase-scoped render in the same window carry the same corr', (t) => {
  const dir = traced(t, [...FIRST, MARKER]);
  const wrote = appendEvent(dir, { phase: 1, family: 'lifecycle', event: 'dispatch', plan: '1', role: 'cad-planner', ts: cyc(12) });
  assert.equal(wrote.written, true, JSON.stringify(wrote));
  const r = renderTrace(dir, 1);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].corr, r.corr);
  assert.equal(r.corr, '1');
});
