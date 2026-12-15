// Bad input must not look like a fresh review or a successful count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tracePath } from '../cadence-core/bin/lib/trace.mjs';
import { scratch } from './planning.test.mjs';

const core = join(import.meta.dirname, '..', 'cadence-core');
const bin = join(core, 'bin');
const read = (file) => readFileSync(join(core, file), 'utf8');

function command(file, name) {
  const lines = read(file).split('\n').filter((l) => l.startsWith('node "') && l.includes(name));
  assert.equal(lines.length, 1, file);
  assert.ok(lines[0].startsWith('node "${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/' + name + ' '), lines[0]);
  return lines[0];
}

const count = () => command('references/triage-gate.md', 'planning.mjs" rearm-count');
const outside = () => command('references/review-inline.md', 'outside-review.mjs" run');

test('the gate and the inline reviewer each name one command with the required inputs', () => {
  assert.match(count(), /rearm-count <whose> --trigger <trigger> --base <base> --sha <head> \[--repo <dir>\]$/);
  assert.match(outside(), /--range <base>\.\.<head> \[--repo <dir>\] \| --path <plan> --against <file>\) --instruction-file <file> --out /);
});

function refused(cwd, args, reason) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stderr, '');
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, reason, result.stdout);
  assert.ok(answer.detail);
  assert.ok(!('spent' in answer || 'ran' in answer));
  return answer;
}

for (const [name, data] of [
  ['a truncated event', '{"event":"rear'],
  ['an array instead of an event', '[]'],
  ['literal null', 'null'],
  ['a non-object among valid events', '{"family":"outcome","event":"rearm","trigger":"risk_surface","base":"abc1234","sha":"def5678"}\n42'],
]) {
  test(`rearm-count refuses ${name}`, (t) => {
    const cwd = scratch('cad-count-', t);
    const file = tracePath(join(cwd, '.planning'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data + '\n');
    const args = count().split('" ')[1].replace('<whose>', '--phase 0').replace('<trigger>', 'risk_surface')
      .replace('<base>', 'abc1234').replace('<head>', 'def5678').replace(' [--repo <dir>]', '').split(' ');
    refused(cwd, [join(bin, 'planning.mjs'), ...args], 'unreadable-trace');
  });
}

function review(cwd, entry, reason) {
  writeFileSync(join(cwd, 'instruction'), 'Review this plan.');
  writeFileSync(join(cwd, 'input'), 'The plan must run.');
  const args = outside().split('" ')[1].replace('<trigger>', 'plan').replace('<whose review it is>', '--phase 0')
    .replace(/\(--range .*? \| --path <plan> --against <file>\)/, '--path plan --against input')
    .replace('<file>', 'instruction').replace('<a file in the scratch folder>', 'out').split(' ');
  const answer = refused(cwd, ['--preserve-symlinks-main', entry, ...args], reason);
  assert.equal(existsSync(join(cwd, 'out')), false);
  return answer;
}

test('outside review refuses a missing reviewer brief', (t) => {
  const cwd = scratch('cad-brief-', t);
  // Load the real entry point from an installation missing only its references.
  const local = join(cwd, 'bin');
  mkdirSync(local);
  for (const file of ['outside-review.mjs', 'lib', 'planning', 'route.mjs', 'review-provider.mjs']) {
    symlinkSync(join(bin, file), join(local, file));
  }
  writeFileSync(join(cwd, 'plan'), 'Apply the change.');
  const answer = review(cwd, join(local, 'outside-review.mjs'), 'internal');
  assert.match(answer.detail, /ENOENT.*reviewer-brief\.md/);
});

test('outside review refuses an empty artifact', (t) => {
  const cwd = scratch('cad-empty-', t);
  writeFileSync(join(cwd, 'plan'), '');
  const answer = review(cwd, join(bin, 'outside-review.mjs'), 'bad-args');
  assert.match(answer.detail, /plan.*empty/);
});

test('a stale menu token cannot return settings from another run', (t) => {
  const cwd = scratch('cad-catalog-', t);
  writeFileSync(join(cwd, 'run-token'), 'other');
  writeFileSync(join(cwd, 'catalog.json'), JSON.stringify({ settings: [{ key: 'one', value: 1 }] }));
  writeFileSync(join(cwd, 'terms.json'), '["one"]');
  const [, body] = read('workflows/config-menu.md').match(/^node -e '([^']+)'/m);
  const run = (script) => spawnSync(process.execPath, ['-e', script, cwd, 'mine'], { encoding: 'utf8' });
  const guarded = run(body);
  assert.equal(guarded.status, 1);
  assert.match(guarded.stderr, /scratch-stale/);
  assert.equal(guarded.stdout, '');
  // The same input leaks the other run's result when the token check is removed.
  const unguarded = run(body.replace(/if\(tok!==process\.argv\[2\]\)\{[^}]+\}/, ''));
  assert.equal(unguarded.status, 0, unguarded.stderr);
  assert.match(unguarded.stdout, /^one\t/);
});
