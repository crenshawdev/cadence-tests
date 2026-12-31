// Zero-dep tests for route.mjs. Run: node --test 'tests/*.test.mjs'
// Uses only node: builtins (no framework), matching the repo's zero-dep ethos.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, existsSync,
  rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rungFile, RUNG_FILES } from '../cadence-core/bin/lib/rung-agent.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';

const ROUTE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'route.mjs');
const dir = mkdtempSync(join(tmpdir(), 'cad-route-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// A global-config path that does not exist, so tests are hermetic by default
// (never read the dev's real ~/.claude/cadence/config.json). It is relative on purpose:
// these fixtures keep their settings in an old project file, which a command only moves
// into the user's file when that file's path is absolute, so it is read where it is.
const NO_GLOBAL = 'cad-route-no-global.json';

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
  assert.deepEqual(Object.keys(planner), ['ok', 'role', 'agent', 'agent_type', 'model', 'model_source', 'effort',
    'reviewer_tiers', 'reviewer_efforts', 'reason']);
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
  { role: 'cad-planner', effort: 'high', agent: 'cad-planner' },
  { role: 'cad-verifier', effort: 'high', agent: 'cad-verifier' },
  { role: 'cad-reviewer', effort: 'medium', agent: 'cad-reviewer-medium' },
  { role: 'cad-executor', effort: 'high', agent: 'cad-executor' },
  { role: 'cad-plan-checker', effort: 'low', agent: 'cad-plan-checker' },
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
    assert.equal(r.effort, c.effort, `${c.role} effort`); // frontmatter, untouched
    assert.equal(r.agent, c.agent, `${c.role} agent`);
  }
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
  assert.match(bare(['resolve']).detail, /^resolve --role <name> \[--file <config>\]$/);
});

test('ARG-06: a flag-shaped value is refused BY NAME, never swallowed as the value', () => {
  // The defect the declared rows in lib/arg-contract.mjs end. `parseArgs` read
  // a value as `a[++i]` with no flag-shape test, so a valueless flag ate the
  // flag after it: measured 2026-08-19, `resolve --role --attempt 2` returned
  // `{"ok":false,"reason":"unknown-role","role":"--attempt"}` - a refusal about
  // a role the caller never named, with the next flag's value lost.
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
    [['resolve', '--role', '--file', 'x.json'], '--role'],
    [['resolve', '--role', ''], '--role'],
    [['resolve', '--file', '--role', 'cad-planner'], '--file'],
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
  const good = resolve('cad-planner', cfg({}));
  assert.equal(good.ok, true, JSON.stringify(good));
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
    // Both maps are keyed by trigger.
    assert.deepEqual(Object.keys(r.reviewer_tiers).sort(), Object.keys(PANEL).sort());
    assert.deepEqual(Object.keys(r.reviewer_efforts).sort(), Object.keys(PANEL).sort());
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

test('an out-of-vocabulary config tier or effort is refused with a warning', () => {
  // These two fields reach a provider command line, and review-provider.mjs validates neither, so an unchecked repo layer -
  // which arrives with a clone - could put an arbitrary string, or an object,
  // on the resolve line. Name it, the default stands.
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

test('layers deep-merge: a global roles model and a repo roles rung combine', () => {
  const g = rawCfg({ roles: { 'cad-plan-checker': { model: 'haiku' } } }, 'g-model.json');
  const repo = rawCfg({ roles: { 'cad-plan-checker': { effort: 'xhigh' } } },
    'repo-rung-xhigh.json');
  // repo picks the rung; global supplies the model the repo file never mentions.
  const r = resolve('cad-plan-checker', repo, [], { global: g });
  assert.equal(r.effort, 'xhigh');
  assert.equal(r.agent, 'cad-plan-checker-xhigh');
  assert.equal(r.model, 'haiku');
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
  assert.ok(!(both.warnings || []).some((w) => /wins over|does not apply/.test(w)), JSON.stringify(both.warnings));
});

// --- the model named outright: roles.<role>.model (ROL-01) -------------------

test('a roles-block model and rung resolve together', () => {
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
  // `model_source` says what decided.
  assert.equal(r.model_source, 'roles.cad-planner.model');
});

test('a roles model the host does not accept warns, and no parameter is sent (AC7)', () => {
  const c = rawCfg({ roles: { 'cad-planner': { model: 'notamodel' } } },
    'roles-model-bogus.json');
  const r = resolve('cad-planner', c);
  assert.equal(r.ok, true);                 // never blocks the spawn
  assert.equal(r.model, null);              // ...and never passes the string on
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
// the reported value true is the agent file agreeing with the table. So that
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
  // devcontainer env block points the schema at a file whose rung default is the
  // lowest one, and every agent thinks less without a word. Unset the sentinel
  // and the variable is not read at all - and silently, with no warning field,
  // because SCHEMA_PATH resolves at module load.
  const s = shippedSchema();
  s.keys['roles.cad-planner.effort'].default = 'low';
  const hostile = writeSchema(s, 'ungated-schema.json');

  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: NO_GLOBAL,
    CADENCE_CONFIG_SCHEMA: hostile };
  delete env.CADENCE_TEST_SEAM; // hermetic: never inherit an open seam
  // Hermetic about the REPO layer too: an absent path is a silent absence at the
  // config-merge seam, so this is an empty repo layer, not this repository's own.
  const noRepoLayer = join(dir, 'no-repo-layer.json');
  const run = (e2) => JSON.parse(execFileSync('node',
    [ROUTE, 'resolve', '--role', 'cad-planner', '--file', noRepoLayer],
    { encoding: 'utf8', env: e2 }));
  const r = run(env);
  assert.equal(r.ok, true);
  assert.equal(r.effort, 'high', 'the shipped default stood');
  assert.equal('warnings' in r, false);

  // The SAME file with the sentinel set DOES take, so the arm above is proving
  // the gate rather than a fixture path that never worked.
  const opened = run({ ...env, CADENCE_TEST_SEAM: '1' });
  assert.equal(opened.effort, 'low');
});

// --- the SCHEMA is read, never remembered ------------------------------------

test('an injected schema decides the tier - route.mjs reads the file, not a copy', () => {
  // The resolver holds no hand-kept vocabulary and no hand-kept default, so a
  // schema whose plan tier defaults to `flagship` resolves `flagship`.
  const sch = shippedSchema();
  sch.keys['review.triggers.plan.tier'].default = 'flagship';
  const r = resolve('cad-reviewer', cfg({}, 'sch-flagship.json'), [],
    { schema: writeSchema(sch, 'schema-flagship.json') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.reviewer_tiers.plan, 'flagship');
});

test('a schema row with no values list accepts no configured tier at all', () => {
  // The vocabulary is the KEY's own `values`, so a row that carries none can be
  // matched by nothing - which fails toward the default rather than toward
  // letting an unchecked string reach the bundle.
  const sch = shippedSchema();
  delete sch.keys['review.triggers.plan.tier'].values;
  const c = rawCfg({ review: { triggers: { plan: { tier: 'flagship' } } } },
    'tier-no-values.json');
  const r = resolve('cad-reviewer', c, [], { schema: writeSchema(sch, 'schema-no-values.json') });
  assert.equal(r.reviewer_tiers.plan, 'cheap');
  assert.equal(r.warnings.length, 1, JSON.stringify(r.warnings));
  assert.match(r.warnings[0], /review\.triggers\.plan\.tier/);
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

test('an unwritable trace leaves the envelope byte-identical', (t) => {
  const broken = traceRoot(t, 'bracket-broken', true);
  const clean = traceRoot(t, 'bracket-clean', false);
  const flags = [];
  const a = resolveRaw(join(broken, 'config.json'), flags);
  const b = resolveRaw(join(clean, 'config.json'), flags);
  assert.equal(a, b);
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

test('agent_type: roles.cad-reviewer.effort high names the bare base reviewer, prefixed', () => {
  const file = rawCfg({ roles: { 'cad-reviewer': { effort: 'high' } } });
  const r = routeWith(['resolve', '--role', 'cad-reviewer', '--file', file]);
  assert.equal(r.agent, 'cad-reviewer');
  assert.equal(r.agent_type, `${SHIPPED_NAME}:cad-reviewer`);
});

test('a resolve writes nothing to the run record, and the removed record flags read as nothing', (t) => {
  const planning = traceRoot(t, 'no-record', false);
  const cfgPath = join(planning, 'config.json');
  assert.equal(resolve('cad-executor', cfgPath).ok, true);
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
  for (const flag of ['--bracket-read', '--bracket-plan', '--no-record']) {
    const r = resolve('cad-executor', cfgPath, [flag, 'x']);
    assert.equal(r.ok, true, `${flag} is not a resolve flag, so it reads as nothing: ${JSON.stringify(r)}`);
  }
  assert.equal(existsSync(join(recordsDir(planning), 'trace.jsonl')), false);
});
