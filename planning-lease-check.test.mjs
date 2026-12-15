import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, renameSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { PLANNING, writeSprint, seamSource, isEntryFile, scratch } from './planning.test.mjs';
import { recordsDir } from '../cadence-core/bin/lib/planning-store.mjs';

/** `node:test`'s `test` when run directly, a no-op when imported. */
const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

// --- lease-check: the declared file lease, enforced (QW-03) ------------------

function writeCadenceManifest(root, name = 'cadence') {
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
}
const SPRINT = '.planning/agile/sprints/1/sprint.json';
const STORY = '.planning/agile/stories/ST-1.json';
const scope = (id = 'ST-1') => ['--sprint', SPRINT, '--story', '.planning/agile/stories/' + id + '.json'];

export function leaseRepo({ files = ['a.txt'], cadence = false } = {}, t) {
  const repo = scratch('cad-lease-', t);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'T'], { cwd: repo });
  const dir = join(repo, '.planning');
  writeSprint(dir, [{ files }]);
  if (cadence) writeCadenceManifest(repo);
  return { repo, dir };
}

export function leaseCheck(repo, dir, args, env) {
  let stdout;
  let code = 0;
  try {
    stdout = execFileSync('node', [PLANNING, '--dir', dir, 'lease-check', ...args],
      { encoding: 'utf8', cwd: repo, ...(env ? { env: { ...process.env, ...env } } : {}) });
  } catch (e) { stdout = e.stdout; code = e.status; }
  return { ...JSON.parse(stdout), _exit: code };
}

export const stage = (repo, name, body = 'x') => {
  const file = join(repo, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  execFileSync('git', ['add', '--', name], { cwd: repo });
};

test('lease-check: a clean lease is ok:true', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt', 'src/b.js'] }, t);
  stage(repo, 'a.txt');
  stage(repo, 'src/b.js');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 2);
  assert.equal(r.declared, 2);
  assert.equal(r._exit, 0);
});

test('lease-check: an undeclared staged path is refused and NAMED', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, 'a.txt');
  stage(repo, 'b.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['b.txt']);
  assert.match(r.hint, /files: list/);
  assert.equal(r._exit, 1);
});

test('lease-check: a declared directory ends in / and matches by PREFIX', (t) => {
  const { repo, dir } = leaseRepo({ files: ['src/auth/'] }, t);
  stage(repo, 'src/auth/session.js');
  assert.equal(leaseCheck(repo, dir, scope()).ok, true);
  // A non-slashed declaration never licenses a sibling by substring.
  const b = leaseRepo({ files: ['src/auth'] }, t);
  stage(b.repo, 'src/authority.js');
  assert.equal(leaseCheck(b.repo, b.dir, scope()).ok, false);
});

test('lease-check: a two-file clean lease still reports staged: 2, declared: 2 through the shared predicate', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt', 'src/b.js'] }, t);
  stage(repo, 'a.txt');
  stage(repo, 'src/b.js');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 2);
  assert.equal(r.declared, 2);
  assert.equal(r.undeclared, undefined);
  assert.equal(r._exit, 0);
});

test('lease-check: a story whose files: list is empty is still refused as undeclared-files, exit 1', (t) => {
  const { repo, dir } = leaseRepo({ files: [] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['a.txt']);
  assert.equal(r.declared, 0);
  assert.equal(r._exit, 1);
});

test('lease-check: --story selects the lease of the named story', (t) => {
  const { repo, dir } = leaseRepo({}, t);
  writeSprint(dir, [{ files: ['a.txt'] }, { files: ['b.txt'] }]);
  stage(repo, 'b.txt');
  assert.equal(leaseCheck(repo, dir, scope('ST-2')).ok, true);
  const one = leaseCheck(repo, dir, scope());
  assert.equal(one.ok, false);
  assert.deepEqual(one.undeclared, ['b.txt']);
});

test("lease-check: widening the story's files clears the fix commit", (t) => {
  const { repo, dir } = leaseRepo({}, t);

  stage(repo, 'a.txt');
  stage(repo, 'src/helper.js');

  const before = leaseCheck(repo, dir, scope());
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.equal(before.reason, 'undeclared-files');
  assert.deepEqual(before.undeclared, ['src/helper.js'],
    'the gate must NAME the path the fix has to be licensed for - a refusal that does not '
    + 'say which path is one the coordinator cannot act on');
  assert.equal(before._exit, 1);
  assert.equal(before.declared, 1);
  writeSprint(dir, [{ files: ['a.txt', 'src/helper.js'] }]);

  const after = leaseCheck(repo, dir, scope());
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after._exit, 0);
  assert.equal(after.declared, 2, 'the widened lease is what the seam read back');
  assert.equal(after.staged, 2);
  assert.equal(after.undeclared, undefined);
});

test('lease-check: ./a.txt does not license the staged path a.txt', (t) => {
  const { repo, dir } = leaseRepo({ files: ['./a.txt'] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['a.txt']);
  assert.equal(r.declared, 1);
  assert.equal(r._exit, 1);
});

test('lease-check: a missing story is refused before reading the staged set', (t) => {
  const { repo, dir } = leaseRepo({}, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, scope('ST-9'));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad-args');
  assert.match(r.detail, /--story.*not a file/);
  assert.equal(r._exit, 1);
});

test('lease-check: an unreadable staged set is ok:false, never a pass', (t) => {
  const outside = scratch('cad-lease-nogit-', t);
  const dir = join(outside, '.planning');
  writeSprint(dir);
  const r = leaseCheck(outside, dir, scope());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-staged-set');
});

test('lease-check: the no-staged-set detail names the failure without a credential', (t) => {
  const outside = scratch('cad-lease-leak-', t);
  const dir = join(outside, '.planning');
  writeSprint(dir);
  const r = leaseCheck(outside, dir, scope(),
    { GIT_DIR: '/nonexistent/cad:s3cr3t-tok@host.invalid/g' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-staged-set');
  assert.ok(r.detail && r.detail.length > 0, JSON.stringify(r));
  assert.equal(r.detail.includes('s3cr3t-tok'), false, r.detail);
  assert.equal(r.detail.includes('cad:'), false, r.detail);
  assert.ok(r.detail.includes('could not read the staged set'), r.detail);
  assert.ok(r.detail.includes('host.invalid'), r.detail);
  assert.ok(r.detail.includes('/nonexistent/'), r.detail);
});

test('source: planning.mjs\'s no-staged-set detail goes through redactUrl', () => {
  const IDIOM = /e && e\.message \? e\.message : String\(e\)/g;
  const WRAPPED = /redactUrl\(e && e\.message \? e\.message : String\(e\)\)/g;
  const src = seamSource();
  assert.equal((src.match(IDIOM) || []).length, 10, 'the planning seam gained or lost a detail site');
  assert.equal((src.match(WRAPPED) || []).length, 7, 'a git or queue failure detail is unredacted');
  assert.match(src, /could not read the staged set: \$\{redactUrl\(/);
});
function nestedLeaseRepo(t) {
  const made = leaseRepo({ files: ['tests/a.txt'] }, t);
  writeFileSync(join(made.repo, '.gitignore'), '/tests/\n');
  mkdirSync(join(made.repo, 'tests'));
  execFileSync('git', ['init', '-q'], { cwd: join(made.repo, 'tests') });
  return made;
}

test('lease-check: an undeclared file staged in an ignored nested repository is refused by its project path', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  stage(join(repo, 'tests'), 'b.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['tests/b.txt']);
  assert.equal(r._exit, 1);
});

test('lease-check: a declared file staged in an ignored nested repository passes', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  stage(join(repo, 'tests'), 'a.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 1);
  assert.equal(r._exit, 0);
});

test('lease-check: a nested repository whose staged set cannot be read is never a pass', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  rmSync(join(repo, 'tests', '.git'), { recursive: true });
  writeFileSync(join(repo, 'tests', '.git'), `gitdir: ${join(repo, 'no-such-gitdir')}\n`);
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'no-staged-set');
  assert.equal(r._exit, 1);
});

test('lease-check: a clone named with glob characters is still read when a tracked root path matches the glob', (t) => {
  const made = leaseRepo({ files: ['c[1]/a.txt'] }, t);
  const { repo, dir } = made;
  writeFileSync(join(repo, '.gitignore'), '/c\\[1\\]/\n');
  stage(repo, 'c1');
  execFileSync('git', ['commit', '-q', '-m', 'x'], { cwd: repo });
  mkdirSync(join(repo, 'c[1]'));
  execFileSync('git', ['init', '-q'], { cwd: join(repo, 'c[1]') });
  stage(join(repo, 'c[1]'), 'b.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['c[1]/b.txt']);
});

/** A repository `at` holding one commit, staged as a gitlink in `repo` with diff.ignoreSubmodules=all set in `repo`'s config. */
function stageGitlinkIgnored(repo, at) {
  execFileSync('git', ['config', 'diff.ignoreSubmodules', 'all'], { cwd: repo });
  const inner = join(repo, at);
  mkdirSync(inner, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: inner });
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: inner });
  execFileSync('git', ['add', '--', at], { cwd: repo, stdio: 'ignore' });
}

test('lease-check: a staged gitlink the diff.ignoreSubmodules config would hide is still refused, in the root and in a clone', (t) => {
  const root = leaseRepo({ files: ['a.txt'] }, t);
  stageGitlinkIgnored(root.repo, 'vendor');
  const r = leaseCheck(root.repo, root.dir, scope());
  assert.equal(r.reason, 'undeclared-files', JSON.stringify(r));
  assert.deepEqual(r.undeclared, ['vendor']);
  const { repo, dir } = nestedLeaseRepo(t);
  stageGitlinkIgnored(join(repo, 'tests'), 'vendor');
  const n = leaseCheck(repo, dir, scope());
  assert.equal(n.reason, 'undeclared-files', JSON.stringify(n));
  assert.deepEqual(n.undeclared, ['tests/vendor']);
});

test('lease-check: an exported GIT_DIR does not send the clone read to the root\'s index', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  stage(join(repo, 'tests'), 'b.txt');
  const r = leaseCheck(repo, dir, scope(), { GIT_DIR: join(repo, '.git') });
  assert.equal(r.reason, 'undeclared-files', JSON.stringify(r));
  assert.deepEqual(r.undeclared, ['tests/b.txt']);
});

test('lease-check: nothing staged is a clean lease, not a refusal', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, true);
  assert.equal(r.staged, 0);
});

test('lease-check: a story declaring nothing licenses nothing', (t) => {
  const { repo, dir } = leaseRepo({ files: [] }, t);
  stage(repo, 'a.txt');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false);
  assert.deepEqual(r.undeclared, ['a.txt']);
});

test('lease-check: bad flags are refused before any read', (t) => {
  const { repo, dir } = leaseRepo({}, t);
  assert.equal(leaseCheck(repo, dir, ['--story', STORY]).reason, 'bad-args');
  assert.equal(leaseCheck(repo, dir, ['--sprint', SPRINT]).reason, 'bad-args');
  assert.equal(leaseCheck(repo, dir, ['--phase', '0', '--plan', '1']).reason, 'bad-args');
});

const leaseGit = (repo, args) => execFileSync('git', args, {
  cwd: repo,
  stdio: 'pipe',
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});

test('lease-check: a rename is checked on BOTH sides, so another story\'s file is not renamed away', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  const src = join(repo, 'src', 'other.js');
  mkdirSync(dirname(src), { recursive: true });
  writeFileSync(src, 'module.exports = 1;\n');
  leaseGit(repo, ['add', '--', 'src/other.js']);
  leaseGit(repo, ['commit', '-qm', 'seed']);
  leaseGit(repo, ['mv', 'src/other.js', 'a.txt']);

  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.ok(r.undeclared.includes('src/other.js'),
    `the rename SOURCE must be named: ${JSON.stringify(r)}`);
});

test('lease-check: a declared non-ASCII path is admitted, not refused for its bytes', (t) => {
  const { repo, dir } = leaseRepo({ files: ['src/café.js'] }, t);
  stage(repo, 'src/café.js');
  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.staged, 1);
});

const rawLeasePath = (repo, byte) => Buffer.concat([
  Buffer.from(`${repo}/src/caf`), Buffer.from([byte]), Buffer.from('.js'),
]);

// Invalid bytes in the declaration and staged path must never match by replacement character.
function rawStory(repo, byte) {
  const file = join(repo, STORY);
  const record = JSON.parse(readFileSync(file, 'utf8'));
  const [before, after] = JSON.stringify({ ...record, files: ['src/cafBYTE.js'] }).split('BYTE');
  writeFileSync(file, Buffer.concat([Buffer.from(before), Buffer.from([byte]), Buffer.from(after)]));
}

test('lease-check: a rename between two un-decodable paths is never a clean lease', (t) => {
  const { repo, dir } = leaseRepo({ files: [] }, t);
  rawStory(repo, 0xFF);
  const src = rawLeasePath(repo, 0xE9);
  const dst = rawLeasePath(repo, 0xFF);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(src, 'module.exports = 1;\n');
  leaseGit(repo, ['add', '-A']);
  leaseGit(repo, ['commit', '-qm', 'seed']);
  renameSync(src, dst);
  leaseGit(repo, ['add', '-A']);

  const r = leaseCheck(repo, dir, scope());
  assert.notEqual(r.ok, true,
    `a rename destroying an undeclared file must not pass: ${JSON.stringify(r)}`);
  assert.equal(r.reason, 'unrepresentable-paths', JSON.stringify(r));
  assert.deepEqual(r.unrepresentable, ['"src/caf\\351.js"', '"src/caf\\377.js"']);
});

test('lease-check: a staged path that is not valid UTF-8 is refused BY NAME, never guessed at', (t) => {
  const { repo, dir } = leaseRepo({ files: [] }, t);
  rawStory(repo, 0xE9);
  leaseGit(repo, ['add', '-A']);
  leaseGit(repo, ['commit', '-qm', 'seed']);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(rawLeasePath(repo, 0xE9), 'x');
  leaseGit(repo, ['add', '-A']);

  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'unrepresentable-paths');
  assert.deepEqual(r.unrepresentable, ['"src/caf\\351.js"']);
  assert.equal(r._exit, 1);
});

test('lease-check: a staged census FILE is refused by a reason of its own, and leaves a record', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'], cadence: true }, t);
  stage(repo, 'tests/arg-contract.test.mjs');

  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-census-files');
  assert.notEqual(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['tests/arg-contract.test.mjs']);
  assert.deepEqual(r.census_files, ['tests/arg-contract.test.mjs']);
  assert.equal(r.trace.written, true, JSON.stringify(r.trace));
  assert.equal(r._exit, 1);

  const lines = readFileSync(join(recordsDir(dir), 'trace.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  const ev = JSON.parse(lines[0]);
  assert.equal(ev.family, 'outcome');
  assert.equal(ev.event, 'census_undeclared');
  assert.deepEqual(ev.censuses, ['arg-contract-flag-entries']);
  // The halves, each asserted absent from the other side.
  assert.equal(r.censuses, undefined, 'the census identity belongs to the record');
  assert.equal(ev.undeclared, undefined, 'the offending file list belongs to the envelope');
});

test('lease-check: an undeclared path holding no count keeps the old reason, and writes nothing', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'], cadence: true }, t);
  stage(repo, 'src/other.js');

  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['src/other.js']);
  assert.equal(r.census_files, undefined);
  assert.equal(r.trace, undefined);
  assert.equal(existsSync(join(recordsDir(dir), 'trace.jsonl')), false);
  assert.equal(r._exit, 1);
});

test('lease-check: outside Cadence\'s own repository a holder-named path is only undeclared-files (D-20)', (t) => {
  const { repo, dir } = leaseRepo({ files: ['a.txt'] }, t);
  stage(repo, 'tests/trace.test.mjs');

  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.reason, 'undeclared-files');
  assert.deepEqual(r.undeclared, ['tests/trace.test.mjs']);
  assert.equal(r.census_files, undefined);
  assert.equal(r.trace, undefined);
  assert.equal(existsSync(join(recordsDir(dir), 'trace.jsonl')), false);
  assert.equal(r._exit, 1);
});

test('lease-check: a staged set over 1 MiB is read, not refused as no-staged-set', (t) => {
  // one blob and many index entries, no working files: the staged list alone passes git's 1 MiB default read buffer
  const { repo, dir } = leaseRepo({ files: ['big/'] }, t);
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'x', encoding: 'utf8' }).trim();
  const pad = 'p'.repeat(180);
  const entries = [];
  for (let i = 0; i < 6000; i++) entries.push(`100644 ${blob}\tbig/${pad}${i}.js\n`);
  execFileSync('git', ['update-index', '--add', '--index-info'], { cwd: repo, input: entries.join('') });

  const r = leaseCheck(repo, dir, scope());
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.staged, 6000);
  assert.equal(r._exit, 0);
});

test('lease-check --add extends before checking, including an ignored clone whose range opens once', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  const clone = join(repo, 'tests');
  execFileSync('git', ['-C', clone, '-c', 'user.name=Tester', '-c', 'user.email=a@b.c', 'commit', '-qm', 'base', '--allow-empty']);
  const first = execFileSync('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  stage(repo, 'b.txt');
  stage(clone, 'a.txt');
  stage(clone, 'c.txt');
  const args = [...scope(), '--add', 'b.txt', '--add', 'tests/c.txt', '--add', 'b.txt'];
  const got = leaseCheck(repo, dir, args);
  assert.deepEqual([got.ok, got.added, got.opened, got.staged], [true, ['b.txt', 'tests/c.txt'], ['tests'], 3], JSON.stringify(got));
  const read = () => JSON.parse(readFileSync(join(repo, STORY), 'utf8'));
  const rec = read();
  assert.deepEqual(rec.files, ['tests/a.txt', 'b.txt', 'tests/c.txt']);
  assert.match(rec.range[0].token, /^[a-f0-9]{16}$/);
  assert.deepEqual(rec.range, [{ repo: 'tests', first, last: '', token: rec.range[0].token }]);
  const again = leaseCheck(repo, dir, args);
  assert.deepEqual([again.ok, again.added, again.opened, read()], [true, [], [], rec]);
  stage(repo, 'other.txt');
  const bad = leaseCheck(repo, dir, [...scope(), '--add', 'another.txt']);
  assert.deepEqual([bad.reason, bad.added, bad.undeclared], ['undeclared-files', ['another.txt'], ['other.txt']]);
});

test('lease-check --add refuses another active lease as a unit and names its owner', (t) => {
  const { repo, dir } = leaseRepo({}, t);
  for (const status of ['in-progress', 'review', 'ready', 'done']) {
    writeSprint(dir, [{ files: ['own'] }, { status, files: ['lib/'] }]);
    const before = readFileSync(join(repo, STORY), 'utf8');
    const got = leaseCheck(repo, dir, [...scope(), '--add', 'free', '--add', 'lib/part.js']);
    if (status === 'ready' || status === 'done') assert.deepEqual(got.added, ['free', 'lib/part.js']);
    else {
      assert.deepEqual([got.reason, got.story, got.path], ['claimed-by', 'ST-2', 'lib/part.js']);
      assert.equal(readFileSync(join(repo, STORY), 'utf8'), before);
    }
  }
});

test('a worktree checks its own index and extends the main record but waits for a clone', (t) => {
  const { repo, dir } = nestedLeaseRepo(t);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'root', '--allow-empty']);
  const wt = join(repo, 'copy');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', wt]);
  const args = ['--sprint', join(repo, SPRINT), '--story', join(repo, STORY)];
  const before = readFileSync(join(repo, STORY), 'utf8');
  const wait = leaseCheck(wt, dir, [...args, '--add', 'free', '--add', 'tests/extra']);
  assert.equal(wait.reason, 'needs-main-tree', JSON.stringify(wait));
  assert.equal(readFileSync(join(repo, STORY), 'utf8'), before);
  stage(wt, 'extra');
  const added = leaseCheck(wt, dir, [...args, '--add', 'extra']);
  assert.deepEqual([added.ok, added.staged, added.added], [true, 1, ['extra']]);
  assert.deepEqual(JSON.parse(readFileSync(join(repo, STORY), 'utf8')).files, ['tests/a.txt', 'extra']);
});
