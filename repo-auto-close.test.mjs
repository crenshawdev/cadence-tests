// Tests for lib/repo-auto-close.mjs - the both-layer read of `git.auto_close`
// that says the unattended close is authorized (D-02): true only when the
// repository's .planning/config.json AND the user-global config both set it.
// Run: node --test tests/repo-auto-close.test.mjs
//
// ONE test() per row, deliberately, following global-only-keys.test.mjs: a
// table asserted inside a single test() with a sequential loop reports the
// loop's count, not the rows', so a row that never ran still looks green.
//
// What these rows are really pinning is the DIRECTION the read fails in. Every
// arm below that is not an explicit `true` in both layers answers `false`,
// because that is the only safe default for an answer that unlocks a push.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A repo root; `body` written verbatim to .planning/config.json when given,
 * and the file left absent otherwise. Raw text, not JSON.stringify, so a row
 * can hand the reader bytes that are not JSON at all. Gone when test `t` ends. */
function repo(t, body) {
  const dir = mkdtempSync(join(tmpdir(), 'cad-repo-auto-close-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (body !== undefined) {
    mkdirSync(join(dir, '.planning'));
    writeFileSync(join(dir, '.planning', 'config.json'), body);
  }
  return dir;
}

// ---------------------------------------------------------------------------
// autoCloseLayers - the both-layer read (D-02). GLOBAL_CONFIG is fixed when
// config-merge.mjs loads, so each arm runs the read in a child whose
// CADENCE_GLOBAL_CONFIG is set before that import: the env var relocates the
// user-global layer exactly as it does for every other reader.

const LIB = pathToFileURL(join(import.meta.dirname, '..', 'cadence-core', 'bin', 'lib', 'repo-auto-close.mjs')).href;

/** A user-global file holding `body` verbatim; its path. Its root goes when test `t` ends. */
function globalText(t, body) {
  const root = mkdtempSync(join(tmpdir(), 'cad-repo-auto-close-global-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'config.json');
  writeFileSync(file, body);
  return file;
}

/** Run autoCloseLayers(dir) with CADENCE_GLOBAL_CONFIG=globalFile. */
function layers(dir, globalFile) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { autoCloseLayers } from ${JSON.stringify(LIB)};
     process.stdout.write(JSON.stringify(autoCloseLayers(${JSON.stringify(dir)})));`],
  { encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: globalFile } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const ON = '{"git":{"auto_close":true}}';

test('autoCloseLayers: both layers true authorizes', (t) => {
  const g = globalText(t, ON);
  const a = layers(repo(t, ON), g);
  assert.deepEqual([a.authorized, a.repo, a.global, a.globalFile], [true, 'set', 'set', g]);
});

test('autoCloseLayers: repo-only does not authorize, and the global half reads unset', (t) => {
  // The cloned-repository case: the committed config cannot speak for the user.
  const a = layers(repo(t, ON), globalText(t, '{"git":{}}'));
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'set', 'unset']);
});

test('autoCloseLayers: global-only does not authorize, and the repo half reads unset', (t) => {
  // D-08: a home-directory value cannot speak for a repository that stayed silent.
  const a = layers(repo(t, '{"git":{}}'), globalText(t, ON));
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'unset', 'set']);
});

test('autoCloseLayers: a torn user-global file withholds, and reads unreadable, not unset', (t) => {
  // Fails CLOSED: the opt-in the torn file may carry cannot be proven. The
  // third state is what lets the refusal name the file as broken rather than
  // tell the user to set a key that may already be set.
  const a = layers(repo(t, ON), globalText(t, '{"git":{"auto_close":tru'));
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'set', 'unreadable']);
});

test('autoCloseLayers: CADENCE_GLOBAL_CONFIG naming the repo file is ONE layer', (t) => {
  // One file cannot be both halves - and a cloned repository cannot set the
  // environment variable that would make its own file count twice.
  const dir = repo(t, ON);
  const a = layers(dir, join(dir, '.planning', 'config.json'));
  assert.deepEqual([a.authorized, a.repo, a.global, a.shared], [false, 'set', 'unset', true]);
  // Two separate files are never reported as one.
  assert.equal(layers(repo(t, ON), globalText(t, ON)).shared, false);
});

test('autoCloseLayers: a non-object layer reads unreadable and never throws on a bad dir', (t) => {
  const a = layers(repo(t, '[true]'), globalText(t, ON));
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'unreadable', 'set']);
  const b = layers(join(tmpdir(), 'cad-no-such-dir-' + process.pid), globalText(t, ON));
  assert.deepEqual([b.authorized, b.repo, b.global], [false, 'unset', 'set']);
});

// ---------------------------------------------------------------------------
// The project's own half can sit in its section of the global file (`projects`, named by the folder's real path
// where it has no origin). The top level is then the global half, and the same two-yes rule holds.

/** A project folder with no .planning/config.json, and a global file holding `top` and the folder's section. */
function sectioned(t, top, section) {
  const dir = repo(t);
  const body = { ...top, projects: section === undefined ? {} : { [realpathSync(dir)]: section } };
  return { dir, global: globalText(t, JSON.stringify(body)) };
}

test('autoCloseLayers: a yes in the section and a yes at the top authorizes', (t) => {
  const { dir, global } = sectioned(t, { git: { auto_close: true } }, { git: { auto_close: true } });
  const a = layers(dir, global);
  assert.deepEqual([a.authorized, a.repo, a.global, a.shared], [true, 'set', 'set', false]);
});

test('autoCloseLayers: a yes in only one of the two does not authorize', (t) => {
  const sectionOnly = sectioned(t, {}, { git: { auto_close: true } });
  const a = layers(sectionOnly.dir, sectionOnly.global);
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'set', 'unset']);
  const topOnly = sectioned(t, { git: { auto_close: true } }, { git: {} });
  const b = layers(topOnly.dir, topOnly.global);
  assert.deepEqual([b.authorized, b.repo, b.global], [false, 'unset', 'set']);
});

test('autoCloseLayers: a section is the project\'s answer, so an old file that says yes beside it adds nothing', (t) => {
  const { dir, global } = sectioned(t, { git: { auto_close: true } }, { git: {} });
  mkdirSync(join(dir, '.planning'));
  writeFileSync(join(dir, '.planning', 'config.json'), ON);
  const a = layers(dir, global);
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'unset', 'set']);
});

test('autoCloseLayers: a section\'s yes beside a leftover old file that says no stays off, and reads overruled', (t) => {
  const { dir, global } = sectioned(t, { git: { auto_close: true } }, { git: { auto_close: true } });
  mkdirSync(join(dir, '.planning'));
  const file = join(dir, '.planning', 'config.json');
  writeFileSync(file, '{"git":{"auto_close":false}}');
  const a = layers(dir, global);
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'overruled', 'set']);
  assert.equal(a.repoFile, file);
  // a yes there, or no mention: the section's own answer
  for (const body of ['{"git":{"auto_close":true}}', '{"git":{}}', '{"git":{"auto_close":"no"}}']) {
    writeFileSync(file, body);
    assert.deepEqual([layers(dir, global).authorized, layers(dir, global).repo], [true, 'set'], body);
  }
});

test('autoCloseLayers: a leftover old file that is there but can\'t be read, parsed or taken as an object keeps it off, and reads unchecked', (t) => {
  const { dir, global } = sectioned(t, { git: { auto_close: true } }, { git: { auto_close: true } });
  mkdirSync(join(dir, '.planning'));
  const file = join(dir, '.planning', 'config.json');
  // a torn file, a file that is not an object, and a folder at the path (a read error for every user, root included)
  for (const body of ['{ torn', '[false]', '"no"', 'null', '']) {
    writeFileSync(file, body);
    const a = layers(dir, global);
    assert.deepEqual([a.authorized, a.repo, a.global], [false, 'unchecked', 'set'], JSON.stringify(body));
    assert.equal(a.repoFile, file);
  }
  rmSync(file);
  mkdirSync(file);
  assert.deepEqual([layers(dir, global).authorized, layers(dir, global).repo], [false, 'unchecked'], 'a folder at the path');
  // only a file that isn't there is no leftover
  rmSync(file, { recursive: true });
  assert.deepEqual([layers(dir, global).authorized, layers(dir, global).repo], [true, 'set'], 'nothing at the path');
  // a leftover nobody can check changes nothing while the top or the section doesn't say yes: the answer is the plain one
  const noTop = sectioned(t, { git: {} }, { git: { auto_close: true } });
  mkdirSync(join(noTop.dir, '.planning'));
  mkdirSync(join(noTop.dir, '.planning', 'config.json'));
  assert.deepEqual([layers(noTop.dir, noTop.global).authorized, layers(noTop.dir, noTop.global).repo], [false, 'set']);
});

test('autoCloseLayers: with no section the old file is the project\'s answer, as before', (t) => {
  const g = globalText(t, JSON.stringify({ git: { auto_close: true }, projects: { '/somewhere/else': { git: {} } } }));
  const a = layers(repo(t, ON), g);
  assert.deepEqual([a.authorized, a.repo, a.global], [true, 'set', 'set']);
});

test('autoCloseLayers: a section or projects that is not an object reads unreadable and withholds', (t) => {
  for (const section of ['x', null, [true], 7]) {
    const { dir, global } = sectioned(t, { git: { auto_close: true } }, section);
    const a = layers(dir, global);
    assert.deepEqual([a.authorized, a.repo, a.global], [false, 'unreadable', 'set'], JSON.stringify(section));
  }
  for (const projects of [null, 'x', [], 1]) {
    const dir = repo(t, ON);
    const a = layers(dir, globalText(t, JSON.stringify({ git: { auto_close: true }, projects })));
    assert.deepEqual([a.authorized, a.repo], [false, 'unreadable'], JSON.stringify(projects));
  }
});

test('autoCloseLayers: a torn global file withholds even where the section says yes', (t) => {
  const dir = repo(t);
  const a = layers(dir, globalText(t, '{"git":{"auto_close":true},"projects":{'));
  assert.deepEqual([a.authorized, a.global], [false, 'unreadable']);
});

test('autoCloseLayers: a yes under projects is never read as the top level\'s own', (t) => {
  const dir = repo(t, ON);
  const a = layers(dir, globalText(t, JSON.stringify({ projects: { git: { auto_close: true }, '/x': { git: { auto_close: true } } } })));
  assert.deepEqual([a.authorized, a.repo, a.global], [false, 'set', 'unset']);
});
