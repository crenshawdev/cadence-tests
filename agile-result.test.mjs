// Zero-dep tests for agile.mjs story result: a verifier's result for a story in review, recorded and the story moved by the script alone (D-04, D-11, D-27).
// Run: node --test tests/agile-result.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGILE_BIN, WHO, agileCli, agileEnv, payloadFile, startedAgile, answerSetup, scratch } from './planning.test.mjs';
import { agileDir, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';

const LINES = ['it lists the stories', 'it refuses a bad id', 'it writes nothing on a refusal'];
const OPEN_RANGE = [{ first: 'a'.repeat(40), last: '' }];

/** A started project holding ST-1 in review with three acceptance lines. */
function world(t, extra = {}) {
  const dir = startedAgile('cad-result-', t);
  seed(dir, 'ST-1', extra);
  return dir;
}

/** A story file written by hand, in review unless `extra` says otherwise. */
function seed(dir, id, extra = {}) {
  const file = storyRecord(agileDir(dir), id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ id, delivers: 'd', acceptance: LINES, files: ['f.mjs'], builds_on: [], epic: '', size: 'S', item: '', plan: '', result: '',
    status: 'review', range: [], no_commit: false, ...extra }, null, 2)}\n`);
}

const bytes = (dir, id = 'ST-1') => readFileSync(storyRecord(agileDir(dir), id), 'utf8');
const stored = (dir, id = 'ST-1') => JSON.parse(bytes(dir, id));
const entries = (rulings, lines = LINES, built = '') => ({ built, lines: lines.map((line, i) => ({ line, ruling: rulings[i], showed: `showed ${i + 1}` })) });
const result = (dir, body, id = 'ST-1') => agileCli(dir, 'story', 'result', '--id', id, '--payload', typeof body === 'string' ? body : payloadFile(dir, body));

/** The call refused, the story's file as it was. */
function refused(dir, got, before, reason) {
  assert.equal(got.ok, false, JSON.stringify(got));
  if (reason) assert.equal(got.reason, reason);
  assert.equal(bytes(dir), before);
}

test('three passes make the story done, and its result holds each line with its ruling and what it showed', (t) => {
  const dir = world(t);
  const got = result(dir, entries(['pass', 'pass', 'pass']));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.before, got.after, got.failed], ['review', 'done', []]);
  const rec = stored(dir);
  assert.equal(rec.status, 'done');
  assert.deepEqual(rec.result.split('\n'), LINES.map((line, i) => `${i + 1}. pass: ${line} - showed ${i + 1}`));
});

test('one fail leaves the story in-progress, its result marks that line failed and the answer names its number', (t) => {
  const dir = world(t);
  const got = result(dir, entries(['pass', 'fail', 'pass']));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([got.after, got.failed], ['in-progress', [2]]);
  const rec = stored(dir);
  assert.equal(rec.status, 'in-progress');
  assert.deepEqual(rec.result.split('\n').map((l) => l.split(':')[0]), ['1. pass', '2. fail', '3. pass']);
});

test('a line edited after the file was written refuses the old pass, naming that line, and writes nothing', (t) => {
  const dir = world(t);
  const file = payloadFile(dir, entries(['pass', 'pass', 'pass']));
  const edited = agileCli(dir, 'story', 'edit', '--id', 'ST-1', '--payload', payloadFile(dir, { acceptance: [LINES[0], 'it refuses a bad id, and says why', LINES[2]] }));
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const before = bytes(dir);
  const got = result(dir, file);
  refused(dir, got, before, 'bad-result');
  assert.match(got.detail, /entry 2 /);
  assert.equal(stored(dir).status, 'review');
});

test('a story whose last range is open is refused', (t) => {
  const dir = world(t, { range: OPEN_RANGE });
  const before = bytes(dir);
  refused(dir, result(dir, entries(['pass', 'pass', 'pass'])), before, 'range-open');
});

test('a result is taken only for the build the story last ended at: an earlier build\'s file, or one with no built, is refused', (t) => {
  const FIRST = 'a'.repeat(40);
  const A = 'b'.repeat(40);
  const B = 'c'.repeat(40);
  const dir = world(t, { range: [{ first: FIRST, last: A }, { first: A, last: B }] });
  const before = bytes(dir);
  for (const stale of [A, FIRST, '']) {
    const got = result(dir, entries(['pass', 'pass', 'pass'], LINES, stale));
    refused(dir, got, before, 'bad-result');
    assert.match(got.detail, /not this build's result/);
  }
  const { built, ...unbound } = entries(['pass', 'pass', 'pass']);
  refused(dir, result(dir, unbound), before, 'bad-result');
  const got = result(dir, entries(['pass', 'pass', 'pass'], LINES, B));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(stored(dir).status, 'done');
});

test('a story with no range takes a result whose built is empty and refuses one naming a commit', (t) => {
  const dir = world(t);
  const before = bytes(dir);
  refused(dir, result(dir, entries(['pass', 'pass', 'pass'], LINES, 'b'.repeat(40))), before, 'bad-result');
  assert.equal(result(dir, entries(['pass', 'pass', 'pass'])).after, 'done');
});

test('back in review, a second file of passes leaves the story done with the second result alone', (t) => {
  const dir = world(t);
  assert.equal(result(dir, entries(['fail', 'pass', 'pass'])).after, 'in-progress');
  const rec = stored(dir);
  writeFileSync(storyRecord(agileDir(dir), 'ST-1'), `${JSON.stringify({ ...rec, status: 'review' }, null, 2)}\n`);
  assert.equal(result(dir, { built: '', lines: LINES.map((line) => ({ line, ruling: 'pass', showed: 'second' })) }).after, 'done');
  const now = stored(dir);
  assert.equal(now.status, 'done');
  assert.equal(now.result, LINES.map((line, i) => `${i + 1}. pass: ${line} - second`).join('\n'));
});

test('a story in ready, in-progress or done is refused, and so is a short file, a ruling of maybe, a file that is not JSON and a story with no record', (t) => {
  const passes = entries(['pass', 'pass', 'pass']);
  for (const status of ['ready', 'in-progress', 'done']) {
    const dir = world(t, { status });
    const before = bytes(dir);
    refused(dir, result(dir, passes), before, 'bad-move');
  }
  const dir = world(t);
  const before = bytes(dir);
  refused(dir, result(dir, { built: '', lines: passes.lines.slice(0, 2) }), before, 'bad-result');
  refused(dir, result(dir, entries(['pass', 'maybe', 'pass'])), before, 'bad-result');
  refused(dir, result(dir, { built: '', lines: passes.lines.map((e) => ({ ...e, showed: '' })) }), before, 'bad-result');
  refused(dir, result(dir, { ...passes, extra: 1 }), before, 'bad-result');
  const junk = join(dirname(dir), 'junk.json');
  writeFileSync(junk, 'not json');
  refused(dir, result(dir, junk), before, 'payload');
  const none = result(dir, passes, 'ST-9');
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'no-record');
});

test('two calls at once for one story: exactly one lands, and the story is never done beside a failing line', async (t) => {
  const dir = world(t);
  const run = (file) => new Promise((resolve) => {
    const child = spawn('node', [AGILE_BIN, 'story', 'result', '--id', 'ST-1', '--payload', file, '--dir', dir], { env: agileEnv(dir) });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => resolve(JSON.parse(out)));
  });
  const passes = payloadFile(dir, entries(['pass', 'pass', 'pass']));
  const fails = payloadFile(dir, entries(['pass', 'fail', 'pass']));
  const got = await Promise.all([run(passes), run(fails)]);
  assert.equal(got.filter((g) => g.ok).length, 1, JSON.stringify(got));
  const rec = stored(dir);
  const won = got.find((g) => g.ok);
  assert.equal(rec.status, won.after);
  assert.equal(rec.status === 'done', !rec.result.includes('fail:'));
});

test('a project not on the agile path answers ok:false and makes no agile folder', (t) => {
  const dir = answerSetup(join(scratch('cad-result-no-', t), '.planning'));
  const got = result(dir, join(dirname(dir), 'x.json'));
  assert.equal(got.ok, false);
  assert.equal(existsSync(agileDir(dir)), false);
});

// ---- a result ruled past the story's own last commit (phase 9.1) ----

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const PASSES = ['pass', 'pass', 'pass'];

/** Two stories of one sprint built in worktrees from the pre-wave commit, merged with --no-ff, each range recorded and each in review. `hand` makes the second merge by hand with one more product file. `sub` commits a .gitmodules whose submodule has `ignore = all` before the sprint branches off. */
function merged(t, { hand = false, sub = false } = {}) {
  const dir = startedAgile('cad-result-wave-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  if (sub) {
    writeFileSync(join(dirname(dir), '.gitmodules'), '[submodule "sdk"]\n\tpath = sdk\n\turl = ./sdk\n\tignore = all\n');
    git(dir, 'add', '.gitmodules');
    git(dir, 'commit', '-q', '-m', 'sdk submodule');
  }
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/5.0');
  for (const file of ['a.mjs', 'b.mjs']) {
    const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: LINES, files: [file], builds_on: [], size: 'S' }));
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.equal(agileCli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  }
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ['ST-1', 'ST-2'] })).ok, true);
  git(dir, 'add', '-f', '--', join(dir, 'agile'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  git(dir, 'switch', '-q', agileCli(dir, 'sprint', 'branch', '--id', '1').branch);
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  const pre = git(dir, 'rev-parse', 'HEAD');
  const tips = {};
  for (const [id, file] of [['ST-1', 'a.mjs'], ['ST-2', 'b.mjs']]) {
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
    const tree = join(dirname(dir), `wt-${id}`);
    git(dir, 'worktree', 'add', '-q', '-b', `cadence/sprint-1-${id}`, tree, pre);
    writeFileSync(join(tree, file), `export const ${id.replace('-', '')} = true;\n`);
    git(dir, '-C', tree, 'add', file);
    git(dir, '-C', tree, 'commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    tips[id] = git(dir, '-C', tree, 'rev-parse', 'HEAD');
  }
  for (const id of ['ST-1', 'ST-2']) {
    if (hand && id === 'ST-2') {
      git(dir, 'merge', '-q', '--no-ff', '--no-commit', `cadence/sprint-1-${id}`);
      writeFileSync(join(dirname(dir), 'extra.mjs'), 'export const extra = true;\n');
      git(dir, 'add', 'extra.mjs');
      git(dir, 'commit', '-q', '-m', 'merge ST-2 with one more file');
    } else {
      git(dir, 'merge', '--no-ff', '--no-edit', `cadence/sprint-1-${id}`);
    }
    const got = agileCli(dir, 'story', 'range', '--id', id, '--first', pre, '--last', tips[id]);
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'review').ok, true);
  }
  return { dir, pre, tips };
}

/** One commit on the sprint's branch changing `file` under `base`, the new HEAD. */
function commitFile(dir, file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'export const more = true;\n');
  git(dir, 'add', '-f', '--', file);
  git(dir, 'commit', '-q', '-m', `change ${file}`);
  return git(dir, 'rev-parse', 'HEAD');
}

test('after a wave of two stories has merged, each story\'s result taken at the sprint branch\'s HEAD leaves both done', (t) => {
  const { dir } = merged(t);
  const at = git(dir, 'rev-parse', 'HEAD');
  for (const id of ['ST-1', 'ST-2']) {
    const got = result(dir, entries(PASSES, LINES, at), id);
    assert.equal(got.ok, true, JSON.stringify(got));
    assert.equal(stored(dir, id).status, 'done');
  }
});

test('a commit past the merges that changes a product file and sits in no story\'s range is refused with the commit named, and the file keeps its bytes', (t) => {
  const { dir } = merged(t);
  const before = bytes(dir);
  const stray = commitFile(dir, join(dirname(dir), 'c.mjs'));
  const got = result(dir, entries(PASSES, LINES, stray));
  refused(dir, got, before, 'bad-result');
  assert.ok(got.detail.includes(stray.slice(0, 10)), got.detail);
  assert.match(got.detail, /no story's range holds it/);
});

test('a commit past the merges that changes only a file under the agile folder is accounted for', (t) => {
  const { dir } = merged(t);
  const records = commitFile(dir, join(dir, 'agile', 'note.mjs'));
  const got = result(dir, entries(PASSES, LINES, records));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(stored(dir).status, 'done');
});

test('a merge made by hand with one more product file in it is refused with the merge named', (t) => {
  const { dir } = merged(t, { hand: true });
  const before = bytes(dir);
  const merge = git(dir, 'rev-parse', 'HEAD');
  const got = result(dir, entries(PASSES, LINES, merge));
  refused(dir, got, before, 'bad-result');
  assert.ok(got.detail.includes(merge.slice(0, 10)), got.detail);
});

test('a merge with its own product file that another story\'s range holds on its first-parent line is still refused: the landing never picks a merge', (t) => {
  const { dir } = merged(t, { hand: true });
  const merge = git(dir, 'rev-parse', 'HEAD');
  const brought = git(dir, 'rev-parse', 'HEAD~1');
  // ST-2 records a second range whose line holds the hand-made merge, which a range accepts and a sent-back landing leaves out
  const added = agileCli(dir, 'story', 'range', '--id', 'ST-2', '--first', brought, '--last', merge);
  assert.equal(added.ok, true, JSON.stringify(added));
  const before = bytes(dir);
  const got = result(dir, entries(PASSES, LINES, merge));
  refused(dir, got, before, 'bad-result');
  assert.ok(got.detail.includes(merge.slice(0, 10)), got.detail);
  assert.match(got.detail, /no story's range holds it/);
});

test('a commit past the merges that changes only a gitlink of a submodule set to ignore = all is refused with the commit named', (t) => {
  const { dir } = merged(t, { sub: true });
  const before = bytes(dir);
  git(dir, 'update-index', '--add', '--cacheinfo', `160000,${'2'.repeat(40)},sdk`);
  git(dir, 'commit', '-q', '-m', 'bump sdk');
  const bump = git(dir, 'rev-parse', 'HEAD');
  const got = result(dir, entries(PASSES, LINES, bump));
  refused(dir, got, before, 'bad-result');
  assert.ok(got.detail.includes(bump.slice(0, 10)), got.detail);
});

test('a merge past the merges that git cannot merge-tree is a git failure, not a commit no story holds', (t) => {
  const { dir } = merged(t);
  const before = bytes(dir);
  const orphan = git(dir, 'commit-tree', '-m', 'orphan', '4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  const joined = git(dir, 'commit-tree', '-p', 'HEAD', '-p', orphan, '-m', 'join unrelated histories', 'HEAD^{tree}');
  git(dir, 'merge', '-q', '--ff-only', joined);
  refused(dir, result(dir, entries(PASSES, LINES, joined)), before, 'git-failed');
});

test('a merge past the merges whose parents conflict is still a commit no story holds', (t) => {
  const { dir } = merged(t);
  const before = bytes(dir);
  const tip = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'switch', '-q', '-c', 'side', tip);
  commitFile(dir, join(dirname(dir), 'f.mjs'));
  git(dir, 'switch', '-q', '-');
  writeFileSync(join(dirname(dir), 'f.mjs'), 'export const other = true;\n');
  git(dir, 'add', 'f.mjs');
  git(dir, 'commit', '-q', '-m', 'f the other way');
  git(dir, 'merge', '-q', '--no-ff', '-s', 'ours', '-m', 'merge side, keeping ours', 'side');
  const got = result(dir, entries(PASSES, LINES, git(dir, 'rev-parse', 'HEAD')));
  refused(dir, got, before, 'bad-result');
  assert.match(got.detail, /no story's range holds it/);
});

test('a built the story\'s last commit is not an ancestor of, or that names no commit, is refused', (t) => {
  const { dir, pre } = merged(t);
  const before = bytes(dir);
  for (const built of [pre, 'f'.repeat(40)]) {
    const got = result(dir, entries(PASSES, LINES, built));
    refused(dir, got, before, 'bad-result');
    assert.match(got.detail, /not this build's result/);
  }
});

// ---- the verifier's contract takes a story (D-05, D-11, D-27) ----

const CONTRACT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'cad-verifier-contract', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');

test('the verifier contract holds a story form: a ruling for each acceptance line, a line that cannot be checked is a fail, and one file at the dispatch\'s path', () => {
  assert.match(CONTRACT, /story dispatch/);
  assert.match(CONTRACT, /Rule each acceptance line pass or fail/);
  assert.match(CONTRACT, /write what the check showed/);
  assert.match(CONTRACT, /A line you can neither run nor see is a fail/);
  assert.match(CONTRACT, /at the path your dispatch names/);
  assert.match(CONTRACT, /never under `\.planning\/phases\/` and never a file under `\.planning\/agile\/`/);
  assert.match(CONTRACT, /run no `agile\.mjs` call/);
});

test('the verifier contract has the verifier confirm built is an ancestor of HEAD with only records past it, and block saying which test failed', () => {
  assert.match(CONTRACT, /Before you rule any line, confirm the commit you are looking at is the build/);
  assert.match(CONTRACT, /Resolve `HEAD` and the `built` commit your dispatch gave with `git rev-parse`/);
  assert.match(CONTRACT, /`built` must resolve, be an ancestor of `HEAD` \(`git merge-base --is-ancestor <built> HEAD`\), and `git diff --name-only <built> HEAD` must list only paths under `\.planning\/agile\/`/);
  assert.match(CONTRACT, /When any of the three fails, you rule no line, write no file, and your message is a blocked checkpoint that says which test failed/);
  assert.match(CONTRACT, /You never check out another commit to make them match/);
  assert.match(CONTRACT, /blocked: built <commit> <does not resolve \| is not an ancestor of HEAD <commit> \| has commits past it that change <paths> outside \.planning\/agile\/>/);
  assert.doesNotMatch(CONTRACT, /when they differ/);
});

test('the verifier contract blocks on a tracked change outside .planning/ before ruling a line, whether or not built was given', () => {
  assert.match(CONTRACT, /whether or not `built` was given: when `git status --porcelain --untracked-files=no` shows a tracked change outside `\.planning\/`, you rule no line, write no file, and your message is a blocked checkpoint naming those paths/);
  assert.match(CONTRACT, /blocked: tracked changes outside \.planning\/: <paths>/);
  assert.ok(CONTRACT.indexOf('--untracked-files=no') < CONTRACT.indexOf('Rule each acceptance line pass or fail'));
});

test('the verifier contract blocks on an untracked file outside .planning/ ahead of ruling a line, and the command it names lists an unignored one and not an ignored one', (t) => {
  assert.match(CONTRACT, /whether or not `built` was given: when `git status --porcelain --untracked-files=all` lists an untracked path \(a `\?\?` entry\) outside `\.planning\/`, you rule no line, write no file, and your message is a blocked checkpoint naming those paths/);
  assert.equal([...CONTRACT.matchAll(/blocked: untracked files outside \.planning\/: <paths>/g)].length, 1);
  assert.doesNotMatch(CONTRACT, /git status --porcelain --ignored/);
  assert.ok(CONTRACT.indexOf('git status --porcelain --untracked-files=all` lists an untracked') < CONTRACT.indexOf('Rule each acceptance line pass or fail'));
  assert.ok(CONTRACT.includes('--untracked-files=no'));
  const dir = scratch('cad-untracked-', t);
  git(join(dir, 'x'), 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), 'ignored.mjs\n');
  git(join(dir, 'x'), 'add', '.gitignore');
  git(join(dir, 'x'), 'commit', '-q', '-m', 'root');
  writeFileSync(join(dir, 'loose.mjs'), 'x\n');
  writeFileSync(join(dir, 'ignored.mjs'), 'x\n');
  const listed = git(join(dir, 'x'), 'status', '--porcelain', '--untracked-files=all');
  assert.match(listed, /^\?\? loose\.mjs$/m);
  assert.doesNotMatch(listed, /ignored\.mjs/);
  // a repository that sets status.showUntrackedFiles=no hides it from a plain porcelain status, and the flag overrides that
  assert.equal(git(join(dir, 'x'), '-c', 'status.showUntrackedFiles=no', 'status', '--porcelain'), '');
  assert.match(git(join(dir, 'x'), '-c', 'status.showUntrackedFiles=no', 'status', '--porcelain', '--untracked-files=all'), /^\?\? loose\.mjs$/m);
  assert.equal(git(join(dir, 'x'), 'status', '--porcelain', '--untracked-files=no'), '');
});

test('the verifier contract leaves a host worktree under .claude/worktrees/ out of its untracked-file block, and build-check says so too', () => {
  assert.match(CONTRACT, /never add `--ignored`\. Nor does `\.claude\/worktrees\/`, the host's worktrees for Cadence's workflow agents\./);
  const check = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'workflows', 'build-check.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(check, /no untracked, unignored file sits outside it, a host worktree under `\.claude\/worktrees\/` aside/);
});

test('the verifier contract keeps a story with no range coherent: nothing to confirm, rule against HEAD, built an empty string', () => {
  assert.match(CONTRACT, /When your dispatch gave no `built` \(the story has no range\), there is no commit to confirm: rule against `HEAD` as it stands and write `built` as an empty string/);
  assert.ok(CONTRACT.indexOf('Before you rule any line') < CONTRACT.indexOf('Rule each acceptance line pass or fail'));
});

test('the verifier contract still names the phase form\'s findings file and uat merge', () => {
  assert.ok(CONTRACT.includes('.planning/phases/<N>/records/verifier-findings.json'));
  assert.ok(CONTRACT.includes('`uat merge`'));
});

test('a file written with the key names the contract states, one pass and one fail, is taken by the result call', (t) => {
  for (const key of ['built', 'lines', 'line', 'ruling', 'showed']) assert.ok(CONTRACT.includes(`"${key}"`), key);
  const dir = startedAgile('cad-result-contract-', t);
  seed(dir, 'ST-1', { acceptance: ['a', 'b'] });
  const file = join(dirname(dir), 'verifier.json');
  writeFileSync(file, JSON.stringify({ built: '', lines: [{ line: 'a', ruling: 'pass', showed: 'ran it' }, { line: 'b', ruling: 'fail', showed: 'no check could be run' }] }));
  assert.equal(result(dir, file).ok, true);
  const shown = agileCli(dir, 'story', 'show', '--id', 'ST-1').record;
  assert.equal(shown.status, 'in-progress');
  assert.equal(shown.result, '1. pass: a - ran it\n2. fail: b - no check could be run');
});
