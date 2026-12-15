import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTargetVersion, newerRelease, releaseTag } from '../cadence-core/bin/lib/release-decision.mjs';

test('the tag follows the existing version prefix or a release workflow trigger', () => {
  assert.equal(releaseTag('5.1.2', ['v5.1.1'], []), 'v5.1.2');
  assert.equal(releaseTag('5.1.2', [], ['on:\n  push:\n    tags:\n      - "v*"']), 'v5.1.2');
  assert.equal(releaseTag('5.1.2', ['5.1.1'], []), '5.1.2');
  assert.equal(releaseTag('v5.1.2', ['v5.1.1'], []), 'v5.1.2');
});

// --- normalizeTargetVersion -------------------------------------------------

test('normalize: strips a single leading v from the explicit version', () => {
  assert.equal(normalizeTargetVersion('v1.1.0-rc.2'), '1.1.0-rc.2');
  assert.equal(normalizeTargetVersion('1.1.0-rc.2'), '1.1.0-rc.2');
  assert.equal(normalizeTargetVersion('  v2.0.0  '), '2.0.0');
});

test('normalize: null when no explicit version is given (never invent one)', () => {
  assert.equal(normalizeTargetVersion(null), null);
  assert.equal(normalizeTargetVersion(undefined), null);
  assert.equal(normalizeTargetVersion(''), null);
  assert.equal(normalizeTargetVersion('   '), null);
  assert.equal(normalizeTargetVersion(/** @type {any} */ (42)), null);
});

/** Assert `lo` sorts strictly below `hi`, in both directions. */
const compare = (a, b) => newerRelease({ version: a, at: 0 }, { version: b, at: 0 });

function below(lo, hi) {
  assert.equal(compare(lo, hi), 1, `${lo} must sort below ${hi}`);
  assert.equal(compare(hi, lo), -1, `${hi} must sort above ${lo}`);
  assert.equal(compare(lo, lo), 0, `${lo} must equal itself`);
}

test('compare §11: 1.0.0-alpha < 1.0.0-alpha.1 (a longer identifier list wins a tie)', () => {
  below('1.0.0-alpha', '1.0.0-alpha.1');
});

test('compare §11: 1.0.0-alpha.1 < 1.0.0-alpha.beta (numeric ranks below alphanumeric)', () => {
  below('1.0.0-alpha.1', '1.0.0-alpha.beta');
});

test('compare §11: 1.0.0-alpha.beta < 1.0.0-beta (ASCII order, left to right)', () => {
  below('1.0.0-alpha.beta', '1.0.0-beta');
});

test('compare §11: 1.0.0-beta < 1.0.0-beta.2', () => {
  below('1.0.0-beta', '1.0.0-beta.2');
});

test('compare §11: 1.0.0-beta.2 < 1.0.0-beta.11 (numeric identifiers compare numerically, not as text)', () => {
  below('1.0.0-beta.2', '1.0.0-beta.11');
});

test('compare §11: 1.0.0-beta.11 < 1.0.0-rc.1', () => {
  below('1.0.0-beta.11', '1.0.0-rc.1');
});

test('compare §11: 1.0.0-rc.1 < 1.0.0 (a prerelease sorts below its own release)', () => {
  below('1.0.0-rc.1', '1.0.0');
});

test('compare: the numeric triple dominates - 2.0.0 > 1.9.9', () => {
  below('1.9.9', '2.0.0');
});

test('compare: build metadata is ignored entirely - 1.0.0+a, 1.0.0+b and 1.0.0 are all equal', () => {
  assert.equal(compare('1.0.0+a', '1.0.0+b'), 0);
  assert.equal(compare('1.0.0+a', '1.0.0'), 0);
  assert.equal(compare('1.0.0', '1.0.0+b'), 0);
});

test('compare: non-semver releases sort after semver even when more recent', () => {
  for (const version of ['1.0', 'latest', '01.2.3', '', null]) {
    const bad = { version, at: 2 };
    const good = { version: '1.0.0', at: 1 };
    assert.equal(newerRelease(bad, good), 1);
    assert.equal(newerRelease(good, bad), -1);
  }
});

test('compare: release versions are normalized before comparison', () => {
  assert.equal(compare('v1.0.0', '1.0.0'), 0);
});

test('compare: majors above Number.MAX_SAFE_INTEGER still order correctly', () => {
  below('9007199254740992.0.0', '9007199254740993.0.0');
});
