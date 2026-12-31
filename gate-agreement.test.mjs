// Check the tier and effort defaults for each review trigger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateAgreementIssues, reviewTriggers } from '../cadence-core/bin/lib/gate-agreement.mjs';

const TIERS = ['flagship', 'balanced', 'cheap'];
const EFFORTS = ['minimal', 'low', 'medium', 'high'];

/** The enum each field is judged against - the row's OWN `values`, per the lib. */
const VALUES = { tier: TIERS, effort: EFFORTS };

// Rows that state no default in their purpose.
const PRE_PATCH = {
  'review.triggers.plan.tier': {
    type: 'enum', values: TIERS, default: 'flagship', src: 'repo',
    purpose: 'Model tier for the plan review',
  },
  'review.triggers.diff.tier': {
    type: 'enum', values: TIERS, default: 'balanced', src: 'repo',
    purpose: 'Model tier for the diff review',
  },
};

/** The defaults the shipped rows carry, keyed the way `clean` walks them. */
const SHIPPED_DEFAULTS = {
  plan: { tier: 'cheap', effort: 'low' },
  diff: { tier: 'cheap', effort: 'minimal' },
};

/** @param {Record<string, any>} [overrides] */
function clean(overrides = {}) {
  /** @type {Record<string, any>} */
  const keys = {};
  for (const [trigger, fields] of Object.entries(SHIPPED_DEFAULTS)) {
    for (const [field, dflt] of Object.entries(fields)) {
      keys[`review.triggers.${trigger}.${field}`] = {
        type: 'enum', values: VALUES[field], default: dflt, src: 'repo',
        purpose: `How the ${trigger} review's ${field} answers. Defaults to \`${dflt}\`; `
          + 'write any value here and that is what fires',
        ...(overrides[`${trigger}.${field}`] || {}),
      };
    }
  }
  return keys;
}

/** @param {Record<string, any>} keys */
const codes = (keys) => gateAgreementIssues(keys).map((i) => i.code);

// --- the trigger list is DERIVED (D-09) --------------------------------------

test('reviewTriggers reads the trigger names off the schema, in key order', () => {
  assert.deepEqual(reviewTriggers(clean()), ['plan', 'diff']);
});

test('reviewTriggers ignores effort and surfaces keys and any non-tier leaf', () => {
  assert.deepEqual(reviewTriggers({
    'review.triggers.plan.tier': {},
    'review.triggers.plan.effort': {},
    'review.triggers.risk_surface.surfaces': {},
    'review.reviewers': {},
    'review.triggers.tier': {},
    'review.triggers.deep.nested.tier': {},
  }), ['plan']);
});

test('a third trigger is walked the day its key lands, with no edit here', () => {
  const keys = clean();
  keys['review.triggers.spike.tier'] = {
    type: 'enum', values: TIERS, default: 'nonesuch', purpose: 'Model tier for the spike review',
  };
  const found = gateAgreementIssues(keys);
  assert.ok(found.some((i) => i.code === 'gate-default-invalid' && /spike/.test(i.detail)),
    JSON.stringify(found));
});

test('a schema with no trigger rows at all yields nothing', () => {
  assert.deepEqual(gateAgreementIssues({ 'review.reviewers': {} }), []);
});

test('BOTH fields of a trigger are walked, not the tier alone', () => {
  const keys = clean();
  delete keys['review.triggers.plan.effort'];
  const found = gateAgreementIssues(keys);
  assert.deepEqual(found.map((i) => i.code), ['gate-row-malformed']);
  assert.match(found[0].detail, /review\.triggers\.plan\.effort/);
});

// --- AC1: a schema that states no default, held to the rule -------------------

test('AC1: a purpose that states no default is reported, each one', () => {
  const missing = gateAgreementIssues(PRE_PATCH).filter((i) => i.code === 'gate-prose-missing');
  for (const trigger of ['plan', 'diff']) {
    assert.ok(missing.some((i) => i.detail.includes(`review.triggers.${trigger}.tier`)),
      `${trigger}: ${JSON.stringify(missing)}`);
  }
});

test('AC1: those defaults are all real members, so none is invalid', () => {
  const rows = gateAgreementIssues(PRE_PATCH).filter((i) => i.code === 'gate-default-invalid');
  assert.deepEqual(rows, []);
});

// --- the reconciled rows are clean -------------------------------------------

test('a real default with a purpose naming it yields no problem at all', () => {
  assert.deepEqual(gateAgreementIssues(clean()), []);
});

// --- the prose half ----------------------------------------------------------

test('a purpose naming NO member is gate-prose-missing, naming the key', () => {
  const keys = clean({ 'plan.tier': { purpose: 'Model tier for the plan review' } });
  const found = gateAgreementIssues(keys);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].code, 'gate-prose-missing');
  assert.match(found[0].detail, /review\.triggers\.plan\.tier/);
});

test('a purpose naming a DIFFERENT member is gate-prose-drift, naming both values', () => {
  const keys = clean({ 'diff.tier': {
    purpose: 'Model tier for the diff review. Defaults to `flagship`',
  } });
  const found = gateAgreementIssues(keys);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].code, 'gate-prose-drift');
  assert.match(found[0].detail, /"flagship"/);
  assert.match(found[0].detail, /"cheap"/);
});

test('the prose half is MANDATORY - a correct default does not excuse silent prose', () => {
  // The opt-in version of this rule is silenced by deleting one sentence, which
  // is the hole check 14 closes for CONTRACTS rows.
  const keys = clean({ 'diff.effort': {
    purpose: 'Reasoning effort for the diff review',
  } });
  assert.deepEqual(codes(keys), ['gate-prose-missing']);
});

test('a purpose that is not a string is gate-prose-missing, and says that is why', () => {
  const found = gateAgreementIssues(clean({ 'diff.tier': { purpose: 42 } }));
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].code, 'gate-prose-missing');
  assert.match(found[0].detail, /not a string/);
});

test('the clause grammar is case-insensitive and takes an unwrapped value', () => {
  const keys = clean({ 'diff.tier': { purpose: 'DEFAULTS TO cheap, the least strong' } });
  assert.deepEqual(gateAgreementIssues(keys), []);
});

test('the clause grammar takes "default to" and a quoted value too', () => {
  const keys = clean({ 'plan.effort': { purpose: 'Reasoning effort. Default to "low".' } });
  assert.deepEqual(gateAgreementIssues(keys), []);
});

test('naming a member OUTSIDE the clause is free prose, not a claim', () => {
  // A purpose is allowed to list the other members and say what they do; only a
  // `defaults to <value>` clause states what the row answers.
  const keys = clean({ 'plan.tier': {
    purpose: 'Model tier for the plan review. Defaults to `cheap`; set `balanced` for more, '
      + '`flagship` for the strongest',
  } });
  assert.deepEqual(gateAgreementIssues(keys), []);
});

test('a member that only PREFIXES a word in the purpose does not count as a clause', () => {
  // `cheap` inside `cheapest`: the value has to end where the clause does, or the
  // rule reports agreement it never read.
  const keys = clean({ 'diff.tier': { purpose: 'How the diff review defaults to cheapest' } });
  assert.deepEqual(codes(keys), ['gate-prose-missing']);
});

// --- the default half --------------------------------------------------------

test('a NULL default is gate-default-invalid - the sentinel is gone', () => {
  // It used to be exempt, meaning "the stakes level decides". With no level, a
  // null default is a value the resolver cannot answer.
  const found = gateAgreementIssues(clean({ 'plan.tier': { default: null } }));
  assert.ok(found.some((i) => i.code === 'gate-default-invalid'), JSON.stringify(found));
  assert.match(found[0].detail, /review\.triggers\.plan\.tier/);
  assert.match(found[0].detail, /null/);
});

test('a default OUTSIDE its own values is gate-default-invalid, naming the value', () => {
  // The typo class no other check in the tree can see: nothing else validates a
  // schema `default` against its own key's `values` enum, and config.mjs get
  // answers whatever is written there.
  const found = gateAgreementIssues(clean({ 'diff.tier': { default: 'chaep' } }));
  assert.ok(found.some((i) => i.code === 'gate-default-invalid'), JSON.stringify(found));
  assert.match(found[0].detail, /review\.triggers\.diff\.tier/);
  assert.match(found[0].detail, /"chaep"/);
});

test('a boolean default is gate-default-invalid too, not a silent pass', () => {
  const found = gateAgreementIssues(clean({ 'plan.tier': { default: false } }));
  assert.ok(found.some((i) => i.code === 'gate-default-invalid'), JSON.stringify(found));
  assert.match(found[0].detail, /false/);
});

test('an absent default reads as absent, never as null', () => {
  const keys = clean();
  delete keys['review.triggers.plan.tier'].default;
  const found = gateAgreementIssues(keys);
  assert.ok(found.some((i) => i.code === 'gate-default-invalid'), JSON.stringify(found));
  assert.match(found[0].detail, /\(absent\)/);
});

test('a default valid for ANOTHER field is still invalid here - each row has its own enum', () => {
  // `low` is an effort, not a tier: the vocabulary is the ROW's `values`, so a
  // value borrowed from a sibling row is refused.
  const found = gateAgreementIssues(clean({ 'plan.tier': { default: 'low' } }));
  assert.ok(found.some((i) => i.code === 'gate-default-invalid'), JSON.stringify(found));
  assert.match(found[0].detail, /flagship, balanced, cheap/);
});

// --- two faults, two problems -------------------------------------------------

test('a row with two faults reports both, rather than short-circuiting', () => {
  // A wrong default AND prose that names nothing: two edits, so two problems.
  const keys = clean({ 'diff.tier': {
    default: 'chaep', purpose: 'Model tier for the diff review',
  } });
  assert.deepEqual(codes(keys).sort(), ['gate-default-invalid', 'gate-prose-missing']);
});

test('an invalid default whose prose names a real member reports invalid AND drift', () => {
  // The prose half never stands down because the default half spoke: the
  // purpose really does disagree with the row, and fixing one leaves the other.
  const keys = clean({ 'plan.tier': { default: null } });
  assert.deepEqual(codes(keys).sort(), ['gate-default-invalid', 'gate-prose-drift']);
});

// --- malformed input ----------------------------------------------------------

test('a schema row that is not an object is gate-row-malformed, never a throw', () => {
  const keys = clean();
  keys['review.triggers.diff.tier'] = 'cheap';
  const found = gateAgreementIssues(keys);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].code, 'gate-row-malformed');
  assert.match(found[0].detail, /review\.triggers\.diff\.tier/);
});

test('a non-object schema map yields nothing, never a throw', () => {
  for (const bad of [null, undefined, 'x', 7, []]) {
    assert.deepEqual(gateAgreementIssues(bad), [], JSON.stringify(bad));
  }
});

test('a row with no values enum reports rather than passing green', () => {
  const keys = clean();
  delete keys['review.triggers.plan.tier'].values;
  assert.ok(codes(keys).includes('gate-default-invalid'), JSON.stringify(codes(keys)));
});
