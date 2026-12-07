// Zero-dep tests for /cad-release: the skill's probe, the order of release.md's calls, that the version is typed and never suggested, what the file must not name, and the docs that list the command.
// Run: node --test tests/agile-release-run.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS, flagNames } from '../cadence-core/bin/lib/arg-contract.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REL = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'release.md'), 'utf8');
const SKILL = readFileSync(join(ROOT, 'skills', 'cad-release', 'SKILL.md'), 'utf8');
const flat = (s) => s.replace(/\s+/g, ' ');
/** One of the workflow's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REL);
  assert.ok(m, `release.md has no step ${name}`);
  return m[1];
};
/** Every agile.mjs call line the workflow names, as its subcommand and the flags on the line. */
const callLines = () => REL.split('\n').filter((l) => l.includes('agile.mjs"')).map((l) => {
  const m = /agile\.mjs" (release-branch|[a-z-]+ [a-z-]+)/.exec(l);
  assert.ok(m, `not a call line: ${l}`);
  return { call: m[1], flags: [...l.matchAll(/\s(--[a-z-]+)/g)].map((f) => f[1]) };
});

test('the skill runs the trace ignore --check probe before its workflow, stops on agile-needs-converting with detail and hint, and holds one line naming /cad-milestone for any other answer', () => {
  const process = SKILL.slice(SKILL.indexOf('<process>'));
  const probe = process.indexOf('planning.mjs" trace ignore --check --root .');
  assert.ok(probe > 0, 'the skill names no probe');
  assert.ok(probe < process.indexOf('Execute the release workflow'), 'the workflow runs before the probe');
  const text = flat(process);
  assert.match(text, /On reason `agile-path`, go on/);
  assert.match(text, /On reason `agile-needs-converting`, stop with the answer's `detail` and `hint`, one line each, and nothing after them/);
  assert.match(text, /Any other answer is a project that isn't on the agile path: stop with this line and nothing after it: "[^"]*`\/cad-milestone`\.?"/);
  assert.match(SKILL, /^name: cad-release$/m);
  assert.match(SKILL, /^argument-hint: ""$/m);
  assert.match(SKILL, /@\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/release\.md/);
  assert.match(text, /send one `PushNotification`/);
});

test('the agile.mjs calls the workflow names come in order: release-branch, release gather, release write, release merge, release tag, release forward', () => {
  const calls = callLines().map((c) => c.call);
  assert.deepEqual(calls, ['release-branch', 'release gather', 'release write', 'release merge', 'release tag', 'release forward']);
});

test('the version question sits after the gather and before release write, takes no options, and the file holds no version text to suggest', () => {
  const gather = REL.indexOf('agile.mjs" release gather');
  const ask = REL.indexOf('<step name="version">');
  const write = REL.indexOf('agile.mjs" release write');
  assert.ok(gather > 0 && gather < ask && ask < write, 'the version is asked outside the gather-to-write window');
  const version = flat(step('version'));
  assert.match(version, /in plain prose with no options/);
  assert.match(version, /Suggest none, and derive none from a tag, a manifest or an earlier release/);
  assert.match(version, /When it holds a single quote or a space, or no text at all, say that is refused, make no call, and ask again/);
  assert.doesNotMatch(REL, /\b\d+\.\d+(\.\d+)?\b/);
  assert.doesNotMatch(REL, /agile\.mjs" release [a-z]+ --version [^'\s]/);
  assert.equal(REL.split('\n').filter((l) => /--version/.test(l) && l.includes('agile.mjs"')).every((l) => l.includes("--version '<version>'")), true);
});

test('every git switch the file names carries --no-overwrite-ignore', () => {
  const named = [...REL.matchAll(/git\s+switch\s+(\S+)/g)].map((m) => m[1]);
  assert.ok(named.length >= 2);
  assert.deepEqual(named.filter((a) => a !== '--no-overwrite-ignore'), []);
});

test('the release branch comes first and a switch is made only when on_branch is false, then the switch to main follows the commit and precedes the merge', () => {
  const branch = flat(step('branch'));
  assert.match(branch, /switch only when the answer's `on_branch` is false: run `git switch --no-overwrite-ignore '<branch>'` with the answer's `branch` single-quoted/);
  assert.match(branch, /if git refuses, print what git said and end, having asked and written nothing/);
  assert.ok(REL.indexOf('<step name="commit">') > REL.indexOf('agile.mjs" release write'));
  assert.ok(REL.indexOf('<step name="main">') > REL.indexOf('<step name="commit">') && REL.indexOf('<step name="main">') < REL.indexOf('agile.mjs" release merge'));
  assert.match(flat(step('main')), /git switch --no-overwrite-ignore '<main>'/);
  assert.match(flat(step('commit')), /Unless it is false, stage and commit the release's folder, by path\. The message is `docs: release <version>`/);
});

test('an empty gather ends the run without a question', () => {
  assert.match(flat(step('gather')), /When `epics` lists no story, say nothing has been accepted since the last release and end, having asked nothing/);
});

test('the gather step sends an unfinished release to the resume, names merge, tag and forward as its next call and asks for no version', () => {
  const gather = flat(step('gather'));
  assert.match(gather, /When the answer's `unfinished` isn't null, an earlier run wrote a release and stopped/);
  for (const next of ['merge', 'tag', 'forward']) assert.match(gather, new RegExp(`\`${next}\``));
  assert.match(gather, /ask for no version, go to the `resume` step/);
  assert.match(flat(step('resume')), /ask for no version: it is the unfinished one's/);
  assert.match(flat(step('resume')), /Gather and write nothing new/);
  assert.ok(REL.indexOf('<step name="resume">') > REL.indexOf('<step name="forward">'));
});

test('on the resume path the commit comes before the switch to main and the switch before the first call, the switch names unfinished.main and the count is unfinished.stories', () => {
  const resume = flat(step('resume'));
  const at = (re) => { const m = re.exec(resume); assert.ok(m, `resume has no ${re}`); return m.index; };
  const commit = at(/Make step 6 again with that version/);
  const toMain = at(/Switch to the branch `unfinished\.main` names, single-quoted, as step 7 does, never a name of your own/);
  const first = at(/Go on from the call `next` names: for `merge`, step 8, step 9 and step 10; for `tag`, step 9 and step 10; for `forward`, step 10/);
  assert.ok(commit < toMain && toMain < first);
  assert.match(resume, /A commit with nothing to commit is no failure/);
  assert.match(resume, /its story count from `unfinished\.stories`, or from the record the re-cut wrote/);
  assert.match(resume, /takes the version as `unfinished\.version`, single-quoted/);
});

test('release write is named on the resume path only after a release merge refusal that names the re-cut, and only once', () => {
  const resume = flat(step('resume'));
  const merge = resume.indexOf('When `release merge` is refused `release-changed`');
  assert.ok(merge > 0, 'the re-cut arm is missing');
  const writes = [...resume.matchAll(/release write|step 5's call/g)].map((m) => m.index);
  assert.ok(writes.length >= 1 && writes.every((i) => i > merge), 'a write is named before the refusal');
  assert.match(resume, /switch back to the release branch held from step 1 with `git switch --no-overwrite-ignore '<branch>'`, make step 5's call with the unfinished version, make step 6 again, and go on from step 7/);
  assert.match(resume, /a second `release-changed` prints `detail` and `hint` and ends/);
  assert.doesNotMatch(flat(step('merge') + step('tag') + step('forward')), /release write|re-cut/);
});

test('the file names no git push, no epic close, no release-bump and no CHANGELOG, and no size as a time', () => {
  for (const [what, re] of [['a push', /git\s+push/], ['an epic close', /epic close/], ['release-bump', /release-bump/], ['a CHANGELOG', /CHANGELOG/], ['a time', /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i]]) {
    assert.doesNotMatch(REL, re, `release.md names ${what}`);
    assert.doesNotMatch(SKILL, re, `the skill names ${what}`);
  }
  assert.match(flat(step('report')), /that nothing was pushed and `\/cad-land` pushes/);
});

test('every agile.mjs call the file names is a row of CONTRACTS, with the flags the row declares', () => {
  const rows = CONTRACTS['agile.mjs'];
  for (const { call, flags } of callLines()) {
    assert.ok(Object.prototype.hasOwnProperty.call(rows, call), `${call} is no CONTRACTS row`);
    const allowed = [...flagNames(rows['*']), ...flagNames(rows[call])];
    for (const f of flags) assert.ok(allowed.includes(f), `${call} names ${f}, which its row doesn't declare`);
  }
  assert.equal(callLines().filter((c) => c.call !== 'release-branch' && c.call !== 'release gather').every((c) => c.flags.includes('--version')), true);
});

// ---- the docs that list the command ----

const ROW = readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8').split('\n').find((l) => l.startsWith('| `/cad-release'));
const PARAGRAPH = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('`/cadence:cad-release`'));

test('the /cad-release row of COMMANDS.md and the README paragraph each say it asks for the version, name main, the tag and the release branch, say nothing is pushed and name /cad-land', () => {
  assert.ok(ROW, 'COMMANDS.md has no /cad-release row');
  assert.ok(PARAGRAPH, 'the README has no /cadence:cad-release paragraph');
  for (const [where, text] of [['COMMANDS.md', ROW], ['README.md', PARAGRAPH]]) {
    assert.match(text, /asks you for the version/, where);
    assert.match(text, /merges the release branch into main/, where);
    assert.match(text, /tags that commit/, where);
    assert.match(text, /leaves the release branch starting from main/, where);
    assert.match(text, /It pushes nothing, and `\/(cadence:)?cad-land` pushes/, where);
    assert.match(text, /Unfinished epics stay open/, where);
    assert.doesNotMatch(text, /merge-back|merges back|cherry-pick/i, where);
    assert.doesNotMatch(text, /\b\d+\s*(minutes?|hours?|days?|weeks?)\b/i, where);
  }
  // what the docs promise is what the workflow does: the version is asked, the tag is made and nothing is pushed
  assert.match(flat(step('version')), /Ask for the version once/);
  assert.match(REL, /agile\.mjs" release tag/);
  assert.match(flat(step('report')), /nothing was pushed and `\/cad-land` pushes/);
});
