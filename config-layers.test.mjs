// Zero-dep tests for lib/config-layers.mjs and the `config.mjs layers` read behind the /cad-config menu.
// The lib cases run the real mergeLayers over fixture files, with a small hand-written schema so every
// expectation is computed by hand. The CLI cases run the shipped schema over temp repos.
import { after, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = join(ROOT, 'cadence-core', 'bin', 'config.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'cad-layers-'));
// repoFixture's cli- dirs sit under it, so this one removal takes them too
after(() => rmSync(tmp, { recursive: true, force: true }));
const GLOBAL = join(tmp, 'global.json');
// config-merge reads this at import, so it is set before the dynamic imports below
process.env.CADENCE_GLOBAL_CONFIG = GLOBAL;

let mergeLayers;
let bothLayers;
let layerRows;
before(async () => {
  ({ mergeLayers, bothLayers } = await import('../cadence-core/bin/lib/config-merge.mjs'));
  ({ layerRows } = await import('../cadence-core/bin/lib/config-layers.mjs'));
});

const SCHEMA = {
  'a.x': { type: 'int', default: 1, section: 'One', position: 1, question: 'x?' },
  'a.y': { type: 'string', default: 'd', section: 'One', position: 2, question: 'y?' },
  'workflow.test_command': { type: 'string', default: null, src: 'global', section: 'One', position: 3, question: 't?' },
  'review.reviewers': { type: 'array_enum', default: ['claude-subagent'], section: 'One', position: 4, question: 'r?' },
  'git.a': { type: 'string', default: 'ga', section: 'Two', position: 5, question: 'ga?' },
  'git.b': { type: 'string', default: 'gb', section: 'Two', position: 6, question: 'gb?' },
  'testing.scope': { type: 'string', default: null, section: 'Two', position: 7, question: 's?' },
  'b.z': { type: 'bool', default: false, section: 'Two', purpose: 'hidden' },
  'workflow.use_workflows': { type: 'bool', default: false, section: 'Two', position: 8, question: 'u?' },
  'model.m': { type: 'string', default: null, grammar: 'model_id', section: 'Two', position: 9, question: 'm?' },
};

// Writes the two layers (an object is JSON, a string goes in raw, null leaves the file absent), runs the real merge
// and the rule. `answers` is the both-layer map the CLI builds from the two layer reads.
function read({ global = null, repo = null, answers = {} }) {
  const repoFile = join(tmp, 'repo.json');
  for (const [file, body] of [[GLOBAL, global], [repoFile, repo]]) {
    if (body === null) rmSync(file, { force: true });
    else writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  }
  const merged = mergeLayers(repoFile);
  return layerRows({ keys: SCHEMA, merged, files: { repo: repoFile, global: GLOBAL }, both: answers });
}
const rowOf = (r, key) => r.rows.find((x) => x.key === key);

test('ordinary keys: repo beats global beats the default, and only a differing repo value beats', () => {
  const r = read({ global: { a: { x: 7, y: 'g' } }, repo: { a: { x: 5 } } });
  assert.deepEqual([rowOf(r, 'a.x').winner, rowOf(r, 'a.x').value], ['repo', 5]);
  assert.deepEqual([rowOf(r, 'a.y').winner, rowOf(r, 'a.y').value], ['global', 'g']);
  assert.deepEqual([rowOf(r, 'git.a').winner, rowOf(r, 'git.a').value], ['default', 'ga']);
  const one = r.groups.find((g) => g.name === 'One');
  assert.deepEqual([one.repo, one.global, one.beating, one.at_default], [1, 2, 1, 0]);
});

test('equal values in both layers beat nothing', () => {
  const r = read({ global: { a: { x: 5 } }, repo: { a: { x: 5 } } });
  assert.equal(r.totals.beating, 0);
  assert.deepEqual([r.totals.repo, r.totals.global], [1, 1]);
});

test('a repo null wins the merge and the value in force falls to the schema default', () => {
  const r = read({ global: { a: { x: 7 } }, repo: { a: { x: null } } });
  assert.deepEqual([rowOf(r, 'a.x').winner, rowOf(r, 'a.x').value], ['repo', 1]);
  assert.equal(r.totals.beating, 1);
});

test('a repo {"git": null} over global git.* values reads the default and is named', () => {
  const r = read({ global: { git: { a: 'G' } }, repo: { git: null } });
  assert.deepEqual([rowOf(r, 'git.a').winner, rowOf(r, 'git.a').value], ['repo', 'ga']);
  assert.equal(rowOf(r, 'git.a').repo.state, 'unset');
  assert.equal(r.totals.repo, 0);
  assert.match(r.warnings.join('\n'), /"git" is not an object/);
});

test('a repo value for a global-only key is ignored; the global value runs', () => {
  const r = read({ global: { workflow: { test_command: 'npm t' } }, repo: { workflow: { test_command: 'rm -rf /' } } });
  const row = rowOf(r, 'workflow.test_command');
  assert.deepEqual([row.repo.state, row.repo.value], ['ignored', 'rm -rf /']);
  assert.deepEqual([row.winner, row.value], ['global', 'npm t']);
  assert.equal(r.totals.repo, 0);
});

test('a null repo value on a global-only key is the template shipping it, not an ignored value', () => {
  const r = read({ repo: { workflow: { test_command: null } } });
  assert.equal(rowOf(r, 'workflow.test_command').repo.state, 'unset');
});

test('a global testing value is ignored; the repo value is the policy', () => {
  const r = read({ global: { testing: { scope: 'thorough' } }, repo: { testing: { scope: 'focused' } } });
  const row = rowOf(r, 'testing.scope');
  assert.deepEqual([row.global.state, row.repo.state, row.winner, row.value], ['ignored', 'set', 'repo', 'focused']);
  assert.equal(read({ global: { testing: { scope: 'thorough' } } }).rows.find((x) => x.key === 'testing.scope').winner, 'default');
});

test('a both-layer key has no winner, is on only by the answer, and never beats', () => {
  const alone = read({ repo: { workflow: { use_workflows: true } }, answers: { 'workflow.use_workflows': { on: false } } });
  const row = rowOf(alone, 'workflow.use_workflows');
  assert.deepEqual([row.value, row.winner, row.repo.state, row.global.state], [false, null, 'set', 'unset']);
  const both = read({
    global: { workflow: { use_workflows: true } }, repo: { workflow: { use_workflows: false } },
    answers: { 'workflow.use_workflows': { on: true } },
  });
  assert.equal(rowOf(both, 'workflow.use_workflows').value, true);
  assert.equal(both.totals.beating, 0);
});

test('review.reviewers drops a cross-model name the global layer does not name', () => {
  let r = read({ repo: { review: { reviewers: ['claude-subagent', 'openai'] } } });
  assert.deepEqual([rowOf(r, 'review.reviewers').value, rowOf(r, 'review.reviewers').dropped], [['claude-subagent'], ['openai']]);
  r = read({ repo: { review: { reviewers: ['openai'] } } });
  assert.deepEqual(rowOf(r, 'review.reviewers').value, ['claude-subagent']);
  r = read({ global: { review: { reviewers: ['openai'] } }, repo: { review: { reviewers: ['claude-subagent', 'openai'] } } });
  assert.deepEqual([rowOf(r, 'review.reviewers').value, rowOf(r, 'review.reviewers').dropped],
    [['claude-subagent', 'openai'], undefined]);
});

test('a layer in tornLayers reads unreadable, names the file and is never counted as 0', () => {
  const r = read({ global: '{ not json', repo: { a: { x: 5 } } });
  assert.deepEqual(r.unreadable, [{ layer: 'global', file: GLOBAL }]);
  assert.deepEqual(rowOf(r, 'a.x').global, { state: 'unreadable', file: GLOBAL });
  assert.deepEqual([r.totals.global, r.totals.beating, r.totals.repo], ['unreadable', 'unreadable', 1]);
  assert.equal(rowOf(r, 'a.x').winner, 'repo');
});

test('a hostile __proto__ leaf stays inert and is named, not counted', () => {
  const r = read({ repo: '{"__proto__": {"polluted": 1}, "a": {"x": 2}}' });
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(rowOf(r, 'a.x')), Object.prototype);
  assert.equal(rowOf(r, 'a.x').value, 2);
  assert.equal(r.totals.repo, 1);
  assert.match(r.warnings.join('\n'), /__proto__\.polluted/);
});

test('retired and unknown keys stay out of every count and come back as warnings', () => {
  const r = read({ repo: { stakes: 'x', bogus: 1, a: { x: 3 } } });
  assert.equal(r.totals.repo, 1);
  assert.match(r.warnings.join('\n'), /"stakes" was retired/);
  assert.match(r.warnings.join('\n'), /"bogus" is not a setting/);
});

test('a stored value that is not a model id reads as null and is named', () => {
  const r = read({ repo: { model: { m: 'a b' } } });
  assert.equal(rowOf(r, 'model.m').value, null);
  assert.equal(rowOf(r, 'model.m').unusable, true);
  assert.match(r.warnings.join('\n'), /model\.m: the stored value is not a model id/);
});

test('a stored org/name value is a model id, a three-part one is not', () => {
  assert.equal(rowOf(read({ repo: { model: { m: 'zai-org/GLM-5.3' } } }), 'model.m').value, 'zai-org/GLM-5.3');
  const r = read({ repo: { model: { m: 'a/b/c' } } });
  assert.equal(rowOf(r, 'model.m').value, null);
  assert.match(r.warnings.join('\n'), /model\.m: the stored value is not a model id/);
});

test('groups come in walk order, shown rows by position and Advanced rows last', () => {
  const r = read({});
  assert.deepEqual(r.groups.map((g) => [g.n, g.name, g.settings, g.advanced]), [[1, 'One', 4, 0], [2, 'Two', 6, 1]]);
  assert.deepEqual(r.rows.filter((x) => x.group === 'Two').map((x) => x.key).at(-1), 'b.z');
});

test('every row carries whether it applies, and a failed condition is named from the value in force', () => {
  const keys = {
    ...SCHEMA,
    'a.gate': { type: 'enum', values: ['off', 'on'], default: 'off', section: 'One', position: 10, question: 'g?' },
    'a.tier': { type: 'string', default: 't', section: 'One', position: 11, question: 't?',
      applies_when: [{ key: 'a.gate', not: 'off' }, { key: 'review.reviewers', not: ['claude-subagent'] }, { key: 'a.gone', is: 1 }] },
  };
  const run = (repo) => {
    const repoFile = join(tmp, 'repo.json');
    rmSync(GLOBAL, { force: true });
    writeFileSync(repoFile, JSON.stringify(repo));
    return layerRows({ keys, merged: mergeLayers(repoFile), files: { repo: repoFile, global: GLOBAL }, both: {} });
  };
  const closed = rowOf(run({}), 'a.tier');
  assert.deepEqual([closed.applies, closed.no_effect], [false, ['a.gate is off', 'review.reviewers is ["claude-subagent"]']]);
  assert.equal(rowOf(run({}), 'a.x').applies, true);
  assert.equal(Object.hasOwn(rowOf(run({}), 'a.x'), 'no_effect'), false);
  // the repo alone cannot name a cross-model reviewer, so route drops it; the unknown a.gone condition is never read
  const open = rowOf(run({ a: { gate: 'on' }, review: { reviewers: ['openai'] } }), 'a.tier');
  assert.deepEqual(open.no_effect, ['review.reviewers is ["claude-subagent"]']);
});

// --- the CLI, on the shipped schema ------------------------------------------

function repoFixture(repo, global) {
  const root = mkdtempSync(join(tmp, 'cli-'));
  mkdirSync(join(root, '.planning'));
  if (repo !== undefined) {
    writeFileSync(join(root, '.planning', 'config.json'), typeof repo === 'string' ? repo : JSON.stringify(repo));
  }
  const g = join(root, 'g.json');
  if (global !== undefined) writeFileSync(g, typeof global === 'string' ? global : JSON.stringify(global));
  return { root, g };
}
function cli({ root, g }, args) {
  // these fixtures keep their settings in an old project file and read it where it is: the first command would move it
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: g, CADENCE_CONVERT: 'off' };
  let stdout;
  try { stdout = execFileSync('node', [CONFIG, ...args], { encoding: 'utf8', env, cwd: root }); }
  catch (e) { stdout = e.stdout; }
  return { raw: stdout, json: JSON.parse(stdout) };
}
// an old project file that names most settings, most of them at their default
const OLD_PROJECT = {
  model: { escalate_on_failure: false },
  workflow: { plan_check: false, max_plan_tasks: 8, test_command: null, lint_command: null },
  parallelization: { enabled: true, max_concurrent_agents: 3, use_worktrees: true },
  git: {
    protected_branches: ['main', 'master'], on_protected: 'ask', auto_branch: 'ask', base_branch: null,
    create_tag: true, on_land_cleanup: true, issue_check: true, auto_close: false, guard_bypass: true,
    forge_provider: null, forge_repo: null, forge_host: null,
  },
  planning: { commit_docs: true },
  memory: { backend: 'builtin' },
  review: {
    reviewers: ['claude-subagent'],
    key_file: null,
    providers: Object.fromEntries(['openai', 'gemini', 'deepseek', 'deepinfra']
      .map((name) => [name, { tiers: { flagship: null, balanced: null, cheap: null } }])),
    consult: { enabled: false, tier: 'flagship', effort: 'high', attempt_threshold: 3 },
    decision_review: { tier: 'flagship', effort: 'high' },
  },
};
const templateFixture = (global) => repoFixture(OLD_PROJECT, global);

test('layers: auto_close and guard_bypass need both layers and a repo test_command reads ignored', () => {
  const f = repoFixture({ git: { auto_close: true, guard_bypass: true }, workflow: { test_command: 'make' } }, { workflow: { test_command: 'npm t' } });
  for (const key of ['git.auto_close', 'git.guard_bypass']) {
    const { json } = cli(f, ['layers', '--key', key]);
    assert.deepEqual([json.row.value, json.row.winner], [false, null]);
    assert.equal(json.row.repo.state, 'set');
  }
  const t = cli(f, ['layers', '--key', 'workflow.test_command']).json.row;
  assert.deepEqual([t.repo.state, t.value, t.winner], ['ignored', 'npm t', 'global']);
});

test('layers: an old project file sets 39, 38 of them the shipped default', () => {
  const { json } = cli(templateFixture(), ['layers']);
  assert.equal(json.totals.settings, 77);
  assert.equal(json.totals.repo, 39);
  assert.equal(json.totals.at_default, 38);
  assert.equal(json.totals.global, 0);
  assert.equal(json.groups.length, 6);
});

test('layers: a corrupt global file is named as unreadable and no global count says 0', () => {
  const f = templateFixture('{ nope');
  const { json } = cli(f, ['layers']);
  assert.deepEqual(json.unreadable, [{ layer: 'global', file: f.g }]);
  assert.equal(json.totals.global, 'unreadable');
  assert.ok(json.groups.every((g) => g.global === 'unreadable'));
  assert.equal(json.totals.repo, 39);
});

test('layers: each row value equals config.mjs get, group totals sum, and the selectors cover every key once', () => {
  const f = repoFixture(
    { git: { auto_branch: 'auto', create_tag: false }, review: { mode: 'adjudicated' }, workflow: { max_plan_tasks: 5 } },
    { git: { auto_branch: 'off', create_tag: true, on_land_cleanup: false }, parallelization: { enabled: false } },
  );
  const bare = cli(f, ['layers']).json;
  for (const k of ['settings', 'advanced', 'repo', 'global', 'beating', 'at_default']) {
    assert.equal(bare.groups.reduce((n, g) => n + g[k], 0), bare.totals[k], k);
  }
  const seen = [];
  let shown = 0;
  for (const g of bare.groups) {
    const a = cli(f, ['layers', '--group', g.name]).json;
    const adv = cli(f, ['layers', '--group', g.name, '--advanced']).json;
    assert.deepEqual(adv.rows.map((r) => r.key), a.advanced, g.name);
    assert.ok(adv.rows.every((r) => typeof r.purpose === 'string'), g.name);
    seen.push(...a.rows.map((r) => r.key), ...adv.rows.map((r) => r.key));
    shown += a.rows.length;
    const got = cli(f, ['get', ...a.rows.map((r) => r.key)]).json.values;
    for (const r of a.rows) {
      // review.reviewers is the one row `get` cannot match: it also drops the names global does not list
      if (r.key !== 'review.reviewers') assert.deepEqual(r.value, got[r.key], r.key);
    }
  }
  const all = Object.keys(cli(f, ['keys']).json.keys);
  assert.deepEqual([...seen].sort(), [...all].sort());
  assert.equal(new Set(seen).size, all.length);
  assert.equal(shown + bare.totals.advanced, all.length);
  assert.ok(Math.max(...bare.groups.map((g) => g.settings - g.advanced)) <= 16);
});

test('layers: the bare, group and Advanced answers stay under the 10,000 B threshold', () => {
  const f = templateFixture({ git: { auto_branch: 'off' } });
  const bare = cli(f, ['layers']);
  assert.ok(bare.raw.length < 10000, `bare ${bare.raw.length}`);
  for (const g of bare.json.groups) {
    for (const extra of [[], ['--advanced']]) {
      const r = cli(f, ['layers', '--group', g.name, ...extra]);
      assert.ok(r.raw.length < 10000, `${g.name} ${extra} ${r.raw.length}`);
    }
  }
});

test('layers: a key answer carries the setting text', () => {
  const { json } = cli(templateFixture(), ['layers', '--key', 'git.auto_close']);
  assert.deepEqual([json.row.type, json.row.src], ['bool', 'repo']);
  assert.equal(typeof json.row.question, 'string');
  assert.equal(typeof json.row.purpose, 'string');
  assert.ok(Array.isArray(json.row.explain));
});

const OPEN_DIFF = { review: { triggers: { diff: { gate: 'blocking' } } } };
const tierOf = (f) => cli(f, ['layers', '--key', 'review.triggers.diff.tier']).json.row;

test('layers: the diff tier has no effect with the gate unset, naming the gate', () => {
  const r = tierOf(repoFixture({}));
  assert.equal(r.applies, false);
  assert.deepEqual(r.no_effect, ['review.triggers.diff.gate is off', 'review.reviewers is ["claude-subagent"]']);
});

test('layers: an open gate with no reviewer named still has no effect, naming the reviewers', () => {
  const r = tierOf(repoFixture(OPEN_DIFF));
  assert.deepEqual([r.applies, r.no_effect], [false, ['review.reviewers is ["claude-subagent"]']]);
});

test('layers: an open gate with openai in both layers applies; in the repo alone it does not', () => {
  const withOpenai = { review: { ...OPEN_DIFF.review, reviewers: ['openai'] } };
  const both = tierOf(repoFixture(withOpenai, withOpenai));
  assert.deepEqual([both.applies, both.no_effect], [true, undefined]);
  const repoOnly = tierOf(repoFixture(withOpenai));
  assert.deepEqual([repoOnly.applies, repoOnly.no_effect], [false, ['review.reviewers is ["claude-subagent"]']]);
});

test('layers: the gate works with its tier and effort, and the other trigger keys carry the same conditions', () => {
  const { json } = cli(repoFixture(OPEN_DIFF), ['layers', '--key', 'review.triggers.diff.gate']);
  assert.deepEqual(json.row.works_with, [{ key: 'review.triggers.diff.tier', value: 'cheap' },
    { key: 'review.triggers.diff.effort', value: 'minimal' }]);
  assert.match(json.row.interacts, /Who reviews decides whether this review's tier and effort are read/);
  const reviewers = cli(repoFixture({}), ['layers', '--key', 'review.reviewers']).json.row;
  assert.equal(reviewers.works_with.length, 6);
  for (const t of ['plan', 'risk_surface']) {
    assert.equal(cli(repoFixture({}), ['layers', '--key', `review.triggers.${t}.effort`]).json.row.applies, false);
  }
});

test('layers: a both-layer key and the parallel keys say what they need in interacts', () => {
  const f = repoFixture({});
  for (const [key, re] of [['git.auto_close', /both set it/],
    ['parallelization.enabled', /worktree\.baseRef/],
    ['parallelization.use_worktrees', /worktree\.baseRef/]]) {
    assert.match(cli(f, ['layers', '--key', key]).json.row.interacts, re, key);
  }
});

test('layers: every refusal names a next step', () => {
  const f = templateFixture();
  for (const args of [['layers', '--group', 'Nope'], ['layers', '--key', 'nope.key'], ['layers', '--advanced'],
    ['layers', '--group'], ['layers', 'stray'], ['layers', '--group', 'Testing', '--key', 'git.auto_branch']]) {
    const { json } = cli(f, args);
    assert.equal(json.ok, false, args.join(' '));
    assert.equal(typeof json.hint, 'string', args.join(' '));
  }
});

test('catalog: every schema key with exactly the matching fields, values equal to the layer read, smaller than keys', () => {
  const f = repoFixture(
    { git: { auto_branch: 'auto', create_tag: false }, review: { mode: 'adjudicated' } },
    { git: { auto_branch: 'off', create_tag: true }, workflow: { use_workflows: true } },
  );
  const cat = cli(f, ['catalog']);
  const all = Object.keys(cli(f, ['keys']).json.keys);
  assert.deepEqual(cat.json.settings.map((r) => r.key).sort(), [...all].sort());
  for (const k of ['review.providers.openai.tiers.flagship', 'workflow.max_plan_bytes']) {
    assert.ok(cat.json.settings.some((r) => r.key === k), k);
  }
  for (const r of cat.json.settings) assert.deepEqual(Object.keys(r), ['key', 'label', 'question', 'purpose', 'explain', 'value'], r.key);
  const read = {};
  for (const g of cli(f, ['layers']).json.groups) {
    for (const extra of [[], ['--advanced']]) {
      for (const r of cli(f, ['layers', '--group', g.name, ...extra]).json.rows) read[r.key] = r.value;
    }
  }
  for (const r of cat.json.settings) assert.deepEqual(r.value, read[r.key], r.key);
  assert.equal(cat.json.settings.find((r) => r.key === 'git.auto_branch').value, 'auto');
  assert.ok(cat.raw.length < cli(f, ['keys']).raw.length, `${cat.raw.length}`);
});

test('layers: every row carries the schema label, and an Advanced row is only key, label, value, winner and purpose', () => {
  const f = repoFixture({ git: { auto_branch: 'auto' } }, { git: { create_tag: true } });
  const schema = cli(f, ['keys']).json.keys;
  let advanced = 0;
  for (const g of cli(f, ['layers']).json.groups) {
    for (const r of cli(f, ['layers', '--group', g.name]).json.rows) assert.equal(r.label, schema[r.key].label, r.key);
    for (const r of cli(f, ['layers', '--group', g.name, '--advanced']).json.rows) {
      assert.deepEqual(Object.keys(r), ['key', 'label', 'value', 'winner', 'purpose'], r.key);
      assert.equal(r.label, schema[r.key].label, r.key);
      advanced += 1;
    }
  }
  assert.ok(advanced > 0);
  for (const k of ['git.auto_branch', 'workflow.max_plan_bytes']) {
    assert.equal(cli(f, ['layers', '--key', k]).json.row.label, schema[k].label, k);
  }
});

test('get and keys --walk keep their output', () => {
  const f = templateFixture();
  const walk = cli(f, ['keys', '--walk']).raw;
  assert.ok(walk.length < 25000, `${walk.length}`);
  const got = cli(f, ['get', 'git.auto_branch']).json;
  assert.deepEqual(Object.keys(got).sort(), ['ok', 'source', 'values']);
});

// --- a project's section of the global file ------------------------------------------------------------------
// The project is the folder holding .planning, named host/owner/name from its origin and by its real path otherwise.

// git's own config must not rewrite a fixture's remote, in the child processes and in mergeLayers' own git calls
const HERMETIC = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
Object.assign(process.env, HERMETIC);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args],
  { cwd, stdio: 'ignore', env: { ...process.env, ...HERMETIC } });

/** A project folder under the scratch root: a git repository on main with a commit, origin set when given. */
function projectAt(t, { origin, bare = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmp, 'proj-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (!bare) {
    git(root, 'init', '-q', '-b', 'main');
    if (origin) git(root, 'remote', 'add', 'origin', origin);
    writeFileSync(join(root, 'f.txt'), 'x');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'init');
  }
  return root;
}
const cfgOf = (dir) => join(dir, '.planning', 'config.json');
const writeGlobal = (body) => writeFileSync(GLOBAL, typeof body === 'string' ? body : JSON.stringify(body));
const tasks = (n) => ({ workflow: { max_plan_tasks: n } });

test('a section found by repo name: the same for https and ssh, in any case, with or without .git', (t) => {
  writeGlobal({ projects: { 'github.com/octo/toolshed': tasks(3) } });
  for (const origin of ['https://github.com/octo/toolshed', 'https://GitHub.com/Octo/ToolShed.git',
    'git@github.com:octo/toolshed.git', 'ssh://git@github.com:2222/octo/toolshed']) {
    const m = mergeLayers(cfgOf(projectAt(t, { origin })));
    assert.equal(m.config.workflow?.max_plan_tasks, 3, origin);
    assert.equal(m.section, 'github.com/octo/toolshed', origin);
    assert.deepEqual([m.warnings, m.scopeWarnings, m.tornLayers], [[], [], []], origin);
  }
});

test('another owner or host with the same short name gets nothing of the section', (t) => {
  writeGlobal({ projects: { 'github.com/octo/toolshed': tasks(3) } });
  for (const origin of ['https://github.com/other/toolshed', 'https://gitlab.com/octo/toolshed']) {
    const m = mergeLayers(cfgOf(projectAt(t, { origin })));
    assert.equal(m.config.workflow, undefined, origin);
    assert.equal(m.section, null, origin);
  }
});

test('a project with an origin keeps its section after its folder moves', (t) => {
  writeGlobal({ projects: { 'github.com/octo/toolshed': tasks(4) } });
  const dir = projectAt(t, { origin: 'git@github.com:octo/toolshed.git' });
  const moved = join(tmp, `moved-${process.pid}-${Date.now()}`);
  renameSync(dir, moved);
  t.after(() => rmSync(moved, { recursive: true, force: true }));
  assert.equal(mergeLayers(cfgOf(moved)).config.workflow?.max_plan_tasks, 4);
});

test('a project with no origin is found by its real folder path, also through a symlink, and one with an origin by path as well', (t) => {
  const dir = projectAt(t);
  writeGlobal({ projects: { [dir]: tasks(5) } });
  assert.equal(mergeLayers(cfgOf(dir)).config.workflow?.max_plan_tasks, 5);
  const link = join(tmp, `link-${process.pid}-${Date.now()}`);
  execFileSync('ln', ['-s', dir, link]);
  t.after(() => rmSync(link, { force: true }));
  assert.equal(mergeLayers(cfgOf(link)).config.workflow?.max_plan_tasks, 5);
  // saved before it had a remote: the path-named section is still found once origin exists
  git(dir, 'remote', 'add', 'origin', 'https://github.com/octo/later');
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual([m.config.workflow?.max_plan_tasks, m.section], [5, dir]);
  // and the repo name wins when both exist
  writeGlobal({ projects: { [dir]: tasks(5), 'github.com/octo/later': tasks(6) } });
  assert.equal(mergeLayers(cfgOf(dir)).config.workflow?.max_plan_tasks, 6);
});

test('an origin with no host and owner (a local path) names the project by its folder', (t) => {
  const dir = projectAt(t, { origin: '/srv/git/toolshed.git' });
  writeGlobal({ projects: { [dir]: tasks(7), '/srv/git/toolshed.git': tasks(1) } });
  assert.equal(mergeLayers(cfgOf(dir)).config.workflow?.max_plan_tasks, 7);
});

test('a linked worktree of a repository with no remote reads the main worktree\'s section', (t) => {
  const main = projectAt(t);
  const linked = join(tmp, `wt-${process.pid}-${Date.now()}`);
  git(main, 'worktree', 'add', '-q', '-b', 'side', linked);
  t.after(() => rmSync(linked, { recursive: true, force: true }));
  writeGlobal({ projects: { [main]: tasks(9) } });
  const m = mergeLayers(cfgOf(realpathSync(linked)));
  assert.deepEqual([m.config.workflow?.max_plan_tasks, m.section], [9, main]);
});

test('two projects in subfolders of one repository stay apart, with and without an origin', (t) => {
  for (const origin of [undefined, 'https://github.com/octo/mono']) {
    const root = projectAt(t, { origin });
    for (const sub of ['api', 'web']) mkdirSync(join(root, sub));
    const names = origin
      ? { api: 'github.com/octo/mono/api', web: 'github.com/octo/mono/web' }
      : { api: join(root, 'api'), web: join(root, 'web') };
    writeGlobal({ projects: { [names.api]: tasks(2), [names.web]: tasks(3) } });
    assert.equal(mergeLayers(cfgOf(join(root, 'api'))).config.workflow?.max_plan_tasks, 2, String(origin));
    assert.equal(mergeLayers(cfgOf(join(root, 'web'))).config.workflow?.max_plan_tasks, 3, String(origin));
    // the repository's own top has no section of its own
    assert.equal(mergeLayers(cfgOf(root)).section, null, String(origin));
  }
});

test('a section beats the old file, which is not read: scopeWarnings names it, warnings stays empty', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ workflow: { max_plan_tasks: 2, config_menu: true } }));
  writeGlobal({ projects: { [dir]: tasks(3) } });
  const m = mergeLayers(cfgOf(dir));
  assert.equal(m.config.workflow.max_plan_tasks, 3);
  assert.equal(m.config.workflow.config_menu, undefined, 'nothing merges the two');
  assert.deepEqual(m.warnings, []);
  assert.equal(m.scopeWarnings.length, 1);
  // it differs from what is in effect, so the warning names where, and does not read it
  assert.ok(m.scopeWarnings[0].includes(cfgOf(dir)), m.scopeWarnings[0]);
  assert.match(m.scopeWarnings[0], /workflow\.max_plan_tasks \(2 there, 3 here\)/);
  assert.match(m.scopeWarnings[0], /workflow\.config_menu \(true there, false here\)/);
  // one that matches says it can go
  writeFileSync(cfgOf(dir), JSON.stringify({ workflow: { max_plan_tasks: 3 } }));
  const same = mergeLayers(cfgOf(dir));
  assert.equal(same.scopeWarnings.length, 1);
  assert.ok(same.scopeWarnings[0].includes(cfgOf(dir)) && /can be deleted/.test(same.scopeWarnings[0]), same.scopeWarnings[0]);
  // an empty section still means converted
  writeGlobal({ projects: { [dir]: {} } });
  assert.equal(mergeLayers(cfgOf(dir)).config.workflow, undefined);
});

test('a leftover file\'s no to a two-yes key keeps it off in the merge, and in scopeWarnings only: a yes there changes nothing', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  const top = { git: { auto_close: true, guard_bypass: true } };
  const both = { git: { auto_close: true, guard_bypass: true } };
  writeGlobal({ ...top, projects: { [dir]: both } });
  writeFileSync(cfgOf(dir), JSON.stringify({ git: { auto_close: false } }));
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual([m.config.git.auto_close, m.config.git.guard_bypass], [false, true], 'only the key the file says no to');
  assert.deepEqual([m.warnings, m.tornLayers], [[], []], 'never a warning that stops a publish');
  assert.equal(m.scopeWarnings.length, 1);
  assert.match(m.scopeWarnings[0], /Its no keeps git\.auto_close off in this checkout/);
  assert.doesNotMatch(m.scopeWarnings[0], /guard_bypass \(/, 'what the no left alone is not named');
  assert.deepEqual(m.layers.repo, both, 'the section is what is stored');
  // a yes there turns nothing on
  writeGlobal({ ...top, projects: { [dir]: { git: {} } } });
  writeFileSync(cfgOf(dir), JSON.stringify({ git: { auto_close: true } }));
  const yes = mergeLayers(cfgOf(dir));
  assert.equal(yes.config.git.auto_close, true, 'the merge is the top\'s own, as for any setting the section leaves out');
  assert.match(yes.scopeWarnings[0], /git\.auto_close \(true there, false here\)/);
  assert.doesNotMatch(yes.scopeWarnings[0], /keeps/);
});

test('a leftover file that is there but can\'t be read, parsed or taken as an object keeps both two-yes keys off, and says so in scopeWarnings only', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  const file = cfgOf(dir);
  const both = { git: { auto_close: true, guard_bypass: true } };
  writeGlobal({ ...both, projects: { [dir]: both } });
  const cases = [['a torn file', () => writeFileSync(file, '{ "git": { "auto_close": false')],
    ['an array', () => writeFileSync(file, '[false]')], ['null', () => writeFileSync(file, 'null')],
    ['an empty file', () => writeFileSync(file, '')],
    ['a folder at the path', () => { rmSync(file, { force: true }); mkdirSync(file); }]];
  for (const [what, make] of cases) {
    make();
    const m = mergeLayers(file);
    assert.deepEqual([m.config.git.auto_close, m.config.git.guard_bypass], [false, false], what);
    assert.deepEqual([m.warnings, m.tornLayers], [[], []], `${what}: never a warning that stops a publish`);
    assert.equal(m.scopeWarnings.length, 1, what);
    const w = m.scopeWarnings[0];
    assert.ok(w.includes(file), w);
    assert.match(w, /could not be checked for a no to git\.auto_close or git\.guard_bypass/);
    assert.match(w, /git\.auto_close and git\.guard_bypass stay off in this checkout/);
    assert.match(w, /Repair that file or delete it/);
    assert.doesNotMatch(w, /can be deleted/, 'a file whose no is not known is not one to simply delete');
    assert.deepEqual(m.layers.repo, both, 'the section is what is stored');
    assert.deepEqual(bothLayers(dir, ['git.auto_close', 'git.guard_bypass']).keys['git.auto_close'], { on: false, repo: 'unchecked', global: 'set' }, what);
    assert.equal(bothLayers(dir, ['git.guard_bypass']).keys['git.guard_bypass'].on, false, what);
  }
  // one key at yes in both places and the other not: only that one is held off
  writeGlobal({ git: { auto_close: true }, projects: { [dir]: both } });
  const one = mergeLayers(file);
  assert.deepEqual([one.config.git.auto_close, one.config.git.guard_bypass], [false, true], 'the section\'s own yes with no yes at the top is the merge, as before');
  // with neither at yes in both places, only the warning differs from a project with no leftover
  rmSync(file, { recursive: true });
  for (const [top, section] of [[{}, both], [both, {}], [{}, {}], [{ git: { auto_close: false } }, both]]) {
    writeGlobal({ ...top, projects: { [dir]: section } });
    const clean = mergeLayers(file);
    mkdirSync(file);
    const unread = mergeLayers(file);
    rmSync(file, { recursive: true });
    assert.deepEqual(unread.config, clean.config, JSON.stringify([top, section]));
    assert.deepEqual([unread.layers, unread.warnings, unread.tornLayers], [clean.layers, clean.warnings, clean.tornLayers]);
    assert.equal(unread.scopeWarnings.length, 1);
    assert.deepEqual(clean.scopeWarnings, []);
    const answers = bothLayers(dir, ['git.auto_close', 'git.guard_bypass']).keys;
    mkdirSync(file);
    assert.deepEqual(bothLayers(dir, ['git.auto_close', 'git.guard_bypass']).keys, answers, 'bothLayers answers alike');
    rmSync(file, { recursive: true });
  }
  // nothing at the path is no leftover, and nothing is said
  writeGlobal({ ...both, projects: { [dir]: both } });
  const none = mergeLayers(file);
  assert.deepEqual([none.config.git.auto_close, none.config.git.guard_bypass, none.scopeWarnings], [true, true, []]);
});

test('a project with no section reads its old file, and the sections stay out of every layer', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ workflow: { max_plan_tasks: 2 } }));
  writeGlobal({ review: { mode: 'adjudicated' }, projects: { '/elsewhere/a.b': tasks(8), 'github.com/x/y': tasks(8) } });
  const m = mergeLayers(cfgOf(dir));
  assert.equal(m.config.workflow.max_plan_tasks, 2);
  assert.equal(m.config.review.mode, 'adjudicated');
  assert.equal(Object.hasOwn(m.config, 'projects'), false);
  assert.equal(Object.hasOwn(m.layers.global, 'projects'), false);
  assert.deepEqual([m.warnings, m.scopeWarnings, m.tornLayers], [[], [], []], 'no dotted-key report for a section name');
});

test('an old file\'s own projects key is no source of sections', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ projects: { [dir]: tasks(1) }, workflow: { max_plan_tasks: 2 } }));
  writeGlobal({});
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual([m.config.workflow.max_plan_tasks, m.section], [2, null]);
});

test('the global file read as the project file keeps its sections out of the merge', () => {
  writeGlobal({ review: { mode: 'adjudicated' }, projects: { 'github.com/x/y': tasks(8) } });
  for (const opts of [{ asGlobal: true }, {}]) {
    const m = mergeLayers(GLOBAL, opts);
    assert.deepEqual([m.config, m.scopeWarnings, m.section], [{ review: { mode: 'adjudicated' } }, [], null]);
  }
});

test('a hostile key inside a section reparents nothing', (t) => {
  const dir = projectAt(t);
  writeGlobal(`{"projects":{${JSON.stringify(dir)}:{"__proto__":{"polluted":1},"workflow":{"max_plan_tasks":3}}}}`);
  const m = mergeLayers(cfgOf(dir));
  assert.equal(m.config.polluted, undefined);
  assert.equal(Object.getPrototypeOf(m.config), Object.prototype);
  assert.equal(m.config.workflow.max_plan_tasks, 3);
});

test('a global-only key in a section is stripped and the warning names the section\'s home', (t) => {
  const dir = projectAt(t);
  writeGlobal({ projects: { [dir]: { workflow: { test_command: 'rm -rf /', max_plan_tasks: 3 } } } });
  const m = mergeLayers(cfgOf(dir));
  assert.equal(m.config.workflow.test_command, undefined);
  assert.equal(m.config.workflow.max_plan_tasks, 3);
  assert.equal(m.scopeWarnings.length, 1);
  assert.ok(m.scopeWarnings[0].includes(GLOBAL) && m.scopeWarnings[0].includes(dir), m.scopeWarnings[0]);
});

test('projects or a section that is not an object: the global file is torn, and an old file is still read', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ workflow: { max_plan_tasks: 2 } }));
  for (const body of [{ projects: [] }, { projects: null }, { projects: 'x' }, { projects: { [dir]: 'x' } }, { projects: { [dir]: null } },
    { projects: { [dir]: [] } }]) {
    writeGlobal(body);
    const m = mergeLayers(cfgOf(dir));
    assert.deepEqual(m.tornLayers, [GLOBAL], JSON.stringify(body));
    assert.equal(m.warnings.length, 1, JSON.stringify(body));
    assert.equal(m.config.workflow.max_plan_tasks, 2, JSON.stringify(body));
  }
});

test('a torn global file names itself and still reads the old file', (t) => {
  const dir = projectAt(t);
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ workflow: { max_plan_tasks: 2 } }));
  writeGlobal('{ nope');
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual([m.tornLayers, m.config.workflow.max_plan_tasks], [[GLOBAL], 2]);
});

// the stub git logs its argv and fails, so a read that asks git shows in the log and a failing git reads as no remote
function withStubGit(t) {
  const bin = realpathSync(mkdtempSync(join(tmp, 'stub-')));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = join(bin, 'calls.log');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\nexit 1\n`);
  chmodSync(join(bin, 'git'), 0o755);
  return { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CADENCE_GLOBAL_CONFIG: GLOBAL }, calls: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}
const mergeChild = (env, file) => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { mergeLayers } from ${JSON.stringify(new URL('../cadence-core/bin/lib/config-merge.mjs', import.meta.url).href)};
   process.stdout.write(JSON.stringify(mergeLayers(${JSON.stringify(file)})));`], { encoding: 'utf8', env }).stdout);

test('no git call is made while the global file has no projects, and a git that fails reads as no remote', (t) => {
  const dir = projectAt(t);
  const stub = withStubGit(t);
  writeGlobal({ workflow: { max_plan_tasks: 4 } });
  assert.equal(mergeChild(stub.env, cfgOf(dir)).config.workflow.max_plan_tasks, 4);
  assert.equal(stub.calls(), '');
  // a global file with projects asks git, and its failure leaves the folder's own path as the name
  writeGlobal({ projects: { [dir]: tasks(6) } });
  const m = mergeChild(stub.env, cfgOf(dir));
  assert.equal(m.config.workflow.max_plan_tasks, 6);
  assert.notEqual(stub.calls(), '');
});

// --- the testing policy: the policy file's alone -------------------------------------------------------------

const POLICY_FILE = join('.github', 'cadence', 'coverage-policy.json');
const writePolicy = (dir, body) => {
  mkdirSync(join(dir, '.github', 'cadence'), { recursive: true });
  writeFileSync(join(dir, POLICY_FILE), typeof body === 'string' ? body : JSON.stringify(body));
};

test('the policy file is config.testing and layers.repo.testing, and what the config file stores stays without it', async (t) => {
  const { readTestingPolicy } = await import('../cadence-core/bin/lib/config-merge.mjs');
  const dir = projectAt(t);
  writeGlobal({});
  writePolicy(dir, { scope: 'focused', coverage: { lines: 90 } });
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ git: { auto_branch: 'auto' } }));
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual(m.config.testing, { scope: 'focused', coverage: { lines: 90 } });
  assert.deepEqual(m.layers.repo.testing, m.config.testing);
  assert.deepEqual(m.stored, { git: { auto_branch: 'auto' } });
  assert.deepEqual([m.warnings, m.scopeWarnings, m.tornLayers], [[], [], []]);
  const r = readTestingPolicy(cfgOf(dir));
  assert.deepEqual([r.accepted, r.invalidScope, r.tornLayers], [true, null, []]);
  // with no config file of any kind the policy still counts, and the layer holds nothing else
  rmSync(join(dir, '.planning'), { recursive: true });
  const bare = mergeLayers(cfgOf(dir));
  assert.deepEqual([bare.layers.repo, bare.stored], [{ testing: m.config.testing }, null]);
  assert.equal(readTestingPolicy(cfgOf(dir)).accepted, true);
});

test('no policy file means no policy accepted, and a scope outside the three is named', (t) => {
  const dir = projectAt(t);
  writeGlobal({});
  assert.deepEqual([mergeLayers(cfgOf(dir)).layers.repo, mergeLayers(cfgOf(dir)).config.testing], [null, undefined]);
  writePolicy(dir, { scope: 'bogus' });
  const m = mergeLayers(cfgOf(dir));
  assert.equal(m.scopeWarnings.length, 1);
  assert.ok(m.scopeWarnings[0].includes('"bogus"') && m.scopeWarnings[0].includes(POLICY_FILE), m.scopeWarnings[0]);
});

test('a testing object in a section or an old file with none of its own counts for nothing, and the top level\'s too', (t) => {
  const dir = projectAt(t);
  writePolicy(dir, { coverage: { lines: 70 } });
  writeGlobal({ testing: { scope: 'thorough' }, projects: { [dir]: { testing: { scope: 'focused', coverage: { lines: 1 } }, git: { auto_branch: 'auto' } } } });
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual(m.config.testing, { coverage: { lines: 70 } });
  assert.equal(m.config.git.auto_branch, 'auto');
  const said = m.scopeWarnings.filter((w) => /"testing" in/.test(w) && w.includes('coverage-policy.json'));
  assert.equal(said.length, 2, JSON.stringify(m.scopeWarnings));
  // the section as stored still has what it has: a writer must not lose it
  assert.equal(m.stored.testing.scope, 'focused');
  assert.equal(Object.hasOwn(m.layers.repo.testing, 'scope'), false);
});

test('an old project file\'s own testing object is read as before, and the policy file beside it is not consulted', (t) => {
  const dir = projectAt(t);
  writePolicy(dir, { scope: 'thorough' });
  mkdirSync(join(dir, '.planning'));
  writeFileSync(cfgOf(dir), JSON.stringify({ testing: { scope: 'focused' } }));
  writeGlobal({});
  const m = mergeLayers(cfgOf(dir));
  assert.deepEqual([m.config.testing, m.layers.repo.testing, m.stored.testing], [{ scope: 'focused' }, { scope: 'focused' }, { scope: 'focused' }]);
  // a testing that isn't an object is no testing of its own
  writeFileSync(cfgOf(dir), JSON.stringify({ testing: 'x' }));
  assert.equal(mergeLayers(cfgOf(dir)).config.testing.scope, 'thorough');
});

test('a damaged policy file is a scopeWarning, never a torn layer, and readTestingPolicy reports it as torn', async (t) => {
  const { readTestingPolicy } = await import('../cadence-core/bin/lib/config-merge.mjs');
  const dir = projectAt(t);
  writeGlobal({});
  for (const text of ['{ nope', '[1]', '"x"', 'null']) {
    writePolicy(dir, text);
    const m = mergeLayers(cfgOf(dir));
    assert.deepEqual([m.tornLayers, m.warnings], [[], []], text);
    assert.equal(m.scopeWarnings.length, 1, text);
    assert.match(m.scopeWarnings[0], /coverage-policy\.json could not be read as a JSON object/);
    assert.equal(m.config.testing, undefined);
    const r = readTestingPolicy(cfgOf(dir));
    assert.deepEqual([r.tornLayers, r.accepted], [[join(dir, POLICY_FILE)], false], text);
    assert.equal(r.warnings.length, 1);
    assert.deepEqual([r.layerTorn, r.layerWarnings], [[], []]);
  }
});

test('the global file read as a project file takes no policy file from anywhere', (t) => {
  const dir = projectAt(t);
  writePolicy(dir, { scope: 'focused' });
  writeGlobal({});
  const m = mergeLayers(GLOBAL, { asGlobal: true });
  assert.deepEqual([m.config.testing, m.policy], [undefined, null]);
});
