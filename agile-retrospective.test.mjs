// Zero-dep tests for retrospective.md: the order of its calls, that Evidence stays the script's, and a run of its calls on a scratch repository whose sprint was accepted and merged.
// Run: node --test tests/agile-retrospective.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintRetroFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { agileCli, agileEnv, answerSetup, fileTree, payloadFile, scratch } from './planning.test.mjs';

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

test('the release-branch call comes first, the switch is made only when on_branch is false, and a refused switch ends the run', () => {
  assert.equal(callsNamed()[0], 'release-branch');
  const branch = flat(step('branch'));
  assert.match(branch, /switch only when the answer's `on_branch` is false: run `git switch '<branch>'` with the answer's `branch` single-quoted, and if git refuses, print what git said and end/);
  assert.match(branch, /On `ok:false`, print `detail` and `hint`, one line each, and end, having asked and written nothing/);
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
  assert.doesNotMatch(RETRO, /\.planning\/agile\/(?!sprints\/<N>|backlog)/);
});

test('every agile.mjs call the file names is release-branch, step, sprint retro or sprint retro-write, and the file names no phases path and no size as a time', () => {
  const named = callsNamed();
  assert.ok(named.length >= 4, 'retrospective.md names too few calls to be read');
  for (const c of named) assert.ok(['release-branch', 'step', 'sprint retro', 'sprint retro-write'].includes(c), `not a call the retrospective may make: ${c}`);
  assert.doesNotMatch(RETRO, /phases\//);
  assert.doesNotMatch(RETRO, /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i);
});

// ---- the run cases: a scratch repository whose sprint was accepted and merged, and the file's calls made in its order ----

const gitIn = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).trim();
const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
const CHANGES = [{ line: 'Cut stories smaller' }, { line: 'Run the suite before the review' }];

/**
 * A repository on main holding a sprint 1 of ST-1 and ST-2 that went through build and review on its branch and was merged onto the release branch, `.planning/agile` committed there.
 * With `back`, ST-1 was sent back, ST-2 landed and the records are the send-back's; the repository is left on the release branch, as review.md ends it.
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
  git('switch', release.branch);
  for (const name of ['one', 'two']) {
    const cut = ok(agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: name, acceptance: [`${name}.mjs runs`], files: [`${name}.mjs`], builds_on: [], size: 'S' })));
    ok(agileCli(dir, 'story', 'move', '--id', cut.record.id, '--to', 'ready'));
  }
  ok(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] })));
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile');
  const branch = ok(agileCli(dir, 'sprint', 'branch', '--id', '1'));
  git('switch', branch.branch);
  ok(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building'));
  for (const id of ['ST-1', 'ST-2']) {
    const rec = ok(agileCli(dir, 'story', 'show', '--id', id)).record;
    const file = rec.files[0];
    ok(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { plan: `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n` })));
    ok(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress'));
    ok(agileCli(dir, 'story', 'range', '--id', id, '--start'));
    writeFileSync(join(root, file), 'export const made = true;\n');
    git('add', '--', file);
    git('commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    ok(agileCli(dir, 'story', 'range', '--id', id, '--last', 'HEAD'));
    ok(agileCli(dir, 'story', 'move', '--id', id, '--to', 'review'));
    const shown = ok(agileCli(dir, 'story', 'show', '--id', id)).record;
    ok(agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: git('rev-parse', 'HEAD'), lines: shown.acceptance.map((line) => ({ line, ruling: 'pass', showed: `${line} passed` })) })));
  }
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', 'docs: build sprint 1', '--', '.planning/agile');
  ok(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review'));
  ok(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', back ? 'sent-back' : 'accepted'));
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile');
  if (back) {
    const start = ok(agileCli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1'));
    git('switch', start.landing_branch);
    ok(agileCli(dir, 'sprint', 'landing-pick', '--id', '1'));
    ok(agileCli(dir, 'sprint', 'landing-suite', '--id', '1'));
    git('switch', start.release_branch);
    ok(agileCli(dir, 'sprint', 'landing-finish', '--id', '1'));
    git('add', '--', '.planning/agile/');
    git('commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');
  } else {
    git('switch', release.branch);
    ok(agileCli(dir, 'sprint', 'merge-back', '--id', '1'));
  }
  // the run starts with HEAD on main, as /cad-next finds it once the branches are settled
  git('switch', 'main');
  return { dir, root, git, release: release.branch };
}

/** Whether `planning.commit_docs` is on, read the way the workflow reads it. */
function commitDocsOn(root) {
  const got = JSON.parse(spawnSync('node', [CONFIG, 'get', 'planning.commit_docs'], { cwd: root, encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).stdout);
  return got.values['planning.commit_docs'] !== false;
}

/** The records step's commit, as the file states it: skipped when `planning.commit_docs` is false, the old capture file's removal added when git lists it deleted, and made only when something is staged. */
function recordsCommit(w) {
  if (!commitDocsOn(w.root)) return false;
  const paths = ['.planning/agile/backlog.json', '.planning/agile/sprints/1/retro.json'];
  if (w.git('ls-files', '--deleted', '--', '.planning/agile/backlog.md') === '.planning/agile/backlog.md') paths.push('.planning/agile/backlog.md');
  w.git('add', '--', ...paths);
  const staged = spawnSync('git', ['-C', w.root, 'diff', '--cached', '--quiet', '--', ...paths], { env: agileEnv(w.dir) }).status;
  assert.ok(staged === 0 || staged === 1, `git diff --cached --quiet exited ${staged}`);
  if (staged === 1) w.git('commit', '-q', '-m', 'docs: retrospective for sprint 1', '--', ...paths);
  return staged === 1;
}

/**
 * One pass of retrospective.md's calls, in the file's order, through the step named by `through` (`write` or `records`). `calls` collects each agile.mjs call made, so a case can see which ones a pass made.
 * The model's part, the draft, is the test's `payload`.
 */
function pass(w, { through = 'write', payload = { went_well: ['The stories were small'], do_better: ['Reviews found late problems'], change_next: CHANGES } } = {}) {
  const calls = [];
  const cli = (...args) => { calls.push(args.slice(0, 2).join(' ')); return agileCli(w.dir, ...args); };
  const out = { calls };
  const rel = ok(cli('release-branch'));
  if (!rel.on_branch) {
    w.git('switch', rel.branch);
    out.step = cli('step');
    if (out.step.step !== 'retrospective' || out.step.sprint !== 1) return { ...out, ended: 'step' };
  }
  const read = ok(cli('sprint', 'retro', '--id', '1'));
  out.written = read.written;
  if (!read.written) out.made = ok(cli('sprint', 'retro-write', '--id', '1', '--payload', payloadFile(w.dir, payload))).items;
  if (through === 'write') return out;
  out.committed = recordsCommit(w);
  return out;
}

test('a pass on a sprint accepted and merged leaves HEAD on the release branch, retro.json written, and the backlog ending with the Change next items', (t) => {
  const w = world(t);
  const main = w.git('rev-parse', 'main');
  assert.equal(w.git('symbolic-ref', '--short', 'HEAD'), 'main');
  const got = pass(w);
  assert.deepEqual(got.calls, ['release-branch', 'step', 'sprint retro', 'sprint retro-write']);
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
  assert.match(records, /When `git ls-files --deleted -- \.planning\/agile\/backlog\.md` prints that path, the write moved the old capture file: add it to all three commands, so its removal lands with the backlog/);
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
