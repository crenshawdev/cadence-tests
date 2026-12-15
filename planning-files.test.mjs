import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readFileSync, writeFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync,
  symlinkSync, lstatSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  normalize, readFrontmatterList, parseRoadmapPhases, phaseCriteriaItems, isRequirementId,
  parseCaptureSnippets, parseArchiveRows, parseFiledRows, appendFiledRow,
  parseDeclinedRows, appendDeclinedRow, parseTaskRecordSnippets, planTaskTitles,
} from '../cadence-core/bin/lib/planning-files.mjs';
import { atomicWrite } from '../cadence-core/bin/lib/planning-store.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const STORE = join(HERE, 'lib', 'planning-store.mjs');

/** A fresh scratch directory - atomicWrite does real I/O, so it needs one - gone when test `t` ends. */
const scratch = (t, prefix = 'cad-atomic-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Temp-file leftovers beside `file`, by the `<basename>.*.tmp` shape. */
const strays = (file) => readdirSync(dirname(file))
  .filter((f) => f.startsWith(`${basename(file)}.`) && f.endsWith('.tmp'));

/** Wrap a frontmatter body in a bare `---` fence, the grammar's anchor. */
const fence = (body) => `---\n${body}\n---\n# Plan\n`;

const ROWS = [
  {
    name: 'inline requirements: [] with its trailing comment',
    text: fence('requirements: []     # requirement IDs this plan covers - never empty'),
    key: 'requirements', items: [], issues: [],
  },
  {
    name: 'inline files: [] with its trailing comment',
    text: fence('files: []            # files this plan touches; include each directory lease'),
    key: 'files', items: [], issues: [],
  },

  {
    name: 'inline quoted',
    text: fence('requirements: ["#41", "#46"]'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'inline unquoted',
    text: fence('requirements: [CWT-01, CWT-02]'),
    key: 'requirements', items: ['CWT-01', 'CWT-02'], issues: [],
  },
  {
    name: 'inline with a bracketed trailing comment',
    text: fence('requirements: ["#41", "#46"]  # ids, see [D-06]'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'inline mixing a quoted #-shaped id with an unquoted one',
    text: fence('requirements: ["#41", CWT-02]'),
    key: 'requirements', items: ['#41', 'CWT-02'], issues: [],
  },
  {
    name: 'unterminated inline list (no closing bracket)',
    text: fence('requirements: ["#41", "#46"'),
    key: 'requirements', items: [], issues: ['unterminated-inline-list'],
  },
  {
    name: 'trailing content after the closing bracket',
    text: fence('requirements: ["#41"] stray'),
    key: 'requirements', items: ['#41'], issues: ['trailing-inline-content'],
  },

  {
    name: 'a two-space block list',
    text: fence('requirements:\n  - "#41"\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'a block list with a comment heading it',
    text: fence('requirements:\n  # heading comment\n  - "#41"\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'a comment splitting a block list',
    text: fence('requirements:\n  - "#41"\n  # splitting comment\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'a blank line inside a block list',
    text: fence('requirements:\n  - "#41"\n\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'termination at the next key line',
    text: fence('requirements:\n  - "#41"\nfiles: []'),
    key: 'requirements', items: ['#41'], issues: [],
  },
  {
    name: 'termination at the closing fence',
    text: fence('requirements:\n  - "#41"'),
    key: 'requirements', items: ['#41'], issues: [],
  },
  {
    name: 'a block item that is entirely a comment',
    text: fence('requirements:\n  - "#41"\n  - # stray\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'a block item `- "#41"`',
    text: fence('requirements:\n  - "#41"'),
    key: 'requirements', items: ['#41'], issues: [],
  },
  {
    name: 'a bare `-` item',
    text: fence('requirements:\n  - "#41"\n  - \n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },

  {
    name: 'a quoted scalar',
    text: fence('requirements: "#41"'),
    key: 'requirements', items: ['#41'], issues: [],
  },
  {
    name: 'an unquoted scalar',
    text: fence('requirements: CWT-01'),
    key: 'requirements', items: ['CWT-01'], issues: [],
  },

  {
    name: 'a key line whose remainder is entirely a `# ` comment',
    text: fence('requirements:   # requirement IDs\n  - "#41"\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'the #TODO no-space comment form',
    text: fence('requirements: #TODO fill this in\n  - "#41"\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },

  {
    name: 'a whole-file CRLF variant',
    text: fence('requirements: ["#41", "#46"]').replace(/\n/g, '\r\n'),
    key: 'requirements', items: ['#41', '#46'], issues: [],
  },
  {
    name: 'a leading blank line before the fence',
    text: `\n${fence('requirements: ["#41"]')}`,
    key: 'requirements', items: ['#41'], issues: [],
  },
  {
    name: 'a BOM before the fence',
    text: `﻿${fence('requirements: ["#41"]')}`,
    key: 'requirements', items: ['#41'], issues: [],
  },

  {
    name: 'an unterminated fence',
    text: '---\nrequirements: ["#41"]\n# no closing fence\n',
    key: 'requirements', items: [], issues: ['unterminated-frontmatter'],
  },
  {
    name: 'a missing key',
    text: fence('files: []'),
    key: 'requirements', items: [], issues: [],
  },
  {
    name: 'a file with no frontmatter at all',
    text: '# just prose\nrequirements: nope\n',
    key: 'requirements', items: [], issues: [],
  },
  {
    name: 'a prose requirements: line below the closing fence contributes nothing',
    text: `${fence('requirements: ["#41"]')}\nrequirements: these prose ids:\n\n- NOT-AN-ID\n`,
    key: 'requirements', items: ['#41'], issues: [],
  },

  {
    name: 'unterminated quote INLINE (an apostrophe with no closing quote)',
    text: fence("files: [src/it's-a-file.md]"),
    key: 'files', items: [], issues: ['unterminated-quote'],
  },
  {
    name: 'unterminated quote as a SCALAR',
    text: fence("files: some/path'"),
    key: 'files', items: [], issues: ['unterminated-quote'],
  },
  {
    name: 'unterminated quote as a BLOCK ITEM',
    text: fence("files:\n  - 'unclosed"),
    key: 'files', items: [], issues: ['unterminated-quote'],
  },

  {
    name: 'a stray line BETWEEN two block items - both survive, plus one issue',
    text: fence('requirements:\n  - "#41"\n  a stray line\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: ['unknown-line'],
  },
  {
    name: 'a stray line between two inline keys - items unaffected, issue still reported',
    text: fence('requirements: ["#41"]\na stray line\nfiles: []'),
    key: 'requirements', items: ['#41'], issues: ['unknown-line'],
  },

  {
    name: 'a quoted block item with a trailing annotation',
    text: fence('files:\n  - "src/shared.rs" (new)'),
    key: 'files', items: ['src/shared.rs'], issues: ['trailing-value-content'],
  },
  {
    name: 'an unquoted block item with a trailing annotation (D-18 symmetry)',
    text: fence('files:\n  - src/a.rs (new)'),
    key: 'files', items: ['src/a.rs'], issues: ['trailing-value-content'],
  },
  {
    name: 'a quoted #-shaped block item with stray trailing content',
    text: fence('requirements:\n  - "#41" stray'),
    key: 'requirements', items: ['#41'], issues: ['trailing-value-content'],
  },
  {
    name: 'a quoted #-shaped scalar with stray trailing content',
    text: fence('requirements: "#41" stray'),
    key: 'requirements', items: ['#41'], issues: ['trailing-value-content'],
  },
  {
    name: 'an inline list element with stray trailing content dedupes to one issue',
    text: fence('requirements: ["#41" stray, "#46"]'),
    key: 'requirements', items: ['#41', '#46'], issues: ['trailing-value-content'],
  },
  {
    name: 'an apostrophe inside a double-quoted value is in the grammar - no residual-quote',
    text: fence("files: [\"src/it's-a-file.md\"]"),
    key: 'files', items: ["src/it's-a-file.md"], issues: [],
  },
  {
    name: 'a one-element backslash escape is detected, not silently fabricated (D-20)',
    text: fence('files: ["a\\"]'),
    key: 'files', items: ['a\\'], issues: ['residual-quote'],
  },
  {
    name: 'an unquoted value containing either quote character (D-20)',
    text: fence("requirements: [\"#41\", a'b'c]"),
    key: 'requirements', items: ['#41', "a'b'c"], issues: ['residual-quote'],
  },
  {
    name: 'the D-20 two-element escape case reports both codes on the one fabricated fragment',
    text: fence('files: ["a\\"b.md", "c\\"d.md"]'),
    key: 'files', items: ['a\\'], issues: ['trailing-value-content', 'residual-quote'],
  },
  {
    name: 'a backtick-WRAPPED value is reported, payload kept byte-exact (UAT-21)',
    text: fence('files:\n  - `src/shared.rs`'),
    key: 'files', items: ['`src/shared.rs`'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a backtick INSIDE a value is a legal path character - no diagnostic (UAT-21 over-fire guard)',
    text: fence('files:\n  - lib/a`b.mjs'),
    key: 'files', items: ['lib/a`b.mjs'], issues: [],
  },
  {
    name: 'a half-wrapped value (leading backtick only) is reported (UAT-21)',
    text: fence('files:\n  - `src/shared.rs'),
    key: 'files', items: ['`src/shared.rs'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a half-wrapped value (trailing backtick only) is reported (UAT-21)',
    text: fence('files:\n  - src/shared.rs`'),
    key: 'files', items: ['src/shared.rs`'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a backtick wrap followed by punctuation is reported (UAT-21)',
    text: fence('files:\n  - `src/shared.rs`,'),
    key: 'files', items: ['`src/shared.rs`,'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a backtick-wrapped id survives the # rule as a lone backtick and is reported, not minted silently (UAT-21)',
    text: fence('requirements:\n  - `#41`'),
    key: 'requirements', items: ['`'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a backtick-wrapped path containing a space reports both its codes (UAT-21)',
    text: fence('files:\n  - `src/my file.rs`'),
    key: 'files', items: ['`src/my'], issues: ['trailing-value-content', 'backtick-wrapped-value'],
  },
  {
    name: 'a bare `-` with no trailing whitespace is not an item - unknown-line (UAT-12)',
    text: fence('files:\n  -\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['unknown-line'],
  },
  {
    name: 'a `- ` with a trailing space is an empty item - contributes nothing, no issue (UAT-12)',
    text: fence('files:\n  - \n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: [],
  },
  {
    name: 'a `-` followed by a TAB is an empty item too - any whitespace serves (UAT-12)',
    text: fence('files:\n  -\t\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: [],
  },
  {
    name: 'a dash followed directly by non-whitespace is not an item either - unknown-line (UAT-12)',
    text: fence('files:\n  -src/a.rs\n  - src/b.rs'),
    key: 'files', items: ['src/b.rs'], issues: ['unknown-line'],
  },

  {
    name: 'items under an inline [] key report item-without-key, one per line',
    text: fence('files: []            # files this plan touches\n  - src/shared.rs\n  - src/a.rs'),
    key: 'files', items: [], issues: ['item-without-key', 'item-without-key'],
  },
  {
    name: 'a block item with no key at all',
    text: fence('- "#41"'),
    key: 'requirements', items: [], issues: ['item-without-key'],
  },
  {
    name: 'a non-empty inline list key followed by a block item still opens no block',
    text: fence('files: [src/a.rs]  # comment\n  - src/shared.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['item-without-key'],
  },

  {
    name: 'a no-space key line is malformed-key-line, not silently parsed or unknown-line',
    text: fence('requirements:["#41"]'),
    key: 'requirements', items: [], issues: ['malformed-key-line'],
  },
  {
    name: 'a commented-out key line folds the next key\'s items into the previous key (D-14 accepted cost), pinned exactly',
    text: fence('requirements:\n- "#41"\n# files:\n  - src/shared.rs'),
    key: 'requirements', items: ['#41', 'src/shared.rs'], issues: ['commented-key-line'],
  },
  {
    name: 'an ordinary prose comment that happens to be key-shaped reports commented-key-line too, accepted noise',
    text: fence('requirements:\n  - "#41"\n  # TODO: fill this in\n  - "#46"'),
    key: 'requirements', items: ['#41', '#46'], issues: ['commented-key-line'],
  },
  {
    name: 'a column-0 bare URL is malformed-key-line, never parsed as key http value //example.com',
    text: fence('http://example.com'),
    key: 'requirements', items: [], issues: ['malformed-key-line'],
  },
  {
    name: 'a comment-only line that is NOT key-shaped does not over-fire commented-key-line',
    text: fence('files:\n  - "#41"\n  # shared with plan 2\n  - "#46"'),
    key: 'files', items: ['#41', '#46'], issues: [],
  },

  {
    name: 'a backtick-wrapped goal: scalar raises nothing on a files: read',
    text: fence('goal: `something` and more words\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: [],
  },
  {
    name: 'the same defect under files: itself still reports, on the same read',
    text: fence('goal: `something` and more words\nfiles:\n  - `src/a.rs`'),
    key: 'files', items: ['`src/a.rs`'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a value-level defect owned by requirements: still reaches a files: read',
    text: fence('requirements:\n  - `#41`\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'a structural unknown-line inside requirements: still appears on a files: read',
    text: fence('requirements:\n  - "#41"\n  a stray line\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['unknown-line'],
  },
  {
    name: 'an unterminated quote under goal: is scoped away, not reported to a files: read',
    text: fence('goal: "unbalanced\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: [],
  },
  {
    name: 'the two bracket-level codes are not gated: goal: keeps reporting them',
    text: fence('goal: [a, b\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['unterminated-inline-list'],
  },
  {
    name: 'an item with no block key open reports item-without-key even when its value-level code is scoped away',
    text: fence('goal: something\n- "unbalanced\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['item-without-key'],
  },

  {
    name: 'depends_on inline [1, 2] reads as two plan numbers',
    text: fence('depends_on: [1, 2]\nfiles: []'),
    key: 'depends_on', items: ['1', '2'], issues: [],
  },
  {
    name: 'depends_on in block form reads as two plan numbers',
    text: fence('depends_on:\n  - 1\n  - 2\nfiles: []'),
    key: 'depends_on', items: ['1', '2'], issues: [],
  },
  {
    name: 'depends_on with an unterminated quote gives no items and reports it',
    text: fence('depends_on: "1\nfiles: []'),
    key: 'depends_on', items: [], issues: ['unterminated-quote'],
  },
  {
    name: 'a depends_on defect also reaches a files: read',
    text: fence('depends_on: "1\nfiles:\n  - src/a.rs'),
    key: 'files', items: ['src/a.rs'], issues: ['unterminated-quote'],
  },
  {
    name: 'a backtick-wrapped depends_on value reports backtick-wrapped-value',
    text: fence('depends_on: [`1`]\nfiles: []'),
    key: 'depends_on', items: ['`1`'], issues: ['backtick-wrapped-value'],
  },
  {
    name: 'the same defect under goal: still reports nothing',
    text: fence('goal: "1\ndepends_on: [1]\nfiles: []'),
    key: 'depends_on', items: ['1'], issues: [],
  },
];

for (const row of ROWS) {
  test(`grammar: ${row.name}`, () => {
    const { items, issues } = readFrontmatterList(row.text, row.key);
    assert.deepEqual(items, row.items, 'items');
    assert.deepEqual(issues.map((i) => i.code), row.issues, 'issue codes');
  });
}

test('planning-files: unknown-line issue carries the correct line number and text', () => {
  const text = fence('requirements:\n  - "#41"\n  a stray line\n  - "#46"');
  const { issues } = readFrontmatterList(text, 'requirements');
  assert.deepEqual(issues, [{ line: 4, code: 'unknown-line', text: 'a stray line' }]);
});

test('planning-files: malformed-key-line issue carries the correct line number and text', () => {
  const text = fence('requirements:["#41"]');
  const { issues } = readFrontmatterList(text, 'requirements');
  assert.deepEqual(issues, [{ line: 2, code: 'malformed-key-line', text: 'requirements:["#41"]' }]);
});

test('planning-files: unterminated-frontmatter issue carries the opening fence line number', () => {
  const text = '---\nrequirements: ["#41"]\n# no closing fence\n';
  const { issues } = readFrontmatterList(text, 'requirements');
  assert.deepEqual(issues, [{ line: 1, code: 'unterminated-frontmatter', text: '---' }]);
});

test('planning-files: the shipped templates/PLAN.md frontmatter reads empty and clean', () => {
  const text = readFileSync(new URL('../cadence-core/templates/PLAN.md', import.meta.url), 'utf8');
  assert.deepEqual(readFrontmatterList(text, 'requirements'), { items: [], issues: [] });
  assert.deepEqual(readFrontmatterList(text, 'files'), { items: [], issues: [] });
});

test('planning-files: a path added under the template\'s bare files: block key is read, not dropped', () => {
  const text = readFileSync(new URL('../cadence-core/templates/PLAN.md', import.meta.url), 'utf8')
    .replace(/^(files:.*)$/m, '$1\n  - src/a.rs');
  assert.deepEqual(readFrontmatterList(text, 'files'), { items: ['src/a.rs'], issues: [] });
});

const NORMALIZE_ROWS = [
  { name: 'CRLF to LF', input: 'a\r\nb\r\n', expected: 'a\nb\n' },
  { name: 'a lone CR to LF', input: 'a\rb\r', expected: 'a\nb\n' },
  { name: 'a BOM is stripped', input: '﻿abc', expected: 'abc' },
  { name: 'plain LF text is returned unchanged', input: 'a\nb\n', expected: 'a\nb\n' },
];

for (const row of NORMALIZE_ROWS) {
  test(`normalize: ${row.name}`, () => {
    assert.equal(normalize(row.input), row.expected);
  });
}
const ROADMAP_LF = '# Roadmap\n\n## Phases\n\n- [x] **Phase 1: A** - a\n' +
  '- [ ] **Phase 2: B** - b\n\n## Phase Details\n\n### Phase 1: A\n\none\n';
const asCr = (s) => s.replace(/\n/g, '\r');
const asCrlf = (s) => s.replace(/\n/g, '\r\n');

test('parseRoadmapPhases: a CRLF checkout parses to real phases', () => {
  assert.deepEqual(
    parseRoadmapPhases(asCrlf(ROADMAP_LF)).map((p) => p.n), [1, 2],
  );
});

test('parseRoadmapPhases: a lone-CR file has no readable phase list', () => {
  assert.deepEqual(parseRoadmapPhases(asCr(ROADMAP_LF)), []);
});

const criteriaRoadmap = (spelling) => `# Roadmap\n\n## Phase Details\n\n`
  + `### Phase 1: A\n**Goal:** a\n**Requirements:** CAT-01\n${spelling}\n`
  + '1. first, which wraps\n   onto a second line\n2. second\n3. third\n\n'
  + `### Phase 2: B\n**Goal:** b\n${spelling}\n1. only one here\n`;

test('phaseCriteriaItems: the template spelling `**Success Criteria:**` returns all criteria', () => {
  assert.deepEqual(phaseCriteriaItems(criteriaRoadmap('**Success Criteria:**'), 1),
    ['first, which wraps onto a second line', 'second', 'third']);
});

test('phaseCriteriaItems: the bare `Success criteria:` spelling returns the same criteria', () => {
  assert.deepEqual(phaseCriteriaItems(criteriaRoadmap('Success criteria:'), 1),
    ['first, which wraps onto a second line', 'second', 'third']);
});

test('phaseCriteriaItems: a block with no criteria heading has no items', () => {
  const text = '# Roadmap\n\n## Phase Details\n\n### Phase 1: A\n**Goal:** a\n'
    + '**Requirements:** CAT-01\n';
  assert.deepEqual(phaseCriteriaItems(text, 1), []);
  assert.deepEqual(phaseCriteriaItems(text, 9), []);
});

test("phaseCriteriaItems: a phase's block ends at the next heading, so the next phase's criteria are not its own", () => {
  const text = criteriaRoadmap('Success criteria:');
  assert.equal(phaseCriteriaItems(text, 1).length, 3);
  assert.equal(phaseCriteriaItems(text, 2).length, 1);
});

test('phaseCriteriaItems: a fenced example inside the block does not inflate the count', () => {
  const text = '# Roadmap\n\n## Phase Details\n\n### Phase 1: A\n**Goal:** a\n'
    + 'Success criteria:\n1. first\n2. second\n\n'
    + 'Write them like this:\n\n```\nSuccess criteria:\n1. a\n2. b\n3. c\n'
    + '4. d\n5. e\n6. f\n```\n';
  assert.deepEqual(phaseCriteriaItems(text, 1), ['first', 'second']);
});

test('phaseCriteriaItems: a heading that exists only inside a fence returns no items', () => {
  const text = '# Roadmap\n\n## Phase Details\n\n### Phase 1: A\n**Goal:** a\n\n'
    + '```\nSuccess criteria:\n1. a\n2. b\n```\n';
  assert.deepEqual(phaseCriteriaItems(text, 1), []);
});

test('isRequirementId: the whole string and nothing else, in both shipped spellings', () => {
  for (const yes of ['AUD-01', 'GRM-01', 'AB-1', 'ABCDEFGH-12', '#41', 'A11Y-01',
    '2FA-01', '3DS-02']) {
    assert.equal(isRequirementId(yes), true, yes);
  }
  for (const no of ['Note', 'AUD-01:', 'AUD-01 (the gate)', 'aud-01', 'A-01', 'ABCDEFGHI-1',
    'AUD-01 ', '#41.', 'see AUD-01', '', '14-01', '08-02', '2026-08']) {
    assert.equal(isRequirementId(no), false, no);
  }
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

const capture = (bullet) => `# Capture\n\n## Todos\n\n- ${bullet}\n`;

const CAPTURE_TAG_ROWS = [
  { name: '(phase N)', bullet: '(phase 2) wire the recall path', phase: 2, text: 'wire the recall path' },
  { name: '(phase N) behind an unchecked box', bullet: '[ ] (phase 2) wire the recall path',
    phase: 2, text: 'wire the recall path' },
  { name: '(phase N) behind a checked box', bullet: '[x] (phase 2) wire the recall path',
    phase: 2, text: '[closed] wire the recall path' },

  { name: '(phase N.M)', bullet: '(phase 2.1) hotfix the reader', phase: 2.1, text: 'hotfix the reader' },
  { name: '(phase N.M) behind an unchecked box', bullet: '[ ] (phase 2.1) hotfix the reader',
    phase: 2.1, text: 'hotfix the reader' },
  { name: '(phase N.M) behind a checked box', bullet: '[x] (phase 2.1) hotfix the reader',
    phase: 2.1, text: '[closed] hotfix the reader' },

  { name: '(vX.Y.Z phase N)', bullet: '(v3.2.0 phase 1) close the gate', phase: 1, text: 'close the gate' },
  { name: '(vX.Y.Z phase N) behind an unchecked box', bullet: '[ ] (v3.2.0 phase 1) close the gate',
    phase: 1, text: 'close the gate' },
  { name: '(vX.Y.Z phase N) behind a checked box', bullet: '[x] (v3.2.0 phase 1) close the gate',
    phase: 1, text: '[closed] close the gate' },

  { name: '(phase N, label)', bullet: '(phase 3, docs) state the grammar', phase: 3, text: 'state the grammar' },
  { name: '(phase N, label) behind an unchecked box', bullet: '[ ] (phase 3, docs) state the grammar',
    phase: 3, text: 'state the grammar' },
  { name: '(phase N, label) behind a checked box', bullet: '[x] (phase 3, docs) state the grammar',
    phase: 3, text: '[closed] state the grammar' },

  { name: '(vX.Y.Z phase N, label)', bullet: '(v3.2.0 phase 1, docs) name the sections',
    phase: 1, text: 'name the sections' },
  { name: '(vX.Y.Z phase N, label) behind an unchecked box',
    bullet: '[ ] (v3.2.0 phase 1, docs) name the sections', phase: 1, text: 'name the sections' },
  { name: '(vX.Y.Z phase N, label) behind a checked box',
    bullet: '[x] (v3.2.0 phase 1, docs) name the sections', phase: 1, text: '[closed] name the sections' },

  { name: '(cadence-wide) is a scope marker, not a tag', bullet: '[ ] (cadence-wide) budget every surface',
    phase: undefined, text: '(cadence-wide) budget every surface' },
  { name: '(tooling) is a scope marker, not a tag', bullet: '[ ] (tooling) pin the CI matrix',
    phase: undefined, text: '(tooling) pin the CI matrix' },
  { name: '(vX.Y.Z close) names a milestone, not a phase', bullet: '[ ] (v3.2.0 close) carry the deferrals',
    phase: undefined, text: '(v3.2.0 close) carry the deferrals' },
  { name: '(Phase N) capitalized is not the tag', bullet: '[ ] (Phase 2) wire the recall path',
    phase: undefined, text: '(Phase 2) wire the recall path' },
  { name: '(phase) with no number', bullet: '[ ] (phase) wire the recall path',
    phase: undefined, text: '(phase) wire the recall path' },
  { name: '(phase two) with a non-numeric phase', bullet: '[ ] (phase two) wire the recall path',
    phase: undefined, text: '(phase two) wire the recall path' },
  { name: 'a tag-shaped parenthetical that is not at the head', bullet: '[ ] wire the path (phase 2) next',
    phase: undefined, text: 'wire the path (phase 2) next' },
  { name: 'an unclosed (phase 2', bullet: '[ ] (phase 2 wire the recall path',
    phase: undefined, text: '(phase 2 wire the recall path' },

  { name: '(phase <400 digits>) is Infinity, not a phase',
    bullet: `[ ] (phase ${'9'.repeat(400)}) budget the corpus`,
    phase: undefined, text: `(phase ${'9'.repeat(400)}) budget the corpus` },
  { name: '(phase 9007199254740993) reads back as a DIFFERENT number',
    bullet: '[ ] (phase 9007199254740993) budget the corpus',
    phase: undefined, text: '(phase 9007199254740993) budget the corpus' },
  { name: '(phase 9007199254740990.1) rounds to a different phase under a magnitude bound',
    bullet: '[ ] (phase 9007199254740990.1) budget the corpus',
    phase: undefined, text: '(phase 9007199254740990.1) budget the corpus' },
  { name: '(phase 1.10) is phases/1.10, never phases/1.1 (D-07)',
    bullet: '[ ] (phase 1.10) budget the corpus',
    phase: undefined, text: '(phase 1.10) budget the corpus' },
];

for (const row of CAPTURE_TAG_ROWS) {
  test(`capture-tag: ${row.name}`, () => {
    assert.deepEqual(parseCaptureSnippets(capture(row.bullet)),
      [row.phase === undefined ? { text: row.text } : { text: row.text, phase: row.phase }]);
  });
}

const archiveText = (label, rows) => [
  '## ' + label, '', ...rows.map(({ origin, text }) => '- `' + origin + '`: ' + text), '',
].join('\n');

const ARCHIVE_ROWS = [
  { origin: 'phases/1/SUMMARY.md', text: 'the guard fired on a range it did not own' },
  { origin: 'phases/1/UAT.md', text: 'walk the install from a cold clone' },
  { origin: 'phases/1/CONTEXT.md', text: 'D-01 (RCL-07): the residue is written before the dirs go' },
];

test('archive: a stored row yields its snippet byte-identically', () => {
  const snippet = ARCHIVE_ROWS[0].text;
  const text = archiveText('v3.5.2', [ARCHIVE_ROWS[0]]);
  assert.deepEqual(parseArchiveRows(text),
    [{ text: snippet, source: 'v3.5.2/phases/1/SUMMARY.md', phase: 1,
       label: 'v3.5.2', origin: 'phases/1/SUMMARY.md' }]);
});

test('archive: each origin filename keeps its own source', () => {
  const text = archiveText('v3.5.2', ARCHIVE_ROWS);
  assert.deepEqual(parseArchiveRows(text).map((r) => r.source), [
    'v3.5.2/phases/1/SUMMARY.md',
    'v3.5.2/phases/1/UAT.md',
    'v3.5.2/phases/1/CONTEXT.md',
  ]);
});

test('archive: a decimal phase number parses to the decimal, never to 21', () => {
  const text = archiveText('v3.5.2',
    [{ origin: 'phases/2.1/SUMMARY.md', text: 'the hotfix phase' }]);
  assert.deepEqual(parseArchiveRows(text),
    [{ text: 'the hotfix phase', source: 'v3.5.2/phases/2.1/SUMMARY.md', phase: 2.1,
       label: 'v3.5.2', origin: 'phases/2.1/SUMMARY.md' }]);
});

test('archive: a snippet carrying a colon, a backtick and a pipe survives whole', () => {
  const snippet = 'note: `parsePlanFiles` refuses `a|b` - see phases/9/UAT.md: row 3';
  const text = archiveText('v3.5.2', [{ origin: 'phases/1/SUMMARY.md', text: snippet }]);
  assert.equal(parseArchiveRows(text)[0].text, snippet);
});

test('archive: a non-matching line under a section mints no row', () => {
  const text = [
    '## v3.5.2',
    '',
    '- `phases/1/SUMMARY.md`: a real row',
    '- a hand-written note with no origin path',
    '- `phases/1/PLAN.md`: an artifact the walk never indexed',
    '- `phases/x/SUMMARY.md`: a non-numeric phase',
    'prose that is not a bullet at all',
    '',
  ].join('\n');
  assert.deepEqual(parseArchiveRows(text).map((r) => r.text), ['a real row']);
});

test('archive: a phase number that does not round-trip names no directory (ARG-04)', () => {
  const text = [
    '## v3.5.2',
    '',
    '- `phases/1.1/SUMMARY.md`: the sub-phase row beside them',
    `- \`phases/${'9'.repeat(400)}/SUMMARY.md\`: Infinity in the corpus`,
    '- `phases/9007199254740993/SUMMARY.md`: a neighbouring phase',
    '- `phases/9007199254740990.1/SUMMARY.md`: under MAX_SAFE and still rounds',
    '- `phases/01/SUMMARY.md`: phases/01 is not phases/1',
    '',
  ].join('\n');
  // Only the sub-phase row survives, and it keeps its decimal.
  assert.deepEqual(parseArchiveRows(text).map((r) => ({ phase: r.phase, origin: r.origin })), [
    { phase: 1.1, origin: 'phases/1.1/SUMMARY.md' },
  ]);
  for (const row of parseArchiveRows(text)) {
    assert.ok(Number.isFinite(row.phase), 'no row carries Infinity');
    assert.equal(String(row.phase), row.origin.split('/')[1], 'no row names another phase');
  }
});

test('archive: a row above the first heading belongs to no milestone and is skipped', () => {
  const text = '- `phases/1/SUMMARY.md`: orphaned\n\n## v3.5.2\n\n- `phases/1/UAT.md`: kept\n';
  assert.deepEqual(parseArchiveRows(text).map((r) => r.text), ['kept']);
});

test('archive: a CRLF residue parses exactly as its plain-LF twin', () => {
  const text = archiveText('v3.5.2', ARCHIVE_ROWS);
  assert.deepEqual(parseArchiveRows(text.replace(/\n/g, '\r\n')), parseArchiveRows(text));
});

test('archive: label and origin ride beside source, never recovered by splitting it', () => {
  const text = archiveText('v1/forged', [ARCHIVE_ROWS[0]]);
  const [row] = parseArchiveRows(text);
  assert.equal(row.label, 'v1/forged');
  assert.equal(row.origin, 'phases/1/SUMMARY.md');
  assert.equal(row.source, 'v1/forged/phases/1/SUMMARY.md');
  // The prefix test this replaced answered true here; the exact test must not.
  assert.ok(row.source.startsWith('v1/'));
  assert.notEqual(row.label, 'v1');
});

/** A record's bytes, with `shipped` as the `## What shipped` body. */
const taskRecord = (shipped) =>
  `# Task: a-slug\n\n## What shipped\n\n${shipped}\n\n## Commits\n\n`
  + '| Task | Commit | Description |\n| --- | --- | --- |\n\n## Files\n\n'
  + '### Task 1: a-slug\n\n- **Files:** a.txt\n';

test('parseTaskRecordSnippets: the `## What shipped` bullets come back', () => {
  assert.deepEqual(parseTaskRecordSnippets(taskRecord('- first thing\n- second thing')),
    ['first thing', 'second thing']);
});

test('parseTaskRecordSnippets: a `None yet` placeholder is the template\'s prose, not content', () => {
  assert.deepEqual(parseTaskRecordSnippets(taskRecord('- None yet\n- a real one')),
    ['a real one']);
});

test('parseTaskRecordSnippets: an angle-bracket placeholder is skipped too', () => {
  assert.deepEqual(parseTaskRecordSnippets(taskRecord('- <what shipped>\n- a real one')),
    ['a real one']);
});

test('parseTaskRecordSnippets: an absent section is DATA - [] and never a throw', () => {
  assert.deepEqual(parseTaskRecordSnippets('# Task: a-slug\n\n## Commits\n'), []);
  assert.deepEqual(parseTaskRecordSnippets(''), []);
  assert.deepEqual(parseTaskRecordSnippets('not markdown at all'), []);
});

test('parseTaskRecordSnippets: it stops at the next `## ` heading', () => {
  const snippets = parseTaskRecordSnippets(taskRecord('- only this'));
  assert.deepEqual(snippets, ['only this']);
});

const FILED = {
  date: '2026-08-25', provider: 'forgejo', slug: 'acme/widget',
  fingerprint: '0123456789abcdef',
  title: '[cadence 0123456789abcdef] the retry loop is capped at three',
};

test('filed: a row written by the appender reads back through the parser', () => {
  const text = appendFiledRow('', FILED);
  assert.deepEqual(parseFiledRows(text), [{
    text: FILED.title, source: 'FILED.md', date: FILED.date,
    provider: FILED.provider, slug: FILED.slug, fingerprint: FILED.fingerprint,
  }]);
});

test('filed: an empty file gets the preamble, which carries no `## ` heading', () => {
  const text = appendFiledRow('', FILED);
  assert.match(text, /^# Filed: /);
  // Nothing in the preamble may read as a section heading to any walk.
  assert.deepEqual(text.split('\n').filter((l) => /^## /.test(l)), []);
});

test('filed: a second row appends and the first is byte-preserved', () => {
  const one = appendFiledRow('', FILED);
  const two = appendFiledRow(one, { ...FILED, fingerprint: 'ffee0011aabbccdd', title: 'a second one' });
  assert.ok(two.startsWith(one), 'the existing text is preserved byte for byte');
  assert.deepEqual(parseFiledRows(two).map((r) => r.fingerprint),
    [FILED.fingerprint, 'ffee0011aabbccdd']);
});

test('filed: a title carrying a colon, a backtick and a pipe survives whole', () => {
  const title = 'a claim: with `backticks` | pipes | and: more colons';
  const rows = parseFiledRows(appendFiledRow('', { ...FILED, title }));
  assert.equal(rows[0].text, title);
});

test('filed: a newline in any field is flattened on write', () => {
  const rows = parseFiledRows(appendFiledRow('', { ...FILED, title: 'first\nsecond' }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, 'first second');
});

test('filed: a row whose fixed fields are out of grammar is REFUSED, not written', () => {
  for (const bad of [
    { ...FILED, date: 'yesterday' },
    { ...FILED, provider: 'Forgejo' },
    { ...FILED, fingerprint: 'NOTHEX' },
    { ...FILED, slug: 'acme widget' },
  ]) {
    assert.equal(appendFiledRow('', bad), '', JSON.stringify(bad));
  }
});

test('filed: a line that is not a row is skipped, so a human note mints nothing', () => {
  const text = ['# Filed', '', 'a paragraph somebody added.', '- not a row at all',
    `- ${FILED.date} ${FILED.provider} ${FILED.slug} ${FILED.fingerprint}: ${FILED.title}`,
    '  - 2026-08-25 github a/b 00ff: indented, so not column-0'].join('\n');
  assert.deepEqual(parseFiledRows(text).map((r) => r.fingerprint), [FILED.fingerprint]);
});

test('filed: a row with an empty title is dropped rather than indexed', () => {
  const text = `- ${FILED.date} ${FILED.provider} ${FILED.slug} ${FILED.fingerprint}:   \n`;
  assert.deepEqual(parseFiledRows(text), []);
});

test('filed: a CRLF checkout indexes as its plain-LF twin', () => {
  const lf = appendFiledRow('', FILED);
  assert.deepEqual(parseFiledRows(lf.replace(/\n/g, '\r\n')), parseFiledRows(lf));
});

test('filed: the parser is total over junk', () => {
  for (const junk of ['', '\n\n', '# Filed\n']) assert.deepEqual(parseFiledRows(junk), []);
});

test('filed: an unconfirmed row reads back as ONE row, title-only, state readable', () => {
  const text = appendFiledRow('', { ...FILED, unconfirmed: true });
  assert.match(text, / unconfirmed: /);
  assert.deepEqual(parseFiledRows(text), [{
    text: FILED.title, source: 'FILED.md', date: FILED.date,
    provider: FILED.provider, slug: FILED.slug, fingerprint: FILED.fingerprint,
    unconfirmed: true,
  }]);
});

test('filed: a confirmed row is byte-identical to what it was before the marker', () => {
  const base = appendFiledRow('', FILED);
  assert.equal(appendFiledRow('', { ...FILED, unconfirmed: false }), base);
  assert.equal(appendFiledRow('', { ...FILED, unconfirmed: undefined }), base);
  assert.ok(!base.includes('unconfirmed:'), base);
  assert.equal(parseFiledRows(base)[0].unconfirmed, undefined);
});

test('filed: a title that itself begins with the word is not misread as a marker', () => {
  for (const title of ['unconfirmed and then some', 'unconfirmed: really', 'unconfirmed']) {
    const rows = parseFiledRows(appendFiledRow('', { ...FILED, title }));
    assert.equal(rows.length, 1, title);
    assert.equal(rows[0].text, title);
    assert.equal(rows[0].unconfirmed, undefined, title);
  }
});

test('filed: a hand-written unconfirmed row parses on the stated grammar line', () => {
  const text = `- 2026-09-03 github acme/widget 0123456789abcdef unconfirmed: [cadence 0123456789abcdef] a claim\n`;
  assert.deepEqual(parseFiledRows(text), [{
    text: '[cadence 0123456789abcdef] a claim', source: 'FILED.md', date: '2026-09-03',
    provider: 'github', slug: 'acme/widget', fingerprint: '0123456789abcdef',
    unconfirmed: true,
  }]);
});

test('declined: a row written by the appender reads back through the parser', () => {
  const text = appendDeclinedRow('', FILED);
  assert.deepEqual(parseDeclinedRows(text), [{
    text: FILED.title, source: 'DECLINED.md', date: FILED.date,
    provider: FILED.provider, slug: FILED.slug, fingerprint: FILED.fingerprint,
  }]);
});

test('declined: an empty file is created with the DECLINED preamble, not the FILED one', () => {
  const text = appendDeclinedRow('', FILED);
  assert.ok(text.startsWith('# Declined: findings this repository said no to'));
  assert.ok(!text.includes('# Filed:'));
  assert.ok(text.includes('NOT part of the recall corpus'));
});

test('declined: a row whose fields break the grammar returns the text unchanged', () => {
  const before = appendDeclinedRow('', FILED);
  for (const bad of [{ ...FILED, fingerprint: 'NOT HEX' }, { ...FILED, slug: 'has a space' },
    { ...FILED, date: 'yesterday' }, { ...FILED, provider: 'GitHub' }]) {
    assert.equal(appendDeclinedRow(before, bad), before);
  }
});

test('declined: an existing file is byte-preserved and the row lands at the end', () => {
  const one = appendDeclinedRow('', FILED);
  const two = appendDeclinedRow(one, { ...FILED, fingerprint: 'fedcba9876543210' });
  assert.ok(two.startsWith(one));
  assert.deepEqual(parseDeclinedRows(two).map((r) => r.fingerprint),
    [FILED.fingerprint, 'fedcba9876543210']);
});

test('declined: a line that is not a row is skipped, so a human note mints nothing', () => {
  const text = `${appendDeclinedRow('', FILED)}\nsome note somebody left\n- not a row either\n`;
  assert.deepEqual(parseDeclinedRows(text).map((r) => r.fingerprint), [FILED.fingerprint]);
});

test('declined: the parser is total over junk', () => {
  for (const junk of ['', '\n\n', '# Declined\n']) assert.deepEqual(parseDeclinedRows(junk), []);
});

test('filed: the preamble no longer sends a reader to the forge for a decline', () => {
  const text = appendFiledRow('', FILED);
  assert.ok(!text.includes('decline label'));
  assert.ok(text.includes('DECLINED.md'));
});

test('parseCaptureSnippets: a fenced `## ` line inside `## Todos` does not drop the todo after it', () => {
  const text = [
    '# Capture', '', '## Todos', '', '- first todo', '',
    '```text', '## build output', '```', '',
    '- second todo', '', '## Seeds', '', '- a seed', '',
  ].join('\n');
  assert.deepEqual(parseCaptureSnippets(text),
    [{ text: 'first todo' }, { text: 'second todo' }, { text: 'a seed' }]);
});

test('the RECORD and CAPTURE snippet readers give a CRLF checkout the same snippets as its LF twin', () => {
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  const record = '# Task: a-slug\n\n## What shipped\n\n- first thing\n- second thing\n\n## Commits\n';
  const captureText = '# Capture\n\n## Todos\n\n- [ ] (phase 3) a todo\n\n## Seeds\n\n- a seed\n\n## Notes\n\n- a note\n';
  for (const [read, text, expected] of [
    [parseTaskRecordSnippets, record, ['first thing', 'second thing']],
    [parseCaptureSnippets, captureText,
      [{ text: 'a todo', phase: 3 }, { text: 'a seed' }, { text: 'a note' }]],
  ]) {
    assert.deepEqual(read(text), expected, `${read.name} on LF`);
    assert.deepEqual(read(crlf(text)), expected, `${read.name} on CRLF`);
  }
});

test('phaseCriteriaItems: a fenced `# ` line inside the criteria list does not end the block', () => {
  const text = [
    '# Roadmap', '', '## Phase Details', '', '### Phase 1: A', '**Goal:** a',
    '**Success Criteria:**', '', '1. first', '2. second', '```sh', '# a comment', '```', '3. third', '',
    '### Phase 2: B', '**Goal:** b', '**Success Criteria:**', '1. only one', '',
  ].join('\n');
  assert.deepEqual(phaseCriteriaItems(text, 1), ['first', 'second', 'third']);
  assert.deepEqual(phaseCriteriaItems(text, 2), ['only one']);
});

test('planTaskTitles: a fenced `### Task 9:` example inside a task is not counted', () => {
  const plan = [
    '## Tasks', '', '### Task 1: Real one', '', 'Write it like this:', '', '```md', '### Task 9: example', '```', '',
    '### Task 2: Real two', '', '- **Verify:** ok', '',
  ].join('\n');
  assert.deepEqual(planTaskTitles(plan), ['Real one', 'Real two']);
});
