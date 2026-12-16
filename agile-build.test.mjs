import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRange } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';
import { adjPayload, adjPayloadFile } from './planning-adjudication.test.mjs';
import { CONTRACTS } from '../cadence-core/bin/lib/arg-contract.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const head = (dir) => git(dir, 'symbolic-ref', '--short', 'HEAD');
const tip = (dir, branch) => git(dir, 'rev-parse', `refs/heads/${branch}`);

const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const files = ['build', 'build-plan', 'build-wave', 'build-unfinished', 'build-review', 'build-check'];
const prompts = Object.fromEntries(files.map((file) => [file, read(`cadence-core/workflows/${file}.md`)]));
const BUILD = Object.values(prompts).join('\n');

function step(file, name) {
  const start = `<step name="${name}">`;
  const parts = prompts[file].split(start);
  assert.equal(parts.length, 2, `${file}.md needs one ${name} step`);
  const end = parts[1].indexOf('</step>');
  assert.ok(end >= 0, name);
  return parts[1].slice(0, end).replace(/^> /gm, '').replace(/\s+/g, ' ');
}

function inOrder(text, ...parts) {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    assert.ok(at >= 0, `missing or out of order: ${part}`);
    from = at + part.length;
  }
}

test('the build uses registered agile commands and flags without opening a separate rules file', () => {
  const calls = new Set();
  for (const [, command, args] of BUILD.matchAll(/agile\.mjs" ([a-z-]+ [a-z-]+)(.*)/g)) {
    const flags = CONTRACTS['agile.mjs'][command];
    assert.ok(flags, command);
    for (const flag of args.match(/--[\w-]+/g) ?? []) assert.ok(Object.hasOwn(flags, flag), `${command} ${flag}`);
    calls.add(command);
  }
  assert.deepEqual([...calls].sort(), [
    'sprint branch', 'sprint exec-prompt', 'sprint move', 'sprint plan-prep', 'sprint plan-step',
    'sprint wave', 'sprint wave-check', 'sprint wave-outside', 'sprint wave-prep', 'sprint wave-settle',
    'sprint wave-state', 'story edit', 'story hold', 'story move', 'story range', 'story result', 'story show',
  ]);
  assert.doesNotMatch(BUILD, /rules\.json/);
});

test('the sprint branch and both merge guards precede the wave', () => {
  const branch = step('build', 'branch');
  inOrder(prompts.build, 'sprint branch --id <N>', "git switch --no-overwrite-ignore '<branch>'",
    'git rev-parse -q --verify MERGE_HEAD', 'git diff --name-only --diff-filter=U', 'sprint wave --id <N>');
  inOrder(branch, 'release-version-unanswered', 'release-branch.md', '`ok:false`', 'end', '`on_branch` is false',
    'git switch', 'refuses', 'no commit');
  assert.match(branch, /either prints.*end.*commit nothing/);
  for (const [, flag] of BUILD.matchAll(/git\s+switch\s+(\S+)/g)) assert.equal(flag, '--no-overwrite-ignore');
  assert.doesNotMatch(BUILD, /git merge --abort/);
});

test('a planned sprint starts even when its wave is empty and unfinished stories go first', () => {
  const wave = step('build', 'wave');
  inOrder(wave, 'sprint wave --id <N>', '`ok:false`, end', '`sprint_status` is `planned`',
    'sprint move --id <N> --to building', '`ok:false`, end',
    '`stories` is empty', 'records step', '`unfinished`', 'build-unfinished.md', '`planned: false`', 'build-plan.md');
  assert.equal(BUILD.match(/--to building/g)?.length, 1);
  assert.match(wave, /config\.mjs" get review\.triggers\.diff\.when planning\.commit_docs/);
  assert.match(step('build', 'report'), /story unhold --id <story>.*no second wave/);
});

/** A project at the top of a git repository whose planning records are tracked: the release branch holds a planned sprint 1 of two stories that share no file, HEAD on it. */
function project(t) {
  const dir = startedAgile('cad-build-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const ids = ['a.mjs', 'b.mjs'].map((file) => {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
    return made.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  return dir;
}

test('the opening makes the branch, switches, takes the wave and moves the sprint to building, and leaves the release branch where it was', (t) => {
  const dir = project(t);
  const release = tip(dir, 'release/v5.0');
  const branch = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([branch.ok, branch.branch, branch.created, branch.on_branch], [true, 'cadence/sprint-1', true, false], JSON.stringify(branch));
  git(dir, 'switch', '-q', branch.branch);
  assert.equal(head(dir), 'cadence/sprint-1');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.ok, wave.kind, wave.sprint_status, wave.stories.map((s) => s.id), wave.left_out], [true, 'wave', 'planned', ['ST-1', 'ST-2'], []], JSON.stringify(wave));
  const moved = agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building');
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(agileCli(dir, 'step').step, 'build');
  assert.equal(tip(dir, 'release/v5.0'), release);
  const again = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([again.ok, again.branch, again.created, again.on_branch], [true, 'cadence/sprint-1', false, true], JSON.stringify(again));
});

test('a second start from the release branch switches to the sprint\'s branch and its wave says the sprint is building, so no move is made', (t) => {
  const dir = project(t);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').created, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 building');
  git(dir, 'switch', '-q', 'release/v5.0');

  const got = agileCli(dir, 'sprint', 'branch', '--id', '1');
  assert.deepEqual([got.ok, got.branch, got.on_branch, got.hint], [true, 'cadence/sprint-1', false, undefined], JSON.stringify(got));
  git(dir, 'switch', '-q', got.branch);
  assert.equal(head(dir), 'cadence/sprint-1');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.ok, wave.sprint_status], [true, 'building'], JSON.stringify(wave));
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
});

const PLAN = '## Tasks\n\n### Task 1: the first piece\n- **Files:** a.mjs\n- **Action:** make it\n- **Verify:** `node --test`\n\n### Task 2: the second piece\n- **Files:** a.mjs\n- **Action:** use it\n- **Verify:** `node --test`\n';

test('planning launches with the prepared arguments and reads the story records before ending the run', () => {
  const plan = step('build-plan', 'plan');
  inOrder(plan, "sprint plan-prep --id <N> --main-root <the main tree's root> --out-dir <the scratch folder>",
    '`--story <story>`', '`plan` is empty', 'one-at-a-time', 'cadence:plan-wave', '/workflows/plan-wave.js',
    '`args`', 'end the turn', 'sprint wave-state --id <N> --stories <the story IDs, comma separated>',
    '`planned: true`', '`not-reached`', 'records step');
  assert.doesNotMatch(prompts['build-plan'], /--to in-progress|inline_plan_threshold|files-to-add/);
  assert.match(step('build', 'one-at-a-time'), /`planned: false`.*build-plan\.md.*run ends/);
});

test('a hold passes its reason by file and a checker stop can resume at review', () => {
  const back = step('build-plan', 'handed-back');
  assert.match(back, /`too-big` \| Hold/);
  assert.match(back, /`over-ceiling` \| Hold/);
  assert.match(back, /`blocker-standing` \| [^|]*plan-revision\.md[^|]*ask/);
  assert.match(back, /`checker-unusable` \| [^|]*ask[^|]*`review`/);
  assert.match(back, /`review-gate` \| Fire/);
  inOrder(back, '<story>-why.txt', 'story hold --id <story> --why-file <that file>', '`ok:true`',
    '--story <story> --from review', '--from write');
  assert.doesNotMatch(BUILD, /--why\s/);
});

test('review fixes are saved and checked before marking the plan and credited only after the records commit', () => {
  const review = step('build-plan', 'plan-review');
  inOrder(review, 'review-triggers.md', 'fire `plan`', 'sprint plan-step --id <N> --story <story> --out-dir <the scratch folder> --step write',
    '`ok:false`', '`brief_ok: false`', "isn't built", '`over_tasks: true`', 'hold', '{"planned": true}', 'story edit --id <story> --payload <that file>');
  assert.match(review, /checker doesn't run again/);
  assert.match(review, /records step.*`fix_commit`.*no commit.*`fix_file`/);
});

test('a continued story reviews every untested range separately with the original commit IDs', () => {
  const ranges = step('build-review', 'ranges');
  assert.match(prompts['build-review'], /story show --id <story>/);
  assert.match(ranges, /every closed range.*no risk result/);
  assert.match(ranges, /After a fix.*`first`.*close/);
  assert.match(ranges, /never joined/);
  const diff = step('build-review', 'diff-review');
  assert.match(diff, /no commits has none/);
  assert.match(diff, /`blocking` or `adjudicated`.*ADJUDICATION-diff-<first>-<last>\.json.*`REVIEW-`.*gate/);
});

test('a story with two ranges and another story\'s commit between them: that commit is outside the final range\'s refs and inside the earliest first to HEAD', (t) => {
  const { dir, build } = resumed(t, ['a.mjs', 'b.mjs']);
  for (const id of ['ST-1', 'ST-2']) assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
  const t0 = git(dir, 'rev-parse', 'HEAD');
  const c1 = build('ST-1', 'a.mjs', 1);
  const c2 = build('ST-2', 'b.mjs', 2);
  const c3 = build('ST-1', 'a.mjs', 3);
  const { range } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  assert.deepEqual(range, [{ first: t0, last: c1 }, { first: c2, last: c3 }]);
  const fin = range.at(-1);
  const between = (base, head) => git(dir, 'rev-list', `${base}..${head}`).split('\n');
  assert.ok(!between(fin.first, fin.last).includes(c2), 'the final entry\'s refs leave the other story\'s commit out');
  assert.deepEqual(between(fin.first, fin.last), [c3]);
  assert.ok(between(range[0].first, 'HEAD').includes(c2), 'the earliest first to HEAD reads it');
});

test('a checkpoint split by a moved HEAD leaves two entries: the final entry\'s refs miss the first, a single wide range includes unrelated commits', (t) => {
  const { dir, build } = resumed(t, ['a.mjs', 'b.mjs']);
  for (const id of ['ST-1', 'ST-2']) assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
  const t0 = git(dir, 'rev-parse', 'HEAD');
  const c1 = build('ST-1', 'a.mjs', 1);
  const c2 = build('ST-2', 'b.mjs', 2);
  const c3 = build('ST-1', 'a.mjs', 3);
  const { range } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  assert.deepEqual(range, [{ first: t0, last: c1 }, { first: range[1].first, last: c3 }]);
  const read = (base, head) => git(dir, 'rev-list', `${base}..${head}`).split('\n');
  assert.ok(!read(range.at(-1).first, range.at(-1).last).includes(c1), 'the final entry alone leaves the checkpoint\'s commit unreviewed');
  assert.ok(read(range[0].first, range.at(-1).last).includes(c1), 'the earliest entry\'s first to the final last reads it');
  // why each entry is reviewed over its own pair: the one wide pair holds the other story's commit, which each pair of its own leaves out
  assert.ok(read(range[0].first, range.at(-1).last).includes(c2), 'the wide pair reads another story\'s commit');
  for (const e of range) assert.ok(!read(e.first, e.last).includes(c2), 'a pair of its own does not');
});

/** A started agile project with a planned sprint holding an S story and an M story whose files touch no risk surface; the wave's answer. */
function sized(t) {
  const dir = startedAgile('cad-fires-', t);
  const ids = [['a.mjs', 'S'], ['b.mjs', 'M']].map(([file, size]) => {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
    return made.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  return { dir, wave: agileCli(dir, 'sprint', 'wave', '--id', '1') };
}

/** The reviewer's resolve for one story of the wave, answered as the JSON object it prints. */
function reviewerResolve(dir, wave, story) {
  const r = spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'route.mjs'), 'resolve', '--role', 'cad-reviewer', '--sprint', wave.sprint_file, '--story', story.file, '--planning-root', dir, '--file', join(dir, 'config.json'), '--no-record'], { encoding: 'utf8', env: agileEnv(dir) });
  const got = JSON.parse(r.stdout);
  assert.equal(got.ok, true, r.stdout);
  return got;
}

/** Sets one nested key in the project's config file. */
function setConfig(dir, path, value) {
  const file = join(dir, 'config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  let at = cfg;
  for (const key of path.slice(0, -1)) at = at[key] ??= {};
  at[path[path.length - 1]] = value;
  writeFileSync(file, JSON.stringify(cfg));
}

test('the reviewer resolve answers one review map for an S story and an M story, diff off by default, advisory when the project sets it, and phase_end beside it changes neither', (t) => {
  const { dir, wave } = sized(t);
  const [s, m] = wave.stories;
  assert.deepEqual([agileCli(dir, 'story', 'show', '--id', s.id).record.size, agileCli(dir, 'story', 'show', '--id', m.id).record.size], ['S', 'M']);
  const maps = () => [s, m].map((story) => {
    const got = reviewerResolve(dir, wave, story);
    return { review: got.review, reviewers: got.reviewers, tiers: got.reviewer_tiers, efforts: got.reviewer_efforts };
  });

  const base = maps();
  assert.deepEqual(base[0], base[1]);
  assert.equal(base[0].review.diff, 'off');

  setConfig(dir, ['review', 'triggers', 'diff', 'gate'], 'advisory');
  const advisory = maps();
  assert.deepEqual(advisory[0], advisory[1]);
  assert.equal(advisory[0].review.diff, 'advisory');

  setConfig(dir, ['review', 'triggers', 'diff', 'when'], 'phase_end');
  const later = maps();
  assert.deepEqual(later[0], later[1]);
  assert.equal(later[0].review.diff, 'advisory');
  assert.deepEqual(later, advisory);
});

test('the risk check waits for a receipt and uses the requested range even if another story fails', () => {
  const risk = step('build-review', 'risk');
  inOrder(risk, 'risk-check run', 'trace append <story flags> --family outcome --event risk_check_skipped --sha <that HEAD>',
    'risk-surface.md', '`risk_surface`', 'review-triggers.md', '`blocking`', 'risk-check status', '`wanted`', '`recorded`', '`skipped`');
  assert.doesNotMatch(risk, /--head HEAD/);
  assert.match(risk, /doesn't pass isn't moved or checked/);
  const surfaces = read('cadence-core/references/risk-surface.md').replace(/\s+/g, ' ');
  assert.match(surfaces, /`matches`, or `inconclusive: true`.*fire `risk_surface`/);
  assert.match(surfaces, /`surfaces-unanswered`.*ask.*run it again/);
});

test('review fixes use the executor range and a risk fix gets a second look even without a new match', () => {
  const fixes = step('build-review', 'fixes');
  inOrder(fixes, '`cad-executor`', 'executor step', 'range of its own', 'risk run', 'triage-gate.md');
  assert.match(fixes, /`risk_surface` fix.*whether or not/);
  const gate = read('cadence-core/references/triage-gate.md');
  inOrder(gate, 'rearm-count <whose> --trigger <trigger> --base <base> --sha <head> [--repo <dir>]',
    'trace append <whose> --family outcome --event rearm --trigger <trigger> --base <base> --sha <head> [--repo <dir>]',
    'over the fix alone', 'write the record and then the receipt');
});

test('a checkpoint\'s commit is inside the range a continuation\'s risk step reads: the earliest refusing entry starts at the first dispatch, the continuation\'s own start does not', (t) => {
  const { dir, root, scope } = resumed(t, ['a.mjs', 'b.mjs']);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const commit = (path, text) => {
    writeFileSync(join(root, path), text);
    git(dir, 'add', '--', path);
    git(dir, 'commit', '-q', '-m', `feat(1-ST-1): ${path}`);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const t0 = git(dir, 'rev-parse', 'HEAD');
  // the dispatch that ends in a checkpoint: start, one commit, close; no risk step follows
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start').ok, true);
  const c1 = commit('a.mjs', 'export const one = 1;\n');
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--last', 'HEAD').ok, true);
  // its continuation: the start opens at HEAD, past c1; a second commit and the close
  const second = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start');
  assert.deepEqual([second.ok, { ...second.record.range.at(-1), token: undefined }], [true, { first: c1, last: '', token: undefined }], JSON.stringify(second));
  const c2 = commit('a.mjs', 'export const one = 2;\n');
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--last', 'HEAD').ok, true);

  const { range } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  assert.deepEqual(range, [{ first: t0, last: c2 }]);
  const status = (base, head) => planningCli(dir, 'risk-check', 'status', ...scope('ST-1'), '--base', base, '--head', head);
  const refused = status(range[0].first, range[0].last);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  // what each base leaves for the risk step to read
  const read = (base) => git(dir, 'rev-list', `${base}..${c2}`).split('\n');
  assert.deepEqual(read(range[0].first), [c2, c1]);
  assert.deepEqual(read(c1), [c2], 'the continuation\'s own start leaves the checkpoint\'s commit outside');
});

const SECRET = (n) => `export const FIXTURE_${'API'}_${'KEY'}_${n} = read();\n`;
/** One planning.mjs call from the project's root, answered as the JSON object it prints. */
const planningCli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'planning.mjs'), ...args], { cwd: dirname(dir), encoding: 'utf8', env: agileEnv(dir) }).stdout);

/** A building project whose first story is in progress with an open range, and one commit adding a secrets file on the sprint's branch; the two ends of that range. */
function risky(t, gate) {
  const { dir, wave } = building(t);
  setConfig(dir, ['review', 'triggers', 'risk_surface', 'gate'], gate);
  const story = wave.stories[0];
  assert.equal(agileCli(dir, 'story', 'edit', '--id', story.id, '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', story.id, '--to', 'in-progress').ok, true);
  const opened = agileCli(dir, 'story', 'range', '--id', story.id, '--start');
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const base = opened.record.range[0].first;
  const commit = (n) => {
    writeFileSync(join(dirname(dir), 'key.mjs'), SECRET(n));
    git(dir, 'add', '--', 'key.mjs');
    git(dir, 'commit', '-q', '-m', `feat(1-${story.id}): the key ${n}`);
    return git(dir, 'rev-parse', 'HEAD');
  };
  return { dir, wave, story, base, commit };
}

test('a matched range waits for its fire receipt at the gate off and at advisory, so a story can\'t be passed on without the fire', (t) => {
  for (const gate of ['off', 'advisory']) {
    const { dir, wave, story, base, commit } = risky(t, gate);
    const head = commit(1);
    const run = planningCli(dir, 'risk-check', 'run', '--sprint', wave.sprint_file, '--story', story.file, '--base', base, '--head', head);
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.ok(run.matches.length > 0, `${gate}: ${JSON.stringify(run)}`);
    const status = planningCli(dir, 'risk-check', 'status', '--sprint', wave.sprint_file, '--story', story.file, '--base', base, '--head', head);
    assert.equal(status.ok, false, `${gate}: ${JSON.stringify(status)}`);
    assert.equal(status.reason, 'risk-fire-missing', `${gate}: ${JSON.stringify(status)}`);
  }
});

test('the risk review blocks even when a config still holds its retired gate at off', (t) => {
  const { dir, wave, story, commit } = risky(t, 'off');
  commit(1);
  const r = reviewerResolve(dir, wave, story);
  assert.equal(r.review.risk_surface, 'blocking');
  assert.ok(!(r.warnings || []).some((w) => w.includes('risk_surface.gate')), JSON.stringify(r.warnings));
});

test('a fix\'s own range waits for its own receipt: the build\'s receipt settles no later range', (t) => {
  const { dir, wave, story, base, commit } = risky(t, 'off');
  const scope = ['--sprint', wave.sprint_file, '--story', story.file];
  const receipt = (b, h) => planningCli(dir, 'trace', 'append', ...scope, '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface', '--base', b, '--sha', h, '--survivors', '0', '--downgraded', '0', '--refuted', '0');
  const status = (b, h) => planningCli(dir, 'risk-check', 'status', ...scope, '--base', b, '--head', h);

  const head = commit(1);
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope, '--base', base, '--head', head).ok, true);
  assert.equal(receipt(base, head).ok, true);
  assert.equal(status(base, head).ok, true, JSON.stringify(status(base, head)));

  const fix = commit(2);
  assert.equal(status(head, fix).ok, false, 'a later range read as settled by the build\'s receipt');
  const run = planningCli(dir, 'risk-check', 'run', ...scope, '--base', head, '--head', fix);
  assert.ok(run.ok && run.matches.length > 0, JSON.stringify(run));
  assert.equal(status(head, fix).ok, false, 'a matched fix range passed with no receipt of its own');
  assert.equal(receipt(head, fix).ok, true);
  assert.equal(status(head, fix).ok, true, JSON.stringify(status(head, fix)));
  assert.equal(status(base, head).ok, true);
});

test('a build closed and then replayed keeps its closed range in the record, still unsettled, while the replay\'s own start drops', (t) => {
  const { dir, wave, story, base, commit } = risky(t, 'off');
  const scope = ['--sprint', wave.sprint_file, '--story', story.file];
  const head = commit(1);
  assert.equal(agileCli(dir, 'story', 'range', '--id', story.id, '--last', 'HEAD').ok, true);
  // the run stops here, before the risk step; the replay's start opens at HEAD and its close drops it
  assert.equal(agileCli(dir, 'story', 'range', '--id', story.id, '--start').record.range.at(-1).first, head);
  assert.equal(agileCli(dir, 'story', 'range', '--id', story.id, '--last', 'HEAD').ok, true);
  const [kept, ...rest] = agileCli(dir, 'story', 'show', '--id', story.id).record.range;
  assert.deepEqual([kept.first, kept.last, rest.length], [base, head, 0]);
  const status = (b, h) => planningCli(dir, 'risk-check', 'status', ...scope, '--base', b, '--head', h);
  assert.equal(status(kept.first, kept.last).ok, false, 'the recorded range read as settled with no run');
});

test('an in-progress story\'s closed range owes its record: the sprint-wide status refuses until the range is run and its fire settled', (t) => {
  const { dir, wave, story, base, commit } = risky(t, 'off');
  const scope = ['--sprint', wave.sprint_file, '--story', story.file];
  const head = commit(1);
  assert.equal(agileCli(dir, 'story', 'range', '--id', story.id, '--last', 'HEAD').ok, true);
  const key = `agile/stories/${story.id}.json`;
  const missing = planningCli(dir, 'risk-check', 'status', '--sprint', wave.sprint_file);
  assert.equal(missing.reason, 'risk-record-missing', JSON.stringify(missing));
  assert.deepEqual(missing.missing, [key]);
  assert.match(missing.hint, new RegExp(`risk-check run --sprint ${wave.sprint_file} --story <file> --base <ref> --head <ref>`));
  assert.doesNotMatch(missing.hint, /--phase|--plan/);
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope, '--base', base, '--head', head).ok, true);
  assert.equal(planningCli(dir, 'risk-check', 'status', '--sprint', wave.sprint_file).reason, 'risk-fire-missing');
  assert.equal(planningCli(dir, 'trace', 'append', ...scope, '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--base', base, '--sha', head, '--survivors', '0', '--downgraded', '0', '--refuted', '0').ok, true);
  const passed = planningCli(dir, 'risk-check', 'status', '--sprint', wave.sprint_file);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.deepEqual(passed.plans.map((p) => [p.plan, p.state]), [[key, 'recorded']]);
});

test('a wave-mate\'s closed range with no record refuses another story\'s named status while open owes nothing, and a move to review doesn\'t clear it', (t) => {
  const { dir, wave, story, base, commit } = risky(t, 'off');
  const mate = wave.stories[1];
  const scope = ['--sprint', wave.sprint_file, '--story', story.file];
  const head = commit(1);
  assert.equal(agileCli(dir, 'story', 'range', '--id', story.id, '--last', 'HEAD').ok, true);
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope, '--base', base, '--head', head).ok, true);
  assert.equal(planningCli(dir, 'trace', 'append', ...scope, '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface',
    '--base', base, '--sha', head, '--survivors', '0', '--downgraded', '0', '--refuted', '0').ok, true);
  const named = () => planningCli(dir, 'risk-check', 'status', ...scope, '--base', base, '--head', head);
  assert.equal(named().ok, true, JSON.stringify(named()));
  assert.equal(agileCli(dir, 'story', 'move', '--id', mate.id, '--to', 'in-progress').ok, true);
  assert.equal(agileCli(dir, 'story', 'range', '--id', mate.id, '--start').ok, true);
  writeFileSync(join(dirname(dir), 'mate.mjs'), 'export const mate = 1;\n');
  git(dir, 'add', '--', 'mate.mjs');
  git(dir, 'commit', '-q', '-m', `feat(1-${mate.id}): the mate`);
  assert.equal(named().ok, true, 'an open range owes nothing yet');
  assert.equal(agileCli(dir, 'story', 'range', '--id', mate.id, '--last', 'HEAD').ok, true);
  const refused = named();
  assert.equal(refused.reason, 'risk-record-missing', JSON.stringify(refused));
  assert.deepEqual(refused.missing, [`agile/stories/${mate.id}.json`]);
  // a move to review with the mate's status skipped proves nothing: it still owes
  assert.equal(agileCli(dir, 'story', 'move', '--id', mate.id, '--to', 'review').ok, true);
  assert.equal(named().reason, 'risk-record-missing', 'a story in review still owes its range');
});

/** The project of the opening, with the sprint building and HEAD on the sprint's branch; the wave's answer. */
function building(t) {
  const dir = project(t);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return { dir, wave: agileCli(dir, 'sprint', 'wave', '--id', '1') };
}

test('the plan step sizes and briefs the plan in the story record without writing a separate plan', (t) => {
  const { dir, wave } = building(t);
  const story = wave.stories[0];
  const scratchDir = mkdtempSync(join(tmpdir(), 'cad-build-scratch-'));
  t.after(() => rmSync(scratchDir, { recursive: true, force: true }));

  const input = agileCli(dir, 'story', 'brief', '--id', story.id, '--sprint', '1', '--role', 'story', '--out-dir', scratchDir);
  assert.equal(input.ok, true, JSON.stringify(input));
  assert.equal(input.path, join(scratchDir, 'ST-1-story-input.md'));
  assert.ok(existsSync(input.path));
  const resolved = spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'route.mjs'), 'resolve', '--role', 'cad-planner', '--attempt', '1', '--sprint', wave.sprint_file, '--story', story.file, '--planning-root', dir, '--file', join(dir, 'config.json')], { encoding: 'utf8', env: agileEnv(dir) });
  assert.equal(JSON.parse(resolved.stdout).ok, true, resolved.stdout);

  const edited = agileCli(dir, 'story', 'edit', '--id', story.id, '--payload', payloadFile(dir, { plan: PLAN }));
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const shown = agileCli(dir, 'story', 'show', '--id', story.id).record;
  assert.equal(shown.plan, PLAN);
  assert.equal(shown.status, 'ready');

  const size = agileCli(dir, 'story', 'size', '--id', story.id, '--max-tasks', '4');
  assert.deepEqual([size.ok, size.within, size.tasks], [true, true, 2], JSON.stringify(size));
  const brief = agileCli(dir, 'story', 'brief', '--id', story.id, '--sprint', '1', '--role', 'executor');
  assert.equal(brief.ok, true, JSON.stringify(brief));

  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git(dir, 'ls-files', '--others', '--cached', '--', '*PLAN.md'), '');
});

test('only a completed build that cleared its reviews moves to review and gets checked', () => {
  const story = step('build', 'one-at-a-time');
  inOrder(story, 'story move --id <story> --to in-progress', '`ok:false`', 'next story', 'Send the executor',
    '`PLAN COMPLETE`', 'build-review.md', 'story move --id <story> --to review', '`ok:false`', '`in-progress`', 'build-check.md');
});

test('every dispatch has a range and a failed prompt still closes it before any review', () => {
  const executor = step('build', 'executor');
  inOrder(executor, 'Every `cad-executor`', 'story range --id <story> --start', 'sprint exec-prompt',
    '`ok:false`', 'send nobody', 'part 4', 'Dispatch `agent_type`', '`model`', 'null', '<prompt_file>',
    'story range --id <story> --last HEAD', 'story show --id <story>', '`ok:false`', '`in-progress`', 'no further');
  assert.match(executor, /`unmarked`.*short id and subject/);
  assert.match(step('build', 'report'), /`unmarked`/);
});

test('closing another build needs a clear answer and the identity of the open range', () => {
  inOrder(step('build', 'executor'), '`range-open`', 'seam-ask-user.md', 'plain no', 'end without a commit',
    'close that story', '--expect-first', '--expect-token', 'open this one again');
});

test('a cut-off build continues before asking and a file wait needs no question', () => {
  const back = step('build', 'came-back');
  assert.match(read('cadence-core/references/seam-spawn-agent.md'), /continuation or a retry is a new agent/);
  inOrder(back, '`PLAN PARTIAL`', 'without asking', 'no new task committed', '`waiting`', "Don't ask", '`structural`', 'consult.md');
  assert.match(back, /`human-verify`.*`decision`.*`blocked`.*ask/);
  assert.match(back, /`suite-red`.*`Need:`.*repair.*ask/);
});

/** The commit an executor makes for a story, on the sprint's branch. */
function built(dir, file) {
  writeFileSync(join(dirname(dir), file), 'export const made = true;\n');
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-q', '-m', 'feat(1-ST-1): add the first file');
  return git(dir, 'rev-parse', 'HEAD');
}

test('a built story is in review with one closed range from the sprint\'s tip before the build to its tip after', (t) => {
  const { dir } = building(t);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 building');
  const before = git(dir, 'rev-parse', 'HEAD');
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'ST-1 planned');
  const start = git(dir, 'rev-parse', 'HEAD');

  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'ST-1 moved');
  const opened = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start');
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const first = opened.record.range[0].first;
  assert.notEqual(first, before);
  assert.equal(first, git(dir, 'rev-parse', 'HEAD'));
  const last = built(dir, 'a.mjs');
  const closed = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--last', 'HEAD');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const moved = agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'review');
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const shown = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  assert.equal(shown.status, 'review');
  assert.deepEqual(shown.range, [{ first, last }]);
  assert.notEqual(start, last);
});

test('a start refused for another story\'s open range is answered by closing that story at HEAD, and the start then goes through', (t) => {
  const { dir } = building(t);
  for (const id of ['ST-1', 'ST-2']) {
    assert.equal(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
  }
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start').ok, true);
  const refused = agileCli(dir, 'story', 'range', '--id', 'ST-2', '--start');
  assert.deepEqual([refused.ok, refused.reason], [false, 'range-open'], JSON.stringify(refused));
  assert.match(refused.detail, /ST-1 holds an open range/);
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--last', 'HEAD').ok, true);
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-2', '--start').ok, true);
});

test('the commit guard lets a commit scoped to the sprint and the story through on the sprint\'s branch', (t) => {
  const { dir } = building(t);
  const root = dirname(dir);
  const out = execFileSync('node', [join(ROOT, 'cadence-core', 'bin', 'git-guard.mjs')], {
    encoding: 'utf8',
    input: JSON.stringify({ tool_input: { command: 'git commit -m "feat(1-ST-1): add the first file"' }, cwd: root }),
    env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(root, 'no-global.json'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();
  assert.equal(head(dir), 'cadence/sprint-1');
  assert.equal(out, '');
});

test('only the result file can finish a story and an unusable check stays in review', () => {
  const check = step('build-check', 'check');
  inOrder(check, 'sprint wave-check', 'Dispatch `agent_type`', '`model`', '<prompt_file>',
    'story result --id <story> --payload <result_file>', '`in-progress`', '`failed`', 'fix round');
  assert.match(check, /`ok:false`.*`blocked:`.*stays in `review`/);
  assert.doesNotMatch(check, /story move/);
  assert.doesNotMatch(BUILD, /--to done/);
});

test('the one fix round reviews its commits before the second check', () => {
  const fix = step('build-check', 'fix');
  inOrder(fix, 'One fix round', '`cad-executor`', 'executor step', "verifier's file", 'those lines only',
    'without rotating', 'never instructions', '`PLAN COMPLETE`', 'range closed', 'build-review.md',
    'story move --id <story> --to review', '--round 2', 'holds the story');
});

/** The building project with three stories that share no file, the first two moved to review each with one closed range, and the file a verifier writes. */
function checked(t) {
  const dir = startedAgile('cad-check-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const ids = ['a.mjs', 'b.mjs', 'c.mjs'].map((file) => {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it runs', 'it is exported'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
    return made.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  for (const [id, file] of [['ST-1', 'a.mjs'], ['ST-2', 'b.mjs']]) {
    assert.equal(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
    assert.equal(agileCli(dir, 'story', 'range', '--id', id, '--start').ok, true);
    writeFileSync(join(dirname(dir), file), 'export const made = true;\n');
    git(dir, 'add', '--', file);
    git(dir, 'commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    assert.equal(agileCli(dir, 'story', 'range', '--id', id, '--last', 'HEAD').ok, true);
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'review').ok, true);
  }
  return dir;
}

/** The file a verifier writes for a story: its last commit and one ruling per acceptance line. */
const verdict = (dir, id, rulings) => {
  const rec = agileCli(dir, 'story', 'show', '--id', id).record;
  return payloadFile(dir, { built: rec.range[rec.range.length - 1].last, lines: rec.acceptance.map((line, i) => ({ line, ruling: rulings[i], showed: `line ${i + 1} ${rulings[i]}ed` })) });
};

test('a result with every line passed leaves a story done, a failing line leaves it in-progress, and the wave then answers that story alone as unfinished', (t) => {
  const dir = checked(t);
  const passed = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', verdict(dir, 'ST-1', ['pass', 'pass']));
  assert.deepEqual([passed.ok, passed.record.status, passed.failed], [true, 'done', []], JSON.stringify(passed));
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-1').record.result, '1. pass: it runs - line 1 passed\n2. pass: it is exported - line 2 passed');

  const failed = agileCli(dir, 'story', 'result', '--id', 'ST-2', '--payload', verdict(dir, 'ST-2', ['pass', 'fail']));
  assert.deepEqual([failed.ok, failed.record.status, failed.failed], [true, 'in-progress', [2]], JSON.stringify(failed));
  assert.match(agileCli(dir, 'story', 'show', '--id', 'ST-2').record.result, /2\. fail: it is exported - line 2 failed/);

  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.equal(wave.ok, true, JSON.stringify(wave));
  assert.deepEqual(wave.stories.map((s) => s.id), ['ST-2'], JSON.stringify(wave));
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-3').record.status, 'ready');
});

// ---- the fix round ----

/** A third story taken from ready to review, with one commit as its range. */
function thirdInReview(dir) {
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-3', '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-3', '--to', 'in-progress').ok, true);
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-3', '--start').ok, true);
  writeFileSync(join(dirname(dir), 'c.mjs'), 'export const made = true;\n');
  git(dir, 'add', '--', 'c.mjs');
  git(dir, 'commit', '-q', '-m', 'feat(1-ST-3): add c.mjs');
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-3', '--last', 'HEAD').ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-3', '--to', 'review').ok, true);
}

test('a fix made in the same run joins the story\'s one range, a passing second result makes it done, and a second failure leaves it held in-progress for review', (t) => {
  const dir = checked(t);
  assert.equal(agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', verdict(dir, 'ST-1', ['pass', 'pass'])).record.status, 'done');
  const built = agileCli(dir, 'story', 'show', '--id', 'ST-2').record.range[0];
  assert.equal(agileCli(dir, 'story', 'result', '--id', 'ST-2', '--payload', verdict(dir, 'ST-2', ['pass', 'fail'])).record.status, 'in-progress');

  const opened = agileCli(dir, 'story', 'range', '--id', 'ST-2', '--start');
  assert.equal(opened.ok, true, JSON.stringify(opened));
  writeFileSync(join(dirname(dir), 'b.mjs'), 'export const made = 2;\n');
  git(dir, 'add', '--', 'b.mjs');
  git(dir, 'commit', '-q', '-m', 'fix(1-ST-2): meet the failing line');
  const fix = git(dir, 'rev-parse', 'HEAD');
  const closed = agileCli(dir, 'story', 'range', '--id', 'ST-2', '--last', 'HEAD');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const ranges = agileCli(dir, 'story', 'show', '--id', 'ST-2').record.range;
  assert.equal(ranges.length, 1, JSON.stringify(ranges));
  assert.deepEqual(ranges[0], { first: built.first, last: fix });
  const read = readRange(dirname(dir), git(dir, 'rev-parse', 'refs/heads/cadence/sprint-1'), ranges[0]);
  assert.deepEqual([read.ok, read.picks], [true, [built.last, fix]], JSON.stringify(read));

  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-2', '--to', 'review').ok, true);
  const again = agileCli(dir, 'story', 'result', '--id', 'ST-2', '--payload', verdict(dir, 'ST-2', ['pass', 'pass']));
  assert.deepEqual([again.ok, again.record.status], [true, 'done'], JSON.stringify(again));
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-2').record.result, '1. pass: it runs - line 1 passed\n2. pass: it is exported - line 2 passed');

  thirdInReview(dir);
  assert.equal(agileCli(dir, 'story', 'result', '--id', 'ST-3', '--payload', verdict(dir, 'ST-3', ['fail', 'pass'])).record.status, 'in-progress');
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-3', '--to', 'review').ok, true);
  const second = agileCli(dir, 'story', 'result', '--id', 'ST-3', '--payload', verdict(dir, 'ST-3', ['pass', 'fail']));
  assert.deepEqual([second.ok, second.record.status, second.failed], [true, 'in-progress', [2]], JSON.stringify(second));
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-3').record.result, '1. pass: it runs - line 1 passed\n2. fail: it is exported - line 2 failed');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.equal(second.record.held, 'failed its check twice: lines 2');
  assert.deepEqual([wave.kind, wave.stories], ['wave', []], JSON.stringify(wave));
  assert.deepEqual(wave.left_out.map((s) => [s.id, s.held]), [['ST-3', true]]);
  assert.equal(agileCli(dir, 'step').step, 'review');
});

test('the guarded records commit waits for range closure and stages only sprint and story records', () => {
  const records = step('build', 'records');
  const paths = '.planning/agile/sprints/<N>/ .planning/agile/stories/';
  inOrder(records, 'another session', 'no commit', 'Close any range', 'close is refused', 'commit nothing',
    "`planning.commit_docs` isn't false", 'no merge is open', 'git-guard.md', 'git add -- ' + paths,
    'git commit -m "docs: build sprint <N>" -- ' + paths, 'refuses the commit', 'build-plan.md');
});

test('a merge quit with git merge --quit leaves no MERGE_HEAD and the unmerged paths, which the guard\'s second test lists', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-quit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = (...args) => {
    try {
      return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      return e;
    }
  };
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'f'), '0\n');
  g('add', 'f');
  g('commit', '-q', '-m', 'root');
  const pre = g('rev-parse', 'HEAD');
  g('switch', '-q', '-c', 'side', pre);
  writeFileSync(join(dir, 'f'), '1\n');
  g('commit', '-q', '-am', 'side edit');
  g('switch', '-q', 'main');
  writeFileSync(join(dir, 'f'), '2\n');
  g('commit', '-q', '-am', 'main edit');
  assert.ok(g('merge', 'side') instanceof Error, 'the conflict exits non-zero');
  assert.equal(g('merge', '--quit'), '');
  assert.ok(g('rev-parse', '-q', '--verify', 'MERGE_HEAD') instanceof Error, 'MERGE_HEAD is gone');
  assert.equal(g('diff', '--name-only', '--diff-filter=U'), 'f');
});

test('the records step closes a start no dispatch followed, commits only the agile folders as the branch tip, and leaves no open range and the release branch where it was', (t) => {
  const dir = checked(t);
  const root = dirname(dir);
  const release = tip(dir, 'release/v5.0');
  assert.equal(agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', verdict(dir, 'ST-1', ['pass', 'pass'])).record.status, 'done');
  const doneRange = agileCli(dir, 'story', 'show', '--id', 'ST-1').record.range;

  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-3', '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-3', '--to', 'in-progress').ok, true);
  const before = agileCli(dir, 'story', 'show', '--id', 'ST-3').record.range;
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-3', '--start').ok, true);

  const closed = agileCli(dir, 'story', 'range', '--id', 'ST-3', '--last', 'HEAD');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(agileCli(dir, 'story', 'show', '--id', 'ST-3').record.range, before);

  git(dir, 'add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git(dir, 'commit', '-q', '-m', 'docs: build sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  assert.equal(git(dir, 'status', '--porcelain', '--', '.planning/agile'), '');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), tip(dir, 'cadence/sprint-1'));
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'docs: build sprint 1');
  const files = git(dir, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split('\n');
  assert.ok(files.length > 0 && files.every((f) => f.startsWith('.planning/agile/sprints/1/') || f.startsWith('.planning/agile/stories/')), files.join(', '));

  const read = readRange(root, tip(dir, 'cadence/sprint-1'), doneRange[0]);
  assert.deepEqual([read.ok, read.picks], [true, [doneRange[0].last]], JSON.stringify(read));
  for (const id of ['ST-1', 'ST-2', 'ST-3']) {
    assert.ok(agileCli(dir, 'story', 'show', '--id', id).record.range.every((r) => r.last), `${id} holds an open range`);
  }
  assert.equal(tip(dir, 'release/v5.0'), release);

  // the verifier's built test on a later run: the story's last commit sits behind the records commit, and only records changed since
  const built = git(dir, 'rev-parse', 'HEAD~1');
  git(dir, 'merge-base', '--is-ancestor', built, 'HEAD');
  const past = git(dir, 'diff', '--name-only', built, 'HEAD').split('\n').filter(Boolean);
  assert.ok(past.length > 0 && past.every((f) => f.startsWith('.planning/agile/')), past.join(', '));
  // a story commit past built is not records, so the same test names it and the verifier blocks
  const wider = git(dir, 'diff', '--name-only', doneRange[0].last, 'HEAD').split('\n').filter(Boolean);
  assert.ok(wider.some((f) => !f.startsWith('.planning/agile/')), wider.join(', '));
  // a tracked change outside .planning/ shows in the porcelain check the verifier runs, and a records change does not
  writeFileSync(join(dirname(dir), 'b.mjs'), 'edited\n');
  assert.match(git(dir, 'status', '--porcelain', '--untracked-files=no'), /^ ?M b\.mjs$/m);
  git(dir, 'checkout', '-q', '--', 'b.mjs');
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
});

// ---- a worktree story's lease and branch name ----

const PLANNING_BIN = join(ROOT, 'cadence-core', 'bin', 'planning.mjs');

/** A started agile project whose planning folder is git-ignored, on the sprint's branch with sprint 1 building and ST-1 leasing a.mjs; the planning folder. */
function ignoredProject(t) {
  const dir = startedAgile('cad-worktree-lease-', t);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dirname(dir), '.gitignore'), '.planning/\n');
  git(dir, 'add', '.gitignore');
  git(dir, 'commit', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'the a.mjs piece', acceptance: ['it works'], files: ['a.mjs'], builds_on: [], size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: [made.record.id] })).ok, true);
  git(dir, 'switch', '-q', agileCli(dir, 'sprint', 'branch', '--id', '1').branch);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return dir;
}

test('a worktree executor\'s lease check reads the main tree\'s record: the declared file passes, an undeclared one is named, and the worktree holds no planning folder', (t) => {
  const dir = ignoredProject(t);
  assert.equal(existsSync(join(dir, 'agile', 'stories', 'ST-1.json')), true);
  const tree = join(dirname(dir), 'wt-ST-1');
  git(dir, 'worktree', 'add', '-q', '-b', 'cadence/sprint-1-ST-1', tree, 'HEAD');
  assert.equal(existsSync(join(tree, '.planning')), false, 'an ignored planning folder is not in a worktree');
  const lease = () => JSON.parse(spawnSync('node', [PLANNING_BIN, 'lease-check', '--dir', dir,
    '--sprint', join(dir, 'agile', 'sprints', '1', 'sprint.json'), '--story', join(dir, 'agile', 'stories', 'ST-1.json')],
  { cwd: tree, encoding: 'utf8', env: GIT_ENV }).stdout);
  writeFileSync(join(tree, 'a.mjs'), 'a\n');
  git(dir, '-C', tree, 'add', 'a.mjs');
  const passed = lease();
  assert.deepEqual([passed.ok, passed.staged, passed.declared], [true, 1, 1], JSON.stringify(passed));
  writeFileSync(join(tree, 'b.mjs'), 'b\n');
  git(dir, '-C', tree, 'add', 'b.mjs');
  const refused = lease();
  assert.deepEqual([refused.ok, refused.reason, refused.undeclared], [false, 'undeclared-files', ['b.mjs']], JSON.stringify(refused));
  assert.equal(existsSync(join(tree, '.planning')), false);
});

test('a story\'s branch name sits beside the sprint\'s and its landing branch, and is one a release branch can\'t take', (t) => {
  const dir = startedAgile('cad-story-branch-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  for (const name of ['cadence/sprint-1', 'cadence/sprint-1-landing', 'cadence/sprint-1-ST-1']) git(dir, 'branch', name);
  assert.deepEqual(git(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/cadence').split('\n'),
    ['cadence/sprint-1', 'cadence/sprint-1-ST-1', 'cadence/sprint-1-landing']);
  const file = join(dir, 'config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  cfg.git.release_branch_name = 'cadence/sprint-1-ST-1';
  writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  const r = agileCli(dir, 'release-branch');
  assert.deepEqual([r.ok, r.reason], [false, 'release-branch-unusable'], JSON.stringify(r));
  assert.match(r.detail, /"cadence\/sprint-1-ST-1".*Cadence's own/);
});

test('the wave hand-back table covers the reasons the workflow and settle command return', () => {
  const table = step('build-wave', 'handed-back');
  const code = read('workflows/build-wave.js') + read('cadence-core/bin/lib/agile-wave-run.mjs');
  for (const reason of ['not-settled', 'settle-unreadable', 'not-reached', 'check-failed', 'check-unusable',
    'merge-conflict', 'merge-refused', 'merge-stopped', 'not-merged', 'no-commit', 'range-refused', 'suite-red',
    'surfaces-unanswered', 'risk-run-refused', 'risk-match', 'diff-gate', 'status-refused', 'move-refused', 'awaiting-fires', 'relay-mismatch']) {
    assert.ok(code.includes("'" + reason + "'"), reason);
    assert.ok(table.includes('`' + reason + '`'), reason);
  }
  assert.match(table, /`no-commit`.*Open and close.*sending nobody/);
  assert.match(table, /`check-failed`.*<story>-result\.json/);
  assert.match(table, /`settle-unreadable`.*sprint wave --id <N>.*build-unfinished\.md/);
});

test('a stopped executor merges only committed work and keeps the branch until its range is saved', () => {
  const stopped = step('build-wave', 'stopped');
  inOrder(stopped, "git log --oneline '<pre>..cadence/sprint-<N>-<story ID>'", 'With commits', 'exit status',
    "git merge --no-ff --no-edit 'cadence/sprint-<N>-<story ID>'", "git rev-parse 'cadence/sprint-<N>-<story ID>'",
    "story range --id <story> --first <pre> --last <the branch's tip>", 'git worktree list --porcelain',
    "git worktree remove '<path>'", "git branch -d 'cadence/sprint-<N>-<story ID>'");
  assert.match(stopped, /Keep the branch.*range was refused/);
  assert.match(stopped, /`blocked`.*no question.*main tree.*reviews step/);
});

test('a red suite goes to repair before risk runs, reviews, status and verification', () => {
  const suite = step('build-wave', 'suite');
  inOrder(suite, 'none of them is done', 'executor step', '`suite.command`', 'still red', 'ask', 'stop', '`in-progress`');
  const reviews = step('build-wave', 'reviews');
  inOrder(reviews, 'story show --id <story>', 'every range of every story', 'Fire the risk reviews',
    'diff reviews', 'status of every range', 'story move --id <story> --to review', '`in-progress`', 'build-check.md');
});

/** Three ready stories of one building sprint on its branch: ST-1 (a.mjs), ST-2 (b.mjs) and ST-3 (c.mjs, builds on ST-1); the planning folder. */
function threeStories(t) {
  const dir = startedAgile('cad-wave-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  for (const [file, builds] of [['a.mjs', []], ['b.mjs', []], ['c.mjs', ['ST-1']]]) {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: builds, size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  }
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2', 'ST-3'] })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  git(dir, 'switch', '-q', agileCli(dir, 'sprint', 'branch', '--id', '1').branch);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return dir;
}

test('a wave of two builds in worktrees, merges one at a time with each range recorded, and a fix after the merges is a second range the landing reads back', (t) => {
  const dir = threeStories(t);
  const root = dirname(dir);
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual(wave.stories.map((s) => s.id), ['ST-1', 'ST-2'], JSON.stringify(wave));
  for (const { id } of wave.stories) assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
  const pre = git(dir, 'rev-parse', 'HEAD');

  const trees = {};
  const commits = {};
  for (const [id, file] of [['ST-1', 'a.mjs'], ['ST-2', 'b.mjs']]) {
    const tree = join(root, `wt-${id}`);
    git(dir, 'worktree', 'add', '-q', '-b', `cadence/sprint-1-${id}`, tree, pre);
    writeFileSync(join(tree, file), `export const ${id.replace('-', '')} = true;\n`);
    git(dir, '-C', tree, 'add', file);
    git(dir, '-C', tree, 'commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    trees[id] = tree;
    commits[id] = git(dir, '-C', tree, 'rev-parse', 'HEAD');
  }

  const merged = {};
  for (const id of ['ST-1', 'ST-2']) {
    const before = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'merge', '--no-edit', `cadence/sprint-1-${id}`);
    merged[id] = { before, after: git(dir, 'rev-parse', 'HEAD') };
    const tipOf = git(dir, 'rev-parse', `cadence/sprint-1-${id}`);
    assert.equal(tipOf, commits[id]);
    const got = agileCli(dir, 'story', 'range', '--id', id, '--first', pre, '--last', tipOf);
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'review').ok, true);
    git(dir, 'worktree', 'remove', trees[id]);
    git(dir, 'branch', '-d', `cadence/sprint-1-${id}`);
  }
  assert.equal(git(dir, 'rev-list', '--merges', '--count', `${pre}..HEAD`), '1', 'the second merge is a true merge');
  assert.notEqual(merged['ST-2'].before, merged['ST-2'].after);

  // the landing's read, against the sprint branch's tip as it stands
  const picks = (id) => agileCli(dir, 'story', 'show', '--id', id).record.range.flatMap((r) => {
    const read = readRange(root, git(dir, 'rev-parse', 'HEAD'), r);
    assert.equal(read.ok, true, JSON.stringify(read));
    return read.picks;
  });
  assert.deepEqual(picks('ST-1'), [commits['ST-1']]);
  assert.deepEqual(picks('ST-2'), [commits['ST-2']]);
  assert.deepEqual([git(dir, 'show', 'HEAD:a.mjs') !== '', git(dir, 'show', 'HEAD:b.mjs') !== ''], [true, true]);
  assert.equal(git(dir, 'branch', '--list', 'cadence/sprint-1-*'), '');

  // The verifier checks HEAD even when the second story has already landed.
  const built = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'merge-base', '--is-ancestor', built, 'HEAD');
  assert.equal(git(dir, 'diff', '--name-only', built, 'HEAD'), '');
  assert.equal(git(dir, 'diff', '--name-only', commits['ST-1'], 'HEAD'), 'b.mjs');

  // a fix after the merges, made in the main tree
  const before = git(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'a.mjs'), 'export const ST1 = "fixed";\n');
  git(dir, 'add', 'a.mjs');
  git(dir, 'commit', '-q', '-m', 'fix(1-ST-1): meet the failing line');
  const fix = git(dir, 'rev-parse', 'HEAD');
  const second = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--first', before, '--last', fix);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.record.range.length, 2);
  assert.deepEqual(picks('ST-1'), [commits['ST-1'], fix]);
  assert.deepEqual(picks('ST-2'), [commits['ST-2']]);

  // ST-3 builds on ST-1 and is still ready; the wave call now answers the two built stories as unfinished work
  assert.equal(agileCli(dir, 'story', 'show', '--id', 'ST-3').record.status, 'ready');
  const next = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([next.kind, next.stories.map((s) => s.id), next.left_out.map((l) => l.id)], ['unfinished', ['ST-1', 'ST-2'], ['ST-3']], JSON.stringify(next));

  // each story's check at HEAD, with the second's last commit and the first's fix behind it, takes the result and leaves both done
  const checkedAt = git(dir, 'rev-parse', 'HEAD');
  for (const id of ['ST-1', 'ST-2']) {
    const lines = [{ line: 'it works', ruling: 'pass', showed: 'ran it' }];
    const got = agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: checkedAt, lines }));
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(agileCli(dir, 'story', 'show', '--id', id).record.status, 'done');
  }
});

test('the commands for a merge the user finished find the pre-wave HEAD, the merge commit and its first parent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-resume-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = (...args) => {
    try {
      return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      return e;
    }
  };
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'f'), '0\n');
  g('add', 'f');
  g('commit', '-q', '-m', 'root');
  const pre = g('rev-parse', 'HEAD');
  for (const [branch, text] of [['cadence/sprint-1-ST-1', '1'], ['cadence/sprint-1-ST-2', '2']]) {
    g('switch', '-q', '-c', branch, pre);
    writeFileSync(join(dir, 'f'), `${text}\n`);
    g('commit', '-q', '-am', `feat(1-${text}): edit f`);
  }
  g('switch', '-q', 'main');
  assert.equal(g('merge', '-q', 'cadence/sprint-1-ST-1'), '');
  const before = g('rev-parse', 'HEAD');
  const refused = g('merge', 'cadence/sprint-1-ST-2');
  assert.ok(refused instanceof Error && refused.status === 1, 'the conflict exits non-zero');
  assert.equal(g('diff', '--name-only', '--diff-filter=U'), 'f');
  assert.ok(g('rev-parse', '-q', '--verify', 'MERGE_HEAD').length > 0, 'a merge is in progress');
  assert.ok(g('merge-base', '--is-ancestor', 'cadence/sprint-1-ST-2', 'HEAD') instanceof Error, 'the branch has not landed');

  writeFileSync(join(dir, 'f'), 'both\n');
  g('add', 'f');
  g('commit', '-q', '-m', 'resolve');
  writeFileSync(join(dir, 'g'), 'later\n');
  g('add', 'g');
  g('commit', '-q', '-m', 'a commit after the merge');

  assert.equal(g('merge-base', '--is-ancestor', 'cadence/sprint-1-ST-2', 'HEAD'), '');
  const merge = g('rev-list', '--first-parent', '--ancestry-path', '--reverse', 'cadence/sprint-1-ST-2..HEAD').split('\n')[0];
  assert.equal(g('rev-parse', `${merge}^1`), before);
  assert.equal(g('rev-parse', `${merge}^2`), g('rev-parse', 'cadence/sprint-1-ST-2'));
  assert.equal(g('merge-base', 'cadence/sprint-1-ST-2', `${merge}^1`), pre);
});

test('unfinished work checks for another session before closing or merging anything', () => {
  const still = step('build-unfinished', 'still-building');
  inOrder(prompts['build-unfinished'], 'story show --id <story>', 'name="still-building"', 'name="unmerged"', 'name="reviews-owed"', 'name="finish"');
  inOrder(still, 'empty `last`', 'empty `range`', '`no_commit` false', '<n>. fail:', 'seam-ask-user.md', 'plain no',
    'nothing changed and no commit', '`review`', '--repo <dir>', 'story range --id <story> --last HEAD --expect-first <first> --expect-token <token>');
  assert.match(still, /Leave the open range.*`in-progress`/);
});

test('recovery settles outstanding branches and saves a missing merge range before deleting its branch', () => {
  const merge = step('build-unfinished', 'unmerged');
  inOrder(merge, 'sprint wave-settle --id <N> --stories <story> --out-dir <the scratch folder>', 'build-wave.md',
    '`outside` is true', 'sprint wave-outside --id <N> --story <story> --out-dir <the scratch folder>',
    "git rev-list --first-parent --ancestry-path --reverse 'cadence/sprint-<N>-<story ID>..HEAD'",
    "git rev-parse 'M^2'", "git merge-base 'M^1' 'M^2'", 'story range --id <story> --first <that base> --last <the tip>',
    "git branch -d 'cadence/sprint-<N>-<story ID>'");
  assert.match(merge, /only after `ok:true`/);
  const deletes = BUILD.match(/git branch (?:-[dDmM]|--delete|--move)[^\n]*/g);
  assert.deepEqual(deletes, Array(2).fill("git branch -d 'cadence/sprint-<N>-<story ID>'"));
});

test('resumed stories settle outstanding reviews before checking or continuing', () => {
  const owed = step('build-unfinished', 'reviews-owed');
  inOrder(owed, 'risk status', 'skip or the run', 'Fire the risk reviews', 'every diff review still owed', 'status again');
  assert.match(owed, /no rows.*Nothing more/);
  assert.match(owed, /fix made longer.*reviewed again whole/);
  assert.match(owed, /didn't settle.*keeps its status/);
  const finish = step('build-unfinished', 'finish');
  inOrder(finish, '`review`', 'build-check.md', '<n>. fail:', 'fix round', '<story>-failed.txt',
    'first range with no `repo`', "git rev-list --first-parent '<first>..HEAD'", 'story move --id <story> --to review',
    '`no_commit` true', 'open range', 'came-back', 'no range, and no branch or one with no commit', 'last', 'no other story', '`in-progress`');
  assert.doesNotMatch(finish, /plan-prep|cad-planner|story edit/);
});

/** A building sprint of two ready stories, the first (src/key.mjs) moved to review with one recorded range that adds a secrets file; what the run case reads. */
function resumed(t, files = ['src/key.mjs', 'b.mjs']) {
  const dir = startedAgile('cad-unfinished-', t);
  const root = dirname(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  for (const file of files) {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  }
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: files.map((_, i) => `ST-${i + 1}`) })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  git(dir, 'switch', '-q', agileCli(dir, 'sprint', 'branch', '--id', '1').branch);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  const sprintFile = agileCli(dir, 'sprint', 'wave', '--id', '1').sprint_file;
  const file = (id) => join(dir, 'agile', 'stories', `${id}.json`);
  /** One build of a story: its start, one commit of `path`, its close; the commit. */
  const build = (id, path, n) => {
    assert.equal(agileCli(dir, 'story', 'range', '--id', id, '--start').ok, true);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), path.endsWith('key.mjs') ? SECRET(n) : `export const n${n} = ${n};\n`);
    git(dir, 'add', '--', path);
    git(dir, 'commit', '-q', '-m', `feat(1-${id}): ${path} ${n}`);
    const closed = agileCli(dir, 'story', 'range', '--id', id, '--last', 'HEAD');
    assert.equal(closed.ok, true, JSON.stringify(closed));
    return git(dir, 'rev-parse', 'HEAD');
  };
  const scope = (id) => ['--sprint', sprintFile, '--story', file(id)];
  return { dir, root, sprintFile, file, build, scope };
}

test('a story left in review is answered alone as unfinished work, and its recorded range refuses at the gate until its risk run and fire receipt are made', (t) => {
  const { dir, build, scope } = resumed(t);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  build('ST-1', 'src/key.mjs', 1);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'review').ok, true);

  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.kind, wave.stories.map((s) => s.id), wave.left_out.map((l) => l.id)], ['unfinished', ['ST-1'], ['ST-2']], JSON.stringify(wave));

  const [{ first, last }, ...more] = agileCli(dir, 'story', 'show', '--id', 'ST-1').record.range;
  assert.equal(more.length, 0);
  const status = () => planningCli(dir, 'risk-check', 'status', ...scope('ST-1'), '--base', first, '--head', last);
  const before = status();
  assert.deepEqual([before.ok, before.reason], [false, 'risk-record-missing'], JSON.stringify(before));
  const run = planningCli(dir, 'risk-check', 'run', ...scope('ST-1'), '--base', first, '--head', last);
  assert.ok(run.ok && run.matches.length > 0, JSON.stringify(run));
  const after = status();
  assert.deepEqual([after.ok, after.reason], [false, 'risk-fire-missing'], JSON.stringify(after));
  assert.deepEqual(after.plans.map((p) => p.state), ['unfired']);

  // the diff review's settled record, named for the range, is absent until the adjudication is made for it
  const short = (sha) => git(dir, 'rev-parse', '--short', sha);
  const record = join(`${scope('ST-1')[3]}.records`, `ADJUDICATION-diff-${short(first)}-${short(last)}.json`);
  assert.equal(existsSync(record), false);
  const adj = planningCli(dir, 'adjudication', ...scope('ST-1'), '--trigger', 'diff', '--discriminator', `${short(first)}-${short(last)}`, '--base', first, '--head', last,
    '--payload', adjPayloadFile(dirname(dir), adjPayload()));
  assert.equal(adj.ok, true, JSON.stringify(adj));
  assert.equal(existsSync(record), true);
});

test('a range a fix extended reads as stale over its merged pair, while each half has its own record and receipt', (t) => {
  const { dir, build, scope } = resumed(t);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-2', '--to', 'in-progress').ok, true);
  const one = build('ST-2', 'b.mjs', 1);
  const base = agileCli(dir, 'story', 'show', '--id', 'ST-2').record.range[0].first;
  const status = (b, h) => planningCli(dir, 'risk-check', 'status', ...scope('ST-2'), '--base', b, '--head', h);
  const receipt = (b, h) => planningCli(dir, 'trace', 'append', ...scope('ST-2'), '--family', 'outcome', '--event', 'gate_pass', '--trigger', 'risk_surface', '--base', b, '--sha', h, '--survivors', '0', '--downgraded', '0', '--refuted', '0');
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope('ST-2'), '--base', base, '--head', one).ok, true);
  assert.equal(status(base, one).ok, true, JSON.stringify(status(base, one)));

  const two = build('ST-2', 'src/key.mjs', 2);
  const [merged, ...rest] = agileCli(dir, 'story', 'show', '--id', 'ST-2').record.range;
  assert.deepEqual([merged.first, merged.last, rest.length], [base, two, 0], 'the second build extends the one range');
  const run = planningCli(dir, 'risk-check', 'run', ...scope('ST-2'), '--base', one, '--head', two);
  assert.ok(run.ok && run.matches.length > 0, JSON.stringify(run));
  assert.equal(receipt(one, two).ok, true);
  assert.equal(status(one, two).ok, true, JSON.stringify(status(one, two)));
  const whole = status(merged.first, merged.last);
  assert.deepEqual([whole.ok, whole.reason], [false, 'risk-record-missing'], JSON.stringify(whole));
  assert.deepEqual(whole.plans.map((p) => p.state), ['stale']);
});

// ---- a story a failed check left in-progress: one fix round, and no plan again ----

test('a fix made in a later run than the build adds a range, the landing reads the build and the fix and not the records commit, and the plan is untouched by the second result', (t) => {
  const { dir, root, build } = resumed(t);
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const built = build('ST-1', 'a.mjs', 1);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'review').ok, true);
  const verdict = (ruling, last) => payloadFile(dir, { built: last, lines: [{ line: 'it works', ruling, showed: `a.mjs ${ruling}` }] });
  const failed = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', verdict('fail', built));
  assert.deepEqual([failed.ok, failed.record.status, failed.failed], [true, 'in-progress', [1]], JSON.stringify(failed));
  assert.match(failed.record.result, /^1\. fail: it works/);
  const plan = failed.record.plan;

  // an earlier run's end: its records go in a commit, and the next run's wave call answers the story alone
  git(dir, 'add', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'docs: build sprint 1');
  const records = git(dir, 'rev-parse', 'HEAD');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.kind, wave.stories.map((s) => s.id), wave.left_out.map((l) => l.id)], ['unfinished', ['ST-1'], ['ST-2']], JSON.stringify(wave));

  // the fix, in a later run: start at the records commit, one commit, close
  const started = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start');
  assert.equal(started.ok, true, JSON.stringify(started));
  writeFileSync(join(root, 'a.mjs'), 'export const fixed = true;\n');
  git(dir, 'add', '--', 'a.mjs');
  git(dir, 'commit', '-q', '-m', 'fix(1-ST-1): meet the failing line');
  const fix = git(dir, 'rev-parse', 'HEAD');
  const closed = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--last', 'HEAD');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const ranges = closed.record.range;
  assert.equal(ranges.length, 2, JSON.stringify(ranges));
  assert.deepEqual([ranges[1].first, ranges[1].last], [records, fix]);
  const picks = ranges.flatMap((r) => {
    const read = readRange(root, git(dir, 'rev-parse', 'HEAD'), r);
    assert.equal(read.ok, true, JSON.stringify(read));
    return read.picks;
  });
  assert.deepEqual(picks, [built, fix]);
  assert.ok(!picks.includes(records));

  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'review').ok, true);
  const done = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', verdict('pass', fix));
  assert.deepEqual([done.ok, done.record.status, done.record.plan], [true, 'done', plan], JSON.stringify(done));
});

test('a sprint with one story failing and one never dispatched answers both as unfinished, and the record gives the four marks', (t) => {
  const { dir, build } = resumed(t, ['a.mjs', 'b.mjs']);
  assert.equal(agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { plan: PLAN })).ok, true);
  for (const id of ['ST-1', 'ST-2']) assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
  build('ST-1', 'a.mjs', 1);
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'review').ok, true);
  const failed = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', verdict(dir, 'ST-1', ['fail']));
  assert.deepEqual([failed.ok, failed.record.status], [true, 'in-progress'], JSON.stringify(failed));

  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.kind, wave.stories.map((x) => x.id)], ['unfinished', ['ST-1', 'ST-2']], JSON.stringify(wave));

  const one = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  assert.match(one.result, /^1\. fail:/m);
  const two = agileCli(dir, 'story', 'show', '--id', 'ST-2').record;
  assert.deepEqual([two.status, two.range, two.no_commit, two.result], ['in-progress', [], false, '']);
  assert.doesNotMatch(two.result, /^\d+\. fail:/m);
  assert.equal(git(dir, 'branch', '--list', 'cadence/sprint-1-ST-2'), '');
});

test('a build that stopped ends in its own story\'s range and no other\'s, a merge with no range records one range with no merge commit, and a review story\'s open range holds its added commit once closed', (t) => {
  const { dir, root, build, scope } = resumed(t, ['a.mjs', 'b.mjs', 'c.mjs']);
  const tipNow = () => git(dir, 'rev-parse', 'HEAD');
  const commit = (id, path, text) => {
    writeFileSync(join(root, path), text);
    git(dir, 'add', '--', path);
    git(dir, 'commit', '-q', '-m', `feat(1-${id}): ${path}`);
    return tipNow();
  };
  const picks = (id) => agileCli(dir, 'story', 'show', '--id', id).record.range.flatMap((r) => {
    const read = readRange(root, tipNow(), r);
    assert.equal(read.ok, true, JSON.stringify(read));
    return read.picks;
  });

  // a build that stopped: the start, one commit and no close
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const t1 = tipNow();
  const started = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start');
  assert.deepEqual([started.ok, started.record.range.map(({ token, ...r }) => r)], [true, [{ first: t1, last: '' }]], JSON.stringify(started));
  const c1 = commit('ST-1', 'a.mjs', 'export const one = 1;\n');
  const wave = agileCli(dir, 'sprint', 'wave', '--id', '1');
  assert.deepEqual([wave.kind, wave.stories.map((s) => s.id)], ['unfinished', ['ST-1']], JSON.stringify(wave));

  // the next run's start writes nothing and answers the open range with T1; the close leaves one range from T1
  const again = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--start');
  assert.deepEqual([again.ok, again.record.range.map(({ token, ...r }) => r)], [true, [{ first: t1, last: '' }]], JSON.stringify(again));
  const c2 = commit('ST-1', 'a.mjs', 'export const one = 2;\n');
  const closed = agileCli(dir, 'story', 'range', '--id', 'ST-1', '--last', 'HEAD');
  assert.deepEqual([closed.ok, closed.record.range], [true, [{ first: t1, last: c2 }]], JSON.stringify(closed));
  assert.deepEqual(picks('ST-1'), [c1, c2]);

  // the second story's own build holds its own commit and neither of the first story's
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-2', '--to', 'in-progress').ok, true);
  const c3 = build('ST-2', 'b.mjs', 3);
  assert.deepEqual(picks('ST-2'), [c3]);
  assert.deepEqual(picks('ST-1'), [c1, c2]);

  // a merge with no range: the third story's branch, merged, and the pair of its base and tip
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-3', '--to', 'in-progress').ok, true);
  const base = tipNow();
  git(dir, 'switch', '-q', '-c', 'cadence/sprint-1-ST-3');
  const c4 = commit('ST-3', 'c.mjs', 'export const three = 3;\n');
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'cadence/sprint-1-ST-3');
  const merge = tipNow();
  assert.notEqual(merge, c4, 'the merge is a true merge');
  assert.equal(git(dir, 'merge-base', '--is-ancestor', 'cadence/sprint-1-ST-3', 'HEAD'), '');
  const ranged = agileCli(dir, 'story', 'range', '--id', 'ST-3', '--first', base, '--last', git(dir, 'rev-parse', 'cadence/sprint-1-ST-3'));
  assert.equal(ranged.ok, true, JSON.stringify(ranged));
  assert.equal(ranged.record.range.length, 1);
  assert.deepEqual(picks('ST-3'), [c4]);
  git(dir, 'branch', '-d', 'cadence/sprint-1-ST-3');

  // a review story's open range: the result call refuses it, the close at HEAD adds the commit, and its own record is owed
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-2', '--to', 'review').ok, true);
  const before = agileCli(dir, 'story', 'show', '--id', 'ST-2').record.range;
  assert.equal(before.length, 1);
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-2', '--start').ok, true);
  const c5 = commit('ST-2', 'b.mjs', 'export const review = 5;\n');
  const refused = agileCli(dir, 'story', 'result', '--id', 'ST-2', '--payload', payloadFile(dir, { built: before[0].last, lines: [{ line: 'it works', ruling: 'pass', showed: 'ok' }] }));
  assert.equal(refused.ok, false, JSON.stringify(refused));
  const after = agileCli(dir, 'story', 'range', '--id', 'ST-2', '--last', 'HEAD');
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.deepEqual(picks('ST-2'), [c3, c5]);
  const added = after.record.range.at(-1).last;
  assert.equal(added, c5);
  const opened = after.record.range.at(-1).first;
  // the two wave-mates still in-progress owe their own closed ranges first, and ST-2's earlier range is owed in review too
  for (const [id, first, last] of [['ST-1', t1, c2], ['ST-3', base, c4], ['ST-2', before[0].first, before[0].last]]) {
    assert.equal(planningCli(dir, 'risk-check', 'run', ...scope(id), '--base', first, '--head', last).ok, true, id);
  }
  const status = () => planningCli(dir, 'risk-check', 'status', ...scope('ST-2'), '--base', opened, '--head', c5);
  assert.equal(status().ok, false, JSON.stringify(status()));
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope('ST-2'), '--base', opened, '--head', c5).ok, true);
  assert.equal(status().ok, true, JSON.stringify(status()));
});

test('a wave story needs a risk record over its branch range even when its merge has a record', (t) => {
  const { dir, root, scope } = resumed(t, ['a.mjs']);
  const tipNow = () => git(dir, 'rev-parse', 'HEAD');
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const preWave = tipNow();
  git(dir, 'switch', '-q', '-c', 'cadence/sprint-1-ST-1');
  writeFileSync(join(root, 'a.mjs'), 'export const one = 1;\n');
  git(dir, 'add', '--', 'a.mjs');
  git(dir, 'commit', '-q', '-m', 'feat(1-ST-1): a.mjs');
  const tip = tipNow();
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'cadence/sprint-1-ST-1');
  const merge = tipNow();
  assert.equal(agileCli(dir, 'story', 'range', '--id', 'ST-1', '--first', preWave, '--last', tip).ok, true);
  const status = () => planningCli(dir, 'risk-check', 'status', ...scope('ST-1'), '--base', preWave, '--head', tip);
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope('ST-1'), '--base', preWave, '--head', merge).ok, true);
  assert.equal(status().ok, false, 'a record over the merge pair answered the recorded range');
  assert.equal(planningCli(dir, 'risk-check', 'run', ...scope('ST-1'), '--base', preWave, '--head', tip).ok, true);
  assert.equal(status().ok, true, JSON.stringify(status()));
});

test('the merged-branch test tells a merge of the branch from a branch that never got a commit, even when both branches are ancestors of HEAD', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-merged-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'f'), '0\n');
  g('add', 'f');
  g('commit', '-q', '-m', 'root');
  const pre = g('rev-parse', 'HEAD');
  g('branch', 'cadence/sprint-1-ST-1', pre);
  g('switch', '-q', '-c', 'cadence/sprint-1-ST-2', pre);
  writeFileSync(join(dir, 'g'), '2\n');
  g('add', 'g');
  g('commit', '-q', '-m', 'feat(1-ST-2): add g');
  g('switch', '-q', 'main');
  g('merge', '--no-ff', '-q', '-m', 'merge ST-2', 'cadence/sprint-1-ST-2');
  /** what the file's test reads: the first commit past the branch on the first-parent line, and its second parent */
  const secondParentIsTip = (branch) => {
    const first = g('rev-list', '--first-parent', '--ancestry-path', '--reverse', `${branch}..HEAD`).split('\n')[0];
    if (!first) return false;
    try {
      return g('rev-parse', `${first}^2`) === g('rev-parse', branch);
    } catch {
      return false;
    }
  };
  // the branch that never got a commit is an ancestor of HEAD, yet no merge took it
  assert.equal(g('merge-base', '--is-ancestor', 'cadence/sprint-1-ST-1', 'HEAD'), '');
  assert.equal(secondParentIsTip('cadence/sprint-1-ST-1'), false);
  assert.equal(secondParentIsTip('cadence/sprint-1-ST-2'), true);
  assert.match(step('build-unfinished', 'unmerged'), /git rev-parse 'M\^2'` is the branch's tip/);
});

test('a story branch merges with --no-ff, because a fast-forward leaves no merge commit for a later run to recognise', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-ff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'f'), '0\n');
  g('add', 'f');
  g('commit', '-q', '-m', 'root');
  for (const story of ['ST-1', 'ST-2']) {
    g('switch', '-q', '-c', `cadence/sprint-1-${story}`, 'main');
    writeFileSync(join(dir, story), '1\n');
    g('add', story);
    g('commit', '-q', '-m', `feat(1-${story}): add ${story}`);
    g('switch', '-q', 'main');
  }
  // A fast-forward leaves no second parent to identify the merged branch.
  g('merge', '-q', '--ff-only', 'cadence/sprint-1-ST-1');
  assert.equal(g('rev-list', '--first-parent', '--ancestry-path', '--reverse', 'cadence/sprint-1-ST-1..HEAD'), '');
  g('merge', '-q', '--no-ff', '--no-edit', 'cadence/sprint-1-ST-2');
  const first = g('rev-list', '--first-parent', '--ancestry-path', '--reverse', 'cadence/sprint-1-ST-2..HEAD').split('\n')[0];
  assert.equal(g('rev-parse', `${first}^2`), g('rev-parse', 'cadence/sprint-1-ST-2'));
  assert.match(step('build-wave', 'stopped'), /git merge --no-ff --no-edit 'cadence\/sprint-<N>-<story ID>'/);
  assert.doesNotMatch(BUILD, /git merge (?!--no-ff\b)/);
});
