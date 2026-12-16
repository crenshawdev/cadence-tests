// Zero-dep tests for `config.mjs preview` and lib/config-preview.mjs: what a set would do, with nothing written (AC6).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appliesFlips, diffDecision, rolesFor, targetLayer } from '../cadence-core/bin/lib/config-preview.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = join(ROOT, 'cadence-core', 'bin', 'config.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'cad-preview-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

const AUTH = { review: { triggers: { risk_surface: { surfaces: ['auth'] } } } };

function fixture({ repo, global } = {}) {
  const root = join(tmp, `repo-${++n}`);
  const planning = join(root, '.planning');
  mkdirSync(planning, { recursive: true });
  const body = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  if (repo !== undefined) writeFileSync(join(planning, 'config.json'), body(repo));
  const g = join(root, 'global', 'config.json');
  if (global !== undefined) { mkdirSync(dirname(g), { recursive: true }); writeFileSync(g, body(global)); }
  return { root, g, repoFile: join(planning, 'config.json') };
}

function preview(f, ...tokens) {
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: f.g };
  let stdout;
  try { stdout = execFileSync(process.execPath, [CONFIG, 'preview', ...tokens], { encoding: 'utf8', env, cwd: f.root }); }
  catch (e) { stdout = e.stdout; }
  return JSON.parse(stdout);
}

/** Every file under the fixture, and the global file, as path -> sha256. */
function hashes(f) {
  const out = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[p] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(f.root);
  return out;
}

const THREE = { review: { reviewers: ['openai'], providers: { openai: { tiers: { cheap: 'gpt-x' } } } } };
const fileOf = (r, layer) => r.files.find((x) => x.layer === layer);

test('pure: a key lands in the global file only for src: global', () => {
  assert.equal(targetLayer({ src: 'global' }), 'global');
  assert.equal(targetLayer({ src: 'repo' }), 'repo');
  assert.equal(targetLayer({ repo_only: true }), 'repo');
  assert.equal(targetLayer({}), 'repo');
});

test('pure: roles.<role>.* resolves that role and any review.* resolves the reviewer, once each', () => {
  assert.deepEqual(rolesFor(['roles.cad-planner.model', 'roles.cad-planner.effort', 'git.create_tag']), ['cad-planner']);
  assert.deepEqual(rolesFor(['review.consult.tier', 'review.request_timeout_ms']), ['cad-reviewer']);
  assert.deepEqual(rolesFor(['workflow.test_command']), []);
});

test('pure: a decision diff names the leaf under an object field and never reads reason or warnings', () => {
  const before = { ok: true, effort: 'low', review: { plan: 'advisory', diff: 'off' }, reason: ['a'], warnings: ['w'] };
  const after = { ok: true, effort: 'low', review: { plan: 'advisory', diff: 'adjudicated' }, reason: ['b'] };
  assert.deepEqual(diffDecision(before, after), [{ field: 'review.diff', before: 'off', after: 'adjudicated' }]);
});

test('pure: an applies flip names why a stop stopped and why a start had not started', () => {
  const rows = (a, why) => ({ k: { applies: a, no_effect: why } });
  assert.deepEqual(appliesFlips(['k'], rows(false, ['gate is off']), rows(true, [])), { starts: [{ key: 'k', why: ['gate is off'] }], stops: [] });
  assert.deepEqual(appliesFlips(['k'], rows(true, []), rows(false, ['gate is off'])), { starts: [], stops: [{ key: 'k', why: ['gate is off'] }] });
  assert.deepEqual(appliesFlips(['k'], rows(true, []), rows(true, [])), { starts: [], stops: [] });
});

test('a preview leaves every file, trace.jsonl included, byte-identical', () => {
  const f = fixture({ repo: { ...AUTH, ...THREE }, global: { review: { reviewers: ['openai'] } } });
  mkdirSync(recordsDir(join(f.root, '.planning')), { recursive: true });
  writeFileSync(join(recordsDir(join(f.root, '.planning')), 'trace.jsonl'), '{"keep":1}\n');
  const before = hashes(f);
  const r = preview(f, 'review.triggers.diff.gate=adjudicated', 'workflow.test_command=x', 'roles.cad-planner.effort=low');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(hashes(f), before);
  // the negative control: a call that does write changes a file, so the hash compare can fail
  writeFileSync(join(recordsDir(join(f.root, '.planning')), 'trace.jsonl'), '{"keep":2}\n');
  assert.notDeepEqual(hashes(f), before);
});

test('the diff gate to adjudicated names the repo file, the route change and the tier and effort starting', () => {
  const f = fixture({ repo: { ...AUTH, ...THREE }, global: { review: { reviewers: ['openai'] } } });
  const r = preview(f, 'review.triggers.diff.gate=adjudicated');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.files.length, 1);
  const repo = fileOf(r, 'repo');
  assert.equal(repo.file, f.repoFile);
  assert.deepEqual([repo.pairs[0].key, repo.pairs[0].before, repo.pairs[0].after], ['review.triggers.diff.gate', 'off', 'adjudicated']);
  const reviewer = r.resolves.find((x) => x.role === 'cad-reviewer');
  assert.ok(reviewer.changes.some((c) => c.field === 'review.diff' && c.before === 'off' && c.after === 'adjudicated'), JSON.stringify(reviewer));
  const started = r.starts.map((s) => s.key).sort();
  assert.deepEqual(started, ['review.triggers.diff.effort', 'review.triggers.diff.tier']);
  assert.deepEqual(r.stops, []);
});

test('auto_close=true with no global names the global file and says it stays off; with global true it turns on', () => {
  const alone = fixture({ repo: { ...AUTH } });
  const r = preview(alone, 'git.auto_close=true');
  const pair = fileOf(r, 'repo').pairs[0];
  assert.deepEqual([pair.before, pair.after], [false, false]);
  assert.deepEqual(pair.second_file, { layer: 'global', file: alone.g });
  assert.equal(pair.stays_off, true);
  const both = fixture({ repo: { ...AUTH }, global: { git: { auto_close: true } } });
  const on = fileOf(preview(both, 'git.auto_close=true'), 'repo').pairs[0];
  assert.deepEqual([on.before, on.after], [false, true]);
  assert.equal('second_file' in on, false);
  assert.equal('stays_off' in on, false);
});

test('git.auto_close=false over a repo true shows the file storing true then false, off in force on both sides', () => {
  const f = fixture({ repo: { ...AUTH, git: { auto_close: true } } });
  const pair = fileOf(preview(f, 'git.auto_close=false'), 'repo').pairs[0];
  assert.deepEqual([pair.before, pair.after], [false, false]);
  assert.deepEqual([pair.stored.before.value, pair.stored.after.value], [true, false]);
  assert.equal('second_file' in pair, false);
});

test('a mixed batch reports a file each: test_command to the global file, create_tag to the repo file', () => {
  const f = fixture({ repo: { ...AUTH }, global: {} });
  const r = preview(f, 'workflow.test_command=x', 'git.create_tag=false');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.files.length, 2);
  assert.deepEqual(fileOf(r, 'global').pairs.map((p) => [p.key, p.after]), [['workflow.test_command', 'x']]);
  assert.equal(fileOf(r, 'global').file, f.g);
  assert.deepEqual(fileOf(r, 'repo').pairs.map((p) => [p.key, p.after]), [['git.create_tag', false]]);
});

test('a timeout change leaves the reviewer decision unchanged without a story', () => {
  const f = fixture({ repo: { ...AUTH } });
  const r = preview(f, 'review.request_timeout_ms=600000');
  assert.equal(r.ok, true, JSON.stringify(r));
  const reviewer = r.resolves.find((x) => x.role === 'cad-reviewer');
  assert.deepEqual(reviewer.changes, []);
  const env = { ...process.env, CADENCE_GLOBAL_CONFIG: f.g };
  const route = JSON.parse(execFileSync(process.execPath, [join(ROOT, 'cadence-core', 'bin', 'route.mjs'), 'resolve',
    '--role', 'cad-reviewer', '--file', f.repoFile], { encoding: 'utf8', env, cwd: f.root }));
  assert.equal(route.review.plan, 'advisory');
});

test('a retired key and a bad value are refused as set refuses them', () => {
  const f = fixture({ repo: { ...AUTH } });
  const retired = preview(f, 'model.effort.cad-planner=low');
  assert.deepEqual([retired.ok, retired.reason], [false, 'invalid']);
  assert.match(JSON.stringify(retired.detail), /retired/);
  const bad = preview(f, 'git.create_tag=maybe');
  assert.deepEqual([bad.ok, bad.reason], [false, 'invalid']);
  const none = preview(f);
  assert.deepEqual([none.ok, none.reason], [false, 'usage']);
});

test('a torn layer is refused naming the file, and a missing repo config is refused for a repo key', () => {
  const torn = fixture({ repo: { ...AUTH }, global: '{ nope' });
  const r = preview(torn, 'git.create_tag=false');
  assert.deepEqual([r.ok, r.reason], [false, 'read']);
  assert.ok(r.detail.includes(torn.g), r.detail);
  const tornRepo = fixture({ repo: '{ nope' });
  assert.ok(preview(tornRepo, 'git.create_tag=false').detail.includes(tornRepo.repoFile));
  // no project file is wanted any more: the key lands in the project's new section of the user's file
  const none = fixture({});
  const fresh = preview(none, 'git.create_tag=false');
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  assert.deepEqual([fileOf(fresh, 'repo').file, fileOf(fresh, 'repo').section], [none.g, realpathSync(none.root)]);
  // a user's file it cannot read has no section to preview into
  const tornGlobal = fixture({ global: '{ nope' });
  const refused = preview(tornGlobal, 'git.create_tag=false');
  assert.deepEqual([refused.ok, refused.reason], [false, 'read']);
  assert.ok(refused.detail.includes(tornGlobal.g), refused.detail);
  // a global-only batch needs no repo config
  assert.equal(preview(none, 'workflow.test_command=x').ok, true);
});

test('a refusal by the scratch set names the real config file, never the deleted scratch copy', () => {
  const repo = fixture({ repo: { review: 'x' } });
  const r = preview(repo, 'review.request_timeout_ms=600000');
  assert.deepEqual([r.ok, r.reason], [false, 'invalid']);
  assert.ok(r.hint.includes(repo.repoFile), r.hint);
  assert.doesNotMatch(JSON.stringify(r), /\/cad-preview-(?!test-)/);
  const glob = fixture({ repo: { ...AUTH }, global: { workflow: 'x' } });
  const g = preview(glob, 'workflow.test_command=y');
  assert.deepEqual([g.ok, g.reason], [false, 'invalid']);
  assert.ok(g.hint.includes(glob.g), g.hint);
  assert.doesNotMatch(JSON.stringify(g), /\/cad-preview-(?!test-)/);
});

// --- a testing key is saved in the project's policy file, so that is the file a preview names ---------------

const POLICY_REL = join('.github', 'cadence', 'coverage-policy.json');

test('a testing key previews into the policy file, in a project with no config file, and writes nothing', () => {
  const f = fixture({ global: {} });
  const before = hashes(f);
  const r = preview(f, 'testing.coverage.lines=90');
  assert.equal(r.ok, true, JSON.stringify(r));
  const named = r.files.find((x) => x.file === join(f.root, POLICY_REL));
  assert.ok(named, JSON.stringify(r.files));
  assert.deepEqual(named.pairs.map((p) => [p.key, p.before, p.after]), [['testing.coverage.lines', 85, 90]]);
  assert.equal(r.files.some((x) => x.file === f.repoFile), false);
  assert.deepEqual(hashes(f), before);
});

test('a testing key beside an old file with no testing of its own: the policy file is named, and both stay as they were', () => {
  const f = fixture({ repo: { ...AUTH } });
  mkdirSync(join(f.root, '.github', 'cadence'), { recursive: true });
  writeFileSync(join(f.root, POLICY_REL), `${JSON.stringify({ scope: 'focused', coverage: { lines: 70 } })}\n`);
  const before = hashes(f);
  const r = preview(f, 'testing.coverage.lines=90', 'git.create_tag=false');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.files.map((x) => x.file).sort(), [f.repoFile, join(f.root, POLICY_REL)].sort());
  assert.deepEqual(r.files.find((x) => x.file === join(f.root, POLICY_REL)).pairs.map((p) => [p.before, p.after]), [[70, 90]]);
  assert.deepEqual(hashes(f), before);
});

test('a preview of a testing key refuses a policy file it cannot read, and names it', () => {
  const f = fixture({ global: {} });
  mkdirSync(join(f.root, '.github', 'cadence'), { recursive: true });
  writeFileSync(join(f.root, POLICY_REL), '{ nope');
  const r = preview(f, 'testing.coverage.lines=90');
  assert.deepEqual([r.ok, r.reason], [false, 'read']);
  assert.match(r.detail, /coverage-policy\.json/);
});

test('an old file that holds testing keeps naming itself, as it always did', () => {
  const f = fixture({ repo: { testing: { scope: 'focused' } } });
  const r = preview(f, 'testing.coverage.lines=90');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.files.map((x) => x.file), [f.repoFile]);
});

// --- a project's settings in its section of the user's file ------------------------------------------------------

/** A project whose settings are in its section of the user's file, and no project file. */
function sectioned(section, top = {}) {
  const f = fixture({});
  mkdirSync(dirname(f.g), { recursive: true });
  writeFileSync(f.g, JSON.stringify({ ...top, projects: { [realpathSync(f.root)]: section } }));
  return f;
}

test('a project key previews into its section: the file and the section named, every real file left alone', () => {
  const f = sectioned({ ...AUTH, git: { create_tag: true } }, { git: { auto_branch: 'auto' } });
  const before = hashes(f);
  const r = preview(f, 'git.create_tag=false', 'git.auto_close=true');
  assert.equal(r.ok, true, JSON.stringify(r));
  const repo = fileOf(r, 'repo');
  assert.deepEqual([repo.file, repo.section], [f.g, realpathSync(f.root)]);
  const tag = repo.pairs.find((p) => p.key === 'git.create_tag');
  assert.deepEqual([tag.before, tag.after], [true, false]);
  // the second place git.auto_close waits for is the top of the same file
  const close = repo.pairs.find((p) => p.key === 'git.auto_close');
  assert.deepEqual([close.stays_off, close.second_file], [true, { layer: 'global', file: f.g }]);
  assert.deepEqual(hashes(f), before);
  assert.equal(readdirSync(join(f.root, '.planning')).length, 0, 'no project file made');
});

test('a key for the top of the file previews beside a project key, in the one file under two names', () => {
  const f = sectioned({ ...AUTH });
  const before = hashes(f);
  const r = preview(f, 'workflow.test_command=x', 'git.create_tag=false');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.files.length, 2);
  assert.equal(fileOf(r, 'repo').section, realpathSync(f.root));
  assert.equal('section' in fileOf(r, 'global'), false);
  assert.deepEqual(hashes(f), before);
});

test('git.auto_close from the top of the file waits for the section: the second place is named with its section', () => {
  const f = sectioned({ ...AUTH }, { git: { auto_close: true } });
  const r = preview(f, 'git.auto_close=true');
  assert.equal(r.ok, true, JSON.stringify(r));
  const pair = fileOf(r, 'repo').pairs[0];
  assert.deepEqual([pair.before, pair.after], [false, true]);
  assert.equal('second_file' in pair, false);
});

test('a refusal by a section\'s scratch set names the real section, never the scratch folder', () => {
  const f = sectioned({ review: 'x' });
  const r = preview(f, 'review.request_timeout_ms=600000');
  assert.deepEqual([r.ok, r.reason], [false, 'invalid']);
  assert.doesNotMatch(JSON.stringify(r), /\/cad-preview-(?!test-)/);
});

test('an old file with no section previews into that file, as before', () => {
  const f = fixture({ repo: { ...AUTH }, global: {} });
  const r = preview(f, 'git.create_tag=false');
  assert.deepEqual([fileOf(r, 'repo').file, 'section' in fileOf(r, 'repo')], [f.repoFile, false]);
});
