// Zero-dep tests for agile.mjs story result: a verifier's result for a story in review, recorded and the story moved by the script alone (D-04, D-11, D-27).
// Run: node --test tests/agile-result.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGILE_BIN, agileCli, agileEnv, payloadFile, startedAgile, answerSetup, scratch } from './planning.test.mjs';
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
