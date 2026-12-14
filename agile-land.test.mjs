// Zero-dep tests for /cad-land's reads on the agile path - the deferred queue in each task's folder, and the branch the
// release was built on, named from the release's config and its closed record.
// Run: node --test tests/agile-land.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, releaseFile, releaseRecord, releasesDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = import.meta.dirname;
const PLANNING = join(HERE, '..', 'cadence-core', 'bin', 'planning.mjs');
const LAND = join(HERE, '..', 'cadence-core', 'bin', 'land-cleanup.mjs');
const RELEASE = '# Release: Toolshed\n\n## Epics\n\n- E-01: Lend tools\n';
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c' };
const json = (cmd, args, cwd, more) => {
  const r = spawnSync('node', [cmd, ...args], { cwd, encoding: 'utf8', env: { ...env, ...more } });
  return { ...JSON.parse(r.stdout), _exit: r.status };
};

/** An open release, written as the file the land reads, in a repository on its release branch, with main at the same commit. */
function started(t) {
  const root = join(scratch('cad-agile-land-', t), 'repo');
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'release/v5.0', root], { env });
  const dir = answerSetup(join(root, '.planning'));
  assert.equal(markAgile(dir).ok, true);
  mkdirSync(agileDir(dir));
  writeFileSync(releaseFile(agileDir(dir)), RELEASE);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env });
  git('add', '-A');
  git('commit', '-q', '-m', 'docs: start the release');
  git('branch', 'main');
  return { root, dir, git };
}

test('deferred list on an agile project names a story\'s queued findings in its task folder, and none once a ruling sits beside them', (t) => {
  const { root, dir, git } = started(t);
  const task = join(dir, 'agile', 'tasks', 'e-01-1');
  mkdirSync(task, { recursive: true });
  const payload = join(root, '..', 'payload.json');
  writeFileSync(payload, JSON.stringify({ findings: [{ file: 'src.js', line: 1, severity: 'high', claim: 'x', failure_scenario: 'y' }] }));
  const base = git('rev-parse', '--short', 'HEAD').trim();
  const recorded = json(PLANNING, ['--dir', dir, 'deferred', 'record', '--phase', '0', '--trigger', 'risk_surface', '--discriminator', 'a-b',
    '--base', base, '--head', 'HEAD', '--payload', payload, '--task', 'e-01-1'], root);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const listed = json(PLANNING, ['--dir', dir, 'deferred', 'list'], root);
  assert.deepEqual([listed.ok, listed.findings, listed.members.map((m) => [m.phase, m.trigger, m.discriminator])],
    [true, 1, [['0', 'risk_surface', 'a-b']]], JSON.stringify(listed));
  assert.match(listed.members[0].path, /^agile\/tasks\/e-01-1\//);
  writeFileSync(join(task, 'ADJUDICATION-risk_surface-a-b.json'), '{}\n');
  assert.deepEqual(json(PLANNING, ['--dir', dir, 'deferred', 'list'], root).members, []);
});

/** The record `release write` leaves for `version`, in the shape D-11 gives it; `more` replaces fields of it. */
function record(version, more = {}) {
  return JSON.stringify({ version, title: `Release ${version}`, cut_at: 'a'.repeat(40), epics: [], ...more });
}

/** Close the release `version`: its folder under releases/ holds the record the land reads. */
function close(dir, version, more) {
  const file = releaseRecord(join(dir, 'agile'), version);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, record(version, more));
}

/** Set the repository layer's `git` block to what `answerSetup` wrote plus `extra`; `name` null drops the release branch name. */
function setGit(dir, extra, name = 'release/v5.0') {
  const config = join(dir, 'config.json');
  const c = JSON.parse(readFileSync(config, 'utf8'));
  const { release_branch_name: _drop, ...git } = c.git;
  writeFileSync(config, JSON.stringify({ ...c, git: { ...git, ...(name === null ? {} : { release_branch_name: name }), ...extra } }));
}

test('land-cleanup names the release branch from git.release_branch_name, before and after a close', (t) => {
  const { root, dir, git } = started(t);
  // a second merged cadence/* branch, so the one-branch fallback can't name toolshed for it
  git('branch', 'cadence/other');
  const answer = () => json(LAND, ['cleanup', '--base', 'main'], root);
  assert.deepEqual([answer().branch, answer().reap], ['release/v5.0', true]);
  close(dir, '1.0.0');
  assert.deepEqual([answer().branch, answer().reap], ['release/v5.0', true]);
  // the old path's configured name doesn't name it, though a merged branch of that name exists
  git('branch', 'cadence/mine');
  setGit(dir, { integration_branch_name: 'cadence/mine' });
  assert.deepEqual([answer().branch, answer().reap], ['release/v5.0', true]);
  // --branch still overrides
  const other = json(LAND, ['cleanup', '--base', 'main', '--branch', 'cadence/other'], root);
  assert.deepEqual([other.branch, other.reap], ['cadence/other', true]);
});

test('land-cleanup reaps nothing on an agile project when the release branch is not merged, whatever else is', (t) => {
  for (const others of [['cadence/other'], ['cadence/toolshed'], ['cadence/other', 'cadence/mine']]) {
    const { root, dir, git } = started(t);
    for (const b of others) git('branch', b);
    // release/v5.0 moves ahead of main, so it isn't in git branch --merged main
    git('commit', '-q', '--allow-empty', '-m', 'work');
    setGit(dir, { integration_branch_name: 'cadence/mine' });
    const out = json(LAND, ['cleanup', '--base', 'main'], root);
    assert.deepEqual([out.branch, out.reap], [null, false], JSON.stringify([others, out]));
  }
});

test('land-cleanup never takes a release branch name that fails the grammar or sits only in the user-global layer', (t) => {
  const { root, dir, git } = started(t);
  git('branch', 'cadence/other');
  setGit(dir, {}, '-D');
  const bad = json(LAND, ['cleanup', '--base', 'main'], root);
  assert.deepEqual([bad.branch, bad.reap], [null, false], JSON.stringify(bad));
  setGit(dir, {}, null);
  const globalFile = join(scratch('cad-land-global-', t), 'global.json');
  writeFileSync(globalFile, JSON.stringify({ git: { release_branch_name: 'release/v5.0' } }));
  const out = json(LAND, ['cleanup', '--base', 'main'], root, { CADENCE_GLOBAL_CONFIG: globalFile });
  assert.deepEqual([out.branch, out.reap], [null, false], JSON.stringify(out));
});

test('land-cleanup prints the newest closed release for the tag: the highest version, and never a folder git would refuse as a tag', (t) => {
  const { root, dir } = started(t);
  const cleanup = () => json(LAND, ['cleanup', '--base', 'main'], root);
  assert.equal(cleanup().release, null);
  close(dir, '1.0.0');
  assert.deepEqual(cleanup().release, { version: '1.0.0', title: 'Release 1.0.0' });
  close(dir, '0.10.0');
  close(dir, '1.2.0', { title: 'Toolshed' });
  const releases = releasesDir(join(dir, 'agile'));
  utimesSync(join(releases, '1.2.0'), 1e9, 1e9);
  // newer than 1.2.0, so a newest-by-mtime pick would take one of them
  for (const name of ['1.1.0', 'notes', '9.9.9;touch pwned', '-f']) {
    mkdirSync(join(releases, name));
    writeFileSync(join(releases, name, 'release.json'), record(name));
  }
  const out = cleanup();
  assert.deepEqual(out.release, { version: '1.2.0', title: 'Toolshed' }, JSON.stringify(out));
  assert.equal(out.warnings.filter((w) => w.includes('9.9.9;touch pwned') || w.includes('"-f"')).length, 2, JSON.stringify(out.warnings));
});

test('land-cleanup names the newest release with a null title for every record it cannot trust, and never fails', (t) => {
  const { root, dir } = started(t);
  const agile = join(dir, 'agile');
  const file = releaseRecord(agile, '1.0.0');
  mkdirSync(join(file, '..'), { recursive: true });
  const target = join(scratch('cad-land-link-', t), 'real.json');
  writeFileSync(target, record('1.0.0'));
  const cases = {
    'only a release.md': () => writeFileSync(join(file, '..', 'release.md'), RELEASE),
    'not JSON': () => writeFileSync(file, '# Release: Toolshed\n'),
    'a symbolic link': () => symlinkSync(target, file),
    'a number for a title': () => writeFileSync(file, record('1.0.0', { title: 7 })),
    'a title of two lines': () => writeFileSync(file, record('1.0.0', { title: 'a\nb' })),
    'another version inside': () => writeFileSync(file, record('1.0.0', { version: '9.9.9' })),
    'a folder where the record is': () => mkdirSync(file),
  };
  for (const [name, make] of Object.entries(cases)) {
    for (const f of ['release.json', 'release.md']) rmSync(join(file, '..', f), { recursive: true, force: true });
    make();
    const r = spawnSync('node', [LAND, 'cleanup', '--base', 'main'], { cwd: root, encoding: 'utf8', env });
    const out = JSON.parse(r.stdout);
    assert.deepEqual([r.status, out.ok, out.release], [0, true, { version: '1.0.0', title: null }], `${name}: ${r.stdout}`);
  }
});

test('land-cleanup on the old path prints no release', (t) => {
  const root = join(scratch('cad-land-old-', t), 'repo');
  mkdirSync(join(root, '.planning'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: root, env });
  assert.equal('release' in json(LAND, ['cleanup', '--base', 'main'], root), false);
});

test('the land\'s merge gate reads each task\'s rulings on an agile project, and its tag takes the newest closed release', () => {
  const land = readFileSync(join(HERE, '..', 'skills', 'cad-land', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  assert.ok(land.includes('and on an agile project (`.planning/agile/` there) its one root, each task\'s folder `.planning/agile/tasks/*/`'));
  assert.ok(land.includes('Then name on `unruled` every `REVIEW-risk_surface*.md` nothing ruled - from those roots'));
  assert.ok(land.includes('shipped version - on an agile project the `release.version` the `cleanup` call above printed'));
  assert.ok(land.includes('else the manifest\'s `version`'));
  const skill = readFileSync(join(HERE, '..', 'skills', 'cad-agile', 'SKILL.md'), 'utf8');
  assert.match(skill, /^ {2}- SlashCommand$/m);
});

test('the land\'s release-tag block leaves the agile path\'s tag to /cad-release and offers it for pushing only once main\'s merge is on the remote', () => {
  const land = readFileSync(join(HERE, '..', 'skills', 'cad-land', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  const block = land.slice(land.indexOf('**Release tag on the pulled base'), land.indexOf('Then compute the reap decision'));
  assert.ok(block.length > 0 && land.includes('Then compute the reap decision'));
  const agile = block.slice(block.indexOf('On an agile project `/cad-release`'), block.indexOf('Skip silently'));
  assert.ok(agile.includes('`/cad-release` has already made that tag'), agile);
  // a missing tag names /cad-release, and no tag is cut on this arm
  assert.ok(agile.includes('With no such tag, say in one line that `/cad-release` finishes the release'), agile);
  assert.ok(!agile.includes('git tag'), agile);
  // the arm for a tag held here and not on the remote asks "Push tag" once the merge-base check has passed
  const ask = block.indexOf('header: "Push tag"');
  assert.ok(agile.includes("git ls-remote --tags origin '<version>'"));
  const ancestor = block.indexOf('git merge-base --is-ancestor');
  assert.ok(ancestor > 0 && ancestor < ask, 'the ancestry read comes before the question');
  assert.ok(block.indexOf('git ls-remote') < ancestor);
  // the commit is read against the main /cad-release merged into (the first protected branch), never land's base
  const guard = block.slice(ancestor, ask);
  assert.ok(guard.includes("'origin/<main>'") && guard.includes('first `git.protected_branches` entry'), guard);
  assert.ok(!guard.includes('origin/<base>'), guard);
  // never a push before the question, and the arm is outside the git.create_tag condition
  assert.ok(!block.slice(0, ask).includes('git push'));
  assert.ok(block.indexOf('`git.create_tag`') < block.indexOf('On an agile project `/cad-release`'));
  assert.ok(!agile.includes('when `git.create_tag` is true'), agile);
  // the skip no longer covers every existing tag
  assert.match(block.slice(block.indexOf('Skip silently')), /^Skip silently when .*the tag is already on the remote/);
});
