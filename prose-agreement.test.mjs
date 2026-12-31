import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { weighAll } from '../cadence-core/bin/lib/surface-weight.mjs';
import { DEFERRED_READS, deferredReadIssues } from '../cadence-core/bin/lib/deferred-reads.mjs';
import { CATEGORIES, scanTree, interviewOptions } from '../cadence-core/bin/lib/surface-scan.mjs';
import { BULK_OUTPUT } from '../cadence-core/bin/lib/bulk-output.mjs';
import { DATA_RULE } from '../cadence-core/bin/lib/data-rule.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const REPO = join(HERE, '..', '..');
const doc = (...parts) => readFileSync(join(REPO, ...parts), 'utf8');
const flat = (text) => text.replace(/\s+/g, ' ');
const workflow = (name) => doc('cadence-core', 'workflows', `${name}.md`);
const reference = (name) => doc('cadence-core', 'references', `${name}.md`);
const skill = (name) => doc('skills', `cad-${name}`, 'SKILL.md');
const schema = JSON.parse(doc('cadence-core', 'config.schema.json')).keys;

function ordered(text, ...tokens) {
  let last = -1;
  for (const token of tokens) {
    const at = text.indexOf(token, last + 1);
    assert.ok(at > last, `${token} missing or out of order`);
    last = at;
  }
}

const executor = skill('executor-contract');
const planner = skill('planner-contract');
const risk = reference('risk-surface');

test('the schema, detector and surface interview offer the same categories', () => {
  const spec = schema['review.triggers.risk_surface.surfaces'];
  const names = [...risk.matchAll(/^- `([a-z_]+)` - /gm)].map((m) => m[1]);
  assert.deepEqual([...CATEGORIES], spec.values);
  assert.deepEqual(names, spec.values);
  assert.equal(spec.default, null);
});

test('a plan cannot prescribe guessed names and its verification decides completion', () => {
  assert.match(flat(planner), /name it and mark it as new/);
  assert.match(flat(skill('plan-checker-contract')), /name for code that doesn't exist is wrong/);
  assert.match(flat(executor), /\*\*Verify says when a task is done,\*\*/);
});

test('the planner names lockfiles', () => {
  assert.match(flat(planner), /lockfile.*dependency/);
});

test('each deferred reference is measured and reachable at its registered anchors', () => {
  const measured = new Set(weighAll(REPO).map((s) => s.surface));
  assert.ok(DEFERRED_READS.length);
  for (const row of DEFERRED_READS) {
    assert.ok(measured.has(`cadence-core/${row.reference}`), row.reference);
    assert.equal(row.read_paragraphs, row.anchors.length);
  }
  assert.deepEqual(deferredReadIssues(REPO), []);
});

test('local and outside reviewers use the same four severities and can return no findings', () => {
  for (const text of [skill('reviewer-contract'), reference('reviewer-brief')]) {
    assert.deepEqual([...text.matchAll(/^- `(\w+)`:/gm)].map((m) => m[1]), ['blocker', 'high', 'medium', 'low']);
    assert.match(text, /findings"?: \[\]/);
  }
  const brief = flat(reference('reviewer-brief'));
  assert.match(brief, /attempt to falsify/);
  assert.match(brief, /Approach differences are not findings/i);
});

test('the reviewer brief costs under 1% of the default review.max_prompt_tokens', () => {
  const measured = new Map(weighAll(REPO).map((s) => [s.surface, s]));
  const brief = measured.get('cadence-core/references/reviewer-brief.md');
  assert.ok(brief, 'reviewer-brief.md is not a measured surface');

  const schema = JSON.parse(doc('cadence-core', 'config.schema.json'));
  const cap = schema.keys['review.max_prompt_tokens'].default;
  assert.ok(Number.isInteger(cap), 'review.max_prompt_tokens has no integer default');

  assert.ok(brief.estTokens < cap / 100,
    `the brief estimates ${brief.estTokens} tokens, over 1% of the ${cap} default cap`);
});

test('the turn bound: every rung file names one maxTurns value', () => {
  const files = readdirSync(join(REPO, 'agents')).filter((f) => f.endsWith('.md')).sort();
  assert.ok(files.length, 'no agent files under agents/');

  const byFile = new Map(files.map((f) => {
    const front = doc('agents', f).split(/^---$/m)[1];
    assert.ok(front, `agents/${f} has no frontmatter block`);
    const m = front.match(/^maxTurns: (\d+)$/m);
    assert.ok(m, `agents/${f} states no maxTurns bound in its frontmatter`);
    return [f, m[1]];
  }));

  const [firstFile] = byFile.keys();
  const bound = byFile.get(firstFile);
  const drifted = [...byFile].filter(([, v]) => v !== bound).map(([f, v]) => `agents/${f}=${v}`);
  assert.deepEqual(drifted, [],
    `these rung files disagree with agents/${firstFile}=${bound}: ${drifted.join(', ')}`);

});

test('the catalog goes to a fresh file before the menu reads it back', () => {
  assert.match(reference('conventions'), /> "\$D\/<name>"/);
  const redirects = BULK_OUTPUT.filter((row) => row.transport === 'redirect');
  assert.deepEqual(redirects.map((row) => row.call), ['catalog']);
  ordered(doc(redirects[0].surface), 'mktemp -d', 'config.mjs" catalog > "$D/catalog.json"', "node -e '");
});

test('the first option covers every risk surface with or without detected evidence', () => {
  const blind = scanTree({});
  const seeing = scanTree({ dependencies: ['stripe'] });
  assert.equal(blind.inconclusive, true);
  assert.equal(seeing.inconclusive, false);
  for (const scan of [blind, seeing]) {
    assert.equal(scan.recommended.length, 8);
    assert.deepEqual(scan.recommended, CATEGORIES);
    assert.deepEqual(interviewOptions(scan)[0].surfaces, scan.recommended);
  }
  assert.notEqual(interviewOptions(blind)[0].reason, interviewOptions(seeing)[0].reason);
});

test('the surface interview respects the option limit and waits for a choice', () => {
  const cap = 4;
  assert.match(flat(reference('seam-ask-user')), /one possible answer.*?go on.*?Don't ask.*?already saved/);
  for (const text of [reference('seam-ask-user'), workflow('config-surfaces')].map(flat)) {
    assert.match(text, /at most four options per question/);
    assert.match(text, /\bfirst\b[^.]*`\(recommended\)`/i);
    assert.match(text, /never a pre-selection.*still blocks/);
  }
  assert.match(flat(workflow('config-surfaces')), /every evidenced category.*`signal`/);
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

test('the ask-user binding pushes once before both arms, one line under 200 characters, skipped without the tool', () => {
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

function asksInWorkflow(text, seen = new Set()) {
  for (const [, path] of text.matchAll(/\${CLAUDE_PLUGIN_ROOT}\/(cadence-core\/workflows\/[\w-]+\.md)/g)) {
    if (seen.has(path)) continue;
    seen.add(path);
    const child = flat(doc(path));
    if (/\b(?:ask|question)\b[^.]*end the turn|end the turn[^.]*\bquestion\b/i.test(child)
        || asksInWorkflow(child, seen)) return true;
  }
  return false;
}

test('skills that ask directly or through a workflow can notify the user', () => {
  for (const dir of readdirSync(join(REPO, 'skills'), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const [, front, ...body] = doc('skills', dir.name, 'SKILL.md').split(/^---$/m);
    assert.ok(front, dir.name);
    const text = flat(body.join('\n'));
    if (!front.includes('AskUserQuestion') && !asksInWorkflow(text)) continue;
    assert.match(front, /- PushNotification\b/, dir.name);
    assert.match(text, /one `PushNotification`.*references\/seam-ask-user\.md/, dir.name);
  }
});

function checkSuite(text) {
  const task = flat(text.split('<each_task>')[1].split('</each_task>')[0]);
  assert.match(task, /task's \*\*Verify\*\*.*run it and compare/);
  assert.match(task, /no command.*run the test file/);
  assert.doesNotMatch(task, /full suite|whole suite|workflow\.test_command|npm test|pytest|cargo test/);
  const command = 'config.mjs" get workflow.test_command';
  ordered(text, '</each_task>', '</commits>', '<the_suite>', command, '</the_suite>', '<report>');
  assert.equal(text.split('workflow.test_command').length, 2);
  const suite = flat(text.split('<the_suite>')[1].split('</the_suite>')[0]);
  assert.match(suite, /last task.*suite once.*nowhere earlier/);
  assert.match(suite, /test script when it is null/);
  assert.match(suite, /one repair.*once more.*`suite-red`/);
}

test('the executor checks each task by itself and saves the suite for the end', () => {
  checkSuite(executor);
  assert.throws(() => checkSuite(executor.replace("task's **Verify**", '')));
  assert.throws(() => checkSuite(executor.replace('config.mjs" get workflow.test_command', '')));
});

test('a Verify command with external effects requires a decision before running it', () => {
  const task = flat(executor.split('<each_task>')[1].split('</each_task>')[0]);
  assert.match(task, /Don't run.*network.*pushes.*outside the repository.*`decision` checkpoint/);
});

test('contracts and review handoffs treat supplied text as data', () => {
  for (const name of ['planner', 'plan-checker', 'executor', 'verifier', 'reviewer']) {
    assert.ok(skill(name + '-contract').includes(DATA_RULE), name);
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
