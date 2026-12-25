// Zero-dep tests for the highest requirement IDs an old project handed on, which epic intake counts past.
// Run: node --test tests/agile-carry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIGHEST_HEADING, highestIds, readHighest } from '../cadence-core/bin/lib/agile-carry.mjs';

test('one number is one number however it is padded, and #41 is its own prefix', () => {
  assert.deepEqual(highestIds(['XX-5', 'XX-05']).map((id) => Number(id.slice(3))), [5]);
  assert.deepEqual(highestIds(['#7', '#41', 'XX-2']), ['#41', 'XX-2']);
  // a number past what can be counted on is no highest
  assert.deepEqual(highestIds([`XX-${'9'.repeat(40)}`, 'XX-3']), ['XX-3']);
});

test('a requirements file reads back exactly the IDs under the heading, and none without it', () => {
  assert.deepEqual(readHighest(`# Requirements\n\n- **XX-01**: one\n\n${HIGHEST_HEADING}\n\n- XX-07\n- #9\n`), ['XX-07', '#9']);
  assert.deepEqual(readHighest('# Requirements\n\n- **XX-01**: one\n- XX-09\n'), []);
});

test('the highest-numbers heading inside a code fence is not read', () => {
  assert.deepEqual(readHighest(`# Requirements\n\n\`\`\`\n${HIGHEST_HEADING}\n\n- XX-09\n\`\`\`\n`), []);
});
