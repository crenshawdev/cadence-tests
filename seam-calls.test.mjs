// The per-workflow seam-invocation census (ENF-01, AC4). ROADMAP criterion 4
// asks that the happy-path seam-call count per workflow DROPS and that the new
// count be stated; this file is where it is stated. A prose sentence or a
// DOCS-CLAIMS.md row would be a claim nothing re-measures (D-18), and phase 5's
// whole premise is that this repo treats a stale self-claim as a defect.
//
// Two files, not every workflow. These are the two the 2026-08-14 scan measured
// unbatched round-trips in, so these are the two whose numbers were paid for; a
// row for a file nobody measured would pin whatever it happens to hold today.
// A file added here later travels with the measurement that justified it.
//
// The numbers are DERIVED, never baselined. A census that pins whatever it
// finds records the bug as correct and can never show a drop, so each row
// carries the arithmetic that produced it from the plan-time measurement:
//
//   plan.md    11 -> 9   the four close lines at its two dispatch moments
//                        collapse to two `trace close` calls (-2). seed-reqs
//                        and `cursor set` move into ONE MESSAGE, which is a
//                        round-trip saving and not a call saving - both
//                        invocations stay, and this count is not where that
//                        saving shows.
//   context.md  6 -> 6   its one dispatch moment's two alternative close lines
//                        collapse to one `trace close` (-1); folding
//                        `planning.commit_docs` into the existing `config.mjs
//                        get` adds a KEY and no call (0); and the phase's own
//                        `criteria-size` call at the end of write_context is a
//                        NEW invocation (+1).
//
// Derivations have been made FROM those figures since, and each is stated the
// same way rather than folded into them - a row that absorbed later arithmetic
// would stop showing which phase spent which call:
//
//   plan.md     9 -> 11  RBK-01's two read-back count points are NEW
//                        invocations (+2): `cite-count --point planned` at
//                        count_planned and `cite-count --point committed` at
//                        count_committed. The `--inline` path adds NEITHER - it
//                        references those two steps instead of restating their
//                        calls, which is what keeps this +2 and not +4.
//   plan.md    11 -> 12  CEN-02's plan-time census gate is a NEW invocation
//                        (+1): `lease-check --phase {N} --plan <k> --plan-time`
//                        at check_census, fired after the plan is on disk and
//                        before any executor is dispatched, so a plan whose
//                        `files:` lease would invalidate a hand-maintained
//                        count is refused while the lease is still cheap to
//                        amend. The `--inline` path adds NOTHING - it
//                        references that step instead of restating the call,
//                        which is what keeps this +1 and not +2.
//   plan.md    14 -> 15  the testing policy's `test-policy check` at parse is a
//                        NEW invocation (+1), run only when `testing.scope` is
//                        set. Adding `testing.scope` to parse's wrapped
//                        `config.mjs get` adds a KEY and no call (0), and the
//                        `--inline` path adds NOTHING - it points at the
//                        spawn_planner block instead of restating the call.
//   plan.md    15 -> 16  the code map's `codemap scan` at spawn_planner is a NEW invocation (+1), made once and only when
//                        `planning.code_map` is true. Adding `planning.code_map` to parse's wrapped `config.mjs get`
//                        adds a KEY and no call (0), and the gaps and revision modes reuse the prompt and so scan
//                        nothing a second time.
//   plan.md    16 -> 17  the brief check's `brief --phase {N} --plan <k>` at check_brief is a NEW invocation (+1), written
//                        once and run once per plan file. The `--inline` path never reaches the step, so it adds
//                        nothing.
//   plan.md    17 -> 18  the planner's phase input `brief --phase {N} --role phase --out-dir` at spawn_planner is a NEW
//                        invocation (+1), made once per run. Every later
//                        site that names the input - check_gate, review, the revision re-dispatch - references that call
//                        and never spells it again, so it adds nothing.
//   plan.md    19 -> 14  ST-4 moved the planner's dispatch to plan-spawn.md (-5): the planner's `route.mjs resolve`, the
//                        phase input's `brief --role phase`, `recall`, `codemap scan` and the planner's `trace close`
//                        at handle_return. They are `plan-spawn.md`'s 0 -> 5 below: a moved call, not a dropped one,
//                        so the two rows still sum to 19.
//   plan.md    14 -> 8   ST-4 then moved the five checks on the written plan to plan-checks.md (-6): `plan-size` at
//                        check_size, `brief` at check_brief, `lease-check --plan-time` at check_census, `cite-count
//                        --point planned` at count_planned and the checker's `route.mjs resolve` and `trace close` at
//                        check_gate. They are `plan-checks.md`'s 0 -> 6: moved, not dropped, so the three plan rows
//                        sum to 19 still.
//   context.md  6 -> 8   the workflow branch of `analyze` (v3.12, D-01) spells two NEW invocations (+2): `config.mjs
//                        workflow-layers` for the both-layer read and `planning.mjs workflow-run --analyzer` on the
//                        notice. Both sit on a branch that is off by default; the old path's six are untouched, and the
//                        branch adds no call to it.
//   context.md  8 -> 9   the same branch claims before it launches (D-02): `planning.mjs workflow-claim take` is the
//                        ninth. Its release is named in backticks and is not a counted call.
//   context.md  9 -> 6   the analyzer runs as one agent on every path (Phase 2, D-01), so the workflow branch is gone
//                        and takes its three calls with it (-3): `config.mjs workflow-layers`, `workflow-run
//                        --analyzer` and `workflow-claim take`. What is left is the six the old path had.
//   context.md  6 -> 7   the analyzer's code map scan (Phase 3, D-23) is a NEW invocation (+1): `codemap scan` in `analyze`,
//                        made once and only when `planning.code_map` is true. Adding the key to `spend_gate`'s wrapped
//                        `config.mjs get` adds a KEY and no call (0), and the skip arm never enters `analyze`.
//   context.md  7 -> 8   the spine read in `resolve_phase` (D-17) is a NEW invocation (+1): `planning.mjs
//                        spine-decisions --phase`, made once per run, its answer left in the transcript with no
//                        scratch-file redirect.
//   context.md  9 -> 8   Cadence stopped recording per-agent figures, so the analyzer's `trace close` is gone (-1).
//   plan-spawn.md 5 -> 4 and plan-checks.md 6 -> 5: the planner's and the checker's `trace close` are gone (-1 each).
//   plan.md     8 -> 4   the chain moved into the plan-phase workflow: `plan-prep` at prep makes the config read, the
//                        `test-policy check` and `plan-size` in code (-3 +1), and `plan-step --step commit` makes the
//                        seed, the cursor and the committed count in code (-3 +1). plan-spawn.md and plan-checks.md keep
//                        their counts: they state what those two calls and the workflow run.
//
// The plan this file was written under - v3.3.0 phase 4's `PLAN-2`, task 6, at
// `.planning/_archive-v3.3.0/4/PLAN-2.md` - stated 5 for `context.md`. That
// figure omits the +1 its own task 3 mandates - the criteria-ceilings call -
// and 5 is unreachable while that call exists. 6 is not "whatever the tree
// says" either: skipping the close collapse, or reading
// `planning.commit_docs` in a second call, would each make it 7, so the row
// still reddens on every half-done version of this phase's work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

// The SHIPPED invocation spelling, and only it: a `${CLAUDE_PLUGIN_ROOT}`-rooted
// `node` call on a script under cadence-core/bin. Prose naming a subcommand in
// backticks is not a call, and counting one would make a row fail on
// documentation that is exactly right.
const INVOCATION_G = /node "\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/bin\/[a-z-]+\.mjs"/g;

/**
 * How many seam invocations `text` instructs.
 *
 * Shell line continuations are joined FIRST, the way trace.test.mjs's own
 * census does, so a wrapped multi-key `config.mjs get` counts as ONE call and
 * not as several - which matters here more than anywhere, because batching keys
 * onto one wrapped call is exactly the change this census measures.
 * @param {string} text @returns {number}
 */
function seamCalls(text) {
  return (text.replace(/\\\r?\n\s*/g, ' ').match(INVOCATION_G) || []).length;
}

/** Each row: the surface, its derived count, and what a failure means. */
const CENSUS = [
  {
    file: join('cadence-core', 'workflows', 'context.md'),
    calls: 8,
    note: 'cursor get, the batched config.mjs get, recall, '
      + 'criteria-size, cursor set, plus the code map\'s `codemap scan` in analyze '
      + '(+1; its `planning.code_map` key rides the spend_gate batch) and the `spine-decisions` read in '
      + 'resolve_phase (+1), plus the done step\'s `clear-point.mjs` mark (+1). A ninth means a call came back - most '
      + 'likely a second config.mjs get at the commit step, which is the '
      + 'round-trip task 4 removed by folding planning.commit_docs into the '
      + 'spend_gate batch.',
  },
  {
    file: join('cadence-core', 'workflows', 'plan.md'),
    calls: 4,
    note: 'status at parse (1), `plan-prep` at prep (2), `plan-step --step commit` at commit, made by hand only after '
      + 'a review-gate hand-back (3), and the `clear-point.mjs` mark after the report (4). The rest run inside the '
      + 'plan-phase workflow. A fifth means a call came back - most likely a restated count, seed or cursor call '
      + 'beside the commit step that makes them in code.',
  },
  {
    file: join('cadence-core', 'workflows', 'plan-spawn.md'),
    calls: 4,
    note: 'the planner\'s `route.mjs resolve`, the phase input\'s `brief --role phase`, `recall` and the '
      + 'code map\'s `codemap scan` at spawn_planner (4). '
      + 'A fifth means a call came back - most likely a second resolve, a second scan, a restated compose, or a '
      + 'restated count in a recall block that the count steps in plan.md only reference.',
  },
  {
    file: join('cadence-core', 'workflows', 'plan-checks.md'),
    calls: 5,
    note: 'plan-size at check_size (1), `brief` at check_brief (2), `lease-check --plan-time` at check_census (3), '
      + '`cite-count --point planned` at count_planned (4), and the checker\'s `route.mjs resolve` '
      + 'at check_gate (5). A sixth means a call came back - most likely a second resolve, a restated compose, or a '
      + 'restated count in a step that only references count_planned and count_committed.',
  },
];

test('the census counter is not dead: it joins continuations and ignores prose', () => {
  // Every row below is vacuous if this is wrong - a counter that matched
  // nothing would report 0 for a file with ten calls and only ever fail loud,
  // but one that matched a WRAPPED call twice would fail on correct prose.
  const wrapped = 'node "${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/config.mjs" get \\\n'
    + '  memory.backend planning.commit_docs\n';
  assert.equal(seamCalls(wrapped), 1, 'a wrapped multi-key call is ONE invocation');
  assert.equal(seamCalls(wrapped + wrapped), 2);
  assert.equal(seamCalls('Run `planning.mjs criteria-size --phase 4` at that step.'), 0,
    'a backticked mention instructs nothing and is not a call');
});

// Each row's `calls:` is a literal a human typed, so this loop is the asserting
// site of a hand-maintained census and carries the marker lib/census-registry.mjs
// joins to its row. The header's arithmetic is that number's provenance, not a
// second reading of the tree - which is what makes it a census and not the
// derived measurement the registry exempts.
// CADENCE-CENSUS: seam-call-counts | asserts: workflows/plan.md instructs exactly 8 seam invocations, workflows/plan-spawn.md exactly 5, workflows/plan-checks.md exactly 6 and workflows/context.md exactly 9
for (const row of CENSUS) {
  test(`${row.file} instructs exactly ${row.calls} seam invocations`, () => {
    const text = readFileSync(join(REPO, row.file), 'utf8');
    assert.ok(text.length > 1000, `${row.file} read as ${text.length}B - the walk found the wrong file`);
    assert.equal(seamCalls(text), row.calls,
      `${row.file} must instruct exactly ${row.calls} seam invocations on its happy path. `
      + `Expected: ${row.note} A count that moved is a round-trip added or removed, not a `
      + 'number to re-pin: re-pin this row only with the measurement that justifies it, '
      + 'the way the header derives both figures.');
  });
}
