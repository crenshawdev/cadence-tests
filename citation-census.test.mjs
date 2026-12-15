// Guard inline planning citations in the instructions that ship.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const ROOT = dirname(dirname(BIN));

/** Every `.md` file under `dir`, recursively, as paths relative to ROOT. */
function everyMarkdown(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...everyMarkdown(full));
    else if (entry.name.endsWith('.md')) out.push(relative(ROOT, full));
  }
  return out;
}

/** The three whole-directory guarded surfaces, ROOT-relative. */
const GUARDED_MD_DIRS = ['skills', 'cadence-core/workflows', 'cadence-core/references'];

const CITATION_RE = /\bplanning((?:\/[a-zA-Z0-9_-]+)?)\.mjs:(\d+)(?:-(\d+))?\b/g;

/** @returns {{raw: string, module: string, start: number, end: number}[]} */
function citationsIn(text) {
  const out = [];
  CITATION_RE.lastIndex = 0;
  let m;
  while ((m = CITATION_RE.exec(text))) {
    out.push({ raw: m[0], module: m[1] || '', start: Number(m[2]), end: m[3] ? Number(m[3]) : Number(m[2]) });
  }
  return out;
}

/** Every grammar-one citation found on a guarded surface, `{surface, raw, module, start, end}`. */
function extractGrammarOne() {
  const out = [];
  for (const dir of GUARDED_MD_DIRS) {
    for (const rel of everyMarkdown(join(ROOT, dir))) {
      const text = readFileSync(join(ROOT, rel), 'utf8');
      for (const c of citationsIn(text)) out.push({ surface: rel, ...c });
    }
  }
  return out;
}

const CITATIONS = [];

test('grammar one: every citation on a guarded surface has exactly one pinned row', () => {
  const found = extractGrammarOne();
  const foundKeys = found.map((c) => `${c.surface}::${c.raw}`).sort();
  const declaredKeys = CITATIONS.map((c) => `${c.surface}::${c.citation}`).sort();
  assert.deepEqual(foundKeys, declaredKeys,
    'the citations a walk of skills/, cadence-core/workflows/ and cadence-core/references/'
    + ' finds must be exactly the rows CITATIONS declares - an extra citation is unpinned, a'
    + ' missing one is a dead row. Pin the new citation, re-pin a moved one, or DELETE the row'
    + ' when its citation left the surface');
});

test('the census recognizes planning line ranges and finds none on the shipped surfaces', () => {
  const grammarOneCount = extractGrammarOne().length;
  assert.equal(grammarOneCount, 0);
  assert.deepEqual(citationsIn('planning/trace.mjs:10-12'), [
    { raw: 'planning/trace.mjs:10-12', module: '/trace', start: 10, end: 12 },
  ]);
});
