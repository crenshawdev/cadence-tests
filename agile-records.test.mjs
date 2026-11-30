// Zero-dep tests for the epic and story records: what the library writes, what it reads back, and what it refuses.
// Run: node --test tests/agile-records.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { agileDir, epicFile, storyRecord } from '../cadence-core/bin/lib/agile-paths.mjs';
import { editStory, makeEpic, makeStory, readEpic, readStory } from '../cadence-core/bin/lib/agile-records.mjs';
import { markAgile } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = pathToFileURL(join(HERE, '..', 'cadence-core', 'bin', 'lib', 'agile-records.mjs')).href;

/** An agile project's agile folder, marked and made, as a start leaves it. */
function project(t) {
  const dir = answerSetup(join(scratch('cad-records-', t), '.planning'));
  assert.equal(markAgile(dir).ok, true);
  mkdirSync(agileDir(dir), { recursive: true });
  return agileDir(dir);
}

/** Every path under `root`, relative, sorted. */
function walk(root, rel = '') {
  const out = [];
  for (const name of readdirSync(join(root, rel)).sort()) {
    const p = rel ? `${rel}/${name}` : name;
    out.push(p);
    if (lstatSync(join(root, p)).isDirectory()) out.push(...walk(root, p));
  }
  return out;
}

const EPIC = { id: 'E-02', name: 'Records', outcome: 'The agile path keeps its records' };
const STORY = { delivers: 'A record is written', acceptance: ['it reads back', 'nothing else moves'], files: ['a/b.mjs'], builds_on: [], epic: 'E-02' };

test('a made epic and story read back every field written, as JSON files and nothing else', (t) => {
  const agile = project(t);
  const epic = makeEpic(agile, EPIC);
  assert.deepEqual(epic, { ok: true, record: { ...EPIC, status: 'open' } });
  assert.deepEqual(readEpic(agile, 'E-02'), epic);
  const story = makeStory(agile, STORY);
  assert.deepEqual(story, { ok: true, record: { id: 'ST-1', ...STORY, plan: '', result: '', status: 'backlog' } });
  assert.deepEqual(readStory(agile, 'ST-1'), story);
  assert.equal(readFileSync(epicFile(agile, 'E-02'), 'utf8').endsWith('}\n'), true);
  assert.equal(readFileSync(storyRecord(agile, 'ST-1'), 'utf8').startsWith('{\n  "id": "ST-1"'), true);
  assert.equal(makeStory(agile, { ...STORY, epic: '' }).record.id, 'ST-2');
  assert.deepEqual(walk(agile).filter((p) => p.endsWith('.md')), []);
  assert.deepEqual(walk(agile), ['epics', 'epics/E-02', 'epics/E-02/epic.json', 'stories', 'stories/ST-1.json', 'stories/ST-2.json']);
});

test('a story naming an epic with no record is refused naming it, and a standalone one is made', (t) => {
  const agile = project(t);
  const before = walk(agile);
  const got = makeStory(agile, { ...STORY, epic: 'E-09' });
  assert.equal(got.ok, false);
  assert.match(got.detail, /E-09/);
  assert.deepEqual(walk(agile), before);
  assert.equal(makeStory(agile, { ...STORY, epic: '' }).ok, true);
});

test('an epic is made once, and edit replaces content while the ID, epic and status stay', (t) => {
  const agile = project(t);
  assert.equal(makeEpic(agile, EPIC).ok, true);
  assert.equal(makeEpic(agile, EPIC).reason, 'exists');
  assert.equal(makeEpic(agile, { ...EPIC, id: 'E-2' }).reason, 'bad-id');
  makeStory(agile, STORY);
  const edited = editStory(agile, 'ST-1', { delivers: 'Changed', files: ['c.mjs'] });
  assert.deepEqual(edited.record, { id: 'ST-1', ...STORY, delivers: 'Changed', files: ['c.mjs'], plan: '', result: '', status: 'backlog' });
  for (const key of ['id', 'epic', 'status']) assert.equal(editStory(agile, 'ST-1', { [key]: 'ST-9' }).ok, false, key);
  assert.deepEqual(readStory(agile, 'ST-1'), edited);
});

test('a record edited by hand into something invalid is refused when read, naming the file', (t) => {
  const agile = project(t);
  makeEpic(agile, EPIC);
  makeStory(agile, STORY);
  const file = storyRecord(agile, 'ST-1');
  const good = JSON.parse(readFileSync(file, 'utf8'));
  const cases = [
    ['{not json', /isn't JSON/],
    [JSON.stringify({ ...good, extra: 1 }), /extra/],
    [JSON.stringify({ ...good, status: 'doing' }), /status/],
    [JSON.stringify({ ...good, id: 'ST-2' }), /ST-2/],
  ];
  for (const [text, why] of cases) {
    writeFileSync(file, text);
    const got = readStory(agile, 'ST-1');
    assert.equal(got.ok, false);
    assert.equal(got.detail.includes(file), true, got.detail);
    assert.match(got.detail, why);
  }
});

test('two processes making ten stories each never share an ID', async (t) => {
  const agile = project(t);
  const child = () => new Promise((res) => {
    const code = `import { makeStory } from ${JSON.stringify(LIB)};
      for (let i = 0; i < 10; i++) { const r = makeStory(process.argv[1], ${JSON.stringify({ ...STORY, epic: '' })}); if (!r.ok) { console.error(r.detail); process.exit(1); } }`;
    const p = spawn('node', ['--input-type=module', '-e', code, agile], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (status) => res({ status, err }));
  });
  const both = [child(), child()];
  for (const r of await Promise.all(both)) assert.deepEqual(r, { status: 0, err: '' });
  const want = Array.from({ length: 20 }, (_, i) => `ST-${i + 1}.json`).sort();
  assert.deepEqual(readdirSync(join(agile, 'stories')).sort(), want);
  for (let i = 1; i <= 20; i++) assert.equal(readStory(agile, `ST-${i}`).ok, true);
});
