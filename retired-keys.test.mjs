// Tests for lib/retired-keys.mjs - the retired-vocabulary map both config
// faces read. Run: node --test tests/retired-keys.test.mjs
//
// ONE test() per row, deliberately: a table asserted inside a single test()
// with a sequential loop reports the loop's count, not the rows', so a row that
// never ran still looks green (prior-project finding, CAPTURE.md).
// Only node: builtins. The lib is pure; the model.* rows alone call `config.mjs check` to prove `set` takes the replacement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RETIRED_KEYS, retiredKeyError, retiredKeysIn } from '../cadence-core/bin/lib/retired-keys.mjs';

// --- the retired rail, pinned byte for byte (CER-01 AC4, D-03) ---------------

const RETIRED_KEYS_FILE = fileURLToPath(new URL('../cadence-core/bin/lib/retired-keys.mjs', import.meta.url));
// Re-pinned for the version 7 retirements: the user's rulings on taking out the dropped commands are the decision
// a change to that file has to be.
const RETIRED_KEYS_SHA256 = '9c7c1661366136ed374603b64fd1ed89f9242666c21a5ee1315a44f3a930eaff';

test('lib/retired-keys.mjs is byte-identical - the eight risk.override.* keys stay retired', () => {
  // WHAT THIS PROTECTS. D-03 keeps the retired family retired because a key cannot live in config.schema.json and
  // the retired registry at once. `stakes` is the same rule running the other way: it left the schema in v3.7.12 and
  // joined this map in the same commit, and it may not be in both.
  //
  // WHAT TO DO WHEN THIS GOES RED: re-read D-03 before re-pinning. A deliberate edit to that file is a DECISION,
  // not a refresh, and updating the constant to whatever the file now hashes to is how the decision gets reversed by
  // somebody who never read it.
  const sha = createHash('sha256').update(readFileSync(RETIRED_KEYS_FILE)).digest('hex');
  assert.equal(sha, RETIRED_KEYS_SHA256,
    'cadence-core/bin/lib/retired-keys.mjs changed. CER-01 D-03 locks this file: the eight risk.override.* keys stay '
    + 'retired. Re-read D-03 before re-pinning this digest.');
});

// --- retiredKeyError: the write face ------------------------------------------

test('model.profile points at the roles block, not at a key the write face refuses', () => {
  // D-07. It used to render `use "stakes" instead`, and `stakes` is retired as
  // of v3.7.12 - so the message sent a user to `config.mjs set stakes=...`, which
  // this same map then refuses. A retirement pointer that lands on another
  // retirement is worse than no pointer: it costs the user a second round trip
  // to learn the first answer was dead.
  const e = retiredKeyError('model.profile');
  assert.doesNotMatch(e, /use "stakes"/);
  assert.doesNotMatch(e, /use "/);            // nothing one-to-one took its place
  assert.match(e, /roles\.<role>\.model/);
  assert.match(e, /roles\.<role>\.effort/);
  assert.match(e, /\/cad-config --roles/);    // the migration that writes them
});

test('stakes reads as a v3.7.12 retirement naming the roles block and the interview', () => {
  // D-06. The whole point of the entry: a config that skipped the migration
  // meets a message naming its replacement instead of the generic `unknown key`
  // the schema's silence would otherwise produce.
  const e = retiredKeyError('stakes');
  assert.match(e, /^retired in v3\.7\.12: /);
  assert.match(e, /roles\.<role>\.model/);
  assert.match(e, /roles\.<role>\.effort/);
  assert.match(e, /\/cad-config --roles/);
  // and the seam that actually removes the key from the file, named so the
  // remediation needs no lookup - workflows/config.md forbids a hand edit.
  assert.match(e, /config\.mjs unset stakes/);
  assert.doesNotMatch(e, /use "/);            // no single key replaces a level
});

test('model.auto.escalate_on_failure reads as a removal, saying a failed try is not retried harder', () => {
  const e = retiredKeyError('model.auto.escalate_on_failure');
  assert.match(e, /retired in v2\.0\.0/);
  assert.match(e, /isn't retried at a harder effort anymore/);
  assert.doesNotMatch(e, /use "/);
});

test('model.auto.ceiling reads as a removal, naming no replacement key', () => {
  const e = retiredKeyError('model.auto.ceiling');
  assert.match(e, /retired in v2\.0\.0/);
  assert.match(e, /removed with the `auto` mode/);
  assert.match(e, /isn't retried at a harder effort anymore/);
  assert.doesNotMatch(e, /use "/);   // nothing took its place
});

test('model.auto.max_escalations reads as a removal, naming no replacement key', () => {
  const e = retiredKeyError('model.auto.max_escalations');
  assert.match(e, /retired in v2\.0\.0/);
  assert.match(e, /isn't retried at a harder effort anymore/); // why there is nothing to cap
  assert.doesNotMatch(e, /use "/);
});

test('review.mode is quiet on read and refused on write', () => {
  assert.deepEqual(retiredKeysIn({ review: { mode: 'panel' } }), []);
  assert.match(retiredKeyError('review.mode'), /checked separately/);
});

test('the risk review gate is quiet on read and refused on write', () => {
  assert.deepEqual(retiredKeysIn({ review: { triggers: { risk_surface: { gate: 'off' } } } }), []);
  assert.match(retiredKeyError('review.triggers.risk_surface.gate'), /^retired in v6\.0\.1: .*risky code review is gone/);
});

test('a live key is not retired: review.triggers.plan.tier and workflow.plan_check both return null', () => {
  // `stakes` was this row's first sample until v3.7.12 retired it; the row still
  // needs a key the schema DOES hold, or it stops distinguishing anything.
  assert.equal(retiredKeyError('review.triggers.plan.tier'), null);
  assert.equal(retiredKeyError('workflow.plan_check'), null);
});

test('a non-string key never throws and is not retired', () => {
  for (const k of [undefined, null, 5, {}, ['model.profile']]) {
    // @ts-expect-error - deliberately off-grammar input
    assert.equal(retiredKeyError(k), null, String(k));
  }
});

test('RETIRED_KEYS is frozen, so a caller cannot edit the shared map', () => {
  assert.equal(Object.isFrozen(RETIRED_KEYS), true);
  assert.equal(Object.isFrozen(RETIRED_KEYS['model.profile']), true);
});

test('review.triggers.pre_ship.gate reads as a removal naming the milestone', () => {
  const e = retiredKeyError('review.triggers.pre_ship.gate');
  assert.match(e, /retired in v3\.2\.0/);
  assert.match(e, /reviews every plan and everything built/);  // so there is nothing to set
  assert.doesNotMatch(e, /use "/);          // nothing took its place
});

test('review.triggers.pre_ship.tier and .effort each name v3.2.0 too', () => {
  for (const k of ['review.triggers.pre_ship.tier', 'review.triggers.pre_ship.effort']) {
    assert.match(retiredKeyError(k), /retired in v3\.2\.0/, k);
  }
});

// --- the four legacy test switches (v3.11.1, TST-06) --------------------------

/**
 * One row's contract: retired in v3.11.1, no replacement key, and a detail that
 * names both unset commands for that exact key and no testing policy to accept.
 * @param {string} key
 */
function assertLegacySwitchRow(key) {
  const e = retiredKeyError(key);
  assert.match(e, /^retired in v3\.11\.1: /);
  assert.doesNotMatch(e, /use "/);
  assert.ok(!e.includes('--testing'), e);
  assert.ok(!e.includes('testing policy'), e);
  assert.ok(e.includes(`config.mjs unset ${key} `) || e.includes(`config.mjs unset ${key}\``));
  assert.ok(e.includes(`config.mjs unset --global ${key}`));
  const w = retiredKeysIn(Object.fromEntries([[key.split('.')[0], { [key.split('.')[1]]: false }]]));
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.match(w[0], /was retired in v3\.11\.1 and is ignored/);
}

test('workflow.test_attack is retired in v3.11.1 and its detail names both unset commands', () => {
  assertLegacySwitchRow('workflow.test_attack');
});

test('workflow.test_evidence is retired in v3.11.1 and its detail names both unset commands', () => {
  assertLegacySwitchRow('workflow.test_evidence');
});

test('workflow.check_inspection is retired in v3.11.1 and its detail names both unset commands', () => {
  assertLegacySwitchRow('workflow.check_inspection');
});

test('workflow.independent_rerun is retired in v3.11.1 and its detail names both unset commands', () => {
  assertLegacySwitchRow('workflow.independent_rerun');
});

// --- the settings that went in version 7 --------------------------------------

const WENT_IN_V7 = [
  'testing.scope', 'testing.coverage.lines', 'testing.coverage.branches', 'testing.coverage.statements',
  'testing.coverage.include', 'testing.coverage.exclude', 'testing.coverage.commands', 'testing.strong_areas',
  'testing.required_jobs', 'git.forge_provider', 'git.forge_repo', 'git.forge_host',
  'model.escalate_on_failure', 'git.auto_branch', 'git.create_tag', 'git.on_land_cleanup', 'git.issue_check',
  'git.auto_close', 'planning.commit_docs', 'memory.backend', 'review.triggers.plan.gate', 'review.triggers.diff.gate',
  'review.triggers.diff.when', 'review.triggers.risk_surface.tier', 'review.triggers.risk_surface.effort',
  'review.consult.enabled', 'review.consult.tier', 'review.consult.effort', 'review.consult.attempt_threshold',
  'review.decision_review.tier', 'review.decision_review.effort',
  'review.triggers.risk_surface.surfaces', 'review.triggers.risk_surface.waive_routing_floor', 'review.reviewers',
  ...['openai', 'gemini', 'deepseek', 'deepinfra'].flatMap((name) => ['flagship', 'balanced', 'cheap'].map((tier) => `review.providers.${name}.tiers.${tier}`)),
];

test('each setting that went in version 7 is refused on a write and warned about once, also when its value is null', () => {
  for (const key of WENT_IN_V7) {
    const e = retiredKeyError(key);
    assert.match(e, /^retired in v7\.0\.0: /, key);
    assert.ok(e.includes(`config.mjs unset ${key}\``), e);
    assert.ok(e.includes(`config.mjs unset --global ${key}\``), e);
    const nested = (value) => key.split('.').reduceRight((inner, part) => ({ [part]: inner }), value);
    for (const value of ['x', null]) {
      const w = retiredKeysIn(nested(value));
      assert.equal(w.length, 1, `${key}: ${JSON.stringify(w)}`);
      assert.match(w[0], /was retired in v7\.0\.0 and is ignored/, key);
    }
  }
});

test('a config that holds every setting that went in version 7 gets one warning for each', () => {
  const all = {};
  for (const key of WENT_IN_V7) {
    const parts = key.split('.');
    let node = all;
    for (const part of parts.slice(0, -1)) node = node[part] ??= {};
    node[parts.at(-1)] = null;
  }
  assert.equal(retiredKeysIn(all).length, WENT_IN_V7.length);
});

// --- the eight risk.override.* keys (v2.7.0, decision 7a) ---------------------

/**
 * One row's contract: retired in v2.7.0, no replacement key, and a detail that says there is nothing left to waive.
 * @param {string} surface
 */
function assertRiskOverrideRow(surface) {
  const key = `risk.override.${surface}`;
  const e = retiredKeyError(key);
  assert.match(e, /^retired in v2\.7\.0: .*nothing to waive/);
  assert.doesNotMatch(e, /use "/);
  assert.equal(RETIRED_KEYS[key].replacement, null);
}

test('risk.override.auth is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('auth');
});

test('risk.override.migrations is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('migrations');
});

test('risk.override.billing is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('billing');
});

test('risk.override.concurrency is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('concurrency');
});

test('risk.override.destructive is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('destructive');
});

test('risk.override.secrets is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('secrets');
});

test('risk.override.api_contract is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('api_contract');
});

test('risk.override.untrusted_input is retired in v2.7.0 and says there is nothing to waive', () => {
  assertRiskOverrideRow('untrusted_input');
});


const CONFIG = fileURLToPath(new URL('../cadence-core/bin/config.mjs', import.meta.url));

/**
 * One row's contract: retired in v4.0.0, the error renders the roles replacement and both unset commands, the
 * read face warns once, and `config.mjs check` accepts the replacement, so the text never points at a refused write.
 * @param {string} key
 * @param {string} replacement
 */
function assertModelRow(key, replacement) {
  const e = retiredKeyError(key);
  assert.match(e, /^retired in v4\.0\.0: /);
  assert.ok(e.includes(`use "${replacement}" instead`), e);
  assert.ok(e.includes(`config.mjs unset ${key}`), e);
  assert.ok(e.includes(`config.mjs unset --global ${key}`), e);
  const [a, b, c] = key.split('.');
  const w = retiredKeysIn({ [a]: { [b]: { [c]: null } } });
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.match(w[0], /was retired in v4\.0\.0 and is ignored/);
  const checked = JSON.parse(execFileSync('node', [CONFIG, 'check', `${replacement}=null`], { encoding: 'utf8' }));
  assert.deepEqual(checked, { ok: true }, replacement);
}

test('model.overrides.cad-planner is retired in v4.0.0 and names roles.cad-planner.model', () => {
  assertModelRow('model.overrides.cad-planner', 'roles.cad-planner.model');
});

test('model.overrides.cad-assumptions-analyzer is refused on write and quiet on read', () => {
  const key = 'model.overrides.cad-assumptions-analyzer';
  const error = retiredKeyError(key);
  assert.match(error, /^retired in v6\.0\.0: /);
  assert.ok(error.includes(`config.mjs unset ${key}`));
  assert.ok(error.includes(`config.mjs unset --global ${key}`));
  assert.equal(RETIRED_KEYS[key].replacement, null);
  assert.deepEqual(retiredKeysIn({ model: { overrides: { 'cad-assumptions-analyzer': 'high' } } }), []);
});

test('model.overrides.cad-verifier is retired in v4.0.0 and names roles.cad-verifier.model', () => {
  assertModelRow('model.overrides.cad-verifier', 'roles.cad-verifier.model');
});

test('model.overrides.cad-reviewer is retired in v4.0.0 and names roles.cad-reviewer.model', () => {
  assertModelRow('model.overrides.cad-reviewer', 'roles.cad-reviewer.model');
});

test('model.overrides.cad-executor is retired in v4.0.0 and names roles.cad-executor.model', () => {
  assertModelRow('model.overrides.cad-executor', 'roles.cad-executor.model');
});

test('model.overrides.cad-plan-checker is retired in v4.0.0 and names roles.cad-plan-checker.model', () => {
  assertModelRow('model.overrides.cad-plan-checker', 'roles.cad-plan-checker.model');
});

test('model.effort.cad-planner is retired in v4.0.0 and names roles.cad-planner.effort', () => {
  assertModelRow('model.effort.cad-planner', 'roles.cad-planner.effort');
});

test('model.effort.cad-assumptions-analyzer is refused on write and quiet on read', () => {
  const key = 'model.effort.cad-assumptions-analyzer';
  const error = retiredKeyError(key);
  assert.match(error, /^retired in v6\.0\.0: /);
  assert.ok(error.includes(`config.mjs unset ${key}`));
  assert.ok(error.includes(`config.mjs unset --global ${key}`));
  assert.equal(RETIRED_KEYS[key].replacement, null);
  assert.deepEqual(retiredKeysIn({ model: { effort: { 'cad-assumptions-analyzer': 'high' } } }), []);
});

test('the three code map settings are refused on write and quiet on read', () => {
  for (const key of ['planning.code_map', 'roles.cad-mapper.model', 'roles.cad-mapper.effort']) {
    const error = retiredKeyError(key);
    assert.match(error, /^retired in v6\.0\.0: .*code map/);
    assert.ok(error.includes(`config.mjs unset ${key}`));
    assert.ok(error.includes(`config.mjs unset --global ${key}`));
    assert.equal(RETIRED_KEYS[key].replacement, null);
  }
  assert.deepEqual(retiredKeysIn({ planning: { code_map: true }, roles: { 'cad-mapper': { model: 'opus', effort: 'high' } } }), []);
});

test('model.effort.cad-verifier is retired in v4.0.0 and names roles.cad-verifier.effort', () => {
  assertModelRow('model.effort.cad-verifier', 'roles.cad-verifier.effort');
});

test('model.effort.cad-reviewer is retired in v4.0.0 and names roles.cad-reviewer.effort', () => {
  assertModelRow('model.effort.cad-reviewer', 'roles.cad-reviewer.effort');
});

test('model.effort.cad-executor is retired in v4.0.0 and names roles.cad-executor.effort', () => {
  assertModelRow('model.effort.cad-executor', 'roles.cad-executor.effort');
});

test('model.effort.cad-plan-checker is retired in v4.0.0 and names roles.cad-plan-checker.effort', () => {
  assertModelRow('model.effort.cad-plan-checker', 'roles.cad-plan-checker.effort');
});

// --- retiredKeysIn: the read faces --------------------------------------------

test('a config that set the pre-ship gate gets a v3.2.0 warning, not unrecognized-key', () => {
  // This repo's own .planning/config.json carried `review.triggers.pre_ship.gate`
  // until the trigger was deleted, so the upgrade path is not hypothetical.
  const w = retiredKeysIn({ review: { triggers: { pre_ship: { gate: 'off' } } } });
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.match(w[0], /review\.triggers\.pre_ship\.gate/);
  assert.match(w[0], /v3\.2\.0/);
});

test('a config still holding model.profile warns exactly once, naming the roles block', () => {
  const w = retiredKeysIn({ model: { profile: 'balanced' } });
  assert.equal(w.length, 1);
  assert.match(w[0], /model\.profile/);
  assert.match(w[0], /roles\.<role>\.model/);
  assert.match(w[0], /\/cad-config --roles/);
});

test('a config still carrying stakes warns on the read face with the same pointer', () => {
  // AC2's diagnostic half: every read face folds `retiredKeysIn` onto the
  // warnings it already carries, so a project that has not run the migration is
  // told what to do on its next command rather than at some later failure.
  const w = retiredKeysIn({ stakes: 'critical' });
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.match(w[0], /^config key "stakes" was retired in v3\.7\.12 and is ignored: /);
  assert.match(w[0], /roles\.<role>\.model/);
  assert.match(w[0], /roles\.<role>\.effort/);
  assert.match(w[0], /\/cad-config --roles/);
  assert.match(w[0], /config\.mjs unset stakes/);
});

test('the presence of the key is the fault, whatever value it holds', () => {
  // D-09: a retired KEY fails worse than a retired value - it resolves at the
  // default and reports a configured layer. So the check is value-agnostic.
  for (const v of [null, false, 0, '', 'balanced']) {
    assert.equal(retiredKeysIn({ model: { profile: v } }).length, 1, JSON.stringify(v));
  }
});

test('two retired auto keys yield two warnings, one each', () => {
  const w = retiredKeysIn({ model: { auto: { ceiling: 'quality', max_escalations: 1 } } });
  assert.equal(w.length, 2, JSON.stringify(w));
  assert.match(w.join(' '), /model\.auto\.ceiling/);
  assert.match(w.join(' '), /model\.auto\.max_escalations/);
});

test('a live config warns about nothing', () => {
  // The sample moved off `stakes` when v3.7.12 retired it: a config carrying it
  // is now the warning case two rows up, so leaving it here would have asserted
  // the opposite of what this row is for.
  assert.deepEqual(retiredKeysIn({
    workflow: { plan_check: true },
    parallelization: { enabled: true },
    roles: { 'cad-executor': { model: 'opus', effort: 'high' } },
  }), []);
});

test('a scalar at an intermediate segment yields no match and no throw', () => {
  assert.deepEqual(retiredKeysIn({ model: 5 }), []);
  assert.deepEqual(retiredKeysIn({ model: { auto: 'yes' } }), []);
  assert.deepEqual(retiredKeysIn({ model: null }), []);
});

test('an array at an intermediate segment yields no match and no throw', () => {
  assert.deepEqual(retiredKeysIn({ model: ['profile'] }), []);
  assert.deepEqual(retiredKeysIn({ model: { auto: ['ceiling'] } }), []);
});

test('a null or non-object config yields an empty list', () => {
  assert.deepEqual(retiredKeysIn(null), []);
  assert.deepEqual(retiredKeysIn(undefined), []);
  assert.deepEqual(retiredKeysIn([1, 2]), []);
  assert.deepEqual(retiredKeysIn(42), []);
  assert.deepEqual(retiredKeysIn('model.profile'), []);
});

// --- ARG-05: a prototype member is not a retirement ---------------------------

test('every Object.prototype member reads as not-retired, never as a v2.0.0 removal', () => {
  // RETIRED_KEYS is a plain frozen object, so a bare `RETIRED_KEYS[key]` answered
  // any of these with Object.prototype itself - truthy, with `since`,
  // `replacement` and `detail` all undefined - and `config.mjs check
  // '__proto__=1'` reported `retired in v2.0.0: undefined`. That is a WRONG
  // diagnostic rather than a missing one: it names a retirement that never
  // happened and sends the user looking for a replacement.
  //
  // The set is WALKED rather than hand-listed (D-13): `__defineGetter__` and its
  // three siblings sit beside the obvious `constructor` / `toString` / `valueOf`,
  // and a hand-list is how the next member the language adds stops being covered.
  const members = Object.getOwnPropertyNames(Object.prototype);
  assert.ok(members.length >= 12, JSON.stringify(members));
  for (const k of members) assert.equal(retiredKeyError(k), null, k);
});

test('workflow.inline_plan_threshold is retired in v5.1.0, says the planner writes every plan, and a config holding it warns', () => {
  const err = retiredKeyError('workflow.inline_plan_threshold');
  assert.match(err, /^retired in v5\.1\.0: /);
  assert.match(err, /planner agent writes every plan/);
  assert.match(err, /config\.mjs unset workflow\.inline_plan_threshold/);
  assert.match(err, /config\.mjs unset --global workflow\.inline_plan_threshold/);
  const w = retiredKeysIn({ workflow: { inline_plan_threshold: 5 } });
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.match(w[0], /"workflow\.inline_plan_threshold" was retired in v5\.1\.0 and is ignored/);
});

test('workflow.inline_plan_threshold at 3, the old template default, reads silently and set still refuses it', () => {
  assert.deepEqual(retiredKeysIn({ workflow: { inline_plan_threshold: 3 } }), []);
  assert.equal(retiredKeysIn({ workflow: { inline_plan_threshold: '3' } }).length, 1); // only the number the template wrote
  assert.equal(retiredKeysIn({ workflow: { inline_plan_threshold: null } }).length, 1);
  assert.match(retiredKeyError('workflow.inline_plan_threshold'), /^retired in v5\.1\.0: /);
  // quiet is this row's alone: every other retired key still warns at any value
  for (const k of Object.keys(RETIRED_KEYS)) if (k !== 'workflow.inline_plan_threshold') assert.ok(!Object.hasOwn(RETIRED_KEYS[k], 'quietAt'), k);
});

test('the guard costs the vocabulary nothing: a real retirement still reports since, replacement and detail', () => {
  // CONTEXT's flagged assumption, settled: `Object.hasOwn` changes nothing for a
  // key that IS retired, because every row is an own property of the frozen
  // literal. Checked on a row carrying all three fields at once - a non-default
  // `since` would have read as v2.0.0, and a dropped `detail` as `undefined`.
  const withReplacement = retiredKeyError('model.effort.cad-planner');
  assert.match(withReplacement, /^retired in v4\.0\.0: /);          // its own since
  assert.match(withReplacement, /use "roles\.cad-planner\.effort" instead/);
  assert.match(withReplacement, /routing reads nothing from this key/); // its own detail
  assert.doesNotMatch(withReplacement, /undefined/);

  // And a row whose `since` is NOT the v2.0.0 default, with no replacement.
  const removed = retiredKeyError('workflow.subagent_timeout');
  assert.match(removed, /^retired in v2\.7\.0: /);
  assert.match(removed, /workflow\.max_plan_tasks/);                 // its own detail
  assert.doesNotMatch(removed, /undefined/);
});
