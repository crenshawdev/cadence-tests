// The shipped CLI must still produce every listed literal refusal reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusalSites } from '../cadence-core/bin/lib/refusal-hints.mjs';
import { skim } from '../cadence-core/bin/lib/skim.mjs';
import { escapeRe } from '../cadence-core/bin/lib/text-util.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const REASON_TOKENS = Object.freeze([
  'auto-close-off', 'bad-args', 'bad-command',
  'bad-json', 'bad-payload', 'bad-provider', 'bad-query', 'bad-schema',
  'bad-shape',
  'config-parse-failed', 'create-failed',
  'git-failed', 'http', 'invalid', 'line-count-drift', 'missing-file', 'no-diff',
  'no-key', 'no-output', 'no-payload', 'no-planning-dir',
  'no-range', 'no-record', 'no-root',
  'no-staged-set',
  'over-cap', 'push-failed',
  'read', 'reap-failed', 'record-exists', 'surfaces-unanswered',
  'the repository selector is not an owner/name a forge serves',
  'this create was not confirmed: no repository is created without the user answering the question first',
  'undeclared-census-files', 'undeclared-files',
  'unknown-key', 'unknown-role',
  'unprovable-queue',

  'unrepresentable-paths', 'unresolved', 'unresolved-range',
  'unsupported-extension',
]);

/** Comment-stripped source per file, read once. `skim` replaces a comment with
 *  its own newlines, so design prose can never contribute a token. */
const sources = new Map();
const sourceOf = (rel) => {
  if (!sources.has(rel)) sources.set(rel, skim(readFileSync(join(REPO, rel), 'utf8')));
  return sources.get(rel);
};

/** Is this site's token spelled as a plain string literal in its own file? */
function isLiteral(site) {
  // The tokens include two full sentences, which carry a `/` and a `(`, so each is escaped.
  const re = new RegExp(`(?:reason\\s*:|fail\\s*\\()\\s*(['"])${escapeRe(site.token)}\\1`);
  return re.test(sourceOf(site.file));
}

/** The live tree's literal refusal tokens, by the method the header states. */
function liveTokens() {
  const out = new Set();
  for (const site of refusalSites(REPO)) if (isLiteral(site)) out.add(site.token);
  return out;
}

test('every committed refusal token is still produced by the live tree', () => {
  const live = liveTokens();
  const missing = REASON_TOKENS.filter((t) => !live.has(t));
  // Named, never counted: "a token vanished" is only actionable if you know
  // which one, and the fix is a rename to undo or a list entry to delete.
  assert.deepEqual(missing, [],
    `${missing.length} refusal token(s) the tree no longer produces. Either a refusal was `
    + 'RENAMED - in which case every caller branching on the old word is now branching on '
    + 'nothing - or it was deliberately removed, in which case delete its entry here in the '
    + `same commit:\n${missing.map((t) => `  ${t}`).join('\n')}`);
});

test('the census is ONE-DIRECTIONAL: a token the list does not carry passes', () => {
  const live = liveTokens();
  const shortened = REASON_TOKENS.slice(1);
  assert.deepEqual(shortened.filter((t) => !live.has(t)), []);
  assert.ok(live.size >= REASON_TOKENS.length,
    'the live tree carries at least what the list does');
});

test('the list is sorted, distinct and non-empty, so a paste-back is visible', () => {
  assert.ok(REASON_TOKENS.length > 0);
  assert.deepEqual([...REASON_TOKENS], [...new Set(REASON_TOKENS)].sort(),
    'the list is a sorted set - a duplicate or an out-of-order entry is a bad merge');
});

test('the method reads LITERALS only: no sentinel and no expression is on the list', () => {
  // The half of the derivation that is not visible in the list itself. If
  // `isLiteral` ever admitted an expression, the census would start pinning a
  // variable NAME - a shape - and would redden on a rename that changed no
  // refusal at all.
  for (const t of REASON_TOKENS) {
    assert.ok(!t.startsWith('`'), `${t} is a template literal`);
    assert.ok(!/^[A-Za-z_$][\w$]*\.[\w$.]+$/.test(t), `${t} is a member expression`);
    assert.notEqual(t, '(no reason key)');
  }
});

test('the derivation reaches the whole bin tree, so no arm above is vacuous', () => {
  const sites = refusalSites(REPO);
  assert.ok(sites.length >= 199, `only ${sites.length} refusal sites - the scan has gone quiet`);
  const files = new Set(sites.map((s) => s.file));
  assert.ok(files.size > 10, `only ${files.size} files carry a refusal`);
  const literals = sites.filter(isLiteral);
  assert.ok(literals.length > 0 && literals.length < sites.length,
    'both classes are non-empty, so the literal test is not answering the same way twice');
});
