// Tests for lib/origin.mjs: the host and the owner/name a project's section is named after. No I/O.
// Run: node --test tests/origin.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOrigin } from '../cadence-core/bin/lib/origin.mjs';

test('readOrigin reads both url shapes, a port or an ssh scheme included', () => {
  for (const [url, host, slug] of [
    ['https://github.com/crenshawdev/cadence.git', 'github.com', 'crenshawdev/cadence'],
    ['git@GitHub.com:crenshawdev/cadence.git', 'github.com', 'crenshawdev/cadence'],
    // the subgroup path survives whole: dropping the middle would name another project
    ['https://gitlab.com/org/team/repo.git', 'gitlab.com', 'org/team/repo'],
    ['git@gitlab.com:org/team/repo.git', 'gitlab.com', 'org/team/repo'],
    ['ssh://git@ssh.jcrenshaw.dev:2222/crenshawdev/cadence.git', 'ssh.jcrenshaw.dev', 'crenshawdev/cadence'],
  ]) assert.deepEqual(readOrigin(url), { host, slug }, url);
});

test('readOrigin: no origin and garbage answer nothing, and a path with no owner answers no slug', () => {
  for (const none of ['', '   ', null, undefined, 42, 'not-a-url', 'https://github.com']) {
    assert.deepEqual(readOrigin(none), { host: null, slug: null }, String(none));
  }
  assert.deepEqual(readOrigin('https://github.com/cadence.git'), { host: 'github.com', slug: null });
});

test('a hostname carrying a control character is rejected, never cleaned', () => {
  // the host classes are `[^/:]+`, which admits a newline and an ESC
  const HOSTILE = ['\n INJECTED', '\r\nINJECTED', '\u001b[31mred', '\u0007', '\u2028INJECTED', '\u009b'];
  for (const evil of HOSTILE) {
    for (const url of [
      `https://evil.example${evil}/org/repo.git`,      // schemed
      `https://evil.example${evil}:2222/org/repo.git`, // schemed and ported
      `git@evil.example${evil}:org/repo.git`,          // scp-shaped
    ]) assert.deepEqual(readOrigin(url), { host: null, slug: null }, url);
  }
});
