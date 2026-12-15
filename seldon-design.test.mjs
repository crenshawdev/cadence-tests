// Zero-dep tests for the Seldon design parser: one valid design maps right, and each edit to it names its exact issue.
// Run: node --test tests/seldon-design.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDesign, briefTitle } from '../cadence-core/bin/lib/seldon-design.mjs';

const BRIEF_NAMES = ['Problem', 'Solution', 'Who it serves', "What's different", 'Success criteria', 'Scope', 'What it refuses', 'Vision'];
const PRD_NAMES = ['Requirements', 'Non-functional requirements', 'User journeys', 'Non-goals', 'MVP scope'];

const BRIEF = `# Tidy\n\n${BRIEF_NAMES.map((n) => `## ${n}\n${n} text\n`).join('\n')}`;
const PRD = `# PRD\n\n## Requirements\n### Access\n- **AUTH-01**: Sign in\n- **AUTH-02**: Sign out\n\n## Non-functional requirements\n- **PERF-01**: Fast\n\n`
  + PRD_NAMES.slice(2).map((n) => `## ${n}\n${n} text\n`).join('\n');
const SPINE = `## S-01: Use SQLite\nKind: tech\n> why not files\n(notes/a.md)\nOne file store.\nNo server.\n\n## S-02: Plain CLI\nKind: shape\nA CLI only.\n`;
const EPICS = `## E-01: Sign in\n**Outcome:** Users sign in.\n**Boundaries:** No SSO.\n**Done when:**\n- Login works\n  with a password\n- Logout works\n**Depends on:** None\n**Requirements:** AUTH-01, AUTH-02\n**Spine decisions:** S-01\n\n`
  + `## E-02: Speed\n**Outcome:** Fast.\n**Boundaries:** None.\n**Done when:**\n- Under 100ms\n**Depends on:** E-01\n**Requirements:** PERF-01\n**Spine decisions:** None\n`;
const BASE = { 'brief.md': BRIEF, 'prd.md': PRD, 'spine.md': SPINE, 'epics.md': EPICS };

// an edit that matches nothing would test nothing, so it throws
function edited(file, from, to) {
  const text = BASE[file];
  assert.ok(text.includes(from), `edit target missing from ${file}: ${JSON.stringify(from)}`);
  return { ...BASE, [file]: text.replace(from, to) };
}

test('a valid design parses with no issues and maps right', () => {
  const r = readDesign(BASE, 3);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.lost, []);
  assert.equal(r.design.title, 'Tidy');
  assert.deepEqual(r.design.brief, Object.fromEntries(BRIEF_NAMES.map((n) => [n, `${n} text`])));
  assert.deepEqual(r.design.requirements, [
    { id: 'AUTH-01', category: 'Access', text: 'Sign in' },
    { id: 'AUTH-02', category: 'Access', text: 'Sign out' },
    { id: 'PERF-01', category: 'Non-functional', text: 'Fast' },
  ]);
  assert.deepEqual(r.design.uncovered, []);
  assert.deepEqual([...r.decisions.keys()], ['S-01', 'S-02']);
  assert.deepEqual(r.decisions.get('S-01'), { id: 'S-01', title: 'Use SQLite', kind: 'tech', text: 'One file store. No server.' });
  const [a, b] = r.design.phases;
  assert.deepEqual(a, {
    epic: 'E-01', number: 3, name: 'Sign in', description: 'Users sign in.',
    goal: `Users sign in. No SSO. It's epic E-01 of the Seldon design "Tidy".`,
    success_criteria: ['Login works with a password', 'Logout works'], depends_on: 'Nothing',
    requirements: ['AUTH-01', 'AUTH-02'], boundaries: 'No SSO.', builds_on: [],
    spine_decisions: [r.decisions.get('S-01')],
  });
  assert.notEqual(a.spine_decisions[0], r.decisions.get('S-01'));
  assert.equal(b.number, 4);
  assert.equal(b.depends_on, 'Phase 3');
  assert.deepEqual(b.builds_on, ['E-01']);
  assert.deepEqual(b.spine_decisions, []);
});

test('briefTitle reads the first non-blank line only', () => {
  assert.equal(briefTitle('\n\n#  Name  \nbody'), 'Name');
  assert.equal(briefTitle('Name\n# Later'), '');
  assert.equal(briefTitle('  \n'), '');
});

const brief = (s) => ({ file: 'brief.md', section: s });
const prd = (s, id) => ({ file: 'prd.md', ...(id ? { id } : {}), section: s });
const epic = (id, k, v, problem) => ({ file: 'epics.md', ...(id ? { id } : {}), [k]: v, problem });
const bulletForm = (line) => `${JSON.stringify(line)} is not a "- **CAT-01**: text" requirement`;

const CASES = [
  ['brief: no title', 'brief.md', '# Tidy\n', 'Tidy\n', [{ ...brief('title'), problem: 'the first non-blank line is not a "# " title' }]],
  ['brief: unknown section', 'brief.md', '## Vision', '## Dreams', [
    { ...brief('Dreams'), problem: 'not a section brief.md has' }, { ...brief('Vision'), problem: 'missing section' }]],
  ['brief: repeated section', 'brief.md', '## Scope\nScope text\n', '## Scope\nScope text\n\n## Scope\nagain\n',
    [{ ...brief('Scope'), problem: 'section appears more than once' }]],
  ['brief: missing section', 'brief.md', '## Problem\nProblem text\n', '', [{ ...brief('Problem'), problem: 'missing section' }]],
  ['brief: empty section', 'brief.md', 'Vision text', '\n  \n', [{ ...brief('Vision'), problem: 'empty section' }]],
  ['brief: only the tag is empty', 'brief.md', 'Vision text', '[ASSUMPTION] [ASSUMPTION]', [{ ...brief('Vision'), problem: 'empty section' }]],
  ['prd: unknown section', 'prd.md', '## Non-goals', '## Goals', [
    { ...prd('Goals'), problem: 'not a section prd.md has' }, { ...prd('Non-goals'), problem: 'missing section' }]],
  ['prd: repeated section', 'prd.md', '## MVP scope', '## User journeys\nx\n\n## MVP scope',
    [{ ...prd('User journeys'), problem: 'section appears more than once' }]],
  ['prd: missing requirements section', 'prd.md', '## Requirements\n### Access\n- **AUTH-01**: Sign in\n- **AUTH-02**: Sign out\n\n', '', [
    { ...prd('Requirements'), problem: 'missing section' },
    { ...epic('E-01', 'field', 'Requirements', '"AUTH-01" is not a requirement prd.md declares') },
    { ...epic('E-01', 'field', 'Requirements', '"AUTH-02" is not a requirement prd.md declares') }]],
  ['prd: empty requirements section', 'prd.md', '### Access\n- **AUTH-01**: Sign in\n- **AUTH-02**: Sign out\n', '[ASSUMPTION]\n', [
    { ...prd('Requirements'), problem: 'empty section' },
    { ...epic('E-01', 'field', 'Requirements', '"AUTH-01" is not a requirement prd.md declares') },
    { ...epic('E-01', 'field', 'Requirements', '"AUTH-02" is not a requirement prd.md declares') }]],
  ['prd: repeated requirement id', 'prd.md', '- **AUTH-02**: Sign out', '- **AUTH-01**: Again',
    [{ ...prd('Requirements', 'AUTH-01'), problem: 'ID appears more than once' },
      epic('E-01', 'field', 'Requirements', '"AUTH-02" is not a requirement prd.md declares')]],
  ['prd: malformed line', 'prd.md', '- **AUTH-02**: Sign out', '- AUTH-02 Sign out',
    [{ ...prd('Requirements'), problem: bulletForm('- AUTH-02 Sign out') }, { ...epic('E-01', 'field', 'Requirements', '"AUTH-02" is not a requirement prd.md declares') }]],
  ['prd: bad id in bullet', 'prd.md', '- **AUTH-02**: Sign out', '- **auth**: Sign out',
    [{ ...prd('Requirements'), problem: bulletForm('- **auth**: Sign out') }, { ...epic('E-01', 'field', 'Requirements', '"AUTH-02" is not a requirement prd.md declares') }]],
  ['prd: bullet with no text', 'prd.md', '- **AUTH-02**: Sign out', '- **AUTH-02**:  ',
    [{ ...prd('Requirements', 'AUTH-02'), problem: bulletForm('- **AUTH-02**:  ') }]],
  ['prd: bullet before any category', 'prd.md', '### Access\n', '',
    [{ ...prd('Requirements', 'AUTH-01'), problem: '"- **AUTH-01**: Sign in" comes before the first ### category' },
      { ...prd('Requirements', 'AUTH-02'), problem: '"- **AUTH-02**: Sign out" comes before the first ### category' }]],
  ['spine: repeated id', 'spine.md', '## S-02: Plain CLI', '## S-01: Plain CLI',
    [{ file: 'spine.md', id: 'S-01', section: 'heading', problem: 'ID appears more than once' }]],
  ['spine: bad id', 'spine.md', '## S-02: Plain CLI', '## S2: Plain CLI',
    [{ file: 'spine.md', section: 'heading', problem: '"## S2: Plain CLI" is not a "## S-01: decision" heading' }]],
  ['spine: no title', 'spine.md', '## S-02: Plain CLI', '## S-02:',
    [{ file: 'spine.md', id: 'S-02', section: 'heading', problem: '"## S-02:" is not a "## S-01: decision" heading' }]],
  ['spine: empty decision', 'spine.md', 'A CLI only.', '> only a quote\n(src)\n[ASSUMPTION]',
    [{ file: 'spine.md', id: 'S-02', section: 'decision', problem: 'empty section' }]],
  ['spine: no Kind line', 'spine.md', 'Kind: shape\n', '',
    [{ file: 'spine.md', id: 'S-02', section: 'Kind', problem: 'missing line' }]],
  ['epics: repeated id', 'epics.md', '## E-02: Speed', '## E-01: Speed',
    [{ file: 'epics.md', id: 'E-01', section: 'heading', problem: 'ID appears more than once' }]],
  ['epics: bad heading', 'epics.md', '## E-02: Speed', '## Speed',
    [{ file: 'epics.md', section: 'heading', problem: '"## Speed" is not a "## E-01: name" heading' }]],
  ['epics: no name', 'epics.md', '## E-02: Speed', '## E-02:',
    [{ file: 'epics.md', id: 'E-02', section: 'heading', problem: '"## E-02:" is not a "## E-01: name" heading' }]],
  ['epics: repeated field', 'epics.md', '**Boundaries:** None.', '**Boundaries:** None.\n**Boundaries:** twice',
    [epic('E-02', 'field', 'Boundaries', 'field appears more than once')]],
  ['epics: missing field', 'epics.md', '**Outcome:** Fast.\n', '', [epic('E-02', 'field', 'Outcome', 'missing field')]],
  ['epics: empty field', 'epics.md', '**Boundaries:** None.', '**Boundaries:** [ASSUMPTION]',
    [epic('E-02', 'field', 'Boundaries', 'empty field')]],
  ['epics: unknown requirement', 'epics.md', '**Requirements:** PERF-01', '**Requirements:** PERF-01, PERF-09',
    [epic('E-02', 'field', 'Requirements', '"PERF-09" is not a requirement prd.md declares')]],
  ['epics: unknown decision', 'epics.md', '**Spine decisions:** S-01', '**Spine decisions:** S-01, S-09',
    [epic('E-01', 'field', 'Spine decisions', '"S-09" is not a decision spine.md declares')]],
  ['epics: malformed requirement id', 'epics.md', '**Requirements:** PERF-01', '**Requirements:** perf',
    [epic('E-02', 'field', 'Requirements', '"perf" is not a requirement ID')]],
  ['epics: malformed spine id', 'epics.md', '**Spine decisions:** S-01', '**Spine decisions:** S1',
    [epic('E-01', 'field', 'Spine decisions', '"S1" is not a spine ID')]],
  ['epics: malformed epic id in depends', 'epics.md', '**Depends on:** E-01', '**Depends on:** first',
    [epic('E-02', 'field', 'Depends on', '"first" is not an epic ID')]],
  ['epics: depends on a later epic', 'epics.md', '**Depends on:** None', '**Depends on:** E-02',
    [epic('E-01', 'field', 'Depends on', '"E-02" is not an epic earlier in the file')]],
  ['epics: depends on itself', 'epics.md', '**Depends on:** E-01', '**Depends on:** E-02',
    [epic('E-02', 'field', 'Depends on', '"E-02" is not an epic earlier in the file')]],
  ['epics: depends on an unknown epic', 'epics.md', '**Depends on:** E-01', '**Depends on:** E-07',
    [epic('E-02', 'field', 'Depends on', '"E-07" is not an epic earlier in the file')]],
  ['epics: none', 'epics.md', EPICS, '', [{ file: 'epics.md', section: 'epics', problem: 'no epic, so a handoff writes no phase' }]],
];

for (const [name, file, from, to, issues] of CASES) {
  test(`edit: ${name}`, () => {
    assert.deepEqual(readDesign(edited(file, from, to)).issues, issues);
  });
}

test('edit: a repeated spine id drops the second decision and an epic naming only it stays valid', () => {
  const r = readDesign(edited('spine.md', '## S-02: Plain CLI', '## S-01: Plain CLI'));
  assert.deepEqual([...r.decisions.keys()], ['S-01']);
  assert.equal(r.decisions.get('S-01').title, 'Use SQLite');
});

test('a spine decision without a Kind line is declared but never reaches a phase', () => {
  const r = readDesign(edited('spine.md', 'Kind: tech\n', ''));
  assert.deepEqual(r.design.phases[0].spine_decisions, []);
  assert.equal(r.decisions.has('S-01'), false);
});

test('spine: quote and source lines drop out of the text, a parenthesis line after a source line stays', () => {
  const text = '## S-01: D\nKind: k\n> quoted\n(a/b.md)\n(not a source)\nkept\n>\n(b.md)\n  > spaced quote\nend\n';
  const r = readDesign({ ...BASE, 'spine.md': text });
  assert.equal(r.decisions.get('S-01').text, '(not a source) kept end');
  assert.equal(r.decisions.get('S-01').kind, 'k');
});

test('spine: a source line with no quote above it stays in the text', () => {
  const r = readDesign({ ...BASE, 'spine.md': '## S-01: D\nKind: k\n(src.md)\nbody\n' });
  assert.equal(r.decisions.get('S-01').text, '(src.md) body');
});

test('epics: done-when lines no item holds are lost, with the epic', () => {
  const epics = EPICS.replace('**Done when:**\n- Login works\n  with a password\n- Logout works\n',
    '**Done when:** on the label\n- Login works\n  with a password\nstray after\n  indented stray\n[ASSUMPTION]\n- Logout works\n');
  const r = readDesign({ ...BASE, 'epics.md': epics });
  assert.deepEqual(r.lost, [{ epic: 'E-01', line: 'on the label' }, { epic: 'E-01', line: 'stray after' }]);
  assert.deepEqual(r.design.phases[0].success_criteria, ['Login works with a password indented stray', 'Logout works']);
});

test('epics: indented text under no item is lost, and the first item still parses', () => {
  const epics = EPICS.replace('**Done when:**\n- Under 100ms\n', '**Done when:**\n  indented first\n- Under 100ms\n');
  const r = readDesign({ ...BASE, 'epics.md': epics });
  assert.deepEqual(r.lost, [{ epic: 'E-02', line: 'indented first' }]);
  assert.deepEqual(r.design.phases[1].success_criteria, ['Under 100ms']);
});

test('epics: a requirement no epic names comes back uncovered', () => {
  const r = readDesign(edited('epics.md', '**Requirements:** AUTH-01, AUTH-02', '**Requirements:** AUTH-01'));
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.design.uncovered, ['AUTH-02']);
});

test('epics: a section holding an issue still numbers by position', () => {
  const r = readDesign(edited('epics.md', '## E-01: Sign in', '## Bad\n\n## E-01: Sign in'));
  assert.deepEqual(r.design.phases.map((p) => [p.epic, p.number]), [['E-01', 2], ['E-02', 3]]);
});

test('a null document is skipped and checks against it are dropped', () => {
  const noBrief = readDesign({ ...BASE, 'brief.md': null });
  assert.deepEqual(noBrief.issues, []);
  assert.equal(noBrief.design.title, '');
  assert.deepEqual(noBrief.design.brief, {});
  assert.match(noBrief.design.phases[0].goal, /of the Seldon design ""\.$/);

  const noPrd = readDesign({ ...BASE, 'prd.md': null });
  assert.deepEqual(noPrd.issues, []);
  assert.deepEqual(noPrd.design.requirements, []);
  assert.deepEqual(noPrd.design.uncovered, []);
  assert.deepEqual(noPrd.design.phases[0].requirements, ['AUTH-01', 'AUTH-02']);

  const noSpine = readDesign({ ...BASE, 'spine.md': null });
  assert.deepEqual(noSpine.issues, []);
  assert.equal(noSpine.decisions.size, 0);
  assert.deepEqual(noSpine.design.phases[0].spine_decisions, []);

  const noEpics = readDesign({ ...BASE, 'epics.md': null });
  assert.deepEqual(noEpics.issues, []);
  assert.deepEqual(noEpics.design.phases, []);
  assert.deepEqual(noEpics.design.uncovered, ['AUTH-01', 'AUTH-02', 'PERF-01']);
});

test('epics: an epic missing its text fields still becomes a phase with empty values', () => {
  const epics = '## E-01: Bare\n**Depends on:** None\n**Spine decisions:** None\n';
  const r = readDesign({ ...BASE, 'epics.md': epics });
  assert.deepEqual(r.issues, ['Outcome', 'Boundaries', 'Done when', 'Requirements'].map((f) => epic('E-01', 'field', f, 'missing field')));
  assert.deepEqual(r.lost, []);
  assert.deepEqual(r.design.phases, [{
    epic: 'E-01', number: 1, name: 'Bare', description: '', goal: `It's epic E-01 of the Seldon design "Tidy".`,
    success_criteria: [], depends_on: 'Nothing', requirements: [], boundaries: '', builds_on: [], spine_decisions: [],
  }]);
});
