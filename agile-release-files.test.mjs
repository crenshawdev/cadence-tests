// Zero-dep tests for agile.mjs release files: with git.release_files on in the repository's own config, a release sets its version in the manifests that exist and dates the changelog's Unreleased section, and nothing is written when any file would be refused.
// Run: node --test tests/agile-release-files.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, agileEnv, nameRelease, startedAgile } from './planning.test.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { readFileAt, unsavedAt } from '../cadence-core/bin/lib/agile-git.mjs';
import { readCurrentBranch } from '../cadence-core/bin/lib/git-head.mjs';
import { releaseFiles } from '../cadence-core/bin/lib/agile-release-files.mjs';

const PLUGIN = '.claude-plugin/plugin.json';
const PACKAGE = 'package.json';
const LOG = 'CHANGELOG.md';
const ALL = [PLUGIN, PACKAGE, LOG];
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
const LOG_TEXT = [
  '# Changelog', '', 'All notable changes.', '', '## [Unreleased]', '', '### Added', '', '- A new thing.', '', '### Fixed', '', '- A fixed thing.', '',
  '## [1.1.0] - 2026-01-02', '', '### Added', '', '- An older thing.', '', '[Unreleased]: https://example.test/compare/v1.1.0...HEAD', '',
].join('\n');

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
  assert.equal(read(dir, LOG), null);
});

test('a project with one manifest is set and the other is never made', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  const got = call(dir);
  assert.deepEqual([got.ok, got.files, got.changed], [true, [PACKAGE], [PACKAGE]]);
  assert.equal(read(dir, PACKAGE), PACKAGE_TEXT.replace('0.9.0', '1.2.0'));
  assert.equal(read(dir, PLUGIN), null);
});

test('a second run with the first one uncommitted changes no file and lists them again, and a committed set run lists them with nothing changed', (t) => {
  const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT, [LOG]: LOG_TEXT });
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
    const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT, [LOG]: LOG_TEXT }, o);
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

// ---- the changelog ----

const section = (text, heading) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(heading));
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  return lines.slice(at, end < 0 ? undefined : end).join('\n');
};

test('the Unreleased entries move under the dated heading with an empty Unreleased above and an older section untouched, and a later second run changes nothing', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT, [LOG]: LOG_TEXT });
  const got = viaLib(dir, '2026-12-16');
  assert.deepEqual([got.ok, got.files, got.changed], [true, [PACKAGE, LOG], [PACKAGE, LOG]]);
  const now = read(dir, LOG);
  assert.equal(now, LOG_TEXT.replace('## [Unreleased]\n\n### Added', '## [Unreleased]\n\n## [1.2.0] - 2026-12-16\n\n### Added'));
  assert.equal(section(now, '## [Unreleased]').trim(), '## [Unreleased]');
  assert.match(section(now, '## [1.2.0]'), /A new thing[^]*A fixed thing/);
  assert.equal(section(now, '## [1.1.0]'), section(LOG_TEXT, '## [1.1.0]'));
  const after = bytes(dir);
  const later = viaLib(dir, '2027-01-05');
  assert.deepEqual([later.ok, later.changed], [true, []], JSON.stringify(later));
  assert.deepEqual(bytes(dir), after);
});

test('the changelog keeps its own line endings, and an Unreleased heading with no blank line after it still leaves an empty Unreleased above the new heading', (t) => {
  const log = '# Changelog\r\n\r\n## [Unreleased]\r\n### Added\r\n- A thing.\r\n\r\n## [1.1.0] - 2026-01-02\r\n- Old.\r\n';
  const dir = project(t, { [LOG]: log });
  assert.equal(viaLib(dir, '2026-12-16').ok, true);
  assert.equal(read(dir, LOG), '# Changelog\r\n\r\n## [Unreleased]\r\n\r\n## [1.2.0] - 2026-12-16\r\n\r\n### Added\r\n- A thing.\r\n\r\n## [1.1.0] - 2026-01-02\r\n- Old.\r\n');
});

test('a heading inside a code fence is no heading: neither the fenced Unreleased nor the fenced end of the section counts', (t) => {
  const log = '# Changelog\n\n## [Unreleased]\n\n- Documented the layout:\n\n```md\n## [1.1.0] - 2026-01-02\n```\n\n## [1.1.0] - 2026-01-02\n\n- Old.\n';
  const dir = project(t, { [LOG]: log });
  assert.equal(viaLib(dir, '2026-12-16').ok, true);
  assert.equal(read(dir, LOG), log.replace('## [Unreleased]\n\n- Documented', '## [Unreleased]\n\n## [1.2.0] - 2026-12-16\n\n- Documented'));
  const fenced = project(t, { [LOG]: '# Changelog\n\n```md\n## [Unreleased]\n- x\n```\n' });
  assert.equal(viaLib(fenced, '2026-12-16').reason, 'changelog-no-heading');
});

test('an Unreleased section holding only headings is refused by name, both with no section for the version and above an empty one, and no file is written', (t) => {
  const bare = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n### Fixed\n\n## [1.1.0] - 2026-01-02\n\n- Old.\n\n[Unreleased]: https://example.test/compare\n';
  for (const log of [bare, bare.replace('## [1.1.0]', '## [1.2.0] - 2026-12-01\n\n### Added\n\n## [1.1.0]')]) {
    const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT, [LOG]: log });
    const before = bytes(dir);
    const got = call(dir);
    assert.deepEqual([got.ok, got.reason], [false, 'changelog-empty']);
    assert.match(got.detail, /CHANGELOG\.md/);
    assert.match(got.hint, /write the release's entries/);
    assert.deepEqual(bytes(dir), before);
  }
});

test('entries left under Unreleased beside the version\'s section, and a changelog with neither heading, are each refused by name with nothing written', (t) => {
  const left = '# Changelog\n\n## [Unreleased]\n\n- Late.\n\n## [1.2.0] - 2026-12-01\n\n- Early.\n';
  const none = '# Changelog\n\n## [1.1.0] - 2026-01-02\n\n- Old.\n';
  for (const [log, reason] of [[left, 'changelog-entries-left'], [none, 'changelog-no-heading']]) {
    const dir = project(t, { [PACKAGE]: PACKAGE_TEXT, [LOG]: log });
    const before = bytes(dir);
    const got = call(dir);
    assert.deepEqual([got.ok, got.reason], [false, reason]);
    assert.deepEqual(bytes(dir), before);
  }
});

test('a version whose section holds the entries already and an Unreleased with none is done, and its date stays', (t) => {
  const log = '# Changelog\n\n## [Unreleased]\n\n## [1.2.0] - 2026-12-01\n\n- Early.\n';
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT, [LOG]: log });
  const got = call(dir);
  assert.deepEqual([got.ok, got.files, got.changed], [true, [PACKAGE, LOG], [PACKAGE]]);
  assert.equal(read(dir, LOG), log);
});

test('with the setting unset the changelog keeps its bytes, and through the call the dated heading carries a UTC day', (t) => {
  const off = project(t, { [LOG]: LOG_TEXT }, { setting: false });
  assert.equal(call(off).ok, true);
  assert.equal(read(off, LOG), LOG_TEXT);
  const on = project(t, { [LOG]: LOG_TEXT });
  assert.equal(call(on).ok, true);
  assert.match(read(on, LOG), /^## \[1\.2\.0\] - \d{4}-\d{2}-\d{2}$/m);
});

test('a changelog edit no commit has is refused beside a manifest the call would set, and neither is written', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT, [LOG]: LOG_TEXT });
  put(dir, LOG, `${LOG_TEXT}\n- Stray.\n`);
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'unsaved-changes', [LOG]]);
  assert.deepEqual(bytes(dir), before);
});

// ---- review findings ----

test('a tracked manifest deleted and not committed is refused by name beside a valid file, while a path neither on disk nor at HEAD is still skipped', (t) => {
  const dir = project(t, { [PLUGIN]: PLUGIN_TEXT, [PACKAGE]: PACKAGE_TEXT });
  rmSync(join(dirname(dir), PLUGIN));
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason, got.files], [false, 'unsaved-changes', [PLUGIN]]);
  assert.deepEqual(bytes(dir), before);
  const skipped = project(t, { [PACKAGE]: PACKAGE_TEXT });
  const ok = call(skipped);
  assert.deepEqual([ok.ok, ok.files, ok.changed], [true, [PACKAGE], [PACKAGE]]);
});

test('an indented older heading still ends an empty Unreleased section, so the empty section is refused', (t) => {
  const log = '# Changelog\n\n## [Unreleased]\n\n  ## [1.1.0] - 2026-01-02\n\n- Old.\n';
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT, [LOG]: log });
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason], [false, 'changelog-empty']);
  assert.deepEqual(bytes(dir), before);
});

test('an Unreleased section holding only an HTML comment, on one line or several, is empty, and a comment beside a real entry is filed with its text kept', (t) => {
  for (const note of ['<!-- Add entries here -->', '<!--\nAdd entries\nhere\n-->']) {
    const dir = project(t, { [PACKAGE]: PACKAGE_TEXT, [LOG]: `# Changelog\n\n## [Unreleased]\n\n${note}\n\n## [1.1.0] - 2026-01-02\n\n- Old.\n` });
    const before = bytes(dir);
    const got = call(dir);
    assert.deepEqual([got.ok, got.reason], [false, 'changelog-empty'], note);
    assert.deepEqual(bytes(dir), before);
  }
  const log = '# Changelog\n\n## [Unreleased]\n\n<!-- Add entries here -->\n- A real thing.\n\n## [1.1.0] - 2026-01-02\n\n- Old.\n';
  const dir = project(t, { [LOG]: log });
  assert.equal(viaLib(dir, '2026-12-16').ok, true);
  assert.equal(read(dir, LOG), log.replace('## [Unreleased]\n\n<!--', '## [Unreleased]\n\n## [1.2.0] - 2026-12-16\n\n<!--'));
});

test('a changelog that is not valid UTF-8 is refused by name when the call would change it, with nothing written, and left alone when it is done already', (t) => {
  const dir = project(t, { [PACKAGE]: PACKAGE_TEXT });
  const latin = Buffer.from(LOG_TEXT.replace('A new thing.', 'Café'), 'latin1');
  writeFileSync(join(dirname(dir), LOG), latin);
  commit(dir, LOG);
  const before = bytes(dir);
  const got = call(dir);
  assert.deepEqual([got.ok, got.reason], [false, 'not-utf8']);
  assert.match(got.detail, /CHANGELOG\.md/);
  assert.deepEqual(bytes(dir), before);
  assert.ok(readFileSync(join(dirname(dir), LOG)).equals(latin));
  const done = project(t, { [PACKAGE]: PACKAGE_TEXT });
  const filed = Buffer.from('# Changelog\n\n## [Unreleased]\n\n## [1.2.0] - 2026-12-01\n\n- Café.\n', 'latin1');
  writeFileSync(join(dirname(done), LOG), filed);
  commit(done, LOG);
  const ok = call(done);
  assert.deepEqual([ok.ok, ok.changed], [true, [PACKAGE]]);
  assert.ok(readFileSync(join(dirname(done), LOG)).equals(filed));
});
