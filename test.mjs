#!/usr/bin/env node
// @ts-check
// test.mjs - run the suite by GROUP, so editing one seam does not re-run the
// others. `node --test tests/*.test.mjs` is still correct, run from Cadence's
// root, and still what CI's full arm runs; this exists because the whole suite is ~26s and a
// routing change has no business re-running the git-publish seams.
//
// Groups are declared HERE rather than in a manifest beside this file: the one
// other reader is `test-groups.test.mjs`, which reads the
// declaration below as SOURCE TEXT rather than importing it, and a second file
// would be one more thing to keep in sync for no second consumer.
//
// ONE GROUP IS PINNED - `planning` - and the pin lives in
// `test-groups.test.mjs`: that group's list has to be exactly
// the `planning-*.test.mjs` files on disk, in both directions, for the reason
// its own group comment below states. `node tests/test.mjs planning`
// is the documented way to run that seam, so a stem missing from it leaves the
// bulk of the seam in `other` while the group still reports green.
//
// The rest of the tree has NO coverage check, and does not need one: a stem no
// group names lands in `other`, which the default run and CI both execute, so a
// new test file runs from the moment it exists.
//
// Usage:
// Run from Cadence's root, with the cadence-tests repository mounted at tests/:
//   node tests/test.mjs                 every group
//   node tests/test.mjs routing         one group
//   node tests/test.mjs routing prose   several
//   node tests/test.mjs --list          the groups and their files
'use strict';

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Group -> the test stems it owns (`<stem>.test.mjs`). A stem named by no
 * group falls into `other`.
 * @type {Readonly<Record<string, string[]>>}
 */
const GROUPS = Object.freeze({
  // The resolver, the rung ladder it dispatches through, and the config layers
  // that feed it.
  routing: ['route', 'route-relay', 'rung-agent', 'retired-keys',
    'config', 'config-seams', 'dispatch-phrasing'],
  // Everything that touches a real repository.
  git: ['git-guard', 'git-publish', 'git-branch', 'git-segments', 'worktree-base',
    'publish-decision', 'close-decision', 'release-decision',
    'land-cleanup', 'redact-url', 'issue-check', 'issue-decision'],
  // Include every planning-* test so the planning group covers all subcommands.
  planning: ['planning', 'planning-adjudication', 'planning-deferred', 'planning-detect',
    'planning-files', 'planning-lease-check', 'planning-recall', 'planning-recall-fold', 'planning-review-file', 'planning-store',
    'planning-task-record', 'planning-test-policy', 'planning-workflow-run', 'planning-writers',
    'trace', 'bm25'],
  // The prose<->code drift linters. Slow because they read the whole tree.
  prose: ['self-verify', 'prose-agreement', 'weight', 'deferred-reads',
    'include-consumers'],
  // The cross-model call seam.
  review: ['review-provider'],
});

const stems = readdirSync(HERE)
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => f.slice(0, -'.test.mjs'.length))
  .sort();

const named = new Set(Object.values(GROUPS).flat());
const other = stems.filter((s) => !named.has(s));
/** @type {Record<string, string[]>} */
const all = { ...GROUPS, ...(other.length ? { other } : {}) };
// A group may name a stem whose file was deleted; run what exists.
for (const [g, list] of Object.entries(all)) all[g] = list.filter((s) => stems.includes(s));

const argv = process.argv.slice(2);

if (argv.includes('--list')) {
  for (const [g, list] of Object.entries(all)) {
    console.log(`${g} (${list.length})\n  ${list.join(' ')}`);
  }
  process.exit(0);
}

const wanted = argv.length ? argv : Object.keys(all);
const unknown = wanted.filter((g) => !(g in all));
if (unknown.length) {
  console.error(`unknown group(s): ${unknown.join(', ')}\n`
    + `known: ${Object.keys(all).join(', ')}`);
  process.exit(2);
}

const files = wanted.flatMap((g) => all[g]).map((s) => join(HERE, `${s}.test.mjs`));
if (!files.length) { console.error('no test files matched'); process.exit(2); }

// The suite never reads the developer's own user-global config: unless the
// caller pinned CADENCE_GLOBAL_CONFIG, it points at a path in a fresh temp dir
// that does not exist, which is what CI sees, so a developer's own settings
// can't change what a test resolves. That dir sits beside the private TMPDIR,
// never in it, so it is never reported as a leftover.
const globalRoot = process.env.CADENCE_GLOBAL_CONFIG ? null : mkdtempSync(join(tmpdir(), 'cad-test-global-'));
// The child's TMPDIR is ours alone, so anything still in it after the run is a
// fixture some test forgot to remove. A direct `node --test` run, like CI's coverage job, gets no leftover check.
const scratch = mkdtempSync(join(tmpdir(), 'cad-test-run-'));
const env = {
  ...process.env,
  TMPDIR: scratch,
  ...(globalRoot ? { CADENCE_GLOBAL_CONFIG: join(globalRoot, 'config.json') } : {}),
};

let status = 1;
try {
  const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env });
  status = r.status === null ? 1 : r.status;
  const left = readdirSync(scratch);
  // Named by prefix: mkdtemp's six random characters would only change per run. A plain name prints whole.
  for (const name of left) console.error(`temp folder left behind: ${name.replace(/(?<=-)[A-Za-z0-9]{6}$/, '')}`);
  if (left.length && status === 0) status = 1;
} finally {
  // The roots go, not the config.json joined under one.
  rmSync(scratch, { recursive: true, force: true });
  if (globalRoot) rmSync(globalRoot, { recursive: true, force: true });
}
process.exit(status);
