import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const land = readFileSync(join(root, 'skills', 'cad-land', 'SKILL.md'), 'utf8');
const workflow = name => readFileSync(join(root, 'cadence-core', 'workflows', 'land-' + name + '.md'), 'utf8');
const after = workflow('after');

test('land validates the base before counting commits, checking issues or publishing', () => {
  const check = land.indexOf('land-cleanup.mjs" cleanup --dir <root> --base <base>');
  assert.ok(check >= 0);
  for (const use of ['commits ahead', 'issue-check.mjs" check', 'git-publish.mjs" release', 'land-after.md']) {
    assert.ok(land.indexOf(use) > check, use);
  }
  assert.doesNotMatch(land.slice(0, check), /git [^\n`]*<base>/);
});

test('a refused base rules out all steps that need it', () => {
  const beforeCount = land.slice(0, land.indexOf('commits ahead'));
  assert.match(beforeCount, /baseRefused: true[^.]*leave out[^.]*base/);
});

test('every cleanup call passes the base', () => {
  const calls = (land + after).match(/land-cleanup\.mjs" cleanup.*/g);
  assert.equal(calls.length, 2);
  for (const call of calls) assert.match(call, / --base <base>/);
});

test('only the merged source can be reaped, after syncing the base and handling the tag', () => {
  assert.match(land, /Only when[^.]*merged[^.]*land-after\.md/);
  assert.match(after, /land-cleanup\.mjs" cleanup --dir <root> --base <base> --branch '<branch>' --merged true --sync/);
  assert.doesNotMatch(land + after, /git (?:checkout|switch|pull)\b/);
  assert.match(after, /--sync[^]*land-release\.md[^]*reap: true[^]*git-publish\.mjs" reap --dir <root> --branch '<branch>' --base <base>/);
});

test('a failed or disabled sync ends the run before tagging or deleting', () => {
  const sync = after.slice(0, after.indexOf('land-release.md'));
  assert.match(sync, /action: "halt"[^.]*stop/);
  assert.match(sync, /action: "skip"[^]*end/);
});
