// Reference-value tests for lib/require-int.mjs. Run: node --test tests/require-int.test.mjs
// Only node: builtins, per the repo's zero-dep ethos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireInt } from '../cadence-core/bin/lib/require-int.mjs';

test('requireInt: accepts a clean integer string', () => {
  assert.deepEqual(requireInt('4'), { ok: true, value: 4 });
});

test('requireInt: accepts a signed integer with surrounding whitespace', () => {
  assert.deepEqual(requireInt(' -2 '), { ok: true, value: -2 });
});

test('requireInt: rejects non-numeric, empty, whitespace-only, and non-integer strings', () => {
  assert.deepEqual(requireInt('abc'), { ok: false });
  assert.deepEqual(requireInt(''), { ok: false });
  assert.deepEqual(requireInt('  '), { ok: false });
  assert.deepEqual(requireInt('4.5'), { ok: false });
  assert.deepEqual(requireInt('4abc'), { ok: false });
});

test('requireInt: rejects a boolean true (valueless flag) and undefined', () => {
  assert.deepEqual(requireInt(true), { ok: false });
  assert.deepEqual(requireInt(undefined), { ok: false });
});

const PAST_SAFE = '9007199254740993'; // Number() of this is ...992, a different number
const FOUR_HUNDRED_DIGITS = '9'.repeat(400); // Number() of this is Infinity

test('requireInt: refuses a value past the safe-integer range', () => {
  assert.deepEqual(requireInt(PAST_SAFE), { ok: false });
  assert.deepEqual(requireInt(FOUR_HUNDRED_DIGITS), { ok: false });
  assert.deepEqual(requireInt(String(Number.MAX_SAFE_INTEGER)), {
    ok: true,
    value: Number.MAX_SAFE_INTEGER,
  });
});
