// Zero-dep tests for lib/planning-store.mjs - the one module script writes under .planning go through.
// Run: node --test tests/planning-store.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync, rmSync, symlinkSync, lstatSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  atomicWrite, makeDir, removeTree, writeFile,
} from '../cadence-core/bin/lib/planning-store.mjs';

const STORE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'lib', 'planning-store.mjs');

/** A fresh mkdtemp root, gone when test `t` ends. */
const scratch = (t, prefix = 'cad-store-') => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

/** Temp-file leftovers beside `file`, by the `<basename>.*.tmp` shape. */
const strays = (file) => readdirSync(dirname(file))
  .filter((f) => f.startsWith(`${basename(file)}.`) && f.endsWith('.tmp'));

test('makeDir creates parents and accepts an existing directory', (t) => {
  const d = join(scratch(t), 'x', 'y', 'z');
  makeDir(d);
  makeDir(d);
  assert.ok(existsSync(d));
});

test('removeTree removes a directory with contents', (t) => {
  const d = join(scratch(t), 'tree');
  mkdirSync(join(d, 'inner'), { recursive: true });
  writeFileSync(join(d, 'inner', 'f'), 'x');
  removeTree(d);
  assert.ok(!existsSync(d));
});

test('writeFile creates the file and overwrites it', (t) => {
  const f = join(scratch(t), 'w');
  writeFile(f, 'one');
  writeFile(f, 'two');
  assert.equal(readFileSync(f, 'utf8'), 'two');
});

test('atomicWrite: a DIRECTORY squatting <file>.tmp does not stop the write', (t) => {
  const dir = scratch(t);
  const file = join(dir, 'RECORD.md');
  mkdirSync(`${file}.tmp`);            // the old fixed name, now unused
  atomicWrite(file, '# Record\n');
  assert.equal(readFileSync(file, 'utf8'), '# Record\n');
  assert.deepEqual(strays(file), ['RECORD.md.tmp']);   // the squatter, untouched
});

test('atomicWrite: two concurrent writers of one target land one payload whole', async (t) => {
  const dir = scratch(t);
  const file = join(dir, 'NOTES.md');
  const child = join(dir, 'write.mjs');
  writeFileSync(child,
    `import { atomicWrite } from ${JSON.stringify(STORE)};\n`
    + 'atomicWrite(process.argv[2], process.argv[3].repeat(Number(process.argv[4])));\n');

  const run = (ch) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [child, file, ch, '4000000'], { stdio: 'inherit' });
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve(code) : reject(new Error(`exit ${code}`))));
  });
  await Promise.all([run('A'), run('B')]);

  const got = readFileSync(file, 'utf8');
  // One writer's payload, whole - not a splice of both under one rename.
  assert.ok(got === 'A'.repeat(4000000) || got === 'B'.repeat(4000000),
    `target holds neither payload whole: ${got.length} bytes, ${new Set(got).size} distinct chars`);
  assert.deepEqual(strays(file), []);
});

test('atomicWrite: a symlink at every candidate temp path is refused, nothing written through it', (t) => {
  const outside = join(scratch(t, 'cad-outside-'), 'secret.txt');
  writeFileSync(outside, 'ORIGINAL\n');
  const dir = scratch(t);
  const file = join(dir, 'RECORD.md');
  writeFileSync(file, '# before\n');
  for (let n = 0; n < 150; n += 1) symlinkSync(outside, `${file}.${process.pid}.${n}.tmp`);

  assert.throws(() => atomicWrite(file, 'PWNED CONTENT\n'), /symlink/);
  assert.equal(readFileSync(outside, 'utf8'), 'ORIGINAL\n');
  assert.equal(lstatSync(file).isSymbolicLink(), false);
  assert.equal(readFileSync(file, 'utf8'), '# before\n');
});

test("atomicWrite: the audit's <file>.tmp reproduction writes nothing outside the tree", (t) => {
  const outside = join(scratch(t, 'cad-outside-'), 'secret.txt');
  writeFileSync(outside, 'ORIGINAL\n');
  const dir = scratch(t);
  const file = join(dir, 'RECORD.md');
  symlinkSync(outside, `${file}.tmp`);

  atomicWrite(file, '# Record\n');
  assert.equal(readFileSync(outside, 'utf8'), 'ORIGINAL\n');
  assert.equal(lstatSync(file).isSymbolicLink(), false);
  assert.equal(readFileSync(file, 'utf8'), '# Record\n');
});

test('the module imports node: builtins only', () => {
  const src = readFileSync(STORE, 'utf8');
  const specs = [...src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/gms)].map((m) => m[1]);
  const bare = [...src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  const all = [...specs, ...bare];
  assert.ok(all.length > 0, 'the walk found no import, so it checks nothing');
  assert.deepEqual(all.filter((s) => !s.startsWith('node:')), []);
});
