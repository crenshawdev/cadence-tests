// Zero-dep tests for retrospective.md: the order of its calls, that Evidence stays the script's, and a run of its calls on a scratch repository whose sprint was accepted and merged.
// Run: node --test tests/agile-retrospective.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, rulesFile, sprintRetroFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { agileCli, agileEnv, answerSetup, fileTree, ignoreScratch, payloadFile, scratch } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RETRO = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'retrospective.md'), 'utf8');
const CONFIG = join(ROOT, 'cadence-core', 'bin', 'config.mjs');
const flat = (s) => s.replace(/\s+/g, ' ');
/** One of the workflow's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(RETRO);
  assert.ok(m, `retrospective.md has no step ${name}`);
  return m[1];
};
/** Every agile.mjs call the file names, as `release-branch`, `step` or the two words after it. */
const callsNamed = () => RETRO.split('\n').filter((l) => l.includes('agile.mjs"')).map((l) => /agile\.mjs" (release-branch|step|[a-z-]+ [a-z-]+)/.exec(l)[1]);

test('every git switch the file names carries --no-overwrite-ignore', () => {
  const named = [...RETRO.matchAll(/git\s+switch\s+(\S+)/g)].map((m) => m[1]);
  assert.ok(named.length >= 1);
  assert.deepEqual(named.filter((a) => a !== '--no-overwrite-ignore'), []);
});

test('the release-branch call comes first, the switch is made only when on_branch is false, and a refused switch ends the run', () => {
  assert.equal(callsNamed()[0], 'release-branch');
  const branch = flat(step('branch'));
  assert.match(branch, /switch only when the answer's `on_branch` is false: run `git switch --no-overwrite-ignore '<branch>'` with the answer's `branch` single-quoted, since git's default writes over an ignored local file the target branch tracks, and if git refuses, print what git said and end/);
  assert.match(branch, /On `ok:false` with reason `release-version-unanswered`, a release was cut after the sprint's review and no release is open: ask once, in plain prose with no options, and end the turn on the question \(`references\/seam-ask-user\.md`, the open-ended arm\): "What version is the next release\? Type v then the number, such as v1\.2\.0\." Suggest none/);
  assert.match(branch, /make the call again with it single-quoted: ```[^`]*agile\.mjs" release-branch --version '<version>' ```/);
  assert.match(branch, /A text holding a single quote, a space or nothing, or, from this `--version` call, an answer with reason `bad-version` or `release-branch-released`, is refused: say its `detail` and ask again/);
  assert.match(branch, /On any other `ok:false`, print `detail` and `hint`, one line each, and end: that call wrote nothing/);
  assert.match(branch, /After a switch the records are the release branch's, so run the `step` call again/);
  assert.match(branch, /When its answer isn't `retrospective` for sprint N, say what the answer is and end with nothing written/);
  assert.ok(RETRO.indexOf('<step name="branch">') < RETRO.indexOf('<step name="read">'));
});

test('sprint retro is read before sprint retro-write, and the arm for written: true makes no draft and no write call', () => {
  const read = RETRO.indexOf('agile.mjs" sprint retro --id');
  const write = RETRO.indexOf('agile.mjs" sprint retro-write --id');
  assert.ok(read > 0 && read < write, 'sprint retro does not come before sprint retro-write');
  assert.equal(RETRO.split('sprint retro-write').length - 1, 1);
  const arm = flat(step('read'));
  assert.match(arm, /When the answer's `written` is true, an earlier run wrote the retrospective: print the answer's `text`, say an earlier run wrote it, make no draft and no write call, and go on to what follows the write/);
  assert.doesNotMatch(arm.slice(arm.indexOf('`written` is true')), /retro-write|agile\.mjs/);
  assert.ok(RETRO.indexOf('<step name="draft">') > RETRO.indexOf('<step name="read">') && RETRO.indexOf('<step name="draft">') < RETRO.indexOf('<step name="write">'));
});

test('the payload holds went_well, do_better and change_next, Evidence is the script\'s and never rides it, and the model opens no record itself', () => {
  const write = flat(step('write'));
  assert.match(write, /one JSON object holding `went_well`, `do_better` and `change_next`, each Change next entry an object with its `line`/);
  assert.match(write, /Evidence is the script's, worked out and stored by the write, and never rides the payload/);
  const payload = /\{"went_well".*\}/.exec(RETRO)[0];
  assert.deepEqual(Object.keys(JSON.parse(payload.replace(/<[^>]*>/g, 'x'))), ['went_well', 'do_better', 'change_next']);
  assert.match(flat(step('draft')), /The model opens no record and no run-record file itself, and prints no figure the\s+answer doesn't hold/);
  assert.match(flat(RETRO), /the model opens no record itself/);
  assert.doesNotMatch(RETRO, /\.planning\/agile\/(?!sprints\/<N>|backlog|rules\.json)/);
});

test('every agile.mjs call the file names is release-branch, step, sprint retro, sprint lessons, sprint retro-write, story show, sprint promote or the one move to closed, and the file names no phases path and no size as a time', () => {
  const named = callsNamed();
  assert.ok(named.length >= 5, 'retrospective.md names too few calls to be read');
  for (const c of named) assert.ok(['release-branch', 'step', 'sprint retro', 'sprint lessons', 'sprint retro-write', 'story show', 'sprint promote', 'sprint move'].includes(c), `not a call the retrospective may make: ${c}`);
  assert.deepEqual(RETRO.split('\n').filter((l) => l.includes('agile.mjs" sprint move')).map((l) => /--to (\S+)/.exec(l)[1]), ['closed']);
  assert.doesNotMatch(RETRO, /phases\//);
  assert.doesNotMatch(RETRO, /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i);
});

// ---- the run cases: a scratch repository whose sprint was accepted and merged, and the file's calls made in its order ----

const gitIn = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).trim();
const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
const CHANGES = [{ line: 'Cut stories smaller' }, { line: 'Run the suite before the review' }];

/**
 * Sprint `n` of stories named `names`, taken through build and review on its branch and merged onto the release branch, `.planning/agile` committed there; each story holds `commits` commits in its range.
 * With `back`, the first story was sent back, the rest landed and the records are the send-back's. The repository is left on main, as /cad-next finds it once the branches are settled.
 */
function buildSprint(w, n, names, { back = false, commits = 1 } = {}) {
  const { dir, root, git, release } = w;
  git('switch', release);
  const ids = names.map((name) => {
    const cut = ok(agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: name, acceptance: [`${name}.mjs runs`], files: [`${name}.mjs`], builds_on: [], size: 'S' })));
    ok(agileCli(dir, 'story', 'move', '--id', cut.record.id, '--to', 'ready'));
    return cut.record.id;
  });
  ok(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })));
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', `docs: plan sprint ${n}`, '--', '.planning/agile');
  const branch = ok(agileCli(dir, 'sprint', 'branch', '--id', String(n)));
  git('switch', branch.branch);
  ok(agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'building'));
  for (const id of ids) {
    const rec = ok(agileCli(dir, 'story', 'show', '--id', id)).record;
    const file = rec.files[0];
    ok(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { plan: `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n` })));
    ok(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress'));
    ok(agileCli(dir, 'story', 'range', '--id', id, '--start'));
    for (let i = 1; i <= commits; i++) {
      writeFileSync(join(root, file), `export const made = ${i};\n`);
      git('add', '--', file);
      git('commit', '-q', '-m', `feat(${n}-${id}): add ${file} ${i}`);
    }
    ok(agileCli(dir, 'story', 'range', '--id', id, '--last', 'HEAD'));
    ok(agileCli(dir, 'story', 'move', '--id', id, '--to', 'review'));
    const shown = ok(agileCli(dir, 'story', 'show', '--id', id)).record;
    ok(agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: git('rev-parse', 'HEAD'), lines: shown.acceptance.map((line) => ({ line, ruling: 'pass', showed: `${line} passed` })) })));
  }
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', `docs: build sprint ${n}`, '--', '.planning/agile');
  ok(agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'in-review'));
  ok(agileCli(dir, 'sprint', 'outcome', '--id', String(n), '--to', back ? 'sent-back' : 'accepted'));
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', `docs: review sprint ${n}`, '--', '.planning/agile');
  if (back) {
    ignoreScratch(dir);
    const start = ok(agileCli(dir, 'sprint', 'landing-start', '--id', String(n), '--back', ids[0]));
    git('switch', start.landing_branch);
    ok(agileCli(dir, 'sprint', 'landing-pick', '--id', String(n)));
    ok(agileCli(dir, 'sprint', 'landing-suite', '--id', String(n)));
    git('switch', start.release_branch);
    ok(agileCli(dir, 'sprint', 'landing-finish', '--id', String(n)));
    git('add', '--', '.planning/agile/');
    git('commit', '-q', '-m', `docs: send sprint ${n} back`, '--', '.planning/agile/');
  } else {
    git('switch', release);
    ok(agileCli(dir, 'sprint', 'merge-back', '--id', String(n)));
  }
  git('switch', 'main');
  return ids;
}

/**
 * A repository on main holding a sprint 1 of ST-1 and ST-2 that went through build and review on its branch and was merged onto the release branch, `.planning/agile` committed there.
 * With `back`, ST-1 was sent back, ST-2 landed and the records are the send-back's; the repository is left on main, as /cad-next finds it once the branches are settled.
 */
function world(t, { back = false, commitDocs = true } = {}) {
  const dir = answerSetup(join(scratch('cad-retrospective-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => gitIn(root, ...args);
  const cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...cfg, planning: { commit_docs: commitDocs } }));
  writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  ok(agileCli(dir, 'start'));
  // an item captured on main, so main tracks the agile folder as /cad-next finds it
  ok(agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name: 'seed item' })));
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', 'docs: capture an item', '--', '.planning/agile');
  const release = ok(agileCli(dir, 'release-branch'));
  const w = { dir, root, git, release: release.branch };
  buildSprint(w, 1, ['one', 'two'], { back });
  return w;
}

/** Whether `planning.commit_docs` is on, read the way the workflow reads it. */
function commitDocsOn(root) {
  const got = JSON.parse(spawnSync('node', [CONFIG, 'get', 'planning.commit_docs'], { cwd: root, encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).stdout);
  return got.values['planning.commit_docs'] !== false;
}

/** The records step's commit, as the file states it: skipped when `planning.commit_docs` is false, the rules file's path added when it exists, the old capture file's removal staged when git status shows it deleted, staged or not, and the commit made only when something is staged. */
function recordsCommit(w, n = 1) {
  if (!commitDocsOn(w.root)) return false;
  const paths = ['.planning/agile/backlog.json', `.planning/agile/sprints/${n}/retro.json`];
  if (existsSync(rulesFile(agileDir(w.dir)))) paths.push('.planning/agile/rules.json');
  const removed = /^(D | D)/.test(spawnSync('git', ['-C', w.root, 'status', '--porcelain', '--', '.planning/agile/backlog.md'], { encoding: 'utf8', env: agileEnv(w.dir) }).stdout);
  w.git('add', '--', ...paths);
  if (removed) {
    w.git('rm', '--cached', '--quiet', '--ignore-unmatch', '--', '.planning/agile/backlog.md');
    paths.push('.planning/agile/backlog.md');
  }
  const staged = spawnSync('git', ['-C', w.root, 'diff', '--cached', '--quiet', '--', ...paths], { env: agileEnv(w.dir) }).status;
  assert.ok(staged === 0 || staged === 1, `git diff --cached --quiet exited ${staged}`);
  if (staged === 1) w.git('commit', '-q', '-m', `docs: retrospective for sprint ${n}`, '--', ...paths);
  return staged === 1;
}

/** The closed record's commit, as the file states it: the sprint's sprint.json alone, skipped when `planning.commit_docs` is false, made only when something is staged. */
function closedCommit(w, n = 1) {
  if (!commitDocsOn(w.root)) return false;
  const path = `.planning/agile/sprints/${n}/sprint.json`;
  w.git('add', '--', path);
  const staged = spawnSync('git', ['-C', w.root, 'diff', '--cached', '--quiet', '--', path], { env: agileEnv(w.dir) }).status;
  assert.ok(staged === 0 || staged === 1, `git diff --cached --quiet exited ${staged}`);
  if (staged === 1) w.git('commit', '-q', '-m', `docs: close sprint ${n}`, '--', path);
  return staged === 1;
}

/**
 * One pass of retrospective.md's calls for sprint `n`, in the file's order, through the step named by `through` (`write`, `records` or `close`). `calls` collects each agile.mjs call made, so a case can see which ones a pass made.
 * The model's part is the test's: `payload` is the draft, or a function of the `sprint lessons` answer for a draft that holds confirmed matches, and `cite` picks the commit of the sprint's stories that shows a lesson, or none.
 */
function pass(w, { n = 1, through = 'write', cite = (ranges) => ranges[0].commits[0], payload = { went_well: ['The stories were small'], do_better: ['Reviews found late problems'], change_next: CHANGES } } = {}) {
  const calls = [];
  const cli = (...args) => { calls.push(args.slice(0, 2).join(' ')); return agileCli(w.dir, ...args); };
  const out = { calls };
  const rel = ok(cli('release-branch'));
  if (!rel.on_branch) {
    w.git('switch', rel.branch);
    out.step = cli('step');
    if (out.step.step !== 'retrospective' || out.step.sprint !== n) return { ...out, ended: 'step' };
  }
  const read = ok(cli('sprint', 'retro', '--id', String(n)));
  out.written = read.written;
  if (!read.written) {
    out.lessons = ok(cli('sprint', 'lessons', '--id', String(n)));
    out.draft = typeof payload === 'function' ? payload(out.lessons) : payload;
    out.made = ok(cli('sprint', 'retro-write', '--id', String(n), '--payload', payloadFile(w.dir, out.draft))).items;
  }
  if (through === 'write') return out;
  // step 4a: each lesson with a link, from the payload this pass wrote or the stored record, gets one call, and a refusal never stops the pass
  const kept = read.written ? read.record : { ...out.draft, evidence: read.evidence };
  out.promoted = [];
  for (const [i, entry] of kept.change_next.entries()) {
    if (!('repeats' in entry)) continue;
    const ranges = [];
    for (const story of kept.evidence.stories) {
      const { range } = ok(cli('story', 'show', '--id', story.id)).record;
      for (const r of range) ranges.push({ story: story.id, commits: w.git('rev-list', '--reverse', `${r.first}..${r.last}`).split('\n').filter(Boolean) });
    }
    const sha = cite(ranges);
    if (sha === null) { out.promoted.push({ position: i + 1, said: 'no commit of the sprint shows the lesson' }); continue; }
    out.promoted.push({ position: i + 1, answer: cli('sprint', 'promote', '--id', String(n), '--lesson', String(i + 1), '--commit', sha) });
  }
  out.committed = recordsCommit(w, n);
  if (through === 'records') return out;
  const closed = cli('sprint', 'move', '--id', String(n), '--to', 'closed');
  out.closed = closed;
  if (closed.ok === false) return out;
  out.closedCommitted = closedCommit(w, n);
  return out;
}

test('a pass on a sprint accepted and merged leaves HEAD on the release branch, retro.json written, and the backlog ending with the Change next items', (t) => {
  const w = world(t);
  const main = w.git('rev-parse', 'main');
  assert.equal(w.git('symbolic-ref', '--short', 'HEAD'), 'main');
  const got = pass(w);
  assert.deepEqual(got.calls, ['release-branch', 'step', 'sprint retro', 'sprint lessons', 'sprint retro-write']);
  assert.equal(w.git('symbolic-ref', '--short', 'HEAD'), w.release);
  const stored = JSON.parse(readFileSync(sprintRetroFile(agileDir(w.dir), 1), 'utf8'));
  assert.deepEqual([stored.sprint, stored.went_well, stored.do_better], [1, ['The stories were small'], ['Reviews found late problems']]);
  assert.deepEqual(stored.change_next.map((c) => c.line), CHANGES.map((c) => c.line));
  assert.equal(stored.evidence.sprint, 1);
  const backlog = ok(agileCli(w.dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.slice(-2).map((e) => e.record.name), CHANGES.map((c) => c.line));
  assert.deepEqual(got.made.map((i) => i.id), stored.change_next.map((c) => c.item));
  assert.equal(w.git('rev-parse', 'main'), main);
});

test('a pass taken as the file states it for written: true makes no write call and changes nothing under the agile folder', (t) => {
  const w = world(t);
  pass(w);
  const before = fileTree(agileDir(w.dir));
  const again = pass(w);
  assert.equal(again.written, true);
  assert.deepEqual(again.calls, ['release-branch', 'sprint retro']);
  assert.deepEqual(fileTree(agileDir(w.dir)), before);
  assert.equal(readdirSync(join(agileDir(w.dir), 'sprints', '1')).filter((f) => f === 'retro.json').length, 1);
  assert.equal(ok(agileCli(w.dir, 'backlog', 'show')).record.filter((e) => CHANGES.some((c) => c.line === e.record.name)).length, 2);
});

test('the records commit follows the write, names backlog.json and the sprint\'s retro.json, and is skipped when planning.commit_docs is false', () => {
  assert.ok(RETRO.indexOf('<step name="records">') > RETRO.indexOf('agile.mjs" sprint retro-write'));
  const records = flat(step('records'));
  assert.match(records, /Read `planning\.commit_docs`: ```[^`]*config\.mjs" get planning\.commit_docs ```/);
  assert.match(records, /Unless it is false, stage and commit the backlog and the sprint's `retro\.json`, by path, on the release branch/);
  assert.match(records, /git add -- \.planning\/agile\/backlog\.json \.planning\/agile\/sprints\/<N>\/retro\.json/);
  assert.match(records, /git commit -m "docs: retrospective for sprint <N>" -- \.planning\/agile\/backlog\.json \.planning\/agile\/sprints\/<N>\/retro\.json/);
  assert.match(records, /protected-branch guard applies \(`references\/git-guard\.md` rail 1\)/);
});

test('the commit step holds the line that takes the old capture file\'s removal in, runs the commit only when the quiet diff exits 1, and ends on a git refusal', () => {
  const records = flat(step('records'));
  assert.match(records, /When `git status --porcelain -- \.planning\/agile\/backlog\.md` prints a line that starts `D ` \(an earlier run staged the removal\) or ` D` \(not staged yet\), the write moved the old capture file: run this line, which stages the removal and does nothing when it is already staged, and add the path to the `git diff --cached --quiet` and `git commit` lines below, so its removal lands with the backlog\. Never add it to `git add`, which refuses a path gone from both the index and the tree/);
  assert.match(records, /```\s*git rm --cached --quiet --ignore-unmatch -- \.planning\/agile\/backlog\.md\s*```/);
  assert.doesNotMatch(records, /ls-files --deleted/);
  assert.match(records, /git diff --cached --quiet -- /);
  assert.match(records, /Run the commit only when the `git diff --cached --quiet` line exits 1/);
  assert.match(records, /Any other exit is git refusing, and so is a refused `git add` or `git commit`: print what git said and end/);
  assert.match(records, /The sprint is still in review here, so a stop before or during this commit is taken up by the next `\/cad-next`/);
});

test('a pass through the records commit makes the release branch\'s tip a retrospective commit holding retro.json and backlog.json, and main stays where it was', (t) => {
  const w = world(t);
  const main = w.git('rev-parse', 'main');
  const got = pass(w, { through: 'records' });
  assert.equal(got.committed, true);
  assert.equal(w.git('log', '-1', '--format=%s', w.release), 'docs: retrospective for sprint 1');
  assert.deepEqual(w.git('show', '--name-only', '--format=', w.release).split('\n').sort(), ['.planning/agile/backlog.json', '.planning/agile/sprints/1/retro.json']);
  assert.equal(w.git('rev-parse', 'main'), main);
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('a tracked old capture file the write moved has its removal in the records commit beside backlog.json', (t) => {
  const w = world(t);
  w.git('switch', w.release);
  writeFileSync(join(agileDir(w.dir), 'backlog.md'), '## Todos\n\n- [ ] an old capture\n');
  w.git('add', '--', '.planning/agile/backlog.md');
  w.git('commit', '-q', '-m', 'docs: an old capture', '--', '.planning/agile/backlog.md');
  w.git('switch', 'main');
  pass(w, { through: 'records' });
  assert.equal(w.git('log', '-1', '--format=%s', w.release), 'docs: retrospective for sprint 1');
  assert.deepEqual(w.git('show', '--name-status', '--format=', w.release).split('\n').sort(), ['D\t.planning/agile/backlog.md', 'M\t.planning/agile/backlog.json', 'A\t.planning/agile/sprints/1/retro.json'].sort());
  assert.equal(ok(agileCli(w.dir, 'backlog', 'show')).record.filter((e) => e.record.name === 'an old capture').length, 1);
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('a records commit stopped after staging the old capture file\'s removal is taken up by the next pass, which commits the removal beside backlog.json', (t) => {
  const w = world(t);
  w.git('switch', w.release);
  writeFileSync(join(agileDir(w.dir), 'backlog.md'), '## Todos\n\n- [ ] an old capture\n');
  w.git('add', '--', '.planning/agile/backlog.md');
  w.git('commit', '-q', '-m', 'docs: an old capture', '--', '.planning/agile/backlog.md');
  w.git('switch', 'main');
  pass(w);
  // the first run staged all three paths and stopped before the commit
  w.git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/retro.json', '.planning/agile/backlog.md');
  assert.match(w.git('status', '--porcelain', '--', '.planning/agile/backlog.md'), /^D /);
  assert.equal(w.git('ls-files', '--deleted', '--', '.planning/agile/backlog.md'), '');
  const resumed = pass(w, { through: 'records' });
  assert.equal(resumed.written, true);
  assert.equal(resumed.committed, true);
  assert.deepEqual(w.git('show', '--name-status', '--format=', w.release).split('\n').sort(), ['D\t.planning/agile/backlog.md', 'M\t.planning/agile/backlog.json', 'A\t.planning/agile/sprints/1/retro.json'].sort());
  assert.equal(w.git('ls-tree', '--name-only', w.release, '--', '.planning/agile/backlog.md'), '');
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('a run stopped after the write is taken up by the next one, which writes nothing again, commits the records, and leaves each Change next line in the backlog once', (t) => {
  const w = world(t);
  const first = pass(w);
  assert.deepEqual(first.calls.slice(-1), ['sprint retro-write']);
  assert.equal(agileCli(w.dir, 'step').step, 'retrospective');
  assert.notEqual(w.git('status', '--porcelain', '--', '.planning/agile'), '');
  const next = pass(w, { through: 'records' });
  assert.equal(next.written, true);
  assert.ok(!next.calls.includes('sprint retro-write'), next.calls.join());
  assert.equal(next.committed, true);
  assert.equal(w.git('log', '-1', '--format=%s', w.release), 'docs: retrospective for sprint 1');
  const lines = CHANGES.map((c) => c.line);
  assert.deepEqual(ok(agileCli(w.dir, 'backlog', 'show')).record.map((e) => e.record.name).filter((n) => lines.includes(n)), lines);
  // a third pass has nothing left to commit
  const tip = w.git('rev-parse', w.release);
  assert.equal(pass(w, { through: 'records' }).committed, false);
  assert.equal(w.git('rev-parse', w.release), tip);
});

test('with planning.commit_docs false a pass writes the retrospective and makes no commit', (t) => {
  const w = world(t, { commitDocs: false });
  const before = w.git('rev-parse', w.release);
  const got = pass(w, { through: 'records' });
  assert.equal(got.committed, false);
  assert.equal(w.git('rev-parse', w.release), before);
  assert.equal(existsSync(sprintRetroFile(agileDir(w.dir), 1)), true);
});

test('the close comes after the records commit, and across the workflows retrospective.md is the only file that holds --to closed', () => {
  assert.ok(RETRO.indexOf('--to closed') > RETRO.indexOf('git commit -m "docs: retrospective for sprint <N>"'));
  assert.ok(RETRO.indexOf('<step name="close">') > RETRO.indexOf('<step name="records">'));
  const dir = join(ROOT, 'cadence-core', 'workflows');
  const holders = readdirSync(dir).filter((f) => f.endsWith('.md') && readFileSync(join(dir, f), 'utf8').includes('--to closed'));
  assert.deepEqual(holders, ['retrospective.md']);
  assert.match(flat(step('close')), /An accepted sprint and a sent-back one close with the same call, which refuses a close before the retrospective\. It is the run's last write/);
  assert.match(flat(step('close')), /On `ok:false`, print `detail` and `hint`, one line each, and end/);
});

test('the closed-record commit follows the close, names only the sprint\'s sprint.json, and is skipped when planning.commit_docs is false', () => {
  assert.ok(RETRO.indexOf('<step name="closed-commit">') > RETRO.indexOf('--to closed'));
  const commit = flat(step('closed-commit'));
  assert.match(commit, /Unless `planning\.commit_docs` is false, as step 5 read it, stage and commit the closed sprint's record alone, by path, on the release branch/);
  assert.match(commit, /The message is `docs: close sprint <N>`, and the protected-branch guard applies \(`references\/git-guard\.md` rail 1\)/);
  assert.match(commit, /Run the commit only when the `git diff --cached --quiet` line exits 1/);
  assert.match(commit, /If git refuses, print what git said and end/);
  const paths = [...commit.matchAll(/(?:--|git add --) (\.planning\/agile\/\S+)/g)].map((m) => m[1]);
  assert.ok(paths.length >= 3 && paths.every((p) => p === '.planning/agile/sprints/<N>/sprint.json'), paths.join());
});

test('the file reads no refine.md, sprint-planning.md, build.md or review.md, and says the run ends after the report', () => {
  assert.doesNotMatch(RETRO, /refine\.md|sprint-planning\.md|build\.md|review\.md/);
  assert.doesNotMatch(RETRO, /\bRead `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows/);
  const report = flat(step('report'));
  assert.match(report, /The run ends here\. It starts no refinement and no sprint planning, and reads no other workflow file/);
  assert.ok(RETRO.indexOf('<step name="report">') > RETRO.indexOf('<step name="closed-commit">'));
  assert.doesNotMatch(RETRO, /The run ends after the (write|records commit)/);
});

/** What every end state holds: step no longer answers retrospective for the sprint, and the records are committed. */
function closedEnd(w) {
  assert.equal(ok(agileCli(w.dir, 'sprint', 'show', '--id', '1')).record.status, 'closed');
  assert.notEqual(agileCli(w.dir, 'step').step, 'retrospective');
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), '');
}

test('an accepted sprint closes after the pass: closed, two docs commits in order with the closed record alone in the last, and main where it was', (t) => {
  const w = world(t);
  const main = w.git('rev-parse', 'main');
  const base = w.git('rev-parse', w.release);
  const got = pass(w, { through: 'close' });
  assert.deepEqual([got.committed, got.closed.ok, got.closedCommitted], [true, true, true]);
  assert.deepEqual(w.git('log', '--format=%s', `${base}..${w.release}`).split('\n'), ['docs: close sprint 1', 'docs: retrospective for sprint 1']);
  assert.equal(w.git('show', '--name-only', '--format=', w.release), '.planning/agile/sprints/1/sprint.json');
  assert.equal(w.git('rev-parse', `${w.release}~2`), base);
  assert.deepEqual(w.git('show', '--name-only', '--format=', `${w.release}~1`).split('\n').sort(), ['.planning/agile/backlog.json', '.planning/agile/sprints/1/retro.json']);
  assert.equal(w.git('rev-parse', 'main'), main);
  closedEnd(w);
});

test('a sprint sent back and landed closes the same way, and step no longer answers retrospective', (t) => {
  const w = world(t, { back: true });
  assert.equal(w.git('symbolic-ref', '--short', 'HEAD'), 'main');
  const base = w.git('rev-parse', w.release);
  const got = pass(w, { through: 'close' });
  assert.equal(got.step.step, 'retrospective');
  assert.deepEqual([got.committed, got.closed.ok, got.closedCommitted], [true, true, true]);
  assert.deepEqual(w.git('log', '--format=%s', `${base}..${w.release}`).split('\n'), ['docs: close sprint 1', 'docs: retrospective for sprint 1']);
  const stored = JSON.parse(readFileSync(sprintRetroFile(agileDir(w.dir), 1), 'utf8'));
  assert.deepEqual(stored.evidence.sent_back.went_back, ['ST-1']);
  closedEnd(w);
});

test('with planning.commit_docs false a pass closes the sprint and makes no commit', (t) => {
  const w = world(t, { commitDocs: false });
  const before = w.git('rev-parse', w.release);
  const got = pass(w, { through: 'close' });
  assert.deepEqual([got.committed, got.closed.ok, got.closedCommitted], [false, true, false]);
  assert.equal(w.git('rev-parse', w.release), before);
  assert.equal(ok(agileCli(w.dir, 'sprint', 'show', '--id', '1')).record.status, 'closed');
  assert.notEqual(agileCli(w.dir, 'step').step, 'retrospective');
});

test('a run stopped between the close and its commit leaves only the closed record uncommitted, and a fresh pass has nothing left to do', (t) => {
  const w = world(t);
  pass(w, { through: 'records' });
  ok(agileCli(w.dir, 'sprint', 'move', '--id', '1', '--to', 'closed'));
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), 'M .planning/agile/sprints/1/sprint.json');
  assert.equal(closedCommit(w), true);
  assert.equal(w.git('log', '-1', '--format=%s', w.release), 'docs: close sprint 1');
  closedEnd(w);
});

// ---- the match: the earlier lessons are shown before the draft, and only a confirmed match rides the payload ----

test('sprint lessons is called before the ask and before sprint retro-write, and the file says only a match the user confirmed rides the payload as repeats', () => {
  const lessons = RETRO.indexOf('agile.mjs" sprint lessons --id');
  assert.ok(lessons > 0, 'retrospective.md names no sprint lessons call');
  assert.equal(RETRO.split('sprint lessons --id').length - 1, 1);
  assert.ok(lessons < RETRO.indexOf('Show the draft and ask once'), 'the call comes after the ask');
  assert.ok(lessons < RETRO.indexOf('agile.mjs" sprint retro-write --id'), 'the call comes after the write');
  assert.ok(lessons > RETRO.indexOf('agile.mjs" sprint retro --id'));
  const draft = flat(step('draft'));
  assert.match(draft, /On `ok:false`, print `detail` and `hint`, one line each, and end: that call wrote nothing/);
  assert.match(draft, /propose which earlier lesson it repeats, naming that lesson's `sprint` and `lesson` from the answer above, or propose none/);
  assert.match(draft, /The same ask takes the user's yes or no on each proposed match/);
  assert.match(draft, /Only a match the user confirms rides the payload/);
  assert.match(draft, /with more than three proposed matches the matches go in further calls of up to four questions each, the write question riding the last call that has room and a call of its own when none has\. Every proposed match is asked before anything is written/);
  const write = flat(step('write'));
  assert.match(write, /An entry whose match the user confirmed also holds `repeats`, the `sprint` and `lesson` of the lesson it repeats as step 3's answer gave them, and an entry with no confirmed match holds none/);
});

test('a pass with one line\'s match confirmed stores that line\'s repeats naming sprint 1\'s lesson, and the line with no match holds none', (t) => {
  const w = world(t);
  pass(w, { through: 'close' });
  buildSprint(w, 2, ['three', 'four']);
  const got = pass(w, {
    n: 2,
    payload: (lessons) => {
      const first = lessons.lessons.find((l) => l.line === CHANGES[0].line);
      assert.deepEqual([first.sprint, first.lesson], [1, 1]);
      return { went_well: ['Cut small'], do_better: [], change_next: [{ line: 'Cut stories smaller, again', repeats: { sprint: first.sprint, lesson: first.lesson } }, { line: 'Name the files first' }] };
    },
  });
  assert.deepEqual(got.calls.slice(-3), ['sprint retro', 'sprint lessons', 'sprint retro-write']);
  assert.deepEqual(got.lessons.lessons.map((l) => [l.sprint, l.lesson]), [[1, 1], [1, 2]]);
  const stored = JSON.parse(readFileSync(sprintRetroFile(agileDir(w.dir), 2), 'utf8'));
  assert.deepEqual(stored.change_next[0].repeats, { sprint: 1, lesson: 1 });
  assert.equal('repeats' in stored.change_next[1], false);
});

// ---- the promotion: a linked lesson that cites a commit of the sprint's stories becomes a standing rule ----

test('sprint promote comes after sprint retro-write and before the records commit, a lesson with no link gets no call, and a refused promotion leaves the lesson a backlog item and goes on to the close', () => {
  const promote = RETRO.indexOf('agile.mjs" sprint promote --id');
  assert.ok(promote > RETRO.indexOf('agile.mjs" sprint retro-write --id'), 'sprint promote does not come after the write');
  assert.ok(promote < RETRO.indexOf('git commit -m "docs: retrospective for sprint <N>"'), 'sprint promote does not come before the records commit');
  assert.ok(RETRO.indexOf('<step name="promote">') > RETRO.indexOf('<step name="write">') && RETRO.indexOf('<step name="promote">') < RETRO.indexOf('<step name="records">'));
  assert.equal(RETRO.split('sprint promote --id').length - 1, 1);
  const text = flat(step('promote'));
  assert.match(text, /A lesson with no link gets no call/);
  assert.match(text, /When no commit of the sprint shows the lesson, say so and make no call for it/);
  assert.match(text, /The script's test decides, and the user is not asked to confirm the diff/);
  assert.match(text, /On `ok:false`, print `detail`, say the lesson stays a backlog item, and go on: a refused promotion never stops the close/);
  assert.match(text, /The model never edits the rules file/);
  assert.match(text, /the stored `record`'s `change_next` when step 2 found it written/);
  assert.match(flat(step('read')), /Step 4a takes its links from that answer's stored `record`/);
});

test('the records commit names the rules file when it exists, and the closed-record commit does not', () => {
  const records = flat(step('records'));
  assert.match(records, /When `\.planning\/agile\/rules\.json` exists, add its path to the end of each path list below/);
  assert.doesNotMatch(flat(step('closed-commit')), /rules\.json/);
  assert.equal(RETRO.split('rules.json').length - 1, 1);
});

const draftWith = (lessonLine) => (lessons) => {
  const first = lessons.lessons.find((l) => l.line === CHANGES[0].line);
  return { went_well: ['Cut small'], do_better: [], change_next: [{ line: lessonLine, repeats: { sprint: first.sprint, lesson: first.lesson } }, { line: 'Name the files first' }] };
};
const RULE_LINE = 'Cut stories smaller, and check each one';

/** Sprint 1 closed with a retrospective, then sprint 2 of two stories, the first of two commits, accepted and merged. */
function twoSprints(t) {
  const w = world(t);
  pass(w, { through: 'close' });
  w.stories = buildSprint(w, 2, ['three', 'four'], { commits: 2 });
  return w;
}
const rulesOf = (w) => JSON.parse(readFileSync(rulesFile(agileDir(w.dir)), 'utf8')).rules;

test('a promoted lesson ends the pass as a rule in rules.json, committed with retro.json before the close, and the line with no match makes no rule', (t) => {
  const w = twoSprints(t);
  const got = pass(w, { n: 2, through: 'close', payload: draftWith(RULE_LINE) });
  assert.deepEqual(got.promoted.map((p) => [p.position, p.answer.ok, p.answer.added]), [[1, true, true]]);
  const rules = rulesOf(w);
  assert.equal(rules.length, 1);
  assert.deepEqual([rules[0].text, rules[0].sprint, rules[0].lesson, rules[0].repeats], [RULE_LINE, 2, 1, { sprint: 1, lesson: 1 }]);
  const own = w.git('rev-list', '--reverse', `${ok(agileCli(w.dir, 'story', 'show', '--id', w.stories[0])).record.range[0].first}..${ok(agileCli(w.dir, 'story', 'show', '--id', w.stories[0])).record.range[0].last}`).split('\n');
  assert.equal(rules[0].commit, own[0]);
  const order = got.calls.filter((c) => ['sprint retro-write', 'story show', 'sprint promote', 'sprint move'].includes(c));
  assert.deepEqual(order, ['sprint retro-write', 'story show', 'story show', 'sprint promote', 'sprint move']);
  assert.equal(ok(agileCli(w.dir, 'sprint', 'show', '--id', '2')).record.status, 'closed');
  assert.equal(w.git('log', '-1', '--format=%s', w.release), 'docs: close sprint 2');
  assert.equal(w.git('log', '-1', '--format=%s', `${w.release}~1`), 'docs: retrospective for sprint 2');
  assert.deepEqual(w.git('show', '--name-only', '--format=', `${w.release}~1`).split('\n').sort(), ['.planning/agile/backlog.json', '.planning/agile/rules.json', '.planning/agile/sprints/2/retro.json']);
  assert.equal(w.git('show', '--name-only', '--format=', w.release), '.planning/agile/sprints/2/sprint.json');
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('the next story reads the promoted rule in its input', (t) => {
  const w = twoSprints(t);
  pass(w, { n: 2, through: 'close', payload: draftWith(RULE_LINE) });
  const next = ok(agileCli(w.dir, 'story', 'add', '--payload', payloadFile(w.dir, { delivers: 'five', acceptance: ['five.mjs runs'], files: ['five.mjs'], builds_on: [], size: 'S' }))).record.id;
  ok(agileCli(w.dir, 'story', 'move', '--id', next, '--to', 'ready'));
  ok(agileCli(w.dir, 'sprint', 'add', '--payload', payloadFile(w.dir, { stories: [next] })));
  const out = mkdtempSync(join(tmpdir(), 'cad-retro-out-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const got = ok(agileCli(w.dir, 'story', 'brief', '--id', next, '--sprint', '3', '--role', 'story', '--out-dir', out));
  const text = readFileSync(got.path, 'utf8');
  assert.ok(text.includes('## Standing rules') && text.includes(`- ${RULE_LINE}`), text);
});

test('a cited commit outside every range is refused, no rule is written, and the pass still closes the sprint', (t) => {
  const w = twoSprints(t);
  const got = pass(w, { n: 2, through: 'close', payload: draftWith(RULE_LINE), cite: () => w.git('rev-parse', 'main') });
  assert.equal(got.promoted[0].answer.ok, false);
  assert.ok(got.promoted[0].answer.detail.length > 0);
  assert.equal(existsSync(rulesFile(agileDir(w.dir))), false);
  assert.equal(got.closed.ok, true);
  assert.equal(ok(agileCli(w.dir, 'sprint', 'show', '--id', '2')).record.status, 'closed');
  assert.deepEqual(w.git('show', '--name-only', '--format=', `${w.release}~1`).split('\n').sort(), ['.planning/agile/backlog.json', '.planning/agile/sprints/2/retro.json']);
  assert.equal(w.git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('a lesson no commit of the sprint shows gets no promote call, and the pass closes the sprint', (t) => {
  const w = twoSprints(t);
  const got = pass(w, { n: 2, through: 'close', payload: draftWith(RULE_LINE), cite: () => null });
  assert.deepEqual(got.promoted, [{ position: 1, said: 'no commit of the sprint shows the lesson' }]);
  assert.ok(!got.calls.includes('sprint promote'));
  assert.equal(existsSync(rulesFile(agileDir(w.dir))), false);
  assert.equal(got.closed.ok, true);
});

test('a pass taken up after the write promotes from the stored link and ends with the one rule', (t) => {
  const w = twoSprints(t);
  const first = pass(w, { n: 2, through: 'write', payload: draftWith(RULE_LINE) });
  assert.ok(!first.calls.includes('sprint promote'));
  assert.equal(existsSync(rulesFile(agileDir(w.dir))), false);
  const next = pass(w, { n: 2, through: 'close' });
  assert.equal(next.written, true);
  assert.ok(!next.calls.includes('sprint retro-write'), next.calls.join());
  assert.deepEqual(next.promoted.map((p) => [p.position, p.answer.ok, p.answer.added]), [[1, true, true]]);
  assert.deepEqual(rulesOf(w).map((r) => [r.text, r.sprint, r.lesson]), [[RULE_LINE, 2, 1]]);
  assert.deepEqual(w.git('show', '--name-only', '--format=', `${w.release}~1`).split('\n').sort(), ['.planning/agile/backlog.json', '.planning/agile/rules.json', '.planning/agile/sprints/2/retro.json']);
  // a promotion made again for a lesson that is already a rule adds nothing
  const again = ok(agileCli(w.dir, 'sprint', 'promote', '--id', '2', '--lesson', '1', '--commit', rulesOf(w)[0].commit));
  assert.equal(again.added, false);
  assert.equal(rulesOf(w).length, 1);
});
