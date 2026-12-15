// Check shared facts against the documents and commands that supply them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { scratch, writeSprint } from './planning.test.mjs';
import { join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { weighAll } from '../cadence-core/bin/lib/surface-weight.mjs';
import { DEFERRED_READS, regionLabels } from '../cadence-core/bin/lib/deferred-reads.mjs';
import { CATEGORIES, scanTree, interviewOptions } from '../cadence-core/bin/lib/surface-scan.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const REPO = join(HERE, '..', '..');
/** A repo file as text. */
const doc = (...parts) => readFileSync(join(REPO, ...parts), 'utf8');

/**
 * The row of a pipe table whose FIRST cell names `label`, as trimmed cells.
 * One named row, never the table's shape: self-verify.mjs:927's standing
 * decision is that this table has no stated grammar, so a check that asserted
 * column counts or ordering would go red on a reformat that changed no fact.
 */
function tableRow(text, label) {
  const line = text.split('\n').find((l) =>
    l.startsWith('|') && l.split('|')[1] !== undefined
    && l.split('|')[1].trim().replace(/`/g, '') === label);
  assert.ok(line, `no table row for ${label}`);
  return line.split('|').slice(1, -1).map((c) => c.trim());
}

/**
 * Count words the prose may spell a dimension total with. A table rather than
 * a regex over digits: these documents write the number in WORDS, and a lookup
 * that silently returns 0 for an unlisted word would turn a renamed count into
 * a passing check instead of a loud one.
 */
const WORD_TO_NUMBER = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10,
};

/** The number a count word stands for, asserting the word is one we know. */
function countWord(word, where) {
  const n = WORD_TO_NUMBER[String(word).toLowerCase()];
  assert.ok(n !== undefined, `${where}: unrecognised count word ${JSON.stringify(word)}`);
  return n;
}

// --- DFC-03: the plan checker's dimension count agrees with itself -----------

test('cad-plan-checker-contract states one dimension count in all three places', () => {
  // The defect: <dimensions> said "Check six dimensions" and listed six, while
  // <success_criteria> said "All five dimensions checked" - so a checker could
  // report success having skipped Proportionality, the dimension that bounds
  // plan size, and be within its own contract for doing it.
  const src = doc('skills', 'cad-plan-checker-contract', 'SKILL.md');

  const block = src.match(/<dimensions>([\s\S]*?)<\/dimensions>/);
  assert.ok(block, 'no <dimensions> block in the contract');

  const declared = block[1].match(/\bCheck\s+(\w+)\s+dimensions\b/);
  assert.ok(declared, '<dimensions> does not open with "Check <n> dimensions"');
  const declaredCount = countWord(declared[1], '<dimensions>');

  const criteria = src.match(/<success_criteria>([\s\S]*?)<\/success_criteria>/);
  assert.ok(criteria, 'no <success_criteria> block in the contract');
  const claimed = criteria[1].match(/\bAll\s+(\w+)\s+dimensions checked\b/);
  assert.ok(claimed, '<success_criteria> does not state "All <n> dimensions checked"');
  const claimedCount = countWord(claimed[1], '<success_criteria>');

  const enumerated = (block[1].match(/^\d+\. \*\*/gm) || []).length;

  assert.equal(declaredCount, enumerated,
    `<dimensions> says ${declaredCount} but enumerates ${enumerated}`);
  assert.equal(claimedCount, enumerated,
    `<success_criteria> says ${claimedCount} but <dimensions> enumerates ${enumerated}`);
});

// --- DFC-04: the risk_surface row admits the artifact /cad-task produces -----

test('risk_surface row: its shape (c) clause names no producer, and task.md still holds its rails', () => {
  const row = tableRow(doc('cadence-core', 'references', 'review-triggers.md'), 'risk_surface');

  const firedBy = row[1].split(',').map((s) => s.trim().replace(/`/g, ''));
  assert.deepEqual(firedBy, ['workflows/build-review.md', 'cad-debug', 'cad-task']);

  const payload = row[3];
  assert.match(payload, /\(c\)/, 'the row no longer offers shape (c)');
  assert.match(payload, /\(b\)/, 'the row no longer offers shape (b)');
  const shapeC = payload.split(/,\s*or\s*\(b\)/)[0];
  assert.doesNotMatch(shapeC, /checkpoint/i,
    'shape (c) is qualified by its producer again, so a /cad-task fire is a shape the row does not admit');

  const task = doc('cadence-core', 'workflows', 'task.md');
  assert.match(task, /\.planning\/tasks\/\{slug\}\/risk-task-\{slug\}\.diff/);
  assert.match(task, /never stage it/i);
  assert.match(task, /delete it once\s+the trigger returns/i);
});

// --- CST-02: the eight risk-surface categories, stated in three places -------

test('risk-surface categories: the schema enum, the detector and the detection list are one list', () => {
  // The third leg used to be route-table.json's hand-maintained
  // `risk_surface_categories`, which existed because route.mjs may not read
  // config.schema.json. That file is gone and the resolver reads the schema
  // enum directly, so the leg that is still a SEPARATE statement of this list is
  // lib/surface-scan.mjs's CATEGORIES - what `planning.mjs detect-surfaces` and
  // `risk-check` judge an answer against - and the reference names the same
  // tokens beside the prose category each one stands for. Three statements of
  // one list, and nothing but this check keeps them one list.
  const spec = JSON.parse(doc('cadence-core', 'config.schema.json'))
    .keys['review.triggers.risk_surface.surfaces'];
  assert.ok(spec, 'config.schema.json defines no review.triggers.risk_surface.surfaces');

  const after = doc('cadence-core', 'references', 'risk-surface.md')
    .split('## risk_surface detection')[1];
  assert.ok(after, 'risk-surface.md has no risk_surface detection section');
  const prose = [...after.split(/\n## /)[0].matchAll(/^- `([a-z_]+)` - /gm)].map((m) => m[1]);

  assert.deepEqual([...CATEGORIES], spec.values,
    `lib/surface-scan.mjs states [${[...CATEGORIES]}], config.schema.json states [${spec.values}]`);
  assert.deepEqual(prose, spec.values,
    `risk-surface.md's detection list states [${prose}], config.schema.json states [${spec.values}]`);

  // D-12: no default ARRAY. A default of all eight would make "the user chose
  // everything" indistinguishable from "nobody has answered", and the
  // unanswered state is the one the first fire's ask exists to detect.
  assert.equal(spec.default, null,
    'the key has a default array again, so the unanswered state is undetectable');
});

test('plan authority: Action never invents, Verify decides, in all five documents', () => {
  // The defect this pins. templates/PLAN.md and the planner contract both used
  // to require Action to carry "identifiers, signatures" for code that did not
  // exist yet. The planner cannot know those, so every guess reached the
  // executor as an instruction reality then contradicted: one archived report
  // carries 36 deviations, among them a field named `warnings` that is really
  // `warning_count` and a `run()` helper the plan routed through that is not
  // reachable. The executor contract then sorted those departures by how
  // ARCHITECTURAL they looked, which let an invented parsing pass through as
  // "trivial". Authority moved to Verify; these five documents must say so
  // together, because a planner reading one and an executor reading another is
  // exactly how the old split survived three releases.
  const template = doc('cadence-core', 'templates', 'PLAN.md');
  const planner = doc('skills', 'cad-planner-contract', 'SKILL.md');
  const executor = doc('skills', 'cad-executor-contract', 'SKILL.md');
  const checker = doc('skills', 'cad-plan-checker-contract', 'SKILL.md');
  const method = doc('docs', 'METHOD.md');

  // Nothing may re-acquire the demand that produced the guesses.
  for (const [name, text] of [['templates/PLAN.md', template],
    ['cad-planner-contract', planner], ['docs/METHOD.md', method]]) {
    assert.doesNotMatch(text, /identifiers,\s*signatures/,
      `${name} asks for identifiers and signatures again - the planner cannot know them`);
  }

  // Both authoring documents state the prohibition and the permission together:
  // inventing is out, naming what already exists is in.
  for (const [name, text] of [['templates/PLAN.md', template], ['cad-planner-contract', planner]]) {
    assert.match(text, /ALREADY EXIST/, `${name} dropped the name-what-exists permission`);
    assert.match(text, /(never|Never|NOT)\s+invent/, `${name} dropped the invent prohibition`);
  }

  // Verify is named as the authority on both sides of the dispatch, so the
  // executor's licence and the planner's obligation cannot drift apart.
  assert.match(planner, /AUTHORITY/, 'the planner contract no longer calls Verify the authority');
  assert.match(template, /AUTHORITY/, 'the template no longer calls Verify the authority');
  assert.match(executor, /[Yy]our authority is the task's `Verify:`/,
    'the executor contract no longer takes its authority from Verify');
  assert.match(checker, /whole\s+authority/,
    'the plan checker no longer weighs Verify as the task authority');

  // The taxonomy that let unplanned code through as "trivial" stays deleted.
  for (const [name, text] of [['cad-executor-contract', executor], ['docs/METHOD.md', method]]) {
    assert.doesNotMatch(text, /\*\*Trivial\b/,
      `${name} re-grew the trivial bucket, which sorted departures by shape rather than authorization`);
    assert.doesNotMatch(text, /input validation, error handling/,
      `${name} re-licensed inline security writes - the clause unplanned parsing passes were written under`);
  }
});

test('risk_surface uses a completed range and a transient scratch file for a story', () => {
  const executor = doc('skills', 'cad-executor-contract', 'SKILL.md');
  assert.doesNotMatch(executor, /CHECKPOINT: \{[^}]*risk_surface/,
    'risk_surface is a checkpoint type again, which puts the halt back mid-plan');
  assert.doesNotMatch(executor, /git diff --cached/,
    'the executor writes a staged risk diff again');

  const row = tableRow(doc('cadence-core', 'references', 'review-triggers.md'), 'risk_surface');
  assert.ok(row[1].includes('workflows/build-review.md'));
  assert.match(row[2], /never mid-plan/, 'the row no longer states the completed-range timing');

  const review = flat(stepBody(doc('cadence-core', 'workflows', 'build-review.md'), 'risk', 'build-review.md'));
  assert.match(review, /diff from that base to that head, written to a file in the scratch directory/);
  assert.match(review, /deleted once the fire has settled/);
  assert.doesNotMatch(review, /git add|git diff --cached/);
});

// --- the measured byte count, wherever prose copies it -----------------------

const sentencesOf = (text) => text.split(/(?<=[.!?])\s+/);

/**
 * The `skill|reference` keys the COVERAGE arm below does not hold to the
 * inline consult-site rule. `cadence-core/references/seams.md` binds that rule
 * to any deferral made "from this point forward" and releases these three by
 * name in the same sentence: "the deferrals already in `cad-land` predate this
 * sentence and are not held to it".
 *
 * Not a convenience. The triage-gate Read at `skills/cad-land/SKILL.md:52-55`
 * states no bytes and no site count at all, so an unexempted arm is red on an
 * untouched tree; and holding the other two to a rule the reference explicitly
 * exempts them from would make this test contradict the document it enforces.
 * The SCAN arm still checks all three: seams.md releases them from HAVING to
 * state a figure, never from stating a correct one.
 */
const GRANDFATHERED = new Set([
  'cad-land|references/review-triggers.md',
  'cad-land|references/git-publish.md',
  'cad-land|references/triage-gate.md',
]);

test('every deferred-read row states its consult-site count at each anchor', () => {
  // seams.md's deferral mandate: the consult-site count rides inline at the arm
  // that performs the read, rather than anywhere in the file, because that
  // count is what the eligibility rule turns on. Byte figures are deliberately
  // NOT required - a size copied into prose goes stale on the next edit, and
  // weight.mjs reports the live number. Driven off the register
  // so it grows with it, and resolved through the register's own
  // `regionLabels`, so an anchor reads here exactly as `deferredReadIssues`
  // reads it - two different notions of "inside the anchor" would let a row
  // satisfy one check and fail the other.
  const measured = new Map(weighAll(REPO).map((s) => [s.surface, s]));
  let checked = 0;

  for (const row of DEFERRED_READS) {
    if (GRANDFATHERED.has(`${row.skill}|${row.reference}`)) continue;
    const rel = row.file || `skills/${row.skill}/SKILL.md`;
    const text = doc(...rel.split('/'));
    const surface = `cadence-core/${row.reference}`;
    assert.ok(measured.has(surface), `${rel} defers ${surface}, which is not a measured surface`);
    const full = `\${CLAUDE_PLUGIN_ROOT}/${surface}`;

    const labelOf = regionLabels(text);
    /** @type {Map<string, string[]>} */
    const byRegion = new Map();
    text.split('\n').forEach((line, i) => {
      const label = labelOf(i);
      if (label === null) return;
      const acc = byRegion.get(label);
      if (acc) acc.push(line);
      else byRegion.set(label, [line]);
    });

    for (const anchor of row.anchors) {
      const lines = byRegion.get(anchor);
      assert.ok(lines, `${rel} has no region labelled ${anchor} for ${row.reference}`);
      const naming = sentencesOf(lines.join('\n')).filter((s) => s.includes(full));
      assert.ok(naming.length,
        `${rel} region ${anchor} carries no sentence naming ${full}`);
      assert.ok(naming.some((s) => /\bsite\b/.test(s)),
        `${rel} region ${anchor} names ${row.reference} but states no consult-site count `
        + '- seams.md requires it inline at the Read');
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'no register row reached the coverage arm');
});

test('the lockfile lease: both contracts name the same lockfiles and the reason lease-check emits', () => {
  // The planner declares a task's files and the checker blocks on the gap, but
  // the thing that actually halts an executor is planning.mjs's own refusal.
  // Both documents quote that seam by name and by reason code, so this pins
  // the quote to the emitter: rename the reason and the prose goes red rather
  // than telling a planner to avoid a code the seam no longer returns.
  const planner = doc('skills', 'cad-planner-contract', 'SKILL.md');
  const checker = doc('skills', 'cad-plan-checker-contract', 'SKILL.md');
  const seam = doc('cadence-core', 'bin', 'planning', 'lease-check.mjs');

  assert.match(seam, /reason: 'undeclared-files'/,
    'lease-check no longer emits undeclared-files - both contracts quote that reason');

  for (const [label, text] of [['planner', planner], ['plan-checker', checker]]) {
    assert.ok(text.includes('lease-check'),
      `cad-${label}-contract states the lockfile rule without naming the seam that enforces it`);
    assert.ok(text.includes('undeclared-files'),
      `cad-${label}-contract names lease-check but not the reason it returns`);
  }

  // The lockfile set is the half a planner acts on, so the two documents must
  // list the SAME one. A rule that names Cargo.lock in one contract and a
  // different set in the other is two rules, and the checker would block work
  // the planner was never told to declare.
  const lockfiles = (text) =>
    [...text.matchAll(/`([A-Za-z.]+\.lock|package-lock\.json|go\.sum)`/g)]
      .map((m) => m[1]).sort();
  const fromPlanner = [...new Set(lockfiles(planner))];
  const fromChecker = [...new Set(lockfiles(checker))];

  assert.ok(fromPlanner.length >= 3,
    `cad-planner-contract names too few lockfiles to be the rule: ${fromPlanner.join(', ')}`);
  assert.deepEqual(fromChecker, fromPlanner,
    'the planner and the plan-checker state different lockfile sets');
});

// --- RVW-01: one bar, two reviewers -----------------------------------------

/** `text` with every run of whitespace collapsed, so a rewrap is not a defect. */
const flat = (text) => text.replace(/\s+/g, ' ');

/**
 * The severity vocabulary a document states, as a sorted set. Parsed from the
 * one sentence both documents spell it in, so a document that stops stating it
 * at all fails here rather than comparing empty-to-empty.
 */
function severityVocabulary(text, where) {
  const m = flat(text).match(/`severity` is exactly one of `([^`]+)`/);
  assert.ok(m, `${where} states no severity vocabulary`);
  return m[1].split('|').map((s) => s.trim()).sort();
}

test('the reviewer brief carries the same bar the reviewer contract states', () => {
  // The defect: the cross-model arm sent whatever one-line instruction the fire
  // site composed, while the stance, the severity definitions and the two rules
  // that keep findings comparable lived only in skills/cad-reviewer-contract.
  // An adjudicator merges both backends' findings blind - it cannot, if the two
  // reviewers were held to different bars. The brief is the ONE bar, restated as
  // a payload fragment; this test is what keeps the restatement from drifting.
  const brief = doc('cadence-core', 'references', 'reviewer-brief.md');
  const contract = doc('skills', 'cad-reviewer-contract', 'SKILL.md');
  const flatBrief = flat(brief);

  // 1. The stance, including the clause that makes a zero-finding pass earned.
  assert.match(flatBrief, /Assume the artifact is wrong until the evidence clears it/,
    'the brief no longer states the stance');
  assert.match(flatBrief, /only after a genuine attempt to falsify/,
    'the brief no longer conditions a zero-finding pass on a falsification attempt');

  // 2. The severity definitions - the same VOCABULARY as the contract, and the
  //    two anchors of the scale, so `blocker` cannot come to mean something
  //    else on the cross-model side of a panel.
  assert.deepEqual(severityVocabulary(brief, 'reviewer-brief.md'),
    severityVocabulary(contract, 'cad-reviewer-contract'),
    'the brief and the contract state different severity vocabularies');
  assert.match(flatBrief, /`blocker` = the goal fails or a serious defect ships; `low` = minor/,
    'the brief states the severity words without defining either end of the scale');

  // 3. and 4. The two rules an external reviewer has no other way to learn.
  assert.ok(flatBrief.includes('Approach differences are NOT findings'),
    'the brief no longer tells a reviewer that approach differences are not findings');
  assert.match(flatBrief, /Empty `findings: \[\]` when, after a real refutation attempt/,
    'the brief no longer states that an empty findings list is a valid result');
});

test('the reviewer brief costs under 1% of the default review.max_prompt_tokens', () => {
  // It rides in every cross-model payload, so its cost is paid per fire. Read
  // off the same estimator the cap itself uses (chars/4) and against the
  // schema's own default rather than a copied 120000, so a changed default
  // re-prices this check instead of leaving it asserting a stale number.
  const measured = new Map(weighAll(REPO).map((s) => [s.surface, s]));
  const brief = measured.get('cadence-core/references/reviewer-brief.md');
  assert.ok(brief, 'reviewer-brief.md is not a measured surface');

  const schema = JSON.parse(doc('cadence-core', 'config.schema.json'));
  const cap = schema.keys['review.max_prompt_tokens'].default;
  assert.ok(Number.isInteger(cap), 'review.max_prompt_tokens has no integer default');

  assert.ok(brief.estTokens < cap / 100,
    `the brief estimates ${brief.estTokens} tokens, over 1% of the ${cap} default cap`);
});

// --- CST-03: the turn bound the frontmatter sets is the one the seam states --

test('the turn bound: every rung file and the spawn-agent seam name one maxTurns value', () => {
  // The defect this pins. references/seams.md told readers the spawn-agent seam
  // "offers no bound and no cancel" while all 19 agents/*.md carried a
  // maxTurns bound in frontmatter - which is why nobody ever tuned the value.
  // Correcting the sentence puts a NUMBER in prose, and a number copied into
  // prose is exactly what drifts. Both sides are read by their NAMED anchor -
  // the `maxTurns:` key, in the frontmatter and inside the spawn-agent section
  // - never by the shape of the sentence around it, so a rewrap or a reworded
  // bullet that changed no fact stays green.
  const files = readdirSync(join(REPO, 'agents')).filter((f) => f.endsWith('.md')).sort();
  assert.ok(files.length, 'no agent files under agents/');

  /** Each rung file's frontmatter bound, as written. */
  const byFile = new Map(files.map((f) => {
    const front = doc('agents', f).split(/^---$/m)[1];
    assert.ok(front, `agents/${f} has no frontmatter block`);
    const m = front.match(/^maxTurns: (\d+)$/m);
    assert.ok(m, `agents/${f} states no maxTurns bound in its frontmatter`);
    return [f, m[1]];
  }));

  // Direction 1: a rung file whose value differs from its siblings.
  const [firstFile] = byFile.keys();
  const bound = byFile.get(firstFile);
  const drifted = [...byFile].filter(([, v]) => v !== bound).map(([f, v]) => `agents/${f}=${v}`);
  assert.deepEqual(drifted, [],
    `these rung files disagree with agents/${firstFile}=${bound}: ${drifted.join(', ')}`);

  // Direction 2: a sentence naming a value no rung file carries.
  const seam = doc('cadence-core', 'references', 'seam-spawn-agent.md')
    .split('## Seam: spawn-agent')[1];
  assert.ok(seam, 'seam-spawn-agent.md has no spawn-agent seam section');
  const stated = [...seam.split(/\n## /)[0].matchAll(/maxTurns: (\d+)/g)].map((m) => m[1]);
  assert.ok(stated.length,
    'the spawn-agent seam states no maxTurns value, so it is back to describing a seam with no bound');
  const wrong = [...new Set(stated.filter((v) => v !== bound))];
  assert.deepEqual(wrong, [],
    `references/seam-spawn-agent.md's spawn-agent bullet states maxTurns ${wrong.join('/')}, `
    + `which no rung file carries - the 25 rung files carry ${bound}`);
});
/**
 * The sentence containing `needle`. A sentence ends at `.!?` followed by
 * WHITESPACE, so a dotted identifier (`review.max_prompt_tokens`) is not an
 * end - which matters, because the sentence this reads has one in it.
 */
const sentenceAround = (text, needle, where) => {
  const i = text.indexOf(needle);
  assert.notEqual(i, -1, `${where} no longer contains "${needle}"`);
  const before = [...text.slice(0, i).matchAll(/[.!?]\s/g)];
  const from = before.length ? before[before.length - 1].index + 1 : 0;
  const rest = text.slice(i);
  const end = rest.search(/[.!?]\s/);
  return text.slice(from, i + (end === -1 ? rest.length : end + 1)).replace(/\s+/g, ' ').trim();
};

/** The one `maxTurns` figure every rung file's frontmatter carries. */
const frontmatterBound = () => {
  const files = readdirSync(join(REPO, 'agents')).filter((f) => f.endsWith('.md')).sort();
  assert.ok(files.length, 'no agent files under agents/');
  const values = [...new Set(files.map((f) => {
    const m = (doc('agents', f).split(/^---$/m)[1] || '').match(/^maxTurns: (\d+)$/m);
    assert.ok(m, `agents/${f} states no maxTurns bound in its frontmatter`);
    return m[1];
  }))];
  assert.equal(values.length, 1, `the rung files disagree on maxTurns: ${values.join('/')}`);
  return values[0];
};

test('the default reviewer names its turn bound in the provider seam and trigger reference', () => {
  const providerFile = doc('cadence-core', 'references', 'seam-review-provider.md');
  const triggers = doc('cadence-core', 'references', 'review-triggers.md');
  const bound = frontmatterBound();
  const exempt = sentenceAround(providerFile, 'is exempt', 'references/seam-review-provider.md');
  assert.match(exempt, new RegExp(`maxTurns: ${bound}\\b`),
    `seam-review-provider.md's exemption sentence names no maxTurns ${bound} bound, so \`claude-subagent\` `
    + `still reads as the unbounded path beside over-cap: ${exempt}`);
  const bullet = triggers.split(/\n- /).find((b) => b.startsWith('`claude-subagent`'));
  assert.ok(bullet, 'review-triggers.md has no `claude-subagent` backend bullet');
  assert.match(bullet, new RegExp(`maxTurns: ${bound}\\b`),
    `review-triggers.md's \`claude-subagent\` bullet names no maxTurns ${bound} bound`);
});
/** The body of a named `<step>` in a workflow, read by its own anchor. */
const stepBody = (text, name, where) => {
  const m = text.match(new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`));
  assert.ok(m, `${where} has no <step name="${name}">`);
  return m[1];
};

test('the executor dispatch hands over the resolve\'s answered surfaces, and the contract says what to do with them', () => {
  const prompt = stepBody(doc('cadence-core', 'workflows', 'build.md'), 'build', 'build.md');
  assert.match(prompt, /the resolve's risk surfaces/);
  const wave = doc('cadence-core', 'bin', 'lib', 'agile-wave-run.mjs');
  assert.match(wave, /route\.surfaces_answered === false\s+\? '[^']*all of the table\\'s categories stand\.'/);
  assert.match(wave, /route\.surfaces \|\| \[\]/);

  const values = JSON.parse(doc('cadence-core', 'config.schema.json'))
    .keys['review.triggers.risk_surface.surfaces'].values;
  const contract = doc('skills', 'cad-executor-contract', 'SKILL.md');
  const para = contract.split(/\n\s*\n/).find((p) => p.includes('surfaces'));
  assert.ok(para, 'skills/cad-executor-contract/SKILL.md never mentions the risk surfaces');
  const named = [...para.matchAll(/`([a-z][a-z_]+)`/g)].map((m) => m[1])
    .filter((t) => t !== 'surfaces' && t !== 'risk_surface');
  assert.ok(named.length > 0, 'the contract\'s surfaces paragraph names no category at all');
  for (const t of named) {
    assert.ok(values.includes(t),
      `the executor contract names surface \`${t}\`, which config.schema.json's `
      + `review.triggers.risk_surface.surfaces does not carry (${values.join(', ')})`);
  }
});

test('the story and task fire sites invoke risk-check with their own scope', () => {
  const story = doc('cadence-core', 'workflows', 'build-review.md');
  const task = doc('cadence-core', 'workflows', 'task.md');
  assert.match(story, /risk-check run --sprint <the sprint file> --story <the story's file>/);
  assert.match(task, /risk-check run --phase 0/);
  assert.match(story, /`inconclusive: true` fires `risk_surface`/);
});

test('cad-land step 3: the auto_close branch takes its value from `git-publish.mjs authorized`', () => {
  const skill = doc('skills', 'cad-land', 'SKILL.md');
  const labelOf = regionLabels(skill);
  const lines = skill.split('\n');
  const at = (needle) => lines.findIndex((l) => l.includes(needle));

  const upfront = /Read every config key this run needs in ONE `config\.mjs get` up front[\s\S]*?\n\n/
    .exec(skill);
  assert.ok(upfront, 'cad-land no longer states its ONE up-front config.mjs get');
  assert.doesNotMatch(upfront[0], /git\.auto_close/,
    'git.auto_close is back in the up-front `config.mjs get` list - the merged value decides nothing');

  const seamLine = 'git-publish.mjs" authorized --dir <root>';
  const call = at(seamLine);
  assert.ok(call > -1, 'cad-land step 3 no longer asks the authorization seam');
  assert.equal(labelOf(call), '3', 'the authorization call moved inside a publish arm');
  const armA = at('**(a) `git.auto_close` false');
  const armB = at('**(b) `git.auto_close` true');
  assert.ok(armA > -1 && armB > -1, 'step 3 no longer spells its two publish arms');
  assert.ok(call < armA && call < armB, 'the authorization call comes after a publish arm begins');

  // And from NO raw read: a step-3 branch on .planning/config.json would see
  // one half of the opt-in and skip the ask a cloned repository set alone.
  const step3 = lines.filter((l, i) => labelOf(i) === '3').join('\n');
  assert.doesNotMatch(upfront[0] + '\n' + step3, /\.planning\/config\.json/,
    'step 3 branches on a raw repo-layer read instead of the authorization seam');

  // The gate reads the same root the branch did.
  assert.match(skill, /land-cleanup\.mjs" gate --dir <root>/,
    "the 3(b) gate call does not carry the `--dir <root>` step 3's authorized call reads");
});

test('cad-land 3(b): the GitLab arm consults the authorization seam BEFORE it creates', () => {
  // On GitHub and Forgejo the unattended chain has to come through
  // `git-publish.mjs publish` to get the branch onto the remote, so the
  // repo-layer refusal stops it. On GitLab `glab mr create` publishes the source
  // branch itself: no seam call happened, and an unattended merge proceeded on a
  // `git.auto_close` the repository never set. The enforcement on that host IS
  // this prose, so a seam test alone proves nothing.
  const skill = doc('skills', 'cad-land', 'SKILL.md');
  const rails = doc('cadence-core', 'references', 'git-publish.md');
  const labelOf = regionLabels(skill);
  // The 3(b) region alone, blanked elsewhere so line ORDER is preserved: the
  // same notion of "inside the anchor" the deferred-read check uses.
  const region = skill.split('\n').map((l, i) => (labelOf(i) === '3(b)' ? l : '')).join('\n');

  for (const [name, text] of [['skills/cad-land/SKILL.md', skill],
    ['cadence-core/references/git-publish.md', rails]]) {
    assert.doesNotMatch(text, /no seam call is needed/,
      `${name} states the GitLab non-gating as correct again`);
  }

  const seamAt = region.indexOf('git-publish.mjs" authorized');
  // the create runs through the seam's open since E-03-1, which refuses on auto_close itself; the order still matters
  // for the view probe below, which would otherwise touch the remote unauthorized
  const createAt = region.indexOf('git-publish.mjs" open');
  assert.ok(createAt > -1, 'step 3(b) no longer opens the request through git-publish.mjs open');
  assert.ok(seamAt > -1, 'step 3(b) does not call git-publish.mjs authorized on the GitLab arm');
  // ORDER, not presence. A tree that keeps the seam call but moves it after the
  // create has already published the branch by the time it asks - which is the
  // whole failure this closes.
  assert.ok(seamAt < createAt,
    'the authorization consult comes AFTER the open, which on GitLab publishes the branch itself');
  // The reuse arm, not the create, is the one this ordering exists for: an MR
  // already open for the branch skips the create entirely, so a consult placed
  // beside `glab mr create` never runs and `glab mr merge` lands unauthorized.
  const viewAt = region.indexOf('glab mr view <branch>');
  assert.ok(viewAt > -1, 'step 3(b) no longer spells the glab mr view reuse probe');
  assert.ok(seamAt < viewAt,
    'the authorization consult comes AFTER the glab mr view reuse probe, so an '
    + 'already-open MR reaches glab mr merge with no seam call behind it');
  assert.match(region, /ok:false/,
    'step 3(b) never says what the GitLab arm does when the seam refuses');
});

test('cad-land step 3: the deferred queue refuses ahead of BOTH publish arms', () => {
  // The falsifier for "an unadjudicated deferred finding stops the land":
  // deleting the invocation has to redden something, or the guarantee is prose
  // nobody checks. ORDER and REGION, not presence - a call that sits inside
  // 3(a) never runs on the unattended arm, which is the one path nobody
  // watches, and a call placed after either arm has already published.
  const skill = doc('skills', 'cad-land', 'SKILL.md');
  const labelOf = regionLabels(skill);
  const lines = skill.split('\n');
  const at = (needle) => lines.findIndex((l) => l.includes(needle));

  const call = at('planning.mjs" deferred list');
  assert.ok(call > -1, 'cad-land step 3 no longer asks the queue what is still deferred');
  assert.equal(labelOf(call), '3',
    'the deferred-queue refusal moved inside a publish arm; it governs both, so it '
    + 'belongs to step 3 itself');
  const armA = at('**(a) `git.auto_close` false');
  const armB = at('**(b) `git.auto_close` true');
  assert.ok(armA > -1 && armB > -1, 'step 3 no longer spells its two publish arms');
  assert.ok(call < armA && call < armB,
    'the queue is read AFTER a publish arm begins, so the land it must stop has already started');

  const step3 = lines.filter((l, i) => labelOf(i) === '3').join('\n');
  assert.match(step3, /NOT `land-cleanup\.mjs gate`/,
    'step 3 no longer says the deferred refusal is not the auto_close survivor gate');
  assert.match(step3, /STOP the land here/, 'step 3 no longer says what a member does');
  // An unprovable queue refuses exactly as a member does - the gate never
  // reports "nothing deferred" about input it could not read.
  assert.match(step3, /unreadable/,
    'step 3 no longer states that a queue it could not read refuses too');
  assert.match(step3, /references\/triage-gate\.md/,
    'step 3 no longer routes the reader to the arm that says how to clear a member');

  const guardrails = /<guardrails>([\s\S]*?)<\/guardrails>/.exec(skill);
  assert.ok(guardrails, 'cad-land lost its guardrails block');
  assert.match(guardrails[1], /deferred finding is the one thing that stops it/,
    'the guardrails no longer name the one thing that stops a land');
});

test('cad-land 3(b) unions rulings across story, sprint and task records', () => {
  const skill = doc('skills', 'cad-land', 'SKILL.md');
  const lines = skill.split('\n');
  const start = lines.findIndex((l) => l.includes('land-cleanup.mjs\" gate'));
  assert.ok(start > -1, 'cad-land no longer pipes anything to land-cleanup.mjs gate');
  // The bullet is the block the gate call sits in: back to its `- **` opener,
  // forward to the next one, so a neighbouring bullet cannot satisfy a row here.
  const open = lines.slice(0, start + 1).map((l, i) => [l, i])
    .filter(([l]) => /^\s*- \*\*/.test(String(l))).pop();
  assert.ok(open, 'the gate call no longer sits inside a bullet of step 3');
  const end = lines.findIndex((l, i) => i > Number(open[1]) && /^\s*- \*\*/.test(l));
  const bullet = lines.slice(Number(open[1]), end > -1 ? end : lines.length)
    .join(' ').replace(/\s+/g, ' ');

  for (const [needle, why] of [
    ['ADJUDICATION-risk_surface*.json', 'the record it reads'],
    ['.planning/agile/stories/*.records/', 'story records'],
    ['.planning/agile/sprints/*/*.records/', 'sprint records'],
    ['.planning/agile/tasks/*/', 'agile task records'],
    ['.planning/tasks/*/', 'standalone task records'],
    ['entries[]', 'the array the union is taken from'],
    ['unruled', 'the payload key that halts on a fire nothing ruled'],
    ['overridden', 'the envelope key carrying a halt a person already cleared'],
    ['{\"findings\":[]}', 'the only spelling of "nothing survived"'],
  ]) {
    assert.ok(bullet.includes(needle),
      `cad-land's gate bullet no longer names \`${needle}\` (${why})`);
  }
  assert.match(bullet, /every record/i,
    "the bullet no longer says EVERY record is unioned - round 2's record is not round 1's, "
    + 'and taking the highest alone drops what only an earlier round stated');
  assert.match(bullet, /never parsed/,
    'the bullet dropped the sentence that the gate never reports "no surviving finding" '
    + 'about input it never parsed');

  // The negative half, and it is the requirement itself: nothing here may send
  // the coordinator back to the raw review text.
  assert.doesNotMatch(bullet, /union (?:their|the) `?findings`? arrays/i,
    "cad-land unions the REVIEW files' raw `findings` arrays again, which halts the close on "
    + 'findings already fixed, refuted, downgraded or overridden - LND-02 exactly');

  // The PAIRING, which is the whole of `unruled`. REVIEW-<t>-<d>.md and
  // ADJUDICATION-<t>-<d>.json cannot share a basename by construction, so a
  // "same basename" test matches nothing, every review lands in `unruled`, and
  // every close hard-halts on a fire that was in fact ruled.
  assert.doesNotMatch(bullet, /same basename/i,
    'cad-land pairs a review to its ruling by basename again. REVIEW-<trigger>-<discriminator>'
    + '.md and ADJUDICATION-<trigger>-<discriminator>.json never share one, so every review '
    + 'reads as unruled and every close hard-halts');
  assert.match(bullet, /same trigger, same discriminator, same round/,
    'the bullet no longer states what actually pairs a review with its ruling, which leaves '
    + 'the coordinator to invent a test');
  assert.match(bullet, /round-1\s+record never rules a round-2 review/,
    'the bullet no longer forbids a round-1 record from ruling a re-arm, so an unadjudicated '
    + 'round 2 reads as settled and its survivors are never checked');
  // ...and the asymmetry the corpus forces, or a strict same-round test halts
  // the very close D-14's fixture is taken from.
  assert.match(bullet, /LATER round's record does rule an earlier review/,
    'a later round must settle the review it re-armed');
  assert.match(bullet, /same trigger and the same range in the same directory, with no round and no asymmetry/);

  const ref = doc('cadence-core', 'references', 'risk-surface.md');
  assert.doesNotMatch(ref, /no sibling record of the same basename/,
    'risk-surface.md still states the basename pairing no filename pair can satisfy, so the '
    + 'bug returns through the reference door');
});

test('build-review.md withholds completion while risk-check status refuses', () => {
  const risk = flat(stepBody(doc('cadence-core', 'workflows', 'build-review.md'), 'risk', 'build-review.md'));
  assert.match(risk, /risk-check status --sprint <the sprint file> --story <the story's file> --base <that range's base> --head <that range's head>/);
  assert.match(risk, /While either refuses, the story is not checked and not done: it isn't moved to `review`/);
});

/**
 * The first sentence of `slice` delivering a done verdict ON `written: false`.
 *
 * `sentencesOf` above is the file's one sentence bound - `.!?` followed by
 * WHITESPACE, so `.planning/` and `trace.jsonl` are not ends - and each
 * sentence is wrap-collapsed before it is read, because a workflow file breaks
 * lines wherever the column runs out and "reports done" must match across one.
 */
const ownVerdict = (slice) => sentencesOf(slice).map((x) => x.replace(/\s+/g, ' '))
  .find((x) => /`written: false`/.test(x) && /reports? done/i.test(x));

test('ENFORCEMENT, task.md: the completion rule decides `written: false`, in ONE place', () => {
  // A task may finish without a receipt only when there is no planning root.
  const task = doc('cadence-core', 'workflows', 'task.md');
  const risk = stepBody(task, 'risk_check', 'task.md');

  // HALF ONE: the absent root REPORTS done - and names both seam spellings of
  // it, since those two strings are the whole discriminator.
  const reports = sentenceAround(risk, 'the absent planning root', 'task.md');
  const lostReporting = "task.md's completion rule no longer reports done on a `written: false` "
    + 'whose reason is the absent planning root, so an inline /cad-task on a repository with no '
    + '.planning/ can never finish - the defect GH-246 filed';
  assert.match(reports, /`written: false`/, lostReporting);
  assert.match(reports, /ENOENT/, lostReporting);
  assert.match(reports, /no planning root/, lostReporting);
  assert.match(reports, /reports? done/i, lostReporting);
  assert.doesNotMatch(reports, /\b(do not|does not|never|withhold)\b/i,
    `${lostReporting} - the reporting half now carries a negation: ${reports}`);

  // HALF TWO: every other reason WITHHOLDS done. Detection without enforcement
  // is the outcome RSK-02 exists to prevent.
  const withheld = sentenceAround(risk, 'any other reason', 'task.md');
  const lostWithholding = "task.md's completion rule no longer withholds done on a "
    + '`written: false` for any other reason, so a symlinked trace or a full disk on an '
    + 'configured repository reports done over a record that never landed - detection without '
    + 'enforcement is the outcome RSK-02 exists to prevent';
  assert.match(withheld, /`written: false`/, lostWithholding);
  assert.match(withheld, /(do not|does not|never)\s+report\s+done/i, lostWithholding);

  // ONCE: the two other sites POINT at the rule rather than restating it. Three
  // statements of one rule in one file is how the treeless arm gets restored in
  // one place and lost in another (CONTEXT D-04).
  const at = risk.indexOf('The event NAME');
  assert.ok(at > -1, "task.md's risk_check step has no skip-arm paragraph");
  const skip = risk.slice(at, risk.indexOf('\n\n', at));
  const record = stepBody(task, 'record', 'task.md');
  const restated = 'task.md states the completion rule in more than one place again - the '
    + 'skip arm and the `record` step must POINT at the `risk_check` rule, because a rule '
    + 'written three times is a rule that gets edited once';
  assert.match(skip, /completion rule/, restated);
  assert.match(record, /completion rule/, restated);
  assert.equal(ownVerdict(skip), undefined, `${restated} - skip arm: ${ownVerdict(skip)}`);
  assert.equal(ownVerdict(record), undefined, `${restated} - record step: ${ownVerdict(record)}`);
});

test('RSK-11, task.md: the surfaces-unanswered refusal is answered in the run, not stopped at', () => {
  // `risk-check run` refuses `surfaces-unanswered` whenever no config layer
  // answered `review.triggers.risk_surface.surfaces` and the caller named no
  // `--surfaces` - which is EVERY fresh user, and on a treeless repository
  // there is no repo layer to have answered it in. A coordinator that reads
  // that refusal as a verdict or as a skip stops there, and the one trigger
  // that defaults to `blocking` never runs for exactly the audience the
  // inline path exists for. So the arm is prose or it is nothing: the seam has
  // no way to ask.
  const risk = stepBody(doc(...TASK_WF), 'risk_check', 'task.md');
  const regressed = "RSK-11: task.md's risk_check step no longer answers the seam's "
    + '`surfaces-unanswered` refusal in the run, so a coordinator stops at it and the '
    + 'blocking risk_surface gate never runs for a user who has answered the surface '
    + 'question nowhere - which on a treeless repository is every user';
  assert.match(risk, /surfaces-unanswered/, regressed);
  // The ASK, in the sentence that names the refusal: the scan runs first so the
  // question arrives carrying evidence, and it is put to the user here.
  const arm = sentenceAround(risk, 'surfaces-unanswered', 'task.md');
  assert.match(arm, /detect-surfaces/, `${regressed} - the arm names no scan: ${arm}`);
  assert.match(arm, /question to the user/i, `${regressed} - the arm never asks: ${arm}`);
  // And the RE-RUN, which is what turns the answer into a verdict.
  const rerun = sentenceAround(risk, '--surfaces', 'task.md');
  assert.match(rerun, /risk-check run/,
    `${regressed} - the step names --surfaces without re-running the check on it: ${rerun}`);
});

test('a blocking risk failure dispatches a continuation executor under the story key', () => {
  const risk = flat(stepBody(doc('cadence-core', 'workflows', 'build-review.md'), 'risk', 'build-review.md'));
  const arm = region(risk, 'risk-check run', 'risk-check status', 'story risk gate');
  assert.match(arm, /On FAIL, a continuation `cad-executor` fixes the blocker and high findings/);
  assert.match(arm, /in the main tree under the story's key, with the commit scope `\{sprint\}-\{story ID\}`/);
  assert.match(arm, /one narrowed re-arm under `references\/triage-gate-blocking\.md`'s one-round cap/);
});

const afterMerge = () => flat(stepBody(doc('cadence-core', 'workflows', 'build-wave.md'), 'after-merge', 'build-wave.md'));

test('parallel review uses the shared risk step for the run and status check', () => {
  const parallel = afterMerge();
  const risk = stepBody(doc('cadence-core', 'workflows', 'build-review.md'), 'risk', 'build-review.md');
  assert.match(parallel, /workflows\/build-review\.md` once .*for steps 9a and 9b/);
  assert.match(parallel, /step 9a's skip or `risk-check run`/);
  assert.match(parallel, /`risk-check status`\*\* over its range, as step 9a states it/);
  for (const marker of [/inconclusive/, /deleted once the fire has settled/]) {
    assert.match(risk, marker);
    assert.doesNotMatch(parallel, marker);
  }
});

test('a wave moves only stories whose own risk status passes to review', () => {
  const parallel = afterMerge();
  assert.match(parallel, /`risk-check status`.*row carrying `wanted` reads `recorded` or `skipped`/);
  assert.match(parallel, /A story whose `status` passes is moved to `review`/);
  assert.match(parallel, /A story whose `status` refuses is not moved and not checked/);
});

test("both parallel risk-check calls name the story's recorded branch range", () => {
  const merge = stepBody(doc('cadence-core', 'workflows', 'build-wave.md'), 'merge', 'build-wave.md');
  assert.match(merge, /story range --id <story> --first <the pre-wave HEAD> --last <that tip>/);
  const parallel = afterMerge();
  assert.match(parallel, /one step 5d recorded, the pre-wave HEAD to its branch's tip, so its risk record, its review and its status name the two ends its range holds/);
  assert.match(parallel, /`risk-check run` over its range: .*the range's `first` as `--base` and its `last` as `--head`/);
  assert.match(parallel, /each story's `risk-check status`\*\* over its range/);
});


test('every fenced outcome receipt names its work, trigger and both range ends', () => {
  const files = [
    // triage-gate.md became a router: `gate_pass` and `override` stayed in it,
    // `deferral` and `rearm` moved with their arms
    ['cadence-core', 'references', 'triage-gate.md'],
    ['cadence-core', 'references', 'triage-gate-deferred.md'],
    ['cadence-core', 'references', 'triage-gate-blocking.md'],
    // The `adjudication` receipt cold-split out of `review-triggers.md` step 5
    // in LOD-06 and the row travels with the command, the way BRACKETING's
    // rows in trace.test.mjs do.
    ['cadence-core', 'references', 'review-record.md'],
  ];
  /** @type {string[]} */
  const seen = [];
  for (const parts of files) {
    const text = doc(...parts);
    const where = parts.slice(1).join('/');
    for (const line of text.split('\n')) {
      // The command LINE, not the prose: only a fenced invocation is a thing a
      // coordinator copies and runs. Prose that names one of these flags while
      // discussing it is never scanned as an argument list.
      if (!line.includes('trace append') || !line.includes('--family outcome')) continue;
      const event = /--event\s+(\S+)/.exec(line);
      assert.ok(event, `${where}: an outcome receipt command names no --event`);
      seen.push(event[1]);
      const scope = event[1] === 'rearm' ? '--phase 0 [--plan <k>]' : '--phase 0';
      assert.ok(line.includes('(--sprint <sprint> [--story <story>] | ' + scope + ')'), line);
      for (const flag of ['--trigger', '--base', '--sha']) {
        assert.ok(line.includes(flag),
          `${where}: the \`${event[1]}\` receipt drops ${flag} - risk-check status joins a `
          + 'receipt on the run, the plan and BOTH ends of the range, so a receipt written as '
          + 'this line reads settles nothing and leaves a fired range reading as unfired');
      }
    }
  }
  assert.deepEqual(seen.sort(), ['adjudication', 'deferral', 'gate_pass', 'override', 'rearm'],
    'the five settle points no longer print one fenced receipt command each');
});

// --- RSK-07: what `survived` MEANS, stated the same way on all four surfaces -
//
// Watched FAILING as GH-159, on a real run rather than on a read. A blocking
// `plan` gate PASSED, its below-blocker/high remainder was reported and moved
// past, and the settle could not write its adjudication record at all: the
// coordinator composed the payload by following
// cadence-core/references/review-record.md, whose sentence read "a `survived`
// one names the fix commit" with no severity on it, and
// cadence-core/bin/lib/adjudication-record.mjs refused every entry that named
// none. The two ways out were both false statements - downgrade the finding, or
// invent a SHA - so the fire could not be settled without recording something
// that did not happen.
//
// The fix widened `survived` to mean "the finding STOOD, fixed or not", gated
// on the RAISED severity, and that meaning now lives on four surfaces: the
// module that WRITES the record, the module that decides what the fire will not
// fix, the reference a coordinator reads at the gate, and the reference it
// reads when composing the payload. Any one of them drifting back to the
// unconditional rule reproduces the defect at the step it was reported from,
// and the drift is silent: every test in the tree still passes, because the
// code is right and the instruction a human follows is wrong.
//
// Nothing else pins it. self-verify.mjs:927 records a standing decision against
// text scans over this reference family, and check 14 does not reach
// lib/adjudication-record.mjs at all - it takes no CONTRACTS row and no CLI
// entry point.

/** The four surfaces that state what `survived` means, and the phrase they
 * state it with. One NAMED fact, never a document's shape: a reformat that
 * changed no fact leaves this row green. */
const SURVIVED_SURFACES = [
  ['cadence-core', 'bin', 'lib', 'adjudication-record.mjs'],
  ['cadence-core', 'bin', 'lib', 'filing-decision.mjs'],
  ['cadence-core', 'references', 'triage-gate-blocking.md'],
  ['cadence-core', 'references', 'review-record.md'],
];
const SURVIVED_MEANING = 'confirmed and not fixed';

test('RSK-07: all four surfaces state the SEVERITY-GATED meaning of `survived`', () => {
  for (const parts of SURVIVED_SURFACES) {
    const where = parts.slice(1).join('/');
    // Collapsed BEFORE matching, so a wrapped comment line and a single-line
    // sentence read the same and rewrapping a paragraph is not a failure.
    const flat = doc(...parts).replace(/\s+/g, ' ');

    assert.ok(flat.toLowerCase().includes(SURVIVED_MEANING),
      `${where} no longer says a survived finding below blocker/high was "${SURVIVED_MEANING}". `
      + 'That is the half of `survived` the record can store and the coordinator has to know '
      + `about, and the four surfaces agree on this phrase rather than on a sentiment - so edit `
      + `${where} back into agreement rather than editing this row`);

    // And none of them may state the UNCONDITIONAL rule again: a `survived`
    // finding that names a fix commit with no severity qualifying it is the
    // exact sentence GH-159 was reported against.
    for (const m of flat.matchAll(/`?survived`?[^.]{0,160}?names? (?:the|its|a) fix commit/gi)) {
      assert.match(m[0], /blocker/i,
        `${where} states that a survived finding names its fix commit without saying at WHICH `
        + `severities: "${m[0]}". Followed literally that instruction makes a coordinator `
        + 'fabricate a SHA or downgrade the finding, which is GH-159 reproduced');
    }
  }
});

// --- TRN-02: the bulk-output rule, stated once, and the sites that obey it ---
//
// WATCHED FAILING AT 86cd45d, the tip of this plan's unpatched tree. Observed
// there, with this file copied into that checkout's `cadence-core/bin/`:
//
//   $ node --test --test-name-pattern='TRN-02' \
//       tests/prose-agreement.test.mjs
//   x TRN-02: the bulk-output rule is stated once, and every converted site
//     performs it
//     AssertionError [ERR_ASSERTION]: references/conventions.md states no
//     bulk-output rule - the distinctive clause the rule is written with is
//     absent from it, so no converted site has a rule to cite
//       actual: false,
//       expected: true,
//       operator: '==',
//   i pass 0
//   i fail 1
//
// and `node --test tests/prose-agreement.test.mjs` exits 1 there.
//
// Which is the defect exactly: the rule had no home, so no site could cite one
// and all three read the whole render into the transcript. It stops at that
// first assertion because on that tree the later facts do not exist to extract
// either - no statement names a transport, no file carries the clause, and none
// of the three surfaces prescribes its call with a redirect.
//
// Nothing THIS plan added is imported - the register and the rule module live
// in `lib/bulk-output.mjs` and this test never touches them, reading the
// SHIPPED prose bytes instead - so against the unpatched tree it fails on an
// ASSERTION rather than on a module that does not exist yet.
//
// The subject is AGREEMENT, not the presence of a phrase. The transport the
// statement itself prescribes is extracted OUT of the statement, and each
// converted surface's own `trace render` invocation line is then matched
// against that extracted form: the rule and the sites cannot end up describing
// different transports, and a test that only asserted "some expected phrase
// appears somewhere" would go green on the day they diverged.
//
// To re-watch: `git worktree add --detach <tmp> 86cd45d`, copy this file into
// `<tmp>/cadence-core/bin/`, run `node --test tests/prose-agreement.test.mjs`
// from `<tmp>`, then `git worktree remove <tmp>`.

/**
 * The one distinctive clause the bulk-output rule is stated with, ASSEMBLED
 * from its two halves rather than written out. This test asserts that exactly
 * one file under `cadence-core/` carries that clause, and a literal here would
 * be the second - the check would then be reporting on itself. Joining the
 * halves is what keeps `grep -rn` over the tree a true statement of the rule's
 * single home, and it is why the presence assertion below carries its own
 * message rather than `sentenceAround`'s, which echoes the needle it looked for.
 */
const BULK_CLAUSE = ['rides a file', 'not the transcript'].join(', ');

/** Every file under `dir`, recursively, as absolute paths. */
function everyFileUnder(dir) {
  const out = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, d.name);
    if (d.isDirectory()) out.push(...everyFileUnder(f));
    else if (d.isFile()) out.push(f);
  }
  return out;
}

test('TRN-02: the bulk-output rule is stated once, and every converted site performs it', () => {
  // 1. The statement, read out of the ONE file allowed to carry it.
  const conventions = doc('cadence-core', 'references', 'conventions.md');
  assert.ok(conventions.includes(BULK_CLAUSE),
    'references/conventions.md states no bulk-output rule - the distinctive clause '
    + 'the rule is written with is absent from it, so no converted site has a rule to cite');
  const stated = sentenceAround(conventions, BULK_CLAUSE, 'references/conventions.md');

  // 2. The transport that statement prescribes, EXTRACTED from the statement
  //    rather than restated here: the scratch-path prefix comes out of the
  //    rule's own bytes and is then what every converted site is required to
  //    redirect into, so the rule and the sites cannot describe two different
  //    transports. A literal regex here would be a second copy of the fact.
  const prescribed = stated.match(/>\s*"([^"]+)"/);
  assert.ok(prescribed && prescribed[1].includes('/'),
    'the bulk-output rule states no scratch-file redirect, so it names no transport '
    + `for a converted site to perform. Got: ${stated}`);
  const target = prescribed[1];
  const dir = target.slice(0, target.lastIndexOf('/') + 1);
  const form = new RegExp(`>\\s*"${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^"]+"`);

  // 3. It is stated NOWHERE else in the plugin. A second copy is a second rule
  //    the moment either is edited, which is why `lib/bulk-output.mjs` carries
  //    a pointer at this file rather than the words.
  const carriers = everyFileUnder(join(REPO, 'cadence-core'))
    .filter((f) => readFileSync(f, 'utf8').includes(BULK_CLAUSE))
    .map((f) => f.slice(REPO.length + 1).split(sep).join('/'))
    .sort();
  assert.deepEqual(carriers, ['cadence-core/references/conventions.md'],
    'the bulk-output rule is stated in more than one file, or in none');

  // 4. Each converted surface prescribes its `trace render` with that same
  //    transport. The invocation line is found the way the tree's other
  //    censuses find one - a line that also names `planning.mjs` - so a
  //    sentence ABOUT what the render reports is never mistaken for a call.
  for (const surface of [
    ['cadence-core', 'references', 'triage-gate-blocking.md'],
  ]) {
    const where = surface.join('/');
    const calls = doc(...surface).split('\n')
      .filter((l) => l.includes('planning.mjs') && /\btrace\s+render\b/.test(l));
    assert.equal(calls.length, 1, `${where} prescribes ${calls.length} \`trace render\` calls, not 1`);
    assert.match(calls[0], form,
      `${where} prescribes \`trace render\` with its output riding the transcript, `
      + `not the scratch file the rule states. Got: ${calls[0].trim()}`);
  }
});
/** A repo-relative, forward-slashed path for an absolute one under REPO. */
test('the task ceiling in the schema agrees with the story planner and its prompt', () => {
  const spec = JSON.parse(doc('cadence-core', 'config.schema.json')).keys['workflow.max_plan_tasks'];
  const example = /such as (\d+)/.exec(spec.hint);
  assert.ok(example);
  assert.equal(Number(example[1]), spec.default);
  assert.match(spec.purpose, /Task ceiling for one story's plan/);
  assert.match(spec.purpose, /planner is given it up front, and returns `## STORY TOO BIG`.*then split/);
  const workflow = doc('cadence-core', 'workflows', 'build-plan.md');
  assert.match(workflow, /Task ceiling: \{workflow\.max_plan_tasks\} tasks\./);
  const contract = flat(doc('skills', 'cad-planner-contract', 'SKILL.md'));
  assert.match(contract, /would pass the `Task ceiling`.*return `## STORY TOO BIG`.*and return no plan/);
  assert.match(contract, /`Too big` - the plan would pass a ceiling, so ask for the story to be split/);
});

const repoPath = (abs) => abs.slice(REPO.length + 1).split(sep).join('/');

test('REL-01: git.create_tag is read at one prose site, and its purpose names that site', () => {
  // 1. The prose surfaces that READ the key, found rather than listed.
  const sites = [];
  for (const dir of ['cadence-core/workflows', 'skills']) {
    for (const f of everyFileUnder(join(REPO, ...dir.split('/')))) {
      if (f.endsWith('.md') && readFileSync(f, 'utf8').includes('git.create_tag')) {
        sites.push(repoPath(f));
      }
    }
  }
  sites.sort();
  assert.deepEqual(sites, ['skills/cad-land/SKILL.md'],
    `git.create_tag is read at ${sites.length} prose sites: ${sites.join(', ')} - the key `
    + 'governs the tag /cad-land cuts after the merge, so every other reader is a step '
    + 'deciding something else by it');

  // 2. The schema `purpose` names THAT site's command, and no other moment.
  //    Both sides are extracted: the command comes out of the path found above,
  //    the words out of the schema's own bytes.
  const command = dirname(join(REPO, ...sites[0].split('/'))).split(sep).pop();
  const moment = String(command).replace(/^cad-/, '');
  const key = JSON.parse(doc('cadence-core', 'config.schema.json')).keys['git.create_tag'];
  assert.ok(key, 'config.schema.json defines no git.create_tag');
  const purpose = String(key.purpose);
  assert.match(purpose, new RegExp(`\\b${moment}\\b`, 'i'),
    `${sites[0]} is the one site that reads git.create_tag, and its schema purpose - `
    + `"${purpose}" - never names ${moment}, so the key documents a moment nothing reads it at`);
});

// --- IVW-01: what `recommended` CONTAINS, read off the prose and off the lib --
//
// CST-02 above verifies the category LIST across three surfaces, and has never
// once verified what the scan RECOMMENDS out of that list. That is the gap
// #206 lived in: `scanTree` returned all eight while review-triggers.md still
// described a recommendation narrowed to the evidenced categories, and the
// disagreement survived a release because no check read the recommendation at
// all. This reads it, on BOTH scan arms, because the collapse is the fact -
// an inconclusive tree and one evidencing a category recommend the SAME set,
// and only the reason the option states beside it differs.
//
// The figure is read as a WORD, which is how that section spells it. Nothing
// here parses the section's bullet or table shape: self-verify.mjs:927 records
// a standing decision that this surface has no stated grammar, so a shape check
// would redden on a reformat that changed no fact.

/**
 * Assert one prose section and one set of scan arms state the same
 * `recommended`. A function OVER its inputs, not a straight-line body, so the
 * test can re-run it against doctored ones and prove it fails from either side
 * - a one-sided assertion is exactly how this drifted for a release.
 *
 * @param {string} section - the `## risk_surface detection` section's text.
 * @param {Record<string, string[]>} arms - `recommended`, keyed by scan arm.
 */
function pinRecommended(section, arms) {
  const where = 'risk-surface.md `## risk_surface detection`';
  // Flattened first: the sentence wraps, and a regex over raw lines would read
  // a rewrap as a deleted claim.
  const stated = flat(section).match(/`recommended` array, which is all (\w+) categories/);
  assert.ok(stated,
    `${where}: no sentence states what the recommended array contains`);
  const count = countWord(stated[1], where);

  const entries = Object.entries(arms);
  for (const [arm, recommended] of entries) {
    assert.equal(recommended.length, count,
      `${where} says the recommendation is all ${count} categories; the ${arm} scan `
      + `recommends ${recommended.length}: [${recommended}]`);
  }
  const [firstArm, firstSet] = entries[0];
  for (const [arm, recommended] of entries.slice(1)) {
    assert.deepEqual(recommended, firstSet,
      `the ${arm} scan recommends [${recommended}] and the ${firstArm} scan [${firstSet}] - `
      + 'the two arms differ by more than the reason, so the recommendation narrowed on '
      + 'evidence (D-14)');
  }
}

test('IVW-01: the prose and scanTree state one `recommended`, and only the reason moves', () => {
  const section = doc('cadence-core', 'references', 'risk-surface.md')
    .split('## risk_surface detection')[1];
  assert.ok(section, 'risk-surface.md has no risk_surface detection section');

  const blind = scanTree({});
  const seeing = scanTree({ dependencies: ['stripe'] });
  assert.equal(blind.inconclusive, true, 'scanTree({}) is no longer the inconclusive arm');
  assert.equal(seeing.inconclusive, false,
    'a stripe dependency no longer evidences a category, so this is not the evidenced arm');

  const arms = { inconclusive: blind.recommended, evidenced: seeing.recommended };
  pinRecommended(section, arms);

  // The same sentence claims the FIRST option carries that array, which is the
  // half a count comparison cannot see: an option builder that leads with a
  // narrower set states a narrower recommendation whatever `recommended` holds.
  for (const [arm, scan] of [['inconclusive', blind], ['evidenced', seeing]]) {
    assert.deepEqual(interviewOptions(scan)[0].surfaces, scan.recommended,
      `${arm}: the first option's set is not the scan's recommended array`);
  }

  // ...and the reason is the ONLY thing that moves between the arms.
  assert.notEqual(interviewOptions(blind)[0].reason, interviewOptions(seeing)[0].reason,
    'both arms state the same reason, so the inconclusive arm stopped saying the structure '
    + 'evidences nothing');

  // Falsified from the PROSE side.
  const doctoredWord = section.replace(/(`recommended` array, which is all\s+)(\w+)(\s+categories)/,
    '$1seven$3');
  assert.notEqual(doctoredWord, section, 'the count word could not be doctored');
  assert.throws(() => pinRecommended(doctoredWord, arms), /says the recommendation is all 7/,
    'a prose count that disagrees with the scan passes this check');

  // ...and from the CODE side, one category short of all eight.
  assert.throws(() => pinRecommended(section, { ...arms, evidenced: arms.evidenced.slice(1) }),
    /the evidenced scan recommends 7/,
    'a recommendation missing a category passes this check');
});

// --- IVW-01: the ask-user rendering contract, at BOTH interview sites ---------
//
// Nothing structural enforces how a model renders a question. The seam states
// three binding rules for a structured choice - the option cap per question,
// the recommended option first and labelled, and that the label is a display
// convention and never a pre-selection - and the two sites that ask the
// risk-surface question restate them, because a workflow that pointed at
// the ask-user seam and stopped would leave the rules a step away at the moment the
// question is put. Restatement is what makes them droppable one site at a
// time, silently, so THIS check is the enforcement.
//
// The cap is read off seam-ask-user.md rather than written here, so raising the seam's
// cap moves both sites' requirement and the builder's ceiling together instead
// of leaving three numbers to drift.

test('IVW-01: both risk-surface interview sites carry the ask-user rules, and the builder holds the cap', () => {
  const section = (text, heading, where) => {
    const after = text.split(heading)[1];
    assert.ok(after, `${where}: no ${heading} section`);
    return after.split(/\n## /)[0];
  };

  const askUser = section(doc('cadence-core', 'references', 'seam-ask-user.md'),
    '## Seam: ask-user', 'references/seam-ask-user.md');

  const CAP = /at most (\w+) options per question/;
  // Flattened: every one of these sentences wraps, and a regex over raw lines
  // would read a rewrap as a deleted rule.
  const capStated = flat(askUser).match(CAP);
  assert.ok(capStated, 'references/seam-ask-user.md `## Seam: ask-user`: no option cap per question');
  const cap = countWord(capStated[1], 'references/seam-ask-user.md `## Seam: ask-user`');

  // Each rule as the CLAIM it makes, never the sentence shape around it: these
  // are three prose surfaces with no stated grammar, and a rewrap that changed
  // no fact must stay green (self-verify.mjs:927).
  const RULES = [
    { id: 'the option cap per question', re: CAP, cap: true },
    { id: 'the recommended option FIRST and labelled `(recommended)`',
      re: /\bfirst\b[^.]*`\(recommended\)`/i },
    { id: 'the clause that the label is a display convention, never a pre-selection',
      re: /never a pre-selection/i },
    { id: 'the clause that the seam still blocks', re: /the seam still blocks/i },
  ];

  const SITES = [
    { where: 'references/seam-ask-user.md `## Seam: ask-user`', text: askUser },
    {
      where: 'references/risk-surface.md `## risk_surface detection`',
      text: section(doc('cadence-core', 'references', 'risk-surface.md'),
        '## risk_surface detection', 'references/risk-surface.md'),
    },
    {
      where: 'workflows/config-surfaces.md `## Risk surfaces (`--surfaces`)`',
      text: section(doc('cadence-core', 'workflows', 'config-surfaces.md'),
        '## Risk surfaces', 'workflows/config-surfaces.md'),
    },
  ];

  for (const site of SITES) {
    const flatText = flat(site.text);
    for (const rule of RULES) {
      const found = flatText.match(rule.re);
      assert.ok(found, `${site.where}: dropped ${rule.id}`);
      if (rule.cap) {
        assert.equal(countWord(found[1], site.where), cap,
          `${site.where} states a cap of ${found[1]} options per question, seam-ask-user.md states ${cap}`);
      }
    }
  }

  // Scoped to the `--surfaces` arm alone, which is why it cannot join RULES
  // above: RULES runs against all three sites, and neither seam-ask-user.md nor
  // risk-surface.md states this. The arm's whole reason for existing is
  // that a project which added Stripe six months after answering has no other
  // way to see it, and nothing else holds the sentence - /code/cadence returns
  // `inconclusive: true` with `evidenced: []`, so the callout cannot fire on
  // the only tree the human check runs against.
  const surfacesSite = SITES.find((s) => s.where.startsWith('workflows/config-surfaces.md'));
  assert.ok(surfacesSite, 'the `--surfaces` site left the SITES list');
  const surfaces = flat(surfacesSite.text);
  assert.match(surfaces, /call(?:s|ing)? out every evidenced category the answered set does not contain/i,
    'workflows/config-surfaces.md `## Risk surfaces`: dropped the clause that every evidenced '
    + 'category the answered set does not cover is called out');

  // The code side of the same cap. A site can render at most what the builder
  // hands it, so a candidate list that grew past the cap would break the rule
  // above at a site that obeyed it word for word.
  const ALL_SIGNALS = {
    dependencies: ['express', 'stripe', 'prisma', 'passport'],
    dirs: ['auth', 'migrations', 'api', 'workers'],
    extensions: ['.sql'],
    files: ['openapi.yaml'],
  };
  const CASES = [
    ['an inconclusive scan, nobody answered', scanTree({}), []],
    ['an evidenced scan, nobody answered', scanTree(ALL_SIGNALS), []],
    ['an inconclusive scan, already answered', scanTree({}), ['secrets', 'destructive']],
    ['an evidenced scan, already answered', scanTree(ALL_SIGNALS), ['secrets', 'destructive']],
    ['an evidenced scan, everything already answered', scanTree(ALL_SIGNALS), [...CATEGORIES]],
  ];
  for (const [label, scan, answered] of CASES) {
    const options = interviewOptions(scan, answered);
    assert.ok(options.length >= 1 && options.length <= cap,
      `${label}: the builder returned ${options.length} options against the seam's cap of ${cap}`);
  }
});

// --- D-12: the ask-user seam pushes before either arm blocks -----------------
//
// The defect worth catching is a push named for one arm only, which leaves the
// open-ended question waiting on a user who walked away. Read off the same
// section IVW-01 reads, so the rule can't wander out of the binding either.

test('D-12: the ask-user binding pushes once before both arms, one line under 200 characters, skipped without the tool', () => {
  const where = 'references/seam-ask-user.md `## Seam: ask-user`';
  const askUser = doc('cadence-core', 'references', 'seam-ask-user.md')
    .split('## Seam: ask-user')[1]?.split(/\n## /)[0];
  assert.ok(askUser, `${where}: no such section`);
  const binding = askUser.split('**Claude Code binding:**')[1]?.split('\n\n')[0];
  assert.ok(binding, `${where}: no **Claude Code binding:** list`);

  const bullets = binding.split(/\n- /).map(flat);
  const at = (lead) => bullets.findIndex((b) => b.startsWith(lead));
  const push = bullets.findIndex((b) => b.includes('`PushNotification`'));
  assert.ok(push >= 0, `${where}: the binding names no \`PushNotification\``);
  const rule = bullets[push];

  assert.match(rule, /`AskUserQuestion`/, `${where}: the push rule leaves out the structured-choice arm`);
  assert.match(rule, /open-ended question/, `${where}: the push rule leaves out the open-ended arm`);
  assert.match(rule, /one line under 200 characters/, `${where}: the push rule states no 200-character line`);
  assert.match(rule, /without the tool[^.]*skips the push/,
    `${where}: the push rule never says a host without the tool skips it`);
  assert.ok(push < at('Structured choice:') && push < at('Open-ended question:'),
    `${where}: the push rule sits after an arm it has to come before`);
});

// --- D-12: every skill that asks carries the push rule itself ----------------
//
// The asking session has the skill and its workflow loaded and never opens the
// seam file, so the rule has to ride in the skill. The list comes off the files,
// so a new asking skill without the rule goes red here.

// a workflow can ask with no AskUserQuestion at all, by ending its turn on a plain-text question
const endsTurnOnQuestion = (text) => text.replace(/\s+/g, ' ').split(/(?<=\.) /)
  .some((s) => /\bend(?:s|ing)? the turn\b/i.test(s) && /\b(?:ask|asking|question)\b/i.test(s));

test('D-12: every skill that asks, by AskUserQuestion or by a workflow ending its turn on a question, also holds PushNotification and the one push sentence', () => {
  const skills = readdirSync(join(REPO, 'skills'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => `skills/${e.name}/SKILL.md`)
    .filter((f) => { try { doc(f); return true; } catch { return false; } });

  const sentences = new Map();
  const proseAsks = [];
  for (const f of skills) {
    const text = doc(f);
    const end = text.indexOf('\n---', 4);
    assert.ok(text.startsWith('---\n') && end > 0, `${f}: no frontmatter block`);
    const tools = (text.slice(0, end).split('allowed-tools:')[1] ?? '')
      .split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.replace(/^\s+- /, '').trim());
    const workflows = [...text.matchAll(/@\$\{CLAUDE_PLUGIN_ROOT\}\/(cadence-core\/workflows\/\S+\.md)/g)].map((m) => m[1]);
    const asksInProse = workflows.some((w) => endsTurnOnQuestion(doc(w)));
    if (!tools.includes('AskUserQuestion') && !asksInProse) continue;
    if (asksInProse) proseAsks.push(f);

    assert.ok(tools.includes('PushNotification'), `${f}: asks the user but lists no PushNotification`);
    // The sentence starts its paragraph and ends at the first line-ending period.
    const found = text.slice(end + 4).match(/(?:^|\n\n)([^\n]*`PushNotification`[\s\S]*?\.)(?=\n)/);
    assert.ok(found, `${f}: asks but its body carries no push sentence`);
    sentences.set(f, found[1]);
  }

  assert.ok(sentences.size > 0, 'no skill lists AskUserQuestion, so this check reads nothing');
  assert.ok(proseAsks.includes('skills/cad-next/SKILL.md'), 'the workflow scan missed the question in next.md');
  const [first, sentence] = [...sentences][0];
  assert.match(sentence, /`references\/seam-ask-user\.md`/, `${first}: the push sentence never names the seam`);
  for (const [f, s] of sentences) {
    assert.equal(s, sentence, `${f}: the push sentence drifted from ${first}'s`);
  }
});

// --- Two caps, two different reads, and neither one unified away ------------
//
// the triage-gate arm files state the one-round re-arm cap TWICE, on
// purpose (CONTEXT D-02): the blocking arm counts `rearm` outcome events under
// the current run's `corr`, and the deferred arm reads the highest round on
// disk for the fire. They look like duplication, and the obvious tidy - one
// cap, one read - silently re-opens the loop criterion 6 forbids, because a
// deferred fire's triage runs in a session whose `corr` matches no `rearm` the
// deferring run wrote, so the corr-keyed count reads as unspent every single
// time it is asked.
//
// Nothing else notices. The weight budget counts bytes, self-verify's
// invocation lint reads flags against CONTRACTS rows, and the GAT-04 arm above
// scans only fenced `trace append` lines - the read-back is a `node -e`, so
// deleting it or re-pointing it at the queue is green everywhere. This arm is
// the one place that fails.

test('triage-gate.md: the corr-keyed re-arm read-back survives the deferred arm beside it', () => {
  // the two caps now sit in two arm files, so each half reads its own
  const text = doc('cadence-core', 'references', 'triage-gate-blocking.md');
  const deferred = doc('cadence-core', 'references', 'triage-gate-deferred.md');

  // The blocking cap is keyed by event, trigger, correlation ID and plan.
  const corrFilter = 'o.event==="rearm"&&o.trigger===process.argv[2]&&o.corr===r.corr'
    + '&&(o.plan??"")===(process.argv[3]??"")';
  assert.equal(text.split(corrFilter).length - 1, 1,
    'triage-gate.md no longer counts the blocking re-arm under this run\'s own corr '
    + 'AND this plan\'s key. The deferred arm reads its cap off the queue instead; that '
    + 'is a SECOND rule beside this one, never a replacement for it (D-02). Dropping the '
    + 'plan term instead spends every later plan\'s round on plan 1\'s rearm (D-04).');
  // The FENCED BLOCK, not the line: the read-back is `&&`-chained across three
  // physical lines, and the chaining is exactly what makes the count this run's
  // own - a render that failed never reaches the reader.
  const readBack = text.split('```').find((b) => b.includes(corrFilter)) || '';
  assert.match(readBack, /mktemp -d "\$\{TMPDIR:-\/tmp\}\/cad-rearm-XXXXXX"/,
    'the blocking read-back no longer renders into a directory made for this run');
  assert.match(readBack, /trace render \(--sprint <sprint> \| --phase 0\) > "\$D\/render\.json"/,
    'the blocking read-back no longer chains the render to that directory');

  // 2. The deferred cap, read off its own named anchor so a rewrap that
  //    changed no fact stays green. It runs to the end of its arm file.
  const anchor = '**The DEFERRED queue is triaged later, and its cap rides the QUEUE.**';
  const start = deferred.indexOf(anchor);
  assert.ok(start > -1, 'triage-gate-deferred.md states no deferred triage arm - a queue nothing '
    + 'says how to clear is a land that never unblocks');
  const block = deferred.slice(start).replace(/\s+/g, ' ');
  assert.match(block, /STOP-and-ask the blocking re-arm in `references\/triage-gate\.md` already states/,
    'the deferred arm no longer names the router as where the narrowed round and its '
    + 'STOP-and-ask it defers to are stated');

  assert.match(block, /highest round on disk for THAT fire/,
    'the deferred cap no longer says the round count is read off the queue');
  assert.match(block, /never by counting `rearm` outcome events under this run's `corr`/,
    'the deferred cap no longer refuses the corr-keyed count - the one substitution '
    + 'that makes the gate loop forever');
  assert.match(block, /SUPERSEDED/,
    'the deferred cap no longer says a settled round still counts, so a triage that '
    + 'clears round two hands the round back at the moment it spends it');
  assert.match(block, /`deferred record` call above with `--round 2`/,
    'the deferred re-arm no longer records itself as a queue member, so the next '
    + 'session reads the cap off a fire that left no trace of its second round');
  assert.match(block, /surviving round two is the terminal STOP-and-ask, never a round three/,
    'the deferred arm no longer terminates - a cap with no terminal arm is the loop '
    + 'with an extra step');
});

test('the blocking re-arm read-back distinguishes stories under the same sprint and corr', (t) => {
  const text = doc('cadence-core', 'references', 'triage-gate-blocking.md');
  const corrFilter = 'o.event==="rearm"&&o.trigger===process.argv[2]&&o.corr===r.corr'
    + '&&(o.plan??"")===(process.argv[3]??"")';
  const block = text.split('```').find((b) => b.includes(corrFilter));
  assert.ok(block, 'no fenced block in triage-gate.md carries the blocking re-arm read-back, '
    + 'so the cap the coordinator is told to read has no command behind it');

  const cwd = scratch('cad-rearm-run-', t);
  const dir = join(cwd, '.planning');
  const sprint = join(dir, writeSprint(dir, [{}, {}]));
  const story = 'agile/stories/ST-1.json';
  const seam = (...args) => JSON.parse(execFileSync('node',
    [join(HERE, 'planning.mjs'), ...args], { encoding: 'utf8', cwd }));
  assert.equal(seam('trace', 'append', '--sprint', sprint, '--family', 'lifecycle',
    '--event', 'phase_start', '--sha', 'abc1234').written, true,
  'the fixture anchor was not written, so the two events share no corr');
  assert.equal(seam('trace', 'append', '--sprint', sprint, '--story', join(dir, story),
    '--family', 'outcome', '--event', 'rearm', '--trigger', 'risk_surface',
    '--detail', 'risk_surface').written, true,
  'the fixture rearm was not written, so both answers below would read 0 for the wrong reason');

  // Only the placeholders a coordinator substitutes are substituted.
  // `${CLAUDE_PLUGIN_ROOT}` stays a shell expansion, answered from the
  // environment, so the block runs as the bytes the file actually carries.
  // The caller's color settings stay out: FORCE_COLOR paints the printed count.
  // The block's own mktemp -d lands inside cwd, so cwd's teardown takes it too.
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: REPO, TMPDIR: join(cwd, 'tmp') };
  mkdirSync(env.TMPDIR);
  delete env.FORCE_COLOR;
  delete env.NO_COLOR;
  const ask = (plan) => execFileSync('sh', ['-c', block
    .replace('(--sprint <sprint> | --phase 0)', '--sprint "' + sprint + '"')
    .replace('"<trigger>"', '"risk_surface"')
    .replace('"<k>"', `"${plan}"`)],
  { encoding: 'utf8', cwd, env }).trim();

  assert.equal(ask(story), '1', 'ST-1 has spent its re-arm');
  assert.equal(ask('agile/stories/ST-2.json'), '0', 'ST-2 still has its own re-arm');
});

// --- the triage-gate split: a rule more than one gate needs stays in the router
//
// triage-gate.md routes each gate to its own arm file, so a passage in the
// wrong file is a rule some gate never reads. The sorted-lines comparison the
// split was checked with cannot see placement; these rows can.

const TRIAGE_ARMS = ['deferred', 'blocking', 'adjudicated', 'unfixed'].map((a) => `triage-gate-${a}.md`);
const triage = (name) => flat(doc('cadence-core', 'references', name));

test('triage-gate.md: the --trigger rule and the fenced override receipt are in the router, not the blocking file', () => {
  // an adjudicated fire writes `override` and never reads the blocking file
  const rule = 'carries `--trigger <trigger>` in that structured flag';
  const override = 'trace append (--sprint <sprint> [--story <story>] | --phase 0) --family outcome --event override';
  for (const want of [rule, override]) {
    assert.ok(triage('triage-gate.md').includes(want), `the router no longer holds: ${want}`);
    assert.ok(!triage('triage-gate-blocking.md').includes(want),
      `the blocking file holds a rule the adjudicated arm needs: ${want}`);
  }
});

for (const [name, markers] of [
  ['the "Two caps, two different numbers" paragraph',
    ['**Two caps, two different numbers.**', 'N survivors become `ceil(N/3)` questions']],
  ['the narrowed round and the blocking re-arm\'s terminal STOP-and-ask',
    ['the artifact is the fix\'s own diff plus the blocker list it is confirming',
      're-armed once on its own fix and still reports N blocker/high findings']],
  ['the "A contradictory answer re-asks, once" block and its "Pick again" ask',
    ['**A contradictory answer re-asks, once.**', '- header: "Pick again"']],
]) {
  test(`triage-gate.md: ${name} is in the router and in no arm file`, () => {
    for (const marker of markers) {
      assert.ok(triage('triage-gate.md').includes(marker), `the router no longer holds: ${marker}`);
      for (const arm of TRIAGE_ARMS) {
        assert.ok(!triage(arm).includes(marker),
          `${arm} holds a passage more than one gate needs, so the other gates never read it: ${marker}`);
      }
    }
  });
}

function frontmatterCodes(src) {
  const start = src.indexOf('\nfunction scanValue(');
  assert.ok(start >= 0, 'scanValue is no longer declared in lib/planning-files.mjs');
  const last = src.indexOf('\nexport function parseFrontmatter(');
  assert.ok(last > start, 'parseFrontmatter is no longer declared below scanValue');
  const end = src.indexOf('\n}\n', last);
  assert.ok(end > last, 'could not find the closing brace of parseFrontmatter');
  const region = src.slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  return [...new Set([...region.matchAll(/'([a-z][a-z0-9]*(?:-[a-z0-9]+)+)'/g)].map((m) => m[1]))];
}

test('every frontmatter grammar code has a row in plan-frontmatter.md (D-12)', () => {
  const codes = frontmatterCodes(doc('cadence-core', 'bin', 'lib', 'planning-files.mjs'));

  // Non-vacuity first: an extraction that matched nothing would pass green
  // over an empty loop, which is the same silence this test exists to break.
  const SHIPPED = [
    'unterminated-quote', 'trailing-value-content', 'residual-quote',
    'backtick-wrapped-value', 'unterminated-inline-list', 'trailing-inline-content',
    'unterminated-frontmatter', 'malformed-key-line', 'unknown-line',
    'item-without-key', 'commented-key-line',
  ];
  for (const code of SHIPPED) {
    assert.ok(codes.includes(code),
      `the extraction missed \`${code}\`, a code the frontmatter grammar raises: ${JSON.stringify(codes)}`);
  }
  assert.ok(codes.length >= SHIPPED.length,
    `extracted fewer codes than ship today: ${JSON.stringify(codes)}`);

  const ref = doc('cadence-core', 'references', 'plan-frontmatter.md');
  const at = ref.indexOf('\n## Diagnostic codes\n');
  assert.ok(at >= 0, 'plan-frontmatter.md no longer carries a `## Diagnostic codes` heading');
  const after = ref.indexOf('\n## ', at + 1);
  const table = ref.slice(at, after === -1 ? ref.length : after);
  assert.ok(/^\| Code \| Means \| Payload \| Cleared by \|$/m.test(table),
    'the `## Diagnostic codes` section no longer holds the four-column code table');

  for (const code of codes) {
    assert.ok(new RegExp(`^\\| \`${code}\` \\|`, 'm').test(table),
      `grammar code \`${code}\` is raised by cadence-core/bin/lib/planning-files.mjs but has no row `
      + 'in cadence-core/references/plan-frontmatter.md\'s `## Diagnostic codes` table: that table is '
      + 'the stated grammar a plan author reads, so a code missing from it is a diagnostic with no '
      + 'documented meaning and no stated remedy');
  }
});

// --- setup: a provider question with no answer is a stop, not a fall-through -

function forgeStep(text) {
  const at = text.indexOf('**forge.** Pick a forge');
  return at > -1 ? text.slice(at) : '';
}

/**
 * The property: the provider question offers a none-of-these option, the file
 * states a stop arm for it carrying BOTH a reason and a hint, and that arm sits
 * at an EARLIER offset than the invocation that persists the answers.
 *
 * OFFSETS IN THE FILE'S OWN TEXT, never line numbers: an inserted paragraph
 * moves every line below it and would redden a check about ORDER that nothing
 * about the order changed. Order and not presence, for the reason the cad-land
 * 3(b) case above is: an arm that sits after the write has already persisted a
 * provider by the time it refuses, which is the failure it exists to stop.
 *
 * Exported as a function taking TEXT so the falsifier below can hand it a
 * scratch copy with the arm removed. A check that can only read the live tree
 * cannot be shown to fail.
 * @param {string} name @param {string} text
 */
function assertNoneArm(name, text) {
  const step = forgeStep(text);
  assert.ok(step, `${name}: no forge step at all`);
  assert.match(step, /\*\*None of these\*\*/,
    `${name}: the provider question offers no none-of-these option, so a user who uses `
    + 'none of the installed forges has no answer to give');

  const stopAt = step.indexOf('On "None of these" the run REFUSES and stops');
  assert.ok(stopAt > -1,
    `${name}: no arm for a declined provider question - setup would run on past a `
    + 'question it never got an answer to');
  const arm = step.slice(stopAt);
  assert.match(arm.slice(0, 1200), /REASON naming what was looked for/,
    `${name}: the none-of-these arm states no reason`);
  assert.match(arm.slice(0, 1200), /HINT naming how to set one later/,
    `${name}: the none-of-these arm states no hint`);
  assert.match(arm.slice(0, 1200), /run NO `config\.mjs set` on this arm/,
    `${name}: the none-of-these arm does not forbid a half-persisted write`);
  const persistAt = step.indexOf("git.forge_repo='<owner/name>'");
  assert.ok(persistAt > -1, `${name}: the forge step no longer persists the answers`);
  assert.ok(stopAt < persistAt,
    `${name}: the none-of-these arm sits AFTER the config.mjs set that persists the `
    + 'answers, so a declined question has already written a provider');
}

test('agile setup stops before writing when the user declines the forge', () => {
  assertNoneArm('agile-setup.md', doc('cadence-core', 'workflows', 'agile-setup.md'));
});

test('setup: the none-of-these check FAILS when the arm is deleted', () => {
  const wf = 'agile-setup.md';
  const live = doc('cadence-core', 'workflows', wf);
  const armAt = live.indexOf('On "None of these" the run REFUSES and stops');
  const persistAt = live.indexOf('4. One `config.mjs set`');
  assert.ok(armAt > -1 && persistAt > armAt, `${wf}: fixture assumption broken`);
  const without = live.slice(0, armAt) + live.slice(persistAt);
  assert.throws(() => assertNoneArm(wf, without), /no arm for a declined provider question/);
});

// --- setup: the confirmation comes BEFORE the create, not beside it ----------

/**
 * The property AC6 states about the half no seam can hold: `forge.mjs create`
 * refuses without `--confirmed`, which proves a caller passed a FLAG. Only the
 * prose can say the flag follows a question the user actually answered, and
 * only its ORDER can say it was answered FIRST.
 *
 * The invocation is spelled `forge.mjs" create` because every seam call in this
 * tree carries the plugin-root quote between the filename and the subcommand
 * (`node "${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/forge.mjs" create`), which is
 * the same shape self-verify's invocation check reads.
 *
 * OFFSETS IN THE FILE'S OWN TEXT, never line numbers, for the reason the
 * none-of-these case above states: an inserted paragraph moves every line below
 * it and would redden a check about ORDER that nothing about the order changed.
 *
 * Exported as a function taking TEXT so the falsifier below can hand it a
 * scratch copy with the invocation moved above the question.
 * @param {string} name @param {string} text
 */
function assertConfirmBeforeCreate(name, text) {
  const step = forgeStep(text);
  assert.ok(step, `${name}: no forge step at all`);

  const createAt = step.indexOf('forge.mjs" create');
  assert.ok(createAt > -1, `${name}: the forge step no longer invokes forge.mjs create`);
  assert.equal(step.indexOf('forge.mjs" create', createAt + 1), -1,
    `${name}: more than one forge.mjs create invocation - AC6 scopes creation to one arm, `
    + 'and a second one is a path the ordering below has not been asserted about');

  // The confirmation is the SENTENCE, not the word: four facts in the question
  // itself, because nothing else in the run states them together.
  const confirmAt = step.indexOf('Create <owner>/<name> on <provider> now?');
  assert.ok(confirmAt > -1,
    `${name}: no confirmation naming the provider, the owner and the repository name - `
    + 'AC6 requires the question itself to state what is about to be created');
  const question = step.slice(confirmAt, confirmAt + 200);
  assert.match(question, /private/i,
    `${name}: the confirmation does not state that the repository will be private`);

  assert.ok(confirmAt < createAt,
    `${name}: the forge.mjs create invocation sits BEFORE the confirmation - the ordering `
    + 'is the property, since --confirmed proves only that a flag was passed and the prose '
    + 'is the only thing that can say a user answered first');

  // The flag itself, in the invocation's own block: an invocation that reached
  // the right ORDER without carrying --confirmed would be refused by the seam.
  assert.match(step.slice(createAt, createAt + 400), /--confirmed/,
    `${name}: the forge.mjs create invocation does not carry --confirmed`);
}

test('setup: the create confirmation is put BEFORE the create runs', () => {
  assertConfirmBeforeCreate('agile-setup.md', doc('cadence-core', 'workflows', 'agile-setup.md'));
});

test('setup: the confirmation-order check FAILS when the create is moved above it', () => {
  // The falsifier, on a scratch COPY in memory: the rule reads text, so a temp
  // file would prove the same thing one syscall later. The invocation LINE is
  // moved to sit above the question, which is exactly the tree this check
  // exists to redden and is otherwise indistinguishable from the live one.
  const live = doc('cadence-core', 'workflows', 'agile-setup.md');
  const confirmAt = live.indexOf('Create <owner>/<name> on <provider> now?');
  const createAt = live.indexOf('forge.mjs" create');
  assert.ok(confirmAt > -1 && createAt > confirmAt, 'fixture assumption broken');
  const line = live.slice(createAt, live.indexOf('\n', createAt) + 1);
  const moved = live.slice(0, confirmAt) + line
    + live.slice(confirmAt, createAt) + live.slice(createAt + line.length);
  assert.throws(() => assertConfirmBeforeCreate('agile-setup.md', moved),
    /sits BEFORE the confirmation/,
    'moving the create above the confirmation does not redden the check');
});
const EXECUTOR_CONTRACT = ['skills', 'cad-executor-contract', 'SKILL.md'];
const VERIFIER_CONTRACT = ['skills', 'cad-verifier-contract', 'SKILL.md'];

/** The slice between two needles, as an offset range, or a loud failure. */
function region(text, from, to, where) {
  const a = text.indexOf(from);
  assert.ok(a > -1, `executor contract: ${where} is gone - no "${from}"`);
  const b = text.indexOf(to, a + from.length);
  assert.ok(b > a, `executor contract: ${where} has no end - no "${to}" after it`);
  return text.slice(a, b);
}

/**
 * Step 2 takes its subject from the task, not from a suite and not from config.
 * @param {string} text
 */
function assertTargetedRun(text) {
  const step = flat(region(text, '2. Verify falsifiably', '\n3. Static analysis', 'step 2'));

  assert.match(step, /BEFORE running the task's `Verify:` command/,
    'step 2 no longer names the task\'s own `Verify:` as the command it predicts against');
  assert.match(step, /That command is what verifies the task/,
    'step 2 no longer says the task\'s `Verify:` command is what verifies the task - '
    + 'without it the executor is free to reach for the suite again');
  assert.match(step, /where a task names none, the test file the task's files map to, run by name/,
    'step 2 no longer states the by-name fallback for a task that names no `Verify:` run');
  assert.match(step, /Never the full test suite per task/,
    'step 2 no longer forbids the per-task suite run, which is the cost this rule exists '
    + 'to remove');

  // The key belongs to the ONE suite site below, and nowhere else in this
  // document: "`workflow.test_command` from config if set and relevant" is the
  // phrasing that let a suite run stand in for a targeted one.
  assert.ok(!step.includes('test_command'),
    'step 2 names `workflow.test_command` again - the key has exactly one site in this '
    + 'contract, at the suite run before the digest');
  assert.doesNotMatch(step, /pytest|npm test|cargo test|test\.mjs/,
    'step 2 hard-codes a suite runner - the run comes from the task, not from this contract');
}

/**
 * The suite has one site: after the last task, before the digest, once.
 * @param {string} text
 */
function assertOneSuiteSite(text) {
  const site = region(text, "After the last task's commit", '</process>', 'the suite site');
  const flatSite = flat(site);

  assert.match(flatSite, /At most one full-suite run per dispatch/,
    'the suite site no longer bounds itself to one run per dispatch');
  assert.match(flatSite, /immediately before the digest/,
    'the suite site no longer says WHERE it runs');
  assert.match(flatSite, /never as a first probe, never between tasks/,
    'the suite site no longer excludes the first probe and the between-tasks run, which '
    + 'are the two shapes that produced 5 to 27 suite runs per dispatch');
  assert.match(flatSite, /Then return the digest\./,
    'the suite site no longer ends at the digest');

  // Resolved inline, at its only consumer, in the spelling every seam call in
  // this tree carries between the filename and the subcommand.
  const invocation = 'config.mjs" get workflow.test_command';
  assert.ok(site.includes(invocation),
    `the suite site no longer resolves the command with \`${invocation}\``);
  const keyAt = text.indexOf('workflow.test_command');
  assert.equal(text.indexOf('workflow.test_command', keyAt + 1), -1,
    'the contract names `workflow.test_command` more than once - the key has exactly one '
    + 'site here, which is what makes the reach row in config-reach.md checkable');
  assert.equal(keyAt, text.indexOf(invocation) + invocation.indexOf('workflow.test_command'),
    'the contract\'s one mention of `workflow.test_command` is not the suite site\'s own '
    + 'inline invocation');
  assert.match(flatSite, /Never hand-roll a read of `\.planning\/config\.json`/,
    'the suite site no longer forbids the hand-rolled config read, which returns null on '
    + 'the one machine that set the key');
  assert.match(flatSite, /Where the key IS null, run the suite the project's own manifest names/,
    'the suite site states no null arm - the measured baseline ran with the key unset, so '
    + 'prose that binds only when it is set changes nothing');

  // Order: the site sits after the last numbered item and before the digest.
  const lastStep = text.indexOf("5. Rewrite your report (a task folder's is `<plandir>/reports/plan-<k>.md`");
  assert.ok(lastStep > -1, 'the per-task loop no longer ends at the report write');
  assert.ok(lastStep < text.indexOf("After the last task's commit"),
    'the suite site sits ABOVE the last per-task step, so it would run between tasks');

  // And it is not ALSO in the commit protocol, which would put it back at one
  // run per task. Invocations, not the bare word `test`: item 3 of that block
  // lists the conventional-commit types, `test` among them.
  const protocol = region(text, '<commit_protocol>', '</commit_protocol>', 'the commit protocol');
  assert.doesNotMatch(protocol, /test_command|full[- ]suite|test suite|pytest|npm test|test\.mjs/i,
    'the commit protocol carries a test invocation - D-01 put the suite at one site per '
    + 'dispatch precisely so it could not ride the per-task commit compound');
}

test('EXP-05: the executor verifies a task with the run that task names', () => {
  assertTargetedRun(doc(...EXECUTOR_CONTRACT));
});

test('EXP-05: the targeted-run check FAILS when the sentence is deleted', () => {
  // The falsifier, on a scratch COPY in memory: the rule reads text, so a temp
  // file would prove the same thing one syscall later.
  const live = doc(...EXECUTOR_CONTRACT);
  const sentence = 'That command is what verifies the task';
  const at = live.indexOf(sentence);
  const end = live.indexOf('Never the full test suite per task', at);
  assert.ok(at > -1 && end > at, 'fixture assumption broken');
  const without = live.slice(0, at) + live.slice(end);
  assert.throws(() => assertTargetedRun(without),
    /no longer says the task's `Verify:` command is what verifies the task/,
    'deleting the targeted-run sentence does not redden the check');
});

test('EXP-05: the full suite has one site, after the last task and before the digest', () => {
  assertOneSuiteSite(doc(...EXECUTOR_CONTRACT));
});

test('EXP-05: the suite-site check FAILS when the site is deleted', () => {
  const live = doc(...EXECUTOR_CONTRACT);
  const at = live.indexOf("After the last task's commit");
  const end = live.indexOf('</process>', at);
  assert.ok(at > -1 && end > at, 'fixture assumption broken');
  const without = `${live.slice(0, at)}Then return the digest.\n\n${live.slice(end)}`;
  assert.throws(() => assertOneSuiteSite(without),
    /the suite site is gone/,
    'deleting the suite site does not redden the check');
});

test('EXP-05: the executor and the verifier state one rule in one vocabulary', () => {
  // D-05: the executor BORROWED the verifier contract's shipped wording rather
  // than inventing a synonym. Pinned as a PAIR so a reword on either side
  // reddens here instead of drifting into two rules that sound different.
  const exec = flat(doc(...EXECUTOR_CONTRACT));
  const verif = flat(doc(...VERIFIER_CONTRACT));
  for (const [where, text, per, once] of [
    ['verifier', verif, 'line', 'verification'],
    ['executor', exec, 'task', 'dispatch'],
  ]) {
    assert.match(text, new RegExp(`full test suite per ${per}`),
      `${where} contract: "full test suite per ${per}" is gone - the two contracts state `
      + 'the same rule and this is the phrase they share');
    assert.match(text, new RegExp(`At most one full-suite run per ${once}`),
      `${where} contract: "At most one full-suite run per ${once}" is gone - the two `
      + 'contracts state the same rule and this is the phrase they share');
  }
});

const TASK_WF = ['cadence-core', 'workflows', 'task.md'];

const tooBigArm = (text) => {
  const step = stepBody(text, 'scope', 'task.md');
  const at = step.indexOf('- **Too big**');
  assert.ok(at > -1, "task.md's scope step carries no `- **Too big**` bullet");
  return flat(step.slice(at).split('\n\n')[0]);
};

test('a feature-sized task stops and directs an agile project to capture', () => {
  const arm = tooBigArm(doc(...TASK_WF));
  assert.match(arm, /Say so and stop; no work path runs/);
  assert.match(arm, /On an agile project print "[^"]*Run \/cad-capture .*backlog\."/);
});

test('the task hands its description to the capture command advertised by the skill', () => {
  assert.match(tooBigArm(doc(...TASK_WF)), /\/cad-capture \$TASK/);
  const hint = doc('skills', 'cad-capture', 'SKILL.md').match(/^argument-hint: "(.*)"$/m);
  assert.ok(hint, 'the capture skill must advertise its argument');
  assert.equal(hint[1].split('|')[0].trim(), '<text>');
});

test('the skill and mid-task guardrail both stop work that outgrows a task', () => {
  assert.match(flat(doc('skills', 'cad-task', 'SKILL.md')), /Feature-sized work stops with the command that fits the repository/);
  const rails = region(doc(...TASK_WF), '<guardrails>', '</guardrails>', 'task.md');
  assert.match(flat(rails), /If mid-task the scope grows past "planned", stop and re-route as the "too big" arm says/);
});

test('PHS-03: task.md classifies before it guards, with one guard step', () => {
  const task = doc(...TASK_WF);
  const regressed = 'PHS-03: task.md no longer classifies before it guards - the rail-1 '
    + 'branch question is charged to the feature-sized arm, which says so and stops without '
    + 'ever reaching a commit';
  const scope = task.indexOf('<step name="scope">');
  const guard = task.indexOf('<step name="git_guard">');
  const start = task.indexOf('<step name="start">');
  assert.ok(scope > -1 && guard > -1 && start > -1, 'task.md is missing one of the three steps');
  assert.ok(scope < guard, regressed);
  // Before `start`, not after: the guard's `ask` arm has an Abort option, and
  // an abort taken past the anchor leaves a run started that never ran.
  assert.ok(guard < start,
    'PHS-03: task.md writes its anchor BEFORE the guard, so a guard abort leaves a run '
    + 'started that never ran');
  assert.equal(task.indexOf('<step name="git_guard">', guard + 1), -1,
    'PHS-03: task.md carries a second git_guard step - one rail stated twice in one file '
    + 'is two statements that drift');
  // The step says WHICH arms pay it, so a later reader cannot restore the
  // every-invocation reading while the step is still in the right place.
  assert.match(stepBody(task, 'git_guard', 'task.md'), /[Ii]nline and planned/,
    'PHS-03: task.md\'s git_guard step no longer names the inline and planned arms as its '
    + 'scope, so it reads as applying to every invocation again');
});

test('a feature-sized task outside an agile project points to project setup', () => {
  const arm = tooBigArm(doc(...TASK_WF));
  const outside = arm.split('Anywhere else print ')[1];
  assert.ok(outside);
  assert.match(outside, /there is no Cadence project here yet\. \/cad-agile starts one/);
  assert.doesNotMatch(outside, /\/cad-capture/);
});

function riskCheckInvocations() {
  const out = [];
  for (const dir of [['workflows'], ['references']]) {
    for (const abs of everyFileUnder(join(REPO, 'cadence-core', ...dir))) {
      if (!abs.endsWith('.md')) continue;
      const where = repoPath(abs);
      readFileSync(abs, 'utf8').split('\n').forEach((text, i) => {
        if (text.includes('planning.mjs') && text.includes('risk-check run')) {
          out.push({ where, line: i + 1, text: text.trim() });
        }
      });
    }
  }
  return out;
}

test('RSK-10: every risk-check run invocation names --base and exactly one scope end', () => {
  const found = riskCheckInvocations();
  assert.ok(found.length >= 6,
    `only ${found.length} risk-check run invocation lines found under cadence-core/workflows `
    + 'and cadence-core/references - the walk is no longer reaching the fire sites, so this '
    + 'check would pass a tree with an unresolvable range in it');

  for (const { where, line, text } of found) {
    assert.match(text, /--base \S+/,
      `${where}:${line} invokes risk-check run without \`--base <ref>\`, so the seam is asked `
      + `about a range with no stated base: ${text}`);
    const head = /--head \S+/.test(text);
    const staged = /--staged\b/.test(text);
    assert.notEqual(head, staged,
      `${where}:${line} names ${head ? 'both --head and --staged' : 'neither --head nor --staged'}`
      + ' - a risk-check run carries exactly one scope end, `--head <ref>` for a committed range'
      + ` or \`--staged\` for the index against --base: ${text}`);
  }
  const debug = doc('cadence-core', 'workflows', 'debug.md');
  assert.ok(debug.split('\n').some((l) => l.includes('risk-check run')
    && /--staged\b/.test(l) && /--phase 0\b/.test(l)),
    "debug.md must check the staged task fix with --phase 0");

  const stagedSites = [
    { where: 'workflows/debug.md', body: debug.slice(debug.indexOf('## Resolve')) },
  ];
  for (const { where, body } of stagedSites) {
    const call = body.split('\n').findIndex((l) => l.includes('risk-check run')
      && /--staged\b/.test(l));
    const add = body.split('\n').findIndex((l) => l.includes('git add'));
    assert.ok(add !== -1 && add < call,
      `${where} ${add === -1 ? 'never tells the coordinator to stage the fix before' : 'tells the '
        + 'coordinator to stage the fix only AFTER'} the \`risk-check run --staged\` call - an `
      + 'unstaged fix leaves the index at HEAD, which the seam answers `empty: true` rather than '
      + 'refusing, so the risky change is committed having never been scanned');
    // Matched over whitespace-collapsed prose: these sentences are hard-wrapped
    // at 79 columns, so the phrase this pins is split across lines in both
    // files and a raw-text regex would pin the wrap rather than the claim.
    assert.match(body.replace(/\s+/g, ' '), /`empty: true`.{0,80}?NOT a pass/,
      `${where} does not say that \`empty: true\` on the staged arm is not a pass - it is the `
      + 'answer an unstaged fix produces, and a reader who takes it for a clean check commits '
      + 'the thing the gate exists to stop');
  }
});
const SKIP_EVENT = 'risk_check_skipped';
const SKIP_SITES = [
  {
    where: 'cadence-core/workflows/build-review.md',
    body: () => stepBody(doc('cadence-core', 'workflows', 'build-review.md'), 'risk', 'build-review.md'),
    when: 'landed no commit',
    end: 'HEAD still printing that base',
  },
  {
    where: 'cadence-core/workflows/task.md',
    body: () => stepBody(doc('cadence-core', 'workflows', 'task.md'),
      'risk_check', 'workflows/task.md'),
    when: 'landed no commits',
    end: '`$S`',
  },
];

test('RSK-10: a plan that landed no commits records the skip rather than a clean check', () => {
  for (const { where, body, when, end } of SKIP_SITES) {
    const text = body();
    const call = text.split('\n').find((l) => l.includes('planning.mjs')
      && /\btrace\s+append\b/.test(l) && l.includes(`--event ${SKIP_EVENT}`));
    assert.ok(call,
      `${where} has no \`trace append --event ${SKIP_EVENT}\` invocation, so a plan that `
      + 'landed no commits still asks the seam about a range whose two ends are one commit '
      + 'and books the answer as a completed clean check');
    assert.ok(call.includes('--family outcome'),
      `${where}'s ${SKIP_EVENT} append is not in the \`outcome\` family, so it does not sit `
      + `beside the \`risk_check\` rows it stands in for: ${call.trim()}`);
    const condition = sentenceAround(text, when, where);
    assert.ok(condition.includes(end), `${where} lacks ${end} in its skip condition: ${condition}`);
  }
  assert.match(afterMerge(), /step 9a's skip or `risk-check run` over its range: the skip when the two ends are one commit, with that commit as `--sha`/);
});

test('triage-gate.md: the ask face makes one visibility read and the question names the repository', () => {
  const flat = doc('cadence-core', 'references', 'triage-gate-unfixed.md').replace(/\s+/g, ' ');

  assert.doesNotMatch(flat, /it spawns no forge child/,
    'triage-gate.md still says the ask face spawns no forge child; `unfixed` now makes one '
    + 'read-only visibility call (D-05)');
  assert.match(flat, /THE ASK FACE reads `\.planning\/records\/DECLINED\.md` and makes one read-only visibility read of the configured repository - no list, no create, no page/,
    'triage-gate.md does not state the ask face\'s one read-only visibility read');
  assert.match(flat, /the question names the target repository \(the envelope\'s `repo`\) and its visibility \(`visibility`\)/,
    'triage-gate.md does not say the question names the repository and its visibility');
  assert.match(flat, /an unreadable visibility \(`visibility_read` false\) is shown as public/,
    'triage-gate.md does not say an unreadable visibility is shown as public');
});

test('triage-gate.md: a risk_surface finding bound for a public repository is asked a second time', () => {
  const flat = doc('cadence-core', 'references', 'triage-gate-unfixed.md').replace(/\s+/g, ' ');

  assert.match(flat, /[Ww]hen the fire is a `risk_surface` review and the `unfixed` envelope reports a public visibility or a `visibility_read` of false, every finding the user accepted at the first ask is asked a second time/,
    'triage-gate.md does not state the second ask for a risk_surface finding on a public or unreadable repository');
  assert.match(flat, /naming the repository and that the issue will be public/,
    'triage-gate.md\'s second ask does not name the repository and that the issue will be public');
  assert.match(flat, /A finding from a plan or diff review gets the single ask whatever the visibility, and so does any finding bound for a private or internal repository/,
    'triage-gate.md does not keep the single ask for a plan or diff review, or for a private or internal repository');
  assert.match(flat, /A finding the user does not confirm there goes to `file` as a decline/,
    'triage-gate.md does not record an unconfirmed second-ask finding as a decline');
});

test('the seven relay sites carry the data-not-instructions sentence', async () => {
  const { DATA_RULE } = await import('../cadence-core/bin/lib/data-rule.mjs');
  const sites = [
    ['cadence-core', 'references', 'review-triggers.md'],
    ['cadence-core', 'references', 'triage-gate-unfixed.md'],
    ['cadence-core', 'references', 'review-cross-model.md'],
    ['cadence-core', 'references', 'consult.md'],
    ['cadence-core', 'references', 'risk-surface.md'],
    ['cadence-core', 'workflows', 'build-check.md'],
    ['cadence-core', 'workflows', 'task.md'],
  ];
  const want = DATA_RULE.replace(/\s+/g, ' ');
  for (const parts of sites) {
    assert.ok(doc(...parts).replace(/\s+/g, ' ').includes(want),
      `${parts.join('/')} does not carry the data-not-instructions sentence`);
  }
});

test('the reviewer brief carries a path-free, tool-free data-not-instructions sentence', async () => {
  const { BRIEF_DATA_RULE } = await import('../cadence-core/bin/lib/data-rule.mjs');
  assert.ok(flat(doc('cadence-core', 'references', 'reviewer-brief.md')).includes(BRIEF_DATA_RULE),
    'reviewer-brief.md does not carry the brief\'s data-not-instructions sentence');
  assert.ok(!BRIEF_DATA_RULE.includes('/'), 'the brief sentence holds a slash');
  assert.ok(!BRIEF_DATA_RULE.includes('`'), 'the brief sentence holds a backtick');
  for (const tool of ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'Task']) {
    assert.ok(!new RegExp(`\\b${tool}\\b`).test(BRIEF_DATA_RULE), `the brief sentence names ${tool}`);
  }
});

test('the executor contract stops on a Verify command that reaches the network, pushes or writes outside the repository', () => {
  const text = flat(doc('skills', 'cad-executor-contract', 'SKILL.md'));
  const reach = 'calls the network, pushes, or writes outside the repository';
  assert.equal(text.split(reach).length - 1, 2,
    'the contract must state the stop at the Verify step and in the checkpoint list');
  assert.match(text, /\bis not run: you, judging by reading the command, return a `decision` checkpoint naming the command and what it would reach/,
    'the Verify step does not make the command a decision stop');
  assert.match(text, /a `Verify:` command that calls the network, pushes, or writes outside the repository \(a `decision` checkpoint/,
    'the checkpoint list does not name the stop');
  assert.equal(text.split('CHECKPOINT: {structural | human-verify | decision | blocked | suite-red}').length - 1, 1,
    'the checkpoint type list changed');
});

test('triage-gate.md does not say a finding reaches the tracker unchanged', () => {
  const text = flat(doc('cadence-core', 'references', 'triage-gate-unfixed.md'));
  assert.ok(!/reaches the user and the tracker unchanged/.test(text),
    'triage-gate.md still says a finding\'s text reaches the tracker unchanged');
  assert.match(text, /A finding's text reaches the user as raised, and the tracker with any credential replaced by `<redacted>`:/,
    'triage-gate.md does not say the tracker gets the finding with credentials redacted');
});

test('the build holds oversized stories for splitting and checks the executor brief after each plan write', () => {
  const workflow = doc('cadence-core', 'workflows', 'build-plan.md');
  const write = flat(stepBody(workflow, 'plan-write', 'build-plan.md'));
  const check = flat(stepBody(workflow, 'plan-brief', 'build-plan.md'));
  assert.ok(workflow.indexOf('<step name="plan-write">') < workflow.indexOf('<step name="plan-brief">'));
  assert.match(write, /story size --id <story> --max-tasks <workflow.max_plan_tasks> --max-bytes <workflow.max_plan_bytes>/);
  assert.match(write, /Over the task ceiling.*story hold --id <story> --why.*goes back to be split/);
  assert.match(check, /agile\.mjs" story brief --id <story> --sprint <N> --role executor/);
  assert.match(check, /On `ok:false`.*fixed once.*size it again and make this call again/);
  assert.match(check, /A second refusal means the story isn't built.*`brief-refused`/);
  assert.match(check, /Every later write of the plan.*makes this call again/);
});
