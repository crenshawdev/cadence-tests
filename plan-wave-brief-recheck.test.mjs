// the plan-wave workflow's brief gate after the plan changes again: a fold's write and a BLOCKER revision's write
// get step 8's one fix and brief-refused, the same as the first write
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = readFileSync(join(ROOT, 'workflows', 'plan-wave.js'), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

const ARGS = { sprint: 1, root: '/p', plugin_root: '/plug', scratch: '/tmp/cad-x', plan_check: true, batch_size: 1,
  stories: [{ story: 'ST-1', from: 'plan', planner: { agent_type: 'cadence:cad-planner', model: 'opus', prompt_file: '/tmp/cad-x/ST-1-planner-prompt.md' } }] };
const COMPLETE = { marker: '## PLANNING COMPLETE', tasks: 2, files_to_add: '' };
const REVISED = { marker: '## REVISION COMPLETE', tasks: 2, files_to_add: '' };
const PASSED = { marker: '## VERIFICATION PASSED', blockers: 0, warnings: 0, report: '## VERIFICATION PASSED' };
const BLOCKED = { marker: '## ISSUES FOUND', blockers: 1, warnings: 0, report: '## ISSUES FOUND\nBLOCKER: task 2 verifies nothing' };
const WARNED = { marker: '## ISSUES FOUND', blockers: 0, warnings: 1, report: '## ISSUES FOUND\nWARNING: name the fixture' };
const WRITTEN = { ok: true, story: 'ST-1', tasks: 2, max_tasks: 10, over_tasks: false, bytes: 100, max_bytes: 1000, over_bytes: false, brief_ok: true };
const REFUSED = { ...WRITTEN, brief_ok: false, brief_detail: 'task 2 decides D-9, which the story input does not hold' };
const ROLE = { check: 'plan-checker', recheck: 'plan-checker', revise: 'planner', fold: 'planner' };
const resolved = (step) => ({ ok: true, story: 'ST-1', agent_type: `cadence:cad-${ROLE[step]}`, model: 'opus', prompt_file: `/tmp/cad-x/ST-1-${step}-prompt.md`, warnings: [] });
const REVIEWED = { ok: true, story: 'ST-1', gate: 'off', planned: true, reviewer: null, warnings: [] };

// a host whose clerk and agents answer from `over`; an array is answered in turn, its last entry repeating
function host(over) {
  const calls = [];
  const seen = new Map();
  const pick = (key, fallback) => {
    const o = over[key];
    if (o === undefined) return fallback;
    if (!Array.isArray(o)) return o;
    const i = seen.get(key) ?? 0;
    seen.set(key, i + 1);
    return o[Math.min(i, o.length - 1)];
  };
  const agent = async (prompt, opts = {}) => {
    calls.push({ prompt, opts });
    if (opts.agentType === 'general-purpose') {
      return { outputs: prompt.split('\n').filter((l) => l.startsWith('cd ')).map((c) => {
        const step = c.match(/--step (\w+)/)[1];
        return JSON.stringify(pick(step, step === 'write' ? WRITTEN : step === 'review' ? REVIEWED : resolved(step)));
      }) };
    }
    const what = opts.label.split(' ')[0];
    return { plan: COMPLETE, check: pick('check-agent', PASSED), 're-check': pick('recheck-agent', PASSED), revise: REVISED, fold: REVISED }[what];
  };
  const pipeline = (items, stage) => Promise.all(items.map((item) => stage(item)));
  return { agent, pipeline, calls };
}
const run = (h) => new AsyncFunction('agent', 'pipeline', 'phase', 'log', 'args', SCRIPT.replace(/^export const meta = \{[\s\S]*?\n\};\n/, ''))(h.agent, h.pipeline, () => {}, () => {}, ARGS);
const steps = (h) => h.calls.filter((c) => c.opts.agentType === 'general-purpose').flatMap((c) => [...c.prompt.matchAll(/--step (\w+)/g)].map((m) => m[1]));
const agents = (h) => h.calls.filter((c) => c.opts.agentType !== 'general-purpose').map((c) => c.opts.label.split(' ')[0]);
const briefFix = (h) => h.calls.filter((c) => c.opts.label === 'revise ST-1' && c.opts.agentType !== 'general-purpose').at(-1);

test('a fold that breaks the brief has the planner fix it once, and the story is planned on the fixed plan', async () => {
  const h = host({ 'check-agent': WARNED, write: [WRITTEN, REFUSED, { ...WRITTEN, bytes: 1500, over_bytes: true }] });
  const out = await run(h);
  assert.deepEqual(out.stories[0], { story: 'ST-1', state: 'planned', bytes: '1500 bytes against a ceiling of 1000' });
  assert.deepEqual(steps(h), ['write', 'check', 'fold', 'write', 'revise', 'write', 'review']);
  assert.deepEqual(agents(h), ['plan', 'check', 'fold', 'revise']);
  assert.match(briefFix(h).prompt, /<checker_issues>[\s\S]*task 2 decides D-9[\s\S]*<\/checker_issues>/);
});

test('a fold whose brief is still refused after the fix hands back as brief-refused, unreviewed and unmarked', async () => {
  const h = host({ 'check-agent': WARNED, write: [WRITTEN, REFUSED] });
  const out = await run(h);
  assert.deepEqual([out.stories[0].state, out.stories[0].reason, out.stories[0].detail], ['handed-back', 'brief-refused', REFUSED.brief_detail]);
  assert.equal(steps(h).includes('review'), false);
  assert.equal(agents(h).filter((a) => a === 'revise').length, 1, 'one fix, never two');
});

test('a BLOCKER revision that breaks the brief is re-checked first, then fixed once, then planned', async () => {
  const h = host({ 'check-agent': BLOCKED, write: [WRITTEN, REFUSED, WRITTEN] });
  const out = await run(h);
  assert.equal(out.stories[0].state, 'planned');
  // the re-check's prompt is written with the revision's write, before the brief's fix can overwrite the before file
  assert.deepEqual(steps(h), ['write', 'check', 'revise', 'write', 'recheck', 'revise', 'write', 'review']);
  assert.deepEqual(agents(h), ['plan', 'check', 'revise', 're-check', 'revise']);
  assert.match(briefFix(h).prompt, /task 2 decides D-9/);
});

test('a BLOCKER revision whose brief stays refused hands back as brief-refused, never planned', async () => {
  const h = host({ 'check-agent': BLOCKED, write: [WRITTEN, REFUSED] });
  const out = await run(h);
  assert.deepEqual([out.stories[0].reason, out.stories[0].detail], ['brief-refused', REFUSED.brief_detail]);
  assert.equal(steps(h).includes('review'), false);
});

test('a blocker still standing gets the brief fixed before it hands back, so a proceed from review builds a plan the brief takes', async () => {
  const standing = { ...BLOCKED, report: '## ISSUES FOUND\nBLOCKER: still unverified' };
  const h = host({ 'check-agent': BLOCKED, 'recheck-agent': standing, write: [WRITTEN, REFUSED, WRITTEN] });
  const out = await run(h);
  assert.deepEqual([out.stories[0].reason, out.stories[0].detail], ['blocker-standing', standing.report]);
  assert.deepEqual(steps(h), ['write', 'check', 'revise', 'write', 'recheck', 'revise', 'write']);
  // a standing blocker with the brief still refused hands back as the refusal: proceeding could only build a bad plan
  const h2 = host({ 'check-agent': BLOCKED, 'recheck-agent': standing, write: [WRITTEN, REFUSED] });
  assert.equal((await run(h2)).stories[0].reason, 'brief-refused');
});

test('build-plan.md says every change to the plan takes the brief call again, with its one fix and its hand-back', () => {
  const text = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'build-plan.md'), 'utf8');
  const at = (name) => text.slice(text.indexOf(`<step name="${name}">`), text.indexOf('</step>', text.indexOf(`<step name="${name}">`)));
  assert.match(at('plan-brief'), /Every later write of the plan, after a warning's fold or a\s+revision in step 8a, makes this call again/);
  assert.match(at('plan-check'), /then step 8's brief call: a refusal has the planner\s+fix the plan once, and a second refusal hands the story back as `brief-refused`/);
  assert.match(at('plan-check'), /the brief's fix waits for the\s+narrowed re-check/);
});
