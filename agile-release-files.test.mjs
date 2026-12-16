// Zero-dep tests for agile.mjs release files: with git.release_files on in the repository's own config, a release sets its version in the manifests that exist and and nothing is written when any file would be refused.
// Run: node --test tests/agile-release-files.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, agileEnv, nameRelease, startedAgile } from './planning.test.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { readFileAt, unsavedAt } from '../cadence-core/bin/lib/agile-git.mjs';
import { readCurrentBranch } from '../cadence-core/bin/lib/git-head.mjs';
import { releaseFiles } from '../cadence-core/bin/lib/agile-release-files.mjs';

const PLUGIN = '.claude-plugin/plugin.json';
const PACKAGE = 'package.json';
const ALL = [PLUGIN, PACKAGE];
const BRANCH = 'release/v1.2.0';

const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: agileEnv(dir) }).trim();
const put = (dir, path, text) => { mkdirSync(dirname(join(dirname(dir), path)), { recursive: true }); writeFileSync(join(dirname(dir), path), text); };
const read = (dir, path) => (existsSync(join(dirname(dir), path)) ? readFileSync(join(dirname(dir), path), 'utf8') : null);
/** Every governed file's bytes, null for one that isn't there. */
const bytes = (dir) => Object.fromEntries(ALL.map((p) => [p, read(dir, p)]));
const call = (dir, version = 'v1.2.0') => agileCli(dir, 'release', 'files', '--version', version);
const commit = (dir, ...paths) => { git(dir, 'add', '--', ...paths); git(dir, 'commit', '-q', '-m', 'save', '--', ...paths); };
/** The same work with the day handed in, so a test can fix it. */
function viaLib(dir, today, version = 'v1.2.0') {
  const root = dirname(dir);
  return releaseFiles(agileDir(dir), root, version, {
    branch: BRANCH, today, current: () => readCurrentBranch(root),
    unsaved: (paths) => unsavedAt(root, { dir: '.', files: paths.map((path) => ({ path, text: null })), skip: [] }),
    headText: (path) => readFileAt(root, 'HEAD', path),
  });
}

const PLUGIN_TEXT = '{\r\n  "name": "toolshed",\r\n  "engines": { "version": "0.0.1" },\r\n  "version": "0.9.0",\r\n  "keywords": ["a"]\r\n}\r\n';
const PACKAGE_TEXT = '{\n    "name": "toolshed",\n    "version": "0.9.0",\n    "scripts": { "test": "node --test" }\n}';
/**
 * A scratch repository on main holding `files` (path to text) and then on the release branch release/v1.2.0, with an agile start made. `setting` is git.release_files in the repository's own config,
 * `global` the same key in the user-global file alone.
 */
function project(t, files, { setting = true, global = false } = {}) {
  const dir = startedAgile('cad-relfiles-', t);
  const file = join(dir, 'config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, `${JSON.stringify(setting ? { ...cfg, git: { ...cfg.git, release_files: true } } : cfg, null, 2)}\n`);
  if (global) writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ git: { release_files: true } }));
  nameRelease(dir, BRANCH);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [path, text] of Object.entries(files)) put(dir, path, text);
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  if (Object.keys(files).length > 0) commit(dir, ...Object.keys(files));
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', BRANCH);
  return dir;
}

test('both manifests get the version and only the top-level value changes, whatever their line endings and finishing newline', (t) => {
  const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT });
  const got = call(dir);
  assert.deepEqual([got.ok, got.files, got.changed], [true, [PLUGIN, PACKAGE], [PLUGIN, PACKAGE]]);
  assert.equal(read(dir, PLUGIN), PLUGIN_TEXT.replace('"version": "0.9.0"', '"version": "1.2.0"'));
  assert.equal(read(dir, PACKAGE), PACKAGE_TEXT.replace('"version": "0.9.0"', '"version": "1.2.0"'));
  assert.match(read(dir, PLUGIN), /"engines": \{ "version": "0\.0\.1" \}/);
});

test('a project with one manifest is set and the other is never made', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  const got = call(dir);
  assert.deepEqual([got.ok, got.files, got.changed], [true, [PACKAGE], [PACKAGE]]);
  assert.equal(read(dir, PACKAGE), PACKAGE_TEXT.replace('0.9.0', '1.2.0'));
  assert.equal(read(dir, PLUGIN), null);
});

test('a second run with the first one uncommitted changes no file and lists them again, and a committed set run lists them with nothing changed', (t) => {
  const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT });
  assert.equal(call(dir).ok, true);
  const after = bytes(dir);
  const again = call(dir);
  assert.deepEqual([again.ok, again.files, again.changed], [true, ALL, []]);
  assert.deepEqual(bytes(dir), after);
  commit(dir, ...ALL);
  const done = call(dir);
  assert.deepEqual([done.ok, done.files, done.changed], [true, ALL, []]);
  assert.deepEqual(bytes(dir), after);
});

test('with the setting unset, or set only in the user-global file, no file is touched and no file is listed', (t) => {
  for (const o of [{ setting: false }, { setting: false, global: true }]) {
    const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT }, o);
    const before = bytes(dir);
    const got = call(dir);
    assert.deepEqual([got.ok, got.files, got.changed], [true, [], []], JSON.stringify(o));
    assert.deepEqual(bytes(dir), before);
  }
});

test('a manifest with no top-level version, one that is no JSON, and one with a non-string version are each refused by name with nothing written', (t) => {
  for (const bad of ['{ "name": "x", "nested": { "version": "1.0.0" } }\n', '{ "name": ', '{ "version": 3 }\n']) {
    const dir = project(t, { [PLUGIN]: bad, [PACKAGE]: PACKAGE_TEXT });
    const before = bytes(dir);
    const got = call(dir);
    assert.deepEqual([got.ok, got.reason], [false, 'bad-manifest'], bad);
    assert.match(got.detail, /\.claude-plugin\/plugin\.json/);
    assert.deepEqual(bytes(dir), before);
  }
});

test('HEAD on another branch is refused and writes nothing', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  git(dir, 'switch', '-q', 'main');
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason], [false, 'wrong-branch']);
  assert.match(got.hint, /git switch release\/v1\.2\.0/);
  assert.deepEqual(bytes(dir), before);
});

test('a version git takes as no tag is refused as bad-version whether the setting is on or off, before any file is read', (t) => {
  for (const setting of [true, false]) {
    const dir = project(t, { [PACKAGE]: '{ not json' }, { setting });
    const before = bytes(dir);
    const got = call(dir, 'v1 2');
    assert.deepEqual([got.ok, got.reason], [false, 'bad-version'], String(setting));
    assert.deepEqual(bytes(dir), before);
  }
});

test('a missing --version is refused by name', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  assert.equal(agileCli(dir, 'release', 'files').reason, 'missing-flag');
});

test('a manifest committed at the version with another edit uncommitted is refused by name, and the manifest still at the old version is left alone', (t) => {
  const dir = project(t, { [PLUGIN]: PLUGIN_TEXT.replace('0.9.0', '1.2.0'), [PACKAGE]: PACKAGE_TEXT });
  put(dir, PLUGIN, `${read(dir, PLUGIN).replace('"a"', '"a", "b"')}`);
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'unsaved-changes', [PLUGIN]]);
  assert.match(got.hint, /commit the changes or undo them/);
  assert.deepEqual(bytes(dir), before);
});

test('an uncommitted manifest that HEAD does not hold, and a manifest that is a folder, are each refused by name', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  put(dir, PLUGIN, PLUGIN_TEXT);
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'unsaved-changes', [PLUGIN]]);
  assert.deepEqual(bytes(dir), before);
  const odd = project(t, { [PACKAGE]: PACKAGE_TEXT });
  mkdirSync(join(dirname(odd), PLUGIN), { recursive: true });
  assert.equal(call(odd).reason, 'file-unreadable');
});

test('a run stopped before its commit passes when the file on disk is the made text in CRLF and HEAD holds it in LF', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  const crlf = PACKAGE_TEXT.replace('0.9.0', '1.2.0').replace(/\n/g, '\r\n');
  put(dir, PACKAGE, crlf);
  const got = call(dir);
  assert.deepEqual([got.ok, got.changed], [true, []], JSON.stringify(got));
  assert.equal(read(dir, PACKAGE), crlf);
});

