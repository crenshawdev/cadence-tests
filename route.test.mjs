// Zero-dep tests for route.mjs. Run: node --test 'tests/*.test.mjs'
// Uses only node: builtins (no framework), matching the repo's zero-dep ethos.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, existsSync,
  symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rungFile, RUNG_FILES } from '../cadence-core/bin/lib/rung-agent.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { writeSprint } from './planning.test.mjs';

const ROUTE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'route.mjs');
const dir = mkdtempSync(join(tmpdir(), 'cad-route-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// A global-config path that does not exist, so tests are hermetic by default
// (never read the dev's real ~/.claude/cadence/config.json).
const NO_GLOBAL = join(dir, 'no-global.json');

// Write a config in the shape route.mjs now reads and return its path:
// everything the helper is handed goes under `model`. A counter guarantees
// uniqueness - deriving names from the config's content collided when two
// distinct configs shared a length/value.
let cfgN = 0;
function cfg(keys, name) {
  const p = join(dir, name || `c-${++cfgN}.json`);
  const model = keys || {};
  const body = {};
  if (Object.keys(model).length) body.model = model;
  writeFileSync(p, JSON.stringify(body));
  return p;
}

// A config written verbatim, for fixtures whose whole point is a shape the
// helper above deliberately cannot express (a key v2.0.0 retired).
function rawCfg(body, name) {
  const p = join(dir, name || `raw-${++cfgN}.json`);
  writeFileSync(p, JSON.stringify(body));
  return p;
}

// resolve() defaults to an isolated (missing) global layer; pass opts.global to
// point CADENCE_GLOBAL_CONFIG at a real global file for merge tests, and
// opts.schema to inject a config schema through CADENCE_CONFIG_SCHEMA. That
// injection is gated: route.mjs reads the variable only when CADENCE_TEST_SEAM
// is exactly `1`, so every fixture that sets a path sets the sentinel beside it
// (lib/test-seam.mjs).
function resolve(role, file, extra = [], opts = {}) {
  const args = ['resolve', '--role', role, ...(file ? ['--file', file] : []), ...extra];
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: opts.global || NO_GLOBAL };
  if (opts.schema) { env.CADENCE_CONFIG_SCHEMA = opts.schema; env.CADENCE_TEST_SEAM = '1'; }
  try {
    return JSON.parse(execFileSync('node', [ROUTE, ...args], { encoding: 'utf8', env }));
  } catch (e) {
    // Degraded results exit 1 (seam convention); the JSON line is on stdout.
    return JSON.parse(e.stdout);
  }
}

/** A user-global layer whose `review.reviewers` is `names` - the half of a
 * cross-model enrollment a repository cannot supply for the user (D-14). */
function globalNaming(names, name) {
  return rawCfg({ review: { reviewers: names } }, name || `global-reviewers-${++cfgN}.json`);
}

/** The shipped config schema, parsed fresh so a mutation stays local. */
const shippedSchema = () => JSON.parse(
  readFileSync(join(dirname(ROUTE), '..', 'config.schema.json'), 'utf8'));

/** A mutated schema on disk, for the injection door above. */
function writeSchema(schema, name) {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(schema));
  return path;
}

test('a resolve returns the whole bundle, and no level anywhere in it', () => {
  // The full-shape row: every field of the contract in one place. The per-role
  // defaults themselves are pinned one case per role below.
  const planner = resolve('cad-planner', cfg({}));
  assert.equal(planner.ok, true);
  assert.equal(planner.model, null);            // no key set, so no parameter
  assert.equal(planner.model_source, 'session');
  assert.equal(planner.effort, 'high');         // the schema's own default rung
  assert.equal(planner.agent, 'cad-planner');   // ...and that rung's file
  assert.equal(planner.escalated, false);       // a clean run never escalates
  assert.equal(planner.review.plan, 'advisory');
  // `tier` is gone: the model comes from the role's own key, not from a column
  // named after something else (D-03).
  assert.equal('tier' in planner, false);
  // ...and so is the level, both halves of it. Nothing selects a row any more,
  // so there is no row to report and no set-ness of one to qualify it with.
  assert.equal('stakes' in planner, false);
  assert.equal('stakes_set' in planner, false);
});

// The five roles have explicit defaults.

const ROLES = [
  { role: 'cad-planner', effort: 'high', agent: 'cad-planner', retry: 'xhigh', retryAgent: 'cad-planner-xhigh' },
  { role: 'cad-verifier', effort: 'high', agent: 'cad-verifier', retry: 'xhigh', retryAgent: 'cad-verifier-xhigh' },
  { role: 'cad-reviewer', effort: 'medium', agent: 'cad-reviewer-medium', retry: 'high', retryAgent: 'cad-reviewer' },
  { role: 'cad-executor', effort: 'high', agent: 'cad-executor', retry: 'xhigh', retryAgent: 'cad-executor-xhigh' },
  { role: 'cad-plan-checker', effort: 'low', agent: 'cad-plan-checker', retry: 'medium', retryAgent: 'cad-plan-checker-medium' },
];

// The no-config assertion is on the FIXTURE FILE's own parsed contents, not on
// the helper's intent: a roles block that happened to agree with the schema
// default would satisfy every other assertion here and prove nothing.
for (const c of ROLES) {
  test(`default ${c.role}: the schema's own rung, and no model`, () => {
    const file = cfg({}, 'no-keys.json');
    const written = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(written, {}, 'the default fixture must carry no keys at all');

    const r = resolve(c.role, file);
    assert.equal(r.ok, true);
    assert.equal(r.effort, c.effort, 'effort');
    assert.equal(r.agent, c.agent, 'agent');
    assert.equal(r.model, null, 'no key set, so no model parameter');
    assert.equal(r.model_source, 'session', 'nothing decided the model');
  });
}

test('a roles model replaces the model at every role and never touches its rung', () => {
  for (const c of ROLES) {
    const file = rawCfg({ roles: { [c.role]: { model: 'fable' } } }, `pin-${c.role}.json`);
    const r = resolve(c.role, file);
    assert.equal(r.model, 'fable', c.role);
    assert.equal(r.pinned, false, c.role);
    assert.equal(r.effort, c.effort, `${c.role} effort`); // frontmatter, untouched
    assert.equal(r.agent, c.agent, `${c.role} agent`);
  }
});

test('the review map with nothing configured is the schema defaults', () => {
  const want = { plan: 'advisory', diff: 'off', risk_surface: 'blocking' };
  assert.deepEqual(resolve('cad-planner', cfg({})).review, want);
});

test('risk_surface is blocking with nothing configured - a match is never waved through', () => {
  assert.equal(resolve('cad-planner', cfg({})).review.risk_surface, 'blocking');
});

test('a config gate that AGREES with the schema default is taken silently', () => {
  const c = rawCfg({ review: { triggers: { diff: { gate: 'off' } } } },
    'gate-agrees.json');
  const r = resolve('cad-planner', c);
  assert.equal(r.review.diff, 'off');
  assert.equal(r.warnings, undefined); // agreement is not news
});

test('a config gate that DISAGREES wins, and the reason names both values (D-04)', () => {
  // A `reason` and not a `warning`: a schema default is not a second authority
  // a user needs telling they overrode, it is what every other defaulted key
  // does. The warning existed because a level-keyed grid was the other side of
  // the disagreement, and that grid is gone.
  const c = rawCfg({ review: { triggers: { diff: { gate: 'blocking' } } } },
    'gate-disagrees.json');
  const r = resolve('cad-planner', c);
  assert.equal(r.review.diff, 'blocking');
  assert.equal(r.warnings, undefined, JSON.stringify(r.warnings));
  const said = r.reason.find((x) => x.startsWith('review.triggers.diff.gate='));
  assert.ok(said, JSON.stringify(r.reason));
  assert.match(said, /"blocking"/);   // the config value
  assert.match(said, /"off"/);        // ...and the default it beat
  // every other trigger still answers its own default
  assert.equal(r.review.plan, 'advisory');
  assert.equal(r.review.risk_surface, 'blocking');
});

test('an unset gate says the schema default answered it', () => {
  // The other half of "reason says which": a bundle a reader cannot trace back
  // to a source is the thing this vocabulary exists to prevent.
  const r = resolve('cad-planner', cfg({}));
  assert.ok(r.reason.some((x) => x === 'review.triggers.plan.gate: schema default "advisory"'),
    JSON.stringify(r.reason));
});

// --- the reviewer set beside the gate map (RVW-02) ---------------------------

test('no configured reviewers resolves every trigger to claude-subagent, silently', () => {
  // The shipped default: `review.reviewers` unset, so DEFAULTS backstops it and
  // the always-available subagent is the whole set. Nothing was dropped, so
  // there is nothing to warn about.
  const r = resolve('cad-reviewer', cfg({}));
  assert.deepEqual(r.reviewers, {
    plan: ['claude-subagent'], diff: ['claude-subagent'],
    risk_surface: ['claude-subagent'],
  });
  assert.equal(r.warnings, undefined);
});

test('a provider with no model id at the trigger\'s tier falls back, naming both', () => {
  // `review.reviewers: ["openai"]` with no `review.providers.openai.tiers.*`
  // set: the provider cannot be dispatched to, so the fire would go to a
  // subagent - the 2026-08-13 substitution. The fallback and its CAUSE are in
  // the return rather than inferred from a set the caller never sees resolved.
  // The user-global layer names openai too (D-14), so the TIER is the one
  // thing missing and the cause below is the tier cause.
  const c = rawCfg({ review: { reviewers: ['openai'] } },
    'reviewers-unavailable.json');
  const r = resolve('cad-reviewer', c, [], { global: globalNaming(['openai']) });
  assert.deepEqual(r.reviewers, {
    plan: ['claude-subagent'], diff: ['claude-subagent'],
    risk_surface: ['claude-subagent'],
  });
  const plan = r.warnings.find((w) => w.startsWith('plan:'));
  assert.ok(plan, JSON.stringify(r.warnings));
  assert.match(plan, /openai/);                               // the provider dropped
  assert.match(plan, /"cheap"/);                              // ...the tier it needed
  assert.match(plan, /review\.providers\.openai\.tiers\.cheap/); // ...the key that answers it
  assert.match(plan, /claude-subagent/);                      // ...and the fallback
  // ...and WHERE the tier came from, which is now the key's own schema default
  // rather than a row of a grid keyed on a level.
  assert.match(plan, /review\.triggers\.plan\.tier's schema default/);
});

test('an org/name tier id (one slash) keeps the provider, a path-shaped one drops it', () => {
  const g = globalNaming(['openai']);
  const at = (id, name) => resolve('cad-reviewer', rawCfg({
    review: { reviewers: ['openai'], providers: { openai: { tiers: { cheap: id } } } },
  }, name), [], { global: g });
  assert.deepEqual(at('zai-org/GLM-5.3', 'reviewers-slash-ok.json').reviewers.plan, ['openai']);
  for (const [i, id] of ['/x', 'x/', 'a//b', 'a/../b', 'a/b/c'].entries()) {
    const r = at(id, `reviewers-slash-bad-${i}.json`);
    assert.deepEqual(r.reviewers.plan, ['claude-subagent'], id);
    assert.match(r.warnings.find((w) => w.startsWith('plan:')), /not a model id/, id);
  }
});

test('a provider WITH a model id at that tier is the resolved reviewer', () => {
  // Every trigger defaults to `cheap`, so that is the tier this provider has to
  // be configured at to be placed at all.
  const c = rawCfg({
    review: { reviewers: ['openai'], providers: { openai: { tiers: { cheap: 'gpt-5-mini' } } } },
  }, 'reviewers-available.json');
  const g = globalNaming(['openai']);
  const r = resolve('cad-reviewer', c, [], { global: g });
  assert.deepEqual(r.reviewers.plan, ['openai']);
  assert.deepEqual(r.reviewers.risk_surface, ['openai']);
  assert.deepEqual(r.reviewers.diff, ['openai']);
  // The PAIRED NEGATIVE, or the row above passes on a resolver that never reads
  // the tier: the same provider configured at a tier nothing resolves at is not
  // placed anywhere.
  const wrong = rawCfg({
    review: { reviewers: ['openai'], providers: { openai: { tiers: { flagship: 'gpt-5' } } } },
  }, 'reviewers-wrong-tier.json');
  assert.deepEqual(resolve('cad-reviewer', wrong, [], { global: g }).reviewers.plan, ['claude-subagent']);
});

test('a configured tier id that is not a model id drops the provider and says so (D-17)', () => {
  // A hand-edited or cloned config can carry what `config.mjs set` would have
  // refused, so the read face treats it as no model - and says it was MALFORMED,
  // which is not the same cause as "nothing configured".
  const g = globalNaming(['openai']);
  const bad = rawCfg({
    review: { reviewers: ['openai'], providers: { openai: { tiers: { cheap: 'gpt 5' } } } },
  }, 'reviewers-malformed-id.json');
  const r = resolve('cad-reviewer', bad, [], { global: g });
  assert.deepEqual(r.reviewers.plan, ['claude-subagent']);
  const plan = r.warnings.find((w) => w.startsWith('plan:'));
  assert.ok(plan, JSON.stringify(r.warnings));
  assert.match(plan, /review\.providers\.openai\.tiers\.cheap/);
  assert.match(plan, /"gpt 5"/);
  assert.match(plan, /not a model id/);
  assert.doesNotMatch(plan, /has no model id/);
  // The same layer with a conforming id keeps the provider.
  const good = rawCfg({
    review: { reviewers: ['openai'], providers: { openai: { tiers: { cheap: 'gpt-5' } } } },
  }, 'reviewers-conforming-id.json');
  assert.deepEqual(resolve('cad-reviewer', good, [], { global: g }).reviewers.plan, ['openai']);
});

test('a config-set tier wins over the schema default for the availability test (D-04)', () => {
  // The tier a LAYER set is a user assertion and the schema default is the
  // fallback, so a trigger the layer moved is placed where the layer says and
  // every other trigger still answers the default.
  const c = rawCfg({
    review: {
      reviewers: ['openai'],
      providers: { openai: { tiers: { flagship: 'gpt-5' } } },
      triggers: { plan: { tier: 'flagship' } },
    },
  }, 'reviewers-tier-set.json');
  const r = resolve('cad-reviewer', c, [], { global: globalNaming(['openai']) });
  assert.deepEqual(r.reviewers.plan, ['openai']);
  assert.deepEqual(r.reviewers.diff, ['claude-subagent']); // still cheap, unassigned
  assert.match(r.warnings.find((w) => w.startsWith('diff:')), /schema default/);
});

test('one available reviewer beside one unavailable keeps the set and names the drop', () => {
  const c = rawCfg({
    review: {
      reviewers: ['claude-subagent', 'gemini'],
      providers: { openai: { tiers: { flagship: 'gpt-5' } } },
    },
  }, 'reviewers-partial.json');
  const r = resolve('cad-reviewer', c, [], { global: globalNaming(['gemini']) });
  assert.deepEqual(r.reviewers.plan, ['claude-subagent']);
  const plan = r.warnings.find((w) => w.startsWith('plan:'));
  assert.match(plan, /gemini has no model id/);   // the tier cause, not the global one
  assert.match(plan, /leaving \[claude-subagent\]/);
});

// --- a cross-model provider needs the user-global layer to name it (D-14) ----
//
// A repo layer arrives with a clone, and review-provider.mjs takes the provider
// key from the user's environment first, so a committed `review.reviewers`
// alone must not send the user's code out on the user's key.

const OPENAI_AT_CHEAP = { openai: { tiers: { cheap: 'gpt-5-mini' } } };
const TRIGGERS = ['plan', 'diff', 'risk_surface'];

test('D-14 (a): only the repo names openai, at a resolvable tier - placed nowhere, the warning names the user-global config', () => {
  const c = rawCfg({ review: { reviewers: ['claude-subagent', 'openai'], providers: OPENAI_AT_CHEAP } },
    'd14-repo-only.json');
  const r = resolve('cad-reviewer', c);
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['claude-subagent'], t);
  const plan = r.warnings.find((w) => w.startsWith('plan:'));
  assert.match(plan, /openai is not named by the user-global config's review\.reviewers/);
  assert.match(plan, /repository's review\.reviewers alone cannot enable/);
  assert.doesNotMatch(plan, /has no model id/, 'the global cause reads differently from the tier cause');
  assert.deepEqual(r.reviewers_global, []);
});

test('D-14 (b): both layers name it - placed, and reviewers_global lists the cross-model names only', () => {
  const c = rawCfg({ review: { reviewers: ['claude-subagent', 'openai'], providers: OPENAI_AT_CHEAP } },
    'd14-both.json');
  const r = resolve('cad-reviewer', c, [], { global: globalNaming(['claude-subagent', 'openai', 'gemini']) });
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['claude-subagent', 'openai'], t);
  assert.equal(r.warnings, undefined);
  // (g) exactly the cross-model names the user-global layer names.
  assert.deepEqual(r.reviewers_global, ['openai', 'gemini']);
});

test('D-14 (c): only the user-global layer names it and the repo sets no list - placed', () => {
  const c = rawCfg({ review: { providers: OPENAI_AT_CHEAP } }, 'd14-global-only.json');
  const r = resolve('cad-reviewer', c, [], { global: globalNaming(['openai']) });
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['openai'], t);
  // (g) again, the list the user wrote.
  assert.deepEqual(r.reviewers_global, ['openai']);
});

test('D-14 (d): the repo names it and the user-global layer names only claude-subagent - not placed', () => {
  const c = rawCfg({ review: { reviewers: ['openai'], providers: OPENAI_AT_CHEAP } }, 'd14-global-subagent.json');
  const r = resolve('cad-reviewer', c, [], { global: globalNaming(['claude-subagent']) });
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['claude-subagent'], t);
  assert.match(r.warnings.find((w) => w.startsWith('plan:')), /user-global config/);
  assert.deepEqual(r.reviewers_global, []);
});

test('D-14 (e): the repo names it and the user-global file does not parse - not placed', () => {
  // A torn file cannot prove the user's opt-in, so it fails closed.
  const c = rawCfg({ review: { reviewers: ['openai'], providers: OPENAI_AT_CHEAP } }, 'd14-torn.json');
  const torn = join(dir, 'd14-torn-global.json');
  writeFileSync(torn, '{"review":{"reviewers":["openai"]');
  const r = resolve('cad-reviewer', c, [], { global: torn });
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['claude-subagent'], t);
  assert.ok(r.warnings.some((w) => /failed to parse/.test(w)), JSON.stringify(r.warnings));
  assert.deepEqual(r.reviewers_global, []);
});

test('D-14 (f): CADENCE_GLOBAL_CONFIG naming the repo file is ONE layer - not placed', () => {
  // One file cannot be both halves, and a cloned repository cannot set the
  // environment variable that would make its own list count twice.
  const c = rawCfg({ review: { reviewers: ['openai'], providers: OPENAI_AT_CHEAP } }, 'd14-collapsed.json');
  const r = resolve('cad-reviewer', c, [], { global: c });
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['claude-subagent'], t);
  assert.deepEqual(r.reviewers_global, []);
});

test('D-14 (f) warning: the collapsed layer is named as one file, not as a list to edit', () => {
  // The file already names openai, so "not named by the user-global config's
  // review.reviewers" would send the user to add it where it already is.
  const c = rawCfg({ review: { reviewers: ['openai'], providers: OPENAI_AT_CHEAP } }, 'd14-collapsed-warn.json');
  const r = resolve('cad-reviewer', c, [], { global: c });
  const plan = r.warnings.find((w) => w.startsWith('plan:'));
  assert.ok(plan.includes(c), plan);
  assert.match(plan, /openai cannot be enabled: .* resolves to the repository's own config file/);
  assert.match(plan, /two layers are one file/);
  assert.match(plan, /point the user-global config at a separate file \(CADENCE_GLOBAL_CONFIG/);
  assert.doesNotMatch(plan, /is not named by the user-global config/);
  for (const t of TRIGGERS) assert.deepEqual(r.reviewers[t], ['claude-subagent'], t);
});

test('the reviewer set is its own field - `review` gains, loses and reorders nothing', () => {
  // D-05: folding reviewers into `review` turns each gate STRING into an
  // object and breaks every reader of the wiring table at once.
  const c = rawCfg({ review: { reviewers: ['openai'] } },
    'reviewers-beside.json');
  const r = resolve('cad-reviewer', c);
  assert.deepEqual(r.review, {
    plan: 'advisory', diff: 'off', risk_surface: 'blocking',
  });
  assert.deepEqual(Object.keys(r.review), Object.keys(r.reviewers));
});

// --- the risk_surface scope beside the gate map (CST-02) ---------------------

const ALL_SURFACES = ['auth', 'migrations', 'billing', 'concurrency', 'destructive',
  'secrets', 'api_contract', 'untrusted_input'];

test('the key absent from both layers resolves all eight, marked unanswered', () => {
  // D-12: absence means EVERYTHING and is a distinguishable state. Failing the
  // other way would narrow the only blocking review trigger on evidence nobody
  // supplied - and there would then be no state the one-time ask can detect.
  const r = resolve('cad-reviewer', cfg({}));
  assert.deepEqual(r.surfaces, ALL_SURFACES);
  assert.equal(r.surfaces_answered, false);
  assert.equal(r.warnings, undefined);
});

test('a repo layer setting two categories resolves exactly those two, marked answered', () => {
  const c = rawCfg({
    review: { triggers: { risk_surface: { surfaces: ['secrets', 'destructive'] } } } },
  'surfaces-two.json');
  const r = resolve('cad-reviewer', c);
  assert.deepEqual(r.surfaces, ['secrets', 'destructive']);
  assert.equal(r.surfaces_answered, true);
  assert.equal(r.warnings, undefined);
});

test('an entry outside the vocabulary fails SAFE and is NAMED, never narrowed to the valid subset', () => {
  // `nope` is a typo, not a decision to stop reviewing everything it isn't.
  // Accepting the valid subset would mark the question answered forever while
  // silently shrinking the only blocking gate - and the sibling test below
  // already fails safe on a scalar, so narrowing here gave one malformation
  // class two different answers.
  const c = rawCfg({
    review: { triggers: { risk_surface: { surfaces: ['secrets', 'nope'] } } } },
  'surfaces-bad-entry.json');
  const r = resolve('cad-reviewer', c);
  assert.deepEqual(r.surfaces, ALL_SURFACES, 'narrowed to the valid subset');
  assert.equal(r.surfaces_answered, false, 'a typo marked the question answered');
  const w = r.warnings.find((x) => x.includes('surfaces'));
  assert.ok(w, JSON.stringify(r.warnings));
  assert.match(w, /"nope"/);
  assert.match(w, /untrusted_input/); // the accepted set, named
  assert.ok(r.warnings.some((x) => /all 8 stand/.test(x)), JSON.stringify(r.warnings));
});

test('a non-list value contributes nothing and all eight stand', () => {
  const c = rawCfg({
    review: { triggers: { risk_surface: { surfaces: 'secrets' } } } },
  'surfaces-scalar.json');
  const r = resolve('cad-reviewer', c);
  assert.deepEqual(r.surfaces, ALL_SURFACES);
  assert.equal(r.surfaces_answered, false);
  assert.match(r.warnings.find((x) => x.includes('surfaces')), /is not a list/);
});

test('a list that resolves to no category reads as UNANSWERED, not as an empty scope', () => {
  const c = rawCfg({
    review: { triggers: { risk_surface: { surfaces: [] } } } },
  'surfaces-empty.json');
  const r = resolve('cad-reviewer', c);
  assert.deepEqual(r.surfaces, ALL_SURFACES);
  assert.equal(r.surfaces_answered, false);
  assert.match(r.warnings.find((x) => x.includes('surfaces')), /unanswered/);
});

test('the surface set is its own field - `review` and `reviewers` gain nothing', () => {
  const c = rawCfg({
    review: { triggers: { risk_surface: { surfaces: ['secrets'] } } } },
  'surfaces-beside.json');
  const r = resolve('cad-reviewer', c);
  assert.deepEqual(r.review, {
    plan: 'advisory', diff: 'off', risk_surface: 'blocking',
  });
  assert.deepEqual(Object.keys(r.review), Object.keys(r.reviewers));
  assert.deepEqual(r.surfaces, ['secrets']);
});

test('a schema rung default naming no rung of the role degrades to unresolved', () => {
  // Three sources answer the start rung and the schema's own default is the
  // last of them, so a default naming no rung this role FILES leaves nothing to
  // dispatch at. It must not emit half a bundle: three of the four knobs read
  // as a whole answer is worse than no answer, and `effort` is the field the
  // agent file itself is chosen by.
  const s = shippedSchema();
  s.keys['roles.cad-planner.effort'].default = null;
  const r = resolve('cad-planner', cfg({}), [],
    { schema: writeSchema(s, 'no-rung-default.json') });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unresolved');
  assert.match(r.hint, /roles\.cad-planner\.effort/);
});

// --- escalation, now one rung up from wherever it started ---------------------

test('the shipped DEFAULT holds a retry - escalation is opt-in, and the hold is diagnosable', () => {
  const missing = join(dir, 'no-config-at-all.json');
  const first = resolve('cad-plan-checker', missing);
  assert.equal(first.escalated, false);            // a clean run never escalates
  assert.equal(first.agent, 'cad-plan-checker');   // the schema default rung, `low`

  const retry = resolve('cad-plan-checker', missing, ['--attempt', '2']);
  assert.equal(retry.ok, true);
  assert.equal(retry.agent, 'cad-plan-checker');   // held, not climbed
  assert.equal(retry.effort, 'low');
  assert.equal(retry.escalated, false);
  assert.match(retry.reason.join(' '), /model\.escalate_on_failure/);
});

test('escalation climbs exactly ONE rung, on every role', () => {
  const file = cfg({ escalate_on_failure: true }, 'esc-on.json');
  for (const c of ROLES) {
    const r = resolve(c.role, file, ['--attempt', '2']);
    assert.equal(r.effort, c.retry, c.role);
    assert.equal(r.agent, c.retryAgent, c.role);
    assert.equal(r.escalated, true, c.role);
  }
});

test('escalation climbs from the CONFIGURED start, never from the schema default', () => {
  const file = rawCfg({ model: { escalate_on_failure: true },
    roles: { 'cad-plan-checker': { effort: 'high' } } }, 'start-high.json');
  const r = resolve('cad-plan-checker', file, ['--attempt', '2']);
  assert.equal(r.effort, 'xhigh');                       // one above `high`
  assert.equal(r.agent, 'cad-plan-checker-xhigh');
  assert.equal(r.escalated, true);
});

test('at the TOP rung a retry holds, and says there is nothing above it', () => {
  const file = rawCfg({ model: { escalate_on_failure: true },
    roles: { 'cad-executor': { effort: 'max' } } }, 'top-rung.json');
  const r = resolve('cad-executor', file, ['--attempt', '2']);
  assert.equal(r.effort, 'max');
  assert.equal(r.agent, 'cad-executor-max');
  assert.equal(r.escalated, false);
  assert.match(r.reason.join(' '), /rung held at max/);
});

test('model.escalate_on_failure: false holds the rung and names the key in reason', () => {
  const off = cfg({ escalate_on_failure: false });
  const r = resolve('cad-plan-checker', off, ['--attempt', '3']);
  assert.equal(r.escalated, false);
  assert.equal(r.agent, 'cad-plan-checker'); // the schema default rung
  assert.equal(r.effort, 'low');
  assert.match(r.reason.join(' '), /model\.escalate_on_failure/); // a held retry is diagnosable
});

// --- the retired key, spoken rather than silently ignored ---------------------

test('a config still holding model.profile warns and never reports a configured layer', () => {
  const stale = rawCfg({ model: { profile: 'balanced' } }, 'stale-profile.json');
  const r = resolve('cad-planner', stale);
  assert.equal(r.ok, true);                       // never blocks the spine
  assert.equal(r.effort, 'high');                 // resolved at the schema default
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /model\.profile/);  // names the key the user wrote
  // ...and the reason must not claim a layer supplied a rung no layer carried
  assert.match(r.reason.join(' '), /roles\.cad-planner\.effort default "high" \(unset in layers\)/);
});

test('a config still holding the dropped Codex keys resolves the Claude executor and says so', () => {
  // Baley's repo layer carried `codex.enabled` and `codex.timeout_ms`, and the
  // user-global layer carried `codex.sandbox`, when the Codex executor was
  // dropped before 3.9.0 shipped, and the review transport went with it. Each
  // must read as a warning naming its unset, never as a mode switch or a refusal.
  const repo = rawCfg({ roles: { 'cad-executor': { effort: 'high',
    codex: { enabled: true, timeout_ms: 1800000 } } },
  review: { providers: { openai: { transport: 'codex' } } } }, 'stale-codex-repo.json');
  const global = rawCfg({ roles: { 'cad-executor': { codex: { sandbox: 'danger-full-access' } } } },
    'stale-codex-global.json');
  const r = resolve('cad-executor', repo, [], { global });
  assert.equal(r.ok, true);
  assert.equal(r.codex_mode, undefined);
  assert.equal(r.effort, 'high');
  const w = (r.warnings || []).join(' ');
  for (const k of ['enabled', 'timeout_ms', 'sandbox']) {
    assert.match(w, new RegExp(`roles\\.cad-executor\\.codex\\.${k}" was retired in v3\\.9\\.0`), k);
  }
  assert.match(w, /config\.mjs unset --global roles\.cad-executor\.codex\.sandbox/);
  assert.match(w, /review\.providers\.openai\.transport" was retired in v3\.9\.0/);
});

test('the first reason names the LAYERS that were read, and claims nothing about them', () => {
  // It used to open on the stakes level's source, which was a claim about a
  // value; with the level gone there is no single value to make that claim
  // about, and every key says its own source in its own entry below.
  const r = resolve('cad-planner', cfg({}));
  assert.equal(r.reason[0], 'config layers: repo');
});

test('resolve: a non-integer --attempt is usage, not silently coerced (#45.2)', () => {
  const r = resolve('cad-planner', cfg({}), ['--attempt', 'abc']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');

  const ok = resolve('cad-planner', cfg({}), ['--attempt', '2']);
  assert.equal(ok.ok, true);
  assert.equal(ok.attempt, 2);
});

test('resolve: a valueless --file is usage, not reason:"internal" (both spellings)', () => {
  for (const extra of [['--file'], ['--file', '']]) {
    const r = resolve('cad-planner', null, extra);
    assert.equal(r.ok, false, extra.join(' '));
    assert.equal(r.reason, 'usage', `${extra.join(' ')}: ${JSON.stringify(r)}`);
    assert.match(r.detail, /--file/, extra.join(' '));
    assert.doesNotMatch(r.detail, /undefined/, extra.join(' '));
  }
  // The control: a real path still resolves, so the guard refuses only the gap.
  assert.equal(resolve('cad-planner', cfg({})).ok, true);
});

test('usage degradation: missing --role and unknown subcommand', () => {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  const bare = (args) => {
    try { return JSON.parse(execFileSync('node', [ROUTE, ...args], { encoding: 'utf8', env })); }
    catch (e) { return JSON.parse(e.stdout); }
  };
  assert.equal(bare(['resolve']).reason, 'usage');
  assert.equal(bare(['nonsense']).reason, 'usage');
  // The whole SYNOPSIS, because with no role there is no call to describe and
  // the refusal is the help. A role present-but-valueless gets the specific
  // sentence instead, pinned in the row below.
  assert.match(bare(['resolve']).detail, /\[--planning-root <dir>\]/);
});

test('ARG-06: a flag-shaped value is refused BY NAME, never swallowed as the value', () => {
  // The defect the declared rows in lib/arg-contract.mjs end. `parseArgs` read
  // a value as `a[++i]` with no flag-shape test, so a valueless flag ate the
  // flag after it: measured 2026-08-19, `resolve --role --attempt 2` returned
  // `{"ok":false,"reason":"unknown-role","role":"--attempt"}` - a refusal about
  // a role the caller never named, with the attempt silently reverted to 1.
  // That is the shape lib/seam-input.mjs's `flagValue` was written against, and
  // the row is the whole rule now: missing, empty and flag-shaped are one
  // refusal, naming the flag whose value went missing.
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  const raw = (args) => {
    try { return JSON.parse(execFileSync('node', [ROUTE, ...args], { encoding: 'utf8', env })); }
    catch (e) { return JSON.parse(e.stdout); }
  };
  /** @type {[string[], string][]} the call, and the flag its refusal must name */
  const cases = [
    [['resolve', '--role', '--attempt', '2'], '--role'],
    [['resolve', '--role', ''], '--role'],
    [['resolve', '--file', '--role', 'cad-planner'], '--file'],
    [['resolve', '--role', 'cad-planner', '--attempt', '--file', 'x.json'], '--attempt'],
  ];
  for (const [args, flag] of cases) {
    const where = args.join(' ');
    const r = raw(args);
    assert.equal(r.ok, false, where);
    // route.mjs's OWN vocabulary, never a code the contract minted (D-07), and
    // never a domain refusal about a value the caller never wrote.
    assert.equal(r.reason, 'usage', `${where}: ${JSON.stringify(r)}`);
    assert.match(r.detail, new RegExp(flag), where);
    // An ARGUMENT-SHAPE refusal fails before any config file is named, so there
    // is no layer whose diagnostics could ride along.
    assert.equal('warnings' in r, false, where);
  }
  // The control: every one of those flags spelled with a real value still
  // resolves, so the rows refuse the gap and nothing else.
  const good = resolve('cad-planner', cfg({}), ['--attempt', '2']);
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.attempt, 2);
});

// WATCHED FAILING AT 478b1ff, the tip of RVW-03's unpatched tree. Observed
// there: `resolve` carried no `reviewer_tiers` and no `reviewer_efforts` at all,
// so the two fields that reach a cross-model provider call were read at the fire
// site from a config key no layer sets.
const PANEL = {
  plan: ['cheap', 'low'],
  diff: ['cheap', 'minimal'],
  risk_surface: ['cheap', 'low'],
};

for (const [trigger, [tier, effort]] of Object.entries(PANEL)) {
  test(`the cross-model panel for ${trigger}: both halves ride the envelope`, () => {
    const r = resolve('cad-reviewer', cfg({}, 'panel-shipped.json'));
    assert.equal(r.ok, true);
    assert.equal(r.reviewer_tiers[trigger], tier, `${trigger} tier`);
    assert.equal(r.reviewer_efforts[trigger], effort, `${trigger} effort`);
    // Beside `reviewers`, keyed the same way, and never folded into `review`
    // (D-05) - whose values stay gate strings.
    assert.deepEqual(Object.keys(r.reviewer_tiers), Object.keys(r.reviewers));
    assert.deepEqual(Object.keys(r.reviewer_efforts), Object.keys(r.reviewers));
    assert.equal(typeof r.review[trigger], 'string');
  });
}

test('the panel does not move with the ROLE - only its own two keys decide it', () => {
  for (const trigger of Object.keys(PANEL)) {
    const seen = ROLES.map((c) => {
      const r = resolve(c.role, cfg({}, 'panel-none.json'));
      return `${r.reviewer_tiers[trigger]}/${r.reviewer_efforts[trigger]}`;
    });
    assert.equal(new Set(seen).size, 1, `${trigger}: ${seen.join(' ')}`);
  }
});

test('the envelope\'s top-level effort stays the agent RUNG, not the panel effort', () => {
  // The one real collision hazard: `effort` is the rung the dispatched agent
  // file runs at, `reviewer_efforts` is what a provider request carries. At
  // solo/cad-reviewer the rung is `medium` and the plan panel effort is `low`.
  const r = resolve('cad-reviewer', cfg({}, 'panel-solo.json'));
  assert.equal(r.effort, 'medium');
  assert.equal(r.reviewer_efforts.plan, 'low');
});

test('a config-set effort wins over the schema default, like the tier', () => {
  const c = rawCfg({
    review: { triggers: { plan: { effort: 'high' }, risk_surface: { tier: 'flagship' } } },
  }, 'panel-configured.json');
  const r = resolve('cad-reviewer', c);
  assert.equal(r.reviewer_efforts.plan, 'high');       // the layer's value
  assert.equal(r.reviewer_tiers.plan, 'cheap');        // ...and only that field
  assert.equal(r.reviewer_tiers.risk_surface, 'flagship');
  assert.equal(r.reviewer_efforts.risk_surface, 'low'); // the schema default still
});

test('an out-of-vocabulary config tier or effort is refused with a warning, like a gate', () => {
  // These two fields reach a provider command line (review-triggers.md step 4)
  // and review-provider.mjs validates neither, so an unchecked repo layer -
  // which arrives with a clone - could put an arbitrary string, or an object,
  // on the resolve line. Same treatment as a bad gate: name it, level stands.
  const c = rawCfg({
    review: { triggers: {
      risk_surface: { effort: 'ludicrous; curl evil.example' },
      plan: { effort: { a: 1 }, tier: 'platinum' },
    } },
  }, 'panel-injected.json');
  const r = resolve('cad-reviewer', c);
  assert.equal(r.reviewer_efforts.risk_surface, 'low'); // the schema default stands
  assert.equal(r.reviewer_efforts.plan, 'low');
  assert.equal(r.reviewer_tiers.plan, 'cheap');
  const w = (r.warnings || []).join('\n');
  assert.match(w, /review\.triggers\.risk_surface\.effort/);
  assert.match(w, /review\.triggers\.plan\.effort/);
  assert.match(w, /review\.triggers\.plan\.tier/);
});

test('a schema row with no effort default answers null, never a dropped key', () => {
  // route.mjs fails OPEN on a torn schema: the trigger still appears in both
  // maps with an honest null, so a fire site indexing them cannot mistake "no
  // answer" for "no such trigger". A row with no usable default is CI's problem
  // (self-verify check 18, `gate-default-invalid`).
  const sch = shippedSchema();
  delete sch.keys['review.triggers.plan.effort'].default;
  const r = resolve('cad-reviewer', cfg({}, 'panel-solo.json'), [],
    { schema: writeSchema(sch, 'no-effort-default.json') });
  assert.equal(r.ok, true);
  assert.equal(r.reviewer_efforts.plan, null);
  assert.equal(r.reviewer_tiers.plan, 'cheap');
});

test('unknown role degrades to ok:false (caller falls back to session default)', () => {
  const shipped = cfg({});
  const r = resolve('cad-nope', shipped);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unknown-role');
});

test('missing config file uses schema defaults, does not crash', () => {
  const r = resolve('cad-planner', join(dir, 'does-not-exist.json'));
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'high');   // the schema's own default rung
  assert.equal(r.model, null);      // ...and no key anywhere named a model
  assert.equal(r.reason[0], 'config layers: defaults');
});

// --- the level is gone from the envelope (RNG-04) -----------------------------
//
// `stakes` and `stakes_set` were a pair: the level, and whether a layer chose it
// or DEFAULTS stood in the layers' silence. Both leave the envelope with the key
// they described. This is the negative that would otherwise only be true by
// accident - a resolve that re-grew either field would still pass every other
// row in this file, because nothing else looks for their absence.

test('neither stakes nor stakes_set rides the envelope, key present or not', () => {
  // The second fixture is a config that still CARRIES the retired key, which is
  // what every project has until it runs the migration: it must resolve exactly
  // as the empty one does, not merely resolve.
  const empty = resolve('cad-planner', cfg({}, 'level-gone-empty.json'));
  const lingering = resolve('cad-planner',
    rawCfg({ stakes: 'critical' }, 'level-gone-lingering.json'));
  for (const r of [empty, lingering]) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal('stakes' in r, false);
    assert.equal('stakes_set' in r, false);
  }
  assert.equal(lingering.effort, empty.effort, 'a lingering level moved the rung');
  assert.equal(lingering.model, empty.model, 'a lingering level moved the model');
  assert.deepEqual(lingering.review, empty.review, 'a lingering level moved a gate');
});

// --- global config layer -----------------------------------------------------

test('global layer applies when no repo config is present', () => {
  const g = rawCfg({ roles: { 'cad-planner': { effort: 'max' } } }, 'g-rung-max.json');
  const r = resolve('cad-planner', join(dir, 'no-repo.json'), [], { global: g });
  assert.equal(r.effort, 'max');
  assert.equal(r.agent, 'cad-planner-max');
  assert.match(r.reason.join(' '), /config layers: global/);
});

test('repo config overrides the global layer (repo wins)', () => {
  const g = rawCfg({ roles: { 'cad-planner': { effort: 'max' } } }, 'g-rung-max2.json');
  const repo = rawCfg({ roles: { 'cad-planner': { effort: 'low' } } }, 'repo-rung-low.json');
  const r = resolve('cad-planner', repo, [], { global: g });
  assert.equal(r.effort, 'low');   // repo wins over global
  assert.equal(r.agent, 'cad-planner-low');
  assert.match(r.reason.join(' '), /config layers: global\+repo/);
});

test('layers deep-merge: a global model block and a repo roles key combine', () => {
  const g = cfg({ escalate_on_failure: false }, 'g-esc-off.json');
  const repo = rawCfg({ roles: { 'cad-plan-checker': { effort: 'xhigh' } } },
    'repo-rung-xhigh.json');
  // repo picks the rung; global supplies the model.* sub-key -> the retry is
  // held by a key the repo file never mentions.
  const r = resolve('cad-plan-checker', repo, ['--attempt', '2'], { global: g });
  assert.equal(r.effort, 'xhigh');
  assert.equal(r.agent, 'cad-plan-checker-xhigh'); // ...its STARTING rung
  assert.equal(r.escalated, false);
});

// --- the retired model.* keys move nothing ----------------------------------

test('a layer holding model.overrides and model.effort resolves as if they were not there', () => {
  const left = { model: { overrides: { 'cad-planner': 'opus' }, effort: { 'cad-planner': 'max' } } };
  const r = resolve('cad-planner', rawCfg(left, 'leftover-model-keys.json'));
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'high');             // the schema default rung, never the leftover max
  assert.equal(r.agent, 'cad-planner');
  assert.equal(r.model, null);
  assert.equal(r.model_source, 'session');
  assert.equal(r.pinned, false);
  // Whatever a warning says about the leftovers, none may call them the deciding key.
  assert.ok(!(r.warnings || []).some((w) => /wins over|does not apply|already the schema default/.test(w)),
    JSON.stringify(r.warnings));
  assert.doesNotMatch(r.reason.join(' '), /model\.(overrides|effort)/);
  // The same config with the roles keys set resolves the roles values.
  const both = resolve('cad-planner', rawCfg({ ...left, roles: { 'cad-planner': { model: 'haiku', effort: 'xhigh' } } },
    'leftover-and-roles.json'));
  assert.equal(both.model, 'haiku');
  assert.equal(both.model_source, 'roles.cad-planner.model');
  assert.equal(both.effort, 'xhigh');
  assert.equal(both.agent, 'cad-planner-xhigh');
  assert.equal(both.pinned, false);
  assert.ok(!(both.warnings || []).some((w) => /wins over|does not apply/.test(w)), JSON.stringify(both.warnings));
});

// --- the model named outright: roles.<role>.model (ROL-01) -------------------

test('a roles-block model and rung resolve together, and pinned stays FALSE', () => {
  // AC1's row: the two keys of one role's entry, and nothing else in the file.
  // `max` is above the planner's `high` schema default and `haiku` is a model
  // no default names, so neither can be the unset answer by accident.
  const c = rawCfg({ roles: { 'cad-planner': { model: 'haiku', effort: 'max' } } },
    'roles-model-planner.json');
  const r = resolve('cad-planner', c);
  assert.equal(r.ok, true);
  assert.equal(r.model, 'haiku');
  assert.equal(r.effort, 'max');
  assert.equal(r.agent, 'cad-planner-max');
  // `pinned` stays in the envelope for additive seam JSON and is always false; `model_source` says what decided.
  assert.equal(r.pinned, false);
  assert.equal(r.model_source, 'roles.cad-planner.model');
});

test('a roles model the host does not accept warns, and no parameter is sent (AC7)', () => {
  const c = rawCfg({ roles: { 'cad-planner': { model: 'notamodel' } } },
    'roles-model-bogus.json');
  const r = resolve('cad-planner', c);
  assert.equal(r.ok, true);                 // never blocks the spawn
  assert.equal(r.model, null);              // ...and never passes the string on
  assert.equal(r.pinned, false);
  assert.equal(r.model_source, 'session');  // the host's own model runs
  const named = (r.warnings || []).filter((w) => /roles\.cad-planner\.model/.test(w));
  assert.equal(named.length, 1, JSON.stringify(r.warnings));
  assert.match(named[0], /"notamodel"/);    // the string the user wrote
});

test('a rejected roles model leaves a model.overrides pin out of it', () => {
  // A typo in the roles key answers with the session's model, never the leftover pin's haiku.
  const c = rawCfg({
    model: { overrides: { 'cad-verifier': 'haiku' } },
    roles: { 'cad-verifier': { model: 'gpt-5' } } }, 'roles-model-vs-pin-bad.json');
  const r = resolve('cad-verifier', c);
  assert.equal(r.ok, true);
  assert.equal(r.model, null);              // never the pin's haiku
  assert.equal(r.pinned, false);
  assert.equal(r.model_source, 'session');
  assert.ok((r.warnings || []).some((w) => /"gpt-5"/.test(w)), JSON.stringify(r.warnings));
});

// --- shipped config.schema.json absent/malformed (#40) ----------------------

test('an unreadable schema degrades to ok:false, reason bad-schema, no stack', () => {
  // Both shapes of unreadable, one arm: a file that does not parse and a path
  // with no file at all. Neither may reach the caller as a stack trace, and
  // neither may resolve a bundle off remembered defaults - the schema is the
  // ONLY statement of them now, so an unreadable one is fatal by design.
  const bad = join(dir, 'bad-schema.json');
  writeFileSync(bad, '{ not json');
  const missing = join(dir, 'does-not-exist-schema.json');
  for (const path of [bad, missing]) {
    const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL,
      CADENCE_CONFIG_SCHEMA: path, CADENCE_TEST_SEAM: '1' };
    const raw = (() => {
      try {
        return execFileSync('node', [ROUTE, 'resolve', '--role', 'cad-planner'],
          { encoding: 'utf8', env });
      } catch (e) { return e.stdout; }
    })();
    const lines = raw.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, path); // exactly one JSON line, no raw stack trace
    const r = JSON.parse(lines[0]);
    assert.equal(r.ok, false, path);
    assert.equal(r.reason, 'bad-schema', path);
    assert.match(r.detail, new RegExp(path.split('/').pop()));
    assert.match(r.hint, /config\.schema\.json/);
  }
});

// --- reported effort == the frontmatter that actually runs (#64) ------------

// route.mjs REPORTS effort; it cannot SET it. Effort is definition-time
// frontmatter on the spawn-agent seam (seams.md), so the only thing that makes
// the reported value true is the agent file agreeing with the table. Prose in
// references/review-inline.md now tells the user which effort a
// claude-subagent review actually runs at (`cad-reviewer` = high), so that
// claim gets a test rather than a promise.
const AGENTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'agents');

/** Frontmatter `effort:` of a shipped agent file. */
function frontmatterEffort(agentName) {
  const src = readFileSync(join(AGENTS, `${agentName}.md`), 'utf8');
  const fm = src.split(/^---$/m)[1] ?? '';
  return (fm.match(/^effort:\s*(\S+)\s*$/m) || [])[1];
}

test('every rung the MAP names has an agent file carrying exactly that effort', () => {
  // The ladder-consistency row, and the one walk in this file that is
  // legitimate under D-11: it compares two INDEPENDENT sources - the rung map
  // and the frontmatter on disk - rather than deriving its expectations from
  // the thing under test. route.mjs REPORTS a rung's effort; the only thing
  // that makes the report true is the file for that rung agreeing.
  //
  // The whole map, where it used to be the subset the cells grid reached: with
  // the grid gone, a config layer can name ANY rung of any role, so every one
  // of them is now a rung a dispatch can land on.
  /** @type {Map<string,string>} agent-file stem -> the rung that produced it */
  const byName = new Map();
  for (const [role, { rungs }] of Object.entries(RUNG_FILES)) {
    for (const rung of Object.keys(rungs)) {
      const stem = rungFile(role, rung);
      assert.ok(stem, `${role} rung ${rung} has no file in RUNG_FILES`);
      byName.set(stem, rung);
    }
  }
  assert.equal(byName.size, 25, `routable agent names: ${[...byName.keys()].join(', ')}`);
  for (const [name, rung] of byName) {
    assert.ok(existsSync(join(AGENTS, `${name}.md`)), `agents/${name}.md must exist`);
    assert.equal(frontmatterEffort(name), rung, `${name} frontmatter effort`);
  }
});

// --- the injection is GATED behind CADENCE_TEST_SEAM (EXP-01) --------------

test('CADENCE_CONFIG_SCHEMA without the sentinel is ignored, and silently', () => {
  // The attack the gate exists to refuse: a repo-supplied `.envrc` or
  // devcontainer env block points the schema at a file whose `risk_surface`
  // gate default reads `off`, and the one trigger this repo blocks on goes
  // quiet. Unset the sentinel and the variable is not read at all - and
  // silently, with no warning field, because SCHEMA_PATH resolves at module
  // load, before any dispatch exists to carry one.
  const s = shippedSchema();
  s.keys['review.triggers.risk_surface.gate'].default = 'off';
  const hostile = writeSchema(s, 'ungated-schema.json');

  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL,
    CADENCE_CONFIG_SCHEMA: hostile };
  delete env.CADENCE_TEST_SEAM; // hermetic: never inherit an open seam
  // Hermetic about the REPO layer too, and for the same reason. With no
  // `--file` the resolve reads THIS repository's own `.planning/config.json`,
  // which still carries the retired `stakes` key, so the retirement notice
  // lands in `warnings[]` and the assertion below flips true for a cause that
  // has nothing to do with the sentinel. An absent path is a silent absence at
  // the config-merge seam, so this is an empty repo layer, not a fixture.
  const noRepoLayer = join(dir, 'no-repo-layer.json');
  const run = (e2) => JSON.parse(execFileSync('node',
    [ROUTE, 'resolve', '--role', 'cad-planner', '--file', noRepoLayer],
    { encoding: 'utf8', env: e2 }));
  const r = run(env);
  assert.equal(r.ok, true);
  assert.equal(r.review.risk_surface, 'blocking', 'the shipped default stood');
  assert.equal('warnings' in r, false);

  // The SAME file with the sentinel set DOES take, so the arm above is proving
  // the gate rather than a fixture path that never worked.
  const opened = run({ ...env, CADENCE_TEST_SEAM: '1' });
  assert.equal(opened.review.risk_surface, 'off');
});

// --- the gate-enum hole (AC6) ------------------------------------------------

test('a config gate outside the five values loses to the schema default, and says so', () => {
  // The CONTEXT-cited repro: this once resolved ok:true carrying "blockign",
  // silently replacing the deliberately-blocking risk_surface gate.
  const c = rawCfg({ review: { triggers: { risk_surface: { gate: 'blockign' } } } },
    'gate-typo.json');
  const r = resolve('cad-reviewer', c);
  assert.equal(r.ok, true);
  assert.equal(r.review.risk_surface, 'blocking'); // the schema default stands
  assert.equal(r.warnings.length, 1, JSON.stringify(r.warnings));
  assert.match(r.warnings[0], /blockign/);
  assert.match(r.warnings[0], /risk_surface/);
});

test('a gate of the wrong TYPE takes the same path as a typo', () => {
  for (const [label, gate] of [['number', 3], ['bool', true], ['object', { gate: 'off' }],
    ['array', ['off']]]) {
    const c = rawCfg({ review: { triggers: { diff: { gate } } } },
      `gate-type-${label}.json`);
    const r = resolve('cad-reviewer', c);
    assert.equal(r.ok, true, label);
    assert.equal(r.review.diff, 'off', label); // the diff gate's own default
    assert.equal(r.warnings.length, 1, `${label}: ${JSON.stringify(r.warnings)}`);
    assert.match(r.warnings[0], /review\.triggers\.diff\.gate/, label);
  }
});

test('a VALID disagreeing gate still wins - the check runs in front of D-04, not over it', () => {
  const c = rawCfg({ review: { triggers: { risk_surface: { gate: 'off' } } } },
    'gate-valid-disagree.json');
  const r = resolve('cad-reviewer', c);
  assert.equal(r.review.risk_surface, 'off'); // the user's key still decides
  assert.equal(r.warnings, undefined, JSON.stringify(r.warnings));
  assert.ok(r.reason.some((x) => /^review\.triggers\.risk_surface\.gate="off" \(config/.test(x)),
    JSON.stringify(r.reason));
});

test('the SCAFFOLDED template carries no triggers block, so nothing overrides the default', () => {
  // The template is the fixture, not a hand-written stand-in: a pre-written
  // gate WINS over the default, so a scaffolded repo would have carried a
  // pinned gate it never chose - which is the whole point of dropping the block
  // rather than retuning it.
  const template = JSON.parse(readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'templates', 'config.json'), 'utf8'));
  assert.equal(template.review.triggers, undefined, 'the template must write no gate at all');

  const r = resolve('cad-executor', rawCfg(template, 'pd-template.json'));
  assert.equal(r.review.diff, 'off');
  assert.deepEqual(r.warnings ?? [], [], String(r.warnings));
});

test('a VALID agreeing gate still emits no warning', () => {
  const c = rawCfg({ review: { triggers: { risk_surface: { gate: 'blocking' } } } },
    'gate-valid-agree.json');
  const r = resolve('cad-reviewer', c);
  assert.equal(r.review.risk_surface, 'blocking');
  assert.equal(r.warnings, undefined);
});

// --- the SCHEMA is read, never remembered ------------------------------------

test('an injected schema decides the gate - route.mjs reads the file, not a copy', () => {
  // The whole of what moving these answers into config.schema.json means: the
  // resolver holds no hand-kept vocabulary and no hand-kept default, so a schema
  // whose plan gate defaults to `deferred` resolves `deferred`.
  const sch = shippedSchema();
  sch.keys['review.triggers.plan.gate'].default = 'deferred';
  const r = resolve('cad-reviewer', cfg({}, 'sch-deferred.json'), [],
    { schema: writeSchema(sch, 'schema-deferred.json') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.review.plan, 'deferred');
});

test('the schema injection is GATED behind CADENCE_TEST_SEAM, like the table', () => {
  // Without the sentinel the variable is ignored and the SHIPPED schema is read,
  // silently. The gate is the point: this file sets every review trigger's gate,
  // so an ungated override turns a blocking gate off.
  const sch = shippedSchema();
  sch.keys['review.triggers.risk_surface.gate'].default = 'off';
  const path = writeSchema(sch, 'schema-ungated.json');
  const args = ['resolve', '--role', 'cad-reviewer', '--file', cfg({})];
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL, CADENCE_CONFIG_SCHEMA: path };
  const r = JSON.parse(execFileSync('node', [ROUTE, ...args], { encoding: 'utf8', env }));
  assert.equal(r.review.risk_surface, 'blocking', 'the ungated override was honoured');
});

test('a schema row with no values list accepts no configured gate at all', () => {
  // The vocabulary is the KEY's own `values`, so a row that carries none can be
  // matched by nothing - which fails toward the default rather than toward
  // letting an unchecked string reach the bundle.
  const sch = shippedSchema();
  delete sch.keys['review.triggers.risk_surface.gate'].values;
  const c = rawCfg({ review: { triggers: { risk_surface: { gate: 'off' } } } },
    'gate-no-values.json');
  const r = resolve('cad-reviewer', c, [], { schema: writeSchema(sch, 'schema-no-values.json') });
  assert.equal(r.review.risk_surface, 'blocking');
  assert.equal(r.warnings.length, 1, JSON.stringify(r.warnings));
  assert.match(r.warnings[0], /review\.triggers\.risk_surface\.gate/);
});

// --- the configured START rung, roles.<role>.effort (RNG-02) -----------------

test('a configured start rung reaches the top of a role\'s own ladder', () => {
  const file = rawCfg({ roles: { 'cad-planner': { effort: 'max' } } }, 'eff-planner.json');
  const r = resolve('cad-planner', file);
  assert.equal(r.effort, 'max');
  assert.equal(r.agent, 'cad-planner-max'); // solo/cad-planner starts at high
});

test('a start rung equal to the default says so rather than claiming a change', () => {
  const file = rawCfg({ roles: { 'cad-executor': { effort: 'high' } } }, 'eff-same.json');
  const r = resolve('cad-executor', file);
  assert.equal(r.effort, 'high');
  assert.match(r.reason.join(' '),
    /roles\.cad-executor\.effort="high" \(config, already the schema default rung\)/);
});

test('the start rung is read from the merged config LAYERS, never a plugin file', () => {
  // A global layer that does not carry the key plus a repo layer that does resolves the repo value.
  const g = cfg({}, 'g-no-effort.json');
  const repo = rawCfg({ roles: { 'cad-verifier': { effort: 'xhigh' } } }, 'repo-effort-only.json');
  const r = resolve('cad-verifier', repo, [], { global: g });
  assert.equal(r.effort, 'xhigh');          // from the repo layer
  assert.equal(r.agent, 'cad-verifier-xhigh');
  assert.match(r.reason.join(' '), /config layers: global\+repo/);
});

test('a hand-edited rung the role has no FILE for is refused, never fail-open dispatched', () => {
  // `ultra` is outside rung_order entirely, so only a hand-edited config reaches here. Handing it to the agentFor
  // fail-open would dispatch the base file while reporting `ultra` - a rung nothing ran at.
  const file = rawCfg({ roles: { 'cad-executor': { effort: 'ultra' } } }, 'eff-unmapped.json');
  const r = resolve('cad-executor', file);
  assert.equal(r.ok, true);                 // never blocks the spine
  assert.equal(r.effort, 'high');           // the schema default stands
  assert.equal(r.agent, 'cad-executor');    // ...and its file
  const named = (r.warnings || []).filter((w) => /roles\.cad-executor\.effort/.test(w));
  assert.equal(named.length, 1, JSON.stringify(r.warnings));
  assert.match(named[0], /"ultra"/);        // the value the user wrote
  assert.match(named[0], /high, xhigh/);    // ...and the rungs this role does have
  assert.match(named[0], /the next source down answers/);
});

// --- the same start rung, one key out: roles.<role>.effort (ROL-01) ----------

test('a roles-block start rung replaces the schema default, and picks that rung\'s file', () => {
  // cad-verifier defaults to high/cad-verifier, so an xhigh row FAILS the moment
  // the roles entry stops being read.
  const file = rawCfg({ roles: { 'cad-verifier': { effort: 'xhigh' } } },
    'roles-eff-verifier.json');
  const r = resolve('cad-verifier', file);
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'xhigh');
  assert.equal(r.agent, 'cad-verifier-xhigh');
  assert.equal(r.model, null);        // a rung key names no model
  assert.match(r.reason.join(' '),
    /roles\.cad-verifier\.effort="xhigh" \(config, over the schema default "high"\)/);
  assert.equal(r.warnings, undefined, JSON.stringify(r.warnings));
});

test('a rung outside the ladder loses its turn, and the schema default answers', () => {
  const r = resolve('cad-verifier', rawCfg({
    roles: { 'cad-verifier': { effort: 'hyper' } } }, 'roles-eff-stray.json'));
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'high');   // the schema default, last in the walk
  assert.equal(r.agent, 'cad-verifier');
  assert.ok((r.warnings || []).some((w) => /roles\.cad-verifier\.effort="hyper"/.test(w)), JSON.stringify(r.warnings));
  assert.match(r.reason.join(' '),
    /config\.schema\.json's roles\.cad-verifier\.effort default "high" \(unset in layers\)/);
});

test('a roles entry that is not a map contributes nothing, and a leftover model.effort does not answer', () => {
  // The defensive arm: a config layer arrives with a clone, so a scalar where the block belongs must fall back rather
  // than throw. It falls to the schema default, not to the leftover key.
  const file = rawCfg({
    model: { effort: { 'cad-verifier': 'xhigh' } },
    roles: { 'cad-verifier': 'xhigh' } }, 'roles-eff-scalar.json');
  const r = resolve('cad-verifier', file);
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'high');
  assert.match(r.reason.join(' '), /roles\.cad-verifier\.effort default "high" \(unset in layers\)/);
});

// --- a retry climbs from the rung that FAILED (D-02) --------------------------

test('a retry climbs one rung from the CONFIGURED start, not from the schema default', () => {
  const file = rawCfg({ model: { escalate_on_failure: true }, roles: { 'cad-verifier': { effort: 'medium' } } }, 'eff-retry-climb.json');
  const r = resolve('cad-verifier', file, ['--attempt', '2']);
  assert.equal(r.effort, 'high');             // one above the configured medium
  assert.equal(r.agent, 'cad-verifier');
  assert.equal(r.escalated, true);
  assert.match(r.reason.join(' '), /rung medium->high/);
});

test('a retry never resolves BELOW the rung that failed', () => {
  // The invariant the cells grid needed a `rung-demotion` CI rule to hold: a
  // configured xhigh start used to be swapped for a cell's `high` retry target,
  // which is a retry thinking LESS than the attempt that just failed. With
  // one-rung-up as the whole rule, that door does not exist.
  const file = rawCfg({ model: { escalate_on_failure: true }, roles: { 'cad-verifier': { effort: 'xhigh' } } }, 'eff-retry-hold.json');
  const r = resolve('cad-verifier', file, ['--attempt', '2']);
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'max');              // up from xhigh, never down
  assert.equal(r.agent, 'cad-verifier-max');
  assert.equal(r.escalated, true);
});

test('model.escalate_on_failure: false still wins over the start rung, unchanged', () => {
  const file = rawCfg({
    model: { escalate_on_failure: false }, roles: { 'cad-verifier': { effort: 'medium' } },
  }, 'eff-esc-off.json');
  const r = resolve('cad-verifier', file, ['--attempt', '2']);
  assert.equal(r.effort, 'medium');
  assert.equal(r.escalated, false);
  assert.match(r.reason.join(' '), /model\.escalate_on_failure: false/);
});

// --- ok:false carries what the config read found wrong (D-04) ----------------

test('unknown-role still reports the retired key the config is holding', () => {
  // The role check used to return BEFORE any layer was read, so a typo'd role
  // answered with nothing about the key redirecting every other dispatch.
  const stale = rawCfg({ model: { profile: 'balanced' } }, 'nofail-role-stale.json');
  const r = resolve('cad-nonesuch', stale);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unknown-role');
  assert.match(r.detail, /known roles:/);          // the existing contract stands
  assert.equal(r.warnings.length, 1, JSON.stringify(r.warnings));
  assert.match(r.warnings[0], /model\.profile/);
});

test('unresolved still reports it too, where the whole array was dropped', () => {
  const stale = rawCfg({ model: { profile: 'balanced' } },
    'nofail-unres-stale.json');
  const s = shippedSchema();
  s.keys['roles.cad-planner.effort'].default = null;
  const r = resolve('cad-planner', stale, [],
    { schema: writeSchema(s, 'nofail-unres-schema.json') });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unresolved');
  // Both diagnostics ride: the retired key the CONFIG holds, and the schema
  // default that resolved nothing. Dropping either leaves the caller with the
  // one thing it cannot act on.
  assert.ok(r.warnings.some((w) => /model\.profile/.test(w)), JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => /roles\.cad-planner\.effort/.test(w)),
    JSON.stringify(r.warnings));
});

test('a clean ok:false carries no empty warnings array', () => {
  // The field stays ABSENT when there is nothing to say, matching every ok:true
  // return - a caller testing `warnings` for truthiness must not start seeing
  // an empty array on every degraded resolve.
  const clean = cfg({}, 'nofail-clean.json');
  assert.equal('warnings' in resolve('cad-nonesuch', clean), false);
});

test('a usage refusal names no config layer, because none was read', () => {
  const r = resolve('', null, []);                 // no --role at all
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.equal('warnings' in r, false);
});

function traceRoot(t, name, breakTrace) {
  const root = mkdtempSync(join(tmpdir(), `cad-route-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const planning = join(root, '.planning');
  mkdirSync(planning, { recursive: true });
  writeFileSync(join(planning, 'config.json'), JSON.stringify({}));
  assert.equal(markAgile(planning).ok, true);
  // trace.jsonl as a DIRECTORY is the unwritable case: appendFileSync fails
  // EISDIR for ANY uid, where a chmod is silently a no-op under a root test
  // runner and would make this pass without proving anything.
  if (breakTrace) mkdirSync(join(recordsDir(planning), 'trace.jsonl'), { recursive: true });
  return planning;
}

/** The raw stdout bytes, for the comparison that has to be byte-for-byte. */
function resolveRaw(file, extra = []) {
  const args = ['resolve', '--role', 'cad-executor', '--file', file, ...extra];
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  try {
    return execFileSync('node', [ROUTE, ...args], { encoding: 'utf8', env });
  } catch (e) {
    return e.stdout;
  }
}

test('a planning root that is not a directory resolves clean and records nothing', (t) => {
  // The other unwritable shape: `.planning` is a REGULAR FILE, so every fs call
  // under it fails ENOTDIR. The config layer is unreadable there too, which is
  // its own (already-shipped) warning - the point here is that the trace adds
  // no field, no second warning and no crash on top of it.
  const base = mkdtempSync(join(tmpdir(), 'cad-route-notdir-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const planning = join(base, '.planning');
  writeFileSync(planning, 'not a directory');
  const r = resolve('cad-executor', join(planning, 'config.json'), []);
  assert.equal(r.ok, true);
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
  assert.equal(r.warnings.length, 1, JSON.stringify(r.warnings));
  assert.match(r.warnings[0], /failed to parse and was skipped/);
});

test('a resolve without a story leaves the trace alone', (t) => {
  const planning = traceRoot(t, 'trace-no-story', false);
  const r = resolve('cad-executor', join(planning, 'config.json'));
  assert.equal(r.ok, true);
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
});

test('a malformed --sprint is refused and routes nothing', (t) => {
  const { file: cfgPath, args } = floorRoot(t, {}, { 'ST-1': ['docs/README.md'] });
  for (const bad of [['--sprint', cfgPath], ['--sprint', 'missing.json'], ['--sprint', ''], ['--sprint']]) {
    const r = resolve('cad-executor', cfgPath, bad);
    assert.equal(r.ok, false, bad.join(' '));
    assert.equal(r.reason, 'usage', `${bad.join(' ')}: ${JSON.stringify(r)}`);
    assert.match(r.detail, /--sprint/, bad.join(' '));
  }
  const good = resolve('cad-executor', cfgPath, args);
  assert.equal(good.ok, true);
  assert.equal('warnings' in good, false, JSON.stringify(good));
  assert.equal(resolve('cad-executor', cfgPath).ok, true);
});

test('an unwritable trace leaves the envelope byte-identical', (t) => {
  const broken = traceRoot(t, 'bracket-broken', true);
  const clean = traceRoot(t, 'bracket-clean', false);
  const flags = [];
  const a = resolveRaw(join(broken, 'config.json'), flags);
  const b = resolveRaw(join(clean, 'config.json'), flags);
  assert.equal(a, b);
});

// --- the preview's two flags: --no-record and --planning-root -----------------

test('--planning-root reads the floor off the real tree while --file names a scratch config', (t) => {
  const answered = { review: { triggers: { risk_surface: { surfaces: ['auth'] } } } };
  const fx = floorRoot(t, answered, { 'ST-1': ['src/auth/session.rs'] });
  const scratch = rawCfg(answered, 'scratch-floor.json');
  const real = resolve('cad-executor', fx.file, fx.args);
  assert.equal(real.review.plan, 'blocking');
  const rooted = resolve('cad-executor', scratch, [...fx.args, '--planning-root', fx.planning]);
  assert.equal(rooted.review.plan, 'blocking');
  assert.deepEqual(floorReasons(rooted), floorReasons(real));
  const alone = resolve('cad-executor', scratch, fx.args);
  assert.equal(alone.ok, false);
  assert.equal(alone.reason, 'usage');
  assert.match(alone.detail, /--sprint .*is not on the agile path/);
});

test('a valueless --planning-root is refused, not read as the config\'s own directory', () => {
  const r = resolve('cad-executor', cfg({}), ['--planning-root']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.match(r.detail, /--planning-root/);
});


test('nothing fires `deferred` on its own - no schema default names it', () => {
  // 1. The shipped schema, read directly: every gate row, so a trigger ADDED to
  //    it is censused too rather than silently exempt.
  const keys = shippedSchema().keys;
  for (const [key, spec] of Object.entries(keys)) {
    if (!/^review\.triggers\.[^.]+\.gate$/.test(key)) continue;
    assert.notEqual(spec.default, 'deferred',
      `${key} defaults to deferred. Nothing fires it on its own this cycle (D-03): it is `
      + 'reachable by a config-set review.triggers.<t>.gate alone, and moving a default '
      + 'carries README.md, docs/METHOD.md, docs/WORKFLOW.md and .planning/DOCS-CLAIMS.md with it.');
  }

  // 2. What a resolve actually RETURNS with no config layer pinning a gate -
  //    the same question asked of the resolver rather than of its data, so a
  //    default injected anywhere between the schema and the envelope is caught
  //    by the half that never reads the schema.
  const r = resolve('cad-reviewer', cfg({}, 'deferred-hold.json'));
  assert.equal(r.ok, true, String(r.reason));
  for (const [trigger, gate] of Object.entries(r.review)) {
    assert.notEqual(gate, 'deferred',
      `an unconfigured resolve answers ${trigger} with deferred`);
  }

  // 3. And the door it IS reachable through still opens, or this arm would be
  //    pinning a dead value rather than holding a live one.
  const pinned = rawCfg({ review: { triggers: { diff: { gate: 'deferred' } } } },
    'gate-deferred-pin.json');
  assert.equal(resolve('cad-reviewer', pinned).review.diff, 'deferred');
});

const storyArgs = (planning, id = 'ST-1') => [
  '--sprint', join(planning, 'agile/sprints/1/sprint.json'),
  '--story', join(planning, 'agile/stories', `${id}.json`),
];

let floorN = 0;
function floorRoot(t, config, stories = {}, repoFiles = {}) {
  const repo = mkdtempSync(join(tmpdir(), `cad-route-floor-${++floorN}-`));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const planning = join(repo, '.planning');
  mkdirSync(planning, { recursive: true });
  writeFileSync(join(planning, 'config.json'), JSON.stringify(config));
  const entries = Object.entries(stories);
  writeSprint(planning, entries.map(([id, spec]) => ({
    id, ...(Array.isArray(spec) ? { files: spec } : spec),
  })));
  const args = storyArgs(planning);
  for (const [rel, body] of Object.entries(repoFiles)) {
    const file = join(repo, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return { repo, planning, args, file: join(planning, 'config.json') };
}

/** The `risk floor:` entries of a bundle's reason list - the moves it MADE. */
const floorReasons = (r) => (r.reason || []).filter((x) => x.startsWith('risk floor: '));

// The surface set this repository itself answers, so the fixtures below are
// scoped exactly as a real project's are (D-10).
const ANSWERED = { review: { triggers: { risk_surface: {
  surfaces: ['secrets', 'destructive', 'untrusted_input'] } } } };

// A body carrying ONE anchored construct in an answered category. Assembled
// rather than spelled: this file is read by the same detector, and a plainly
// written credential assignment here would be a line it matches.
const SECRET_BODY = `export const FIXTURE_${'API'}_${'KEY'} = read();\n`;

test('floor: a clean story leaves the gate alone and says it read', (t) => {
  const fx = floorRoot(t, { ...ANSWERED },
    { 'ST-1': ['docs/README.md'] }, { 'docs/README.md': '# Readme\n' });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'advisory');
  // It read the plan and found nothing, and SAYS so - nothing raising is a
  // different fact from no floor having been computed.
  assert.ok(floorReasons(r).some((x) => /declaring nothing that touches/.test(x)),
    JSON.stringify(r.reason));
});

test('floor: a declared file on an answered surface raises the plan gate and cites it', (t) => {
  const fx = floorRoot(t, { ...ANSWERED },
    { 'ST-1': ['docs/README.md', 'src/load.mjs'] },
    { 'docs/README.md': '# Readme\n', 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  const cited = floorReasons(r);
  assert.ok(cited.some((x) => /src\/load\.mjs touches secrets/.test(x)), JSON.stringify(r.reason));
  assert.ok(cited.some((x) => /plan review "advisory" -> "blocking"/.test(x)),
    JSON.stringify(r.reason));
  // The surface is NAMED in the reason, which is AC5's last clause.
  assert.ok(cited.some((x) => /secrets/.test(x)), JSON.stringify(r.reason));
});

test('floor: a raise moves NOTHING else - the model, the rung and the other gates hold', (t) => {
  const plans = { 'ST-1': ['src/f.mjs'] };
  const clean = floorRoot(t, { ...ANSWERED }, plans, { 'src/f.mjs': '# nothing\n' });
  const risky = floorRoot(t, { ...ANSWERED }, plans, { 'src/f.mjs': SECRET_BODY });
  const c = resolve('cad-executor', clean.file, clean.args);
  const k = resolve('cad-executor', risky.file, risky.args);
  assert.equal(c.review.plan, 'advisory');
  assert.equal(k.review.plan, 'blocking');
  assert.equal(k.model, c.model);
  assert.equal(k.effort, c.effort);
  assert.equal(k.agent, c.agent);
  assert.equal(k.review.diff, c.review.diff);
  assert.equal(k.review.risk_surface, c.review.risk_surface);
  assert.deepEqual(k.reviewer_tiers, c.reviewer_tiers);
  assert.deepEqual(k.reviewer_efforts, c.reviewer_efforts);
});

test('floor: a config still CARRYING stakes changes nothing about what the floor does', (t) => {
  // The level is not a floor any more, and it is not an input to one either.
  // A project that has not run the migration yet must floor identically to one
  // that has, or the migration itself would move the routing.
  const withKey = floorRoot(t, { stakes: 'critical', ...ANSWERED },
    { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const without = floorRoot(t, { ...ANSWERED },
    { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const a = resolve('cad-executor', withKey.file, withKey.args);
  const b = resolve('cad-executor', without.file, without.args);
  assert.equal(a.review.plan, 'blocking');
  assert.equal(a.review.plan, b.review.plan);
  assert.equal(a.effort, b.effort);
  assert.equal(a.model, b.model);
  assert.equal('stakes' in a, false);
});

test('floor: a CONFIGURED plan gate stands, and the floor says it moved none', (t) => {
  // The config-wins precedence review-triggers.md states, held on the one gate
  // the floor touches: a gate the user validly set is what fires.
  const fx = floorRoot(t, { ...ANSWERED, review: { triggers: {
    risk_surface: { surfaces: ['secrets', 'destructive', 'untrusted_input'] },
    plan: { gate: 'advisory' } } } },
  { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'advisory');
  assert.ok(floorReasons(r).some((x) => /is configured, so the floor moved no gate/.test(x)),
    JSON.stringify(r.reason));
});

test('floor: an INVALID configured plan gate never won, so it does not withhold the raise', (t) => {
  // Test the ANSWER's validity, never the key's presence: a hand-edited typo
  // would otherwise leave a detected risk surface on an advisory plan review,
  // which is exactly what AC5 forbids.
  const fx = floorRoot(t, { ...ANSWERED, review: { triggers: {
    risk_surface: { surfaces: ['secrets', 'destructive', 'untrusted_input'] },
    plan: { gate: 'advisroy' } } } },
  { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
  const said = floorReasons(r).find((x) => /-> "blocking"/.test(x));
  assert.ok(said, JSON.stringify(r.reason));
  assert.match(said, /"advisroy"/);   // the invalid string, named
});

test('floor: a plan gate already AT or ABOVE blocking is left where it is', (t) => {
  const fx = floorRoot(t, { ...ANSWERED, review: { triggers: {
    risk_surface: { surfaces: ['secrets', 'destructive', 'untrusted_input'] },
    plan: { gate: 'adjudicated' } } } },
  { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'adjudicated');
});

test('floor: an UNANSWERED category cannot raise - the scope is the answered set (D-10)', (t) => {
  // The identical bytes under a config that answered only `destructive`: the
  // secrets construct is not looked for, so it is not reported and not raised.
  const fx = floorRoot(t, 
    { review: { triggers: { risk_surface: { surfaces: ['destructive'] } } } },
    { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'advisory');
  assert.deepEqual(r.surfaces, ['destructive']);
});

test('floor: a declared file that does not exist yet still evidences by PATH', (t) => {
  // The create-a-file plan: no body to read, and the path is still a
  // declaration. `src/auth/session.rs` is written by nothing here.
  const fx = floorRoot(t, { review: { triggers: { risk_surface: { surfaces: ['auth'] } } } },
    { 'ST-1': ['src/auth/session.rs'] });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
  assert.match(floorReasons(r)[0], /src\/auth\/session\.rs touches auth \(path segment auth\)/);
});


test('floor: an OVERSIZED declared body withholds the discount rather than reading as clean', (t) => {
  // 513 KiB clears MAX_BODY_BYTES, so the body is skipped - and the construct
  // inside it is therefore never seen. Before the fix that returned a bare
  // path, indistinguishable from a file the plan had yet to write, and the
  // scope discounted to solo on a file nobody had opened.
  const body = `const x = ${'JSON'}.${'parse'}(input);\n` + 'y\n'.repeat(300 * 1024);
  const fx = floorRoot(t, { ...ANSWERED },
    { 'ST-1': ['src/big.mjs'] }, { 'src/big.mjs': body });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  // RAISED, not passed as clean: nothing was proved, so the floor fails closed.
  assert.equal(r.review.plan, 'blocking');
  assert.ok((r.warnings || []).some((w) => /^risk floor: story agile\/stories\/ST-1\.json declares src\/big\.mjs, unread \(body over \d+ bytes\)/.test(w)),
    JSON.stringify(r.warnings));
  assert.ok(floorReasons(r).some((x) => /1 declared file in story agile\/stories\/ST-1\.json went unread/.test(x)),
    JSON.stringify(r.reason));
});

test('floor: a declared path that is not a REGULAR file is refused unopened and terminates', (t) => {
  // The bounded-I/O escape: `statSync` follows a symlink, and a link to a
  // character device reports size 0, so the byte bound passed and the read ran
  // on a stream with no EOF. `lstatSync` + isFile() is the check on what the
  // path RESOLVES to, which the lexical absolute/`..` check cannot make.
  if (!existsSync('/dev/zero')) return; // not a Linux/BSD host
  const fx = floorRoot(t, { ...ANSWERED }, { 'ST-1': ['src/link.mjs'] });
  mkdirSync(join(fx.repo, 'src'), { recursive: true });
  symlinkSync('/dev/zero', join(fx.repo, 'src/link.mjs'));
  // Reaching this assertion AT ALL is half the test: before the fix the
  // resolve read /dev/zero to an EOF that never comes.
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.ok((r.warnings || []).some((w) => /^risk floor: story agile\/stories\/ST-1\.json declares src\/link\.mjs, unread \(not a regular file\)/.test(w)),
    JSON.stringify(r.warnings));
});

test('floor: a declared path through a symlinked PARENT is refused at the repository boundary', (t) => {
  // `lstatSync` declines to follow only the FINAL component, so a symlinked
  // DIRECTORY put the read in another tree while the declared spelling stayed
  // repo-relative and clean - and this function's own claim, that a `--file`
  // pointed elsewhere cannot read this tree's files, was untrue for any
  // repository whose layout carries such a link.
  const outside = mkdtempSync(join(tmpdir(), 'cad-route-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  // Given a body on an ANSWERED surface on purpose: if these bytes were read,
  // the resolve would raise and cite them, so the silence below is a proof.
  writeFileSync(join(outside, 'load.mjs'), SECRET_BODY);
  const fx = floorRoot(t, { ...ANSWERED }, { 'ST-1': ['vendor/linked/load.mjs'] });
  mkdirSync(join(fx.repo, 'vendor'), { recursive: true });
  symlinkSync(outside, join(fx.repo, 'vendor', 'linked'));
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking', 'a body outside the tree passed as read');
  assert.ok((r.warnings || []).some((w) =>
    /^risk floor: story agile\/stories\/ST-1\.json declares vendor\/linked\/load\.mjs, unread \(path resolves outside the repository\)/.test(w)),
  JSON.stringify(r.warnings));
  assert.ok(floorReasons(r).some((x) => /1 declared file in story agile\/stories\/ST-1\.json went unread/.test(x)),
    JSON.stringify(r.reason));
  // Nothing was raised from the outside file's contents - the body never
  // reached the content pass at all.
  assert.deepEqual(floorReasons(r).filter((x) => /touches \w+ \(/.test(x)), []);
});

test('floor: an ordinary NESTED path is still read and still raises', (t) => {
  // The paired positive. Without it the boundary check above is satisfied by one
  // that refuses every declared body in the tree.
  const fx = floorRoot(t, { ...ANSWERED }, { 'ST-1': ['src/deep/nest/load.mjs'] },
    { 'src/deep/nest/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.match(floorReasons(r)[0], /src\/deep\/nest\/load\.mjs touches secrets/);
  assert.equal('warnings' in r, false, JSON.stringify(r.warnings));
});

test('floor: the planner is exempt and reports that the floor was not computed', (t) => {
  const fx = floorRoot(t, { ...ANSWERED },
    { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  assert.equal(resolve('cad-executor', fx.file, fx.args).review.plan, 'blocking');
  const r = resolve('cad-planner', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'advisory');
  assert.equal(r.effort, 'high');
  assert.deepEqual(floorReasons(r), [], JSON.stringify(r.reason));
  assert.ok(r.reason.some((x) => x.startsWith('no risk-floor computation: cad-planner')), JSON.stringify(r.reason));
});

test('floor: a --file pointed at ANOTHER tree reads that tree\'s files, not this one\'s', (t) => {
  // The repo root is the planning root's PARENT, which is the whole of what
  // scopes the content pass. The fixture declares a path this repository really
  // does carry on a risk surface; under the fixture's own root it does not
  // exist, so nothing is read and nothing raises.
  const fx = floorRoot(t, { ...ANSWERED }, { 'ST-1': ['cadence-core/bin/lib/config-merge.mjs'] });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'advisory');
  assert.deepEqual(floorReasons(r).filter((x) => /touches \w+ \(/.test(x)), []);
});

const CLEAN_PLAN = ['docs/README.md'];
const CLEAN_FILES = { 'docs/README.md': '# Readme\n' };

test('an absent story file is refused before routing', (t) => {
  const fx = floorRoot(t, ANSWERED);
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.match(r.detail, /--story .*ST-1\.json is not a file/);
});

test('a story with malformed JSON raises the floor and names the broken record', (t) => {
  const fx = floorRoot(t, ANSWERED, { 'ST-1': CLEAN_PLAN }, CLEAN_FILES);
  writeFileSync(fx.args[3], '{"files":[');
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.ok((r.warnings || []).some((w) => /^risk floor: agile\/stories\/ST-1\.json is not a valid story record .*isn't JSON/.test(w)),
    JSON.stringify(r.warnings));
  assert.ok(floorReasons(r).some((x) => /story agile\/stories\/ST-1\.json could not be read/.test(x)),
    JSON.stringify(r.reason));
});

test('a directory in place of the story record is refused before routing', (t) => {
  const fx = floorRoot(t, ANSWERED);
  mkdirSync(fx.args[3], { recursive: true });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.match(r.detail, /--story .*ST-1\.json is not a plain file/);
});

test('template-initialised: a repo scaffolded from the SHIPPED template reaches both arms', (t) => {
  const template = JSON.parse(readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'templates', 'config.json'), 'utf8'));
  const clean = floorRoot(t, template, { 'ST-1': CLEAN_PLAN }, CLEAN_FILES);
  const rc = resolve('cad-executor', clean.file, clean.args);
  assert.equal(rc.ok, true);
  assert.equal(rc.review.plan, 'advisory', JSON.stringify(rc.reason));
  const broken = floorRoot(t, template, { 'ST-1': CLEAN_PLAN }, CLEAN_FILES);
  writeFileSync(broken.args[3], '{');
  const rb = resolve('cad-executor', broken.file, broken.args);
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(rb.review.plan, 'blocking', JSON.stringify(rb.reason));
});

test('declared-nothing: a story with an empty files list does not pass as clean', (t) => {
  const fx = floorRoot(t, { ...ANSWERED }, { 'ST-1': [] }, CLEAN_FILES);
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.ok((r.warnings || []).some((w) => /^risk floor: story agile\/stories\/ST-1\.json: agile\/stories\/ST-1\.json declares no files at all/.test(w)),
    JSON.stringify(r.warnings));
  const said = floorReasons(r);
  assert.ok(said.some((x) => /story agile\/stories\/ST-1\.json declared no files at all/.test(x)),
    JSON.stringify(r.reason));
  assert.equal(said.some((x) => /declaring nothing that touches/.test(x)), false,
    JSON.stringify(r.reason));
});

test('a story without a files field raises the floor as an invalid record', (t) => {
  const fx = floorRoot(t, ANSWERED, { 'ST-1': { files: undefined } }, CLEAN_FILES);
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
  assert.ok(r.warnings.some((w) => /not a valid story record .*files/.test(w)), JSON.stringify(r.warnings));
  assert.ok(floorReasons(r).some((x) => /ST-1\.json could not be read/.test(x)), JSON.stringify(r.reason));
});

test('a Files line in the story plan cannot substitute for the declared files list', (t) => {
  const template = readFileSync(join(dirname(ROUTE), '..', 'templates', 'PLAN.md'), 'utf8');
  const story = { files: [], plan: `${template}\n### Task 1\n\n- **Files:** src/load.mjs\n` };
  const fx = floorRoot(t, ANSWERED, { 'ST-1': story }, { 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.equal(floorReasons(r).some((x) => /read clean, declaring nothing/.test(x)), false,
    JSON.stringify(r.reason));
});

test('declared-nothing: the model and the rung are untouched', (t) => {
  const fx = floorRoot(t, 
    { roles: { 'cad-executor': { model: 'haiku', effort: 'low' } }, ...ANSWERED },
    { 'ST-1': [] }, CLEAN_FILES);
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.model, 'haiku', JSON.stringify(r.reason));
  assert.equal(r.effort, 'low');
  assert.equal(r.review.plan, 'blocking');
});

const mixedSprint = (t) => floorRoot(t, { ...ANSWERED },
  { 'ST-1': ['docs/README.md'], 'ST-2': ['src/load.mjs'] },
  { 'docs/README.md': '# Readme\n', 'src/load.mjs': SECRET_BODY });

test('a clean story is not raised by its risky sibling', (t) => {
  const fx = mixedSprint(t);
  const clean = resolve('cad-executor', fx.file, fx.args);
  assert.equal(clean.ok, true);
  assert.equal(clean.review.plan, 'advisory');
  assert.ok(floorReasons(clean).some((x) => /story agile\/stories\/ST-1\.json read clean/.test(x)),
    JSON.stringify(clean.reason));
});

test('the risky story in the same sprint raises the floor', (t) => {
  const fx = mixedSprint(t);
  const risky = resolve('cad-executor', fx.file, storyArgs(fx.planning, 'ST-2'));
  assert.equal(risky.review.plan, 'blocking');
  assert.match(floorReasons(risky)[0], /^risk floor: story agile\/stories\/ST-2\.json: src\/load\.mjs touches secrets/);
});

test('a missing story never widens the scope to other stories', (t) => {
  const fx = mixedSprint(t);
  const r = resolve('cad-executor', fx.file, storyArgs(fx.planning, 'ST-9'));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.match(r.detail, /--story .*ST-9\.json is not a file/);
});

test('--story refuses bare and malformed values', (t) => {
  const fx = mixedSprint(t);
  const sprint = fx.args.slice(0, 2);
  for (const extra of [[...sprint, '--story'], ['--story'],
    [...sprint, '--story', ''], [...sprint, '--story', ' 1']]) {
    const r = resolve('cad-executor', fx.file, extra);
    assert.equal(r.ok, false, extra.join(' '));
    assert.equal(r.reason, 'usage', `${extra.join(' ')}: ${JSON.stringify(r)}`);
    assert.match(r.detail, /--story/);
  }
});

// --- lowering below the computed floor takes a named waiver (AC4) ------------
//
// The ONE way to route below the floor, and it is a NEW key inside
// `review.triggers.risk_surface` (D-03) - the eight `risk.override.<surface>`
// keys v2.0.0 retired stay retired, pinned byte-for-byte by
// retired-keys.test.mjs. It waives a LEVEL and never a REVIEW.

const WAIVER_KEY = 'review.triggers.risk_surface.waive_routing_floor';

/** The answered set, plus a waiver value written verbatim beside it. */
const waiving = (value) => ({ review: { triggers: { risk_surface: {
  surfaces: ['secrets', 'destructive', 'untrusted_input'],
  waive_routing_floor: value } } } });

// A destructive construct, assembled for the reason SECRET_BODY is: this file
// is read by the same detector.
const DESTRUCTIVE_BODY = `${'rm'} -${'rf'} ./build\n`;

/** A repo whose story declares one file carrying the given body. */
const waiverFx = (t, config, body = SECRET_BODY) => floorRoot(t, config,
  { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': body });

test('waiver: a waived surface leaves the gate alone', (t) => {
  // A scope that matched a surface it waived is not a scope that matched
  // nothing - the reason SAYS which key withheld the raise, because a silent
  // waiver is the shape every other arm of this seam exists to refuse.
  const fx = waiverFx(t, waiving(['secrets']));
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'advisory');
  const said = floorReasons(r);
  assert.ok(said.some((x) => x.includes(WAIVER_KEY) && /secrets/.test(x)
    && /src\/load\.mjs/.test(x)), JSON.stringify(r.reason));
  assert.ok(said.some((x) => /every matched surface is waived/.test(x)),
    JSON.stringify(r.reason));
});

test('waiver: the same story without the key raises the gate, and names the surface', (t) => {
  // The paired arm, and AC5's second sentence. Never an ok:false - that drops
  // the caller to the host session default with no review at all.
  const fx = waiverFx(t, { ...ANSWERED });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.ok(floorReasons(r).some((x) => /touches secrets/.test(x)), JSON.stringify(r.reason));
});

test('waiver: the destructive surface, raised and then withheld by the key (AC5)', (t) => {
  const answered = ['secrets', 'destructive', 'untrusted_input'];
  const plans = { 'ST-1': ['src/clean.sh'] };
  const files = { 'src/clean.sh': DESTRUCTIVE_BODY };
  const raised = floorRoot(t, { review: { triggers: { risk_surface: { surfaces: answered } } } },
    plans, files);
  const r = resolve('cad-executor', raised.file, raised.args);
  assert.equal(r.ok, true);
  assert.equal(r.review.plan, 'blocking');
  assert.ok(r.reason.some((x) => /destructive/.test(x)), JSON.stringify(r.reason));

  const cleanFx = floorRoot(t, { review: { triggers: { risk_surface: { surfaces: answered } } } },
    plans, { 'src/clean.sh': '# nothing\n' });
  const c = resolve('cad-executor', cleanFx.file, cleanFx.args);
  assert.equal(c.review.plan, 'advisory');
  assert.equal(r.model, c.model);
  assert.equal(r.effort, c.effort);

  const waived = floorRoot(t, { review: { triggers: { risk_surface: {
    surfaces: answered, waive_routing_floor: ['destructive'] } } } }, plans, files);
  const w = resolve('cad-executor', waived.file, waived.args);
  assert.equal(w.ok, true);
  assert.equal(w.review.plan, 'advisory');
  assert.ok(floorReasons(w).some((x) => x.includes(WAIVER_KEY) && /destructive/.test(x)),
    JSON.stringify(w.reason));
});

test('waiver: it withholds the raise and NOT the review - the gate key is untouched', (t) => {
  // The key waives a ROUTING floor and never a review, which is why the name
  // says `routing`: the blocking commit-time risk_surface gate still fires.
  const fx = waiverFx(t, waiving(['secrets']));
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.risk_surface, 'blocking');
});

test('waiver: naming a DIFFERENT surface than the one matched waives nothing', (t) => {
  const fx = waiverFx(t, { ...waiving(['destructive']) });
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
  assert.match(floorReasons(r)[0], /touches secrets/);
});

test('waiver: when the top match is waived, the next UNWAIVED match still raises', (t) => {
  const fx = waiverFx(t, { ...waiving(['secrets']) },
    SECRET_BODY + DESTRUCTIVE_BODY);
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking', 'waiving one surface is not waiving the floor');
  const said = floorReasons(r);
  assert.ok(said.some((x) => /secrets/.test(x) && x.includes(WAIVER_KEY)),
    JSON.stringify(r.reason));
  assert.ok(said.some((x) => /touches destructive/.test(x)
    && /raised to blocking/.test(x)), JSON.stringify(r.reason));
});

test('waiver: a value outside the eight categories rides warnings and waives nothing', (t) => {
  const bad = waiverFx(t, { ...waiving(['not_a_surface']) });
  const r = resolve('cad-executor', bad.file, bad.args);
  assert.equal(r.review.plan, 'blocking');
  assert.ok((r.warnings || []).some((w) => w.includes(WAIVER_KEY) && /not_a_surface/.test(w)),
    JSON.stringify(r.warnings));
  // ...and a value that is not a list at all takes the same arm.
  const scalar = waiverFx(t, { ...waiving('secrets') });
  const sc = resolve('cad-executor', scalar.file, scalar.args);
  assert.equal(sc.review.plan, 'blocking');
  assert.ok((sc.warnings || []).some((w) => w.includes(WAIVER_KEY) && /is not a list/.test(w)),
    JSON.stringify(sc.warnings));
});

test('waiver: a waived scope that ALSO failed to read still raises - the fail-closed arm wins', (t) => {
  // The waiver speaks about a surface that was PROVED. A scope nobody could
  // read proved nothing, so there is nothing for the key to waive.
  const fx = floorRoot(t, waiving(['secrets']), { 'ST-1': [] }, {});
  const r = resolve('cad-executor', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
});

// --- the floor moves NO rung and NO model (D-03) -----------------------------
//
// The clamp this section used to hold - a raised level flooring a configured
// rung up to the raised cell's - retires with the level. There is no raised ROW
// for a rung to be clamped against, so the arm became unreachable rather than
// merely unused, and these rows are the paired assertion that it is gone: a
// user's dial survives a detected surface.

/** A repo whose story declares a secrets-carrying file, plus a pinned rung. */
const clampFx = (t, extra, plan = ['src/load.mjs']) => floorRoot(t,
  { roles: { 'cad-plan-checker': { effort: 'low' } }, ...ANSWERED, ...extra },
  { 'ST-1': plan },
  { 'src/load.mjs': SECRET_BODY, 'docs/README.md': '# Readme\n' });

test('no clamp: a raised floor leaves the configured rung exactly where it was', (t) => {
  const fx = clampFx(t, {});
  const r = resolve('cad-plan-checker', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
  assert.equal(r.effort, 'low', 'the configured rung, not the cell\'s');
  assert.equal(r.agent, 'cad-plan-checker');
  assert.deepEqual(r.reason.filter((x) => /does not apply/.test(x)), []);
});

test('no clamp: the same rung on a surfaceless story - the two are indistinguishable', (t) => {
  // The paired negative: if the row above passed because the rung happened to
  // match, this one would disagree with it.
  const risky = clampFx(t, {});
  const raised = resolve('cad-plan-checker', risky.file, risky.args);
  const safe = clampFx(t, {}, ['docs/README.md']);
  const clean = resolve('cad-plan-checker', safe.file, safe.args);
  assert.equal(clean.review.plan, 'advisory');
  assert.equal(raised.effort, clean.effort);
  assert.equal(raised.agent, clean.agent);
  assert.equal(raised.model, clean.model);
});

test('no clamp: a ROLES-block rung survives a raised floor too', (t) => {
  const fx = floorRoot(t, 
    { roles: { 'cad-plan-checker': { effort: 'low' } }, ...ANSWERED },
    { 'ST-1': ['src/load.mjs'] },
    { 'src/load.mjs': SECRET_BODY, 'docs/README.md': '# Readme\n' });
  const r = resolve('cad-plan-checker', fx.file, fx.args);
  assert.equal(r.review.plan, 'blocking');
  assert.equal(r.effort, 'low');
  assert.match(r.reason.join(' '), /roles\.cad-plan-checker\.effort="low" \(config/);
});

test('no clamp: a pre-plan role is untouched, floor or no floor', (t) => {
  const fx = floorRoot(t, 
    { roles: { 'cad-planner': { effort: 'high' } }, ...ANSWERED },
    { 'ST-1': ['src/load.mjs'] }, { 'src/load.mjs': SECRET_BODY });
  const r = resolve('cad-planner', fx.file, fx.args);
  assert.equal(r.effort, 'high');
  assert.equal(r.review.plan, 'advisory');
});

// --- `replay` is gone --------------------------------------------------------

test('replay: the subcommand is refused as usage, and the synopsis names it no more', () => {
  // D-14: it had no prose caller and orphaned no shared helper. The refusal is
  // the ordinary unknown-subcommand one, so a caller still holding the spelling
  // is told what the tool does take rather than crashing.
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  const r = (() => {
    try { return JSON.parse(execFileSync('node', [ROUTE, 'replay'], { encoding: 'utf8', env })); }
    catch (e) { return JSON.parse(e.stdout); }
  })();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'usage');
  assert.equal(/replay/.test(r.detail), false, r.detail);
});

// --- agent_type: the name a Cadence dispatch sends (MOD-04) -------------------

/** The shipped plugin.json's `name`, read by the test - never a literal. */
const SHIPPED_NAME = JSON.parse(readFileSync(
  join(dirname(ROUTE), '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).name;

/**
 * A runner that can move the manifest. `resolve()` above passes only the schema
 * override, so this one takes raw args plus extra env: `manifest` sets
 * CADENCE_PLUGIN_MANIFEST, and `seam` (default true) sets the sentinel beside it.
 */
function routeWith(args, { manifest, seam = true, cwd } = {}) {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL };
  delete env.CADENCE_PLUGIN_MANIFEST; delete env.CADENCE_TEST_SEAM;
  if (manifest) env.CADENCE_PLUGIN_MANIFEST = manifest;
  if (manifest && seam) env.CADENCE_TEST_SEAM = '1';
  try {
    return JSON.parse(execFileSync('node', [ROUTE, ...args], { encoding: 'utf8', env, cwd }));
  } catch (e) {
    return JSON.parse(e.stdout);
  }
}

/** A manifest of its own, under its own temp dir, which goes when `t` ends. */
function manifestAt(t, body) {
  const root = mkdtempSync(join(tmpdir(), 'cad-route-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = join(root, 'plugin.json');
  if (body !== undefined) writeFileSync(p, JSON.stringify(body));
  return p;
}

const PLANNER = (extra = []) => ['resolve', '--role', 'cad-planner', '--file', cfg({}), ...extra];

test('agent_type: the shipped manifest name + ":" + the bare agent, right after agent', () => {
  const r = routeWith(PLANNER());
  assert.equal(r.ok, true);
  assert.equal(r.agent, 'cad-planner');
  assert.equal(r.agent_type, `${SHIPPED_NAME}:cad-planner`);
  const keys = Object.keys(r);
  assert.equal(keys[keys.indexOf('agent') + 1], 'agent_type');
});

test('agent_type: a seam-open manifest named cadence-dev gives cadence-dev:cad-planner', (t) => {
  const r = routeWith(PLANNER(), { manifest: manifestAt(t, { name: 'cadence-dev' }) });
  assert.equal(r.agent_type, 'cadence-dev:cad-planner');
});

test('agent_type: CADENCE_PLUGIN_MANIFEST without the sentinel is ignored', (t) => {
  const r = routeWith(PLANNER(), { manifest: manifestAt(t, { name: 'cadence-dev' }), seam: false });
  assert.equal(r.agent_type, `${SHIPPED_NAME}:cad-planner`);
});

test('agent_type: a missing or name-less manifest stays ok:true, bare, with a reason naming it', (t) => {
  for (const manifest of [manifestAt(t, undefined), manifestAt(t, { version: '1.0.0' })]) {
    const r = routeWith(PLANNER(), { manifest });
    assert.equal(r.ok, true);
    assert.equal(r.agent_type, r.agent);
    assert.equal(r.reason.filter((x) => x.includes(manifest)).length, 1, r.reason.join(' | '));
    assert.equal('warnings' in r, false);
  }
});

test('agent_type: an escalated attempt prefixes the escalated agent', () => {
  const file = cfg({ escalate_on_failure: true }, 'agent-type-esc.json');
  const r = routeWith(['resolve', '--role', 'cad-planner', '--file', file, '--attempt', '2']);
  assert.equal(r.escalated, true);
  assert.notEqual(r.agent, 'cad-planner');
  assert.equal(r.agent_type, `${SHIPPED_NAME}:${r.agent}`);
});

test('agent_type: roles.cad-reviewer.effort high names the bare base reviewer, prefixed', () => {
  const file = rawCfg({ roles: { 'cad-reviewer': { effort: 'high' } } });
  const r = routeWith(['resolve', '--role', 'cad-reviewer', '--file', file]);
  assert.equal(r.agent, 'cad-reviewer');
  assert.equal(r.agent_type, `${SHIPPED_NAME}:cad-reviewer`);
});

// --- agent-type: the prefixed name with no routing behind it (MOD-04) ---------

test('agent-type: the shipped manifest prefixes the stem, with an empty reason', () => {
  const r = routeWith(['agent-type', '--stem', 'cad-reviewer']);
  assert.equal(r.ok, true);
  assert.equal(r.agent, 'cad-reviewer');
  assert.equal(r.agent_type, `${SHIPPED_NAME}:cad-reviewer`);
  assert.deepEqual(r.reason, []);
});

test('agent-type: a seam-open manifest moves the prefix, an unsealed one does not', (t) => {
  const manifest = manifestAt(t, { name: 'cadence-dev' });
  assert.equal(routeWith(['agent-type', '--stem', 'cad-reviewer'], { manifest }).agent_type,
    'cadence-dev:cad-reviewer');
  assert.equal(routeWith(['agent-type', '--stem', 'cad-reviewer'], { manifest, seam: false }).agent_type,
    `${SHIPPED_NAME}:cad-reviewer`);
});

test('agent-type: a missing manifest falls back exactly as resolve does, one read and one sentence', (t) => {
  const manifest = manifestAt(t, undefined);
  const r = routeWith(['agent-type', '--stem', 'cad-reviewer'], { manifest });
  assert.equal(r.ok, true);
  assert.equal(r.agent_type, 'cad-reviewer');
  const planner = routeWith(PLANNER(), { manifest });
  assert.deepEqual(r.reason, planner.reason.filter((x) => x.includes(manifest)));
  assert.equal(r.reason.length, 1);
  assert.equal('warnings' in r, false);
});

test('agent-type: a missing, misspelled or already-prefixed stem is usage naming --stem', () => {
  for (const extra of [[], ['--stem', 'cad-reviwer'], ['--stem', 'cadence:cad-reviewer']]) {
    const r = routeWith(['agent-type', ...extra]);
    assert.equal(r.ok, false, extra.join(' '));
    assert.equal(r.reason, 'usage');
    assert.match(r.detail, /--stem/);
  }
});

test('agent-type: writes no routing record, even run beside a planning root', (t) => {
  const planning = traceRoot(t, 'agent-type-cmd', false);
  const r = routeWith(['agent-type', '--stem', 'cad-reviewer'], { cwd: dirname(planning) });
  assert.equal(r.ok, true);
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
});

test('a resolve writes nothing to the run record, and the removed record flags read as nothing', (t) => {
  const { planning, file: cfgPath, args } = floorRoot(t, {}, { 'ST-1': ['docs/README.md'] });
  assert.equal(resolve('cad-executor', cfgPath, args).ok, true);
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
  for (const flag of ['--bracket-read', '--bracket-plan', '--no-record']) {
    const r = resolve('cad-executor', cfgPath, [...args, flag, 'x']);
    assert.equal(r.ok, true, `${flag} is not a resolve flag, so it reads as nothing: ${JSON.stringify(r)}`);
  }
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
});
