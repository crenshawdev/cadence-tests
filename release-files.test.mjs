// Zero-dep test for release-files.mjs: a release's version goes into the manifests and the changelog gets today's date, all of them or none, and only in files git tracks.
// Run: node --test tests/release-files.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'release-files.mjs');
const PLUGIN = '.claude-plugin/plugin.json';
const PACKAGE = 'package.json';
const LOG = 'CHANGELOG.md';
// CRLF and a nested version, which both have to stay as they are
const PLUGIN_TEXT = '{\r\n  "engines": { "version": "0.0.1" },\r\n  "version": "0.9.0"\r\n}\r\n';
const PACKAGE_TEXT = '{\n  "name": "toolshed",\n  "version": "0.9.0"\n}';
const EMPTY = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n## [6.0.0] - 2026-01-02\n\n- Old.\n';
const FILLED = EMPTY.replace('### Added\n', '### Added\n\n- A new thing.\n');

const today = () => new Date().toISOString().slice(0, 10);

test('the version is in both manifests and the changelog has today\'s date, all of it or nothing, and only in files git tracks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cad-release-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  // git's own variables would aim it at another repository
  const local = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split('\n');
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !local.includes(name)));
  const env = { ...own, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const put = (path, text) => { mkdirSync(dirname(join(project, path)), { recursive: true }); writeFileSync(join(project, path), text); };
  const read = (path) => readFileSync(join(project, path), 'utf8');
  const all = () => [read(PLUGIN), read(PACKAGE), read(LOG)];
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { env });
  const run = () => JSON.parse(spawnSync(process.execPath, [SCRIPT, '--version', '7.0.0'], { cwd: project, env, encoding: 'utf8' }).stdout);

  put(PLUGIN, PLUGIN_TEXT);
  put(LOG, EMPTY);
  git('init', '-q', '-b', 'main');
  git('add', PLUGIN, LOG);
  // git doesn't track this one, so it's none of the release's business
  put(PACKAGE, PACKAGE_TEXT);

  let before = all();
  assert.deepEqual(run(), { ok: false, reason: 'changelog-empty', detail: 'CHANGELOG.md has no entries for 7.0.0', hint: 'Add them under Unreleased and commit them' });
  assert.deepEqual(all(), before);

  put(LOG, FILLED);
  put(PLUGIN, '{ "version": 3 }');
  before = all();
  assert.equal(run().reason, 'bad-manifest');
  assert.deepEqual(all(), before, 'the changelog waits for the manifest');

  put(PLUGIN, PLUGIN_TEXT);
  const day = today();
  assert.deepEqual(run(), { ok: true, files: [PLUGIN, LOG], changed: [PLUGIN, LOG] });
  assert.equal(read(PLUGIN), PLUGIN_TEXT.replace('"version": "0.9.0"', '"version": "7.0.0"'));
  assert.equal(read(PACKAGE), PACKAGE_TEXT);
  const dated = [...new Set([day, today()])].map((date) => FILLED.replace('## [Unreleased]\n\n', `## [Unreleased]\n\n## [7.0.0] - ${date}\n\n`));
  assert.ok(dated.includes(read(LOG)), read(LOG));

  // the same again changes nothing
  assert.deepEqual(run(), { ok: true, files: [PLUGIN, LOG], changed: [] });
});
