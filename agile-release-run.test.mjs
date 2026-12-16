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

test('the skill runs the release workflow and calls for a notification before a question', () => {
  const text = flat(SKILL.slice(SKILL.indexOf('<process>')));
  assert.match(SKILL, /^name: cad-release$/m);
  assert.match(SKILL, /^argument-hint: ""$/m);
  assert.match(SKILL, /@\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/release\.md/);
  assert.match(text, /Before you ask[^.]*one `PushNotification`/);
});

test('the agile.mjs calls the workflow names come in order: release-branch, release gather, release files, release write, release merge, release tag, release close', () => {
  const calls = callLines().map((c) => c.call);
  assert.deepEqual(calls, ['release-branch', 'release gather', 'release files', 'release write', 'release merge', 'release tag', 'release close']);
});

test('release takes its version from the branch without asking or suggesting one', () => {
  assert.match(step('branch'), /`branch` and `version`/);
  assert.doesNotMatch(REL, /- (?:header|question):|\b\d+\.\d+(\.\d+)?\b/);
  assert.deepEqual(REL.match(/--version [^\n]+/g), Array(5).fill("--version '<version>'"));
});

test('every git switch the file names carries --no-overwrite-ignore', () => {
  const named = [...REL.matchAll(/git\s+switch\s+(\S+)/g)].map((m) => m[1]);
  assert.ok(named.length >= 2);
  assert.deepEqual(named.filter((a) => a !== '--no-overwrite-ignore'), []);
});

test('release commits the record by path before switching to main and merging', () => {
  assert.match(flat(step('branch')), /on_branch` is false[^]*git switch --no-overwrite-ignore '<branch>'[^]*refuses[^]*end/);
  assert.match(REL, /release write --version[^]*planning\.commit_docs` is false[^]*git-guard\.md[^]*config\.mjs" get planning\.commit_docs[^]*git add -- \.planning\/agile\/releases\/<version>\//);
  assert.match(REL, /git commit -m "docs: release <version>" -- \.planning\/agile\/releases\/<version>\/[^]*git diff --cached --quiet -- \.planning\/agile\/releases\/<version>\/[^]*git switch --no-overwrite-ignore '<main>'[^]*release merge/);
  assert.match(step('merge'), /git refuses[^.]*end/);
});

test('an unfinished release resumes at its recorded step before the empty release check', () => {
  const gather = flat(step('gather'));
  assert.match(gather, /`unfinished`[^]*`next`[^]*`merge`: \*\*Commit\*\*[^]*`version`[^]*`main`[^]*`tag`: \*\*Tag\*\*[^]*`close`: \*\*Close\*\*/);
  assert.match(gather, /`close`[^]*`epics` is empty[^.]*end/);
  assert.doesNotMatch(gather, /release write/);
});

test('only a changed release gets one more write and merge', () => {
  assert.match(flat(step('merge')), /release-changed[^]*git switch --no-overwrite-ignore '<branch>'[^]*\*\*write\*\*[^]*\*\*Commit\*\*[^]*\*\*Merge\*\*[^]*once[^]*second time[^]*end/);
});

test('a tagged branch goes to close, with a retry on wrong-branch and a stop when no release is open', () => {
  assert.match(flat(step('branch')), /release-branch-released[^]*\*\*Close\*\*[^]*release-version-unanswered[^]*end/);
  assert.match(flat(step('close')), /wrong-branch[^]*git switch[^]*again[^]*ok:false[^]*end/);
});

test('the file names no git push, no epic close and no CHANGELOG, and no size as a time, and the close is its only push', () => {
  for (const [what, re] of [['a push', /git\s+push/], ['an epic close', /epic close/], ['a CHANGELOG', /CHANGELOG/], ['a time', /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i]]) {
    assert.doesNotMatch(REL, re, `release.md names ${what}`);
    assert.doesNotMatch(SKILL, re, `the skill names ${what}`);
  }
  assert.match(flat(step('report')), /main branch and the tag[^]*\/cad-land/);
  assert.match(flat(REL), /Nothing is pushed except[^.]*removal[^.]*branch/);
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
const PARAGRAPH = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n').find((l) => !l.startsWith('|') && l.includes('`/cadence:cad-release`'));
// docs/ is the cadence-docs clone at .github/docs-pin
const GUIDE = readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8').split('\n').find((l) => l.startsWith('| `/cadence:cad-release`'));

test('the /cad-release row of COMMANDS.md, the README paragraph and the guide row each name the branch\'s version, main, the tag and the branch\'s delete, say what is pushed and name /cad-land', () => {
  assert.ok(ROW, 'COMMANDS.md has no /cad-release row');
  assert.ok(PARAGRAPH, 'the README has no /cadence:cad-release paragraph');
  assert.ok(GUIDE, 'the guide has no /cadence:cad-release row');
  assert.match(ROW, /release branch into main[^]*tags the merge commit[^]*deletes the release branch[^]*only push[^]*\/cad-land/);
  assert.match(GUIDE, /under the version their branch was named for/);
  assert.match(GUIDE, /deletes the branch here and on its remote/);
  assert.match(PARAGRAPH, /Nothing is pushed until `\/cadence:cad-land`, apart from the release branch's delete on the remote/);
  for (const [where, text] of [['README.md', PARAGRAPH], ['the guide', GUIDE]]) {
    assert.match(text, /merges that (?:branch )?into (?:the )?main/, where);
    assert.match(text, /tags (?:it|the merge) with notes made from the stories/, where);
    assert.match(text, /`\/cadence:cad-land`/, where);
    assert.doesNotMatch(text, /merge-back|merges back|cherry-pick/i, where);
    assert.doesNotMatch(text, /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i, where);
  }
  assert.match(REL, /agile\.mjs" release tag/);
  assert.match(REL, /agile\.mjs" release close/);
});

// ---- the run: epic intake through two releases on one scratch repository with no remote ----

const gitIn = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).trim();
const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
const ids = (record) => record.epics.flatMap((e) => e.stories.map((x) => x.id));

// One story per sprint makes it clear which requirements ship with each release.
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

/** release.md's calls in its order: the release branch, whose version the release ships under, the gather, the files and their commit, the write, the record's commit, the switch to main, the merge, the tag and the close. */
function cutRelease(w, version) {
  const calls = [];
  const cli = (...args) => { calls.push(args.slice(0, 2).join(' ')); return ok(agileCli(w.dir, ...args)); };
  const got = cli('release-branch');
  assert.equal(got.version, version);
  if (!got.on_branch) w.git('switch', '--no-overwrite-ignore', got.branch);
  const gathered = cli('release', 'gather');
  assert.equal(gathered.unfinished, null);
  assert.ok(gathered.epics.length > 0, 'the gather lists no story');
  const filed = cli('release', 'files', '--version', version);
  const beforeFiles = w.git('rev-parse', 'HEAD');
  if (filed.files.length > 0) {
    w.git('add', '--', ...filed.files);
    let staged = true;
    try { w.git('diff', '--cached', '--quiet', '--', ...filed.files); staged = false; } catch { /* a non-zero exit means something is staged */ }
    if (staged) w.git('commit', '-q', '-m', `chore: set release ${version} files`, '--', ...filed.files);
  }
  const filesAt = w.git('rev-parse', 'HEAD');
  const written = cli('release', 'write', '--version', version);
  const folder = `.planning/agile/releases/${version}/`;
  w.git('add', '--', folder);
  w.git('commit', '-q', '-m', `docs: release ${version}`, '--', folder);
  w.git('switch', '--no-overwrite-ignore', written.main);
  const merged = cli('release', 'merge', '--version', version);
  const tagged = cli('release', 'tag', '--version', version);
  const closed = cli('release', 'close', '--version', version);
  return { calls, gathered, filed, beforeFiles, filesAt, written, merged, tagged, closed };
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
  assert.deepEqual(first.calls, ['release-branch', 'release gather', 'release files', 'release write', 'release merge', 'release tag', 'release close']);
  // the setting is off: no file is listed, no commit is made, and the record's cut is the branch's tip as it was
  assert.deepEqual([first.filed.files, first.filesAt === first.beforeFiles, first.written.record.cut_at === first.filesAt], [[], true, true]);
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'main');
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
  assert.equal(git('branch', '--list', w.release), '');
  assert.equal(agileCli(dir, 'release-branch').reason, 'release-version-unanswered');
  const next = ok(agileCli(dir, 'release-branch', '--version', 'v1.1.0'));
  assert.deepEqual([next.branch, git('rev-parse', next.branch)], ['release/v1.1.0', tip]);
  w.release = next.branch;
  assert.deepEqual(first.gathered.requirements, { shipped: ['CAT-01', 'LOAN-01'], open: ['FINE-01', 'RET-01', 'RET-02'] });
  assert.ok(first.gathered.requirements.shipped.length > 0 && first.merged.merged === true && first.tagged.made === true);

  // the third sprint is finished the same way, then release 1.1.0, whose branch holds a package.json and a changelog and whose repository turns git.release_files on
  finishSprint(w, 3, third);
  git('switch', w.release);
  writeFileSync(join(w.root, 'package.json'), '{\n  "name": "toolshed",\n  "version": "1.0.0"\n}\n');
  writeFileSync(join(w.root, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n- Returns are recorded.\n\n## [1.0.0] - 2026-01-02\n\n- Loans.\n');
  git('add', '--', 'package.json', 'CHANGELOG.md');
  git('commit', '-q', '-m', 'chore: add the manifest and the changelog', '--', 'package.json', 'CHANGELOG.md');
  git('switch', 'main');
  const config = join(dir, 'config.json');
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, `${JSON.stringify({ ...settings, git: { ...settings.git, release_files: true } }, null, 2)}\n`);
  const second = cutRelease(w, 'v1.1.0');
  assert.deepEqual(ids(rec('v1.1.0')), ['ST-3']);
  // the files were set and committed before the record, so the record's cut, the merge and the tag hold them
  assert.deepEqual([second.filed.files, second.filed.changed], [['package.json', 'CHANGELOG.md'], ['package.json', 'CHANGELOG.md']]);
  assert.equal(JSON.parse(git('show', 'v1.1.0:package.json')).version, '1.1.0');
  assert.match(git('show', 'v1.1.0:CHANGELOG.md'), /## \[Unreleased\]\n\n## \[1\.1\.0\] - \d{4}-\d{2}-\d{2}\n\n- Returns are recorded\.\n\n## \[1\.0\.0\] - 2026-01-02/);
  assert.notEqual(second.filesAt, second.beforeFiles);
  assert.equal(git('log', '-1', '--format=%s', second.filesAt), 'chore: set release v1.1.0 files');
  assert.equal(rec('v1.1.0').cut_at, second.filesAt);
  assert.deepEqual(ids(rec('v1.0.0')), doneOfFinished);
  assert.equal(git('branch', '--list', 'release/*'), '');
  assert.equal(git('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'main'));
  assert.equal(git('rev-parse', 'v1.0.0^{commit}'), tip);
  assert.deepEqual(second.gathered.requirements, { shipped: ['CAT-01', 'LOAN-01', 'RET-01', 'RET-02'], open: ['FINE-01'] });
  assert.equal(git('for-each-ref', 'refs/remotes'), '');
  assert.deepEqual(epicBytes(), epicsBefore);
});
