// Queue names still read by phase conversion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQueueName } from '../cadence-core/bin/lib/deferred-queue.mjs';

test('isQueueName selects a member filename and nothing that merely sits beside one', () => {
  for (const yes of ['DEFERRED-diff-plan-1.json', 'DEFERRED-plan-cad-plan-9d10919.json',
    'DEFERRED-diff-plan-1-r2.json']) {
    assert.equal(isQueueName(yes), true, yes);
  }
  for (const no of ['ADJUDICATION-diff-plan-1.json', 'REVIEW-diff-plan-1.md',
    'DEFERRED-.json', 'DEFERRED-diff-plan-1.json.bak', 'deferred-diff-plan-1.json',
    'RECORD.md', '', 'DEFERRED-diff-plan-1', 42, null, undefined]) {
    assert.equal(isQueueName(no), false, JSON.stringify(no));
  }
});
