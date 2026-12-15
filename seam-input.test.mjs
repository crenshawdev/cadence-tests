// Check flag parsing and file reads for the shared input helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flagValue, missingFlagValue, readText } from '../cadence-core/bin/lib/seam-input.mjs';

// --- flagValue: the one flag reader ------------------------------------------

test('flagValue: absent flag is undefined so the caller default applies', () => {
  assert.equal(flagValue(['resident'], '--root'), undefined);
});

test('flagValue: a real value comes back', () => {
  assert.equal(flagValue(['resident', '--root', '/srv/tree'], '--root'), '/srv/tree');
});

test('flagValue: missing, empty and flag-shaped values each throw missing-flag-value', () => {
  for (const argv of [['resident', '--root'], ['resident', '--root', ''],
    ['resident', '--root', '--command']]) {
    assert.throws(() => flagValue(argv, '--root'), (e) => {
      // BOTH fields: the callers emit {reason:e.seam, detail:e.detail}, and a
      // thrown object without them surfaces as detail "[object Object]".
      assert.equal(e.seam, 'missing-flag-value');
      assert.equal(e.detail, '--root');
      return true;
    }, JSON.stringify(argv));
  }
});

test('missingFlagValue: one construction, and both fields are on it', () => {
  // lib/arg-contract.mjs's requireFlag raises this same object for a row that
  // refuses on the VALUE axis, so two files throw it and exactly one builds it.
  // An object without both fields surfaces at a caller as "[object Object]".
  assert.deepEqual(missingFlagValue('--root'), { seam: 'missing-flag-value', detail: '--root' });
});

// --- readText: '' on any failure ---------------------------------------------

test('readText: a real file comes back verbatim', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-si-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'RECORD.md');
  writeFileSync(file, '# Task\n');
  assert.equal(readText(file), '# Task\n');
});

test('readText: a missing path and a DIRECTORY are both "" (never a throw)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-si-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readText(join(dir, 'absent.md')), '');
  assert.equal(readText(dir), '');
});
