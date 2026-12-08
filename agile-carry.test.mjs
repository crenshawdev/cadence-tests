// Zero-dep tests for what a switch carries out of the old path's files: the captures, the open requirements, the highest numbers, and the files they render to.
// Run: node --test tests/agile-carry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIGHEST_HEADING, hasHighest, highestIds, openRequirements, projectText, readCarry, readHighest, renderRequirements } from '../cadence-core/bin/lib/agile-carry.mjs';
import { ACTIVE_BULLET, isRequirementId } from '../cadence-core/bin/lib/planning-files.mjs';
import { fenceScanner } from '../cadence-core/bin/lib/text-util.mjs';

/** The line rule agile-release.mjs's declaredIds counts open requirements by. */
function declared(text) {
  const fenced = fenceScanner();
  const ids = [];
  for (const line of text.split('\n')) {
    if (fenced(line)) continue;
    const id = ACTIVE_BULLET.exec(line)?.[1].trim();
    if (id !== undefined && isRequirementId(id)) ids.push(id);
  }
  return ids;
}

const REQUIREMENTS = [
  '# Requirements: Toolshed', '', '## Active', '',
  '- [ ] **XX-01**: first still open', '- [x] **XX-02**: shipped', '',
  '```', '- [ ] **XX-03**: inside a fence', '```', '',
  '## v2 Requirements', '', '- **XX-04**: never built', '',
  '## Traceability', '', '| ID | Phase |', '|---|---|', '| XX-07 | 3 |', '',
].join('\n');

test('open captures come back in file order, with no closed one, no None., no phase tag and no date', () => {
  const capture = [
    '# Capture', '',
    '## Notes', '- 2026-11-02 a dated note', '- [x] [closed] nothing', '',
    '## Todos', '- [ ] first todo', '- [x] closed todo', '- None.', '',
    '## Seeds', '- (phase 3) a seed', '',
  ].join('\n');
  const names = readCarry({ 'CAPTURE.md': capture }).captures;
  assert.deepEqual(names, ['a dated note', 'first todo', 'a seed']);
});

test('the open requirements are the unchecked ones and the v2 ones, and the highest number counts every ID the file holds', () => {
  const got = readCarry({ 'REQUIREMENTS.md': REQUIREMENTS });
  assert.deepEqual(got.open, [{ id: 'XX-01', text: 'first still open' }, { id: 'XX-04', text: 'never built' }]);
  assert.deepEqual(got.highest, ['XX-07']);
});

test('one number is one number however it is padded, and #41 is its own prefix', () => {
  assert.deepEqual(readCarry({ 'REQUIREMENTS.md': 'XX-5 and XX-05\n' }).highest.length, 1);
  assert.deepEqual(highestIds(['XX-5', 'XX-05']).map((id) => Number(id.slice(3))), [5]);
  assert.deepEqual(readCarry({ 'REQUIREMENTS.md': 'see #7 and #41\nXX-2\n' }).highest, ['#41', 'XX-2']);
  // a number past what can be counted on is no highest
  assert.deepEqual(highestIds([`XX-${'9'.repeat(40)}`, 'XX-3']), ['XX-3']);
});

test('the rendered requirements file declares exactly the open IDs, and reads back exactly the highest', () => {
  const { open, highest, requirements } = readCarry({ 'REQUIREMENTS.md': `${REQUIREMENTS}\nAlso YY-12 and #9\n` });
  assert.deepEqual(declared(requirements), open.map((r) => r.id));
  assert.deepEqual(readHighest(requirements), highest);
  assert.deepEqual(highest, ['XX-07', 'YY-12', '#9']);
  assert.equal(hasHighest(requirements), true);
});

test('a text without the heading reads back no highest IDs and says it has none', () => {
  const bare = '# Requirements\n\n- **XX-01**: one\n- XX-09\n';
  assert.deepEqual(readHighest(bare), []);
  assert.equal(hasHighest(bare), false);
});

test('nothing open and no ID still renders the heading, and the library tells that text from one without it', () => {
  const text = renderRequirements([], []);
  assert.ok(text.includes(`${HIGHEST_HEADING}\n`));
  assert.equal(hasHighest(text), true);
  assert.deepEqual(readHighest(text), []);
  assert.deepEqual(declared(text), []);
  assert.equal(hasHighest('# Requirements\n'), false);
  assert.deepEqual(openRequirements(''), []);
});

test('a PROJECT.md section that opens a fence is carried with it closed, and a section the file lacks is absent', () => {
  const project = [
    '# Toolshed', '', '## What This Is', 'A shed for tools.', '',
    '## Constraints', '```sh', 'npm test', '', '## Key Decisions', 'hidden by the fence', '',
  ].join('\n');
  const text = projectText(project);
  assert.match(text, /### What This Is\n\nA shed for tools\./);
  // the fence runs to the end of the file, so what it swallowed is the Constraints body and the closing fence is ours
  assert.match(text, /### Constraints\n\n```sh\nnpm test\n\n## Key Decisions\nhidden by the fence\n```\n$/);
  assert.doesNotMatch(text, /Core Value|Out of Scope|### Key Decisions/);
  assert.equal(projectText('# Toolshed\n'), null);
});

test('the two ledgers come back as they are, and an empty or missing one carries nothing', () => {
  const got = readCarry({ 'records/DECLINED.md': '# Declined\n\n- a\n', 'records/FILED.md': '\n\n' });
  assert.equal(got.declined, '# Declined\n\n- a\n');
  assert.equal(got.filed, null);
  assert.equal(readCarry({}).declined, null);
});

test('indented lines under an open requirement are part of it, and one under a closed bullet is not carried', () => {
  const text = [
    '## Active', '',
    '- [ ] **XX-01**: sign in', '    only after a second factor', '  and never by link',
    '- [x] **XX-02**: shipped', '    its own note', '',
    '- [ ] **XX-03**: plain', '',
  ].join('\n');
  assert.deepEqual(openRequirements(text), [
    { id: 'XX-01', text: 'sign in only after a second factor and never by link' },
    { id: 'XX-03', text: 'plain' },
  ]);
});

test('the highest-numbers heading inside a code fence is not the sign, and its list is not read', () => {
  const text = `# Requirements\n\n\`\`\`\n${HIGHEST_HEADING}\n\n- XX-09\n\`\`\`\n`;
  assert.equal(hasHighest(text), false);
  assert.deepEqual(readHighest(text), []);
});
