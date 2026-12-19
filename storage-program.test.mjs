// Tests for the storage program's Node script (cadence-core/bin/storage.mjs, lib/storage-program.mjs) and the packer
// (storage/pack.mjs). The script runs from a temp folder laid out the way a plugin is, with HOME and USERPROFILE in a
// folder of the test's own so the real database is never touched; the checkout's own library is called directly with
// such a folder as its plugin, so its lines count as covered. The systems this machine isn't are covered by the
// workflow (.github/workflows/storage.yml); here they are faked by redefining process.platform and arch.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runStorageProgram } from '../cadence-core/bin/lib/storage-program.mjs';

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(CHECKOUT, 'cadence-core', 'bin', 'storage.mjs');
const PACK = join(CHECKOUT, 'storage', 'pack.mjs');
// the stand-ins use only what a shell has built in, because the refusal cases run with an empty PATH
const WORK = mkdtempSync(join(tmpdir(), 'cad-storage-'));
after(() => rmSync(WORK, { recursive: true, force: true }));

const SYSTEMS = [
  ['linux', 'x64', 'linux-x86_64'],
  ['linux', 'arm64', 'linux-aarch64'],
  ['darwin', 'x64', 'macos-x86_64'],
  ['darwin', 'arm64', 'macos-aarch64'],
  ['win32', 'x64', 'windows-x86_64.exe'],
];

/** The name of this machine's copy; the stand-ins and the real program are laid out under it. */
const OWN = SYSTEMS.find(([p, a]) => p === process.platform && a === process.arch)?.[2];

let folders = 0;
/** A plugin as an install lays it out: the script, its library and an empty storage/programs. */
function plugin() {
  const root = join(WORK, `plugin-${++folders}`);
  mkdirSync(join(root, 'cadence-core', 'bin', 'lib'), { recursive: true });
  mkdirSync(join(root, 'storage', 'programs'), { recursive: true });
  for (const f of ['storage.mjs', 'lib/seam-io.mjs', 'lib/storage-program.mjs']) {
    copyFileSync(join(CHECKOUT, 'cadence-core', 'bin', f), join(root, 'cadence-core', 'bin', f));
  }
  return root;
}

/** A plugin holding the real program, built from storage/ and laid out under this machine's name. */
function realPlugin() {
  const build = spawnSync('cargo', ['build', '--offline', '--locked', '--manifest-path', join(CHECKOUT, 'storage', 'Cargo.toml')], { encoding: 'utf8' });
  assert.equal(build.status, 0, `the program did not build: ${build.stderr}`);
  const targetDir = process.env.CARGO_TARGET_DIR ?? join(CHECKOUT, 'storage', 'target');
  const built = join(targetDir, 'debug', process.platform === 'win32' ? 'cadence-storage.exe' : 'cadence-storage');
  assert.ok(OWN, `no storage program for ${process.platform} ${process.arch}`);
  const root = plugin();
  copyFileSync(built, join(root, 'storage', 'programs', OWN));
  chmodSync(join(root, 'storage', 'programs', OWN), 0o755);
  return root;
}

/** A stand-in program: a shell script, which runs on Linux and Mac whatever its name. It must not read stdin: a direct call hands it the test's own. */
function standIn(root, name, body, mode = 0o755) {
  const file = join(root, 'storage', 'programs', name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, mode);
}

/** Node started with this system faked: the library reads process.platform and arch when it runs. */
function asSystem(platform, arch) {
  const code = `Object.defineProperty(process,'platform',{value:'${platform}'});Object.defineProperty(process,'arch',{value:'${arch}'});`;
  return ['--import', `data:text/javascript,${encodeURIComponent(code)}`];
}

/** Starts the script of `root` (or the checkout's own) with an empty PATH and a home inside WORK, `home` unless the test gave its own. */
function start(root, args, { system = [], input = '', script, home = join(WORK, 'home') } = {}) {
  mkdirSync(home, { recursive: true });
  const r = spawnSync(process.execPath, [...system, script ?? join(root, 'cadence-core', 'bin', 'storage.mjs'), ...args], {
    input, encoding: 'utf8', maxBuffer: Infinity, env: { PATH: '', HOME: home, USERPROFILE: home },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Every path under a folder, so a run can be shown to have left it as it was. */
function listing(root) {
  return readdirSync(root, { recursive: true }).sort().map((p) => `${p}:${statSync(join(root, p)).size}`);
}

/** One JSON object on one line, the way every script answers. */
function oneAnswer(stdout) {
  assert.equal(stdout.split('\n').length, 2, `one line: ${stdout}`);
  assert.ok(stdout.endsWith('\n'));
  return JSON.parse(stdout);
}

test('the real program saves an item sent on stdin, reads it back and refuses an unknown command, all through the script', () => {
  const root = realPlugin();

  const request = { records: [{ kind: 'item', record: { name: 'First', epic: '', done_when: [], outcome: '', requirements: [], spine_decisions: [] } }] };
  const saved = start(root, ['save'], { input: JSON.stringify(request) });
  assert.deepEqual([saved.code, saved.stderr, oneAnswer(saved.stdout)], [0, '', { ok: true, ids: ['BL-1'] }]);

  const read = start(root, ['read'], { input: JSON.stringify({ records: [{ kind: 'item' }] }) });
  const answer = oneAnswer(read.stdout);
  assert.equal(read.code, 0);
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.records.map((r) => [r.kind, r.record.name]), [['item', 'First']]);

  const refused = start(root, ['frobnicate']);
  const refusal = oneAnswer(refused.stdout);
  assert.equal(refused.code, 1);
  assert.deepEqual([refusal.ok, refusal.reason], [false, 'bad-arguments']);
  assert.match(refusal.detail, /frobnicate/);
});

test('config.mjs set --global saves database.folder, and the real program started through the script keeps its database in that folder', () => {
  const root = realPlugin();
  const home = join(WORK, 'database-folder-home');
  const folder = join(home, 'big drive', 'cadence');
  mkdirSync(folder, { recursive: true });
  // the checkout's own settings are never touched: CADENCE_CONVERT is off and HOME is the test's
  const env = { ...process.env, HOME: home, USERPROFILE: home, CADENCE_CONVERT: 'off' };
  delete env.CADENCE_GLOBAL_CONFIG;
  const set = spawnSync(process.execPath, [join(CHECKOUT, 'cadence-core', 'bin', 'config.mjs'), 'set', '--global', `database.folder=${folder}`], { cwd: home, encoding: 'utf8', env });
  assert.equal(JSON.parse(set.stdout).ok, true, set.stdout);

  const request = { records: [{ kind: 'item', record: { name: 'Kept', epic: '', done_when: [], outcome: '', requirements: [], spine_decisions: [] } }] };
  const saved = start(root, ['save'], { input: JSON.stringify(request), home });
  assert.deepEqual([saved.code, saved.stderr, oneAnswer(saved.stdout)], [0, '', { ok: true, ids: ['BL-1'] }]);
  assert.ok(existsSync(join(folder, 'cadence.db')));
  assert.ok(!existsSync(join(home, '.claude', 'cadence', 'cadence.db')));
});

test('each of the five systems starts its own copy', () => {
  const root = plugin();
  for (const [, , name] of SYSTEMS) standIn(root, name, `printf '{"ok":true,"program":"${name}"}\\n'`);
  for (const [platform, arch, name] of SYSTEMS) {
    const r = start(root, ['read'], { system: asSystem(platform, arch) });
    assert.deepEqual([r.code, oneAnswer(r.stdout)], [0, { ok: true, program: name }], `${platform} ${arch}`);
  }
});

test('a stand-in gets every argument as it was sent, the script\'s own stdin, and its exit code 1 comes back unchanged', () => {
  const root = plugin();
  standIn(root, 'linux-x86_64', 'read -r line; echo "{\\"ok\\":false,\\"args\\":\\"$1|$2|$3\\",\\"stdin\\":\\"$line\\"}"; exit 1');
  const r = start(root, ['--dir', 'a b', '$HOME'], { system: asSystem('linux', 'x64'), input: 'hello' });
  assert.deepEqual([r.code, oneAnswer(r.stdout)], [1, { ok: false, args: '--dir|a b|$HOME', stdin: 'hello' }]);
});

test('an answer past one MiB comes back whole', () => {
  const root = plugin();
  standIn(root, 'linux-x86_64', 'i=0; while [ $i -lt 2000 ]; do printf "%1000s" x; i=$((i+1)); done; echo');
  const r = start(root, [], { system: asSystem('linux', 'x64') });
  assert.equal(r.code, 0);
  assert.equal(r.stdout.length, 2000001);
});

test('a system not in the list is refused by name, with the folder as it was, by a plugin and by the checkout run in place', () => {
  const root = plugin();
  standIn(root, 'linux-x86_64', 'echo never');
  const before = listing(root);
  const system = asSystem('freebsd', 'riscv64');
  for (const [where, r] of [['a plugin', start(root, ['read'], { system })], ['the checkout', start(null, ['read'], { system, script: SCRIPT })]]) {
    const answer = oneAnswer(r.stdout);
    assert.equal(r.code, 1, where);
    assert.deepEqual([answer.ok, answer.reason], [false, 'unsupported-system'], where);
    assert.match(answer.detail, /freebsd/, where);
    assert.match(answer.detail, /riscv64/, where);
    assert.match(answer.hint, /linux\/x64/, where);
    assert.equal(r.stderr, '', where);
  }
  assert.deepEqual(listing(root), before);
});

/** What a refused call gives back: the refusal alone, with no half of an answer beside it. */
function refused(result) {
  assert.deepEqual(Object.keys(result), ['refusal']);
  assert.equal(result.refusal.ok, false);
  return result.refusal;
}

test('a missing copy is refused by its full path, the hint says to reinstall, and nothing is built or fetched', () => {
  const root = plugin();
  const before = listing(root);
  const answer = refused(runStorageProgram(['read'], root));
  assert.equal(answer.reason, 'program-missing');
  assert.ok(answer.detail.includes(join(root, 'storage', 'programs', OWN)), answer.detail);
  assert.match(answer.hint, /reinstall the plugin/);
  assert.match(answer.hint, /git checkout holds none/);
  assert.deepEqual(listing(root), before);
});

test('a copy without run permission is refused with the system\'s error, and stdout holds only the refusal', () => {
  const root = plugin();
  standIn(root, OWN, 'echo never', 0o644);
  const answer = refused(runStorageProgram(['read'], root));
  assert.equal(answer.reason, 'program-not-started');
  assert.match(answer.detail, /EACCES/);
  assert.ok(answer.detail.includes(join(root, 'storage', 'programs', OWN)), answer.detail);
  assert.match(answer.hint, /reinstall the plugin/);
});

test('a copy that ends any other way than exit code 0 or 1 is refused, and no half of its answer comes before the refusal', () => {
  const root = plugin();
  for (const [body, said] of [[`printf '{"ok":tr'; exit 3`, /exit code 3/], [`printf '{"ok":tr'; kill -9 $$`, /SIGKILL/]]) {
    standIn(root, OWN, body);
    const answer = refused(runStorageProgram(['read'], root));
    assert.equal(answer.reason, 'program-failed', body);
    assert.match(answer.detail, said, body);
    assert.ok(!JSON.stringify(answer).includes('"ok":tr'), JSON.stringify(answer));
  }
});

test('a copy that answers has its stdout and its exit code come back, for exit code 0 and for 1', () => {
  const root = plugin();
  for (const [body, code] of [[`printf '{"ok":true}\\n'`, 0], [`printf '{"ok":false}\\n'; exit 1`, 1]]) {
    standIn(root, OWN, body);
    const r = runStorageProgram(['read'], root);
    assert.deepEqual(Object.keys(r).sort(), ['code', 'stdout']);
    assert.deepEqual([r.code, r.stdout.toString()], [code, `{"ok":${code === 0}}\n`]);
  }
});

/** The folder the packer takes: five stand-ins without run permission, as GitHub's artifact step leaves them. */
function fiveCopies(name, left = []) {
  const dir = join(WORK, name);
  mkdirSync(dir, { recursive: true });
  for (const [, , file] of SYSTEMS.filter(([, , f]) => !left.includes(f))) {
    writeFileSync(join(dir, file), `#!/bin/sh\nprintf '{"ok":true,"program":"${file}"}\\n'\n`, { mode: 0o644 });
  }
  return dir;
}

test('the packer makes a zip with the checkout\'s tracked files and all five programs, run permission on the Linux and Mac ones', () => {
  const zip = join(WORK, 'plugin.zip');
  // a zip already at the path is replaced, never added to
  writeFileSync(join(WORK, 'stale.txt'), 'old');
  assert.equal(spawnSync('zip', ['-q', '-j', zip, join(WORK, 'stale.txt')]).status, 0);
  const packed = spawnSync(process.execPath, [PACK, fiveCopies('five'), zip], { encoding: 'utf8' });
  assert.deepEqual([packed.status, packed.stdout, packed.stderr], [0, '', '']);

  const unpacked = join(WORK, 'unpacked');
  assert.equal(spawnSync('unzip', ['-q', zip, '-d', unpacked]).status, 0);
  assert.ok(!existsSync(join(unpacked, 'stale.txt')));
  assert.ok(existsSync(join(unpacked, '.claude-plugin', 'plugin.json')));
  assert.ok(!existsSync(join(unpacked, 'tests')));
  for (const [, , name] of SYSTEMS) {
    const file = join(unpacked, 'storage', 'programs', name);
    assert.ok(readFileSync(file, 'utf8').includes(`"program":"${name}"`), name);
    if (!name.endsWith('.exe')) assert.ok(statSync(file).mode & 0o100, `${name} keeps its run permission`);
  }
  // the unpacked script starts this machine's copy
  assert.ok(OWN, `no storage program for ${process.platform} ${process.arch}`);
  const r = start(unpacked, ['read']);
  assert.deepEqual([r.code, oneAnswer(r.stdout)], [0, { ok: true, program: OWN }]);
});

test('the packer names a program that is missing, exits 1 and writes no zip', () => {
  const zip = join(WORK, 'none.zip');
  const r = spawnSync(process.execPath, [PACK, fiveCopies('four', ['macos-aarch64']), zip], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /macos-aarch64/);
  assert.ok(!existsSync(zip));
  assert.equal(spawnSync(process.execPath, [PACK, 'only-one'], { encoding: 'utf8' }).status, 1);
});
