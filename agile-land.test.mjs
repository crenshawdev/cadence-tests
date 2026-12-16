// Zero-dep tests for /cad-land on the agile path.
// Run: node --test tests/agile-land.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerSetup, projectSettings, scratch } from './planning.test.mjs';
import { agileDir, releaseFile, releaseRecord, releasesDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { projectNames } from '../cadence-core/bin/lib/config-merge.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = import.meta.dirname;
const LAND = join(HERE, '..', 'cadence-core', 'bin', 'land-cleanup.mjs');
const RELEASE = '# Release: Toolshed\n\n## Epics\n\n- E-01: Lend tools\n';
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c' };
const json = (cmd, args, cwd, more) => {
  const r = spawnSync('node', [cmd, ...args], { cwd, encoding: 'utf8', env: { ...env, CADENCE_GLOBAL_CONFIG: join(cwd, 'no-global.json'), ...more } });
  return { ...JSON.parse(r.stdout), _exit: r.status };
};

// Keep main at the starting commit so later reviews belong only to the work branch.
function started(t, agile = true) {
  const root = join(scratch('cad-agile-land-', t), 'repo');
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'release/v5.0', root], { env });
  const dir = answerSetup(join(root, '.planning'));
  if (agile) {
    assert.equal(markAgile(dir).ok, true);
    mkdirSync(agileDir(dir));
    writeFileSync(releaseFile(agileDir(dir)), RELEASE);
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env });
  git('add', '-A');
  git('commit', '-q', '-m', 'docs: start the release');
  git('branch', 'main');
  return { root, dir, git };
}

// The tag decision reads the version from a closed release.
function record(version, more = {}) {
  return JSON.stringify({ version, title: `Release ${version}`, cut_at: 'a'.repeat(40), epics: [], ...more });
}

/** Close the release `version`: its folder under releases/ holds the record the land reads. */
function close(dir, version, more) {
  const file = releaseRecord(join(dir, 'agile'), version);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, record(version, more));
}

// A null name clears the repository's release branch.
function setReleaseBranch(dir, name) {
  projectSettings(dir, (c) => {
    const { release_branch_name: _drop, ...git } = c.git;
    c.git = { ...git, ...(name === null ? {} : { release_branch_name: name }) };
  });
}

test('land-cleanup only reaps the named source, even with a merged release branch before and after a close', (t) => {
  const { root, dir, git } = started(t);
  git('branch', 'cadence/other');
  const answer = () => json(LAND, ['cleanup', '--base', 'main'], root);
  assert.deepEqual([answer().branch, answer().reap], [null, false]);
  close(dir, '1.0.0');
  assert.deepEqual([answer().branch, answer().reap], [null, false]);
  const other = json(LAND, ['cleanup', '--base', 'main', '--branch', 'cadence/other'], root);
  assert.deepEqual([other.branch, other.reap], ['cadence/other', true]);
});

test('land-cleanup reaps nothing on an agile project when the release branch is not merged, whatever else is', (t) => {
  for (const others of [['cadence/other'], ['cadence/toolshed'], ['cadence/other', 'cadence/mine']]) {
    const { root, git } = started(t);
    for (const b of others) git('branch', b);
    // release/v5.0 moves ahead of main, so it isn't in git branch --merged main
    git('commit', '-q', '--allow-empty', '-m', 'work');
    const out = json(LAND, ['cleanup', '--base', 'main'], root);
    assert.deepEqual([out.branch, out.reap], [null, false], JSON.stringify([others, out]));
  }
});

test('land-cleanup never takes a release branch name that fails the grammar or sits only in the user-global layer', (t) => {
  const { root, dir, git } = started(t);
  git('branch', 'cadence/other');
  setReleaseBranch(dir, '-D');
  const bad = json(LAND, ['cleanup', '--base', 'main'], root);
  assert.deepEqual([bad.branch, bad.reap], [null, false], JSON.stringify(bad));
  setReleaseBranch(dir, null);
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

test('land-cleanup in a bare planning folder prints no release', (t) => {
  const root = join(scratch('cad-land-old-', t), 'repo');
  mkdirSync(join(root, '.planning'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: root, env });
  assert.equal('release' in json(LAND, ['cleanup', '--base', 'main'], root), false);
});

const skill = readFileSync(join(HERE, '..', 'skills', 'cad-land', 'SKILL.md'), 'utf8');
const workflow = name => readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'land-' + name + '.md'), 'utf8');

test('the unattended gate checks the branch before opening a request and merging', () => {
  assert.match(skill, /git-publish\.mjs" authorized[^]*ok:true[^]*land-unattended\.md/);
  const chain = workflow('unattended');
  assert.match(chain, /land-cleanup\.mjs" gate --dir <root> --base <base>[^]*action: "halt"[^.]*stop/);
  assert.match(chain, /gate --dir[^]*git-publish\.mjs" open[^]*test-policy check .* --commit <sha>[^]*ci-status .* --commit <sha> --wait 540[^]*git-publish\.mjs" merge/);
  assert.match(readFileSync(join(HERE, '..', 'skills', 'cad-agile', 'SKILL.md'), 'utf8'), /^ {2}- SlashCommand$/m);
});

test('only a matching ruling clears each story, sprint or task review on the branch', (t) => {
  for (const agile of [true, false]) {
    const { root, dir, git } = started(t, agile);
    const global = join(root, '..', 'global.json');
    // the project's yes is in its own section of the same file as the user's top-level yes
    writeFileSync(global, JSON.stringify({ git: { auto_close: true }, projects: { [projectNames(root).path]: { git: { auto_close: true } } } }));
    const base = git('rev-parse', 'main').trim();
    git('commit', '-q', '--allow-empty', '-m', 'work');
    const head = git('rev-parse', 'HEAD').trim();
    const gate = () => json(LAND, ['gate', '--dir', root, '--base', 'main'], root, { CADENCE_GLOBAL_CONFIG: global }).action;
    const range = base.slice(0, 16) + '-' + head.slice(0, 16);
    const command = 'task-' + head.slice(0, 16);
    const paths = agile ? ['stories/ST-1.json.records', 'sprints/1/sprint.json.records', 'tasks/fix'] : ['tasks/fix'];
    for (const path of paths) {
      const folder = join(agile ? agileDir(dir) : dir, path);
      mkdirSync(folder, { recursive: true });
      const review = key => writeFileSync(join(folder, 'REVIEW-risk_surface-' + key + '.md'), `Range: ${base}..${head}`);
      const rule = key => writeFileSync(join(folder, 'ADJUDICATION-risk_surface-' + key + '.json'), JSON.stringify({ head_id: head, entries: [] }));
      review(range);
      rule(head.slice(0, 16) + '-' + head.slice(0, 16));
      rule(command);
      assert.equal(gate(), 'halt', path);
      rule(range);
      assert.equal(gate(), 'proceed', path);
      review(command + '-r2');
      const other = 'debug-' + head.slice(0, 16);
      rule(other + '-r2');
      assert.equal(gate(), 'halt', path);
      rule(command + '-r2');
      assert.equal(gate(), 'proceed', path);
      review(other);
      assert.equal(gate(), 'proceed', path);
    }
  }
});

test('land publishes the closed release tag only after rechecking the remote and asking', (t) => {
  assert.match(skill, /release\.version[^]*git-publish\.mjs" release --dir <root> --version <version>[^]*land-release\.md/);
  assert.match(workflow('after'), /\/cad-release[^]*land-release\.md[^]*git\.create_tag[^]*manifest/);
  const release = workflow('release');
  assert.doesNotMatch(release, /git tag\b/);
  const tag = release.slice(release.indexOf('action: "tag"'));
  assert.match(tag, /git fetch origin[^]*`release`[^]*`tag`[^]*header: "Push tag"[^]*git push origin '<refspec>'/);
  assert.doesNotMatch(tag.slice(0, tag.indexOf('header:')), /git push/);

  // A different landing target can have the tagged commit before the release base does.
  const { root, dir, git } = started(t);
  git('commit', '--allow-empty', '-qm', 'release');
  git('branch', 'staging');
  const origin = join(root, '..', 'origin.git');
  git('clone', '--bare', '-q', root, origin);
  git('remote', 'add', 'origin', origin);
  git('switch', '-q', 'main');
  git('merge', '--ff-only', 'staging');
  close(dir, '1.0.0');
  const publish = join(HERE, '..', 'cadence-core', 'bin', 'git-publish.mjs');
  const plan = () => json(publish, ['release', '--dir', root, '--version', '1.0.0'], root);
  assert.equal(plan().reason, 'missing-tag');
  git('tag', '1.0.0');
  assert.equal(plan().action, 'request');
  const call = skill.match(/git-publish\.mjs" (release .+)/)[1];
  const values = { '<root>': root, '<version>': '1.0.0', '<base>': 'staging', '<main>': 'main' };
  const result = json(publish, call.split(' ').map(arg => values[arg] ?? arg), root);
  assert.equal(result.action, 'request', JSON.stringify(result));
});
