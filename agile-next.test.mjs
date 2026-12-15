// Zero-dep tests for /cad-next: what next.md does with the step call's answer, the order of refinement's steps in refine.md, that refinement starts no other step, and the end state of the calls it names.
// Run: node --test tests/agile-next.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintsDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { readRange } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, answerSetup, ignoreScratch, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const NEXT = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'next.md'), 'utf8');
const REFINE = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'refine.md'), 'utf8');
const SKILL = readFileSync(join(ROOT, 'skills', 'cad-next', 'SKILL.md'), 'utf8');
const RETRO = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'retrospective.md'), 'utf8');

/** One of refine.md's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REFINE);
  assert.ok(m, `refine.md has no step ${name}`);
  return m[1];
};
const flat = (s) => s.replace(/\s+/g, ' ');
const WRITES = /backlog cut|story edit|story split|story move/;

test('the count step states the number and asks before any line names a write, and the sizes ask comes before the first cut', () => {
  const count = REFINE.indexOf('<step name="count">');
  assert.ok(count > 0 && /- header: /.test(step('count')), 'the count step asks');
  assert.ok(/how many/i.test(step('count')), 'the count step says how many');
  assert.ok(count < REFINE.search(WRITES), 'a line names a write before the count step');
  const sizes = REFINE.indexOf('- header: "Sizes"');
  assert.ok(sizes > 0, 'there is no sizes ask');
  assert.ok(sizes < REFINE.indexOf('backlog cut'), 'the first cut comes before the sizes ask');
});

test('the sizes ask carries the stories and their sizes in the question itself, and a line that needs paid model runs is named with its count before it (BL-42, BL-45)', () => {
  const sizes = step('sizes');
  const q = /- question: "([^\n]*)"/.exec(sizes);
  assert.ok(q, 'the sizes step has no question');
  assert.match(q[1], /one line per proposed story[^}]*its size/);
  assert.match(q[1], /needs \{N\} model runs/);
  const cost = flat(sizes.slice(0, sizes.indexOf('- header: "Sizes"')));
  assert.match(cost, /`claude -p`/);
  assert.match(cost, /how many runs/);
});

test('the write step names every field a cut story takes, the ones the code accepts (BL-43)', () => {
  const write = flat(step('write'));
  for (const field of ['delivers', 'acceptance', 'files', 'builds_on', 'size']) assert.match(write, new RegExp(`- \`${field}\`: `), field);
  assert.match(write, /`requirements` may be given too/);
  assert.match(write, /place number, counted from 1/);
});

test('every agile.mjs call in refine.md is a show, a cut, an edit, a split or a move to ready, and none names a sprint or a later status', () => {
  const calls = REFINE.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.ok(calls.length >= 6, 'refine.md names too few calls to be read');
  const allowed = new Set(['backlog show', 'story show', 'backlog cut', 'story edit', 'story split', 'story move', 'story unhold']);
  for (const line of calls) {
    const m = /agile\.mjs" ([a-z-]+ [a-z-]+)/.exec(line);
    assert.ok(m && allowed.has(m[1]), `not a call refinement may make: ${line.trim()}`);
    if (m[1] === 'story move') assert.match(line, /--to ready\b/, line.trim());
    assert.doesNotMatch(line, /sprint/i, line.trim());
  }
  assert.deepEqual([...new Set([...REFINE.matchAll(/--to (\S+)/g)].map((m) => m[1]))], ['ready']);
  assert.doesNotMatch(REFINE, /agile\.mjs" sprint/);
});

test('refine.md takes a held ready story as an entry to refine and still skips the other ready stories, says the build held it, and splits it through the calls a split already makes', () => {
  const read = flat(step('read'));
  assert.match(read, /stories still in backlog status, and a held ready story, one whose `record` has a `held` that isn't empty/);
  assert.match(read, /The build held it and a sent-back sprint returned it/);
  assert.match(read, /Other ready stories are skipped/);
  const refine = flat(step('refine'));
  assert.match(refine, /what it needs follows from that reason, never from the hold alone/);
  assert.match(refine, /One the build found too big is split by that rule/);
  assert.match(refine, /One that needs work no story delivers is split into that work and the story as it was, which builds on it/);
  assert.match(refine, /One whose `files` fell short, with nothing else wrong, isn't split/);
  assert.match(refine, /story unhold --id <story ID>/);
  assert.doesNotMatch(refine, /always split/);
  assert.match(refine, /`story show` for its `rev` and its `built_on_by`, the sizes ask, the split, then the move of each part to ready/);
  assert.match(flat(step('count')), /A held story is among them, with the reason its `held` gives/);
});

test('a split names the rev, the sizes step names built_on_by, and the re-pointing edit follows the first split and comes before the first move', () => {
  assert.match(step('write'), /`rev`[^]{0,200}story split/);
  assert.match(step('sizes'), /built_on_by/);
  const split = REFINE.indexOf('story split');
  const move = REFINE.indexOf('story move');
  const edit = REFINE.indexOf('story edit', split);
  assert.ok(split > 0 && edit > split && edit < move, 'the re-pointing edit is not between the first split and the first move');
  assert.match(REFINE.slice(edit, move), /built_on_by/);
});

test('a split uses the rev of a story show run right before it, a changed record redoes the drafting, each split re-points right after it, and a re-pointed story is not moved', () => {
  assert.match(flat(step('write')), /`rev` from a `story show` run right before that split/);
  assert.match(flat(step('write')), /`record` differs from the one step 4 showed, redo step 3 for that story and ask again/);
  assert.match(flat(step('write')), /`built_on_by` lists a story step 4 didn't show, ask which of the new parts it needs/);
  assert.match(flat(step('sizes')), /`record` differs from the one step 1 gave[^.]*redo step 3 for that story and ask again before splitting/);
  assert.doesNotMatch(REFINE, /never one from a later show/);
  assert.match(flat(step('write')), /Right after each split succeeds, and before the next call, run the `story edit`/);
  assert.doesNotMatch(step('write'), /After the splits/);
  assert.match(flat(step('ready')), /this run's cuts, splits and refinement edits made[^)]*re-point[^)]*isn't moved/);
});

test('every backlog commit, /cad-capture\'s agile arm, /cad-backlog\'s move, /cad-next\'s refinement commit step and the retrospective\'s records step, is skipped when planning.commit_docs is false and takes the old capture file\'s removal with it', () => {
  const CAPTURE = readFileSync(join(ROOT, 'skills', 'cad-capture', 'SKILL.md'), 'utf8');
  const BACKLOG = readFileSync(join(ROOT, 'skills', 'cad-backlog', 'SKILL.md'), 'utf8');
  const agileArm = flat(CAPTURE.slice(CAPTURE.indexOf('On an agile project, read `planning.commit_docs`')));
  const move = flat(BACKLOG.slice(BACKLOG.indexOf('2. **Move, drop or edit.**')));
  for (const [name, text] of [['cad-capture', agileArm], ['cad-backlog', move], ['refine.md commit step', flat(step('commit'))], ['retrospective.md records step', flat(/<step name="records">([\s\S]*?)<\/step>/.exec(RETRO)[1])]]) {
    assert.match(text, /[Uu]nless (it|`planning\.commit_docs`) is false, stage/, name);
    assert.match(text, name === 'retrospective.md records step' ? /git status --porcelain -- \.planning\/agile\/backlog\.md`? prints a line that starts/ : /git ls-files --deleted -- \.planning\/agile\/backlog\.md`? prints that path/, name);
  }
  for (const [name, text] of [['cad-capture', agileArm], ['cad-backlog', move]]) {
    assert.match(text, /config\.mjs" get planning\.commit_docs/, name);
    assert.match(text, /When it is false, make no commit/, name);
  }
});

test('/cad-backlog edits an item\'s done-when lines through a payload it writes, commits the sprints the call names, and /cad-help lists the edit (BL-46)', () => {
  const BACKLOG = readFileSync(join(ROOT, 'skills', 'cad-backlog', 'SKILL.md'), 'utf8');
  const head = BACKLOG.slice(0, BACKLOG.indexOf('---', 4));
  assert.match(head, /description: "[^"]*changes one item's done-when lines"/);
  assert.match(head, /argument-hint: "[^"]*\| edit <item> <done-when lines>\]"/);
  assert.match(head, /allowed-tools:\n(  - \w+\n)*  - Write\n/);
  const body = flat(BACKLOG);
  assert.match(body, /`\{"done_when": \[<one string per line>\]\}`, to a scratch file with the Write tool, and pass its PATH; never put the lines in the command line/);
  assert.match(body, /agile\.mjs" backlog edit --id <item> --payload <path>/);
  assert.match(body, /`\.planning\/agile\/sprints\/<n>\/sprint\.json` for each number in its `sprints` added to the paths/);
  assert.match(readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8'), /`\/cad-backlog \[[^`]*\\\|edit <item> <done-when lines>\]` \|[^|]*with `edit` replaces one item's done-when lines/);
});

test('the skill includes the workflow, and a failing write or move sends the run to the commit step, which commits the stories folder', () => {
  assert.match(SKILL, /@\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/next\.md/);
  for (const name of ['write', 'ready']) assert.match(flat(step(name)), /ok:false[^.]*go to step 7/, name);
  assert.match(step('commit'), /\.planning\/agile\/stories\//);
});

test('next.md makes the read-only step call and, inside the refinement arm and before refine.md is read, the release-branch call, names no write call, and acts on the answer\'s step', () => {
  const calls = NEXT.split('\n').filter((l) => l.includes('agile.mjs'));
  assert.equal(calls.length, 3, calls.join('\n'));
  assert.match(calls[0], /agile\.mjs" step$/);
  assert.match(calls[1], /agile\.mjs" release-branch$/);
  assert.match(calls[2], /agile\.mjs" release-branch --version '<version>'$/);
  const refinement = NEXT.indexOf('- `refinement`:');
  const sprintArm = NEXT.indexOf('- `sprint-planning`');
  assert.ok(refinement > 0 && refinement < NEXT.indexOf('release-branch') && NEXT.indexOf('release-branch') < NEXT.indexOf('refine.md') && NEXT.indexOf('refine.md') < sprintArm,
    'the release-branch call is not in the refinement arm ahead of the line that reads refine.md');
  assert.doesNotMatch(NEXT, /backlog cut|story edit|story split|story move|backlog (add|move)|sprint (add|move)|story add|epic (add|intake|close)/);
  assert.match(flat(NEXT), /Act on the answer's `step`, never on your own reading of the records/);
});

test('the refinement arm asks for the next version when no release is open, prints detail and hint and ends on any other ok:false, and switches only when the answer says HEAD is not on the branch', () => {
  const arm = flat(NEXT.slice(NEXT.indexOf('- `refinement`:'), NEXT.indexOf('- `sprint-planning`')));
  assert.match(arm, /On `ok:false` with reason `release-version-unanswered`, no release is open: ask once, in plain prose with no options/);
  assert.match(arm, /"What version is the next release\? Type v then the number, such as v1\.2\.0\." Suggest none/);
  // only the --version call's release-branch-released asks again; the first call's ends below
  assert.match(arm, /A text holding a single quote, a space or nothing, or, from this `--version` call, an answer with reason `bad-version` or `release-branch-released`, is refused: say its `detail` and ask again/);
  assert.match(arm, /On any other `ok:false`, print `detail` and `hint`, one line each, and end, having asked and written nothing/);
  assert.match(arm, /switch only when the answer's `on_branch` is false: run `git switch --no-overwrite-ignore '<branch>'`/);
  assert.match(arm, /ignored local file the branch tracks/);
  assert.match(arm, /if git refuses, print what git said and end/);
});

test('after a switch the refinement arm runs the step call again, acts on any other step and stops there, and reads refine.md only after that', () => {
  const arm = flat(NEXT.slice(NEXT.indexOf('- `refinement`:'), NEXT.indexOf('- `sprint-planning`')));
  assert.match(arm, /After a switch the records are the release branch's, so run the `step` call again, and when its `step` isn't `refinement`, act on that step's arm below and stop there, with no second release-branch call\. Then Read/);
  assert.ok(arm.indexOf('run the `step` call again') < arm.indexOf('refine.md'), 'the second step call comes ahead of the refine.md read');
});

test('next.md reads retrospective.md on retrospective and says nothing is not built yet, and reads refine.md only on refinement', () => {
  const act = flat(NEXT);
  assert.match(act, /`retrospective`: Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/retrospective\.md` and follow it with the answer's `sprint` number/);
  assert.doesNotMatch(act, /`review` or `retrospective`/);
  assert.doesNotMatch(act, /`build`, `review`/);
  assert.doesNotMatch(act, /`sprint-planning`, `build`/);
  const reads = [...NEXT.matchAll(/refine\.md/g)];
  assert.equal(reads.length, 1);
  assert.match(act, /Then Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/refine\.md` and follow it/);
  assert.doesNotMatch(NEXT, /Refinement is the only step/);
  assert.doesNotMatch(REFINE, /Refinement is the only step/);
  assert.doesNotMatch(NEXT.slice(NEXT.indexOf('- `review`')), /agile\.mjs/);
  assert.doesNotMatch(act, /built yet/);
  assert.match(act, /`nothing`: say nothing is waiting, name `\/cad-agile` and `\/cad-capture` for new work and `\/cad-release` to ship what the sprints accepted, and end/);
});

test('the review arm reads review.md with the sprint number, review.md is named once and after build.md, and the arm makes no agile.mjs call and no node line', () => {
  const arm = flat(NEXT.slice(NEXT.indexOf('- `review`:'), NEXT.indexOf('- `retrospective`:')));
  assert.match(arm, /^- `review`: Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/review\.md` and follow it with the answer's `sprint` number/);
  assert.doesNotMatch(arm, /agile\.mjs|node |isn't built/);
  assert.equal([...NEXT.matchAll(/review\.md/g)].length, 1);
  assert.ok(NEXT.indexOf('review.md') > NEXT.indexOf('build.md'));
  assert.match(flat(NEXT.slice(0, 500)), /Refinement, sprint planning, the build, the review and the retrospective are built\. Refinement, sprint planning and the retrospective run on the release branch, and the build and the review start on the sprint's branch/);
});

test('the build arm reads build.md and hands it the sprint number, build.md is named nowhere else, and the arm makes no agile.mjs call', () => {
  const arm = flat(NEXT.slice(NEXT.indexOf('- `build`:'), NEXT.indexOf('- `review`:')));
  assert.match(arm, /^- `build`: Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/build\.md` and follow it with the answer's `sprint` number/);
  assert.equal([...NEXT.matchAll(/build\.md/g)].length, 1);
  assert.doesNotMatch(arm, /agile\.mjs/);
  assert.ok(NEXT.indexOf('build.md') > NEXT.indexOf('sprint-planning.md'));
});

test('the retrospective arm reads retrospective.md with the sprint number, retrospective.md is named once and after review.md, and the arm makes no agile.mjs call and no node line', () => {
  const arm = flat(NEXT.slice(NEXT.indexOf('- `retrospective`:'), NEXT.indexOf('- `nothing`')));
  assert.match(arm, /^- `retrospective`: Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/retrospective\.md` and follow it with the answer's `sprint` number\. This arm makes no call of its own/);
  assert.doesNotMatch(arm, /agile\.mjs|node |build\.md|review\.md|built yet/);
  assert.equal([...NEXT.matchAll(/retrospective\.md/g)].length, 1);
  assert.ok(NEXT.indexOf('retrospective.md') > NEXT.indexOf('review.md'));
});

test('next.md names no agile.mjs call but step and release-branch', () => {
  const named = [...NEXT.matchAll(/agile\.mjs" ([a-z-]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(named)].sort(), ['release-branch', 'step']);
});

test('the skill\'s allowed-tools gain the five entries the build dispatches with, and the description says a build, the review and the retrospective run', () => {
  const tools = /allowed-tools:\n((?:  - .*\n)+)/.exec(SKILL)[1].split('\n').filter(Boolean).map((l) => l.replace(/^  - /, ''));
  for (const t of ['Task', 'Workflow', 'Workflow(cadence:build-wave)', 'Workflow(cadence:plan-wave)', 'Workflow(cadence:review-panel)']) assert.ok(tools.includes(t), t);
  assert.deepEqual(tools, ['Read', 'Write', 'Grep', 'Glob', 'AskUserQuestion', 'PushNotification', 'Task', 'Workflow', 'Workflow(cadence:build-wave)', 'Workflow(cadence:plan-wave)', 'Workflow(cadence:review-panel)']);
  assert.match(/^description: (.*)$/m.exec(SKILL)[1], /runs refinement, sprint planning, a build, the sprint's review or the retrospective when one is next/);
});

/** The sprint-planning arm of next.md. */
const planningArm = () => flat(NEXT.slice(NEXT.indexOf('- `sprint-planning`:'), NEXT.indexOf('- `build`:')));

test('the sprint-planning arm makes the release-branch step ahead of the line that reads sprint-planning.md, and that file is read only there', () => {
  const arm = planningArm();
  assert.ok(arm.indexOf('release-branch') > -1 && arm.indexOf('release-branch') < arm.indexOf('sprint-planning.md'));
  assert.match(arm, /switch only when the answer's `on_branch` is false/);
  assert.match(arm, /asking for the version as it does when no release is open/);
  assert.match(arm, /On any other `ok:false`, print `detail` and `hint`, one line each, and end, having asked and written nothing/);
  assert.match(arm, /switch only\s+when the answer's `on_branch` is false, with `--no-overwrite-ignore` as it\s+does/);
  assert.match(arm, /If git refuses the switch, print what git said and end/);
  assert.match(arm, /After a switch, run the `step` call again, and when its `step` isn't `sprint-planning`, act on that step's arm and stop there, with no second release-branch call\. Then Read/);
  assert.equal([...NEXT.matchAll(/sprint-planning\.md/g)].length, 1);
  assert.ok(NEXT.indexOf('sprint-planning.md') > NEXT.indexOf('- `sprint-planning`:'));
  assert.ok(NEXT.indexOf('refine.md') < NEXT.indexOf('- `sprint-planning`:'), 'refine.md is read outside the refinement arm');
});

const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO });
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) }).stdout);
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};

test('the calls next.md names, run on two items, end with four ready stories in the items\' places, each naming its item, and no sprint', (t) => {
  const dir = answerSetup(join(scratch('cad-next-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'in an epic', epic: 'E-02', done_when: ['it works'] })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'standalone' })).ok, true);
  const shown = cli(dir, 'backlog', 'show');
  assert.deepEqual(shown.record.map((e) => [e.id, e.kind]), [['BL-1', 'item'], ['BL-2', 'item']]);
  const half = (name, size, builds_on) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size, builds_on });
  for (const id of ['BL-1', 'BL-2']) {
    const cut = cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: [half(`${id} first`, 'S', []), half(`${id} second`, 'M', [1])] }));
    assert.equal(cut.ok, true, JSON.stringify(cut));
    for (const r of cut.record) assert.equal(cli(dir, 'story', 'move', '--id', r.id, '--to', 'ready').ok, true);
  }
  const done = cli(dir, 'backlog', 'show');
  assert.deepEqual(done.record.map((e) => [e.id, e.record.status, e.record.item, e.record.epic, e.record.size]), [
    ['ST-1', 'ready', 'BL-1', 'E-02', 'S'], ['ST-2', 'ready', 'BL-1', 'E-02', 'M'],
    ['ST-3', 'ready', 'BL-2', '', 'S'], ['ST-4', 'ready', 'BL-2', '', 'M'],
  ]);
  assert.equal(existsSync(sprintsDir(agileDir(dir))), false);
});

test('the calls next.md names, run in its order on a repository on main, commit refinement on the release branch and leave main where it was', (t) => {
  const dir = answerSetup(join(scratch('cad-next-branch-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  const main = git('rev-parse', 'main');
  assert.equal(cli(dir, 'start').ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'standalone' })).ok, true);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = cli(dir, 'release-branch');
  assert.deepEqual([release.ok, release.branch, release.on_branch], [true, 'release/v5.0', false]);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const half = (name) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
  const cut = cli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payload(dir, { stories: [half('first')] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  assert.equal(cli(dir, 'story', 'move', '--id', cut.record[0].id, '--to', 'ready').ok, true);
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'release/v5.0');
  assert.equal(git('rev-parse', 'main'), main);
  assert.equal(git('rev-parse', 'release/v5.0~1'), main);
  assert.equal(cli(dir, 'release-branch').on_branch, true);
});

test('the calls next.md names, run in its order for sprint planning on a repository on main, commit the sprint on the release branch and leave main where it was', (t) => {
  const dir = answerSetup(join(scratch('cad-next-planning-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  const main = git('rev-parse', 'main');
  assert.equal(cli(dir, 'start').ok, true);
  const made = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'one', acceptance: ['it works'], files: ['f.mjs'], builds_on: [], size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(cli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  const release = cli(dir, 'release-branch');
  assert.deepEqual([release.ok, release.branch, release.on_branch], [true, 'release/v5.0', false]);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  // sprint-planning.md's calls and commit
  const listed = cli(dir, 'sprint', 'ready');
  assert.deepEqual(listed.stories.map((s) => s.id), [made.record.id]);
  const checked = cli(dir, 'sprint', 'ready', '--set', made.record.id);
  assert.deepEqual([checked.ok, checked.epic], [true, '']);
  const sprint = cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories }));
  assert.deepEqual([sprint.ok, sprint.record.number], [true, 1]);
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'release/v5.0');
  assert.equal(git('log', '-1', '--format=%s'), 'docs: plan sprint 1');
  assert.equal(git('rev-parse', 'main'), main);
  assert.equal(cli(dir, 'step').step, 'build');
});

test('the calls next.md, refine.md and sprint-planning.md name, run in order from epic intake on a repository on main, end with a planned sprint holding each item\'s done-when lines and the build next', (t) => {
  const dir = answerSetup(join(scratch('cad-next-whole-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(cli(dir, 'start').ok, true);
  const items = [{ name: 'Catalog', done_when: ['a book is listed', 'a section is browsable'] }, { name: 'Loans', done_when: ['a loan is recorded'] }];
  const intake = cli(dir, 'epic', 'intake', '--payload', payload(dir, { name: 'Lending', outcome: 'A reader can borrow a book', items }));
  assert.equal(intake.ok, true, JSON.stringify(intake));
  git('add', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  git('commit', '-q', '-m', 'docs: add epic E-01', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  // refinement
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = cli(dir, 'release-branch');
  assert.deepEqual([release.ok, release.branch, release.on_branch], [true, 'release/v5.0', false]);
  git('switch', release.branch);
  const half = (name) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
  const shown = cli(dir, 'backlog', 'show').record.map((e) => e.id);
  assert.equal(shown.length, 2);
  for (const id of shown) {
    const cut = cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: [half(`${id} story`)] }));
    assert.equal(cut.ok, true, JSON.stringify(cut));
    assert.equal(cli(dir, 'story', 'move', '--id', cut.record[0].id, '--to', 'ready').ok, true);
  }
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  // sprint planning
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  const listed = cli(dir, 'sprint', 'ready').stories.map((s) => s.id);
  assert.equal(listed.length, 2);
  const checked = cli(dir, 'sprint', 'ready', '--set', listed.join(','));
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const sprint = cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  // the end state
  const last = cli(dir, 'step');
  assert.deepEqual([last.ok, last.step, last.sprint], [true, 'build', 1]);
  const planned = cli(dir, 'sprint', 'show', '--id', '1').record;
  assert.equal(planned.status, 'planned');
  assert.deepEqual(planned.done_when, shown.map((item, i) => ({ item, lines: items[i].done_when })));
  assert.deepEqual(cli(dir, 'backlog', 'show').record.filter((e) => listed.includes(e.id)), []);
  assert.deepEqual(git('branch', '--list', '--format=%(refname:short)').split('\n').sort(), ['main', 'release/v5.0']);
  assert.equal(planned.branch, '');
  for (const id of listed) assert.notEqual(cli(dir, 'story', 'show', '--id', id).record.status, 'in-progress');
  assert.equal(git('log', '-1', '--format=%s'), 'docs: plan sprint 1');
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
});

/**
 * The run from epic intake through planning and two builds, as next.md, refine.md, sprint-planning.md and build.md state it, ending on the sprint's branch with every story done and `step` answering review.
 * A test can't dispatch an agent, so each story's plan, commit and result file are written here. Sprint 1 holds ST-1, ST-2 (which builds on ST-1) and ST-3.
 * `planned` is the sprint's done_when as planning wrote it; `buildStory` and `records` are build.md's story steps and its records commit, for a fix story's build.
 */
function runToReview(t) {
  const dir = answerSetup(join(scratch('cad-next-built-', t), '.planning'));
  const out = scratch('cad-next-out-', t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  ok(cli(dir, 'start'));
  const items = [{ name: 'Catalog', done_when: ['a book is listed'] }, { name: 'Loans', done_when: ['a loan is recorded'] }];
  ok(cli(dir, 'epic', 'intake', '--payload', payload(dir, { name: 'Lending', outcome: 'A reader can borrow a book', items })));
  git('add', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  git('commit', '-q', '-m', 'docs: add epic E-01', '--', '.planning/agile/epics', '.planning/agile/backlog.json');

  // refinement: BL-1 becomes ST-1 and ST-2 (which builds on ST-1), BL-2 becomes ST-3
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = ok(cli(dir, 'release-branch'));
  assert.equal(release.on_branch, false);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const piece = (file, size, builds_on) => ({ delivers: `the ${file} piece`, acceptance: [`${file} runs`, `${file} is exported`], files: [file], size, builds_on });
  const cuts = { 'BL-1': [piece('a.mjs', 'S', []), piece('b.mjs', 'M', [1])], 'BL-2': [piece('c.mjs', 'S', [])] };
  for (const id of cli(dir, 'backlog', 'show').record.map((e) => e.id)) {
    for (const r of ok(cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: cuts[id] }))).record) ok(cli(dir, 'story', 'move', '--id', r.id, '--to', 'ready'));
  }
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');

  // sprint planning
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  assert.deepEqual(cli(dir, 'sprint', 'ready').stories.map((s) => s.id), ['ST-1', 'ST-2', 'ST-3']);
  const checked = ok(cli(dir, 'sprint', 'ready', '--set', 'ST-1,ST-2,ST-3'));
  ok(cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories })));
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  const before = { main: git('rev-parse', 'main'), release: git('rev-parse', release.branch) };
  const planned = cli(dir, 'sprint', 'show', '--id', '1').record.done_when;
  const stepOf = () => { const s = cli(dir, 'step'); return [s.ok, s.step, s.sprint]; };
  assert.deepEqual(stepOf(), [true, 'build', 1]);

  const built = {};
  const records = (n) => {
    git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    git('commit', '-q', '-m', 'docs: build sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    return n;
  };
  /** One story's steps 6 to 10 as build.md orders them; a test can't dispatch an agent, so the plan, the commit and the result file are written here. */
  const buildStory = (id) => {
    const rec = ok(cli(dir, 'story', 'show', '--id', id)).record;
    const file = rec.files[0];
    ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'story', '--out-dir', out));
    const plan = `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n`;
    ok(cli(dir, 'story', 'edit', '--id', id, '--payload', payload(dir, { plan })));
    assert.deepEqual([ok(cli(dir, 'story', 'size', '--id', id, '--max-tasks', '4')).within, ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'executor')).ok], [true, true]);
    ok(cli(dir, 'story', 'move', '--id', id, '--to', 'in-progress'));
    ok(cli(dir, 'story', 'range', '--id', id, '--start'));
    writeFileSync(join(root, file), 'export const made = true;\n');
    git('add', '--', file);
    git('commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    built[id] = git('rev-parse', 'HEAD');
    ok(cli(dir, 'story', 'range', '--id', id, '--last', 'HEAD'));
    ok(cli(dir, 'story', 'move', '--id', id, '--to', 'review'));
    ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'verifier', '--out-dir', out));
    const shown = ok(cli(dir, 'story', 'show', '--id', id)).record;
    assert.equal(shown.range.at(-1).last, built[id]);
    const verdict = { built: built[id], lines: shown.acceptance.map((line, i) => ({ line, ruling: 'pass', showed: `line ${i + 1} passed` })) };
    const done = ok(cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, verdict)));
    assert.deepEqual([done.record.status, done.failed], ['done', []]);
  };

  // the first build: the stories free of each other
  const first = ok(cli(dir, 'sprint', 'branch', '--id', '1'));
  assert.equal(first.on_branch, false);
  git('switch', first.branch);
  const wave1 = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave1.kind, wave1.sprint_status, wave1.stories.map((s) => s.id)], ['wave', 'planned', ['ST-1', 'ST-3']]);
  assert.deepEqual(wave1.left_out.map((s) => [s.id, s.waits_on]), [['ST-2', ['ST-1']]]);
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'building'));
  for (const s of wave1.stories) buildStory(s.id);
  records();
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-2').record.status, 'ready');

  // the second build starts from the release branch, where the sprint's record still reads planned (D-26)
  git('switch', release.branch);
  assert.equal(cli(dir, 'sprint', 'show', '--id', '1').record.status, 'planned');
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  const second = ok(cli(dir, 'sprint', 'branch', '--id', '1'));
  assert.deepEqual([second.branch, second.on_branch, second.hint], [first.branch, false, undefined]);
  git('switch', second.branch);
  const wave2 = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave2.kind, wave2.sprint_status, wave2.stories.map((s) => s.id), wave2.left_out], ['wave', 'building', ['ST-2'], []]);
  buildStory('ST-2');
  records();
  assert.deepEqual(stepOf(), [true, 'review', 1]);
  return { dir, root, git, ok, release, first, before, built, planned, stepOf, buildStory, records };
}

test('the calls next.md, refine.md, sprint-planning.md and build.md name, run in order from epic intake through two builds, end with every story done, and the step call answering review, so the run ends with the review next', (t) => {
  const { dir, root, git, release, first, before, built } = runToReview(t);

  // the end state: every story done through the result call, with a plan, a result and its one range
  const tip = git('rev-parse', first.branch);
  for (const id of ['ST-1', 'ST-2', 'ST-3']) {
    const rec = cli(dir, 'story', 'show', '--id', id).record;
    assert.equal(rec.status, 'done', id);
    assert.match(rec.plan, /### Task 1/, id);
    assert.match(rec.result, /^1\. pass: .*\n2\. pass: /, id);
    assert.equal(rec.range.length, 1, id);
    assert.deepEqual(readRange(root, tip, rec.range[0]), { ok: true, picks: [built[id]] }, id);
  }
  const subjects = git('log', '--format=%s', `${release.branch}..${first.branch}`).split('\n').sort();
  assert.deepEqual(subjects, ['docs: build sprint 1', 'docs: build sprint 1', 'feat(1-ST-1): add a.mjs', 'feat(1-ST-2): add b.mjs', 'feat(1-ST-3): add c.mjs']);
  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git('ls-files', '--others', '--cached', '--', '*PLAN.md', '.planning/phases'), '');
  assert.deepEqual({ main: git('rev-parse', 'main'), release: git('rev-parse', release.branch) }, before);
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('the command docs say /cad-next refines on the release branch the way next.md does, and name no step no command reaches', () => {
  const docs = {
    COMMANDS: readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8'),
    README: readFileSync(join(ROOT, 'README.md'), 'utf8'),
    guide: readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8'),
  };
  assert.ok(NEXT.indexOf('agile.mjs" release-branch') > -1 && NEXT.indexOf('agile.mjs" release-branch') < NEXT.indexOf('refine.md'));
  for (const [name, text] of Object.entries(docs)) {
    assert.match(text.split('\n').filter((l) => /cad-next/.test(l)).join('\n'), /release branch/, name);
    assert.doesNotMatch(text, /merge-back|merges back|cherry-pick/i, name);
  }
});

/** The sentences of the cad-next lines or of a skill that say something isn't built yet. */
const unbuiltSentences = (text) => text.split(/(?<=\.)\s+|, and /).filter((x) => /built yet/.test(x));

test('the skill, the COMMANDS row, the README and the guide say /cad-next runs the retrospective, and none names a step as not built', () => {
  const row = readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8').split('\n').filter((l) => l.includes('/cad-next')).join('\n');
  const description = /^description: (.*)$/m.exec(SKILL)[1];
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n').filter((l) => l.includes('/cadence:cad-next')).join('\n');
  const guide = readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8').split('\n').filter((l) => l.includes('/cadence:cad-next')).join('\n');
  assert.match(description, /the sprint's review or the retrospective when one is next/);
  assert.match(description, /or the retrospective when one is next/);
  for (const [name, text] of [['skill description', description], ['skill objective', flat(/<objective>[^]*<\/objective>/.exec(SKILL)[0])], ['COMMANDS row', row], ['README', readme], ['guide row', guide]]) {
    assert.match(text, /sprint planning/i, name);
    assert.match(text, /review/i, name);
    assert.match(text, /retrospective/i, name);
    assert.deepEqual(unbuiltSentences(text), [], name);
  }
  assert.match(row, /The retrospective runs once the review has finished, on the release branch\. It shows the sprint's evidence, drafts what went well, what could be better and what to change next for you to approve, puts each change in the backlog, makes a lesson a standing rule only once it has happened in two sprints and shows in a commit, and closes the sprint/);
  for (const text of [readme, guide]) {
    assert.match(text, /When the retrospective is next, it runs on the release branch once the review has finished: it shows the sprint's evidence, drafts what went well, what could be better and what to change next for you to approve, puts each change in the backlog, makes a lesson a standing rule only once it has happened in two sprints and shows in a commit, and closes the sprint/);
  }
  assert.match(row, /The review runs once every story is done or held and shows what the sprint delivered/);
  assert.match(row, /an accepted sprint lands on the release branch/);
  assert.match(row, /you choose between sending it back and fixing it inside the sprint/);
  assert.match(readme, /When the review is next, it shows what the sprint delivered/);
  assert.match(readme, /an accepted sprint lands on the release branch/);
  assert.match(readme, /you choose between sending it back and fixing it inside the sprint/);
  assert.match(guide, /When the review is next, it shows what the sprint delivered/);
  assert.match(guide, /an accepted sprint lands on the release branch/);
  assert.match(guide, /you choose between sending it back and fixing it inside the sprint/);
  assert.match(row, /A build works the next wave of the sprint's stories on the sprint's branch/);
  assert.match(row, /one wave a run/);
  assert.doesNotMatch(row, /later steps aren't built/);
  assert.match(row, /release branch/);
});

test('README, the COMMANDS row and the guide say sprint planning and the build work, and none names the retrospective as not built yet', () => {
  const lines = {
    COMMANDS: readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8'),
    README: readFileSync(join(ROOT, 'README.md'), 'utf8'),
    guide: readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8'),
  };
  assert.match(NEXT, /`sprint-planning`[^]*sprint-planning\.md/);
  assert.match(flat(NEXT), /`retrospective`: Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/retrospective\.md`/);
  assert.match(NEXT, /`build`: Read `\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/build\.md`/);
  for (const [name, text] of Object.entries(lines)) {
    const sentences = text.split('\n').filter((l) => /cad-next/.test(l)).join(' ').split(/(?<=\.)\s+/);
    const unbuilt = sentences.filter((x) => /built yet/.test(x));
    assert.deepEqual(unbuilt.filter((x) => /retrospective/i.test(x)), [], name);
    assert.ok(sentences.some((x) => /sprint planning/i.test(x) && !/built yet/.test(x)), `${name} doesn't say sprint planning works`);
    assert.ok(sentences.some((x) => /\bbuild\b/i.test(x) && /acceptance lines pass/.test(x) && !/built yet/.test(x)), `${name} doesn't say a build works`);
  }
});

/**
 * review.md's steps 0 to 4 on the sprint's branch, run through the calls it makes: where the review stands, the move to in-review, and the read it shows the sprint from.
 * The diff trigger's key is per_plan here, so step 2a fires nothing, and the ask is the test's own answer.
 */
function showReview({ dir, ok }) {
  assert.equal(cli(dir, 'step').step, 'review');
  assert.equal(ok(cli(dir, 'sprint', 'standing', '--id', '1')).standing, 'no-outcome');
  assert.equal(ok(cli(dir, 'sprint', 'show', '--id', '1')).record.status, 'building');
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review'));
  const shown = ok(cli(dir, 'sprint', 'review', '--id', '1'));
  assert.deepEqual(shown.not_done, []);
  return shown;
}

/** review.md's step 5, after "Accepted": the outcome, its commit on the sprint's branch, the release branch and the merge. */
function acceptSprint({ dir, git, ok }) {
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const rel = ok(cli(dir, 'release-branch'));
  git('switch', rel.branch);
  const merged = ok(cli(dir, 'sprint', 'merge-back', '--id', '1'));
  assert.equal(typeof merged.commit, 'string');
  return rel.branch;
}

/** What every case holds at its end: the records tracked and clean, and no phase folder or PLAN.md anywhere. */
function endState({ dir, git }) {
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git('ls-files', '--others', '--cached', '--', '*PLAN.md', '.planning/phases'), '');
}



test('the calls next.md and review.md name, run from epic intake through the review, accept the sprint onto the release branch and leave main where it was', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before, built, planned } = ctx;
  showReview(ctx);
  assert.equal(release.branch, acceptSprint(ctx));
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), release.branch);
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(git('merge-base', '--is-ancestor', built[id], release.branch) || 'held', 'held', id);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['in-review', 'accepted']);
  assert.deepEqual(sprint.done_when, planned);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
});

test('the calls next.md and review.md name, run from epic intake through the review, send back a story another builds on, land the one left and put both at the top of the backlog as ready', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before } = ctx;
  showReview(ctx);
  // the landing's suite runs the user-global test command, which the scratch repository's environment reads from this file
  writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  ignoreScratch(dir);
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const start = ok(cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1'));
  assert.deepEqual([start.going_back, start.accepted.map((s) => s.story), start.release_branch, start.nothing_to_land], [['ST-1', 'ST-2'], ['ST-3'], release.branch, false]);
  git('switch', start.landing_branch);
  ok(cli(dir, 'sprint', 'landing-pick', '--id', '1'));
  ok(cli(dir, 'sprint', 'landing-suite', '--id', '1'));
  git('switch', start.release_branch);
  const finish = ok(cli(dir, 'sprint', 'landing-finish', '--id', '1'));
  assert.equal(typeof finish.commit, 'string');
  git('add', '--', '.planning/agile/');
  git('commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');

  const landed = git('log', '--format=%s', `${before.main}..${release.branch}`).split('\n');
  assert.ok(landed.includes('feat(1-ST-3): add c.mjs'), landed.join('\n'));
  for (const gone of ['feat(1-ST-1): add a.mjs', 'feat(1-ST-2): add b.mjs']) assert.ok(!landed.includes(gone), gone);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.slice(0, 2).map((e) => e.id).sort(), ['ST-1', 'ST-2']);
  for (const e of backlog.slice(0, 2)) assert.equal(e.record.status, 'ready', e.id);
  assert.equal(git('branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(finish.sprint_branch_deleted, true);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['in-review', 'sent-back']);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), release.branch);
  endState(ctx);
});

test('the calls next.md and review.md name, run from epic intake through the review, fix inside the sprint, build the fix story, review again and accept with the fix on the release branch', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before, built, planned, stepOf, buildStory, records } = ctx;
  showReview(ctx);
  // step 8: the user approves one fix story, and the one call makes it, puts it in the sprint and moves the sprint back to building
  const fix = ok(cli(dir, 'sprint', 'fix-story', '--id', '1', '--payload', payload(dir, { delivers: 'the d.mjs piece', acceptance: ['d.mjs runs'], files: ['d.mjs'], builds_on: [], size: 'S' })));
  assert.equal(fix.record.id, 'ST-4');
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review, sprint.stories.at(-1)], ['building', '', 'ST-4']);

  // the fix story's build, on the sprint's branch as the first build was
  assert.equal(ok(cli(dir, 'sprint', 'branch', '--id', '1')).on_branch, true);
  const wave = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave.kind, wave.sprint_status, wave.stories.map((s) => s.id), wave.left_out], ['wave', 'building', ['ST-4'], []]);
  buildStory('ST-4');
  records();
  assert.deepEqual(stepOf(), [true, 'review', 1]);

  // the second review and its acceptance
  showReview(ctx);
  assert.equal(release.branch, acceptSprint(ctx));
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(git('merge-base', '--is-ancestor', built[id], release.branch) || 'held', 'held', id);
  const landed = git('log', '--format=%s', `${before.main}..${release.branch}`).split('\n');
  assert.ok(landed.includes('feat(1-ST-4): add d.mjs'), landed.join('\n'));
  assert.equal(git('merge-base', '--is-ancestor', built['ST-4'], release.branch) || 'held', 'held');
  const accepted = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([accepted.status, accepted.review], ['in-review', 'accepted']);
  assert.deepEqual(accepted.done_when, planned);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
});

/**
 * retrospective.md's calls for a sprint with no retrospective, on the release branch: the branch call, the step call, the read, the lessons read, the write, the records commit, the close and the closed commit.
 * A test can't answer an ask or draft a section, so the three sections and the answer are given in the payload's shape. Returns what the read answered and the Change next lines written.
 */
function runRetrospective({ dir, root, git, ok, release }) {
  const rel = ok(cli(dir, 'release-branch'));
  assert.deepEqual([rel.branch, rel.on_branch], [release.branch, true]);
  assert.deepEqual([ok(cli(dir, 'step')).step, cli(dir, 'step').sprint], ['retrospective', 1]);
  const read = ok(cli(dir, 'sprint', 'retro', '--id', '1'));
  assert.equal(read.written, false);
  assert.deepEqual(ok(cli(dir, 'sprint', 'lessons', '--id', '1')).lessons, []);
  const change = ['Cut a story before the build when two files change together', 'Name the acceptance line a reviewer will check first'];
  ok(cli(dir, 'sprint', 'retro-write', '--id', '1', '--payload', payload(dir, { went_well: ['The waves ran in order'], do_better: ['A story went back late'], change_next: change.map((line) => ({ line })) })));
  // the records commit, with its staged check as retrospective.md orders it: exit 1 means something is staged
  const staged = (...paths) => spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths], { env: ENV(dir) }).status;
  const records = ['.planning/agile/backlog.json', '.planning/agile/sprints/1/retro.json'];
  git('add', '--', ...records);
  assert.equal(staged(...records), 1);
  git('commit', '-q', '-m', 'docs: retrospective for sprint 1', '--', ...records);
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'closed'));
  const closed = ['.planning/agile/sprints/1/sprint.json'];
  git('add', '--', ...closed);
  assert.equal(staged(...closed), 1);
  git('commit', '-q', '-m', 'docs: close sprint 1', '--', ...closed);
  return { read, change };
}

/** What both runs hold at their end: the sprint closed, no retrospective next, the release branch's two docs commits over its tip, and main where it was. */
function closedEnd(ctx, { read, change }) {
  const { dir, git, ok, release, before } = ctx;
  assert.equal(ok(cli(dir, 'sprint', 'show', '--id', '1')).record.status, 'closed');
  const after = ok(cli(dir, 'step'));
  assert.notEqual(after.step, 'retrospective');
  assert.equal(after.sprint, undefined);
  const tail = (n) => git('log', '-1', '--format=%s', `${release.branch}~${n}`);
  assert.deepEqual([git('symbolic-ref', '--short', 'HEAD'), tail(0), tail(1)], [release.branch, 'docs: close sprint 1', 'docs: retrospective for sprint 1']);
  assert.deepEqual(JSON.parse(git('show', `${release.branch}:.planning/agile/sprints/1/sprint.json`)).status, 'closed');
  assert.equal(JSON.parse(git('show', `${release.branch}~1:.planning/agile/sprints/1/retro.json`)).change_next.length, change.length);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
}

test('the calls next.md, review.md and retrospective.md name, run from epic intake through the retrospective, close an accepted sprint on the release branch with two docs commits and put its two Change next items at the bottom of the backlog', (t) => {
  const ctx = runToReview(t);
  const { dir, ok } = ctx;
  showReview(ctx);
  acceptSprint(ctx);
  const run = runRetrospective(ctx);
  // the Evidence the read showed: each story's acceptance lines passed, and a commit count for each
  assert.deepEqual(run.read.evidence.stories.map((s) => s.id), ['ST-1', 'ST-2', 'ST-3']);
  for (const s of run.read.evidence.stories) {
    assert.deepEqual(s.acceptance.lines.map((l) => l.ruling), ['pass', 'pass'], s.id);
    assert.equal(s.commits, 1, s.id);
  }
  assert.equal(run.read.evidence.sent_back, null);
  closedEnd(ctx, run);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.map((e) => e.record.name ?? e.record.line), run.change);
  for (const e of backlog) assert.deepEqual([e.kind, e.record.epic ?? '', e.record.stories ?? []], ['item', '', []], e.id);
});

test('the calls next.md, review.md and retrospective.md name, run from epic intake through the retrospective, close a sent-back sprint and leave the stories that went back ready above the two Change next items', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before } = ctx;
  showReview(ctx);
  writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  ignoreScratch(dir);
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const start = ok(cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1'));
  git('switch', start.landing_branch);
  ok(cli(dir, 'sprint', 'landing-pick', '--id', '1'));
  ok(cli(dir, 'sprint', 'landing-suite', '--id', '1'));
  git('switch', start.release_branch);
  ok(cli(dir, 'sprint', 'landing-finish', '--id', '1'));
  git('add', '--', '.planning/agile/');
  git('commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');
  const run = runRetrospective(ctx);
  assert.deepEqual(run.read.evidence.sent_back.went_back, ['ST-1', 'ST-2']);
  closedEnd(ctx, run);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['closed', 'sent-back']);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.slice(0, 2).map((e) => e.id).sort(), ['ST-1', 'ST-2']);
  for (const e of backlog.slice(0, 2)) assert.equal(e.record.status, 'ready', e.id);
  assert.deepEqual(backlog.slice(2).map((e) => e.record.name ?? e.record.line), run.change);
  assert.equal(before.main, git('rev-parse', 'main'));
  assert.equal(release.branch, git('symbolic-ref', '--short', 'HEAD'));
});
