// Zero-dep tests for /cad-release: the skill's probe, the order of release.md's calls, that the version is typed and never suggested, what the file must not name, and the docs that list the command.
// Run: node --test tests/agile-release-run.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS, flagNames } from '../cadence-core/bin/lib/arg-contract.mjs';
import { agileDir, epicsDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { agileCli, agileEnv, answerSetup, fileTree, ignoreScratch, nameRelease, payloadFile, scratch } from './planning.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REL = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'release.md'), 'utf8');
const SKILL = readFileSync(join(ROOT, 'skills', 'cad-release', 'SKILL.md'), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
/** One of the workflow's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REL);
  assert.ok(m, `release.md has no step ${name}`);
  return m[1];
};
/** Every agile.mjs call line the workflow names, as its subcommand and the flags on the line. */
const callLines = () => REL.split('\n').filter((l) => l.includes('agile.mjs"')).map((l) => {
  const m = /agile\.mjs" (release-branch|[a-z-]+ [a-z-]+)/.exec(l);
  assert.ok(m, `not a call line: ${l}`);
  return { call: m[1], flags: [...l.matchAll(/\s(--[a-z-]+)/g)].map((f) => f[1]) };
});

test('the skill runs the trace ignore --check probe before its workflow, stops on agile-needs-converting with detail and hint, and holds one line naming /cad-milestone for any other answer', () => {
  const process = SKILL.slice(SKILL.indexOf('<process>'));
  const probe = process.indexOf('planning.mjs" trace ignore --check --root .');
  assert.ok(probe > 0, 'the skill names no probe');
  assert.ok(probe < process.indexOf('Execute the release workflow'), 'the workflow runs before the probe');
  const text = flat(process);
  assert.match(text, /On reason `agile-path`, go on/);
  assert.match(text, /On reason `agile-needs-converting`, stop with the answer's `detail` and `hint`, one line each, and nothing after them/);
  assert.match(text, /Any other answer is a project that isn't on the agile path: stop with this line and nothing after it: "[^"]*`\/cad-milestone`\.?"/);
  assert.match(SKILL, /^name: cad-release$/m);
  assert.match(SKILL, /^argument-hint: ""$/m);
  assert.match(SKILL, /@\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/release\.md/);
  assert.match(text, /send one `PushNotification`/);
});

test('the agile.mjs calls the workflow names come in order: release-branch, release gather, release write, release merge, release tag, release close', () => {
  const calls = callLines().map((c) => c.call);
  assert.deepEqual(calls, ['release-branch', 'release gather', 'release write', 'release merge', 'release tag', 'release close']);
});

test('the version is the release branch\'s: step 1 holds it, the version step asks nothing, and the file holds no version text to suggest', () => {
  assert.match(flat(step('branch')), /Hold that `branch` as the release branch's name and the answer's `version` as the release's version/);
  const version = flat(step('version'));
  assert.match(version, /Ask nothing: the version was named when the release branch was made, and a release ships under its branch's version only/);
  assert.doesNotMatch(version, /\?/);
  assert.doesNotMatch(REL, /\b\d+\.\d+(\.\d+)?\b/);
  assert.doesNotMatch(REL, /agile\.mjs" release [a-z]+ --version [^'\s]/);
  assert.equal(REL.split('\n').filter((l) => /--version/.test(l) && l.includes('agile.mjs"')).every((l) => l.includes("--version '<version>'")), true);
});

test('every git switch the file names carries --no-overwrite-ignore', () => {
  const named = [...REL.matchAll(/git\s+switch\s+(\S+)/g)].map((m) => m[1]);
  assert.ok(named.length >= 2);
  assert.deepEqual(named.filter((a) => a !== '--no-overwrite-ignore'), []);
});

test('the release branch comes first and a switch is made only when on_branch is false, then the switch to main follows the commit and precedes the merge', () => {
  const branch = flat(step('branch'));
  assert.match(branch, /switch only when the answer's `on_branch` is false: run `git switch --no-overwrite-ignore '<branch>'` with the answer's `branch` single-quoted/);
  assert.match(branch, /if git refuses, print what git said and end, having asked and written nothing/);
  assert.ok(REL.indexOf('<step name="commit">') > REL.indexOf('agile.mjs" release write'));
  assert.ok(REL.indexOf('<step name="main">') > REL.indexOf('<step name="commit">') && REL.indexOf('<step name="main">') < REL.indexOf('agile.mjs" release merge'));
  assert.match(flat(step('main')), /git switch --no-overwrite-ignore '<main>'/);
  assert.match(flat(step('commit')), /Unless it is false, stage and commit the release's folder, by path\. The message is `docs: release <version>`/);
});

test('an empty gather ends the run without a question', () => {
  assert.match(flat(step('gather')), /When `epics` lists no story, say nothing has been accepted since the last release and end, having asked nothing/);
});

test('the gather step sends an unfinished release to the resume, names merge, tag and close as its next call and asks for no version', () => {
  const gather = flat(step('gather'));
  assert.match(gather, /When the answer's `unfinished` isn't null, an earlier run wrote a release and stopped/);
  for (const next of ['merge', 'tag', 'close']) assert.match(gather, new RegExp(`\`${next}\``));
  assert.match(gather, /ask for no version, go to the `resume` step/);
  assert.match(flat(step('resume')), /ask for no version: it is the unfinished one's/);
  assert.match(flat(step('resume')), /Gather and write nothing new/);
  assert.ok(REL.indexOf('<step name="resume">') > REL.indexOf('<step name="close">'));
});

test('on the resume path the commit comes before the switch to main and the switch before the first call, the switch names unfinished.main and the count is unfinished.stories', () => {
  const resume = flat(step('resume'));
  const at = (re) => { const m = re.exec(resume); assert.ok(m, `resume has no ${re}`); return m.index; };
  const commit = at(/Make step 6 again with that version/);
  const toMain = at(/Switch to the branch `unfinished\.main` names, single-quoted, as step 7 does, never a name of your own/);
  const first = at(/Go on from the call `next` names: for `merge`, step 8, step 9 and step 10; for `tag`, step 9 and step 10; for `close`, step 10/);
  assert.ok(commit < toMain && toMain < first);
  assert.match(resume, /A commit with nothing to commit is no failure/);
  assert.match(resume, /its story count from `unfinished\.stories`, or from the record the re-cut wrote/);
  assert.match(resume, /takes the version as `unfinished\.version`, single-quoted/);
});

test('release write is named on the resume path only after a release merge refusal that names the re-cut, and only once', () => {
  const resume = flat(step('resume'));
  const merge = resume.indexOf('When `release merge` is refused `release-changed`');
  assert.ok(merge > 0, 'the re-cut arm is missing');
  const writes = [...resume.matchAll(/release write|step 5's call/g)].map((m) => m.index);
  assert.ok(writes.length >= 1 && writes.every((i) => i > merge), 'a write is named before the refusal');
  assert.match(resume, /switch back to the release branch held from step 1 with `git switch --no-overwrite-ignore '<branch>'`, make step 5's call with the unfinished version, make step 6 again, and go on from step 7/);
  assert.match(resume, /a second `release-changed` prints `detail` and `hint` and ends/);
  assert.doesNotMatch(flat(step('merge') + step('tag') + step('close')), /release write|re-cut/);
});

test('the file names no git push, no epic close, no release-bump and no CHANGELOG, and no size as a time, and the close is its only push', () => {
  for (const [what, re] of [['a push', /git\s+push/], ['an epic close', /epic close/], ['release-bump', /release-bump/], ['a CHANGELOG', /CHANGELOG/], ['a time', /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i]]) {
    assert.doesNotMatch(REL, re, `release.md names ${what}`);
    assert.doesNotMatch(SKILL, re, `the skill names ${what}`);
  }
  assert.match(flat(step('report')), /that main and the tag aren't pushed and `\/cad-land` pushes them/);
  assert.match(flat(REL.slice(0, REL.indexOf('<process>'))), /The branch's delete on the remote is the only push/);
});

test('a finished release found at step 1 goes straight to the close, and with no release open the run ends having asked nothing', () => {
  const branch = flat(step('branch'));
  assert.match(branch, /On `ok:false` with reason `release-branch-released`, the version is tagged and only its close is left: hold the answer's `version`, go to step 10 with it, then step 12, and end/);
  assert.match(branch, /On `ok:false` with reason `release-version-unanswered`, say no release is open, so there is nothing to release, and end/);
  assert.match(flat(step('close')), /Delete the release branch on its remote and here, and clear its name/);
});

test('every agile.mjs call the file names is a row of CONTRACTS, with the flags the row declares', () => {
  const rows = CONTRACTS['agile.mjs'];
  for (const { call, flags } of callLines()) {
    assert.ok(Object.prototype.hasOwnProperty.call(rows, call), `${call} is no CONTRACTS row`);
    const allowed = [...flagNames(rows['*']), ...flagNames(rows[call])];
    for (const f of flags) assert.ok(allowed.includes(f), `${call} names ${f}, which its row doesn't declare`);
  }
  assert.equal(callLines().filter((c) => c.call !== 'release-branch' && c.call !== 'release gather').every((c) => c.flags.includes('--version')), true);
});

// ---- the docs that list the command ----

const ROW = readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8').split('\n').find((l) => l.startsWith('| `/cad-release'));
const PARAGRAPH = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('`/cadence:cad-release`'));
// docs/ is the cadence-docs clone at .github/docs-pin
const GUIDE = readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8').split('\n').find((l) => l.startsWith('| `/cadence:cad-release`'));

test('the /cad-release row of COMMANDS.md, the README paragraph and the guide row each name the branch\'s version, main, the tag and the branch\'s delete, say what is pushed and name /cad-land', () => {
  assert.ok(ROW, 'COMMANDS.md has no /cad-release row');
  assert.ok(PARAGRAPH, 'the README has no /cadence:cad-release paragraph');
  assert.ok(GUIDE, 'the guide has no /cadence:cad-release row');
  for (const [where, text] of [['COMMANDS.md', ROW], ['README.md', PARAGRAPH], ['the guide', GUIDE]]) {
    assert.match(text, /under the version its release branch was named for/, where);
    assert.match(text, /merges the release branch into main/, where);
    assert.match(text, /tags that commit/, where);
    assert.match(text, /deletes the release branch here and on its remote/, where);
    assert.match(text, /The remote branch's delete is its only push, and `\/(cadence:)?cad-land` pushes main and the tag/, where);
    assert.match(text, /Unfinished epics stay open/, where);
    assert.doesNotMatch(text, /merge-back|merges back|cherry-pick/i, where);
    assert.doesNotMatch(text, /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i, where);
  }
  // what the docs promise is what the workflow does: no version is asked, the tag is made and the branch is deleted
  assert.match(flat(step('version')), /Ask nothing/);
  assert.match(REL, /agile\.mjs" release tag/);
  assert.match(REL, /agile\.mjs" release close/);
});

// ---- the run: epic intake through two releases on one scratch repository with no remote ----

const gitIn = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).trim();
const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
const ids = (record) => record.epics.flatMap((e) => e.stories.map((x) => x.id));

/**
 * The repository on main with Lending's epic taken in (four items naming requirement IDs), the release branch made, and the first three items cut into the ready stories ST-1, ST-2 and ST-3,
 * as epic intake and refinement leave it. Each sprint is one story, so sprint N holds ST-N.
 */
function world(t) {
  const dir = answerSetup(join(scratch('cad-release-run-', t), '.planning'));
  nameRelease(dir, 'release/v1.0.0');
  const root = dirname(dir);
  const git = (...args) => gitIn(root, ...args);
  writeFileSync(join(root, 'no-global.json'), JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  ignoreScratch(dir);
  ok(agileCli(dir, 'start'));
  const items = [
    { name: 'Catalog', done_when: ['a book is listed'], requirements: ['CAT-01'] },
    { name: 'Loans', done_when: ['a loan is recorded'], requirements: ['LOAN-01'] },
    { name: 'Returns', done_when: ['a return is recorded'], requirements: ['RET-01', 'RET-02'] },
    { name: 'Fines', done_when: ['a fine is charged'], requirements: ['FINE-01'] },
  ];
  ok(agileCli(dir, 'epic', 'intake', '--payload', payloadFile(dir, { name: 'Lending', outcome: 'A reader can borrow a book', items })));
  git('add', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  git('commit', '-q', '-m', 'docs: add epic E-01', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  const release = ok(agileCli(dir, 'release-branch'));
  git('switch', release.branch);
  const half = (name) => ({ delivers: `the ${name} piece`, acceptance: [`${name}.mjs runs`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
  const cuts = { 'BL-1': 'catalog', 'BL-2': 'loans', 'BL-3': 'returns' };
  for (const [id, name] of Object.entries(cuts)) {
    const cut = ok(agileCli(dir, 'backlog', 'cut', '--id', id, '--payload', payloadFile(dir, { stories: [half(name)] })));
    ok(agileCli(dir, 'story', 'move', '--id', cut.record[0].id, '--to', 'ready'));
  }
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('switch', 'main');
  return { dir, root, git, release: release.branch };
}

/** The release branch, made and switched to when HEAD is elsewhere, as the first step of release.md and retrospective.md does it. */
function onRelease(w) {
  const got = ok(agileCli(w.dir, 'release-branch'));
  if (!got.on_branch) w.git('switch', '--no-overwrite-ignore', got.branch);
  return got.branch;
}

/** Sprint `n` of story ST-n, planned on the release branch, then built on its own branch to the last commit; the sprint is left building there and HEAD is back on the release branch. Returns the sprint's branch. */
function buildSprint(w, n) {
  const { dir, root, git } = w;
  onRelease(w);
  const id = `ST-${n}`;
  const checked = ok(agileCli(dir, 'sprint', 'ready', '--set', id));
  ok(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { epic: checked.epic, stories: checked.stories })));
  git('add', '--', '.planning/agile/backlog.json', `.planning/agile/sprints/${n}/`);
  git('commit', '-q', '-m', `docs: plan sprint ${n}`, '--', '.planning/agile/backlog.json', `.planning/agile/sprints/${n}/`);
  const branch = ok(agileCli(dir, 'sprint', 'branch', '--id', String(n))).branch;
  git('switch', branch);
  ok(agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'building'));
  const file = ok(agileCli(dir, 'story', 'show', '--id', id)).record.files[0];
  ok(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { plan: `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n` })));
  ok(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress'));
  ok(agileCli(dir, 'story', 'range', '--id', id, '--start'));
  writeFileSync(join(root, file), 'export const made = true;\n');
  git('add', '--', file);
  git('commit', '-q', '-m', `feat(${n}-${id}): add ${file}`);
  ok(agileCli(dir, 'story', 'range', '--id', id, '--last', 'HEAD'));
  ok(agileCli(dir, 'story', 'move', '--id', id, '--to', 'review'));
  const shown = ok(agileCli(dir, 'story', 'show', '--id', id)).record;
  const done = ok(agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: git('rev-parse', 'HEAD'), lines: shown.acceptance.map((line) => ({ line, ruling: 'pass', showed: `${line} passed` })) })));
  assert.equal(done.record.status, 'done');
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', `docs: build sprint ${n}`, '--', '.planning/agile');
  git('switch', w.release);
  return branch;
}

/** Sprint `n` taken from building to closed: reviewed and accepted on its branch, merged into the release branch, given a retrospective and closed, each commit as review.md and retrospective.md make it. HEAD ends on main. */
function finishSprint(w, n, branch) {
  const { dir, git } = w;
  git('switch', branch);
  ok(agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'in-review'));
  ok(agileCli(dir, 'sprint', 'outcome', '--id', String(n), '--to', 'accepted'));
  git('add', '--', '.planning/agile');
  git('commit', '-q', '-m', `docs: review sprint ${n}`, '--', '.planning/agile');
  git('switch', w.release);
  ok(agileCli(dir, 'sprint', 'merge-back', '--id', String(n)));
  // the retrospective, on the release branch
  onRelease(w);
  assert.deepEqual([ok(agileCli(dir, 'step')).step, agileCli(dir, 'step').sprint], ['retrospective', n]);
  assert.equal(ok(agileCli(dir, 'sprint', 'retro', '--id', String(n))).written, false);
  ok(agileCli(dir, 'sprint', 'lessons', '--id', String(n)));
  ok(agileCli(dir, 'sprint', 'retro-write', '--id', String(n), '--payload', payloadFile(dir, { went_well: ['The story was small'], do_better: [], change_next: [] })));
  const paths = ['.planning/agile/backlog.json', `.planning/agile/sprints/${n}/retro.json`];
  git('add', '--', ...paths);
  git('commit', '-q', '-m', `docs: retrospective for sprint ${n}`, '--', ...paths);
  ok(agileCli(dir, 'sprint', 'move', '--id', String(n), '--to', 'closed'));
  const closed = `.planning/agile/sprints/${n}/sprint.json`;
  git('add', '--', closed);
  git('commit', '-q', '-m', `docs: close sprint ${n}`, '--', closed);
  git('switch', 'main');
}

/** release.md's calls in its order: the release branch, whose version the release ships under, the gather, the write, the commit, the switch to main, the merge, the tag and the close. */
function cutRelease(w, version) {
  const calls = [];
  const cli = (...args) => { calls.push(args.slice(0, 2).join(' ')); return ok(agileCli(w.dir, ...args)); };
  const got = cli('release-branch');
  assert.equal(got.version, version);
  if (!got.on_branch) w.git('switch', '--no-overwrite-ignore', got.branch);
  const gathered = cli('release', 'gather');
  assert.equal(gathered.unfinished, null);
  assert.ok(gathered.epics.length > 0, 'the gather lists no story');
  const written = cli('release', 'write', '--version', version);
  const folder = `.planning/agile/releases/${version}/`;
  w.git('add', '--', folder);
  w.git('commit', '-q', '-m', `docs: release ${version}`, '--', folder);
  w.git('switch', '--no-overwrite-ignore', written.main);
  const merged = cli('release', 'merge', '--version', version);
  const tagged = cli('release', 'tag', '--version', version);
  const closed = cli('release', 'close', '--version', version);
  return { calls, gathered, written, merged, tagged, closed };
}

test('one run from epic intake through two releases: the first ships the two finished sprints and leaves the third out, its branch is deleted, and the second ships the third from a branch of its own', (t) => {
  const w = world(t);
  const { dir, git } = w;
  const epicBytes = () => fileTree(epicsDir(agileDir(dir)));
  const rec = (version) => JSON.parse(git('show', `main:.planning/agile/releases/${version}/release.json`));
  for (const n of [1, 2]) finishSprint(w, n, buildSprint(w, n));
  // the third sprint is built and left building: its story is done, but its review hasn't happened
  const third = buildSprint(w, 3);
  assert.equal(JSON.parse(git('show', `${w.release}:.planning/agile/sprints/3/sprint.json`)).status, 'planned');
  const epicsBefore = epicBytes();
  assert.ok(epicsBefore && Object.keys(epicsBefore).length > 0);
  const doneOfFinished = [1, 2].flatMap((n) => ok(agileCli(dir, 'sprint', 'show', '--id', String(n))).record.stories).filter((id) => ok(agileCli(dir, 'story', 'show', '--id', id)).record.status === 'done');
  assert.deepEqual(doneOfFinished, ['ST-1', 'ST-2']);
  git('switch', 'main');

  // release 1.0.0
  const before = git('rev-parse', 'main');
  const first = cutRelease(w, 'v1.0.0');
  assert.deepEqual(first.calls, ['release-branch', 'release gather', 'release write', 'release merge', 'release tag', 'release close']);
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'main');
  // AC1: the record lists exactly the finished sprints' done stories, main's tip is a merge commit naming the version, and the tag is annotated with the notes
  assert.deepEqual(ids(rec('v1.0.0')), doneOfFinished);
  assert.deepEqual(ids(first.written.record), doneOfFinished);
  const tip = git('rev-parse', 'main');
  assert.equal(git('rev-list', '--parents', '-n', '1', 'main').split(' ').length, 3);
  assert.equal(git('rev-parse', 'main^1'), before);
  assert.match(git('log', '-1', '--format=%s', 'main'), /1\.0\.0/);
  assert.equal(git('cat-file', '-t', 'v1.0.0'), 'tag');
  assert.equal(git('rev-parse', 'v1.0.0^{commit}'), tip);
  const notes = ok(agileCli(dir, 'release', 'notes', '--version', 'v1.0.0')).text;
  assert.equal(git('tag', '-l', '--format=%(contents)', 'v1.0.0').trimEnd(), notes.trimEnd());
  assert.equal(git('for-each-ref', 'refs/remotes'), '');
  assert.deepEqual(epicBytes(), epicsBefore);
  // AC2: the release branch is gone and no release is open; the next one gets a branch of its own from main's merge commit
  assert.equal(git('branch', '--list', w.release), '');
  assert.equal(agileCli(dir, 'release-branch').reason, 'release-version-unanswered');
  const next = ok(agileCli(dir, 'release-branch', '--version', 'v1.1.0'));
  assert.deepEqual([next.branch, git('rev-parse', next.branch)], ['release/v1.1.0', tip]);
  w.release = next.branch;
  // AC3: shipped is the first release's IDs and open is the rest of the epic's and the items' IDs; the list was not empty
  assert.deepEqual(first.gathered.requirements, { shipped: ['CAT-01', 'LOAN-01'], open: ['FINE-01', 'RET-01', 'RET-02'] });
  assert.ok(first.gathered.requirements.shipped.length > 0 && first.merged.merged === true && first.tagged.made === true);

  // the third sprint is finished the same way, then release 1.1.0
  finishSprint(w, 3, third);
  const second = cutRelease(w, 'v1.1.0');
  assert.deepEqual(ids(rec('v1.1.0')), ['ST-3']);
  assert.deepEqual(ids(rec('v1.0.0')), doneOfFinished);
  assert.equal(git('branch', '--list', 'release/*'), '');
  assert.equal(git('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'main'));
  assert.equal(git('rev-parse', 'v1.0.0^{commit}'), tip);
  assert.deepEqual(second.gathered.requirements, { shipped: ['CAT-01', 'LOAN-01', 'RET-01', 'RET-02'], open: ['FINE-01'] });
  assert.equal(git('for-each-ref', 'refs/remotes'), '');
  assert.deepEqual(epicBytes(), epicsBefore);
});
