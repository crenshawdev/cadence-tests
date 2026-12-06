// Zero-dep tests for the standing rule's two tests (D-14, D-15): agile.mjs sprint lessons, the link a retro-write records, and sprint promote.
// Run: node --test tests/agile-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agileCli, agileEnv, answerSetup, fileTree, payloadFile, scratch } from './planning.test.mjs';
import { agileDir, sprintRetroFile } from '../cadence-core/bin/lib/agile-paths.mjs';

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: agileEnv(join(root, '.planning')) }).trim();
const move = (dir, kind, id, to) => assert.equal(agileCli(dir, kind, 'move', '--id', String(id), '--to', to).ok, true, `${kind} ${id} to ${to}`);
const bytes = (file) => readFileSync(file, 'utf8');
const words = (...lines) => ({ went_well: ['it went'], do_better: ['do better'], change_next: lines.map((line) => (typeof line === 'string' ? { line } : line)) });
const retroWrite = (dir, id, body) => agileCli(dir, 'sprint', 'retro-write', '--id', String(id), '--payload', payloadFile(dir, body));

/** A started project in a repository with one commit, and the release branch made. */
function project(t) {
  const root = scratch('cad-rules-', t);
  const dir = answerSetup(join(root, '.planning'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'A');
  git(root, 'config', 'user.email', 'a@b.c');
  assert.equal(agileCli(dir, 'start').ok, true);
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  return { root, dir };
}

/** Story `id` made, ready and put in a new sprint, which takes the next number. */
function planned(dir, id) {
  const made = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `d ${id}`, acceptance: ['a'], files: [`${id}.mjs`], builds_on: [], epic: '', size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  move(dir, 'story', id, 'ready');
  const sprint = agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: [id] }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  return sprint.record.number;
}

/** The sprint's one story done through the result call, the sprint in review and accepted. */
function accepted(dir, n, id) {
  move(dir, 'sprint', n, 'building');
  move(dir, 'story', id, 'in-progress');
  move(dir, 'story', id, 'review');
  const { range } = agileCli(dir, 'story', 'show', '--id', id).record;
  const got = agileCli(dir, 'story', 'result', '--id', id, '--payload', payloadFile(dir, { built: range.at(-1)?.last ?? '', lines: [{ line: 'a', ruling: 'pass', showed: 'saw it' }] }));
  assert.equal(got.ok, true, JSON.stringify(got));
  move(dir, 'sprint', n, 'in-review');
  assert.equal(agileCli(dir, 'sprint', 'outcome', '--id', String(n), '--to', 'accepted').ok, true);
}

/** Sprints 1 and 2 accepted, each written through the real write with two Change next lines (sprint 2's left unwritten with `last: false`), and a sprint 3 planned with none. */
function earlier(t, { last = true } = {}) {
  const w = project(t);
  for (const [n, id] of [[1, 'ST-1'], [2, 'ST-2']]) {
    assert.equal(planned(w.dir, id), n);
    accepted(w.dir, n, id);
    if (n === 2 && !last) continue;
    const done = retroWrite(w.dir, n, words(`lesson ${n}a`, `lesson ${n}b`));
    assert.equal(done.ok, true, JSON.stringify(done));
    move(w.dir, 'sprint', n, 'closed');
  }
  if (last) assert.equal(planned(w.dir, 'ST-3'), 3);
  return w;
}

// --- sprint lessons (D-14): every other sprint's retrospective, from the stored copies ---

const lessons = (dir, id) => agileCli(dir, 'sprint', 'lessons', '--id', String(id));
const listed = (got) => got.lessons.map((l) => [l.sprint, l.lesson, l.line]);

test('lessons lists the other sprints\' lessons in sprint order, each with its position and line, and leaves the sprint\'s own out', (t) => {
  const { dir } = earlier(t);
  const before = fileTree(agileDir(dir));
  const three = lessons(dir, 3);
  assert.equal(three.ok, true, JSON.stringify(three));
  assert.deepEqual(listed(three), [[1, 1, 'lesson 1a'], [1, 2, 'lesson 1b'], [2, 1, 'lesson 2a'], [2, 2, 'lesson 2b']]);
  assert.deepEqual(three.unreadable, []);
  assert.deepEqual(listed(lessons(dir, 2)), [[1, 1, 'lesson 1a'], [1, 2, 'lesson 1b']]);
  assert.deepEqual(fileTree(agileDir(dir)), before, 'the call wrote under the agile folder');
});

test('a retro.json that is not a retrospective is named as unreadable and the other sprints\' lessons are still listed', (t) => {
  const { dir } = earlier(t);
  writeFileSync(sprintRetroFile(agileDir(dir), 1), '{}\n');
  const got = lessons(dir, 3);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.unreadable.map((u) => u.sprint), [1]);
  assert.ok(got.unreadable[0].detail.includes(sprintRetroFile(agileDir(dir), 1)), got.unreadable[0].detail);
  assert.deepEqual(listed(got), [[2, 1, 'lesson 2a'], [2, 2, 'lesson 2b']]);
});

test('with no other retrospective the list is empty and the answer is ok:true', (t) => {
  const { dir } = project(t);
  assert.equal(planned(dir, 'ST-1'), 1);
  const got = lessons(dir, 1);
  assert.deepEqual([got.ok, got.lessons, got.unreadable], [true, [], []]);
});

test('lessons with no --id, an --id that is no sprint number, a sprint with no record and a project off the agile path each answer ok:false', (t) => {
  const { dir } = earlier(t);
  assert.deepEqual([agileCli(dir, 'sprint', 'lessons').ok, agileCli(dir, 'sprint', 'lessons').reason], [false, 'missing-flag']);
  for (const id of ['one', 0, 9]) assert.equal(lessons(dir, id).ok, false, `--id ${id}`);
  const off = answerSetup(join(scratch('cad-rules-off-', t), '.planning'));
  const got = lessons(off, 1);
  assert.deepEqual([got.ok, got.reason], [false, 'not-agile']);
  assert.equal(existsSync(agileDir(off)), false);
});

// --- the link a Change next line records (D-14) ---

const shown = (dir, id) => agileCli(dir, 'sprint', 'retro', '--id', String(id));

test('a write whose first entry links sprint 1\'s lesson 2 and whose second links nothing stores the link on the first alone, and the read shows it', (t) => {
  const { dir } = earlier(t, { last: false });
  const got = retroWrite(dir, 2, words({ line: 'lesson 2a', repeats: { sprint: 1, lesson: 2 } }, 'lesson 2b'));
  assert.equal(got.ok, true, JSON.stringify(got));
  const stored = JSON.parse(bytes(sprintRetroFile(agileDir(dir), 2))).change_next;
  assert.deepEqual(stored.map((c) => c.repeats), [{ sprint: 1, lesson: 2 }, undefined]);
  assert.equal('repeats' in stored[1], false);
  const read = shown(dir, 2);
  assert.deepEqual(read.record.change_next, stored);
  assert.match(read.text, /lesson 2a \(BL-\d+\), repeats sprint 1 lesson 2\n/);
  assert.match(read.text, /lesson 2b \(BL-\d+\)\n/);
});

test('a repeats that is no object, one with a sprint that is no sprint number, one with a lesson of 0 and one with a third key each answer ok:false and write no retro.json', (t) => {
  const { dir } = earlier(t, { last: false });
  const before = fileTree(agileDir(dir));
  for (const repeats of ['sprint 1', { sprint: 'one', lesson: 1 }, { sprint: 1, lesson: 0 }, { sprint: 1, lesson: 1, why: 'same' }]) {
    const got = retroWrite(dir, 2, words({ line: 'lesson 2a', repeats }));
    assert.equal(got.ok, false, JSON.stringify(repeats));
  }
  assert.equal(existsSync(sprintRetroFile(agileDir(dir), 2)), false);
  assert.deepEqual(fileTree(agileDir(dir)), before);
});
