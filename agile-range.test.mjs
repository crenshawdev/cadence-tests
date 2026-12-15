// Zero-dep tests for agile.mjs story range: the commits a story's build made, recorded as a list of ranges the landing's own reader reads back (D-23, D-25, D-30, D-33).
// Run: node --test tests/agile-range.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRange } from '../cadence-core/bin/lib/agile-git.mjs';
import { agileDir, sprintFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { AGILE_BIN, WHO, agileCli, agileEnv, answerSetup, payloadFile, scratch, startedAgile } from './planning.test.mjs';

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO });

const BRANCH = 'cadence/sprint-1';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const sha = (root, ref = 'HEAD') => git(root, 'rev-parse', ref);

/** One agile.mjs call, answered as the JSON object it prints. */
const cli = (dir, ...args) => {
  const r = spawnSync('node', [AGILE_BIN, ...args, '--dir', dir], { encoding: 'utf8', env: agileEnv(dir) });
  // a child that dies before it prints leaves only its exit and stderr, so the failure carries both
  try { return JSON.parse(r.stdout); } catch {
    throw new Error(`agile.mjs ${args.join(' ')} printed no JSON (status ${r.status}, signal ${r.signal}${r.error ? `, ${r.error.message}` : ''}): ${r.stderr}`);
  }
};
const range = (dir, id, ...flags) => cli(dir, 'story', 'range', '--id', id, ...flags);
const pair = (dir, id, first, last) => range(dir, id, '--first', first, '--last', last);
const open = (dir, id) => range(dir, id, '--start');
const close = (dir, id, last) => range(dir, id, '--last', last);

/** A range list without the tokens its open entries carry. */
const bare = (list) => list.map(({ token, ...r }) => r);
const storyBytes = (dir, id) => readFileSync(storyRecord(agileDir(dir), id), 'utf8');
const stored = (dir, id) => JSON.parse(storyBytes(dir, id));
const write = (file, rec) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`); };

/** A commit on whatever `cwd` has checked out, holding one new file; its ID. */
let seq = 0;
function make(cwd, msg = `commit ${seq}`) {
  writeFileSync(join(cwd, `f${seq++}.txt`), `${msg}\n`);
  git(cwd, 'add', '-A', '--', '.', ':(exclude).planning');
  git(cwd, 'commit', '-q', '-m', msg);
  return sha(cwd);
}

/** What the landing's reader picks for a story's ranges against the sprint branch's tip, in the order recorded. */
function picks(root, dir, id) {
  const tip = sha(root, `refs/heads/${BRANCH}`);
  return stored(dir, id).range.flatMap((r) => {
    const got = readRange(root, tip, r);
    assert.equal(got.ok, true, JSON.stringify(got));
    return got.picks;
  });
}

/**
 * A started agile project with a release branch, sprint 1 building and its branch made by `sprint branch`, which HEAD is switched to, listing ST-1 and ST-2 in
 * progress; ST-3 is a story no sprint lists. `t0` is the sprint's tip before any build.
 */
function world(t, sprintStatus = 'building') {
  const dir = startedAgile('cad-range-', t);
  const root = dirname(dir);
  git(root, 'init', '-q', '-b', 'main');
  make(root, 'base');
  assert.equal(cli(dir, 'release-branch').ok, true);
  for (const n of [1, 2, 3]) {
    write(storyRecord(agileDir(dir), `ST-${n}`), { id: `ST-${n}`, delivers: 'd', acceptance: ['a'], files: [], builds_on: [], epic: '', size: '', item: '', plan: '', result: '',
      status: 'in-progress', range: [], no_commit: false });
  }
  write(sprintFile(agileDir(dir), 1), { number: 1, epic: '', stories: ['ST-1', 'ST-2'], status: sprintStatus === 'closed' ? 'planned' : sprintStatus, review: '', branch: '', done_when: [] });
  assert.equal(cli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  if (sprintStatus === 'closed') write(sprintFile(agileDir(dir), 1), { ...JSON.parse(readFileSync(sprintFile(agileDir(dir), 1), 'utf8')), status: 'closed' });
  git(root, 'switch', '-q', BRANCH);
  return { dir, root, t0: sha(root) };
}

test('a story built in the main tree: its first range, a fix that follows directly, and a fix after something else', (t) => {
  const { dir, root, t0 } = world(t);
  const [c1, c2] = [make(root), make(root)];
  const first = pair(dir, 'ST-1', t0, c2);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.record.range, [{ first: t0, last: c2 }]);
  assert.deepEqual(picks(root, dir, 'ST-1'), [c1, c2]);

  const c3 = make(root, 'st1 fix');
  assert.equal(pair(dir, 'ST-1', c2, c3).ok, true);
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: t0, last: c3 }]);
  assert.deepEqual(picks(root, dir, 'ST-1'), [c1, c2, c3]);

  const docs = make(root, 'docs: notes');
  const c4 = make(root, 'st1 another fix');
  assert.equal(pair(dir, 'ST-1', docs, c4).ok, true);
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: t0, last: c3 }, { first: docs, last: c4 }]);
  assert.deepEqual(picks(root, dir, 'ST-1'), [c1, c2, c3, c4]);
});

test('stories built in worktrees: each reads as its own two commits after the merges, and a fix after the merges is a second range', (t) => {
  const { dir, root, t0 } = world(t);
  const where = scratch('cad-range-wt-', t);
  const tips = {};
  const own = {};
  for (const [id, name] of [['ST-1', 'wt-a'], ['ST-2', 'wt-b']]) {
    const wt = join(where, name);
    git(root, 'worktree', 'add', '-q', '-b', name, wt, t0);
    own[id] = [make(wt, `${id} one`), make(wt, `${id} two`)];
    tips[id] = own[id][1];
  }
  git(root, 'merge', '-q', '-m', 'a lands', 'wt-a');
  assert.equal(pair(dir, 'ST-1', t0, tips['ST-1']).ok, true);
  git(root, 'merge', '-q', '--no-ff', '-m', 'b lands', 'wt-b');
  assert.equal(git(root, 'rev-list', '--merges', '--count', `${t0}..HEAD`), '1');
  assert.equal(pair(dir, 'ST-2', t0, tips['ST-2']).ok, true);
  assert.deepEqual(picks(root, dir, 'ST-1'), own['ST-1']);
  assert.deepEqual(picks(root, dir, 'ST-2'), own['ST-2']);

  const before = sha(root);
  const fix = make(root, 'st1 fix after the merges');
  const got = pair(dir, 'ST-1', before, fix);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record.range.length, 2);
  assert.deepEqual(picks(root, dir, 'ST-1'), [...own['ST-1'], fix]);
  assert.deepEqual(picks(root, dir, 'ST-2'), own['ST-2']);
});

test('a call made twice, or an earlier call sent again after a later range, writes nothing', (t) => {
  const { dir, root, t0 } = world(t);
  const c1 = make(root);
  const once = pair(dir, 'ST-1', t0, c1);
  assert.equal(once.ok, true);
  const bytes = storyBytes(dir, 'ST-1');
  assert.deepEqual(pair(dir, 'ST-1', t0, c1), { ...once, unmarked: [] });
  assert.equal(storyBytes(dir, 'ST-1'), bytes);

  make(root, 'docs: a note');
  const [from, fix] = [sha(root), make(root, 'a fix')];
  assert.equal(pair(dir, 'ST-1', from, fix).ok, true);
  const two = storyBytes(dir, 'ST-1');
  assert.deepEqual(stored(dir, 'ST-1').range.length, 2);
  assert.equal(pair(dir, 'ST-1', t0, c1).ok, true);
  assert.equal(storyBytes(dir, 'ST-1'), two);
});

test('an extended range answers the call that made it again with nothing written', (t) => {
  const { dir, root, t0 } = world(t);
  const c1 = make(root);
  const c2 = make(root);
  assert.equal(pair(dir, 'ST-1', t0, c1).ok, true);
  assert.equal(pair(dir, 'ST-1', c1, c2).ok, true);
  const bytes = storyBytes(dir, 'ST-1');
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: t0, last: c2 }]);
  assert.equal(pair(dir, 'ST-1', t0, c1).ok, true);
  assert.equal(pair(dir, 'ST-1', c1, c2).ok, true);
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
});

test('a pair on two lines of history is refused with the file byte-identical', (t) => {
  const { dir, root, t0 } = world(t);
  const where = scratch('cad-range-wt-', t);
  const a = make(root, 'a');
  assert.equal(pair(dir, 'ST-1', t0, a).ok, true);
  // B left the sprint's line at the commit A did, and has since merged in
  git(root, 'worktree', 'add', '-q', '-b', 'side', join(where, 'side'), t0);
  const b = make(join(where, 'side'), 'b');
  git(root, 'merge', '-q', '--no-ff', '-m', 'side lands', 'side');
  const bytes = storyBytes(dir, 'ST-1');
  const got = pair(dir, 'ST-1', a, b);
  assert.deepEqual([got.ok, got.reason], [false, 'bad-range'], JSON.stringify(got));
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
});

test('a range that takes in commits another story of the sprint holds is refused, closing an open range included', (t) => {
  const { dir, root, t0 } = world(t);
  assert.equal(open(dir, 'ST-1').ok, true);
  const b = make(root, 'st2 work');
  assert.equal(pair(dir, 'ST-2', t0, b).ok, true);
  const c = make(root, 'st1 work');
  const bytes = [storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')];
  const got = close(dir, 'ST-1', c);
  assert.deepEqual([got.ok, got.reason], [false, 'range-overlap'], JSON.stringify(got));
  assert.match(got.detail, /ST-2/);
  assert.deepEqual([storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')], bytes);
});

test('a pair that overlaps part of the story\'s own earlier range is refused rather than recorded twice', (t) => {
  const { dir, root, t0 } = world(t);
  const [a, b, c] = [make(root), make(root), make(root)];
  assert.equal(pair(dir, 'ST-1', t0, b).ok, true);
  const bytes = storyBytes(dir, 'ST-1');
  const got = pair(dir, 'ST-1', a, c);
  assert.deepEqual([got.ok, got.reason], [false, 'range-overlap'], JSON.stringify(got));
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  // the commits past the earlier range still record as the range that follows it
  assert.equal(pair(dir, 'ST-1', b, c).ok, true);
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: t0, last: c }]);
});

test('a build with no commit sets the no-commit mark, and a later range clears it', (t) => {
  const { dir, root } = world(t);
  assert.equal(open(dir, 'ST-1').ok, true);
  const nothing = close(dir, 'ST-1', sha(root));
  assert.deepEqual([nothing.ok, nothing.record.range, nothing.record.no_commit], [true, [], true], JSON.stringify(nothing));
  const again = open(dir, 'ST-1');
  assert.equal(again.ok, true);
  const c1 = make(root);
  const got = close(dir, 'ST-1', c1);
  assert.deepEqual([got.ok, got.record.range.length, got.record.no_commit], [true, 1, false], JSON.stringify(got));
  assert.deepEqual(picks(root, dir, 'ST-1'), [c1]);
});

test('a ready story an older send-back left with its old build starts its next build with no range, mark or result', (t) => {
  const { dir, root, t0 } = world(t);
  const c1 = make(root);
  const stale = { range: [{ first: t0, last: c1 }], no_commit: true, result: '1. pass: a - checked' };
  write(storyRecord(agileDir(dir), 'ST-1'), { ...stored(dir, 'ST-1'), status: 'ready', ...stale });
  const moved = cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress');
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const got = open(dir, 'ST-1');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual([bare(stored(dir, 'ST-1').range), stored(dir, 'ST-1').no_commit, stored(dir, 'ST-1').result], [[{ first: c1, last: '' }], false, '']);
});

test('a build that stopped keeps its start, one story holds an open range at a time, and the close holds every commit', (t) => {
  const { dir, root } = world(t);
  const t1 = sha(root);
  const started = open(dir, 'ST-1');
  assert.deepEqual([started.ok, bare(started.record.range)], [true, [{ first: t1, last: '' }]], JSON.stringify(started));
  const [c1, c2] = [make(root), make(root)];
  const [b1, b2] = [storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')];
  const blocked = open(dir, 'ST-2');
  assert.deepEqual([blocked.ok, blocked.reason], [false, 'range-open']);
  assert.match(blocked.detail, /ST-1/);
  assert.deepEqual([storyBytes(dir, 'ST-1'), storyBytes(dir, 'ST-2')], [b1, b2]);
  assert.equal(open(dir, 'ST-1').ok, true);
  assert.equal(storyBytes(dir, 'ST-1'), b1);
  const c3 = make(root);
  const closed = close(dir, 'ST-1', c3);
  assert.deepEqual([closed.ok, closed.record.range], [true, [{ first: t1, last: c3 }]], JSON.stringify(closed));
  assert.deepEqual(picks(root, dir, 'ST-1'), [c1, c2, c3]);
  const next = open(dir, 'ST-2');
  assert.deepEqual([next.ok, bare(next.record.range)], [true, [{ first: c3, last: '' }]], JSON.stringify(next));
});

test('a start and a close at one tip leave the list as it was, and a start at the last range\'s end extends it', (t) => {
  const { dir, root, t0 } = world(t);
  const c1 = make(root);
  assert.equal(pair(dir, 'ST-1', t0, c1).ok, true);
  const bytes = storyBytes(dir, 'ST-1');
  assert.equal(open(dir, 'ST-1').ok, true);
  assert.deepEqual(close(dir, 'ST-1', c1).record.range, [{ first: t0, last: c1 }]);
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  assert.equal(open(dir, 'ST-1').ok, true);
  const c2 = make(root);
  const got = close(dir, 'ST-1', c2);
  assert.deepEqual([got.ok, got.record.range, got.record.no_commit], [true, [{ first: t0, last: c2 }], false], JSON.stringify(got));
  assert.deepEqual(picks(root, dir, 'ST-1'), [c1, c2]);
});

test('a close on a story with no open range writes nothing', (t) => {
  const { dir, root } = world(t);
  const bytes = storyBytes(dir, 'ST-1');
  const got = close(dir, 'ST-1', make(root));
  assert.deepEqual([got.ok, got.record.range], [true, []]);
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
});

test('what the landing could not read is refused with the story file byte-identical', (t) => {
  const { dir, root, t0 } = world(t);
  const where = scratch('cad-range-wt-', t);
  const [c1, c2] = [make(root), make(root)];
  git(root, 'worktree', 'add', '-q', '-b', 'unmerged', join(where, 'u'), t0);
  const loose = make(join(where, 'u'), 'not merged yet');
  const bytes = storyBytes(dir, 'ST-1');
  const cases = [
    ['first after last', () => pair(dir, 'ST-1', c2, c1), 'bad-range'],
    ['the same commit twice', () => pair(dir, 'ST-1', c1, c1), 'bad-range'],
    ['a commit the sprint branch does not hold', () => pair(dir, 'ST-1', t0, loose), 'bad-range'],
    ['the tip of a branch not merged in', () => pair(dir, 'ST-1', t0, 'unmerged'), 'bad-range'],
    ['a value naming no commit', () => pair(dir, 'ST-1', t0, 'no-such-thing'), 'bad-commit'],
    ['a first naming no commit', () => pair(dir, 'ST-1', '1'.repeat(40), c1), 'bad-commit'],
    ['a value that is a flag, which the argument door refuses', () => pair(dir, 'ST-1', t0, '--all'), 'missing-flag-value'],
    ['a story no sprint lists', () => pair(dir, 'ST-3', t0, c1), 'no-sprint'],
  ];
  for (const [what, call, reason] of cases) {
    const got = call();
    assert.deepEqual([got.ok, got.reason], [false, reason], `${what}: ${JSON.stringify(got)}`);
    assert.ok(got.detail && got.hint, what);
  }
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  const none = pair(dir, 'ST-9', t0, c1);
  assert.deepEqual([none.ok, none.reason], [false, 'unknown-story']);
});

test('the two-commit form is refused for a story that holds an open range, and a closed sprint takes no range', (t) => {
  const { dir, root, t0 } = world(t);
  assert.equal(open(dir, 'ST-1').ok, true);
  const c1 = make(root);
  const bytes = storyBytes(dir, 'ST-1');
  const got = pair(dir, 'ST-1', t0, c1);
  assert.deepEqual([got.ok, got.reason], [false, 'range-open']);
  assert.equal(storyBytes(dir, 'ST-1'), bytes);

  const shut = world(t, 'closed');
  const refused = pair(shut.dir, 'ST-1', shut.t0, make(shut.root));
  assert.deepEqual([refused.ok, refused.reason], [false, 'no-sprint']);
});

test('a call that is not one of the three forms, or names no story, is refused before anything is read', (t) => {
  const { dir, root, t0 } = world(t);
  const c1 = make(root);
  const bytes = storyBytes(dir, 'ST-1');
  for (const flags of [[], ['--first', t0], ['--start', '--last', c1], ['--start', '--first', t0, '--last', c1]]) {
    const got = range(dir, 'ST-1', ...flags);
    assert.deepEqual([got.ok, got.reason], [false, 'range-form'], flags.join(' '));
  }
  assert.equal(cli(dir, 'story', 'range', '--start').reason, 'missing-flag');
  assert.equal(range(dir, 'not-a-story', '--start').reason, 'bad-id');
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
});

test('a project not on the agile path answers ok:false', (t) => {
  const dir = answerSetup(join(scratch('cad-range-old-', t), '.planning'));
  const got = range(dir, 'ST-1', '--start');
  assert.equal(got.ok, false);
  assert.ok(got.reason && got.detail && got.hint);
});

test('a story taken to done takes no range in any form, and its file keeps its bytes', (t) => {
  const { dir, root, t0 } = world(t);
  const c1 = make(root);
  assert.equal(pair(dir, 'ST-1', t0, c1).ok, true);
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'review').ok, true);
  const payload = join(scratch('cad-range-result-', t), 'result.json');
  writeFileSync(payload, JSON.stringify({ built: c1, lines: [{ line: 'a', ruling: 'pass', showed: 'it held' }] }));
  const done = cli(dir, 'story', 'result', '--id', 'ST-1', '--payload', payload);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(stored(dir, 'ST-1').status, 'done');

  const c2 = make(root, 'after the verdict');
  const bytes = storyBytes(dir, 'ST-1');
  for (const [form, got] of [['pair', pair(dir, 'ST-1', c1, c2)], ['start', open(dir, 'ST-1')], ['close', close(dir, 'ST-1', c2)]]) {
    assert.deepEqual([got.ok, got.reason], [false, 'story-done'], `${form}: ${JSON.stringify(got)}`);
    assert.ok(got.detail && got.hint, form);
  }
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: t0, last: c1 }]);
});

test('each start gives its open range a token of its own, so a close that was asked about an earlier start at the same tip leaves the new one alone', (t) => {
  const { dir, root } = world(t);
  const t1 = sha(root);
  const first = open(dir, 'ST-1');
  assert.equal(first.ok, true, JSON.stringify(first));
  const seen = first.record.range.at(-1);
  assert.match(seen.token, /^[0-9a-f]{16}$/);
  assert.equal(open(dir, 'ST-1').record.range.at(-1).token, seen.token);
  // no commit was made: another session closes that range, which drops it, and opens the story again at the same tip
  assert.equal(close(dir, 'ST-1', t1).ok, true);
  assert.deepEqual(stored(dir, 'ST-1').range, []);
  const again = open(dir, 'ST-1').record.range.at(-1);
  assert.equal(again.first, t1);
  assert.notEqual(again.token, seen.token);
  const bytes = storyBytes(dir, 'ST-1');
  const stale = range(dir, 'ST-1', '--last', t1, '--expect-first', t1, '--expect-token', seen.token);
  assert.deepEqual([stale.ok, stale.reason], [false, 'range-moved'], JSON.stringify(stale));
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  // the blocked start names both, and a close that carries them lands
  const blocked = open(dir, 'ST-2');
  assert.deepEqual([blocked.ok, blocked.reason], [false, 'range-open']);
  assert.ok(blocked.hint.includes(`--expect-first ${t1} --expect-token ${again.token}`), blocked.hint);
  const c1 = make(root);
  const closed = range(dir, 'ST-1', '--last', c1, '--expect-first', t1, '--expect-token', again.token);
  assert.deepEqual([closed.ok, closed.record.range], [true, [{ first: t1, last: c1 }]], JSON.stringify(closed));
  // an entry an older run left has no token, so a close that names one is refused and a close that names none lands
  write(storyRecord(agileDir(dir), 'ST-2'), { ...stored(dir, 'ST-2'), range: [{ first: c1, last: '' }] });
  const c2 = make(root);
  const untokened = range(dir, 'ST-2', '--last', c2, '--expect-token', 'a'.repeat(16));
  assert.deepEqual([untokened.ok, untokened.reason], [false, 'range-moved'], JSON.stringify(untokened));
  assert.equal(close(dir, 'ST-2', c2).ok, true);
  const formed = range(dir, 'ST-1', '--first', t1, '--last', c1, '--expect-token', again.token);
  assert.deepEqual([formed.ok, formed.reason], [false, 'range-form']);
});

test('a close that names the first commit and no token is refused against an open range that has one, and lands against one that has none', (t) => {
  const { dir, root } = world(t);
  const t1 = sha(root);
  assert.equal(open(dir, 'ST-1').ok, true);
  const c1 = make(root);
  const bytes = storyBytes(dir, 'ST-1');
  // a caller that read the range before it carried a token can't close the one a newer start wrote at the same commit
  const bare = range(dir, 'ST-1', '--last', c1, '--expect-first', t1);
  assert.deepEqual([bare.ok, bare.reason], [false, 'range-moved'], JSON.stringify(bare));
  assert.ok(bare.detail && bare.hint);
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  // a range an older run left has no token, and the first commit alone is what that caller can name
  const { token, ...legacy } = stored(dir, 'ST-1').range.at(-1);
  assert.equal(typeof token, 'string');
  write(storyRecord(agileDir(dir), 'ST-1'), { ...stored(dir, 'ST-1'), range: [legacy] });
  const closed = range(dir, 'ST-1', '--last', c1, '--expect-first', t1);
  assert.deepEqual([closed.ok, closed.record.range], [true, [{ first: t1, last: c1 }]], JSON.stringify(closed));
});

test('a range call names the commits it took in whose subject is not the story\'s scope, and writes the range all the same', (t) => {
  const { dir, root, t0 } = world(t);
  assert.equal(open(dir, 'ST-1').ok, true);
  const mine = make(root, 'feat(1-ST-1): a');
  const hand = make(root, 'chore: by hand');
  const got = close(dir, 'ST-1', hand);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.record.range, [{ first: t0, last: hand }]);
  assert.deepEqual(picks(root, dir, 'ST-1'), [mine, hand]);
  assert.deepEqual(got.unmarked, [{ id: hand, subject: 'chore: by hand' }]);
});

test('a range whose every commit carries the scope answers an empty list, as does a call that writes no range', (t) => {
  const { dir, root, t0 } = world(t);
  const [a, b] = [make(root, 'feat(1-ST-2): a'), make(root, 'fix(1-ST-2): b')];
  const got = pair(dir, 'ST-2', t0, b);
  assert.deepEqual([got.ok, got.unmarked], [true, []], JSON.stringify(got));
  assert.deepEqual(picks(root, dir, 'ST-2'), [a, b]);
  const again = pair(dir, 'ST-2', t0, b);
  assert.deepEqual([again.ok, again.unmarked], [true, []]);
});

test('a close that names the open range it was asked about leaves a newer one alone, and the refusal names the range it found', (t) => {
  const { dir, root } = world(t);
  const t1 = sha(root);
  assert.equal(open(dir, 'ST-1').ok, true);
  const c1 = make(root);
  const blocked = open(dir, 'ST-2');
  assert.deepEqual([blocked.ok, blocked.reason], [false, 'range-open']);
  assert.ok(blocked.detail.includes(t1) && blocked.hint.includes(`--expect-first ${t1}`), JSON.stringify(blocked));
  // another session closes that range and opens a new one before this run's close lands
  assert.equal(close(dir, 'ST-1', c1).ok, true);
  const c2 = make(root);
  assert.equal(open(dir, 'ST-1').ok, true);
  const c3 = make(root);
  const bytes = storyBytes(dir, 'ST-1');
  const moved = range(dir, 'ST-1', '--last', c3, '--expect-first', t1);
  assert.deepEqual([moved.ok, moved.reason], [false, 'range-moved'], JSON.stringify(moved));
  assert.ok(moved.detail && moved.hint);
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  const token = stored(dir, 'ST-1').range.at(-1).token;
  const ok = range(dir, 'ST-1', '--last', c3, '--expect-first', c2, '--expect-token', token);
  assert.deepEqual([ok.ok, ok.record.range], [true, [{ first: t1, last: c1 }, { first: c2, last: c3 }]], JSON.stringify(ok));
  const pairForm = range(dir, 'ST-1', '--first', t1, '--last', c3, '--expect-first', t1);
  assert.deepEqual([pairForm.ok, pairForm.reason], [false, 'range-form']);
});

// --- a story that commits in an ignored nested clone (BL-38): its range is checked against what the clone has checked out ---

/** An ignored nested repository `docs` and a plain directory `notes` in the root, which `.gitignore` names and the sprint branch commits; the clone's directory, with its first commit. */
function withClone(root) {
  writeFileSync(join(root, '.gitignore'), '/docs/\n/notes/\n');
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-q', '-m', 'ignore the clone');
  const clone = join(root, 'docs');
  mkdirSync(clone);
  mkdirSync(join(root, 'notes'));
  git(clone, 'init', '-q', '-b', 'main');
  return { clone, c0: make(clone, 'clone base') };
}
/** What a call that moved a branch, HEAD or a ref in the clone would have changed. */
const cloneState = (clone) => [git(clone, 'for-each-ref'), git(clone, 'symbolic-ref', 'HEAD'), sha(clone)].join('\n');
const inClone = (dir, id, first, last, repo = 'docs') => range(dir, id, '--repo', repo, '--first', first, '--last', last);

test('a story that commits only in a clone records one entry naming it, and the clone keeps its refs and HEAD', (t) => {
  const { dir, root } = world(t);
  const { clone, c0 } = withClone(root);
  const [c1, c2, c3] = [make(clone), make(clone), make(clone, 'fix')];
  const before = cloneState(clone);
  const got = inClone(dir, 'ST-1', c0, c2);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: c0, last: c2, repo: 'docs' }]);
  assert.equal(stored(dir, 'ST-1').no_commit, false);
  assert.deepEqual(got.unmarked.map((c) => c.id), [c1, c2]);
  // the same call again, and a fix that follows directly: the entry is answered as it is and then extended in place
  assert.equal(inClone(dir, 'ST-1', c0, c2).ok, true);
  assert.equal(inClone(dir, 'ST-1', c2, c3).ok, true);
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: c0, last: c3, repo: 'docs' }]);
  assert.equal(cloneState(clone), before);
});

test('a clone commit that is not on what the clone has checked out is refused with the story file byte-identical', (t) => {
  const { dir, root } = world(t);
  const { clone, c0 } = withClone(root);
  const c1 = make(clone);
  git(clone, 'switch', '-q', '-c', 'side');
  const onSide = make(clone, 'side only');
  git(clone, 'switch', '-q', 'main');
  const before = [storyBytes(dir, 'ST-1'), cloneState(clone)];
  const got = inClone(dir, 'ST-1', c0, onSide);
  assert.deepEqual([got.ok, got.reason], [false, 'bad-range'], JSON.stringify(got));
  assert.match(got.detail, /docs's checked-out branch doesn't hold/);
  // a project commit is no commit of the clone, and a value naming none is no commit
  assert.equal(inClone(dir, 'ST-1', c0, sha(root)).reason, 'bad-commit');
  assert.equal(inClone(dir, 'ST-1', c0, 'nothing-here').reason, 'bad-commit');
  assert.deepEqual([storyBytes(dir, 'ST-1'), cloneState(clone)], before);
  assert.equal(inClone(dir, 'ST-1', c0, c1).ok, true);
});

test('a --repo that is not an ignored nested repository\'s own directory, or is given a pair with a commit missing, is refused with nothing written', (t) => {
  const { dir, root } = world(t);
  const { clone, c0 } = withClone(root);
  git(root, 'init', '-q', '-b', 'main', join(root, 'loose'));
  mkdirSync(join(clone, 'sub'));
  const c1 = make(clone);
  const bytes = storyBytes(dir, 'ST-1');
  // not ignored, ignored with no repository, a step up, a rooted path, a path below the clone, a trailing slash, a flag-shaped value, and a directory that isn't there
  for (const repo of ['loose', 'notes', 'docs/..', '..', '/docs', 'docs/sub', 'docs/', '-x', 'missing']) {
    const got = inClone(dir, 'ST-1', c0, c1, repo);
    assert.deepEqual([got.ok, got.reason], [false, 'bad-repo'], `${JSON.stringify(repo)}: ${JSON.stringify(got)}`);
  }
  // the other forms of the call name no pair, and a pair needs both commits
  assert.equal(range(dir, 'ST-1', '--repo', 'docs', '--first', c0).reason, 'range-form');
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
});

test('a start in a clone whose branch has no commit yet is refused with its own reason and nothing written, and goes through once it has one', (t) => {
  const { dir, root } = world(t);
  writeFileSync(join(root, '.gitignore'), '/docs/\n');
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-q', '-m', 'ignore the clone');
  const clone = join(root, 'docs');
  mkdirSync(clone);
  git(clone, 'init', '-q', '-b', 'main');
  const state = () => [storyBytes(dir, 'ST-1'), git(clone, 'for-each-ref'), git(clone, 'symbolic-ref', 'HEAD')];
  const before = state();
  const got = range(dir, 'ST-1', '--repo', 'docs', '--start');
  assert.deepEqual([got.ok, got.reason], [false, 'clone-no-commit'], JSON.stringify(got));
  assert.match(got.detail, /no commit yet.*no first commit to start from/);
  assert.match(got.hint, /make a first commit in "docs"/);
  assert.deepEqual(state(), before);
  // a branch ref git can't read is another cause, and keeps the git failure
  mkdirSync(join(clone, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(clone, '.git', 'refs', 'heads', 'main'), 'junk\n');
  assert.equal(range(dir, 'ST-1', '--repo', 'docs', '--start').reason, 'git-failed');
  rmSync(join(clone, '.git', 'refs', 'heads', 'main'));
  make(clone, 'first');
  assert.equal(range(dir, 'ST-1', '--repo', 'docs', '--start').ok, true);
});

test('a project pair and a clone pair on one story sit side by side, the project entry with no repo key', (t) => {
  const { dir, root } = world(t);
  const { clone, c0 } = withClone(root);
  const base = sha(root);
  const [p1, c1] = [make(root, 'project work'), make(clone, 'clone work')];
  assert.equal(inClone(dir, 'ST-1', c0, c1).ok, true);
  const got = pair(dir, 'ST-1', base, p1);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(stored(dir, 'ST-1').range, [{ first: c0, last: c1, repo: 'docs' }, { first: base, last: p1 }]);
  // the clone's commits are not the project's: another story's project range may not be refused over them, nor the clone's pair over the project's
  const p2 = make(root, 'st2 work');
  assert.equal(pair(dir, 'ST-2', p1, p2).ok, true);
  const c2 = make(clone, 'st2 clone work');
  assert.equal(inClone(dir, 'ST-2', c1, c2).ok, true);
  assert.deepEqual(stored(dir, 'ST-2').range, [{ first: p1, last: p2 }, { first: c1, last: c2, repo: 'docs' }]);
});

// --- the readers that work in the project's repository take only the project's own entries ---

/** A story file as `world` writes it, with `over` on it. */
const seed = (dir, id, over) => write(storyRecord(agileDir(dir), id), { ...stored(dir, id), ...over });

test('a sent-back sprint lands the project\'s commits of a story that also holds a clone\'s entry, and a story with only a clone\'s entry has nothing to pick', (t) => {
  const { dir, root } = world(t);
  const { clone, c0 } = withClone(root);
  const base = sha(root);
  const [p1, c1] = [make(root, 'st1 project'), make(clone, 'st1 clone')];
  const c2 = make(clone, 'st2 clone');
  seed(dir, 'ST-1', { status: 'done', range: [{ first: c0, last: c1, repo: 'docs' }, { first: base, last: p1 }] });
  seed(dir, 'ST-2', { status: 'done', range: [{ first: c1, last: c2, repo: 'docs' }] });
  write(sprintFile(agileDir(dir), 1), { ...JSON.parse(readFileSync(sprintFile(agileDir(dir), 1), 'utf8')), stories: ['ST-1', 'ST-2', 'ST-3'], status: 'in-review', review: 'sent-back' });
  git(root, 'switch', '-q', git(root, 'branch', '--format=%(refname:short)', '--list', 'release/*'));
  const got = cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-3');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.accepted, [{ story: 'ST-1', picks: [p1] }]);
  assert.deepEqual(got.not_moved, [{ story: 'ST-1', repo: 'docs', commits: [c1] }, { story: 'ST-2', repo: 'docs', commits: [c2] }]);
});

test('a result for a story whose list ends in a clone\'s entry is for its last project entry, and a past-the-build result is not refused over another story\'s clone entry', (t) => {
  const { dir, root } = world(t);
  const { clone, c0 } = withClone(root);
  const base = sha(root);
  const [p1, c1] = [make(root, 'st1 project'), make(clone, 'st1 clone')];
  const p2 = make(root, 'st2 project');
  const c2 = make(clone, 'st2 clone');
  seed(dir, 'ST-1', { status: 'review', range: [{ first: base, last: p1 }, { first: c0, last: c1, repo: 'docs' }] });
  seed(dir, 'ST-2', { status: 'in-progress', range: [{ first: p1, last: p2 }, { first: c1, last: c2, repo: 'docs' }] });
  const verdict = (id, built) => agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built, lines: [{ line: 'a', ruling: 'pass', showed: 'it did' }] }));
  assert.equal(verdict('ST-1', c1).reason, 'bad-result');
  const past = verdict('ST-1', p2);
  assert.equal(past.ok, true, JSON.stringify(past));
  // a story that built only in a clone was built to no project commit
  seed(dir, 'ST-2', { status: 'review', range: [{ first: c1, last: c2, repo: 'docs' }] });
  assert.equal(verdict('ST-2', c2).reason, 'bad-result');
  assert.equal(verdict('ST-2', '').ok, true);
});

// --- the start and the close forms take the repository: a build opens and closes one entry in each repository it reaches ---

const startIn = (dir, id, repo) => range(dir, id, '--repo', repo, '--start');
const closeIn = (dir, id, repo, last, ...more) => range(dir, id, '--repo', repo, '--last', last, ...more);
const refs = (clone) => `${git(clone, 'for-each-ref')}\n${git(clone, 'symbolic-ref', 'HEAD')}\n${sha(clone)}`;

test('a build that commits only in a clone ends with one entry naming it, whichever repository closes first, and the clone is left as it was', (t) => {
  const { dir, root } = world(t);
  const { clone } = withClone(root);
  for (const [id, clonesFirst] of [['ST-1', false], ['ST-2', true]]) {
    const idle = refs(clone);
    assert.equal(open(dir, id).ok, true);
    assert.equal(startIn(dir, id, 'docs').ok, true);
    assert.equal(refs(clone), idle);
    const first = sha(clone);
    const made = make(clone, `${id} clone work`);
    const busy = refs(clone);
    const closes = [() => close(dir, id, sha(root)), () => closeIn(dir, id, 'docs', 'HEAD')];
    for (const call of clonesFirst ? closes.reverse() : closes) assert.equal(call().ok, true);
    assert.deepEqual(bare(stored(dir, id).range), [{ first, last: made, repo: 'docs' }]);
    assert.equal(stored(dir, id).no_commit, false);
    assert.equal(refs(clone), busy);
  }
});

test('a build with no commit in either repository leaves an empty range and the no-commit mark', (t) => {
  const { dir, root } = world(t);
  const { clone } = withClone(root);
  const idle = refs(clone);
  assert.equal(open(dir, 'ST-1').ok, true);
  assert.equal(startIn(dir, 'ST-1', 'docs').ok, true);
  assert.deepEqual(stored(dir, 'ST-1').range.map((r) => r.repo), [undefined, 'docs']);
  assert.equal(closeIn(dir, 'ST-1', 'docs', 'HEAD').ok, true);
  assert.equal(close(dir, 'ST-1', sha(root)).ok, true);
  assert.deepEqual([stored(dir, 'ST-1').range, stored(dir, 'ST-1').no_commit], [[], true]);
  assert.equal(refs(clone), idle);
});

test('another story\'s open range stops a start in its own repository only, and the hint\'s close carries the repository', (t) => {
  const { dir, root } = world(t);
  withClone(root);
  assert.equal(startIn(dir, 'ST-1', 'docs').ok, true);
  const bytes = storyBytes(dir, 'ST-2');
  const held = startIn(dir, 'ST-2', 'docs');
  assert.deepEqual([held.ok, held.reason], [false, 'range-open'], JSON.stringify(held));
  assert.match(held.hint, /story range --id ST-1 --repo docs --last/);
  assert.equal(storyBytes(dir, 'ST-2'), bytes);
  // ST-1 holds no open range of the project's, so ST-2's project start is taken, and ST-1's own project start is then the one refused
  assert.equal(open(dir, 'ST-2').ok, true);
  const mine = open(dir, 'ST-1');
  assert.deepEqual([mine.ok, mine.reason], [false, 'range-open']);
  assert.doesNotMatch(mine.hint, /--repo/);
  // a pair is refused only against an open range of its own repository, and the entry it adds goes before the open one
  const clone = join(root, 'docs');
  const [base, p1, c0, c1] = [sha(root), make(root, 'project'), sha(clone), make(clone, 'clone')];
  assert.equal(inClone(dir, 'ST-1', c0, c1).reason, 'range-open');
  assert.equal(pair(dir, 'ST-1', base, p1).ok, true);
  assert.deepEqual(bare(stored(dir, 'ST-1').range), [{ first: base, last: p1 }, { first: c0, last: '', repo: 'docs' }]);
});

test('the range-open hint passes a clone directory with a space or a quote as one shell argument', (t) => {
  const { dir, root } = world(t);
  writeFileSync(join(root, '.gitignore'), "/my docs/\n/it's/\n");
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-q', '-m', 'ignore the clones');
  for (const [name, quoted] of [['my docs', "'my docs'"], ["it's", "'it'\\''s'"]]) {
    mkdirSync(join(root, name));
    git(join(root, name), 'init', '-q', '-b', 'main');
    make(join(root, name), 'clone base');
    assert.equal(startIn(dir, 'ST-1', name).ok, true);
    const held = startIn(dir, 'ST-2', name);
    assert.equal(held.reason, 'range-open', JSON.stringify(held));
    assert.ok(held.hint.includes(` --repo ${quoted} --last `), held.hint);
    assert.equal(closeIn(dir, 'ST-1', name, 'HEAD').ok, true);
  }
});

test('a close for a clone names the open entry it was asked about: another start\'s token is range-moved', (t) => {
  const { dir, root } = world(t);
  withClone(root);
  const one = startIn(dir, 'ST-1', 'docs').record.range[0];
  assert.equal(closeIn(dir, 'ST-1', 'docs', 'HEAD').ok, true);
  const two = startIn(dir, 'ST-1', 'docs').record.range[0];
  assert.notEqual(one.token, two.token);
  const bytes = storyBytes(dir, 'ST-1');
  const got = closeIn(dir, 'ST-1', 'docs', 'HEAD', '--expect-first', one.first, '--expect-token', one.token);
  assert.deepEqual([got.ok, got.reason], [false, 'range-moved'], JSON.stringify(got));
  assert.equal(storyBytes(dir, 'ST-1'), bytes);
  assert.equal(closeIn(dir, 'ST-1', 'docs', 'HEAD', '--expect-first', two.first, '--expect-token', two.token).ok, true);
});

test('a call naming no repository answers the clones the story\'s files reach, and a call naming one answers none', (t) => {
  const { dir, root } = world(t);
  withClone(root);
  seed(dir, 'ST-1', { files: ['cadence-core/x.mjs', 'docs/a.md', 'docs/b/c.md'] });
  const got = open(dir, 'ST-1');
  assert.deepEqual(got.repos, ['docs']);
  assert.equal(close(dir, 'ST-1', sha(root)).ok, true);
  assert.deepEqual(open(dir, 'ST-2').repos, []);
  assert.equal('repos' in startIn(dir, 'ST-1', 'docs'), false);
});

test('a story file holding two open entries for one repository, or a closed entry after an open one, is invalid', (t) => {
  const { dir, root } = world(t);
  const { c0 } = withClone(root);
  const base = sha(root);
  const token = (n) => `${n}`.repeat(16);
  const [a, b] = [{ first: base, last: '', token: token(1) }, { first: c0, last: '', token: token(2), repo: 'docs' }];
  for (const list of [[a, { ...a, token: token(3) }], [b, { ...b, token: token(3) }], [a, { first: c0, last: sha(root), repo: 'docs' }]]) {
    seed(dir, 'ST-1', { range: list });
    assert.equal(open(dir, 'ST-1').reason, 'invalid-record', JSON.stringify(list));
  }
  // one open entry for each repository is what a build holds
  seed(dir, 'ST-1', { range: [a, b] });
  assert.equal(close(dir, 'ST-1', sha(root)).ok, true);
  assert.deepEqual(bare(stored(dir, 'ST-1').range), [{ first: c0, last: '', repo: 'docs' }]);
});

test('the executor opens and closes each nested range and only a project range sets built', (t) => {
  const build = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'workflows', 'build.md'), 'utf8');
  const executor = build.match(/<step name="executor">[\s\S]*?<\/step>/)?.[0];
  assert.match(executor, /`repos`[\s\S]*story range --id <story> --repo <dir> --start\n[\s\S]*sprint exec-prompt[\s\S]*story range --id <story> --repo <dir> --last HEAD\n/);

  const { root, dir } = world(t);
  const { clone, c0 } = withClone(root);
  const nested = { first: c0, last: make(clone), repo: 'docs' };
  const project = { first: sha(root), last: make(root) };
  for (const range of [[nested], [project, nested]]) {
    seed(dir, 'ST-1', { status: 'review', range });
    const check = cli(dir, 'sprint', 'wave-check', '--id', '1', '--story', 'ST-1', '--out-dir', root);
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.built, range.includes(project) ? sha(root) : '');
  }
});
