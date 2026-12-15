import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { AGILE_BIN, agileCli, agileEnv, payloadFile, scratch, startedAgile } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = join(ROOT, 'cadence-core', 'workflows');
const REVIEW = readFileSync(join(WORKFLOWS, 'review.md'), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REVIEW);
  assert.ok(m, `review.md has no step ${name}`);
  return m[1];
};
const LAND = readFileSync(join(WORKFLOWS, 'review-landing.md'), 'utf8');
const FIX = readFileSync(join(WORKFLOWS, 'review-fix.md'), 'utf8');
const reference = name => readFileSync(join(WORKFLOWS, '..', 'references', name + '.md'), 'utf8');
const release = reference('release-branch');

function order(text, ...parts) {
  let start = 0;
  for (const part of parts) {
    const index = text.indexOf(part, start);
    assert.ok(index >= 0, `Missing or out of order: ${part}`);
    start = index + part.length;
  }
}

const calls = text => [...text.matchAll(/agile\.mjs" (.+)/g)].map(m => m[1]);

test('review checks standing and the current branch before moving a building sprint once', () => {
  assert.deepEqual(calls(REVIEW), [
    'sprint standing --id <N>', 'sprint show --id <N>', 'sprint move --id <N> --to in-review',
    'sprint review --id <N>', 'sprint outcome --id <N> --to accepted',
    'sprint merge-back --id <N>', 'sprint catch-up --id <N>',
  ]);
  assert.match(flat(REVIEW), /ok:false[^.]*detail[^.]*hint[^.]*end/);
  order(flat(step('open')), 'record.branch', 'empty', 'end', 'git branch --show-current',
    'end if git refuses', 'again', '`building`', '--to in-review', '`in-review`');
  assert.doesNotMatch(REVIEW + LAND + FIX, /phases\/|\b(?:hours?|hrs?|days?|weeks?|minutes?)\b/i);
});

test('branch switches preserve ignored files, including during recovery', () => {
  for (const text of [REVIEW, LAND, FIX, release]) {
    assert.doesNotMatch(text, /git switch\s+(?!--no-overwrite-ignore\b)\S/);
  }
  order(flat(release), 'agile.mjs" release-branch', 'on_branch', 'false', "git switch --no-overwrite-ignore '<branch>'", 'refuses', 'end');
});

test('standing resumes an accepted merge without repeating the decision', () => {
  const standing = flat(step('standing'));
  order(standing, 'no-outcome', 'accepted-not-merged', "Don't show", 'ask again',
    'git rev-parse -q --verify MERGE_HEAD', 'git diff --name-only --diff-filter=U', 'end',
    'switch', 'accepted step', 'commit', 'sent-back-not-landed', 'review-landing.md', 'next', 'finished', 'end');
  assert.equal(calls(step('standing')).length, 1);
  assert.doesNotMatch(standing, /git commit|--abort/);
});

test('the sprint diff runs before showing the sprint, including on restart', () => {
  order(REVIEW, '--to in-review', '<step name="sprint-diff">', 'sprint review --id <N>', '<step name="show">', '<step name="ask">');
  assert.match(step('sprint-diff'), /Every run[^.]*picked up again/);
  assert.match(step('show'), /sprint review` call again/);
  assert.match(REVIEW, /open no record/);
});

test('a changed diff setting cannot skip a committed story reviewed only in another sprint', () => {
  order(flat(step('sprint-diff')), 'get review.triggers.diff.when review.triggers.diff.gate planning.commit_docs',
    'gate `off`, no', '`phase_end`, yes', '`blocking`', '`adjudicated`', 'made commits', 'no `diff`',
    'fires', 'agile/sprints/<N>/sprint.json');
});

test('each sprint diff uses its own repository and sprint scope', () => {
  const diff = flat(step('sprint-diff'));
  assert.match(diff, /git merge-base '<the release's branch>' '<the sprint's branch>'[^.]*sprint's tip/);
  order(diff, 'release-branch.md', "don't switch", 'ranges', '--repo <dir>', '`first`', '`last`', 'git rev-parse --short=16', 'review-triggers.md');
  assert.doesNotMatch(diff, /--story|--phase/);
  assert.match(reference('review-triggers'), /^\| a sprint \| `--sprint <sprint file>` \| the same \|$/m);
});

test('an unfinished review resumes at the gate and leaves open findings unsettled', () => {
  const diff = flat(step('sprint-diff'));
  order(diff, 'sprint.json.records/', 'ADJUDICATION-diff-<base>-<head>.json', 'settled',
    'REVIEW-diff-<base>-<head>.md', 'at the gate', 'neither', 'fire `diff`',
    'nothing is fixed', '`blocker`', '`high`', 'open', 'no record', 'no receipt');
  assert.match(flat(step('show')), /advisory[^.]*don't call them open or fixed[^]*leave out[^.]*`replaced`/i);
});

test('unfinished stories and open findings block acceptance, an unreadable ruling stops the run', () => {
  const ask = flat(step('ask'));
  order(ask, 'not_done', '`blocker`', '`high`', '`open`', 'picked to fix',
    'unreadable', 'blocking', 'adjudicated', 'end', 'not-right', 'Otherwise ask', 'Accepted', "Something isn't right");
  assert.equal(ask.match(/- header:/g).length, 1);
  assert.doesNotMatch(REVIEW + LAND + FIX, /\(recommended\)/);
});

test('the user chooses send-back or fix after describing the problem', () => {
  order(flat(step('not-right')), 'open question', 'end the turn', 'Then ask', 'Send it back', 'Fix it inside',
    'held', 'story unhold --id <story>', 'review-landing.md', 'review-fix.md');
});

test('acceptance commits changed records on the sprint branch before merging into the release', () => {
  const paths = '.planning/agile/sprints/<N>/ .planning/agile/stories/';
  order(step('accepted'), '--to accepted', 'planning.commit_docs` is false', 'protected-branch guard',
    'nothing changed', 'git add -- ' + paths, 'git commit -m "docs: review sprint <N>" -- ' + paths,
    'release-branch.md', 'sprint merge-back');
  assert.doesNotMatch(REVIEW + LAND + FIX, /git branch -[dD]|git merge(?!-base)|git reset/);
  assert.doesNotMatch(step('accepted'), /- header:|ask-user/);
});

test('a merge collision is settled on the sprint branch before retrying merge-back', () => {
  order(flat(step('accepted')), 'collision', '`files`', 'sprint\'s branch', 'Switch', 'sprint catch-up',
    'open: true', 'settle', 'stage', 'commit', 'not to touch the backlog', '/cad-next',
    'merged: true', 'merge-back', 'records-collision', 'detail', 'hint', 'abort nothing', '/cad-next');
});

test('across the workflow files, review.md is the only one that holds --to in-review', () => {
  const holders = readdirSync(WORKFLOWS).filter((f) => f.endsWith('.md') && readFileSync(join(WORKFLOWS, f), 'utf8').includes('--to in-review'));
  assert.deepEqual(holders, ['review.md']);
});

/** The calls review.md makes, in its order, for a sprint whose branch is the one HEAD is on: the status read, the move when it is building, and the read. */
function pass(dir, n) {
  const shown = agileCli(dir, 'sprint', 'show', '--id', String(n));
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(execFileSync('git', ['-C', dirname(dir), 'branch', '--show-current'], { encoding: 'utf8' }).trim(), shown.record.branch);
  let moved = null;
  if (shown.record.status === 'building') {
    moved = agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'in-review');
    assert.equal(moved.ok, true, JSON.stringify(moved));
  }
  return { moved, review: agileCli(dir, 'sprint', 'review', '--id', String(n)) };
}

test('a first pass moves a building sprint to in-review with no outcome and shows its stories and lines, and a second pass makes no move and shows the same', (t) => {
  const dir = startedAgile('cad-review-run-', t);
  const root = dirname(dir);
  execFileSync('git', ['init', '-q', '-b', 'work', root]);
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'one', acceptance: ['one works'], files: ['one.mjs'], builds_on: [], epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] })).ok, true);
  const file = sprintFile(agileDir(dir), 1);
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), branch: 'work' }, null, 2)}\n`);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  for (const to of ['in-progress', 'review']) assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', to).ok, true);
  const { acceptance, range } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  const result = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) }));
  assert.equal(result.ok, true, JSON.stringify(result));

  const first = pass(dir, 1);
  assert.deepEqual([first.moved.before, first.moved.after], ['building', 'in-review']);
  assert.deepEqual([first.review.ok, first.review.status, first.review.review], [true, 'in-review', '']);
  assert.deepEqual(first.review.stories.map((s) => [s.id, s.status, s.acceptance.lines]), [['ST-1', 'done', [{ line: 'one works', ruling: 'pass', showed: 'ran it' }]]]);

  const second = pass(dir, 1);
  assert.equal(second.moved, null);
  assert.deepEqual(second.review, first.review);
});

const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
const configGet = (root, key) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'config.mjs'), 'get', key], { cwd: root, encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).stdout).values[key];

// A change on the release branch before building lets the two branches collide.
function inReview(t, { tracked, release = () => {} }) {
  const dir = startedAgile('cad-accept-', t);
  const root = dirname(dir);
  const save = (msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'f1.txt'), 'one\nbase\nthree\n');
  save('root');
  if (!tracked) {
    const file = join(dir, 'config.json');
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  }
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(root, 'switch', '-q', 'release/v5.0');
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'one', acceptance: ['one works'], files: ['one.mjs'], builds_on: [], epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1'] })).ok, true);
  if (tracked) { git(root, 'add', '--', '.planning'); git(root, 'commit', '-q', '-m', 'docs: plan sprint 1'); }
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  release(root, save);
  git(root, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  for (const to of ['in-progress', 'review']) assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', to).ok, true);
  writeFileSync(join(root, 'one.mjs'), 'export const one = 1;\n');
  save('feat: one');
  const { acceptance } = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  const ruled = agileCli(dir, 'story', 'result', '--id', 'ST-1', '--payload', payloadFile(dir, { built: '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) }));
  assert.equal(ruled.ok, true, JSON.stringify(ruled));
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
  return { dir, root };
}

function accept({ dir, root }) {
  const outcome = agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted');
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (configGet(root, 'planning.commit_docs') !== false) {
    const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
    git(root, 'add', '--', ...paths);
    // exit 1 is something staged; exit 0 is an outcome an earlier run already committed, so no commit is made
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', ...paths);
  }
  const found = agileCli(dir, 'release-branch');
  assert.equal(found.ok, true, JSON.stringify(found));
  git(root, 'switch', found.branch);
  return agileCli(dir, 'sprint', 'merge-back', '--id', '1');
}

test('records not tracked: the release branch holds the story\'s commit after merge-back, which answered merged', (t) => {
  const w = inReview(t, { tracked: false });
  assert.equal(configGet(w.root, 'planning.commit_docs'), false);
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged, got.release_branch], [true, true, 'release/v5.0'], JSON.stringify(got));
  assert.equal(git(w.root, 'branch', '--show-current'), 'release/v5.0');
  assert.equal(git(w.root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
  assert.equal(git(w.root, 'rev-parse', 'release/v5.0'), got.commit);
});

test('records tracked: the release branch holds the story\'s commit, its copy of the sprint\'s record reads in-review and accepted, and the next step is the retrospective', (t) => {
  const w = inReview(t, { tracked: true });
  assert.notEqual(configGet(w.root, 'planning.commit_docs'), false);
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(w.root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
  const mine = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  assert.deepEqual([mine.status, mine.review], ['in-review', 'accepted']);
  assert.deepEqual(JSON.parse(git(w.root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json')), mine);
  const next = agileCli(w.dir, 'step');
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.step, 'retrospective', JSON.stringify(next));
});

test('a second run of the accept arm, with the outcome already committed, reaches merge-back and merges', (t) => {
  const w = inReview(t, { tracked: true });
  assert.equal(agileCli(w.dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  git(w.root, 'add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git(w.root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const got = accept(w);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(w.root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
});

test('a collision answers collision with that file and the release branch does not move', (t) => {
  const w = inReview(t, { tracked: true, release: (r, save) => { writeFileSync(join(r, 'f1.txt'), 'one\nrelease\nthree\n'); save('release edit'); } });
  writeFileSync(join(w.root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(w.root, 'add', '--', 'f1.txt');
  git(w.root, 'commit', '-q', '-m', 'sprint edit');
  const before = git(w.root, 'rev-parse', 'release/v5.0');
  const got = accept(w);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'collision', ['f1.txt']], JSON.stringify(got));
  assert.equal(git(w.root, 'rev-parse', 'release/v5.0'), before);
});

/** A project on its sprint branch `cadence/sprint-1`, two story commits past the release branch, records not tracked. */
function twoCommits(t) {
  const dir = startedAgile('cad-sprint-diff-', t);
  const root = dirname(dir);
  const save = (msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'f1.txt'), 'one\nbase\nthree\n');
  save('root');
  const file = join(dir, 'config.json');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(root, 'switch', '-q', 'release/v5.0');
  for (let n = 0; n < 2; n += 1) {
    assert.equal(agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `s${n}`, acceptance: ['works'], files: [`s${n}.mjs`], builds_on: [], epic: '', size: 'S' })).ok, true);
    assert.equal(agileCli(dir, 'story', 'move', '--id', `ST-${n + 1}`, '--to', 'ready').ok, true);
  }
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  const madeAt = git(root, 'rev-parse', 'release/v5.0');
  // the release branch moves on after the sprint's branch was made, so a base read off the release tip would be wrong
  writeFileSync(join(root, 'f1.txt'), 'one\nrelease\nthree\n');
  save('release edit');
  git(root, 'switch', '-q', 'cadence/sprint-1');
  for (let n = 0; n < 2; n += 1) { writeFileSync(join(root, `s${n}.mjs`), `export const s = ${n};\n`); save(`feat: story ${n}`); }
  return { dir, root, madeAt };
}
const PLANNING = join(ROOT, 'cadence-core', 'bin', 'planning.mjs');
const planningCall = (w, ...args) => JSON.parse(spawnSync('node', [PLANNING, ...args], { cwd: w.root, encoding: 'utf8', env: agileEnv(w.dir) }).stdout);
const SPRINT_FILE = '.planning/agile/sprints/1/sprint.json';
const SPRINT_HOME = 'sprints/1/sprint.json.records';

/** The step's two git lines, run as it states them, with the release branch's name from its call. */
function rangeOf(w) {
  const release = agileCli(w.dir, 'release-branch').branch;
  const base = git(w.root, 'merge-base', release, 'cadence/sprint-1');
  const head = git(w.root, 'rev-parse', 'cadence/sprint-1');
  const short = (ref) => git(w.root, 'rev-parse', '--short=16', ref);
  return { base, head, name: `${short(base)}-${short(head)}` };
}

test("the merge-base the step's git line prints is the commit the sprint's branch was made at, and an adjudication over it and the tip lands in the sprint's folder and is listed under the sprint", (t) => {
  const w = twoCommits(t);
  const r = rangeOf(w);
  assert.equal(r.base, w.madeAt);
  assert.notEqual(r.base, git(w.root, 'rev-parse', 'release/v5.0'));
  assert.equal(git(w.root, 'rev-list', '--count', `${r.base}..${r.head}`), '2');
  const home = join(w.dir, 'agile', SPRINT_HOME);
  const file = `ADJUDICATION-diff-${r.name}.json`;
  assert.equal(existsSync(join(home, file)), false);
  const body = { voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings: [{ file: 's0.mjs', line: 1, severity: 'medium', claim: 'a claim', failure_scenario: 'a scenario' }] },
    rulings: [{ finding: 0, claim: 'a claim', failure_scenario: 'a scenario', ruling: 'survived' }] }] };
  const got = planningCall(w, 'adjudication', '--sprint', SPRINT_FILE, '--trigger', 'diff', '--discriminator', r.name, '--base', r.base, '--head', r.head, '--payload', payloadFile(w.dir, body));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record, `agile/${SPRINT_HOME}/${file}`);
  assert.equal(existsSync(join(home, file)), true);
  const shown = agileCli(w.dir, 'sprint', 'review', '--id', '1');
  assert.deepEqual(shown.sprint_fires.map((f) => [f.trigger, f.discriminator, f.findings.map((x) => x.mark)]), [['diff', r.name, ['survived']]]);
  assert.deepEqual(shown.stories.map((s) => s.fires), [[], []]);
});

test('the current sprint range wins over a later-written older review and keeps open findings visible', (t) => {
  const w = twoCommits(t);
  const r = rangeOf(w);
  const home = join(w.dir, 'agile', SPRINT_HOME);
  mkdirSync(home, { recursive: true });
  const finding = { file: 's1.mjs', line: 1, severity: 'high', claim: 'the story breaks', failure_scenario: 'a reader sees 1' };
  const first = git(w.root, 'rev-parse', '--short=16', 'cadence/sprint-1~1');
  const old = `${r.name.split('-')[0]}-${first}`;
  const otherBase = `${first}-${r.name.split('-')[1]}`;
  for (const name of [r.name, old, otherBase]) writeFileSync(join(home, `REVIEW-diff-${name}.md`), JSON.stringify({ findings: [finding] }));
  const shown = agileCli(w.dir, 'sprint', 'review', '--id', '1');
  assert.deepEqual(shown.unreadable, []);
  assert.deepEqual(shown.stories.map((s) => s.fires), [[], []]);
  const byRange = Object.fromEntries(shown.sprint_fires.map((f) => [f.discriminator, f]));
  assert.equal(byRange[otherBase].replaced, true);
  assert.equal(byRange[old].replaced, true);
  assert.equal(byRange[old].findings[0].mark, 'replaced');
  assert.deepEqual(byRange[r.name].findings.map((f) => [f.file, f.claim, f.mark]), [['s1.mjs', finding.claim, 'open']]);
});

test('an advisory sprint review counts raised findings and an adjudication of that range supplies the ruling once', (t) => {
  const w = twoCommits(t);
  const { base, head, name } = rangeOf(w);
  const finding = { file: 's0.mjs', line: 1, severity: 'high', claim: 'the story breaks', failure_scenario: 'a reader sees 0' };
  const home = join(w.dir, 'agile', SPRINT_HOME);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, `REVIEW-diff-${name}.md`), JSON.stringify({ gate: 'advisory', findings: [finding] }));
  const marks = () => agileCli(w.dir, 'sprint', 'review', '--id', '1').sprint_fires.map((f) => [f.raised, f.findings[0].mark, f.findings[0].fix_commit]);
  assert.deepEqual(marks(), [[1, 'raised', '']]);
  const body = { voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings: [finding] },
    rulings: [{ finding: 0, claim: finding.claim, failure_scenario: finding.failure_scenario, ruling: 'survived', fix_commit: head }] }] };
  const ruled = planningCall(w, 'adjudication', '--sprint', SPRINT_FILE, '--trigger', 'diff', '--discriminator', name, '--base', base, '--head', head, '--payload', payloadFile(w.dir, body));
  assert.equal(ruled.ok, true, JSON.stringify(ruled));
  assert.deepEqual(marks(), [[1, 'fixed', head]]);
});

test('send-back records the answer before replay, testing and merging in order', () => {
  assert.deepEqual(calls(LAND), [
    'sprint outcome --id <N> --to sent-back', 'sprint landing-start --id <N> --back <story IDs, comma separated>',
    'sprint landing-pick --id <N>', 'sprint landing-pick --id <N> --settled', 'sprint landing-suite --id <N>',
    'sprint landing-finish --id <N>', 'sprint landing-drop --id <N>',
  ]);
  order(flat(LAND), 'open question', 'not_done', 'held', 'goes back', 'ask again', '--to sent-back',
    'git commit -m "docs: review sprint <N>" -- .planning/agile/sprints/<N>/ .planning/agile/stories/',
    'protected-branch guard', 'planning.commit_docs` is false', 'nothing changed', 'landing-start --id', '`open-finding`',
    'ask', 'Send {stories} back', 'Let it stand', 'Stop', 'review-record.md', 'commit',
    'nothing_to_land: true', 'go to **The merge**', "git switch --no-overwrite-ignore '<landing_branch>'",
    'landing-pick --id', 'landing-suite --id', 'release-branch.md', 'landing-finish --id',
    'planning.commit_docs` is false', 'protected-branch guard', 'git commit -m "docs: send sprint <N> back" -- .planning/agile/');
});

test('a restarted landing resumes the recorded step without repeating the outcome', () => {
  const table = LAND.split('## Which stories')[0];
  assert.match(table, /suite-failed.*suite-killed.*The tests didn't pass/);
  for (const [key, heading] of Object.entries({
    'landing-start': 'Choosing again', 'landing-pick': 'The copies', 'landing-pick-settled': 'Settled by hand',
    'landing-suite': 'The tests', 'landing-finish': 'The merge', 'records-commit': 'The records',
  })) {
    assert.ok(table.includes(`| \`${key}\` | **${heading}**`), key);
    assert.ok(LAND.includes('## ' + heading), heading);
  }
  order(flat(LAND), 'Skip the first call', '`sent-back` already', 'sprint outcome', '## Choosing again',
    "sprint's branch", 'sprint-diff', 'show the sprint', '"Not right"', 'Which stories', 'review-fix.md');
});

test('both outcomes report renumbered items and commits left in nested repositories', () => {
  for (const text of [step('accepted'), LAND]) {
    assert.match(text, /renumbered[^]*BL-<old>[^]*BL-<new>/);
    assert.match(text, /stay on the\s+branch/);
    assert.match(text, /retrospective/);
  }
  assert.match(LAND, /`not_moved`/);
});

const callWith = (dir, env, ...args) => JSON.parse(spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: { ...agileEnv(dir), ...env } }).stdout);
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

// ST-2 depends on ST-1, so returning ST-1 can leave only ST-3 to land when ST-4 is held.
function sprintInReview(t, { tracked, clash = false, held = true, independent = false }) {
  const dir = startedAgile('cad-sendback-', t);
  const root = dirname(dir);
  const side = scratch('cad-sendback-side-', t);
  let seq = 0;
  const payload = (body) => { const f = join(side, `p-${seq++}.json`); writeFileSync(f, JSON.stringify(body)); return f; };
  const must = (answer) => { assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  const save = (msg) => { git(root, 'add', '-A', '--', '.', ':(exclude).planning'); git(root, 'commit', '-q', '-m', msg); return git(root, 'rev-parse', 'HEAD'); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'base.txt'), 'base\n');
  save('root');
  if (!tracked) {
    const file = join(dir, 'config.json');
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), planning: { commit_docs: false } }, null, 2)}\n`);
  }
  must(agileCli(dir, 'release-branch'));
  git(root, 'switch', '-q', 'release/v5.0');
  const ids = held ? [1, 2, 3, 4] : [1, 2, 3];
  for (const n of ids) {
    must(agileCli(dir, 'story', 'add', '--payload', payload({ delivers: `s${n}`, acceptance: ['works'], files: [`s${n}.mjs`], builds_on: n === 2 && !independent ? ['ST-1'] : [], epic: '', size: 'S' })));
    must(agileCli(dir, 'story', 'move', '--id', `ST-${n}`, '--to', 'ready'));
  }
  must(agileCli(dir, 'sprint', 'add', '--payload', payload({ stories: ids.map((n) => `ST-${n}`) })));
  if (tracked) { git(root, 'add', '--', '.planning'); git(root, 'commit', '-q', '-m', 'docs: plan sprint 1'); }
  must(agileCli(dir, 'sprint', 'branch', '--id', '1'));
  if (clash) { writeFileSync(join(root, 's3.mjs'), 'export const s = 99;\n'); save('release edit'); }
  git(root, 'switch', '-q', 'cadence/sprint-1');
  must(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building'));
  for (const n of [1, 3, 2]) {
    const id = `ST-${n}`;
    const first = git(root, 'rev-parse', 'HEAD');
    for (const to of ['in-progress', 'review']) must(agileCli(dir, 'story', 'move', '--id', id, '--to', to));
    writeFileSync(join(root, `s${n}.mjs`), `export const s = ${n};\n`);
    const last = save(`feat: story ${n}`);
    const { acceptance } = agileCli(dir, 'story', 'show', '--id', id).record;
    must(agileCli(dir, 'story', 'result', '--id', id, '--payload', payload({ built: '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) })));
    const file = join(dir, 'agile', 'stories', `${id}.json`);
    writeFileSync(file, `${JSON.stringify({ ...readJson(file), range: [{ first, last }] }, null, 2)}\n`);
  }
  if (held) must(agileCli(dir, 'story', 'hold', '--id', 'ST-4', '--why', 'the build found it too big'));
  const item = must(agileCli(dir, 'backlog', 'add', '--payload', payload({ name: 'an idea from the sprint' }))).record;
  if (tracked) { git(root, 'add', '--', '.planning/agile/backlog.json'); git(root, 'commit', '-q', '-m', 'docs: capture an idea'); }
  must(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review'));
  const global = join(side, 'global.json');
  writeFileSync(global, JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  return { dir, root, side, item, env: { CADENCE_GLOBAL_CONFIG: global, CADENCE_TEST_SEAM: '1' } };
}

/** The send-back step's calls and git lines in the file's order. The answers, stopped at the first refusal. `settle` is what the collision step's agent does, between the pick and the settled pick. */
function sendBack(w, back, settle, { commitRecords = true } = {}) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const out = {};
  const stop = (name, answer) => { out[name] = answer; assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`); return answer; };
  stop('outcome', call('sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  const commitDocs = configGet(root, 'planning.commit_docs') !== false;
  // exit 1 is something staged; exit 0 is a commit an earlier run made
  const commit = (message, ...paths) => {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', message, '--', ...paths);
  };
  if (commitDocs) commit('docs: review sprint 1', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const started = stop('start', call('sprint', 'landing-start', '--id', '1', '--back', back));
  if (!started.nothing_to_land) {
    git(root, 'switch', started.landing_branch);
    let picked = call('sprint', 'landing-pick', '--id', '1');
    if (settle && picked.reason === 'collision') {
      out.collision = picked;
      settle(started);
      picked = call('sprint', 'landing-pick', '--id', '1', '--settled');
    }
    stop('pick', picked);
    stop('suite', call('sprint', 'landing-suite', '--id', '1'));
  }
  git(root, 'switch', started.release_branch);
  stop('finish', call('sprint', 'landing-finish', '--id', '1'));
  if (commitDocs && commitRecords) commit('docs: send sprint 1 back', '.planning/agile/');
  return out;
}

/** What the landing leaves on the release branch, read the same for a project that tracks its records and one that doesn't. */
function landed(w) {
  const { dir, root } = w;
  const order = readJson(join(dir, 'agile', 'backlog.json')).order;
  const story = (n) => readJson(join(dir, 'agile', 'stories', `ST-${n}.json`));
  return {
    files: git(root, 'ls-tree', '-r', '--name-only', 'release/v5.0').split('\n').filter((f) => /^s\d\.mjs$/.test(f)),
    subjects: git(root, 'log', '--format=%s', 'release/v5.0').split('\n').filter((m) => m.startsWith('feat:')),
    order, statuses: [1, 2, 3, 4].map((n) => story(n).status), held: story(4).held,
    branches: git(root, 'branch', '--list', 'cadence/sprint-1'),
  };
}

for (const tracked of [true, false]) {
  test(`records ${tracked ? '' : 'not '}tracked: sending back ST-1, with ST-4 in --back because it isn't done, lands ST-3 alone and returns ST-1, ST-2 and ST-4 to the top of the backlog as ready`, (t) => {
    const w = sprintInReview(t, { tracked });
    assert.equal(configGet(w.root, 'planning.commit_docs') === false, !tracked);
    const got = sendBack(w, 'ST-1,ST-4');
    assert.deepEqual(got.start.going_back, ['ST-1', 'ST-2', 'ST-4']);
    assert.deepEqual(got.start.accepted.map((a) => a.story), ['ST-3']);
    assert.deepEqual([got.finish.merged, got.finish.sprint_branch_deleted], [true, true]);
    assert.equal(git(w.root, 'branch', '--show-current'), 'release/v5.0');
    const now = landed(w);
    assert.deepEqual(now.files, ['s3.mjs']);
    assert.deepEqual(now.subjects, ['feat: story 3']);
    assert.deepEqual([...now.order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
    assert.equal(now.order.includes(w.item.id), true);
    assert.deepEqual(now.statuses, ['ready', 'ready', 'done', 'ready']);
    assert.equal(now.held, 'the build found it too big');
    assert.equal(now.branches, '');
    if (tracked) {
      assert.equal(git(w.root, 'status', '--porcelain'), '');
      const there = JSON.parse(git(w.root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'));
      assert.deepEqual([there.status, there.review], ['in-review', 'sent-back']);
    }
    const next = agileCli(w.dir, 'step');
    assert.equal(next.step, 'retrospective', JSON.stringify(next));
  });
}

test('the landing ends with the same commits and the same backlog order whether the records are tracked or not', (t) => {
  const seen = [true, false].map((tracked) => { const w = sprintInReview(t, { tracked }); sendBack(w, 'ST-1,ST-4'); const { files, subjects, order, statuses } = landed(w); return { files, subjects, order: order.map((id) => (id === w.item.id ? 'ITEM' : id)), statuses }; });
  assert.deepEqual(seen[0], seen[1]);
});

const CONTRACT = readFileSync(join(ROOT, 'skills', 'cad-executor-contract', 'SKILL.md'), 'utf8');
const BACK_TO_BASE = "git switch --no-overwrite-ignore -C '<landing_branch>' '<the landing's base>'";
const copies = LAND.slice(LAND.indexOf('## The copies'), LAND.indexOf('## Settled by hand'));

test('a collision offers a sprint-only executor dispatch or a manual replay', () => {
  order(flat(copies), 'extra-commit', 'end', 'collision', '`files`', 'ask', 'An agent', 'I will',
    'landing-plan.md', '### Task 1', 'any file a later commit stops on', 'git cherry-pick -x',
    'accepted', 'in order', 'git commit --allow-empty --no-edit', 'cad-executor', 'seam-spawn-agent.md',
    "--sprint <the sprint's file>", 'Landing dispatch: sprint <N>, no story', 'landing-report.md');
  assert.equal(copies.match(/^### Task /gm).length, 1);
  assert.doesNotMatch(copies, /--story/);
  assert.match(reference('seam-spawn-agent'), /route\.mjs" resolve --role <role>[^]*--sprint <sprint>/);
  assert.match(CONTRACT, /planning\.mjs" lease-check --sprint <the sprint file> --story <the story's file>/);
  assert.match(CONTRACT, /\/cad-task[^.]*landing[^.]*skip/);
  assert.match(CONTRACT, /dispatch names the report's path/);
});

test('a partial or blocked replay saves its tip and resets before the handoff', () => {
  order(flat(copies), 'When it is back', 'git rev-parse -q --verify CHERRY_PICK_HEAD', 'git cherry-pick --abort',
    'Putting it back', 'end', 'Fire `diff`', 'base to HEAD', '`blocker`', '`high`', 'Putting it back', 'end',
    'git rev-parse HEAD', BACK_TO_BASE, '**The user.**', 'end', "git switch --no-overwrite-ignore '<landing_branch>'",
    'git cherry-pick -x --allow-empty --keep-redundant-commits', 'git cherry-pick --continue',
    'git commit --allow-empty --no-edit', '/cad-next');
  assert.doesNotMatch(copies.slice(copies.indexOf('**The user.**')), /agile\.mjs/);
});

test('a manual replay waits for a closed cherry-pick and a reviewed range', () => {
  const settled = LAND.slice(LAND.indexOf('## Settled by hand'), LAND.indexOf('## The tests'));
  order(flat(settled), 'CHERRY_PICK_HEAD', 'end', 'The copies', 'review the range', 'settled record',
    'landing-pick --id <N> --settled', 'ok:false', 'end');
  assert.doesNotMatch(settled, /--abort/);
});

test("a held fix's landing branch, put back at its base by the step's line, leaves the settled pick refusing not-settled and the held tip still there to recover", (t) => {
  assert.ok(copies.includes(BACK_TO_BASE));
  const w = sprintInReview(t, { tracked: true, clash: true });
  const { root } = w;
  let base, branch, held;
  assert.throws(() => sendBack(w, 'ST-1,ST-4', (started) => {
    branch = started.landing_branch;
    base = git(root, 'rev-parse', 'HEAD');
    // Preserve the agent's tip so a blocked replay can be recovered.
    const picks = started.accepted.flatMap((a) => a.picks);
    spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', ...picks], { encoding: 'utf8' });
    writeFileSync(join(root, 's3.mjs'), "export const s = 'held';\n");
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    held = git(root, 'rev-parse', 'HEAD');
    git(root, ...BACK_TO_BASE.replace("'<landing_branch>'", branch).replace("'<the landing's base>'", base).split(' ').slice(1));
  }), /pick: .*"reason":"not-settled"/);
  assert.equal(git(root, 'branch', '--show-current'), branch);
  assert.equal(git(root, 'rev-parse', 'HEAD'), base);
  assert.notEqual(held, base);
  assert.equal(git(root, 'cat-file', '-t', held), 'commit');
});

test("an agent that leaves a later pick open: the abort, the line back to the base and the user's lines with --continue land every accepted pick", (t) => {
  assert.ok(copies.includes(BACK_TO_BASE));
  const w = sprintInReview(t, { tracked: true, clash: true });
  const { root } = w;
  const settled = "export const s = 'settled';\n";
  const pick = (...args) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', ...args], { encoding: 'utf8' });
  const open = () => spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD']).status === 0;
  const got = sendBack(w, 'ST-4', (started) => {
    const base = git(root, 'rev-parse', 'HEAD');
    const picks = started.accepted.flatMap((a) => a.picks);
    assert.equal(picks.length, 3);
    // the agent picks one at a time: ST-1 goes in, ST-3 collides, and it comes back with that pick open
    assert.equal(pick(picks[0]).status, 0);
    assert.notEqual(pick(picks[1]).status, 0);
    assert.equal(open(), true);
    git(root, 'cherry-pick', '--abort');
    assert.notEqual(git(root, 'rev-parse', 'HEAD'), base, "the abort leaves the agent's first pick on the branch");
    git(root, ...BACK_TO_BASE.replace("'<landing_branch>'", started.landing_branch).replace("'<the landing's base>'", base).split(' ').slice(1));
    assert.equal(git(root, 'rev-parse', 'HEAD'), base);
    // the user's lines: every pick from the base, then add and --continue where it stops
    assert.notEqual(pick('--allow-empty', '--keep-redundant-commits', ...picks).status, 0);
    assert.deepEqual(git(root, 'diff', '--name-only', '--diff-filter=U').split('\n'), ['s3.mjs']);
    writeFileSync(join(root, 's3.mjs'), settled);
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    assert.equal(open(), false);
  });
  assert.deepEqual([got.pick.ok, got.suite.ok, got.finish.ok], [true, true, true]);
  assert.deepEqual(landed(w).files, ['s1.mjs', 's2.mjs', 's3.mjs']);
  assert.equal(git(root, 'show', 'release/v5.0:s3.mjs'), settled.trim());
});

test('a collided pick settled by the agent goes on to the settled pick, the suite call and the finish, and the release branch holds the settled commit', (t) => {
  const w = sprintInReview(t, { tracked: true, clash: true });
  const settled = "export const s = 'settled';\n";
  const { root } = w;
  const got = sendBack(w, 'ST-1,ST-4', (started) => {
    // what the agent's task states: cherry-pick the landing's picks in the start's order, settle the listed files, commit
    const picks = started.accepted.flatMap((a) => a.picks);
    const first = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', picks[0]], { encoding: 'utf8' });
    assert.notEqual(first.status, 0);
    writeFileSync(join(root, 's3.mjs'), settled);
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    if (picks.length > 1) git(root, 'cherry-pick', '-x', ...picks.slice(1));
    assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD']).status, 1);
  });
  assert.deepEqual([got.collision.reason, got.collision.files], ['collision', ['s3.mjs']]);
  assert.deepEqual([got.pick.ok, got.suite.ok, got.finish.ok], [true, true, true]);
  assert.equal(git(w.root, 'show', 'release/v5.0:s3.mjs'), settled.trim());
  assert.deepEqual(landed(w).subjects, ['feat: story 3']);
  assert.deepEqual([...landed(w).order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
});

test('a failed or killed suite requires a choice before retrying or dropping the landing', () => {
  order(flat(LAND), '`suite-failed`, `suite-killed`', "The tests didn't pass", 'landing-suite --id',
    "tail -n 40 '<output_file>'", 'ask', 'Run the suite again', 'Drop the landing', '--retry',
    'Never commit a fix', 'Dropping it', 'Choosing again');
  assert.doesNotMatch(LAND.slice(LAND.indexOf('## The tests'), LAND.indexOf('## The merge')), /git (?:add|commit)\b/);
  order(LAND, '## Dropping it', "git switch --no-overwrite-ignore '<the sprint\'s branch>'", 'landing-drop --id');
});

test('release movement keeps the chosen stories but sprint movement needs consent and a saved branch', () => {
  order(flat(LAND), 'landing-finish --id', 'collision', 'release-moved', 'Dropping it', 'going_back',
    'sprint-branch-moved', 'commits', 'ask', 'Start again', 'Stop', 'Dropping it', 'saved_branch',
    'Choosing again', 'records-collision', '`files`', '`detail`', '`hint`', 'end');
});

test('fixes are approved and written as one batch before the records commit', () => {
  assert.deepEqual(calls(FIX).filter(c => c.startsWith('sprint ')), ['sprint move --id <N> --to building', 'sprint fix-story --id <N> --payload <file>']);
  order(flat(FIX), 'nothing to fix', '--to building', 'question:', 'approve', 'Write tool',
    'builds_on', 'from 1', '"stories"', 'sprint fix-story', 'ok:false', 'end', 'planning.commit_docs` is false',
    'protected-branch guard', 'git commit -m "docs: review sprint <N>" -- .planning/agile/backlog.json .planning/agile/sprints/<N>/ .planning/agile/stories/');
  const payload = JSON.parse(FIX.match(/```json\s+([^]*?)```/)[1]);
  assert.deepEqual(Object.keys(payload.stories[0]).sort(), ['acceptance', 'builds_on', 'delivers', 'files', 'size']);
});

test('the held-only fix route reports the next step the sprint can run', (t) => {
  const { dir } = sprintInReview(t, { tracked: false });
  const move = calls(FIX).find(c => c.startsWith('sprint move ')).replace('<N>', '1');
  assert.equal(agileCli(dir, ...move.split(' ')).ok, true);
  const next = agileCli(dir, 'step');
  assert.equal(next.step, 'review');
  const report = flat(FIX).split('The run ends')[0].split('git commit').at(-1);
  assert.doesNotMatch(report, /held[^.]*\/cad-next` builds next/);
});

function fixInside(w, delivers) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const must = (answer) => { assert.equal(answer.ok, true, JSON.stringify(answer)); return answer; };
  const file = join(w.side, `fix-${delivers.replace(/\W/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ stories: [{ delivers, acceptance: ['the fix holds'], files: ['fix.mjs'], builds_on: [], size: 'S' }] }));
  const added = must(call('sprint', 'fix-story', '--id', '1', '--payload', file)).record[0];
  if (configGet(root, 'planning.commit_docs') !== false) {
    const paths = ['.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/'];
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', ...paths);
  }
  return added;
}

/** What a fix story's build ends with, as the build's run case ends a story: moves to review, the check's result with every line passed. */
function buildFix(w, id) {
  const { dir, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  for (const to of ['in-progress', 'review']) assert.equal(call('story', 'move', '--id', id, '--to', to).ok, true, `${id} to ${to}`);
  const { acceptance } = call('story', 'show', '--id', id).record;
  const file = join(w.side, `result-${id}.json`);
  writeFileSync(file, JSON.stringify({ built: '', lines: acceptance.map((line) => ({ line, ruling: 'pass', showed: 'ran it' })) }));
  assert.equal(call('story', 'result', '--id', id, '--payload', file).ok, true, `${id} result`);
}

for (const tracked of [true, false]) {
  test(`records ${tracked ? '' : 'not '}tracked: fixing inside a sprint whose stories are all done leaves it building with a ready standalone fix story, no done story changed, and review again once the fix is done, twice over`, (t) => {
    const w = sprintInReview(t, { tracked, held: false });
    const { dir, root } = w;
    const sprintJson = join(dir, 'agile', 'sprints', '1', 'sprint.json');
    const planned = [{ item: 'BL-9', lines: ['it works'] }];
    writeFileSync(sprintJson, `${JSON.stringify({ ...readJson(sprintJson), done_when: planned }, null, 2)}\n`);
    const storyFile = (id) => join(dir, 'agile', 'stories', `${id}.json`);
    const done = ['ST-1', 'ST-2', 'ST-3'];
    const before = Object.fromEntries(done.map((id) => [id, readFileSync(storyFile(id), 'utf8')]));
    assert.equal(agileCli(dir, 'step').step, 'review');
    for (const round of [1, 2]) {
      const fix = fixInside(w, `fix ${round}`);
      const shown = agileCli(dir, 'sprint', 'show', '--id', '1').record;
      assert.deepEqual([shown.status, shown.review], ['building', '']);
      assert.equal(shown.stories.length, 3 + round);
      assert.equal(shown.stories.at(-1), fix.id);
      assert.deepEqual(shown.done_when, planned);
      const made = readJson(storyFile(fix.id));
      assert.deepEqual([made.status, made.epic, made.item, made.size], ['ready', '', '', 'S']);
      for (const id of done) assert.equal(readFileSync(storyFile(id), 'utf8'), before[id], `${id} changed`);
      if (tracked) assert.equal(git(root, 'status', '--porcelain'), '');
      const next = agileCli(dir, 'step');
      assert.equal(next.step, 'build', JSON.stringify(next));
      assert.match(JSON.stringify(next), /"sprint":1\b/);
      buildFix(w, fix.id);
      assert.equal(agileCli(dir, 'step').step, 'review');
      assert.equal(callWith(dir, w.env, 'sprint', 'move', '--id', '1', '--to', 'in-review').ok, true);
      assert.equal(agileCli(dir, 'step').step, 'review');
    }
  });
}

test('a fix story the call refuses leaves the sprint in review with no new story, and step still answers review', (t) => {
  const w = sprintInReview(t, { tracked: false, held: false });
  const { dir, env } = w;
  const backlog = () => callWith(dir, env, 'backlog', 'show');
  const before = JSON.stringify(backlog());
  const file = join(w.side, 'fix-too-big.json');
  writeFileSync(file, JSON.stringify({ delivers: 'too much', acceptance: ['it holds'], files: ['fix.mjs'], builds_on: [], size: 'L' }));
  const got = callWith(dir, env, 'sprint', 'fix-story', '--id', '1', '--payload', file);
  assert.deepEqual([got.ok, got.reason], [false, 'not-refined'], JSON.stringify(got));
  assert.ok(got.detail && got.hint);
  const shown = agileCli(dir, 'sprint', 'show', '--id', '1').record;
  assert.deepEqual([shown.status, shown.stories.length], ['in-review', 3]);
  assert.equal(agileCli(dir, 'step').step, 'review');
  assert.equal(JSON.stringify(backlog()), before);
  assert.equal(existsSync(join(dir, 'agile', 'stories', 'ST-4.json')), false);
});

test('a collided accept is settled through catch-up as the file orders it: the merge is open with the code file alone, the run stays accepted-not-merged until it is committed, and the next run merges with both items', (t) => {
  const capture = (dir, name) => {
    const r = agileCli(dir, 'backlog', 'add', '--payload', payloadFile(dir, { name }));
    assert.equal(r.ok, true, JSON.stringify(r));
    return r;
  };
  const w = inReview(t, { tracked: true, release: (root, save) => {
    capture(join(root, '.planning'), 'captured on the release');
    git(root, 'add', '--', '.planning/agile/backlog.json');
    writeFileSync(join(root, 'f1.txt'), 'one\nrelease\nthree\n');
    save('release edit and capture');
  } });
  const { dir, root } = w;
  capture(dir, 'captured on the sprint');
  writeFileSync(join(root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(root, 'add', '--', 'f1.txt', '.planning/agile/backlog.json');
  git(root, 'commit', '-q', '-m', 'sprint edit and capture');
  const refused = accept(w);
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'collision', ['f1.txt']], JSON.stringify(refused));
  assert.match(refused.hint, /sprint catch-up --id 1/);
  // the route: the switch, then the call
  git(root, 'switch', 'cadence/sprint-1');
  const route = agileCli(dir, 'sprint', 'catch-up', '--id', '1');
  assert.deepEqual([route.ok, route.open, route.files, route.renumbered], [true, true, ['f1.txt'], [{ from: 'BL-1', to: 'BL-2' }]], JSON.stringify(route));
  assert.equal(git(root, 'diff', '--name-only', '--diff-filter=U'), 'f1.txt');
  // a run taken up while the merge is open: the arm's first test prints a commit and ends the run
  assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD']).status, 0);
  const at = agileCli(dir, 'sprint', 'standing', '--id', '1');
  assert.deepEqual([at.ok, at.standing], [true, 'accepted-not-merged'], JSON.stringify(at));
  assert.equal(agileCli(dir, 'step').step, 'review');
  // the user settles the code file and commits
  writeFileSync(join(root, 'f1.txt'), 'one\nsettled\nthree\n');
  git(root, 'add', '--', 'f1.txt');
  git(root, 'commit', '-q', '--no-edit');
  // the next run: no merge is open, the status line prints nothing, so merge-back is the call
  const resumed = resume(w);
  assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD']).status, 1);
  assert.equal(resumed.committed, false);
  assert.deepEqual([resumed.got.ok, resumed.got.merged], [true, true], JSON.stringify(resumed.got));
  const names = JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/backlog.json')).items.map((i) => [i.id, i.name]);
  assert.deepEqual(names, [['BL-1', 'captured on the release'], ['BL-2', 'captured on the sprint']]);
  assert.deepEqual(['status', 'review'].map((k) => JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'))[k]), ['in-review', 'accepted']);
  assert.equal(git(root, 'show', 'release/v5.0:f1.txt'), 'one\nsettled\nthree');
  assert.equal(agileCli(dir, 'step').step, 'retrospective');
});

function resume({ dir, root }) {
  const at = agileCli(dir, 'sprint', 'standing', '--id', '1');
  assert.equal(at.ok, true, JSON.stringify(at));
  assert.equal(at.standing, 'accepted-not-merged', JSON.stringify(at));
  if (git(root, 'branch', '--show-current') !== at.branch) git(root, 'switch', at.branch);
  const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
  let committed = false;
  if (configGet(root, 'planning.commit_docs') !== false && git(root, 'status', '--porcelain', '--', ...paths) !== '') {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) { git(root, 'commit', '-q', '-m', 'docs: review sprint 1', '--', ...paths); committed = true; }
  }
  const found = agileCli(dir, 'release-branch');
  assert.equal(found.ok, true, JSON.stringify(found));
  git(root, 'switch', found.branch);
  return { committed, got: agileCli(dir, 'sprint', 'merge-back', '--id', '1') };
}

test('a merge that stopped on a collision is made by the next review run once the collision is settled', (t) => {
  const w = inReview(t, { tracked: true, release: (r, save) => { writeFileSync(join(r, 'f1.txt'), 'one\nrelease\nthree\n'); save('release edit'); } });
  const { dir, root } = w;
  writeFileSync(join(root, 'f1.txt'), 'one\nsprint\nthree\n');
  git(root, 'add', '--', 'f1.txt');
  git(root, 'commit', '-q', '-m', 'sprint edit');
  const refused = accept(w);
  assert.deepEqual([refused.ok, refused.reason, refused.files], [false, 'collision', ['f1.txt']], JSON.stringify(refused));
  assert.equal(agileCli(dir, 'step').step, 'review');
  // the user settles it: the release branch into the sprint's branch, the file as they want it, committed
  git(root, 'switch', 'cadence/sprint-1');
  assert.notEqual(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', 'release/v5.0'], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(root, 'f1.txt'), 'one\nsettled\nthree\n');
  git(root, 'add', '--', 'f1.txt');
  git(root, 'commit', '-q', '-m', 'settle the collision');
  assert.equal(agileCli(dir, 'step').step, 'review');
  const { committed, got } = resume(w);
  assert.equal(committed, false);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(git(root, 'show', 'release/v5.0:one.mjs'), 'export const one = 1;');
  assert.equal(git(root, 'show', 'release/v5.0:f1.txt'), 'one\nsettled\nthree');
  assert.deepEqual(['status', 'review'].map((k) => JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'))[k]), ['in-review', 'accepted']);
  assert.equal(agileCli(dir, 'step').step, 'retrospective');
  assert.equal(agileCli(dir, 'sprint', 'standing', '--id', '1').standing, 'finished');
});

test('a run stopped before the records commit is taken up again: the commit is made, then the merge', (t) => {
  const w = inReview(t, { tracked: true });
  const { dir, root } = w;
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted').ok, true);
  assert.notEqual(git(root, 'status', '--porcelain', '--', '.planning/agile/sprints/1/'), '');
  assert.equal(JSON.parse(git(root, 'show', 'cadence/sprint-1:.planning/agile/sprints/1/sprint.json')).review, '');
  assert.equal(agileCli(dir, 'step').step, 'review');
  const { committed, got } = resume(w);
  assert.equal(committed, true);
  assert.deepEqual([got.ok, got.merged], [true, true], JSON.stringify(got));
  assert.equal(JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json')).review, 'accepted');
  assert.equal(agileCli(dir, 'step').step, 'retrospective');
});

// Each restart must use the saved next step without replaying earlier writes.
function resumeBack(w, back) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const ok = (name, answer) => { assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`); return answer; };
  const on = (branch) => { if (git(root, 'branch', '--show-current') !== branch) git(root, 'switch', '--no-overwrite-ignore', branch); };
  const commit = (message, ...paths) => {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', message, '--', ...paths);
  };
  const commitDocs = configGet(root, 'planning.commit_docs') !== false;
  const nexts = [];
  for (let round = 0; round < 8; round += 1) {
    const at = ok('standing', call('sprint', 'standing', '--id', '1'));
    if (at.standing === 'finished') return nexts;
    assert.equal(at.standing, 'sent-back-not-landed');
    nexts.push(at.next);
    const land = at.landing?.landing_branch;
    if (at.next === 'landing-start') {
      on(at.branch);
      const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
      if (commitDocs && git(root, 'status', '--porcelain', '--', ...paths) !== '') commit('docs: review sprint 1', ...paths);
      ok('start', call('sprint', 'landing-start', '--id', '1', '--back', back));
    } else if (at.next === 'landing-pick') {
      on(land);
      ok('pick', call('sprint', 'landing-pick', '--id', '1'));
    } else if (at.next === 'landing-pick-settled') {
      on(land);
      assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD']).status, 1, 'a cherry-pick is open');
      assert.notEqual(git(root, 'rev-parse', 'HEAD'), at.landing.landing_base);
      ok('settled pick', call('sprint', 'landing-pick', '--id', '1', '--settled'));
    } else if (at.next === 'landing-suite') {
      on(land);
      ok('suite', call('sprint', 'landing-suite', '--id', '1'));
    } else if (at.next === 'landing-finish') {
      on(at.release_branch);
      ok('finish', call('sprint', 'landing-finish', '--id', '1'));
    } else {
      assert.equal(at.next, 'records-commit');
      on(at.release_branch);
      if (commitDocs) commit('docs: send sprint 1 back', '.planning/agile/');
    }
  }
  assert.fail(`the review hadn't finished after eight calls: ${nexts.join(', ')}`);
}

/** What a landing of ST-1 and ST-4 going back leaves, once the records are committed: the same wherever the earlier run stopped. */
function endsAsALandingDoes(w) {
  const { root } = w;
  const now = landed(w);
  assert.deepEqual(now.files, ['s3.mjs']);
  assert.deepEqual(now.subjects, ['feat: story 3']);
  assert.deepEqual([...now.order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
  assert.deepEqual(now.statuses, ['ready', 'ready', 'done', 'ready']);
  assert.equal(now.branches, '');
  assert.equal(git(root, 'status', '--porcelain'), '');
  const there = JSON.parse(git(root, 'show', 'release/v5.0:.planning/agile/sprints/1/sprint.json'));
  assert.deepEqual([there.status, there.review], ['in-review', 'sent-back']);
  assert.equal(agileCli(w.dir, 'step').step, 'retrospective');
  assert.equal(git(root, 'log', '-1', '--format=%s'), 'docs: send sprint 1 back');
}
const setSuite = (w, command) => writeFileSync(w.env.CADENCE_GLOBAL_CONFIG, JSON.stringify({ workflow: { test_command: command } }));

test('a landing whose suite failed needs an explicit retry before the next review can finish it', (t) => {
  const w = sprintInReview(t, { tracked: true });
  setSuite(w, 'exit 1');
  assert.throws(() => sendBack(w, 'ST-1,ST-4'), /suite: .*"reason":"suite-failed"/);
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  setSuite(w, 'exit 0');
  const at = callWith(w.dir, w.env, 'sprint', 'standing', '--id', '1');
  assert.equal(at.next, 'suite-failed');
  assert.equal(callWith(w.dir, w.env, 'sprint', 'landing-suite', '--id', '1').reason, 'suite-failed');
  assert.equal(callWith(w.dir, w.env, 'sprint', 'landing-suite', '--id', '1', '--retry').ok, true);
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['landing-finish', 'records-commit']);
  endsAsALandingDoes(w);
});

test('a landing whose pick collided and was settled by hand is finished by the next review run: the settled pick, the suite call and the finish', (t) => {
  const w = sprintInReview(t, { tracked: true, clash: true });
  const { root } = w;
  assert.throws(() => sendBack(w, 'ST-1,ST-4', (started) => {
    const picks = started.accepted.flatMap((a) => a.picks);
    assert.notEqual(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', picks[0]], { encoding: 'utf8' }).status, 0);
    writeFileSync(join(root, 's3.mjs'), "export const s = 'settled';\n");
    git(root, 'add', '--', 's3.mjs');
    git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
    if (picks.length > 1) git(root, 'cherry-pick', '-x', ...picks.slice(1));
    throw new Error('the run stopped here');
  }), /the run stopped here/);
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['landing-pick-settled', 'landing-suite', 'landing-finish', 'records-commit']);
  assert.equal(git(root, 'show', 'release/v5.0:s3.mjs'), "export const s = 'settled';");
  endsAsALandingDoes(w);
});

test('a run that stopped before the landing started is taken up at the start: the records commit is made when owed, the stories are named again, and the landing runs whole', (t) => {
  const w = sprintInReview(t, { tracked: true });
  assert.equal(agileCli(w.dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back').ok, true);
  assert.notEqual(git(w.root, 'status', '--porcelain', '--', '.planning/agile/sprints/1/'), '');
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  assert.equal(agileCli(w.dir, 'sprint', 'standing', '--id', '1').next, 'landing-start');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['landing-start', 'landing-pick', 'landing-suite', 'landing-finish', 'records-commit']);
  endsAsALandingDoes(w);
});

test('a run that stopped after the finish and before the records commit is taken up at the records commit, which makes it and nothing else', (t) => {
  const w = sprintInReview(t, { tracked: true });
  sendBack(w, 'ST-1,ST-4', undefined, { commitRecords: false });
  assert.notEqual(git(w.root, 'status', '--porcelain'), '');
  assert.deepEqual(git(w.root, 'status', '--porcelain').split('\n').map((l) => l.replace(/^\s*\S+\s+/, '')).filter((p) => !p.startsWith('.planning/agile/')), []);
  assert.equal(git(w.root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(agileCli(w.dir, 'step').step, 'review');
  const before = git(w.root, 'rev-parse', 'release/v5.0');
  assert.deepEqual(resumeBack(w, 'ST-1,ST-4'), ['records-commit']);
  assert.equal(git(w.root, 'rev-parse', 'HEAD~1'), before);
  endsAsALandingDoes(w);
});

function dependentSuite(w) {
  const script = join(w.side, 'suite.sh');
  writeFileSync(script, '#!/bin/sh\nif [ -f s2.mjs ] && [ ! -f s1.mjs ]; then echo "s2.mjs is here without s1.mjs, which it needs" >&2; exit 1; fi\n', { mode: 0o755 });
  setSuite(w, `sh '${script}'`);
}

function landingRun(w) {
  const { dir, root, env } = w;
  const call = (...args) => callWith(dir, env, ...args);
  const ok = (name, answer) => { assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`); return answer; };
  const commit = (message, ...paths) => {
    git(root, 'add', '--', ...paths);
    if (spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths]).status === 1) git(root, 'commit', '-q', '-m', message, '--', ...paths);
  };
  const begin = (back) => {
    ok('outcome', call('sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
    commit('docs: review sprint 1', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    return ok('start', call('sprint', 'landing-start', '--id', '1', '--back', back));
  };
  return { call, ok, commit, begin, status: () => agileCli(dir, 'step').step };
}

test('a landing whose suite keeps failing is dropped, the review asks both choices again, and a send-back with a different set of stories lands', (t) => {
  const w = sprintInReview(t, { tracked: true, held: false, independent: true });
  dependentSuite(w);
  const { root } = w;
  const run = landingRun(w);
  const started = run.begin('ST-1');
  assert.deepEqual([started.going_back, started.accepted.map((a) => a.story).sort()], [['ST-1'], ['ST-2', 'ST-3']]);
  git(root, 'switch', started.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  const failed = run.call('sprint', 'landing-suite', '--id', '1');
  assert.deepEqual([failed.ok, failed.reason], [false, 'suite-failed']);
  assert.match(readFileSync(join(root, failed.output_file), 'utf8'), /s2\.mjs is here without s1\.mjs/);
  assert.equal(run.status(), 'review');
  const again = run.call('sprint', 'landing-suite', '--id', '1');
  assert.deepEqual([again.ok, again.reason], [false, 'suite-failed']);
  // the drop's arm: the switch to the sprint's branch, then the drop
  git(root, 'switch', 'cadence/sprint-1');
  const dropped = run.ok('drop', run.call('sprint', 'landing-drop', '--id', '1'));
  assert.deepEqual(dropped.going_back, ['ST-1']);
  assert.equal(git(root, 'branch', '--list', started.landing_branch), '');
  assert.equal(existsSync(join(root, failed.output_file)), false);
  const standing = run.ok('standing', run.call('sprint', 'standing', '--id', '1'));
  assert.deepEqual([standing.standing, standing.next], ['sent-back-not-landed', 'landing-start']);
  assert.equal(run.status(), 'review');
  // the both-choices ask, then send back with a different set: no outcome call, a commit only when the status line prints something
  const paths = ['.planning/agile/sprints/1/', '.planning/agile/stories/'];
  if (git(root, 'status', '--porcelain', '--', ...paths) !== '') run.commit('docs: review sprint 1', ...paths);
  const second = run.ok('start', run.call('sprint', 'landing-start', '--id', '1', '--back', 'ST-1,ST-2'));
  assert.deepEqual([second.going_back, second.accepted.map((a) => a.story)], [['ST-1', 'ST-2'], ['ST-3']]);
  git(root, 'switch', second.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', second.release_branch);
  run.ok('finish', run.call('sprint', 'landing-finish', '--id', '1'));
  run.commit('docs: send sprint 1 back', '.planning/agile/');
  assert.deepEqual(git(root, 'ls-tree', '-r', '--name-only', 'release/v5.0').split('\n').filter((f) => /^s\d\.mjs$/.test(f)), ['s3.mjs']);
  assert.deepEqual(git(root, 'log', '--format=%s', 'release/v5.0').split('\n').filter((m) => m.startsWith('feat:')), ['feat: story 3']);
  const order = readJson(join(w.dir, 'agile', 'backlog.json')).order;
  assert.deepEqual([...order.slice(0, 2)].sort(), ['ST-1', 'ST-2']);
  assert.deepEqual([1, 2, 3].map((n) => readJson(join(w.dir, 'agile', 'stories', `ST-${n}.json`)).status), ['ready', 'ready', 'done']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(run.status(), 'retrospective');
});

test('a finish that collides because the release branch moved is dropped and started again on its tip, the new pick collides, and settling it lets the landing finish', (t) => {
  const w = sprintInReview(t, { tracked: true });
  const { root } = w;
  const run = landingRun(w);
  const started = run.begin('ST-1,ST-4');
  git(root, 'switch', started.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', started.release_branch);
  writeFileSync(join(root, 's3.mjs'), 'export const s = 99;\n');
  git(root, 'add', '--', 's3.mjs');
  git(root, 'commit', '-q', '-m', 'release changes story 3');
  const moved = git(root, 'rev-parse', 'HEAD');
  const first = run.call('sprint', 'landing-finish', '--id', '1');
  assert.deepEqual([first.ok, first.reason, first.files], [false, 'release-moved', undefined], JSON.stringify(first));
  assert.equal(git(root, 'rev-parse', 'HEAD'), moved);
  assert.equal(run.status(), 'review');
  const standing = run.ok('standing', run.call('sprint', 'standing', '--id', '1'));
  assert.equal(standing.next, 'landing-finish');
  assert.equal(run.call('sprint', 'landing-finish', '--id', '1').reason, 'release-moved');
  // the arm: the drop, then the start with the stories the drop answered
  const dropped = run.ok('drop', run.call('sprint', 'landing-drop', '--id', '1'));
  const again = run.ok('start', run.call('sprint', 'landing-start', '--id', '1', '--back', dropped.going_back.join(',')));
  assert.equal(git(root, 'rev-parse', again.landing_branch), moved);
  git(root, 'switch', again.landing_branch);
  const pick = run.call('sprint', 'landing-pick', '--id', '1');
  assert.deepEqual([pick.ok, pick.reason], [false, 'collision']);
  // the collision step's agent: replay the picks, settle the file, commit
  const picks = again.accepted.flatMap((a) => a.picks);
  assert.notEqual(spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'cherry-pick', '-x', picks[0]], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(root, 's3.mjs'), "export const s = 'settled';\n");
  git(root, 'add', '--', 's3.mjs');
  git(root, '-c', 'core.editor=true', 'cherry-pick', '--continue');
  if (picks.length > 1) git(root, 'cherry-pick', '-x', ...picks.slice(1));
  run.ok('settled pick', run.call('sprint', 'landing-pick', '--id', '1', '--settled'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', again.release_branch);
  run.ok('finish', run.call('sprint', 'landing-finish', '--id', '1'));
  run.commit('docs: send sprint 1 back', '.planning/agile/');
  assert.equal(git(root, 'show', 'release/v5.0:s3.mjs'), "export const s = 'settled';");
  assert.equal(git(root, 'log', '--format=%s', 'release/v5.0').split('\n').includes('release changes story 3'), true);
  const order = readJson(join(w.dir, 'agile', 'backlog.json')).order;
  assert.deepEqual([...order.slice(0, 3)].sort(), ['ST-1', 'ST-2', 'ST-4']);
  assert.deepEqual([1, 2, 3, 4].map((n) => readJson(join(w.dir, 'agile', 'stories', `ST-${n}.json`)).status), ['ready', 'ready', 'done', 'ready']);
  assert.equal(git(root, 'branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(run.status(), 'retrospective');
});

test('a finish refused release-moved for a commit that touches nothing of the landing is dropped and started again on the release tip, and the new landing lands the accepted story', (t) => {
  const w = sprintInReview(t, { tracked: true });
  const { root } = w;
  const run = landingRun(w);
  const started = run.begin('ST-1,ST-4');
  git(root, 'switch', started.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', started.release_branch);
  writeFileSync(join(root, 'other.txt'), 'the release branch moved\n');
  git(root, 'add', '--', 'other.txt');
  git(root, 'commit', '-q', '-m', 'release adds a file');
  const moved = git(root, 'rev-parse', 'HEAD');
  const first = run.call('sprint', 'landing-finish', '--id', '1');
  assert.deepEqual([first.ok, first.reason, first.files], [false, 'release-moved', undefined], JSON.stringify(first));
  assert.equal(typeof first.detail, 'string');
  const dropped = run.ok('drop', run.call('sprint', 'landing-drop', '--id', '1'));
  const again = run.ok('start', run.call('sprint', 'landing-start', '--id', '1', '--back', dropped.going_back.join(',')));
  assert.equal(git(root, 'rev-parse', again.landing_branch), moved);
  assert.equal(run.ok('standing', run.call('sprint', 'standing', '--id', '1')).landing.landing_base, moved);
  git(root, 'switch', again.landing_branch);
  run.ok('pick', run.call('sprint', 'landing-pick', '--id', '1'));
  run.ok('suite', run.call('sprint', 'landing-suite', '--id', '1'));
  git(root, 'switch', again.release_branch);
  run.ok('finish', run.call('sprint', 'landing-finish', '--id', '1'));
  run.commit('docs: send sprint 1 back', '.planning/agile/');
  assert.deepEqual(git(root, 'ls-tree', '-r', '--name-only', 'release/v5.0').split('\n').filter((f) => /^s\d\.mjs$/.test(f)), ['s3.mjs']);
  assert.equal(git(root, 'show', 'release/v5.0:other.txt'), 'the release branch moved');
  assert.equal(run.status(), 'retrospective');
});

test('a sent-back sprint with no landing is answered landing-start with a null landing by sprint standing, and sprint review on it answers the stories and the not-done ones', (t) => {
  const w = sprintInReview(t, { tracked: true });
  const run = landingRun(w);
  run.ok('outcome', run.call('sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  run.commit('docs: review sprint 1', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const at = run.ok('standing', run.call('sprint', 'standing', '--id', '1'));
  assert.deepEqual([at.standing, at.next, at.landing], ['sent-back-not-landed', 'landing-start', null]);
  const read = run.ok('review', run.call('sprint', 'review', '--id', '1'));
  assert.deepEqual(read.stories.map((s) => s.id).sort(), ['ST-1', 'ST-2', 'ST-3', 'ST-4']);
  assert.ok(Array.isArray(read.not_done));
  assert.equal(read.stories.find((s) => s.id === 'ST-4').held !== undefined, true);
});

test("a story's diff fire filed under sprint 1 is listed by the review of sprint 2 with the phase naming sprint 1's file, so the check as written finds none of sprint 2's", (t) => {
  const w = twoCommits(t);
  const r = rangeOf(w);
  const body = { voices: [{ voice: 'openai', model: 'gpt-5', returned: { findings: [{ file: 's0.mjs', line: 1, severity: 'medium', claim: 'a claim', failure_scenario: 'a scenario' }] },
    rulings: [{ finding: 0, claim: 'a claim', failure_scenario: 'a scenario', ruling: 'survived' }] }] };
  const got = planningCall(w, 'adjudication', '--sprint', SPRINT_FILE, '--story', '.planning/agile/stories/ST-1.json', '--trigger', 'diff', '--discriminator', r.name, '--base', r.base, '--head', r.head, '--payload', payloadFile(w.dir, body));
  assert.equal(got.ok, true, JSON.stringify(got));
  // sprint 2 holds the same story, as a story sent back and rebuilt would be
  const one = JSON.parse(readFileSync(sprintFile(agileDir(w.dir), 1), 'utf8'));
  mkdirSync(dirname(sprintFile(agileDir(w.dir), 2)), { recursive: true });
  writeFileSync(sprintFile(agileDir(w.dir), 2), `${JSON.stringify({ ...one, number: 2, stories: ['ST-1'] }, null, 2)}\n`);
  const shown = agileCli(w.dir, 'sprint', 'review', '--id', '2');
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.deepEqual(shown.stories[0].fires.map((f) => [f.trigger, f.phase]), [['diff', 'agile/sprints/1/sprint.json']]);
});
