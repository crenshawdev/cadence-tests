import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = ['agile', 'agile-setup', 'agile-epic', 'next', 'refine', 'sprint-planning'].map((n) => `cadence-core/workflows/${n}.md`);
const SKILLS = ['cad-agile', 'cad-next'].map((n) => `skills/${n}/SKILL.md`);
const LIBS = 'cadence-core/bin/lib';

/** The files scanned: the workflows, the skills, and every agile-*.mjs the lib folder holds, so a lib added later is scanned unnamed. */
const scanned = () => [...WORKFLOWS, ...SKILLS, ...readdirSync(join(ROOT, LIBS)).filter((f) => /^agile-.*\.mjs$/.test(f)).sort().map((f) => `${LIBS}/${f}`)];

const TIME = /\b(?:hours?|hrs?|days?|weeks?|minutes?)\b/i;

// Ignore only the prohibition and the suite timeout in their own files.
const EXCLUDED = [
  { file: 'cadence-core/workflows/refine.md', line: '- its size, S, M or L, by the work in it, never in hours.' },
  { file: `${LIBS}/agile-git.mjs`, line: "/** The suite's own bound: nine minutes, under the host's ten-minute hold on one Bash step. */" },
];

/** Every line of `text`, as the file `name` holds it, that gives a time and isn't one of the two named lines. @returns {{file: string, line: number, text: string}[]} */
function scan(name, text) {
  const hits = [];
  text.split('\n').forEach((l, i) => {
    if (TIME.test(l) && !EXCLUDED.some((x) => x.file === name && x.line === l.trim())) hits.push({ file: name, line: i + 1, text: l.trim() });
  });
  return hits;
}
const read = (name) => readFileSync(join(ROOT, name), 'utf8');

test('the agile workflows, skills and libs hold no size or estimate in hours or days', () => {
  assert.deepEqual(scanned().flatMap((f) => scan(f, read(f))), []);
});

test('a size planted in a workflow or a lib is reported with its file and line', () => {
  const plan = 'cadence-core/workflows/sprint-planning.md';
  const lib = `${LIBS}/agile-ready.mjs`;
  for (const planted of ['about 2 hours', '3 days']) {
    const text = `${read(plan)}\nThis story is ${planted} of work.`;
    const hits = scan(plan, text);
    assert.deepEqual(hits.map((h) => [h.file, h.line]), [[plan, text.split('\n').length]], planted);
  }
  const code = `${read(lib)}\n// about 2 hours`;
  assert.deepEqual(scan(lib, code).map((h) => h.file), [lib]);
});

test('the two exclusions cover their own line in their own file and nothing else', () => {
  const refine = 'cadence-core/workflows/refine.md';
  const plan = 'cadence-core/workflows/sprint-planning.md';
  assert.equal(scan(refine, read(refine)).length, 0);
  assert.equal(scan(`${LIBS}/agile-git.mjs`, read(`${LIBS}/agile-git.mjs`)).length, 0);
  const sentence = EXCLUDED[0].line;
  assert.equal(scan(plan, `${read(plan)}\n${sentence}`).length, 1);
  assert.equal(scan(refine, `${read(refine)}\nsized by hours or days`).length, 1);
});

test('the files scanned hold the six workflows, both skills and every agile lib in the folder', () => {
  const files = scanned();
  for (const f of [...WORKFLOWS, ...SKILLS]) assert.ok(files.includes(f), f);
  const libs = readdirSync(join(ROOT, LIBS)).filter((f) => f.startsWith('agile-') && f.endsWith('.mjs'));
  assert.ok(libs.length >= 8);
  for (const f of libs) assert.ok(files.includes(`${LIBS}/${f}`), f);
});
