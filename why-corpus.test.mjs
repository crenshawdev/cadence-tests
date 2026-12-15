import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildCommitIndex, resolveCommit, readArtifact, readAdjudications, rangeMembers,
  findPruneCommits, parsePruneRecords, PRUNE_ARGV,
  buildRecoveredIndex, mergeCommitIndexes, readPhaseRecords, closeOver,
  buildTaskIndex, buildStoryIndex, storyDetails, touchedPaths,
} from '../cadence-core/bin/lib/why-corpus.mjs';
import {
  decisionsFor, declaringTasks, parseCommitRows, parseDeviations, taskDeclaredFiles,
} from '../cadence-core/bin/lib/why-record.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';
import { mkdirSync as plantMkdir, writeFileSync as plantWrite } from 'node:fs';
import { dirname as plantDirname } from 'node:path';
const plantFile = (file, data) => { plantMkdir(plantDirname(file), { recursive: true }); plantWrite(file, data); };

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
/**
 * A planning root holding the phase directories `spec` names. Each value is
 * the SUMMARY.md body (or `null` for a directory with plans and no summary);
 * every directory also gets a PLAN.md, because `phaseDirsIn` counts a
 * directory as a phase by the conforming plan file it holds.
 * @param {Record<string, string|null>} spec keyed `<group>/<name>`
 * @returns {string}
 */
function planningRoot(t, spec) {
  const root = mkdtempSync(join(tmpdir(), 'cad-why-corpus-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [label, summary] of Object.entries(spec)) {
    const dir = join(root, label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'PLAN.md'), '---\nphase: 1\nplan: 1\n---\n\n# a plan\n');
    if (summary !== null) writeFileSync(join(dir, 'SUMMARY.md'), summary);
  }
  return root;
}

/** A `## Commits` table over `rows` of `[plan, task, commit, description]`. */
const commitsTable = (rows) => [
  '# Summary', '', '## Commits', '',
  '| Plan | Task | Commit | Description |',
  '|---|---|---|---|',
  ...rows.map((r) => `| ${r.join(' | ')} |`),
  '',
].join('\n');

// --- The real corpus, both tiers ------------------------------------------

test('the live tier and the archive tier are both walked, each labelled by its own group', (t) => {
  // A BUILT root, not this repository's: `phases/<N>` exists only while a
  // milestone is open, so pinning the live tier against the real corpus reddens
  // at every close for a reason that is not about the walk (D-05).
  const root = planningRoot(t, {
    'phases/1': commitsTable([['1', '1', 'ccccccc', 'the open cycle']]),
    '_archive-v9.0.0/1': commitsTable([['1', '1', 'aaaaaaa', 'the older cycle']]),
    '_archive-v9.1.0/1': commitsTable([['1', '1', 'bbbbbbb', 'the newer cycle']]),
  });
  const { dirs } = buildCommitIndex(root);
  assert.ok(dirs.some((d) => d.group === 'phases'), 'the live tier is walked');
  assert.equal(dirs.filter((d) => d.group.startsWith('_archive-')).length, 2,
    'and so is every archive group beside it');
  const labels = dirs.map((d) => d.label);
  assert.deepEqual(labels, [...labels].sort(), 'the walk order is label order, so two runs index the same way');
});

test('a live phase and an archive phase sharing one number resolve apart, each under its own group', (t) => {
  // The discrimination the real-corpus case above states, proved on a root that
  // holds both halves whatever milestone this repository is in.
  const root = planningRoot(t, {
    'phases/1': commitsTable([['1', '1', 'ccccccc', 'the open cycle']]),
    '_archive-v9.0.0/1': commitsTable([['1', '1', 'aaaaaaa', 'the older cycle']]),
  });
  const index = buildCommitIndex(root);
  const archived = resolveCommit(index, `aaaaaaa${'0'.repeat(33)}`);
  assert.equal(archived.state, 'resolved');
  assert.equal(archived.row.dir.label, '_archive-v9.0.0/1');
  assert.ok(archived.matches.every((m) => m.dir.label !== 'phases/1'),
    'the live phase 1 legitimately exists and belongs to a different cycle - a scope-keyed read would land there');
  const live = resolveCommit(index, `ccccccc${'0'.repeat(33)}`);
  assert.equal(live.row.dir.label, 'phases/1', 'and the live phase still answers for its own commit');
});

// --- Built roots: the states this corpus does not hold ---------------------

test('two archive groups each carrying a phase 1 both index, each under its own label', (t) => {
  const root = planningRoot(t, {
    '_archive-v9.0.0/1': commitsTable([['1', '1', 'aaaaaaa', 'the older cycle']]),
    '_archive-v9.1.0/1': commitsTable([['1', '1', 'bbbbbbb', 'the newer cycle']]),
  });
  const index = buildCommitIndex(root);
  assert.deepEqual(index.dirs.map((d) => d.label), ['_archive-v9.0.0/1', '_archive-v9.1.0/1']);
  assert.deepEqual(index.warnings, []);

  const older = resolveCommit(index, `aaaaaaa${'0'.repeat(33)}`);
  const newer = resolveCommit(index, `bbbbbbb${'0'.repeat(33)}`);
  assert.equal(older.state, 'resolved');
  assert.equal(older.row.dir.milestone, 'v9.0.0');
  assert.equal(older.row.description, 'the older cycle');
  assert.equal(newer.state, 'resolved');
  assert.equal(newer.row.dir.milestone, 'v9.1.0');
  assert.equal(newer.row.description, 'the newer cycle');
});

test('a SUMMARY.md that cannot be read contributes no rows and exactly one warning, never a throw', (t) => {
  const root = planningRoot(t, {
    'phases/1': commitsTable([['1', '1', 'ccccccc', 'a readable phase']]),
    'phases/2': null,
  });
  // A directory where the summary should be: present, so not the absent state,
  // and unreadable as a file - the same shape a FIFO or a device node has.
  mkdirSync(join(root, 'phases', '2', 'SUMMARY.md'));

  let index;
  assert.doesNotThrow(() => { index = buildCommitIndex(root); });
  assert.equal(index.rows.length, 1);
  assert.equal(index.rows[0].dir.label, 'phases/1');
  assert.equal(index.warnings.length, 1, `expected exactly one warning, got ${JSON.stringify(index.warnings)}`);
  assert.match(index.warnings[0], /phases\/2\/SUMMARY\.md/);
  assert.match(index.warnings[0], /ENOTREGULAR/);
});

test('an ABSENT SUMMARY.md is silent - a phase with plans and no summary is the ordinary mid-phase state', (t) => {
  const root = planningRoot(t, { 'phases/1': null });
  const index = buildCommitIndex(root);
  assert.deepEqual(index.warnings, []);
  assert.deepEqual(index.rows, []);
  assert.equal(index.dirs.length, 1, 'the directory is still in the walk');
});

test('two abbreviations that both prefix one full sha answer ambiguous, naming both', (t) => {
  const full = `abcdef12${'0'.repeat(32)}`;
  const root = planningRoot(t, {
    '_archive-v9.0.0/3': commitsTable([['1', '4', 'abcdef1', 'the seven-character era']]),
    '_archive-v9.1.0/2': commitsTable([['2', '5', 'abcdef12', 'the eight-character era']]),
  });
  const index = buildCommitIndex(root);
  const answer = resolveCommit(index, full);

  assert.equal(answer.state, 'ambiguous');
  assert.equal(answer.row, null, 'an ambiguous answer picks nobody');
  assert.equal(answer.matches.length, 2);
  assert.deepEqual(answer.matches.map((m) => m.dir.label), ['_archive-v9.0.0/3', '_archive-v9.1.0/2']);
  assert.deepEqual(answer.matches.map((m) => `${m.plan}/${m.task}`), ['1/4', '2/5']);
});

test('a sha no summary names is unresolved, which is a different answer from ambiguous', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'ddddddd', 'unrelated']]) });
  const answer = resolveCommit(buildCommitIndex(root), `eeeeeee${'0'.repeat(33)}`);
  assert.equal(answer.state, 'unresolved');
  assert.equal(answer.row, null);
  assert.deepEqual(answer.matches, []);
});

test('an absent planning root is the pre-project state: no dirs, no rows, no warning', () => {
  const index = buildCommitIndex(join(tmpdir(), 'cad-why-corpus-nothing-here'));
  assert.deepEqual(index, { dirs: [], rows: [], warnings: [] });
});

// --- The guarded read itself ----------------------------------------------

test('readArtifact tells absent, unreadable and readable apart', (t) => {
  const root = planningRoot(t, { 'phases/1': 'text' });
  assert.deepEqual(readArtifact(join(root, 'phases', '1', 'SUMMARY.md')),
    { text: 'text', absent: false, code: null });
  assert.deepEqual(readArtifact(join(root, 'phases', '1', 'nothing.md')),
    { text: null, absent: true, code: null });
  assert.deepEqual(readArtifact(join(root, 'phases', '1')),
    { text: null, absent: false, code: 'ENOTREGULAR' },
    'a non-regular file is refused BEFORE it is opened, so a FIFO cannot block the process');
});

test('readArtifact refuses a symlink resolving outside its own directory', (t) => {
  const root = planningRoot(t, { 'phases/1': 'text' });
  const outside = join(root, 'secret.txt');
  writeFileSync(outside, 'a credential the caller never asked for');

  const escape = join(root, 'phases', '1', 'CONTEXT.md');
  symlinkSync(outside, escape);
  assert.deepEqual(readArtifact(escape),
    { text: null, absent: false, code: 'EESCAPE' },
    'the walk is contained per DIRECTORY; a name joined onto a contained directory '
    + 'must be contained too, or the escape returns one level down');

  const inside = join(root, 'phases', '1', 'PLAN-1.md');
  writeFileSync(join(root, 'phases', '1', 'real.md'), 'inside the phase directory');
  symlinkSync(join(root, 'phases', '1', 'real.md'), inside);
  assert.deepEqual(readArtifact(inside),
    { text: 'inside the phase directory', absent: false, code: null },
    'a symlink that stays inside the phase directory still reads');
});

// --- Task 6: the review edge's disk and git half ---------------------------

/** A repository with three commits on `f.txt`, returned oldest first. */
function repoWithThreeCommits(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cad-why-range-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'cad', GIT_AUTHOR_EMAIL: 'cad@example.invalid',
    GIT_COMMITTER_NAME: 'cad', GIT_COMMITTER_EMAIL: 'cad@example.invalid',
  };
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore', env });
  git('init', '-q', '-b', 'main');
  const shas = [];
  for (const n of ['zero', 'one', 'two']) {
    writeFileSync(join(dir, 'f.txt'), `${n}\n`);
    git('add', '.');
    git('commit', '-q', '-m', n);
    shas.push(execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', env }).trim());
  }
  return { dir, shas };
}

test('rangeMembers answers base..head, so a record covers A and not B', (t) => {
  const { dir, shas } = repoWithThreeCommits(t);
  const [base, a, b] = shas;
  const members = rangeMembers(dir, base, a);
  assert.ok(members instanceof Set);
  assert.ok(members.has(a), 'the head of the range is in it');
  assert.ok(!members.has(b), 'a commit after the head is not');
  assert.ok(!members.has(base), 'and base itself is excluded, which is git own reading of base..head');
});

test('a range whose head this clone does not have is unresolvable, not empty', (t) => {
  const { dir, shas } = repoWithThreeCommits(t);
  assert.equal(rangeMembers(dir, shas[0], 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'), null);
  assert.equal(rangeMembers(dir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', shas[2]), null);
  // Distinguishable from a range that resolves and happens to be empty.
  const empty = rangeMembers(dir, shas[2], shas[2]);
  assert.ok(empty instanceof Set);
  assert.equal(empty.size, 0);
});

test('a base_id that is not hexadecimal never reaches git argv', (t) => {
  const { dir, shas } = repoWithThreeCommits(t);
  for (const hostile of ['--upload-pack=touch /tmp/pwned', '-x', 'HEAD', '', '../../etc/passwd']) {
    assert.equal(rangeMembers(dir, hostile, shas[2]), null, `${JSON.stringify(hostile)} must be refused`);
    assert.equal(rangeMembers(dir, shas[0], hostile), null);
  }
});

test('readAdjudications finds records by the one filename rule and skips everything else', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'aaaaaaa', 'a phase']]) });
  const dir = { label: 'phases/1', path: join(root, 'phases', '1') };
  const record = {
    base_id: 'a'.repeat(40),
    head_id: 'b'.repeat(40),
    entries: [{ ruling: 'survived', claim: 'kept', failure_scenario: 'why', severity: 'high', file: 'x.mjs', line: 1 }],
  };
  mkdirSync(join(dir.path, 'records'));
  writeFileSync(join(dir.path, 'records', 'ADJUDICATION-risk_surface-plan-1.json'), JSON.stringify(record));
  writeFileSync(join(dir.path, 'records', 'ADJUDICATION-risk_surface-plan-1-r2.json'), JSON.stringify(record));
  writeFileSync(join(dir.path, 'records', 'REVIEW-risk_surface-plan-1.md'), 'not a record');
  writeFileSync(join(dir.path, 'records', 'notes.json'), '{"also":"not a record"}');
  // a record at the phase top is the old layout, which a disk phase is not read in
  writeFileSync(join(dir.path, 'ADJUDICATION-risk_surface-plan-9.json'), JSON.stringify(record));

  const { records, warnings } = readAdjudications(dir);
  assert.deepEqual(warnings, []);
  assert.deepEqual(records.map((r) => r.name),
    ['ADJUDICATION-risk_surface-plan-1-r2.json', 'ADJUDICATION-risk_surface-plan-1.json'],
    'sorted, so two runs read them in one order - and the round-2 record is not skipped');
  assert.equal(records[0].survivors[0].claim, 'kept');
});

test('an unparseable record warns by name and code, and the other records still read', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'aaaaaaa', 'a phase']]) });
  const dir = { label: 'phases/1', path: join(root, 'phases', '1') };
  mkdirSync(join(dir.path, 'records'));
  writeFileSync(join(dir.path, 'records', 'ADJUDICATION-plan-good.json'), JSON.stringify({
    base_id: 'a'.repeat(40), head_id: 'b'.repeat(40), entries: [],
  }));
  writeFileSync(join(dir.path, 'records', 'ADJUDICATION-plan-bad.json'), '{ truncated');

  const { records, warnings } = readAdjudications(dir);
  assert.equal(records.length, 2);
  assert.deepEqual(warnings, ['phases/1/records/ADJUDICATION-plan-bad.json: unparseable-json']);
});

test('a phase directory with no record at all is silent', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'aaaaaaa', 'a phase']]) });
  const { records, warnings } = readAdjudications({ label: 'phases/1', path: join(root, 'phases', '1') });
  assert.deepEqual(records, []);
  assert.deepEqual(warnings, []);
  assert.deepEqual(readAdjudications({ label: 'gone/9', path: join(root, 'gone', '9') }),
    { records: [], warnings: [] }, 'and so is a directory that is not there');
});

// --- The git-history tier: the prune search and the label binding (plan 3) --

/** This repository's root: bin -> cadence-core -> root. */
const REPO_ROOT = join(HERE, '..', '..');

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'cad', GIT_AUTHOR_EMAIL: 'cad@example.invalid',
  GIT_COMMITTER_NAME: 'cad', GIT_COMMITTER_EMAIL: 'cad@example.invalid',
};

/** Run git in `dir`, returning stdout and never inheriting a real config. */
const gitIn = (dir, args) => execFileSync('git', ['-C', dir, ...args],
  { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'ignore'] });

/** Closes measured in this repository on 2026-08-23, asserted as a MONOTONE
 * LOWER BOUND and never as an equality: every milestone close adds one, so an
 * equality here reddens at the next close for a reason that is not a defect
 * (D-05). The named shas below and the `--full-history` control are what
 * actually pin the search; the count only has to stay non-shrinking. */
const CLOSES_MEASURED = 26;
/** Of those, the ones ARCHIVE.md can label - it did not exist before v3.5.3, so
 * this grows with the count above. Measured 2026-08-23. */
const LABELLED_CLOSES_MEASURED = 8;

test('the prune search finds every close in this repository, including the three named ones', () => {
  const { prunes, warnings } = findPruneCommits(REPO_ROOT);
  assert.ok(prunes.length >= CLOSES_MEASURED,
    `this repository had ${CLOSES_MEASURED} closes that deleted a phase SUMMARY on 2026-08-23, `
    + `and closes only ever accumulate - got ${prunes.length}`);
  assert.deepEqual(warnings, [], 'every one of them is single-parent, so none is refused');
  const shas = prunes.map((p) => p.commit);
  for (const named of ['72940906', 'a34b0c8a', '8d9bbac9']) {
    assert.ok(shas.some((s) => s.startsWith(named)), `${named} is among the prune commits`);
  }
  assert.ok(prunes.every((p) => p.commit.length === 40), 'full shas travel (D-17)');
});

test('--full-history is load-bearing: without it the same search returns strictly fewer', () => {
  assert.ok(PRUNE_ARGV.includes('--full-history'),
    'the flag is in the shipped argv - this assertion is half of what stops it being dropped');
  const control = PRUNE_ARGV.filter((a) => a !== '--full-history');
  const count = (args) => gitIn(REPO_ROOT, args.map((a) => (a.startsWith('--format=') ? '--format=%H' : a)))
    .split('\n').filter((l) => /^[0-9a-f]{40}$/.test(l.trim())).length;
  const withFlag = count([...PRUNE_ARGV]);
  const without = count(control);
  assert.ok(withFlag >= CLOSES_MEASURED, `the flagged search still finds every close (got ${withFlag})`);
  // THIS is the assertion that stops the flag being dropped, and it is the one
  // that does not move at a close: the simplification drops closes, so the
  // control is strictly smaller whatever the totals have grown to.
  assert.ok(without < withFlag,
    `git's default history simplification drops closes: ${without} without the flag, ${withFlag} with it`);
  assert.ok(withFlag - without >= 21,
    `measured 2026-08-23: 4 of 26 survive the simplification, a gap of 22 - got ${withFlag - without}`);
});

test('72940906 binds to the milestone label its own close appended to ARCHIVE.md', () => {
  const { prunes } = findPruneCommits(REPO_ROOT);
  const p = prunes.find((x) => x.commit.startsWith('72940906'));
  assert.equal(p.label, 'v3.5.9');
  assert.deepEqual(p.phases.map((x) => x.phase), ['1', '2']);
  assert.equal(p.parent.length, 40, 'the single parent is the tree the phases are recovered from');
  assert.equal(p.refused, null);
});

test('a close older than ARCHIVE.md itself reports an ABSENT label rather than guessing one', () => {
  const { prunes } = findPruneCommits(REPO_ROOT);
  const old = prunes.find((x) => x.commit.startsWith('8d9bbac9'));
  assert.equal(old.label, null,
    'ARCHIVE.md did not exist at v3.4.0, and the close subject line is not a label source (D-06)');
  const labelled = prunes.filter((p) => p.label !== null);
  assert.ok(labelled.length >= LABELLED_CLOSES_MEASURED,
    `the closes from v3.5.3 on, when ARCHIVE.md was created - ${LABELLED_CLOSES_MEASURED} of them on `
    + `2026-08-23 and one more at every close since - got ${labelled.length}`);
  assert.ok(labelled.length < prunes.length,
    'and NOT every close: the ones older than ARCHIVE.md have no label to bind to');
});

/**
 * A repository with `closes` successive milestone closes, each deleting one
 * phase directory's SUMMARY.md and appending its own `## <label>` heading to
 * `.planning/ARCHIVE.md` - the shape `cmdMilestonePrune` writes.
 * @param {string[]} labels
 * @returns {string}
 */
function repoWithCloses(t, labels, summaryFor = (label, phase) => `# ${label} phase ${phase}\n`, extraFiles = () => ({}),
  archiveFileOf = (planning) => join(recordsDir(planning), 'ARCHIVE.md')) {
  const dir = mkdtempSync(join(tmpdir(), 'cad-why-prune-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  gitIn(dir, ['init', '-q', '-b', 'main']);
  let archive = '# Archive\n';
  labels.forEach((label, i) => {
    const phase = String(i + 1);
    const pdir = join(dir, '.planning', 'phases', phase);
    mkdirSync(pdir, { recursive: true });
    writeFileSync(join(pdir, 'SUMMARY.md'), summaryFor(label, phase));
    for (const [name, body] of Object.entries(extraFiles(label, phase))) {
      mkdirSync(dirname(join(pdir, name)), { recursive: true });
      writeFileSync(join(pdir, name), body);
    }
    gitIn(dir, ['add', '-A']);
    execFileSync('git', ['-C', dir, 'commit', '-q', '-m', `feat: ${label} phase ${phase}`],
      { env: { ...GIT_ENV, GIT_AUTHOR_DATE: `2026-01-0${i + 1}T00:00:00-05:00`, GIT_COMMITTER_DATE: `2026-01-0${i + 1}T00:00:00-05:00` }, stdio: 'ignore' });

    gitIn(dir, ['rm', '-q', '-r', join('.planning', 'phases', phase)]);
    archive += `\n## ${label}\n\n- \`phases/${phase}/SUMMARY.md\`: residue for ${label}\n`;
    // `git rm -r` on the last tracked file under `.planning/` takes the empty
    // directory with it, so the close re-creates it before writing ARCHIVE.md.
    mkdirSync(join(dir, '.planning'), { recursive: true });
    plantFile(archiveFileOf(join(dir, '.planning')), archive);
    gitIn(dir, ['add', '-A']);
    execFileSync('git', ['-C', dir, 'commit', '-q', '-m', `chore: prune ${label} completed phases`],
      { env: { ...GIT_ENV, GIT_AUTHOR_DATE: `2026-01-0${i + 1}T12:00:00-05:00`, GIT_COMMITTER_DATE: `2026-01-0${i + 1}T12:00:00-05:00` }, stdio: 'ignore' });
  });
  return dir;
}

test('two closes in one repository each come back under their own label, in a stable order', (t) => {
  const dir = repoWithCloses(t, ['v9.0.0', 'v9.1.0']);
  const first = findPruneCommits(dir);
  const second = findPruneCommits(dir);
  assert.equal(first.prunes.length, 2);
  assert.deepEqual(first.prunes.map((p) => p.label), ['v9.1.0', 'v9.0.0'], 'newest close first');
  assert.deepEqual(first.prunes.map((p) => p.phases.map((x) => x.phase)), [['2'], ['1']]);
  assert.deepEqual(second, first, 'two runs over an unchanged repository answer identically');
});

test('a close committed before the ledger moved still binds its label from the old path', (t) => {
  const dir = repoWithCloses(t, ['v9.0.0'], undefined, undefined, (planning) => join(planning, 'ARCHIVE.md'));
  assert.deepEqual(findPruneCommits(dir).prunes.map((p) => p.label), ['v9.0.0']);
});

test('a merge-shaped prune record is REPORTED, never answered out of an arbitrary parent', (t) => {
  // The shipped argv cannot produce this record - measured on git 2.55.0, a
  // merge matches no diff filter - so the bytes here are git's own, produced by
  // the same log with --diff-merges=first-parent added, and the refusal is
  // proved over them rather than over an invented string.
  const dir = mkdtempSync(join(tmpdir(), 'cad-why-merge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  gitIn(dir, ['init', '-q', '-b', 'main']);
  mkdirSync(join(dir, '.planning', 'phases', '1'), { recursive: true });
  writeFileSync(join(dir, '.planning', 'phases', '1', 'SUMMARY.md'), '# s\n');
  writeFileSync(join(dir, 'f.txt'), 'x\n');
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'base']);
  gitIn(dir, ['checkout', '-q', '-b', 'side']);
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'side']);
  gitIn(dir, ['checkout', '-q', 'main']);
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'main']);
  // `--no-commit` reports "stopped before committing as requested" and its exit
  // status is not the thing under test here.
  try { gitIn(dir, ['merge', '--no-ff', '--no-commit', 'side']); } catch { /* expected */ }
  gitIn(dir, ['rm', '-q', join('.planning', 'phases', '1', 'SUMMARY.md')]);
  gitIn(dir, ['commit', '-q', '-m', 'merge that also deletes the summary']);

  assert.deepEqual(findPruneCommits(dir).prunes, [],
    'the shipped argv does not surface a merge at all - which is why the guard is defensive');

  const stdout = gitIn(dir, [...PRUNE_ARGV.slice(0, 1), '--diff-merges=first-parent', ...PRUNE_ARGV.slice(1)]);
  const records = parsePruneRecords(stdout);
  assert.equal(records.length, 1);
  assert.equal(records[0].parents.length, 2, 'git returned a two-parent prune record');
  assert.equal(records[0].parent, null, 'so no parent tree is named');
  assert.match(records[0].refused, /is a merge with 2 parents/);
  assert.match(records[0].refused, /without picking one arbitrarily/);
});

// --- The reverse commit-to-phase map (plan 3, task 2) ----------------------

/** The full sha `72940906^:.planning/phases/1/SUMMARY.md` records as 73aa7bba. */
const FENCE_AWARE = '73aa7bba503efb228c1b423c3d93cce87494036d';

/** The merged index over this repository's git history. Its on-disk tiers are
 * empty: the planning records are not in this repository, and a local
 * `.planning` a clone may still hold is state these tests do not read. */
function mergedHere() {
  return mergeCommitIndexes(noTier(), noTier(), buildRecoveredIndex(REPO_ROOT));
}

test('a commit behind a deleted phase directory resolves out of git history alone', () => {
  const merged = mergedHere();
  const { state, row } = resolveCommit(merged, FENCE_AWARE);
  assert.equal(state, 'resolved');
  assert.equal(row.dir.milestone, 'v3.5.9');
  assert.equal(row.dir.phase, '1');
  assert.equal(row.plan, '1');
  assert.equal(row.task, '1');
  assert.equal(row.description, 'Fence-aware heading scans in release-decision.mjs');
  assert.ok(row.dir.recovered.prune.startsWith('72940906'));
  assert.equal(row.dir.recovered.tree, '.planning/phases/1');
  assert.equal(row.dir.path, null, 'there is no directory on disk to open');

  // The same row, read straight out of the command CONTEXT D-05 names.
  const bytes = gitIn(REPO_ROOT, ['show', '72940906^:.planning/phases/1/SUMMARY.md']);
  const direct = parseCommitRows(bytes).find((r) => r.commit === '73aa7bba');
  assert.equal(row.description, direct.description);
  assert.equal(row.task, direct.task);
});

test('the recovered phase 1 is v3.5.9\'s, never the live phases/1 that holds v3.6.0\'s', () => {
  const merged = mergedHere();
  const { row, matches } = resolveCommit(merged, FENCE_AWARE);
  assert.notEqual(row.dir.label, 'phases/1');
  assert.ok(matches.every((m) => m.dir.label !== 'phases/1'),
    'the live phase 1 exists and reuses the number - a directory-keyed read would land there');
});

test('the disk tier still wins for a commit BOTH tiers can claim', (t) => {
  // A `--mode archive` close deletes `phases/<N>/SUMMARY.md` and adds
  // `_archive-v<ver>/<N>/SUMMARY.md` in one commit, so a commit either names is
  // in both tiers. Flat-merged that would read as ambiguous; tiered it reads as
  // the record a person can open. The close is built here: the phase summary is
  // committed and pruned, and the archived copy sits on disk.
  const table = commitsTable([['1', '2', 'abcdef1', 'the task both tiers name']]);
  const dir = repoWithCloses(t, ['v9.0.0'], () => table);
  const archived = join(dir, '.planning', '_archive-v9.0.0', '1');
  mkdirSync(archived, { recursive: true });
  writeFileSync(join(archived, 'PLAN.md'), '---\nphase: 1\nplan: 1\n---\n\n# a plan\n');
  writeFileSync(join(archived, 'SUMMARY.md'), table);

  const planning = join(dir, '.planning');
  const recovered = buildRecoveredIndex(dir);
  assert.ok(recovered.rows.some((r) => r.commit === 'abcdef1'),
    'the recovered tier does carry it, so the tier order is what decides');
  const merged = mergeCommitIndexes(buildCommitIndex(planning), buildTaskIndex(planning), recovered);
  const { state, row } = resolveCommit(merged, `abcdef1${'0'.repeat(33)}`);
  assert.equal(state, 'resolved');
  assert.equal(row.dir.label, '_archive-v9.0.0/1');
});

test('an 8-character abbreviation matches its own sha and no neighbour of it', () => {
  const merged = mergedHere();
  assert.equal(resolveCommit(merged, FENCE_AWARE).state, 'resolved');
  const neighbour = `73aa7bbb${FENCE_AWARE.slice(8)}`;
  assert.equal(resolveCommit(merged, neighbour).state, 'unresolved',
    'a one-character-off sha is a different commit, not a near miss');
});

test('building the map twice over the unchanged repository returns deep-equal results', () => {
  assert.deepEqual(buildRecoveredIndex(REPO_ROOT), buildRecoveredIndex(REPO_ROOT));
});

test('a recovered row naming a sha this clone does not have is stated absent, never dropped', (t) => {
  const table = (label, phase) => [
    `# ${label} phase ${phase}`, '', '## Commits', '',
    '| Plan | Task | Commit | Description |',
    '|---|---|---|---|',
    '| 1 | 1 | deadbeefdeadbeefdeadbeefdeadbeefdeadbeef | a commit this clone has never had |',
    '',
  ].join('\n');
  const dir = repoWithCloses(t, ['v9.0.0'], table);
  const index = buildRecoveredIndex(dir);
  const row = index.rows.find((r) => r.commit.startsWith('deadbeef'));
  assert.ok(row, 'the row is in the map');
  assert.equal(row.present, false, 'and it says the clone cannot show that commit');
  assert.equal(row.dir.milestone, 'v9.0.0');
  assert.equal(row.dir.phase, '1');
  assert.deepEqual(index.warnings, []);
});

// --- The recovered artifacts behind the remaining edges (plan 3, task 4) ---

test('a pruned phase carrying a CONTEXT.md and no record resolves the decision edge and states the review absence', (t) => {
  const summary = (label, phase) => [
    `# ${label} phase ${phase}`, '', '## Commits', '',
    '| Plan | Task | Commit | Description |',
    '|---|---|---|---|',
    '| 1 | 1 | aaaaaaa | the only task |',
    '', '## Deviations', '', '- the plan said two, it was one', '',
  ].join('\n');
  const extras = () => ({
    'CONTEXT.md': ['# Context', '', '## Durable decisions', '',
      '- D-01 (the one decision): recovered out of a tree, not off a disk', ''].join('\n'),
    'PLAN.md': ['---', 'phase: 1', 'plan: 1', '---', '', '# a plan', '',
      '### Task 1: the only task', '', '- **Files:** src/a.mjs', ''].join('\n'),
  });
  const dir = repoWithCloses(t, ['v9.2.0'], summary, extras);
  const index = buildRecoveredIndex(dir);
  const recovered = index.dirs[0];
  assert.equal(recovered.path, null, 'the directory is gone; only the tree is left');

  const records = readPhaseRecords(recovered, '1', dir);
  assert.deepEqual(records.warnings, []);
  assert.equal(records.planFile, 'PLAN.md');
  assert.match(records.context, /D-01 \(the one decision\)/);
  assert.deepEqual(parseDeviations(records.summary), ['the plan said two, it was one']);

  const decision = decisionsFor({
    planText: records.plan, contextText: records.context, taskCell: '1',
  });
  assert.equal(decision.scope, 'phase', 'no cite in this plan, so the phase set is printed and labelled');
  assert.deepEqual(decision.ids, [], 'the phase arm names no cited id, because none was cited');
  assert.match(decision.lines[0], /^D-01 \(the one decision\)/);

  const review = readAdjudications(recovered, dir);
  assert.deepEqual(review, { records: [], warnings: [] },
    'the tree carries no record - an absence, never a failure of the entry');
});

test('a recovered adjudication record is found by listing the tree, not by guessing its name', (t) => {
  // The discriminator in `ADJUDICATION-<trigger>-<discriminator>.json` is not
  // predictable, so the read has to ask the tree what is there.
  const summary = (label, phase) => [
    `# ${label} phase ${phase}`, '', '## Commits', '',
    '| Plan | Task | Commit | Description |', '|---|---|---|---|',
    '| 1 | 1 | aaaaaaa | the only task |', '',
  ].join('\n');
  const extras = () => ({
    'records/ADJUDICATION-risk_surface-plan-e7c1f09.json': JSON.stringify({
      base_id: 'a'.repeat(40),
      head_id: 'b'.repeat(40),
      entries: [{ ruling: 'survived', claim: 'kept out of a tree', failure_scenario: 'why', severity: 'high' }],
    }),
    'records/REVIEW-risk_surface-plan-e7c1f09.md': 'not a record',
  });
  const dir = repoWithCloses(t, ['v9.3.0'], summary, extras);
  const recovered = buildRecoveredIndex(dir).dirs[0];
  const { records, warnings } = readAdjudications(recovered, dir);
  assert.deepEqual(warnings, []);
  assert.deepEqual(records.map((r) => r.name), ['ADJUDICATION-risk_surface-plan-e7c1f09.json']);
  assert.equal(records[0].survivors[0].claim, 'kept out of a tree');
});

test('a recovered tree that predates the records folder is read at its top, since a made commit cannot be converted', (t) => {
  // The discriminator in `ADJUDICATION-<trigger>-<discriminator>.json` is not
  // predictable, so the read has to ask the tree what is there.
  const summary = (label, phase) => [
    `# ${label} phase ${phase}`, '', '## Commits', '',
    '| Plan | Task | Commit | Description |', '|---|---|---|---|',
    '| 1 | 1 | aaaaaaa | the only task |', '',
  ].join('\n');
  const extras = () => ({
    'ADJUDICATION-risk_surface-plan-e7c1f09.json': JSON.stringify({
      base_id: 'a'.repeat(40),
      head_id: 'b'.repeat(40),
      entries: [{ ruling: 'survived', claim: 'kept out of a tree', failure_scenario: 'why', severity: 'high' }],
    }),
    'REVIEW-risk_surface-plan-e7c1f09.md': 'not a record',
  });
  const dir = repoWithCloses(t, ['v9.4.0'], summary, extras);
  const recovered = buildRecoveredIndex(dir).dirs[0];
  const { records, warnings } = readAdjudications(recovered, dir);
  assert.deepEqual(warnings, []);
  assert.deepEqual(records.map((r) => r.name), ['ADJUDICATION-risk_surface-plan-e7c1f09.json']);
  assert.equal(records[0].survivors[0].claim, 'kept out of a tree');
});

test('the close a gap sits under is the EARLIEST one at or after the commit, never the newest', () => {
  // `findPruneCommits` answers newest-first, so picking the first match would
  // put every old commit under the most recent close.
  const prunes = [
    { commit: 'c'.repeat(40), date: '2026-08-01T00:00:00-04:00', label: 'v3.0.0' },
    { commit: 'b'.repeat(40), date: '2026-06-01T00:00:00-04:00', label: 'v2.0.0' },
    { commit: 'a'.repeat(40), date: '2026-04-01T00:00:00-04:00', label: 'v1.0.0' },
  ];
  assert.equal(closeOver(prunes, '2026-03-01T00:00:00-04:00').label, 'v1.0.0');
  assert.equal(closeOver(prunes, '2026-05-01T00:00:00-04:00').label, 'v2.0.0');
  assert.equal(closeOver(prunes, '2026-07-01T00:00:00-04:00').label, 'v3.0.0');
  assert.equal(closeOver(prunes, '2026-09-01T00:00:00-04:00'), null,
    'a commit newer than every close sits under no milestone label - and is not guessed into one');
  assert.equal(closeOver(prunes, ''), null);
  assert.equal(closeOver([], '2026-05-01T00:00:00-04:00'), null);
});

test('a mixed-offset commit attaches to the close it belongs to as an INSTANT, not as a string', () => {
  // WHY-04, D-04. Every date here wears a DIFFERENT UTC offset, and the commit
  // falls strictly between the two closes as instants:
  //   the earlier close  2026-05-01T20:00:00+09:00  =  11:00Z
  //   the commit         2026-05-01T07:00:00-05:00  =  12:00Z
  //   the later close    2026-05-01T09:00:00-04:00  =  13:00Z
  // so the earliest close at or after the commit is the LATER one, v2.0.0.
  // Compared as `%cI` STRINGS the earlier close reads as `...T20:...`, which
  // sorts after the commit's `...T07:...`, so a string compare walking this
  // newest-first list keeps it as the last match and answers v1.0.0 - a commit
  // filed under a close that happened an hour before it.
  const prunes = [
    { commit: 'b'.repeat(40), date: '2026-05-01T09:00:00-04:00', label: 'v2.0.0' },
    { commit: 'a'.repeat(40), date: '2026-05-01T20:00:00+09:00', label: 'v1.0.0' },
  ];
  const commitDate = '2026-05-01T07:00:00-05:00';
  assert.ok(prunes[1].date > commitDate, 'the fixture is only a fixture if the STRINGS really sort the wrong way');
  assert.ok(Date.parse(prunes[1].date) < Date.parse(commitDate), 'while the instants sort the right way');
  assert.equal(closeOver(prunes, commitDate).label, 'v2.0.0');

  // And the selection does not depend on the incoming order, which is
  // `findPruneCommits`'s and not this function's contract.
  assert.equal(closeOver([...prunes].reverse(), commitDate).label, 'v2.0.0');
});

test('an unparseable date is a stated absence, and an unparseable close is skipped rather than deciding', () => {
  const prunes = [
    { commit: 'b'.repeat(40), date: '2026-06-01T00:00:00-04:00', label: 'v2.0.0' },
    { commit: 'a'.repeat(40), date: 'not a date at all', label: 'v1.0.0' },
  ];
  let answer;
  assert.doesNotThrow(() => { answer = closeOver(prunes, 'not a date at all'); });
  assert.equal(answer, null, 'a commit date that will not parse answers null rather than throwing');
  assert.equal(closeOver(prunes, '2026-05-01T00:00:00-04:00').label, 'v2.0.0',
    'and a close whose own date will not parse is skipped, never allowed to decide');
});

// --- The off-roadmap tasks tier (phase 3 plan 2, task 1) -------------------
//
// A `/cad-task` run leaves `tasks/<slug>/RECORD.md` and no phase directory at
// all, so this tier's fixtures are built rather than borrowed: this repository
// holds exactly one record today, and the states that matter here - a task
// directory with no record, and a record that cannot be read - are states it
// does not hold.

/** One RECORD.md's bytes, in the grammar `lib/task-record.mjs` renders: a
 * three-column `## Commits` table with no Plan column, and a `- **Files:**`
 * declaration under an anchored `### Task 1:` heading. */
const taskRecord = (rows, files = 'src/a.mjs') => [
  '# Task: a task', '', '## What shipped', '', '- what it did', '',
  '## Commits', '',
  '| Task | Commit | Description |',
  '| --- | --- | --- |',
  ...rows.map((r) => `| ${r.join(' | ')} |`),
  '', '## Files', '', '### Task 1: the title', '', `- **Files:** ${files}`, '',
].join('\n');

/**
 * A planning root holding `tasks/<slug>/`. A `null` body is a task directory
 * with a PLAN.md and NO record - the planned path mid-run, which the lister
 * must not return at all.
 * @param {Record<string, string|null>} spec keyed by slug
 * @returns {string}
 */
function tasksRoot(t, spec) {
  const root = mkdtempSync(join(tmpdir(), 'cad-why-tasks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [slug, body] of Object.entries(spec)) {
    const dir = join(root, 'tasks', slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'PLAN.md'), '# a task plan\n');
    if (body !== null) writeFileSync(join(dir, 'RECORD.md'), body);
  }
  return root;
}

test('one task record yields one directory and its table rows, each carrying the slug', (t) => {
  const root = tasksRoot(t, {
    'bound-plan-size': taskRecord([
      ['1', 'aaaaaaa', 'the first commit'],
      ['1', 'bbbbbbb', 'the second commit'],
    ]),
    'never-recorded': null,
  });
  const index = buildTaskIndex(root);

  assert.deepEqual(index.warnings, []);
  assert.deepEqual(index.dirs.map((d) => d.label), ['tasks/bound-plan-size'],
    'a task directory with a plan and no record is not in the walk');
  assert.equal(index.dirs[0].slug, 'bound-plan-size');
  assert.equal(index.dirs[0].group, 'tasks');
  assert.equal(index.dirs[0].phase, null, 'a task is off-roadmap and names no phase number');
  assert.equal(index.dirs[0].milestone, null);
  assert.equal(index.dirs[0].path, join(root, 'tasks', 'bound-plan-size'),
    'the descriptor points at the DIRECTORY, so the artifact readers can open names inside it');

  assert.deepEqual(index.rows.map((r) => r.commit), ['aaaaaaa', 'bbbbbbb'],
    "the table's own order, preserved");
  assert.deepEqual(index.rows.map((r) => r.dir.slug), ['bound-plan-size', 'bound-plan-size']);
  assert.deepEqual(index.rows.map((r) => r.task), ['1', '1']);
  assert.deepEqual(index.rows.map((r) => r.plan), ['', ''],
    'a record carries no Plan column, so the cell is empty rather than invented');

  const answer = resolveCommit(index, `aaaaaaa${'0'.repeat(33)}`);
  assert.equal(answer.state, 'resolved');
  assert.equal(answer.row.description, 'the first commit');
});

test('an absent tasks/ is the never-ran-a-task state: no dirs, no rows, no warning', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'ccccccc', 'a phase, and no task']]) });
  assert.deepEqual(buildTaskIndex(root), { dirs: [], rows: [], warnings: [] });
  assert.deepEqual(buildTaskIndex(join(tmpdir(), 'cad-why-tasks-nothing-here')),
    { dirs: [], rows: [], warnings: [] }, 'and so is an absent planning root');
});

test('a RECORD.md that cannot be read warns by artifact and errno code, and contributes no rows', (t) => {
  const root = tasksRoot(t, { 'escaping-record': taskRecord([['1', 'ddddddd', 'never reached']]) });
  // A record that RESOLVES out of its own directory: the lister contains the
  // walk against a resolve OUT OF THE PLANNING ROOT, and `readArtifact` is
  // what refuses the one level further in.
  writeFileSync(join(root, 'elsewhere.md'), taskRecord([['1', 'eeeeeee', 'a file the caller never asked for']]));
  const record = join(root, 'tasks', 'escaping-record', 'RECORD.md');
  rmSync(record);
  symlinkSync(join(root, 'elsewhere.md'), record);

  let index;
  assert.doesNotThrow(() => { index = buildTaskIndex(root); });
  assert.deepEqual(index.rows, [], 'nothing it could not read reaches the index');
  assert.equal(index.dirs.length, 1, 'the directory is still in the walk');
  assert.equal(index.warnings.length, 1, `expected exactly one warning, got ${JSON.stringify(index.warnings)}`);
  assert.match(index.warnings[0], /tasks\/escaping-record\/RECORD\.md/);
  assert.match(index.warnings[0], /EESCAPE/);
  assert.ok(!/caller never asked for/.test(index.warnings[0]),
    'the warning names a code, never the bytes it refused to read');
});

test('building the tasks tier twice over an unchanged root returns deep-equal results', (t) => {
  const root = tasksRoot(t, {
    'second-slug': taskRecord([['1', 'fffffff', 'later by name']]),
    'first-slug': taskRecord([['1', 'ggggggg', 'earlier by name']]),
  });
  assert.deepEqual(buildTaskIndex(root), buildTaskIndex(root));
  assert.deepEqual(buildTaskIndex(root).dirs.map((d) => d.label),
    ['tasks/first-slug', 'tasks/second-slug'], 'slug order, never directory order');
});

// --- The tier is merged, ordered, and asked (phase 3 plan 2, task 2) -------

/** An empty tier, for a merge whose git-recovered half is not under test. */
const noTier = () => ({ dirs: [], rows: [], warnings: [] });

test('a sha named by BOTH a phase summary and a task record resolves to the PHASE', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '2', 'abcdef1', 'the phase claims it']]) });
  const tasks = join(root, 'tasks', 'both-name-it');
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, 'RECORD.md'), taskRecord([
    ['1', 'abcdef1', 'and so does the task record'],
    ['1', 'bcdef12', 'this one only the task record names'],
  ]));

  const merged = mergeCommitIndexes(buildCommitIndex(root), buildTaskIndex(root), noTier());
  assert.deepEqual(merged.tiers.map((t) => t.dirs.map((d) => d.label)),
    [['phases/1'], ['tasks/both-name-it'], []], 'three tiers, in the order the header states');

  const shared = resolveCommit(merged, `abcdef1${'0'.repeat(33)}`);
  assert.equal(shared.state, 'resolved');
  assert.equal(shared.row.dir.label, 'phases/1');
  assert.equal(shared.row.description, 'the phase claims it');
  assert.equal(shared.row.dir.slug, undefined,
    'the phase spine is the authority when a commit is named by both - flat-merged this would read ambiguous');

  const only = resolveCommit(merged, `bcdef12${'0'.repeat(33)}`);
  assert.equal(only.state, 'resolved');
  assert.equal(only.row.dir.label, 'tasks/both-name-it');
  assert.equal(only.row.dir.slug, 'both-name-it');
  assert.equal(only.row.description, 'this one only the task record names');
});

test('the tasks tier is asked AHEAD of the git-recovered one, and prunes still come off recovered alone', (t) => {
  const root = tasksRoot(t, { 'ahead-of-recovery': taskRecord([['1', 'abc1234', 'the record a reader can open']]) });
  const recovered = {
    dirs: [{ label: 'deadbeef:.planning/phases/9', path: null, group: 'recovered', phase: '9', milestone: 'v9.9.9' }],
    rows: [{ plan: '1', task: '1', commit: 'abc1234', description: 'the tree a reader cannot open',
      dir: { label: 'deadbeef:.planning/phases/9', path: null, group: 'recovered', phase: '9', milestone: 'v9.9.9' } }],
    warnings: ['a recovered warning'],
    prunes: [{ commit: 'f'.repeat(40), date: '2026-01-01T00:00:00-05:00', label: 'v9.9.9' }],
  };
  const merged = mergeCommitIndexes(buildCommitIndex(root), buildTaskIndex(root), recovered);

  const answer = resolveCommit(merged, `abc1234${'0'.repeat(33)}`);
  assert.equal(answer.row.dir.slug, 'ahead-of-recovery');
  assert.equal(answer.row.description, 'the record a reader can open');
  assert.deepEqual(merged.prunes, recovered.prunes, 'the close history belongs to the recovered tier alone');
  assert.deepEqual(merged.warnings, ['a recovered warning']);
  assert.deepEqual(merged.dirs.map((d) => d.label),
    ['tasks/ahead-of-recovery', 'deadbeef:.planning/phases/9']);
});

// --- The record's own declaration reaches the join (phase 3 plan 2, task 4) -

test('a task directory holding BOTH a PLAN.md and a RECORD.md declares through the RECORD', (t) => {
  const root = tasksRoot(t, { 'planned-then-run': taskRecord([['1', 'abc1234', 'what it did']], 'src/shipped.mjs') });
  // The PLANNED `/cad-task` arm writes this; it states what the run set out to
  // touch, which is not what the `declared by:` edge is asking.
  writeFileSync(join(root, 'tasks', 'planned-then-run', 'PLAN.md'), [
    '# a task plan', '', '### Task 1: the intent', '', '- **Files:** src/intended.mjs', '',
  ].join('\n'));

  const dir = buildTaskIndex(root).dirs[0];
  const records = readPhaseRecords(dir, '');
  assert.deepEqual(records.warnings, []);
  assert.equal(records.planFile, 'RECORD.md', 'the record is tried ahead of the plan, not only as a fallback');
  assert.deepEqual(taskDeclaredFiles(records.plan), [{ ordinal: 1, title: 'the title', files: ['src/shipped.mjs'] }]);
  assert.deepEqual(declaringTasks(records.plan, 'src/intended.mjs'), [],
    "the plan's declaration never reaches the edge for a task directory");
  assert.equal(records.context, '', 'a task directory has no CONTEXT.md, and absent is silent');
  assert.equal(records.summary, '', 'nor a SUMMARY.md');
});

test('a PHASE directory is unaffected: RECORD.md is never tried where there is no slug', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'abc1234', 'a phase task']]) });
  // A file that would win if the task arm leaked onto the phase tier.
  writeFileSync(join(root, 'phases', '1', 'RECORD.md'), '### Task 1: never read\n\n- **Files:** src/wrong.mjs\n');
  const dir = buildCommitIndex(root).dirs[0];
  const records = readPhaseRecords(dir, '1');
  assert.equal(records.planFile, 'PLAN.md');
  assert.deepEqual(declaringTasks(records.plan, 'src/wrong.mjs'), []);
});

// --- Story records, damaged and untrusted input ----------------------------

/** A planning root with backlog and story files written as given, beside a three-commit repository. */
function storyFixture(t, stories, backlog = { items: [] }) {
  const repo = repoWithThreeCommits(t);
  const planning = join(repo.dir, '.planning');
  const agile = join(planning, 'agile');
  plantFile(join(agile, 'backlog.json'), JSON.stringify(backlog));
  for (const [name, body] of Object.entries(stories)) {
    plantFile(join(agile, 'stories', `${name}.json`), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return { ...repo, planning };
}

const story = (over) => ({ id: 'ST-1', item: 'BL-1', plan: '', delivers: 'ships it', ...over });

test('buildStoryIndex owns the non-merge commits after the range start, and names every damaged record it skips', (t) => {
  const f = storyFixture(t, {});
  const [first, mid, last] = f.shas;
  const stranger = 'c'.repeat(40);
  const agile = join(f.planning, 'agile', 'stories');
  const write = (name, body) => plantFile(join(agile, `${name}.json`), typeof body === 'string' ? body : JSON.stringify(body));
  write('ST-1', story({ range: { first, last } }));
  write('ST-2', '{ truncated');
  write('ST-3', story({ id: 'ST-99', range: { first, last } }));
  write('ST-4', story({ id: 'ST-4', range: { first: 'not-a-sha', last } }));
  write('ST-5', story({ id: 'ST-5', range: { first: stranger, last } }));
  write('ST-6', story({ id: 'ST-6', range: { first: last, last: first } }));
  write('ST-7', story({ id: 'ST-7', range: { first, last, repo: 'other/repo' } }));
  write('ST-8', story({ id: 'ST-8', range: { first: mid, last: mid } }));
  write('ST-9', story({ id: 'ST-9', range: { first } }));

  const { rows, dirs, warnings } = buildStoryIndex(f.planning, f.dir, null);
  assert.deepEqual(rows.filter((r) => r.dir.story === 'ST-1').map((r) => r.commit), [last, mid],
    'the start itself is not the story\'s, the two after it are');
  assert.deepEqual(rows.filter((r) => r.dir.story !== 'ST-1').map((r) => r.dir.story), [],
    'a foreign repo, an empty range and a missing end add no rows');
  assert.deepEqual(dirs.map((d) => d.story),
    ['ST-1', 'ST-4', 'ST-5', 'ST-6', 'ST-7', 'ST-8', 'ST-9'],
    'a story still has its directory when its range is bad; a name/id mismatch and a broken file have none');
  assert.deepEqual(warnings, [
    'agile/stories/ST-2.json could not be read (invalid JSON)',
    'agile/stories/ST-4.json has an invalid commit range',
    `agile/stories/ST-5.json range ${stranger}..${last} could not be resolved`,
    `agile/stories/ST-6.json range ${last}..${first} could not be resolved`,
  ]);
});

test('buildStoryIndex reads went_back ranges too, takes a bare range object, and carries the backlog item\'s decisions', (t) => {
  const f = storyFixture(t, {}, { items: [{ id: 'BL-1', spine_decisions: [{ id: 'D-1', title: 'a' }, { title: 'no id' }, null] }] });
  const [first, mid, last] = f.shas;
  plantFile(join(f.planning, 'agile', 'stories', 'ST-1.json'), JSON.stringify(story({
    plan: 'the plan', range: [{ first, last: mid }],
    went_back: [{ range: [{ first: mid, last }] }, { range: 'bad' }, null],
  })));
  mkdirSync(join(f.planning, 'agile', 'stories', 'ST-1.json.records'));
  const { rows, dirs } = buildStoryIndex(f.planning, f.dir, null);
  assert.deepEqual(rows.map((r) => r.commit), [mid, last]);
  assert.equal(rows[0].plan, 'agile/stories/ST-1.json#plan');
  assert.deepEqual(dirs[0].decisions, [{ id: 'D-1', title: 'a' }], 'an entry without an id is dropped');
  assert.equal(dirs[0].safe, true);
});

test('buildStoryIndex gives a story with no plan and a bare range object an empty plan cell', (t) => {
  const f = storyFixture(t, { 'ST-1': story({ plan: 7, range: { first: 'a'.repeat(40), last: 'b'.repeat(40), repo: 'x/y' } }) });
  const { rows, dirs, warnings } = buildStoryIndex(f.planning, f.dir, 'x/y');
  assert.equal(dirs[0].plan, '', 'a plan that is not a string is no plan');
  assert.deepEqual(rows, []);
  assert.deepEqual(warnings, ['agile/stories/ST-1.json range ' + 'a'.repeat(40) + '..' + 'b'.repeat(40) + ' could not be resolved']);
});

test('buildStoryIndex refuses a stories folder that resolves outside the planning root', (t) => {
  const f = storyFixture(t, {});
  const outside = mkdtempSync(join(tmpdir(), 'cad-why-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  plantFile(join(outside, 'ST-1.json'), JSON.stringify(story({ range: { first: f.shas[0], last: f.shas[2] } })));
  symlinkSync(outside, join(f.planning, 'agile', 'stories'));
  assert.deepEqual(buildStoryIndex(f.planning, f.dir, null), { rows: [], dirs: [], warnings: [] });
});

const REVIEW_REPO = 'me/repo';
const storyDirWith = (t, files, over = {}) => {
  const path = mkdtempSync(join(tmpdir(), 'cad-why-story-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) plantFile(join(path, name), body);
  return { label: 'agile/stories/ST-1.json', story: 'ST-1', path, plan: '', decisions: [], repo: REVIEW_REPO, safe: true, ...over };
};

test('storyDetails lists only the review files that belong to this story and repo', (t) => {
  const dir = storyDirWith(t, {
    'REVIEW-a.md': '# prose review',
    'REVIEW-b.md': JSON.stringify({ repo: REVIEW_REPO }),
    'REVIEW-c.md': JSON.stringify({ repo: 'other/repo' }),
    'REVIEW-d.md': '{ broken',
    'REVIEW-e.md': JSON.stringify({}),
    'REVIEW-ruled.md': 'x',
    'ADJUDICATION-ruled.json': '{}',
    'REVIEW-unruled.md': 'x',
    'ADJUDICATION-unruled.json': '{}',
    'notes.md': 'not a review',
  });
  const { files } = storyDetails(dir, ['ADJUDICATION-ruled.json']);
  assert.deepEqual(files, ['REVIEW-a.md', 'REVIEW-b.md', 'REVIEW-ruled.md']);
});

test('storyDetails reads no folder it cannot trust, and joins decisions with the plan\'s own citations', (t) => {
  const unsafe = storyDirWith(t, { 'REVIEW-a.md': 'x' }, { safe: false });
  assert.deepEqual(storyDetails(unsafe, []).files, [], 'a records folder outside the planning root is not listed');

  const dir = storyDirWith(t, {}, {
    plan: '# plan\n- **Decisions:** D-9 keeps it\n**Decisions:** D-8',
    decisions: [{ id: 'D-1', title: 'T', text: 'body' }, { id: 'D-2' }],
  });
  assert.deepEqual(storyDetails(dir, []).decision,
    { scope: 'story', lines: ['D-1 T body', 'D-2', 'D-9 keeps it', 'D-8'] });
});

test('readAdjudications on a story ignores an unsafe folder and a record filed for another repo', (t) => {
  const record = JSON.stringify({ base_id: 'a'.repeat(40), head_id: 'b'.repeat(40), entries: [] });
  const named = 'ADJUDICATION-plan-one.json';
  const unsafe = storyDirWith(t, { [named]: record }, { safe: false });
  assert.deepEqual(readAdjudications(unsafe), { records: [], warnings: [] });

  const other = storyDirWith(t, { [named]: JSON.stringify({ ...JSON.parse(record), repo: 'other/repo' }) });
  assert.deepEqual(readAdjudications(other), { records: [], warnings: [] },
    'a record whose repo is not this story\'s repo never reaches the answer');

  const mine = storyDirWith(t, { [named]: JSON.stringify({ ...JSON.parse(record), repo: REVIEW_REPO }) });
  assert.deepEqual(readAdjudications(mine).records.map((r) => r.name), [named]);
});

test('readPhaseRecords answers empty for no directory, and for a recovered one it cannot open', () => {
  const empty = { context: '', summary: '', plan: '', planFile: null, warnings: [] };
  assert.deepEqual(readPhaseRecords(null), empty);
  assert.deepEqual(readPhaseRecords({ label: 'x', path: null }, '', '/tmp'), empty, 'no anchor, nothing to read');
  assert.deepEqual(readPhaseRecords({ label: 'x', path: null, recovered: { parent: 'a', tree: 't' } }, ''), empty,
    'an anchor and no repository, nothing to read');
});

test('readPhaseRecords warns, naming the code, when a present summary cannot be read', (t) => {
  const root = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'abc1234', 'x']]) });
  const outside = join(root, 'elsewhere.md');
  writeFileSync(outside, 'secret');
  rmSync(join(root, 'phases', '1', 'SUMMARY.md'));
  symlinkSync(outside, join(root, 'phases', '1', 'SUMMARY.md'));
  const dir = buildCommitIndex(root).dirs[0];
  const r = readPhaseRecords(dir, '1');
  assert.equal(r.summary, '');
  assert.deepEqual(r.warnings, ['phases/1/SUMMARY.md could not be read (EESCAPE); it did not reach the join']);
});

test('a phase directory that is a link out of the planning root is not walked', (t) => {
  const root = planningRoot(t, {});
  const elsewhere = planningRoot(t, { 'phases/1': commitsTable([['1', '1', 'abc1234', 'foreign']]) });
  mkdirSync(join(root, 'phases'));
  symlinkSync(join(elsewhere, 'phases', '1'), join(root, 'phases', '1'));
  assert.deepEqual(buildCommitIndex(root), { dirs: [], rows: [], warnings: [] });

  const linkedGroup = planningRoot(t, {});
  symlinkSync(join(elsewhere, 'phases'), join(linkedGroup, 'phases'));
  assert.deepEqual(buildCommitIndex(linkedGroup).dirs, []);
});

// --- Prune records and touched paths ---------------------------------------

const prune = (commit, date, parents, paths = []) => `\x01${commit}\x1f${date}\x1f${parents}\n${paths.join('\n')}\n`;

test('parsePruneRecords refuses a root close and a merge close by name, and keeps a one-parent close', () => {
  const sha = (c) => c.repeat(40);
  const out = parsePruneRecords([
    prune(sha('a'), '2026-01-01T00:00:00Z', ''),
    prune(sha('b'), '2026-01-02T00:00:00Z', `${sha('1')} ${sha('2')}`),
    prune(sha('c'), '2026-01-03T00:00:00Z', sha('3'), ['.planning/phases/4/SUMMARY.md']),
  ].join(''));
  const byCommit = Object.fromEntries(out.map((p) => [p.commit[0], p]));
  assert.equal(byCommit.a.refused, 'the close at aaaaaaaa is a root commit, so there is no parent tree to recover from');
  assert.equal(byCommit.a.parent, null);
  assert.equal(byCommit.b.refused, 'the close at bbbbbbbb is a merge with 2 parents, '
    + 'so the tree its phases were deleted from cannot be named without picking one arbitrarily');
  assert.equal(byCommit.b.parent, null);
  assert.equal(byCommit.c.refused, null);
  assert.equal(byCommit.c.parent, sha('3'));
  assert.deepEqual(byCommit.c.phases, [{ phase: '4', path: '.planning/phases/4/SUMMARY.md' }]);
});

test('parsePruneRecords orders newest first, breaks a date tie on the larger sha, and skips a record with no commit', () => {
  const sha = (c) => c.repeat(40);
  const out = parsePruneRecords([
    prune(sha('1'), '2026-01-01T00:00:00Z', sha('0')),
    prune(sha('3'), '2026-02-01T00:00:00Z', sha('0')),
    prune(sha('2'), '2026-02-01T00:00:00Z', sha('0')),
    '\x01\x1f2026-03-01T00:00:00Z\x1f\n',
    '\x01   \n',
  ].join(''));
  assert.deepEqual(out.map((p) => p.commit[0]), ['3', '2', '1']);
  assert.deepEqual(parsePruneRecords(undefined), []);
  assert.equal(parsePruneRecords(`\x01${sha('9')}\n`)[0].date, '', 'a header with no date field has an empty date');
});

test('findPruneCommits over a directory that is not a repository finds nothing and warns of nothing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-why-norepo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(findPruneCommits(dir), { prunes: [], warnings: [] });
});

test('touchedPaths drops anything that is not a hex commit id and answers once per commit, paths sorted', (t) => {
  const { dir, shas } = repoWithThreeCommits(t);
  assert.deepEqual([...touchedPaths(dir, ['--upload-pack=x', 'zzzz', '', undefined])], []);
  const got = touchedPaths(dir, [shas[1], shas[1], '--bad']);
  assert.deepEqual([...got], [[shas[1], ['f.txt']]]);
});

test('closeOver answers no close when handed none', () => {
  assert.equal(closeOver(undefined, '2026-01-01T00:00:00Z'), null);
  assert.equal(closeOver(null, '2026-01-01T00:00:00Z'), null);
});
