// Zero-dep test for the landing suite's bound on Windows: taskkill /T over the shell's tree, which only a real Windows run can show.
// CI's windows-suite-end job runs this file on windows-latest; everywhere else it skips, and agile-landing.test.mjs covers the group signal.
// Run: node --test tests/agile-suite-end.test.mjs
'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runSuite } from '../cadence-core/bin/lib/agile-git.mjs';

// signal 0 only asks; EPERM still means something's there
const alive = (/** @type {number} */ pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM'; }
};

test('on Windows a suite past its bound is ended with the shell, the runner and the runner\'s child, and answers killed', {
  skip: process.platform !== 'win32' && 'taskkill /T runs only on Windows',
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'suite-end-'));
  const seam = { CADENCE_TEST_SEAM: process.env.CADENCE_TEST_SEAM, CADENCE_SUITE_TIMEOUT_MS: process.env.CADENCE_SUITE_TIMEOUT_MS, CADENCE_SUITE_GRACE_MS: process.env.CADENCE_SUITE_GRACE_MS };
  t.after(() => {
    for (const [k, v] of Object.entries(seam)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  // files, not -e strings: cmd.exe's quoting would eat an inline script alive
  writeFileSync(join(dir, 'child.cjs'), "require('fs').writeFileSync('child.pid', String(process.pid)); setInterval(() => {}, 1000);\n");
  writeFileSync(join(dir, 'runner.cjs'), "require('fs').writeFileSync('runner.pid', String(process.pid)); require('child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'ignore' }); setInterval(() => {}, 1000);\n");
  Object.assign(process.env, { CADENCE_TEST_SEAM: '1', CADENCE_SUITE_TIMEOUT_MS: '8000', CADENCE_SUITE_GRACE_MS: '1000' });

  const r = await runSuite(dir, `"${process.execPath}" runner.cjs`, join(dir, 'suite.out'));
  assert.equal(r.ran, true);
  assert.equal(r.ran && r.killed, true, 'the suite should have run into its bound');
  // without both pids the test proves nothing, so a slow start fails rather than passes
  for (const f of ['runner.pid', 'child.pid']) assert.ok(existsSync(join(dir, f)), `${f} was never written`);
  const pids = ['runner.pid', 'child.pid'].map((f) => Number(readFileSync(join(dir, f), 'utf8')));
  // taskkill /F is done when spawnSync returns, but give the kernel a beat to reap
  for (let i = 0; i < 20 && pids.some(alive); i++) await sleep(250);
  assert.deepEqual(pids.map(alive), [false, false], `still running: ${pids.filter(alive).join(', ')}`);
});
