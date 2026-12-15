import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  mkdirSync, writeFileSync, readFileSync, appendFileSync, readdirSync, renameSync,
  existsSync, chmodSync, accessSync, constants,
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
import { scratch, stampState, writeSprint } from './planning.test.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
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

const SPRINT_SCOPE = 'agile/sprints/1/sprint.json';

test('correlationId: two calls in the same scope with an anchor derive the same id', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  assert.equal(correlationId(dir, 0), '0-abc1234');
  assert.equal(correlationId(dir, 0), correlationId(dir, 0));
  // The string spelling a CLI producer might hold is the same worker key.
  assert.equal(correlationId(dir, '0'), '0-abc1234');
});

test('correlationId: with NO anchor both calls fall back to the scope alone', (t) => {
  const dir = root(t);
  assert.equal(correlationId(dir, SPRINT_SCOPE), SPRINT_SCOPE);
  appendEvent(dir, { phase: SPRINT_SCOPE, family: 'routing', event: 'resolve' });
  assert.equal(correlationId(dir, SPRINT_SCOPE), SPRINT_SCOPE);
  assert.equal(correlationId(dir, SPRINT_SCOPE), correlationId(dir, SPRINT_SCOPE));
});

test('correlationId: the id changes when the anchor sha changes (a re-run)', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'aaa1111' });
  const first = correlationId(dir, 0);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'bbb2222' });
  const second = correlationId(dir, 0);
  assert.equal(first, '0-aaa1111');
  assert.equal(second, '0-bbb2222');
  assert.notEqual(first, second);
});

test('correlationId: a task anchor never answers for a sprint', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  assert.equal(correlationId(dir, SPRINT_SCOPE), SPRINT_SCOPE);
});

test('the anchor event carries the id it anchors, not the bare scope', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  const corrs = [...new Set(lines(dir).map((e) => e.corr))];
  assert.deepEqual(corrs, ['0-abc1234']);
});

// --- the append contract (D-07) ----------------------------------------------

test('appendEvent: keys land in the fixed order, one JSON object per line', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'dispatch', plan: '1' });
  const [e] = lines(dir);
  assert.deepEqual(Object.keys(e), ['corr', 'phase', 'ts', 'family', 'event', 'plan']);
  assert.match(e.ts, /^\d{4}-\d{2}-\d{2}T/);
});

test('appendEvent: an interleaved write sequence keeps every event, in order', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  for (let i = 0; i < 10; i++) {
    appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', role: `a${i}` });
    appendEvent(dir, { phase: 0, family: 'provider', event: 'request', role: `b${i}` });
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
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  linkSync(tracePath(dir), rotatedTracePath(dir));
  if (agoMs === null) return;
  writeFileSync(rotationClaimPath(dir), 'held\n');
  const at = (Date.now() - agoMs) / 1000;
  utimesSync(rotationClaimPath(dir), at, at);
}

test('appendEvent: a record at the bound rotates, and the append lands', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  const carried = readFileSync(tracePath(dir), 'utf8');

  const res = appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  assert.deepEqual(res, { written: true, corr: '0-abc1234' },
    'the record at its bound must accept the event, not report size-cap');

  // The event is IN the live record afterwards - the whole of AC1.
  const got = lines(dir);
  assert.equal(got.filter((e) => e.family === 'outcome' && e.event === 'gate_pass').length, 1);
  // The anchor came with it, so the run in flight still derives its own id.
  assert.equal(got.filter((e) => e.event === ANCHOR).length, 1);
  assert.equal(correlationId(dir, 0), '0-abc1234');

  assert.deepEqual(siblings(dir), ROTATED_SET);
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), carried);

  // Neither file exceeds the bound, the live one having been under it before.
  for (const f of [tracePath(dir), rotatedTracePath(dir)]) {
    assert.ok(readFileSync(f).length < MAX_TRACE_BYTES, `${f} is over the bound`);
  }
  // A rotated record is not a CAPPED read: the live file is small and whole.
  assert.equal(renderTrace(dir, 0).capped, false);
});

test('appendEvent: the rotation marker SEALS the generation it carried away', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);

  const markers = lines(dir).filter((e) => e.event === ROTATION);
  assert.equal(markers.length, 1);
  assert.equal(typeof markers[0].carried_bytes, 'number');
  assert.equal(markers[0].carried_bytes, statSync(rotatedTracePath(dir)).size,
    'the sealed size is not the generation the claim carried away');

  const r = renderTrace(dir, 0);
  assert.deepEqual(Object.keys(r.rotated).sort(), ['file', 'ts']);
  // ...and the marker is still one ordinary lifecycle line of the record.
  assert.equal(r.events.filter((e) => e.event === ROTATION).length, 1);
  assert.equal(r.counts.lifecycle, lines(dir).filter((e) => e.family === 'lifecycle').length);
});

test('appendEvent: a completed rotation RELEASES the claim and leaves the sidecar inert', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);

  assert.notEqual(statSync(tracePath(dir)).ino, statSync(rotatedTracePath(dir)).ino,
    'the claim is still standing: the sibling is a second name for the live record');

  assert.equal(existsSync(rotationClaimPath(dir)), true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), generation,
    'the leftover sidecar drove a rotation of a record nowhere near the bound');
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: an ABANDONED claim is reclaimed and the record rotates (TRC-09)', (t) => {
  // 60 s dates the claim clear of the 30 s bound with margin on either side.
  const dir = root(t);
  killedClaim(dir, 60_000);

  const res = appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  assert.deepEqual(res, { written: true, corr: '0-abc1234' });

  assert.notEqual(statSync(tracePath(dir)).ino, statSync(rotatedTracePath(dir)).ino,
    'the abandoned claim was never broken: the sibling is still the live record');

  assert.ok(readFileSync(tracePath(dir)).length < MAX_TRACE_BYTES,
    'the record is still over the bound, so the next append pays the budget again');
  // The sibling holds the PRIOR generation, oldest events first.
  const rotated = readFileSync(rotatedTracePath(dir), 'utf8');
  assert.equal(JSON.parse(rotated.split('\n')[0]).event, ANCHOR);
  // ...and the event that triggered the reclaim is in the LIVE record.
  assert.equal(lines(dir).filter((e) => e.event === 'gate_pass').length, 1);
  assert.equal(correlationId(dir, 0), '0-abc1234');
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: after the reclaim the next append stops paying the budget', (t) => {
  const dir = root(t);
  killedClaim(dir, 60_000);
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 1, 'a claim is still standing on the record');

  const t0 = Date.now();
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  const ms = Date.now() - t0;
  assert.ok(ms < 50, `the append still paid the rotation budget: ${ms}ms`);
});

test('appendEvent: a losing append does NOT restart the abandoned claim clock (TRC-09)', (t) => {
  const dir = root(t);
  killedClaim(dir, 20_000);
  const before = statSync(rotationClaimPath(dir)).mtimeMs;

  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 2, 'the claim was broken inside the bound');
  const after = statSync(rotationClaimPath(dir)).mtimeMs;
  assert.equal(after, before,
    `the losing append refreshed the claim: it aged ${Math.round(Date.now() - after)}ms, not ${Math.round(Date.now() - before)}ms`);

  const at = (Date.now() - 60_000) / 1000;
  utimesSync(rotationClaimPath(dir), at, at);
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 1, 'the abandoned claim was never reclaimed');
});

test('appendEvent: a losing append leaves a sidecar-less claim sidecar-less (D-02)', (t) => {
  const dir = root(t);
  killedClaim(dir, null);
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  assert.equal(statSync(tracePath(dir)).nlink, 2, 'the claim was evicted on missing evidence');
  assert.equal(existsSync(rotationClaimPath(dir)), false,
    'the losing append dated a claim it never held');
});

test('rotateTrace: a claim whose sidecar reads LIVE is left standing (TRC-09)', async (t) => {
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  killedClaim(dir, 0);
  const live = readFileSync(tracePath(dir), 'utf8');

  assert.deepEqual(rotateTrace(dir, 120), { rotated: false });
  assert.equal(statSync(tracePath(dir)).ino, statSync(rotatedTracePath(dir)).ino,
    'a LIVE claim was broken - the whole record, not one rotation');
  assert.equal(readFileSync(tracePath(dir), 'utf8'), live);
  assert.equal(siblings(dir).filter((e) => e.includes('.evict.')).length, 0);
});

test('rotateTrace: a claim with NO sidecar at all is left standing (TRC-09)', async (t) => {
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  killedClaim(dir, null);

  assert.deepEqual(rotateTrace(dir, 120), { rotated: false });
  const held = statSync(tracePath(dir));
  assert.equal(held.ino, statSync(rotatedTracePath(dir)).ino);
  assert.equal(held.nlink, 2, 'the claim was evicted on missing evidence');
});

test('appendEvent: a LEFTOVER eviction that cannot confirm its claim puts the generation back (D-02)', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');

  rmSync(rotationClaimPath(dir), { force: true });
  mkdirSync(rotationClaimPath(dir));

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'b' }).written, true,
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
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  appendFileSync(tracePath(dir), `${'x'.repeat(MAX_TRACE_BYTES * 2)}\n`);
  const carried = readFileSync(tracePath(dir), 'utf8');
  assert.ok(carried.length > MAX_TRACE_BYTES);

  const res = appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  assert.equal(res.written, true, 'an already-over-bound record must still accept the event');

  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), carried);
  assert.ok(readFileSync(tracePath(dir)).length < MAX_TRACE_BYTES,
    'the file rotation PRODUCED must be under the bound');
});

test('appendEvent: a tail bigger than the bound is carried anyway, never refused', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  let bulk = '';
  let n = 0;
  while (Buffer.byteLength(bulk) < MAX_TRACE_BYTES) {
    bulk += `${JSON.stringify({ corr: '0-abc1234', phase: 0, ts: '2026-08-26T00:00:00.000Z', family: 'lifecycle', event: 'dispatch', plan: n, role: 'cad-executor' })}\n`;
    bulk += `${JSON.stringify({ corr: '0-abc1234', phase: 0, ts: '2026-08-26T00:00:01.000Z', family: 'lifecycle', event: 'return', plan: n, role: 'cad-executor' })}\n`;
    n += 1;
  }
  appendFileSync(tracePath(dir), bulk);
  // the files themselves, not a render: both are over the bound, so a render reads each only to its cap
  const own = () => lines(dir).filter((e) => e.corr === '0-abc1234' && e.event !== ROTATION).length;
  const before = own();

  const res = appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  assert.equal(res.written, true, 'the degenerate arm must not re-create the refusal');
  assert.ok(existsSync(rotatedTracePath(dir)), 'it still rotated');
  assert.equal(renderTrace(dir, 0).corr, '0-abc1234');
  assert.equal(own(), before + 1, 'an event of the run in flight was dropped to fit the bound');
});

test('appendEvent: a record with no anchor carries nothing forward', (t) => {
  const dir = root(t);
  padToBound(dir);
  const res = appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve' });
  assert.equal(res.written, true);
  assert.equal(res.corr, '0');
  const got = lines(dir);
  assert.equal(got.length, 2, 'a record with no anchor carried a tail forward');
  assert.equal(got[0].event, ROTATION);
  assert.equal('phase' in got[0], false, 'a rotation with no run carried a scope');
  assert.equal(got[1].event, 'resolve');
});

// --- the claim, when two writers race (D-03) ---------------------------------

/** One child process appending one event through the real `appendEvent`. */
function writer(dir, name) {
  const code = `const { appendEvent } = await import(${'`'}${'$'}{process.env.CAD_LIB}${'`'});`
    + " const r = appendEvent(process.env.CAD_DIR, { phase: 0, family: 'routing',"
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
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  const names = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'];
  await Promise.all(names.map((n) => writer(dir, n)));

  const got = lines(dir);
  assert.deepEqual(got.filter((e) => e.writer).map((e) => e.writer).sort(), names,
    `a racing writer's event is missing: ${JSON.stringify(got.map((e) => e.writer))}`);
  // ...under the run in flight's own id, because the anchor came across too.
  for (const e of got) {
    if (e.writer) assert.equal(e.corr, '0-abc1234');
  }

  assert.deepEqual(siblings(dir), ROTATED_SET,
    `a claim or temp file was left behind: ${JSON.stringify(readdirSync(dir))}`);

  const rotated = readFileSync(rotatedTracePath(dir), 'utf8');
  assert.ok(Buffer.byteLength(rotated) < MAX_TRACE_BYTES,
    `the rotated generation is over the bound: ${Buffer.byteLength(rotated)}`);
  assert.equal(JSON.parse(rotated.split('\n')[0]).event, ANCHOR);
});

test('appendEvent: a second append after a rotation does not rotate again', async (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const generation = readFileSync(rotatedTracePath(dir), 'utf8');

  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'b' }).written, true);
  assert.equal(readFileSync(rotatedTracePath(dir), 'utf8'), generation,
    'the second append rotated again and destroyed the generation');
  assert.deepEqual(lines(dir).filter((e) => e.writer).map((e) => e.writer), ['a', 'b']);
  assert.deepEqual(siblings(dir), ROTATED_SET);
});

test('appendEvent: a writer holding a STALE stat is refused the claim, not corrected after it', async (t) => {
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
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
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
  const first = readFileSync(rotatedTracePath(dir), 'utf8');

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'b' }).written, true);
  assert.notEqual(readFileSync(rotatedTracePath(dir), 'utf8'), first,
    'the second rotation kept the FIRST generation, so the live record never got its room back');
  assert.deepEqual(siblings(dir), ROTATED_SET);
  for (const f of [tracePath(dir), rotatedTracePath(dir)]) {
    assert.ok(readFileSync(f).length < MAX_TRACE_BYTES, `${f} is over the bound`);
  }
  assert.deepEqual(lines(dir).filter((e) => e.writer).map((e) => e.writer), ['a', 'b']);
});

/** One well-formed event line of the run in flight, as a racing writer wrote it. */
const planted = (writer) => `${JSON.stringify({
  corr: '0-abc1234', phase: 0, ts: '2026-08-30T00:00:00.000Z',
  family: 'routing', event: 'resolve', writer,
})}\n`;

/** A root that has rotated ONCE, with the run in flight anchored under it. */
function rotatedOnce(dir) {
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'a' }).written, true);
}

/** How many lines of a file carry this writer's name. */
const carrying = (f, writer) => (existsSync(f)
  ? readFileSync(f, 'utf8').split('\n').filter((l) => l.includes(`"${writer}"`)).length
  : 0);

test('appendEvent: a second rotation carries back the event that only reached the generation', (t) => {
  const dir = root(t);
  rotatedOnce(dir);
  appendFileSync(rotatedTracePath(dir), planted('racer'));

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'b' }).written, true);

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
  const dir = root(t);
  rotatedOnce(dir);
  const dup = readFileSync(tracePath(dir), 'utf8').split('\n')
    .filter(Boolean).find((l) => l.includes('"writer":"a"'));
  assert.ok(dup, 'fixture: the live record must already carry the line being planted');
  appendFileSync(rotatedTracePath(dir), `${dup}\n`);

  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', writer: 'b' }).written, true);

  assert.equal(lines(dir).filter((e) => e.writer === 'a').length, 1,
    'the rescue re-appended a line the record already held');
});

test('rotateTrace: a rescue that cannot READ the generation STATES the tail it cut', async (t) => {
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
  const { rotateTrace } = await import('../cadence-core/bin/lib/trace.mjs');
  const dir = root(t);
  rotatedOnce(dir);
  appendFileSync(rotatedTracePath(dir), planted('racer'));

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
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'dispatch', plan: 1, role: 'cad-executor' });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'return', plan: 1, role: 'cad-executor', tokens: 10 });
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'rearm', detail: 'risk_surface' });
  padToBound(dir);
  assert.equal(appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' }).written, true);
  return dir;
}

test('renderTrace: a record that never rotated carries no rotation key at all', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  const r = renderTrace(dir, 0);
  assert.equal('rotated' in r, false,
    'a record that never rotated must render byte-identically for every reader');
});

test('renderTrace: after a rotation the envelope names the sibling, and capped is false', (t) => {
  const dir = rotatedRoot(t);
  const r = renderTrace(dir, 0);
  assert.deepEqual(Object.keys(r.rotated).sort(), ['file', 'ts']);
  assert.equal(r.rotated.file, rotatedTracePath(dir));
  assert.match(r.rotated.ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(r.capped, false);
  assert.equal(r.file, tracePath(dir));
});

test('renderTrace: the rotation describes the whole record across scopes', (t) => {
  const dir = rotatedRoot(t);
  const r = renderTrace(dir, SPRINT_SCOPE);
  assert.equal(r.rotated.file, rotatedTracePath(dir));
  assert.equal(r.counts.lifecycle, 0, 'the scope filter itself still holds');
  assert.equal(renderTrace(dir).rotated.file, rotatedTracePath(dir), 'unscoped too');
});

test('appendEvent: one line that reaches the bound by itself is refused, and nothing moves', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  const before = readFileSync(tracePath(dir), 'utf8');
  const res = appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', detail: 'y'.repeat(MAX_TRACE_BYTES) });
  assert.deepEqual(res, { written: false, reason: 'oversized-event' });
  assert.equal(readFileSync(tracePath(dir), 'utf8'), before);
  assert.deepEqual(siblings(dir), ['trace.jsonl'], 'nothing was rotated');
});

/** Append one task event whose rendered line is exactly `bytes` long. */
function sized(dir, bytes) {
  const skeleton = `${JSON.stringify({
    corr: '0', phase: 0, ts: new Date().toISOString(),
    family: 'routing', event: 'resolve', detail: '',
  })}\n`;
  const n = bytes - Buffer.byteLength(skeleton);
  assert.ok(n >= 0, 'fixture: the skeleton is already longer than the requested line');
  return appendEvent(dir, { phase: 0, family: 'routing', event: 'resolve', detail: 'y'.repeat(n) });
}

test('appendEvent: an event with no room BESIDE the marker is refused, not rotated for', (t) => {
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
  const probe = root(t);
  padToBound(probe);
  assert.equal(appendEvent(probe, { phase: 0, family: 'routing', event: 'resolve' }).written, true);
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
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'abc1234' });
  const fat = JSON.stringify({ phase: 0, family: 'outcome', event: 'gate_pass', corr: '0-abc1234' }) + '\n';
  appendFileSync(tracePath(dir), fat.repeat(Math.ceil((MAX_TRACE_BYTES * 4) / fat.length)));
  const onDisk = readFileSync(tracePath(dir), 'utf8').split('\n').length;
  assert.ok(onDisk > (MAX_TRACE_BYTES * 3) / fat.length, 'fixture must exceed the cap severalfold');

  const r = renderTrace(dir, 0);
  assert.equal(r.capped, true, 'an over-cap file must report capped');
  assert.ok(r.counts.outcome < onDisk - 1,
    `bounded read must not count every line: got ${r.counts.outcome} of ${onDisk}`);
  assert.ok(r.counts.outcome <= Math.ceil(MAX_TRACE_BYTES / fat.length),
    'bounded read must not exceed the byte ceiling');
  assert.equal(r.counts.lifecycle, 1, 'the head is kept, so the anchor survives');
});

test('appendEvent: an unwritable planning root returns written:false and throws nothing', (t) => {
  const base = scratch('cad-trace-bad-', t);
  const dir = join(base, '.planning');
  writeFileSync(dir, 'not a directory');
  const res = appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  assert.equal(res.written, false);
  assert.equal(res.reason, 'ENOTDIR');
  // ...and the reader is just as quiet about it.
  const r = renderTrace(dir, 0);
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
  const r = renderTrace(dir, 0);
  assert.deepEqual(r.counts, { lifecycle: 0, outcome: 0 });
  assert.deepEqual(r.events, []);
  assert.equal(r.capped, false);
  assert.equal(r.corr, '0');
});

test('renderTrace: an early event joins the next anchor for its scope at read time', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass', trigger: 'plan' });
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'adjudication', trigger: 'plan' });
  appendEvent(dir, { phase: SPRINT_SCOPE, family: 'outcome', event: 'gate_pass', trigger: 'plan' });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: ANCHOR, sha: 'abc1234' });
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'rearm', trigger: 'plan' });
  assert.deepEqual(lines(dir).map((e) => e.corr), ['0', '0', SPRINT_SCOPE, '0-abc1234', '0-abc1234'],
    'the file is untouched by the repair - it is a reader change, not a rewrite');

  const r = renderTrace(dir, 0);
  assert.deepEqual(r.events.map((e) => e.corr), ['0-abc1234', '0-abc1234', '0-abc1234', '0-abc1234'],
    'every task event renders under the anchor ahead of it, bare form gone');
  assert.deepEqual(renderTrace(dir, SPRINT_SCOPE).events.map((e) => e.corr), [SPRINT_SCOPE]);
});

test('renderTrace: events after a NO-SHA anchor stay with that run, never the next', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: ANCHOR });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'dispatch', plan: '1', role: 'cad-executor' });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: ANCHOR, sha: 'bbb' });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'return', plan: '1', role: 'cad-executor', tokens: 9 });
  const r = renderTrace(dir, 0);
  assert.deepEqual(r.events.map((e) => e.corr), ['0', '0', '0-bbb', '0-bbb'],
    'the no-sha run keeps the bare id; only genuinely pre-anchor events repair forward');
});

test('renderTrace: a malformed line is skipped and counted, the rest still read', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  appendFileSync(tracePath(dir), 'not json\n');
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'adjudication' });
  const r = renderTrace(dir, 0);
  assert.equal(r.malformed, 1);
  assert.equal(r.counts.outcome, 2);
});

test('renderTrace: the task scope excludes sprint events', (t) => {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'outcome', event: 'gate_pass' });
  appendEvent(dir, { phase: SPRINT_SCOPE, family: 'outcome', event: 'gate_pass' });
  assert.equal(renderTrace(dir, 0).counts.outcome, 1);
  assert.equal(renderTrace(dir).counts.outcome, 2);
  assert.equal(renderTrace(dir).corr, null);
});

// --- the seam -----------------------------------------------------------------

test('seam: append then render joins both events under the derived id', (t) => {
  const dir = root(t);
  const a = run(dir, ['trace', 'append', '--phase', '0', '--family', 'lifecycle',
    '--event', 'phase_start', '--sha', 'abc1234']);
  assert.equal(a.ok, true);
  assert.equal(a.written, true);
  assert.equal(a.corr, '0-abc1234');
  const b = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'rearm', '--trigger', 'plan', '--base', 'aaaaaaa', '--sha', 'bbbbbbb', '--plan', '1']);
  assert.equal(b.corr, '0-abc1234');
  const r = run(dir, ['trace', 'render', '--phase', '0', '--events']);
  assert.equal(r.ok, true);
  assert.equal(r.corr, '0-abc1234');
  assert.equal(r.capped, false);
  assert.deepEqual(r.counts, { lifecycle: 1, outcome: 1 });
  assert.deepEqual(r.events.map((e) => e.corr), ['0-abc1234', '0-abc1234']);
});

test('seam: every family is accepted and nothing else is', (t) => {
  const dir = root(t);
  for (const family of FAMILIES) {
    assert.equal(run(dir, ['trace', 'append', '--phase', '0',
      '--family', family, '--event', family === 'lifecycle' ? ANCHOR : 'e']).ok, true, family);
  }
  for (const family of ['routing', 'provider']) {
    const bad = run(dir, ['trace', 'append', '--phase', '0', '--family', family, '--event', 'e']);
    assert.equal(bad.reason, 'bad-args', family);
  }
  // the anchor is the one lifecycle event prose may write
  for (const event of ['dispatch', 'return', 'checkpoint', 'escalation']) {
    assert.equal(run(dir, ['trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', event]).reason, 'bad-args', event);
  }
});

test('seam: a malformed call is ok:false, an unwritten append is ok:true', (t) => {
  const dir = root(t);
  assert.equal(run(dir, ['trace', 'append', '--family', 'outcome', '--event', 'e']).reason,
    'bad-args');
  assert.equal(run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome']).reason,
    'bad-args');
  assert.equal(run(dir, ['trace', 'nonsense']).reason, 'usage');

  const base = scratch('cad-trace-seam-', t);
  const bad = join(base, '.planning');
  writeFileSync(bad, 'not a directory');
  const r = run(bad, ['trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'e']);
  assert.equal(r.ok, true);      // best effort: the record may not block the run
  assert.equal(r.written, false);
  assert.equal(r.reason, 'ENOTDIR');
});

test('seam: sprints 1 and 10 have distinct trace keys', (t) => {
  const dir = root(t);
  for (const [n, sha] of [[1, 'aaa1111'], [10, 'bbb2222']]) {
    const sprint = writeSprint(dir, [], n);
    const a = run(dir, ['trace', 'append', '--sprint', join(dir, sprint), '--family', 'lifecycle',
      '--event', 'phase_start', '--sha', sha]);
    assert.equal(a.corr, sprint + '-' + sha);
  }
  for (const [n, sha] of [[1, 'aaa1111'], [10, 'bbb2222']]) {
    const sprint = 'agile/sprints/' + n + '/sprint.json';
    const rendered = run(dir, ['trace', 'render', '--sprint', join(dir, sprint), '--events']);
    assert.equal(rendered.corr, sprint + '-' + sha);
    assert.deepEqual(rendered.events.map((e) => e.phase), [sprint]);
    assert.equal(rendered.events[0].sha, sha);
  }
});

test('seam: render on an absent trace file is ok:true with an empty record', (t) => {
  const dir = root(t);
  const r = run(dir, ['trace', 'render', '--phase', '0']);
  assert.equal(r.ok, true);
  assert.deepEqual(r.outcomes, []);
  assert.ok(!('events' in r));
  // ...and the raw array is still reachable, still empty.
  assert.deepEqual(run(dir, ['trace', 'render', '--phase', '0', '--events']).events, []);
});

test("seam: a story's rearm stays in the sprint outcomes after later lifecycle traffic", (t) => {
  const dir = root(t);
  const sprint = writeSprint(dir);
  const story = 'agile/stories/ST-1.json';
  const scope = ['--sprint', join(dir, sprint)];
  const anchor = run(dir, ['trace', 'append', ...scope, '--family', 'lifecycle', '--event', ANCHOR, '--sha', 'abc1234']);
  assert.equal(anchor.written, true);
  const added = run(dir, ['trace', 'append', ...scope, '--story', join(dir, story),
    '--family', 'outcome', '--event', 'rearm', '--trigger', 'risk_surface', '--base', 'aaaaaaa', '--sha', 'bbbbbbb', '--detail', 'risk_surface']);
  assert.equal(added.written, true);
  for (let i = 0; i < 40; i++) {
    const worker = { phase: sprint, family: 'lifecycle', plan: 'p' + i, role: 'cad-executor' };
    appendEvent(dir, { ...worker, event: 'dispatch', ts: at(2 + i) });
    appendEvent(dir, { ...worker, event: 'return', tokens: 1000, ts: at(3 + i) });
  }
  const r = run(dir, ['trace', 'render', ...scope]);
  assert.equal(r.ok, true);
  assert.equal(r.corr, anchor.corr);
  assert.equal(r.counts.lifecycle, 81);
  assert.ok(!('events' in r));
  const rearm = r.outcomes.filter((e) => e.event === 'rearm' && e.corr === r.corr);
  assert.equal(rearm.length, 1);
  assert.equal(rearm[0].detail, 'risk_surface');
  assert.equal(rearm[0].plan, 'agile/stories/ST-1.json');
  const mixed = run(dir, ['trace', 'render', ...scope, '--phase', '0']);
  assert.deepEqual([mixed.ok, mixed.reason], [false, 'bad-args']);
  assert.match(mixed.detail, /--sprint.*--phase/);
});

/** The trace file's exact bytes, or null when it does not exist yet. */
function traceBytes(dir) {
  try { return readFileSync(tracePath(dir), 'utf8'); } catch { return null; }
}

test('seam: --raised rides an adjudication event as a NUMBER', (t) => {
  const dir = root(t);
  const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 0 survivors; voices openai',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised', '9']);
  assert.equal(r.ok, true);
  assert.equal(r.written, true);
  const [e] = lines(dir);
  assert.equal(e.raised, 9);
  assert.equal(typeof e.raised, 'number');
  assert.match(traceBytes(dir), /"raised":9/);
});

test('seam: --raised 0 is a recorded figure, not an omission', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 0 survivors',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised', '0']);
  const [e] = lines(dir);
  assert.equal(e.raised, 0);
  assert.ok('raised' in e);
});

test('seam: an append with no --raised is byte-identical to today\'s', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 2 survivors',
    '--survivors', '2', '--downgraded', '0', '--refuted', '0']);
  const [e] = lines(dir);
  assert.equal('raised' in e, false, JSON.stringify(e));
});

test('seam: a malformed --raised appends NOTHING at all', (t) => {
  const dir = root(t);
  for (const bad of ['abc', '-1', '1.5', '', '1,234']) {
    const before = traceBytes(dir);
    const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
      '--event', 'adjudication', '--detail', 'plan: 0 survivors',
      '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised', bad]);
    assert.equal(r.ok, false, bad);
    assert.equal(r.reason, 'bad-args', bad);
    assert.equal(traceBytes(dir), before, bad);
  }
  assert.equal(traceBytes(dir), null);
  // A bare `--raised` (parsed as boolean true) is refused the same way.
  const bare = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication',
    '--survivors', '0', '--downgraded', '0', '--refuted', '0', '--raised']);
  assert.equal(bare.ok, false);
  assert.equal(bare.reason, 'bad-args');
  assert.equal(traceBytes(dir), null);
});

function fireRepo(t) {
  const repo = scratch('cad-fire-', t);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  const dir = join(repo, '.planning');
  mkdirSync(join(dir, 'tasks', 'review'), { recursive: true });
  writeFileSync(join(repo, 'src.js'), 'let x = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  writeFileSync(join(repo, 'src.js'), 'let x = 2;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  return { repo, dir, base: git('rev-parse', 'HEAD~1'), head: git('rev-parse', 'HEAD') };
}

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
function fireRecord(repo, dir, { trigger = 'plan', discriminator = 'plan-1',
  round = 1, rulings, base = 'HEAD~1', head = 'HEAD' }) {
  const payload = join(repo, `payload-${trigger}-${discriminator}-${round}.json`);
  writeFileSync(payload, `${JSON.stringify(firePayload(rulings))}\n`);
  const args = ['adjudication', '--phase', '0', '--task', 'review', '--trigger', trigger,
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

const receipt = (extra, event = 'adjudication', ends = { base: 'HEAD~1', head: 'deadbee' }) => [
  'trace', 'append', '--phase', '0',
  '--family', 'outcome', '--event', event, '--trigger', 'plan', '--plan', '1',
  '--base', ends.base, '--sha', ends.head, ...extra];

test('seam: the three settled counts ride an outcome event as NUMBERS', (t) => {
  const dir = root(t);
  const r = run(dir, receipt(['--survivors', '2', '--downgraded', '1', '--refuted', '6']));
  assert.equal(r.ok, true, JSON.stringify(r));
  const [e] = lines(dir);
  assert.deepEqual([e.survivors, e.downgraded, e.refuted], [2, 1, 6]);
  assert.deepEqual([typeof e.survivors, typeof e.downgraded, typeof e.refuted],
    ['number', 'number', 'number']);
  assert.match(traceBytes(dir), /"survivors":2/);
});

test('seam: a settled count of 0 is a recorded figure, an absent one omits the key', (t) => {
  const dir = root(t);
  run(dir, receipt(['--survivors', '0', '--downgraded', '0', '--refuted', '9']));
  const [e] = lines(dir);
  assert.equal(e.survivors, 0);
  assert.ok('survivors' in e);

  const other = root(t);
  run(other, receipt([], 'rearm', { base: '123abcd', head: 'abc1234' }));
  const [bare] = lines(other);
  for (const key of ['survivors', 'downgraded', 'refuted', 'round']) {
    assert.equal(key in bare, false, `${key}: ${JSON.stringify(bare)}`);
  }
});

test('seam: a malformed settled count appends NOTHING at all', (t) => {
  for (const flag of ['--survivors', '--downgraded', '--refuted', '--round']) {
    const dir = root(t);
    const settle = flag === '--round' ? ['--survivors', '0'] : [];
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
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', 'phase_start']);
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
  const { repo, dir, head } = fireRepo(t);
  const discriminator = `build-${head.slice(0, 16)}-aabbccdd`;
  const base = head;
  fireRecord(repo, dir, { discriminator, base, rulings: ['survived', 'refuted', 'refuted'] });
  fireRecord(repo, dir, { discriminator, base, round: 2, rulings: ['downgraded', 'refuted'] });
  assert.deepEqual(
    readdirSync(join(dir, 'tasks', 'review')).filter((f) => f.startsWith('ADJUDICATION')).sort(),
    [`ADJUDICATION-plan-${discriminator}-r2.json`, `ADJUDICATION-plan-${discriminator}.json`]);

  const two = ['--survivors', '0', '--downgraded', '1', '--refuted', '1'];
  const ok2 = run(dir, receipt([...two, '--round', '2'], undefined, { base, head }));
  assert.equal(ok2.ok, true, JSON.stringify(ok2));
  assert.equal(lines(dir)[0].round, 2);

  const before = traceBytes(dir);
  const bad = run(dir, receipt(two, undefined, { base, head }));
  assert.equal(bad.ok, false, JSON.stringify(bad));
  assert.equal(bad.reason, 'count-disagreement');
  assert.equal(traceBytes(dir), before);
});

test('recount: a fire with no --plan resolves its record by trigger and head sha', (t) => {
  const { repo, dir, base, head } = fireRepo(t);
  fireRecord(repo, dir,
    { trigger: 'risk_surface', discriminator: `cad-task-${head.slice(0, 7)}`, rulings: ['refuted'] });
  const args = ['trace', 'append', '--phase', '0', '--family', 'outcome',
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
  const file = join(dir, written.record);
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, 40));
  const r = run(dir, receipt(['--survivors', '1', '--downgraded', '0', '--refuted', '0'], undefined, { base, head }));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'bad-record');
  assert.equal(traceBytes(dir), null);
});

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
const rangeReceipt = (base, head, [s, d, r], extra = []) => ['trace', 'append', '--phase', '0',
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
  const made = fireRecord(repo, dir, { trigger: 'risk_surface', discriminator: rangeName(a, b),
    base: a, head: b, rulings: ['survived'] });
  const file = join(dir, made.record);
  renameSync(file, file.replace('.json', '-r2.json'));
  const r = run(dir, rangeReceipt(a, b, [0, 0, 4]));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(lines(dir).at(-1).refuted, 4);
  assert.equal(run(dir, rangeReceipt(a, b, [0, 0, 4], ['--round', '2'])).ok, false);
});

test('seam: a bare --plan, --sha or --base still appends, key omitted', (t) => {
  const dir = root(t);
  const appended = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'observed', '--trigger', 'diff', '--plan', '--sha', '--base']);
  assert.equal(appended.ok, true, JSON.stringify(appended));
  const [e] = lines(dir);
  for (const k of ['plan', 'sha', 'base']) assert.equal(k in e, false, JSON.stringify(e));
  // The trigger still rides, so this is the fallback arm and not a refusal that happened to write nothing.
  assert.equal(e.trigger, 'diff');
});

test('seam: --trigger stores the review trigger an event belongs to, as a string', (t) => {
  const dir = root(t);
  const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--plan', '2', '--trigger', 'risk_surface',
    '--survivors', '1', '--downgraded', '0', '--refuted', '0',
    '--detail', 'risk_surface plan-2: 1 survivor']);
  assert.equal(r.ok, true, JSON.stringify(r));
  const [e] = lines(dir);
  assert.equal(e.trigger, 'risk_surface');
  assert.equal(typeof e.trigger, 'string');
  assert.equal(e.detail, 'risk_surface plan-2: 1 survivor');
  assert.equal(e.plan, '2');
});

test('seam: --trigger is stored VERBATIM, trimmed, with no vocabulary of its own', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'gate_pass', '--survivors', '0', '--downgraded', '0', '--refuted', '0',
    '--trigger', '  risk_surface  ']);
  assert.equal(lines(dir)[0].trigger, 'risk_surface');
});

test('seam: a bare or blank --trigger appends NOTHING at all', (t) => {
  const dir = root(t);
  for (const args of [['--trigger'], ['--trigger', ''], ['--trigger', '  ']]) {
    const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
      '--event', 'adjudication', '--plan', '2',
      '--survivors', '0', '--downgraded', '0', '--refuted', '0', ...args]);
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.equal(r.reason, 'bad-args', JSON.stringify(args));
  }
  assert.equal(traceBytes(dir), null);
});

test('seam: an append with no --trigger is byte-identical to today\'s', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 2 survivors',
    '--survivors', '2', '--downgraded', '0', '--refuted', '0']);
  const [e] = lines(dir);
  assert.equal('trigger' in e, false, JSON.stringify(e));
});

/** A settle receipt for a task, plus whatever extra args a case needs. */
const settle = (...extra) => ['trace', 'append', '--phase', '0', '--family', 'outcome',
  '--event', 'gate_pass', '--trigger', 'risk_surface', '--plan', '1',
  '--base', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  '--sha', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  '--survivors', '0', '--downgraded', '0', '--refuted', '0', ...extra];

/** A task whose window has already re-anchored: two `phase_start` lines. */
function reAnchored(t) {
  const dir = root(t);
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'aaa1111' });
  appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'phase_start', sha: 'bbb2222' });
  return dir;
}

test('seam: --anchor stamps the receipt with the window it names, not the newest one', (t) => {
  const dir = reAnchored(t);
  const r = run(dir, settle('--anchor', 'aaa1111'));
  assert.equal(r.ok, true, JSON.stringify(r));
  const e = lines(dir).at(-1);
  assert.equal(e.corr, '0-aaa1111');
  assert.equal(correlationId(dir, 0), '0-bbb2222', 'the newest anchor is still the run\'s own');
});

test('seam: the same receipt WITHOUT --anchor takes the newest anchor, as it always did', (t) => {
  const dir = reAnchored(t);
  assert.equal(run(dir, settle()).ok, true);
  const e = lines(dir).at(-1);
  assert.equal(e.corr, '0-bbb2222');
});

test('seam: a bare or blank --anchor appends NOTHING at all', (t) => {
  const dir = root(t);
  for (const extra of [['--anchor'], ['--anchor', ''], ['--anchor', '  ']]) {
    const r = run(dir, settle(...extra));
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.equal(r.reason, 'bad-args', JSON.stringify(extra));
  }
  assert.equal(traceBytes(dir), null);
});

test('seam: render still lists the flagged event - the pre-anchor repair leaves it alone', (t) => {
  const dir = reAnchored(t);
  assert.equal(run(dir, settle('--anchor', 'aaa1111')).ok, true);
  const rendered = run(dir, ['trace', 'render', '--phase', '0', '--events']);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  const receipt = rendered.events.find((e) => e.event === 'gate_pass');
  assert.ok(receipt, 'the flagged receipt vanished from the task render');
  assert.equal(receipt.corr, '0-aaa1111');
});

test('seam: --anchor rides no other event - an append without it is byte-identical', (t) => {
  const dir = root(t);
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--detail', 'plan: 2 survivors',
    '--survivors', '2', '--downgraded', '0', '--refuted', '0']);
  const [e] = lines(dir);
  assert.equal(e.corr, '0', 'no anchor at all still derives the task-only form');
});

/** An override receipt over one range, plus whatever extra args a case needs. */
const override = (sha, ...extra) => ['trace', 'append', '--phase', '0', '--family', 'outcome',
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
  const dir = root(t);
  assert.equal(run(dir, override(HEAD_A)).ok, true);
  const [e] = lines(dir);
  assert.equal('authorization_id' in e, false, JSON.stringify(e));
});

test('seam: a bare or blank --authorization-id appends NOTHING at all', (t) => {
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

/** A file holding `body` inside the planning root, and its path. */
function valueFile(dir, body, name = 'detail.txt') {
  const file = join(dir, name);
  writeFileSync(file, body);
  return file;
}

test('seam: --detail-file carries a detail no shell could expand', (t) => {
  const dir = root(t);
  const payload = 'reviewer said $(touch /tmp/cad-trace-should-not-exist) and `id`';
  const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome',
    '--event', 'adjudication', '--survivors', '0', '--downgraded', '0', '--refuted', '0',
    '--detail-file', valueFile(dir, `${payload}\n`)]);
  assert.equal(r.ok, true);
  assert.equal(lines(dir)[0].detail, payload);
  assert.equal(existsSync('/tmp/cad-trace-should-not-exist'), false, 'the payload executed');
});

test('seam: --detail-file and --detail write the SAME record for the same value', (t) => {
  const dir = root(t);
  const text = 'came back empty';
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'uat_verdict', '--plan', '1',
    '--detail', text]);
  run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'uat_verdict', '--plan', '2',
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
    const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'lifecycle',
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
    const r = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'uat_verdict', '--plan', '1', '--detail-file', file]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad-args');
    assert.match(String(r.detail), /EACCES/, 'the read error was swallowed');
    assert.equal(traceBytes(dir), null);
  } finally {
    chmodSync(file, 0o600);
  }
});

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

test('a rotation with no anchor keeps the newest lines, so a spent re-check is still counted', (t) => {
  const dir = root(t);
  const line = (n) => JSON.stringify({ corr: '0', phase: 0, ts: at(n), family: 'outcome', event: 'gate_pass', detail: 'x'.repeat(400) });
  const old = [];
  for (let n = 0, size = 0; size < MAX_TRACE_BYTES - 400; n++) { const l = line(n); size += l.length + 1; old.push(l); }
  old[old.length - 1] = JSON.stringify({ corr: '0', phase: 0, ts: at(9), family: 'outcome', event: 'rearm', trigger: 'risk_surface' });
  writeFileSync(tracePath(dir), `${old.join('\n')}\n`);
  for (let i = 0; i < 4; i++) assert.equal(appendEvent(dir, { family: 'outcome', event: 'gate_pass', phase: 0, detail: 'y'.repeat(400) }).written, true);
  const now = readFileSync(tracePath(dir), 'utf8');
  assert.ok(now.includes('record_rotated'));
  assert.ok(now.includes('"event":"rearm"'));
  assert.ok(Buffer.byteLength(now) < MAX_TRACE_BYTES * 0.6);
});

test('census: the prompts write outcomes, a lifecycle append is only the anchor, and nothing closes a worker', () => {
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
  assert.ok(producers.get('outcome').length > 0, 'no prose surface writes the outcome family');
});
const MIN = 60000;
/** An ISO timestamp `m` minutes after a fixed origin. */
const at = (m) => new Date(Date.UTC(2026, 7, 12, 10, 0, 0) + m * MIN).toISOString();

const cyc = (m) => new Date(Date.UTC(2026, 7, 12, 10, m)).toISOString();
const cycEv = (corr, m, event, extra = {}) => ({ corr, phase: 0, ts: cyc(m), family: 'lifecycle', event, ...extra });
const FIRST = [
  cycEv('0-aaa1111', 0, ANCHOR, { sha: 'aaa1111' }),
  cycEv('0-aaa1111', 1, 'dispatch', { plan: '1', role: 'cad-executor' }),
  cycEv('0-aaa1111', 5, 'return', { plan: '1', tokens: 900000 }),
];
const MARKER = { corr: '', ts: cyc(10), family: 'lifecycle', event: CYCLE };
const SECOND = [
  cycEv('0-bbb2222', 11, ANCHOR, { sha: 'bbb2222' }),
  cycEv('0-bbb2222', 12, 'dispatch', { plan: '1', role: 'cad-planner' }),
  cycEv('0-bbb2222', 15, 'return', { plan: '1', tokens: 200 }),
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

test('cycle boundary: a task-scoped render holds only the events after the newest marker, an unscoped one holds all', (t) => {
  const dir = traced(t, [...FIRST, MARKER, ...SECOND]);
  const only = traced(t, SECOND);
  const r = renderTrace(dir, 0);
  assert.deepEqual(r.events.map((e) => e.corr), ['0-bbb2222', '0-bbb2222', '0-bbb2222']);
  assert.deepEqual(r.counts, { lifecycle: 3, outcome: 0 });
  assert.equal(r.corr, '0-bbb2222', 'the anchor taken is the one after the marker');
  assert.deepEqual(unrooted(dir, r), unrooted(only, renderTrace(only, 0)));
  const all = renderTrace(dir);
  assert.equal(all.events.length, FIRST.length + 1 + SECOND.length);
  assert.deepEqual(all.counts, { lifecycle: 7, outcome: 0 });
});

test('cycle boundary: an anchor only before the marker leaves a task-scoped read on the bare id', (t) => {
  const dir = traced(t, [...FIRST, MARKER, ...SECOND.slice(1)]);
  const r = renderTrace(dir, 0);
  assert.equal(r.corr, '0');
  assert.equal(r.events.length, 2);
});

test('cycle boundary: trace render --phase 0 answers as on a record of the later cycle alone', (t) => {
  const dir = traced(t, [...FIRST, MARKER, ...SECOND]);
  const only = traced(t, SECOND);
  const marked = run(dir, ['trace', 'render', '--phase', '0', '--events']);
  assert.equal(marked.ok, true);
  assert.deepEqual(unrooted(dir, marked), unrooted(only, run(only, ['trace', 'render', '--phase', '0', '--events'])));
});

test('cycle boundary: with the marker line removed the render still reads both cycles\' task events', (t) => {
  const dir = traced(t, [...FIRST, ...SECOND]);
  const rendered = run(dir, ['trace', 'render', '--phase', '0', '--events']);
  assert.equal(rendered.corr, '0-bbb2222');
  assert.equal(rendered.events.length, 6);
});

test('cycle boundary: a rearm written before the new cycle\'s anchor is counted by the re-arm cap\'s read', (t) => {
  const dir = traced(t, [...FIRST, MARKER]);
  const wrote = run(dir, ['trace', 'append', '--phase', '0', '--family', 'outcome', '--event', 'rearm',
    '--trigger', 'plan', '--plan', '1', '--base', 'aaa1111', '--sha', 'ccc3333', '--detail', 'plan']);
  assert.equal(wrote.ok, true, JSON.stringify(wrote));
  const r = run(dir, ['trace', 'render', '--phase', '0']);
  // the filter references/triage-gate-blocking.md's cap runs on this payload
  const rearms = r.outcomes.filter((o) => o.event === 'rearm' && o.trigger === 'plan' && o.corr === r.corr && (o.plan ?? '') === '1');
  assert.equal(rearms.length, 1, `render corr ${r.corr}, outcomes ${JSON.stringify(r.outcomes)}`);
});

test('cycle boundary: an event written and a task-scoped render in the same window carry the same corr', (t) => {
  const dir = traced(t, [...FIRST, MARKER]);
  const wrote = appendEvent(dir, { phase: 0, family: 'lifecycle', event: 'dispatch', plan: '1', role: 'cad-planner', ts: cyc(12) });
  assert.equal(wrote.written, true, JSON.stringify(wrote));
  const r = renderTrace(dir, 0);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].corr, r.corr);
  assert.equal(r.corr, '0');
});
