// @ts-check
// welcome.test.mjs - the session-start greeting, driven as the host runs it: shown once, again when its text changes
'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A plugin holding only what the hook reads, and a data folder that doesn't exist yet. */
function install(t, text = 'hello there') {
  const root = mkdtempSync(join(tmpdir(), 'cad-welcome-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const d of ['cadence-core/bin', '.claude-plugin']) mkdirSync(join(root, d), { recursive: true });
  cpSync(join(REPO, 'cadence-core/bin/welcome.mjs'), join(root, 'cadence-core/bin/welcome.mjs'));
  writeFileSync(join(root, '.claude-plugin/plugin.json'), '{"version":"9.8.7"}');
  const say = (/** @type {string} */ s) => writeFileSync(join(root, 'cadence-core/welcome.txt'), `${s}\n`);
  say(text);
  const data = join(root, 'data', 'cadence');
  const start = (entry = 'cli', bin = join(root, 'cadence-core/bin/welcome.mjs')) => {
    const out = execFileSync('node', [bin], {
      encoding: 'utf8', input: '{}', env: { ...process.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_CODE_ENTRYPOINT: entry },
    });
    return out ? JSON.parse(out).systemMessage : null;
  };
  return { data, say, start };
}

test('shown on the first start, quiet on the next, shown again when the text changes', (t) => {
  const { say, start } = install(t);
  const first = start();
  assert.match(first, /hello there/);
  assert.match(first, /v9\.8\.7/);
  assert.equal(start(), null);
  say('something new');
  assert.match(start(), /something new/);
  assert.equal(start(), null);
});

test('outside a terminal it is the text with no drawing', (t) => {
  assert.equal(install(t).start('claude-vscode'), 'Cadence v9.8.7\n\nhello there\n');
});

test('a headless run shows nothing and leaves the message for the next real session', (t) => {
  const { data, start } = install(t);
  assert.equal(start('sdk-cli'), null);
  assert.ok(!existsSync(data));
  assert.match(start(), /hello there/);
});

test('quiet when there is nothing to say, and when it cannot save that it was shown', (t) => {
  assert.equal(install(t, '').start(), null);
  const blocked = install(t);
  mkdirSync(dirname(blocked.data), { recursive: true });
  writeFileSync(blocked.data, 'a file where the folder goes');
  assert.equal(blocked.start(), null);
});

test('the shipped message shows, and its drawing is square', (t) => {
  const box = install(t).start('cli', join(REPO, 'cadence-core/bin/welcome.mjs')).split('\n').filter((l) => /[┌│└]/.test(l));
  assert.equal(box.length, 3);
  assert.equal(new Set(box.map((l) => l.length)).size, 1);
});
