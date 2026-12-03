// Zero-dep tests for agile.mjs story size: a story's plan tasks and declared bytes against the ceilings the caller passes, read-only (D-19).
// Run: node --test tests/agile-plan-size.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, fileTree, payloadFile, startedAgile } from './planning.test.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';

const plan = (n) => `# Plan\n\n## Tasks\n\n${Array.from({ length: n }, (_, i) => `### Task ${i + 1}: step ${i + 1}\n\n- **Verify:** run it\n`).join('\n')}`;

/** A project holding ST-1, whose files are a.txt (10 bytes), b.txt (25 bytes) and missing.txt, which isn't on disk, and whose plan holds five tasks. */
function world(t) {
  const dir = startedAgile('cad-psize-', t);
  writeFileSync(join(dirname(dir), 'a.txt'), '0123456789');
  writeFileSync(join(dirname(dir), 'b.txt'), 'x'.repeat(25));
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'd', acceptance: ['a'], files: ['a.txt', 'b.txt', 'missing.txt'], builds_on: [], size: 'S', plan: plan(5) }));
  assert.equal(made.ok, true, JSON.stringify(made));
  return dir;
}

/** The call, after checking it changed no byte under the agile folder. */
function size(dir, ...flags) {
  const before = fileTree(agileDir(dir));
  const got = agileCli(dir, 'story', 'size', '--id', 'ST-1', ...flags);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
  return got;
}

test('five tasks over a ceiling of 4 is one plan-too-many-tasks entry, and within at 5', (t) => {
  const dir = world(t);
  const over = size(dir, '--max-tasks', '4');
  assert.equal(over.ok, true, JSON.stringify(over));
  assert.equal(over.tasks, 5);
  assert.equal(over.over.length, 1);
  assert.deepEqual([over.over[0].kind, over.over[0].story, over.over[0].measured, over.over[0].ceiling], ['plan-too-many-tasks', 'ST-1', 5, 4]);
  assert.deepEqual([over.compared, over.within], [['max_tasks'], false]);
  const within = size(dir, '--max-tasks', '5');
  assert.deepEqual([within.over, within.within], [[], true]);
});

test('declared bytes are the files on disk, a missing one counts as absent, and a ceiling one under the sum is one plan-too-many-bytes entry', (t) => {
  const dir = world(t);
  const over = size(dir, '--max-bytes', '34');
  assert.deepEqual([over.bytes, over.absent], [35, 1]);
  assert.equal(over.over.length, 1);
  assert.deepEqual([over.over[0].kind, over.over[0].measured, over.over[0].ceiling], ['plan-too-many-bytes', 35, 34]);
  assert.equal(size(dir, '--max-bytes', '35').within, true);
  const both = size(dir, '--max-tasks', '4', '--max-bytes', '35');
  assert.deepEqual([both.compared, both.over.map((o) => o.kind)], [['max_tasks', 'max_bytes'], ['plan-too-many-tasks']]);
});

test('with no ceiling within is null, an empty plan counts 0 tasks, and a ceiling that is not a whole number is refused', (t) => {
  const dir = world(t);
  const none = size(dir);
  assert.deepEqual([none.ok, none.within, none.compared, none.over], [true, null, [], []]);
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: '' })).ok, true);
  assert.equal(size(dir, '--max-tasks', '0').tasks, 0);
  for (const bad of ['2.5', 'four']) {
    const got = size(dir, '--max-tasks', bad);
    assert.deepEqual([got.ok, got.reason], [false, 'bad-args'], bad);
  }
  assert.equal(size(dir, '--max-bytes', '').ok, false);
});
