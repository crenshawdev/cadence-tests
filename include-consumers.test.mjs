// Zero-dep tests for lib/include-consumers.mjs - the include-consumer rule as a
// pure function. Run:
//   node --test tests/include-consumers.test.mjs
// Only node: builtins, per the repo's zero-dep ethos.
//
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { includeConsumerIssues, WAIVED, CODES } from '../cadence-core/bin/lib/include-consumers.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const REPO = join(HERE, '..', '..');

/** An empty temp root, gone when the test that made it ends. */
function emptyRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'cad-includes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Copy a real shipped file into a fixture root at the SAME root-relative path,
 * optionally transforming its text on the way in.
 * @param {string} root @param {string} rel @param {(t: string) => string} [edit]
 */
function copyReal(root, rel, edit = (t) => t) {
  const dst = join(root, ...rel.split('/'));
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(join(REPO, ...rel.split('/')), dst);
  const text = readFileSync(dst, 'utf8');
  const edited = edit(text);
  if (edited !== text) writeFileSync(dst, edited);
  return edited;
}

/** Write a file at a root-relative path, creating its parents. */
function put(root, rel, text) {
  const dst = join(root, ...rel.split('/'));
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, text);
}

/** A minimal user-invocable SKILL.md with the given body. */
const skillFile = (name, body) =>
  `---\nname: ${name}\ndescription: "fixture"\nallowed-tools:\n  - Read\n---\n\n${body}\n`;

/** The `@`-include line for a core-relative path. */
const includeLine = (rel) => `@\${CLAUDE_PLUGIN_ROOT}/${rel}`;

const TASK_SKILL = 'skills/cad-fixture-task/SKILL.md';
const TASK_WF = 'cadence-core/workflows/fixture-task.md';
const DESIGN_INCLUDE = 'cadence-core/references/design.md';

const ONE_ROW = Object.freeze([
  Object.freeze({ skill: 'cad-fixture-task', surface: 'references/design.md' }),
]);

function taskRoot(t, { withInclude = true } = {}) {
  const root = emptyRoot(t);
  const includes = [TASK_WF, ...(withInclude ? [DESIGN_INCLUDE] : [])].map(includeLine).join('\n');
  put(root, TASK_SKILL, skillFile('cad-fixture-task', `<execution_context>\n${includes}\n</execution_context>`));
  put(root, TASK_WF, '# Fixture workflow\n\nSteps.\n');
  return root;
}

test('AC5: adding an unnamed reference to a skill reports exactly one unnamed include', (t) => {
  const root = taskRoot(t);
  assert.ok(readFileSync(join(root, ...TASK_SKILL.split('/')), 'utf8')
    .includes(includeLine(DESIGN_INCLUDE)), 'fixture must carry the include line');
  const issues = includeConsumerIssues(root, []);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.neverNamed]);
  assert.equal(issues[0].file, TASK_SKILL);
  assert.match(issues[0].detail, /cadence-core\/references\/design\.md/);
});

test('AC5: the same bytes report nothing under a one-row WAIVED', (t) => {
  assert.deepEqual(includeConsumerIssues(taskRoot(t), ONE_ROW), []);
  assert.deepEqual(includeConsumerIssues(taskRoot(t)).map((i) => i.kind),
    [CODES.neverNamed]);
});

test('AC5: a skill passes under both when its objective names the include', (t) => {
  const root = emptyRoot(t);
  put(root, 'skills/cad-fixture-help/SKILL.md', skillFile('cad-fixture-help',
    `<objective>\nShow references/LIST.md.\n</objective>\n\n<execution_context>\n${includeLine('cadence-core/references/LIST.md')}\n</execution_context>`));
  put(root, 'cadence-core/references/LIST.md', '# List\n');
  assert.deepEqual(includeConsumerIssues(root, []), []);
  assert.deepEqual(includeConsumerIssues(root), []);
});

// --- AC6 and the exclusions that make the check non-vacuous ------------------

test('AC6: an include named ONLY by its own `@`-include line still reports', (t) => {
  // `CITE_RE` in lib/resident-weight.mjs matches the include LINE and yields
  // `references/x.md` from it. Leaving those lines in the scan text would make
  // every include name itself and the check ok:true forever (D-10).
  const root = emptyRoot(t);
  put(root, 'skills/cad-fixture/SKILL.md',
    skillFile('cad-fixture', `<execution_context>\n${includeLine('cadence-core/references/x.md')}\n</execution_context>\n\n<process>\nDo the thing.\n</process>`));
  put(root, 'cadence-core/references/x.md', '# X\n\nSome prose.\n');
  const issues = includeConsumerIssues(root, []);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.neverNamed]);
  assert.equal(issues[0].file, 'skills/cad-fixture/SKILL.md');
  assert.match(issues[0].detail, /references\/x\.md/);
});

test('a self-citing INCLUDED file does not answer for the command that includes it', (t) => {
  // The root-relative exclusion, proved to actually MATCH rather than silently
  // never matching. This reference names its own path in its own
  // body; if the exclusion compared against a realpath or a dedupe key, this
  // fixture would pass and the check would be vacuous for every self-naming
  // reference (D-10, and `commandEagerSets`' JSDoc naming `surface` as the
  // root-relative field).
  const root = emptyRoot(t);
  put(root, 'skills/cad-fixture/SKILL.md',
    skillFile('cad-fixture', `<execution_context>\n${includeLine('cadence-core/references/self.md')}\n</execution_context>\n\n<process>\nDo the thing.\n</process>`));
  put(root, 'cadence-core/references/self.md', '# Self\n\nThis is `references/self.md`.\n');
  const issues = includeConsumerIssues(root, []);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.neverNamed]);
  assert.match(issues[0].detail, /references\/self\.md/);
});

test('a workflows/ include is exempt even when nothing names it anywhere', (t) => {
  // The workflow IS the command's process. Measured over the live tree,
  // `workflows/<name>.md` is named nowhere in its own command's eager text for
  // 15 of 16 commands, so an unexempted check lands red on 19 correct includes
  // (D-08).
  const root = emptyRoot(t);
  put(root, 'skills/cad-fixture/SKILL.md',
    skillFile('cad-fixture', `<execution_context>\n${includeLine('cadence-core/workflows/fixture.md')}\n</execution_context>`));
  put(root, 'cadence-core/workflows/fixture.md', '# Fixture workflow\n\nSteps.\n');
  assert.deepEqual(includeConsumerIssues(root, []), []);
});

test('naming is the <branch>/<file> path form, never the basename', (t) => {
  const root = emptyRoot(t);
  const body = (mention) => `<execution_context>\n${includeLine('cadence-core/references/PLAN.md')}\n</execution_context>\n\n<process>\n${mention}\n</process>`;
  put(root, 'skills/cad-fixture/SKILL.md',
    skillFile('cad-fixture', body('Write the plan into PLAN.md as you go.')));
  put(root, 'cadence-core/references/PLAN.md', '# PLAN\n');
  assert.deepEqual(includeConsumerIssues(root, []).map((i) => i.kind), [CODES.neverNamed]);

  // The path form satisfies it, in any of its three spellings.
  for (const named of [
    'Fill in references/PLAN.md.',
    'Fill in cadence-core/references/PLAN.md.',
    'Fill in ${CLAUDE_PLUGIN_ROOT}/cadence-core/references/PLAN.md.',
  ]) {
    put(root, 'skills/cad-fixture/SKILL.md', skillFile('cad-fixture', body(named)));
    assert.deepEqual(includeConsumerIssues(root, []), [], named);
  }
});

test('an included surface named by the command WORKFLOW satisfies the check', (t) => {
  const root = emptyRoot(t);
  put(root, 'skills/cad-fixture/SKILL.md',
    skillFile('cad-fixture', `<execution_context>\n${includeLine('cadence-core/workflows/fixture.md')}\n${includeLine('cadence-core/references/git-guard.md')}\n</execution_context>`));
  put(root, 'cadence-core/workflows/fixture.md',
    '# Fixture\n\nRun the guard per references/git-guard.md before committing.\n');
  put(root, 'cadence-core/references/git-guard.md', '# Guard\n');
  assert.deepEqual(includeConsumerIssues(root, []), []);
});

// A waiver applies only while the skill includes its surface.

test('WAIVED ships EMPTY, and is frozen', () => {
  assert.equal(WAIVED.length, 0);
  assert.ok(Object.isFrozen(WAIVED));
});

test('a waiver cannot outlive its `@`-include line', (t) => {
  const root = taskRoot(t, { withInclude: false });
  const issues = includeConsumerIssues(root, ONE_ROW);
  assert.deepEqual(issues.map((i) => i.kind), [CODES.staleWaiver]);
  assert.equal(issues[0].file, TASK_SKILL);
  assert.match(issues[0].detail, /references\/design\.md/);
});

test('a waiver row whose skill is absent from the root reports nothing', (t) => {
  const root = emptyRoot(t);
  put(root, 'skills/cad-fixture-help/SKILL.md', skillFile('cad-fixture-help', '<process>\nNothing.\n</process>'));
  assert.deepEqual(includeConsumerIssues(root, ONE_ROW), []);
});

test('an absent skills/ directory contributes nothing at all', (t) => {
  assert.deepEqual(includeConsumerIssues(emptyRoot(t)), []);
});
