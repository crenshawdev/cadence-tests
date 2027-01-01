// Zero-dep tests for git-guard.mjs (the PreToolUse hook). Run:
// node --test 'tests/*.test.mjs'
//
// What a command IS, is read by lib/git-segments.mjs and pinned in
// git-segments.test.mjs. This file tests the HOOK: that a reading reaches the
// permission prompt, which is the guard's only observable (D-09). A defect
// proven only at the reader level is not proven to reach a decision.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { treeOf } from './planning.test.mjs';

const GUARD = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin', 'git-guard.mjs');

/** A mkdtemp root that goes when test `t` ends. */
function tmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Fixture git calls must never read the dev's global/system git config
// (commit.gpgsign, init.defaultBranch hooks, ... would break the fixtures).
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

/** Run a git command against a fixture dir, hermetically. */
function git(args, opts = {}) {
  execFileSync('git', args, { stdio: 'ignore', env: GIT_ENV, ...opts });
}

/** What Cadence's program says about a folder where nothing is set and that's in no project it knows. */
const DEFAULTS = { ok: true, project: null, protected_branches: ['main', 'master'], on_protected: 'ask', guard_bypass: false };

/** A stand-in for the program, in `dir`, that runs these lines. */
function standIn(dir, lines) {
  const file = join(dir, 'program');
  writeFileSync(file, `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
  return file;
}

/** One that prints this answer and ends with this code. */
const answers = (dir, answer, code = 0) => standIn(dir, `echo '${JSON.stringify(answer)}'\nexit ${code}`);

// None of the tests depends on a built program, or reads the dev's own database. This one says what project() left
// in the nearest .planning above the folder, and the defaults where there's nothing.
const PROGRAM_ROOT = mkdtempSync(join(tmpdir(), 'cad-guard-'));
after(() => rmSync(PROGRAM_ROOT, { recursive: true, force: true }));
const SEAM = { CADENCE_TEST_SEAM: '1', CADENCE_PROGRAM: standIn(PROGRAM_ROOT, `dir=$2
while [ "$dir" != / ]; do
  [ -f "$dir/.planning/answer" ] && exec cat "$dir/.planning/answer"
  dir=$(dirname "$dir")
done
echo '${JSON.stringify(DEFAULTS)}'`) };

/** Feed the hook a raw stdin payload; return trimmed stdout. */
function guardRaw(input, env = {}) {
  return execFileSync('node', [GUARD], {
    encoding: 'utf8',
    input,
    // the push rail reads git config, so the dev's own ~/.gitconfig stays out of it
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      ...SEAM, ...env },
  }).trim();
}

/** Feed the hook a PreToolUse payload; return everything it printed, parsed, or null. */
function printed(command, cwd, env) {
  const stdout = guardRaw(JSON.stringify({ tool_input: { command }, cwd }), env);
  return stdout ? JSON.parse(stdout) : null;
}

/** The same, for the decision alone. */
function guard(command, cwd, env) {
  return printed(command, cwd, env)?.hookSpecificOutput ?? null;
}

/** A git repo on `branch` with one commit and no .planning dir, made in `dir`. */
function repository(dir, branch) {
  git(['-C', dir, 'init', '-q', '-b', branch]);
  writeFileSync(join(dir, 'f.txt'), 'x');
  git(['-C', dir, 'add', '.']);
  git(['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t',
    'commit', '-q', '-m', 'init']);
  return dir;
}

/** A Cadence project fixture: git repo on `branch` with a .planning dir, and the settings that count there when some are set. */
function project(t, branch, settings) {
  const dir = repository(tmp(t, 'cad-guard-repo-'), branch);
  mkdirSync(join(dir, '.planning'), { recursive: true });
  if (settings) writeFileSync(join(dir, '.planning', 'answer'), JSON.stringify({ ...DEFAULTS, ...settings }));
  return dir;
}

// --- Scope. -----------------------------------------------------------------

test('the guard leaves an unstamped planning folder byte-identical and exits 0', (t) => {
  const root = project(t, 'main', { on_protected: 'ask' });
  const dir = join(root, '.planning');
  const before = treeOf(dir);
  for (const command of ['git commit -m x', 'git push origin main', 'ls']) {
    const r = spawnSync('node', [GUARD], {
      encoding: 'utf8',
      input: JSON.stringify({ tool_input: { command }, cwd: root }),
      env: { ...process.env, ...SEAM },
    });
    assert.equal(r.status, 0, command);
  }
  assert.deepEqual(treeOf(dir), before);
});

test('silent outside a Cadence project', (t) => {
  const dir = tmp(t, 'cad-guard-plain-');
  assert.equal(guard('git push origin main', dir), null);
});

test('silent for non-git commands inside a project', (t) => {
  assert.equal(guard('ls -la', project(t, 'main')), null);
});

test('guard applies from a subdirectory of the project (walk-up)', (t) => {
  const dir = project(t, 'main');
  const sub = join(dir, 'src', 'deep');
  mkdirSync(sub, { recursive: true });
  const d = guard('git commit -m "x"', sub);
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /protected/);
});

test('a push from a repository inside a project asks, and nothing else there does', (t) => {
  // A repo without .planning of its own, under a folder that has one.
  const outer = tmp(t, 'cad-guard-outer-');
  mkdirSync(join(outer, '.planning'));
  const inner = join(outer, 'other-repo');
  mkdirSync(inner);
  git(['-C', inner, 'init', '-q', '-b', 'main']);
  assert.equal(guard('git push origin main', inner)?.permissionDecision, 'ask');
  for (const command of ['git push origin feat', 'git commit -m x', 'git merge feat', 'gh pr create']) {
    assert.equal(guard(command, inner), null, command);
  }
});

// --- Rail 3: never auto-push. -----------------------------------------------

// The push guard walks past any .git, a linked file or a clone's directory, up to a .planning.

test('git push from a linked worktree beneath the project asks', (t) => {
  const dir = project(t, 'main');
  const wt = join(dir, '.claude', 'worktrees', 'agent-x');
  git(['-C', dir, 'worktree', 'add', '-q', '-b', 'agent-x', wt]);
  const d = guard('git push origin agent-x:main', wt);
  assert.notEqual(d, null);
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /Of Cadence, only \/cad-release pushes\. Approve only if you are deliberately publishing\./);
  assert.equal(guard('git push origin agent-x', wt), null);
});

test('git push from a submodule beneath the project asks', (t) => {
  const dir = project(t, 'main');
  const sub = tmp(t, 'cad-guard-sub-');
  git(['-C', sub, 'init', '-q', '-b', 'main']);
  writeFileSync(join(sub, 's.txt'), 's');
  git(['-C', sub, 'add', '.']);
  git(['-C', sub, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init']);
  // git 2.38.1+ refuses a local-path submodule clone unless the file transport
  // is allowed for this one call.
  git(['-C', dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub']);
  // a submodule's checkout is a detached HEAD, so the push names the protected branch it reaches
  const d = guard('git push origin x:main', join(dir, 'vendor', 'sub'));
  assert.notEqual(d, null);
  assert.equal(d.permissionDecision, 'ask');
});

test('a worktree created OUTSIDE the project stays unguarded (D-03)', (t) => {
  const dir = project(t, 'main');
  const wt = join(tmp(t, 'cad-guard-away-'), 'wt');
  git(['-C', dir, 'worktree', 'add', '-q', '-b', 'away', wt]);
  assert.equal(guard('git push origin x', wt), null);
});

test('a commit from a linked worktree is judged exactly as before: silent', (t) => {
  // The commit rail keeps its own lookup, so it does not start judging worktree
  // commits even on a branch the project lists as protected.
  const dir = project(t, 'main', { protected_branches: ['agent-x'] });
  const wt = join(dir, '.claude', 'worktrees', 'agent-x');
  git(['-C', dir, 'worktree', 'add', '-q', '-b', 'agent-x', wt]);
  assert.equal(guard('git commit -m x', wt), null);
});

test('a push asks only when it reaches a protected branch', (t) => {
  const dir = project(t, 'feature');
  assert.equal(guard('git push origin feature', dir), null);
  const d = guard('git push origin feature:main', dir);
  assert.equal(d.hookEventName, 'PreToolUse'); // the harness routes on this
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /Of Cadence, only \/cad-release pushes\. Approve only if you are deliberately publishing\./);
});

test('compound command still catches the push half', (t) => {
  const d = guard('git add . && git push', project(t, 'main'));
  assert.equal(d.permissionDecision, 'ask');
});

test('global git options are skipped when finding the subcommand', (t) => {
  const d = guard('git -C . -c user.name=t push origin x:main', project(t, 'feature'));
  assert.equal(d.permissionDecision, 'ask');
});

test('git stash push is not a publish (the verb is stash)', (t) => {
  assert.equal(guard('git stash push -m wip', project(t, 'main')), null);
});

test('push as an argument or inside quotes never fires the rail', (t) => {
  const p = project(t, 'main');
  assert.equal(guard('git log --grep "push"', p), null);
  assert.equal(guard('git log --grep push', p), null);
  assert.equal(guard('echo "git push"', p), null);
});

// --- Rail 1: the protected-branch commit guard, the only deny surface. ------

test('commit on a protected branch asks by default, silent on a task branch', (t) => {
  const d = guard('git commit -m "x"', project(t, 'main'));
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /protected/);
  assert.equal(guard('git commit -m "x"', project(t, 'improve/thing')), null);
});

test('a merge into an agile release branch is neither asked about nor refused, and a merge into main still is (D-09)', (t) => {
  const release = project(t, 'release/v5.0');
  assert.equal(guard('git merge cadence/sprint-1', release), null);
  assert.equal(guard('git merge main', release), null);
  assert.equal(guard('git merge cadence/fix-login', project(t, 'main')).permissionDecision, 'ask');
});

test('git.on_protected=refuse denies; =allow stays silent', (t) => {
  const refuse = guard('git commit -m "x"',
    project(t, 'main', { on_protected: 'refuse' }));
  assert.equal(refuse.permissionDecision, 'deny');
  assert.equal(guard('git commit -m "x"',
    project(t, 'main', { on_protected: 'allow' })), null);
});

test('custom protected_branches list is honored', (t) => {
  const d = guard('git commit -m "x"',
    project(t, 'release', { protected_branches: ['release'] }));
  assert.equal(d.permissionDecision, 'ask');
  assert.equal(guard('git commit -m "x"',
    project(t, 'main', { protected_branches: ['release'] })), null);
});

test('a commit message naming the push rail is a commit, not a push', (t) => {
  // Only the verb is read, so `push` as message content cannot reach rail 3.
  const d = guard('git commit -m "fix the push rail"',
    project(t, 'main', { on_protected: 'refuse' }));
  assert.equal(d.permissionDecision, 'deny');
  assert.match(d.permissionDecisionReason, /protected branch/);
});

// The deny gate is GONE, and this is the suite that replaces it. Detection used
// to be any-position - a wide reader saw `rg -t sh "git commit"` as a commit -
// so a SECOND rule had to narrow refusal back to command position, and that
// rule had an enumerated prefix set three review rounds kept finding new
// members of. Anchoring detection to the command word makes every row below
// silent up front, so there is one rule where there were two and no
// enumeration to maintain.
test('a mention or a read-only search is silent, so no deny gate is needed', (t) => {
  const p = project(t, 'main', { on_protected: 'refuse' });
  for (const command of [
    'rg -n "git push" .',
    'rg -t sh "git commit"',
    'grep git commit',
    'command -v git commit',
    'echo "git commit"',
    'echo git commit',
  ]) {
    assert.equal(guard(command, p), null, command);
  }
});

// --- The accepted cost of deleting the tokenizer. ---------------------------

// Each row below REALLY CAN run git and is now silent. They are here as a
// pinned, deliberate list rather than as an absence, so the trade stays visible
// and a future reader does not mistake any of them for an oversight. The
// tokenizer that saw them cost 840 lines, an escape surface that never stopped
// producing findings, and a hook OOM that failed OPEN. references/git-publish.md rail 3
// and the docs/history/CHANGELOG-v1-v2.md entry that removed the parser carry the same list.
test('shapes the anchored reader declines to see (stated cost, not an oversight)', (t) => {
  const p = project(t, 'feature', { on_protected: 'refuse' });
  for (const command of [
    'bash -c "git push origin main"',           // shell wrapper
    'sh -c \'git push origin main\'',
    'eval git push origin main',
    '$(git push origin main)',                  // command substitution
    '`git push origin main`',
    '(git push origin main)',                   // subshell
    'sudo git push origin main',                // transparent prefix
    'timeout 60 git push origin main',
    'xargs git push',
    'env -S "git push origin main"',
    'ssh host "git push origin main"',          // always was out of grammar
    'git -C "my repo" push origin main',        // quoted path with a space
    'git \\\n  push origin main',               // line continuation
  ]) {
    assert.equal(guard(command, p), null, command);
  }
});

// --- Failure posture: a broken or overloaded guard never blocks work. -------

test('malformed stdin exits 0 with no output (guard never blocks work)', () => {
  assert.equal(guardRaw('not json {'), '');
});

test('payload without a command stays silent inside a project', (t) => {
  const dir = project(t, 'main');
  assert.equal(guardRaw(JSON.stringify({ tool_input: {}, cwd: dir })), '');
});

test('commit guard degrades silently when .planning has no git repo', (t) => {
  // planningRoot finds the project, but `git rev-parse` fails - the guard
  // must swallow that and never block (a broken guard blocks nothing).
  const dir = tmp(t, 'cad-guard-norepo-');
  mkdirSync(join(dir, '.planning'));
  assert.equal(guard('git commit -m "x"', dir), null);
});

test('detached HEAD is not a protected branch (rev-parse says HEAD)', (t) => {
  const dir = project(t, 'main');
  git(['-C', dir, 'checkout', '-q', '--detach']);
  assert.equal(guard('git commit -m "x"', dir), null);
});

test('the payload size that OOMed the deleted reader still decides', (t) => {
  // The deleted reader was O(K x N) in memory and aborted (SIGABRT, no stdout)
  // at 280KB. This hook FAILS OPEN, so that abort let a real push run
  // unprompted - the guard's worst failure mode reached by its own input. Here
  // the same size decides normally, through the real hook.
  const p = project(t, 'feature');
  const big = 'git clean -fd; '.repeat(24000) + 'git push origin main';
  assert.ok(big.length > 280_000, 'fixture must exceed the measured OOM point');
  const d = guard(big, p);
  assert.notEqual(d, null);
  assert.equal(d.permissionDecision, 'ask');
});

// --- The commit rail follows `-C` to the repository the commit lands in. ----

/** A plain git repo, not a Cadence project, on `branch`. */
function scratch(t, branch) {
  const dir = tmp(t, 'cad-guard-scratch-');
  git(['-C', dir, 'init', '-q', '-b', branch]);
  return dir;
}

test('-C into a scratch repo on main is silent, even from a project on main', (t) => {
  const s = scratch(t, 'main');
  assert.equal(guard(`git -C ${s} commit -q --allow-empty -m base`, project(t, 'main')), null);
  assert.equal(guard(`git -C "${s}" commit -m x`, project(t, 'main')), null);
  assert.equal(guard(`git -C '${s}' commit -m x`, project(t, 'main')), null);
});

test('-C into a Cadence project on main asks, from a project on a task branch', (t) => {
  const target = project(t, 'main');
  const d = guard(`git -C ${target} commit -m x`, project(t, 'improve/thing'));
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /"main" is a protected branch/);
});

test('-C into a project on a task branch is silent, from a project on main', (t) => {
  const target = project(t, 'improve/thing');
  assert.equal(guard(`git -C ${target} commit -m x`, project(t, 'main')), null);
});

test('-C applies cumulatively, as git applies it', (t) => {
  const target = project(t, 'main');
  const d = guard(`git -C ${dirname(target)} -C ${target.slice(dirname(target).length + 1)} commit -m x`,
    project(t, 'improve/thing'));
  assert.equal(d.permissionDecision, 'ask');
});

test('an unresolvable -C keeps reading the session directory, and says so', (t) => {
  const d = guard('git -C "$S" commit -m x', project(t, 'main'));
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /cannot tell which repository `git -C "\$S"` commits in/);
  assert.match(d.permissionDecisionReason, /"main" is a protected branch/);
  // No new prompt: the same command from a task branch stays silent, as before.
  assert.equal(guard('git -C "$S" commit -m x', project(t, 'improve/thing')), null);
  assert.equal(guard('git -C ~/x commit -m x', project(t, 'improve/thing')), null);
});

test('-C into a Cadence project is policed even from outside any project', (t) => {
  const target = project(t, 'main');
  const outside = tmp(t, 'cad-guard-outside-');
  const d = guard(`git -C ${target} commit -m x`, outside);
  assert.equal(d.permissionDecision, 'ask');
  // and a push into it is judged there too, the way the commit rail follows -C
  assert.equal(guard(`git -C ${target} push`, outside).permissionDecision, 'ask');
});

test('several commits in one command: a deny beats an ask', (t) => {
  const refuse = project(t, 'main', { on_protected: 'refuse' });
  const d = guard(`git commit -m a && git -C ${refuse} commit -m b`, project(t, 'main'));
  assert.equal(d.permissionDecision, 'deny');
});

// --- The bypass: git.guard_bypass turns the push and commit rails off. ---

test('with the bypass on, a push and a commit say nothing, and a merge and a request still ask', (t) => {
  const dir = project(t, 'main', { guard_bypass: true });
  for (const command of ['git push origin main', 'git commit -m x']) assert.equal(guard(command, dir), null, command);
  for (const command of ['git merge feat', 'gh pr create', 'gh pr merge 5']) {
    assert.equal(guard(command, dir)?.permissionDecision, 'ask', command);
  }
  const refused = project(t, 'main', { guard_bypass: true, on_protected: 'refuse' });
  assert.equal(guard('git commit -m x', refused), null);
  assert.equal(guard('git merge feat', refused).permissionDecision, 'deny');
});

// --- The request and merge rails: what the bypass leaves on (E-03-2). ---------

const OPENS_AND_MERGES = ['gh pr create --fill', 'gh pr merge 5', 'glab mr create', 'glab mr merge 5',
  'tea pr create', 'tea pulls merge 3'];

test('a request opened or merged from Bash asks', (t) => {
  const dir = project(t, 'feat');
  for (const command of OPENS_AND_MERGES) {
    const d = guard(command, dir);
    assert.equal(d?.permissionDecision, 'ask', command);
    assert.match(d.permissionDecisionReason, /pull or merge request/);
  }
});

test('a request rail stays silent on a view, a mention, a script, and outside a project', (t) => {
  const dir = project(t, 'main');
  for (const command of ['gh pr view 5', 'gh pr list', 'glab mr view 5', 'echo "gh pr merge"',
    'node scripts/publish.mjs merge --dir . --forge github']) {
    assert.equal(guard(command, dir), null, command);
  }
  assert.equal(guard('gh pr merge 5', tmp(t, 'cad-guard-plain-')), null);
});

test('the request rail says whether it opens or merges, and which command line', (t) => {
  const dir = project(t, 'feat');
  assert.equal(guard('gh pr create --fill', dir).permissionDecisionReason,
    'Cadence rail: this opens a pull or merge request (gh). Approve only if you mean to open it yourself now.');
  assert.equal(guard('gh pr merge 5', dir).permissionDecisionReason,
    'Cadence rail: this merges a pull or merge request (gh). Approve only if you mean to merge it yourself now.');
});

test('git merge onto a protected branch asks, and onto a task branch is silent', (t) => {
  const onMain = project(t, 'main');
  const d = guard('git merge feat', onMain);
  assert.equal(d.permissionDecision, 'ask');
  assert.match(d.permissionDecisionReason, /"main" is a protected branch[\s\S]*approve to merge here/);
  assert.equal(guard('git merge feat', project(t, 'feat2')), null);
});

test('git merge follows on_protected', (t) => {
  const refused = project(t, 'main', { on_protected: 'refuse' });
  assert.equal(guard('git merge feat', refused).permissionDecision, 'deny');
  assert.equal(guard('git merge feat', project(t, 'main', { on_protected: 'allow' })), null);
});

test('across the rails a deny beats an ask: a request ask does not hide a refused commit', (t) => {
  const dir = project(t, 'main', { on_protected: 'refuse' });
  assert.equal(guard('gh pr create --fill && git commit -m x', dir).permissionDecision, 'deny');
  assert.equal(guard('git push origin feat && git merge feat', dir).permissionDecision, 'deny');
});

test('git merge --abort and --quit land nothing, so a refused protected branch still lets them run; --continue is judged', (t) => {
  const dir = project(t, 'main', { guard_bypass: true, on_protected: 'refuse' });
  assert.equal(guard('git merge --abort', dir), null);
  assert.equal(guard('git merge --quit', dir), null);
  assert.equal(guard('git merge --continue', dir).permissionDecision, 'deny');
});

// --- The push rail asks only where a protected branch can be reached (E-03-3). ---

test('a push of a work branch or a tag is silent; one that can reach a protected branch asks', (t) => {
  const feat = project(t, 'feat');
  for (const command of ['git push -u origin feat', 'git push origin v4.5.0', 'git push origin HEAD', 'git push --tags']) {
    assert.equal(guard(command, feat), null, command);
  }
  for (const command of ['git push origin feat:main', 'git push --all', 'git push origin +feat:refs/heads/main',
    'git push origin --delete main', 'git push -o ci.skip origin feat:main']) {
    assert.equal(guard(command, feat)?.permissionDecision, 'ask', command);
  }
  const main = project(t, 'main');
  for (const command of ['git push', 'git push origin', 'git push origin HEAD']) {
    assert.equal(guard(command, main)?.permissionDecision, 'ask', command);
  }
  assert.equal(guard('git push origin feat', main), null);
});

test('a push stays quiet only on plain words: a quote, an expansion, a glob or @ in a refspec asks', (t) => {
  const feat = project(t, 'feat');
  for (const command of ['git push origin "feat:main"', "git push origin 'HEAD:main'", 'git push origin "main"',
    'git push origin refs/heads/*:refs/heads/*', 'git push origin :', 'git push origin "feat:$B"', 'git push origin $R:feat',
    'git push "--all" origin', 'git push origin "feat"', 'git push --branches', 'git push --mirr', 'git push --al origin',
    'git push origin feat:heads/main', 'git push origin heads/main', 'git push origin @:main']) {
    assert.equal(guard(command, feat)?.permissionDecision, 'ask', command);
  }
  for (const command of ['git push --no-all origin feat', 'git push origin @', 'git push --force-with-lease=feat:abc origin feat']) {
    assert.equal(guard(command, feat), null, command);
  }
});

test('a push asks when an earlier command, a global option or a -C it cannot follow can move where it lands', (t) => {
  const feat = project(t, 'feat');
  const main = project(t, 'main');
  for (const command of ['git checkout main && git push', 'git switch main && git push origin HEAD',
    'git config remote.origin.push HEAD:main && git push origin', `cd ${main} && git push`, 'npm test && git push',
    'git -C $R push origin', `git --git-dir=${main}/.git push origin HEAD`, `git --git-dir ${main}/.git push origin HEAD`,
    'git -c user.name=x push origin feat:other']) {
    assert.equal(guard(command, feat)?.permissionDecision, 'ask', command);
  }
  for (const command of ['git add -A && git commit -m "fix it" && git push', 'git pull --rebase && git push origin feat',
    `git -C ${feat} push origin feat`, 'git status; git push -u origin feat']) {
    assert.equal(guard(command, feat), null, command);
  }
});

test('a push whose destination git config picks asks when the config can send it to a protected branch', (t) => {
  const upstream = project(t, 'feat');
  git(['-C', upstream, 'config', 'push.default', 'upstream']);
  assert.match(guard('git push origin feat', upstream)?.permissionDecisionReason ?? '', /push\.default=upstream/);
  assert.equal(guard('git push', upstream)?.permissionDecision, 'ask');
  assert.equal(guard('git push origin feat:feat', upstream), null);
  const mapped = project(t, 'feat');
  git(['-C', mapped, 'config', 'remote.origin.push', 'refs/heads/feat:refs/heads/main']);
  assert.match(guard('git push -u origin feat', mapped)?.permissionDecisionReason ?? '', /remote\.origin\.push/);
  const mirror = project(t, 'feat');
  git(['-C', mirror, 'config', 'remote.origin.mirror', 'true']);
  assert.match(guard('git push origin', mirror)?.permissionDecisionReason ?? '', /remote\.origin\.mirror/);
  assert.equal(guard('git push origin feat:feat', mirror), null);
  const current = project(t, 'feat');
  git(['-C', current, 'config', 'push.default', 'current']);
  assert.equal(guard('git push', current), null);
  const plain = project(t, 'feat');
  assert.match(guard('git -c push.default=matching push origin', plain)?.permissionDecisionReason ?? '', /carries git -c/);
});

// --- The commit and merge rails read what runs before them (E-03-4). ----------

test('a commit or merge after a command that can move the branch or the repository asks', (t) => {
  const feat = project(t, 'feat');
  const main = project(t, 'main');
  for (const command of ['git switch main && git merge feat', 'git switch main && git commit -m x',
    'git checkout main; git merge feat', `cd ${main} && git commit -m x`, 'cd && git commit -m x', 'cd - && git commit -m x',
    'cd $D && git commit -m x', 'pushd x && git commit -m x', 'gh pr checkout 5 && git commit -m x']) {
    assert.equal(guard(command, feat)?.permissionDecision, 'ask', command);
  }
  assert.match(guard('git switch main && git commit -m x', feat).permissionDecisionReason, /comes after a command/);
});

test('a cd is followed only when it surely ran and its path is absolute, and a wrapped switch still counts', (t) => {
  const feat = project(t, 'feat');
  const main = project(t, 'main');
  for (const command of [`cd ${feat} || git commit -m x`, `cd ${feat} & git commit -m x`,
    `cd ${feat} | git commit -m x`, 'cd nosuch; git commit -m x', `true || cd ${feat} && git commit -m x`,
    `echo x | cd ${feat} && git commit -m x`, `CDPATH=${dirname(feat)}; cd ${basename(feat)} && git commit -m x`]) {
    assert.equal(guard(command, main)?.permissionDecision, 'ask', command);
  }
  assert.equal(guard(`x; cd ${feat} && git commit -m x`, main), null);
  assert.equal(guard('env git switch main && git merge feat', feat)?.permissionDecision, 'ask');
  for (const command of ['(git switch main) && git commit -m x', '{ git switch main; } && git commit -m x',
    'command git switch main && git commit -m x', 'bash -c "git checkout main" && git merge feat']) {
    assert.equal(guard(command, feat)?.permissionDecision, 'ask', command);
  }
  for (const command of ['[ -n "$(git status --porcelain)" ] && git commit -m x',
    '[ "$(git cat-file blob HEAD:x)" = y ] || git commit -m x', '{ git add .; } && git commit -m x']) {
    assert.equal(guard(command, feat), null, command);
  }
});

test('a cd to a folder that exists is followed past a ; or a new line', (t) => {
  const feat = project(t, 'feat');
  const main = project(t, 'main');
  for (const after of ['; ', '\n']) {
    assert.equal(guard(`cd ${feat}${after}git commit -m x`, feat), null);
    assert.equal(guard(`cd ${main}${after}git commit -m x`, feat)?.permissionDecision, 'ask');
    assert.equal(guard(`cd ${feat}/nosuch${after}git commit -m x`, feat)?.permissionDecision, 'ask');
    assert.equal(guard(`cd ${feat}${after}git switch main; git commit -m x`, feat)?.permissionDecision, 'ask');
  }
});

test('a second commit in one command lands on the same branch as the first', (t) => {
  const command = 'git commit -m x a; git show --stat HEAD; git commit -m y b';
  assert.equal(guard(command, project(t, 'feat')), null);
  assert.equal(guard(command, project(t, 'main'))?.permissionDecision, 'ask');
});

test('the moved-branch ask is judged in the project the commit lands in, not the session directory', (t) => {
  const feat = project(t, 'feat');
  const plain = tmp(t, 'cad-guard-plain-');
  assert.equal(guard(`cd ${feat} && git switch main && git commit -m x`, plain)?.permissionDecision, 'ask');
  assert.equal(guard(`git -C ${feat} switch main && git -C ${feat} commit -m x`, plain)?.permissionDecision, 'ask');
  assert.equal(guard('git switch main && git commit -m x', plain), null);
});

test('a commit or merge after a plain cd, a stage or a read, or any other command lands where it is judged', (t) => {
  const feat = project(t, 'feat');
  const main = project(t, 'main');
  assert.equal(guard(`cd ${feat} && git commit -m x`, main), null);
  for (const command of ['set -- a && git add -A -- "$@" && git commit -m x -- "$@"', 'npm test && git merge feat2',
    'git add -A && git rm x && git commit -m y', 'git status; git diff && git commit -m x']) {
    assert.equal(guard(command, feat), null, command);
  }
  // Cadence's own record commit, shaped as agile-build.md section 8 runs it
  const record = "set -- 'a.md'\n[ -d 'b' ] && set -- \"$@\" 'b'\nfor f in c d; do [ -f \"$f\" ] && set -- \"$@\" \"$f\"; done\n"
    + 'git add -A -- "$@"\ngit commit -m "docs: record" -- "$@"';
  assert.equal(guard(record, feat), null);
  assert.equal(guard(record, main)?.permissionDecision, 'ask');
});

test('the bypass and on_protected allow turn the moved-branch ask off where they turn the rail off', (t) => {
  const dir = project(t, 'feat', { guard_bypass: true });
  assert.equal(guard('git switch main && git commit -m x', dir), null);
  assert.equal(guard('git switch main && git merge feat', dir)?.permissionDecision, 'ask');
  const allow = project(t, 'feat', { on_protected: 'allow' });
  assert.equal(guard('git switch main && git merge feat', allow), null);
  assert.equal(guard('git switch main && git commit -m x', tmp(t, 'cad-guard-plain-')), null);
});

test('a commit on a protected branch still asks after the push rail narrowed', (t) => {
  assert.equal(guard('git commit -m x', project(t, 'main')).permissionDecision, 'ask');
  assert.equal(guard('git commit -m x', project(t, 'feat')), null);
});

// --- A project only version 7 knows: no .planning, and the program says so. --

/** The env where the program says the folder is in the project at `folder`, in its own repository or one inside it. */
function knows(t, folder, isOwn, settings = {}) {
  const answer = { ...DEFAULTS, project: { folder: realpathSync(folder), is_own_repository: isOwn }, ...settings };
  return { CADENCE_PROGRAM: answers(tmp(t, 'cad-guard-program-'), answer) };
}

const NOT_BUILT = { CADENCE_PROGRAM: join(PROGRAM_ROOT, 'not-built') };

test('in a project without .planning, a push that can reach a protected branch asks', (t) => {
  const dir = repository(tmp(t, 'cad-guard-v7-'), 'main');
  const known = knows(t, dir, true);
  assert.equal(guard('git push origin main', dir, known)?.permissionDecision, 'ask');
  assert.equal(guard('git push origin feat', dir, known), null);

  // a linked worktree inside some other project goes by its own project's list
  const wt = join(project(t, 'main'), 'wt');
  git(['-C', dir, 'worktree', 'add', '-q', '-b', 'side', wt]);
  const own = knows(t, wt, true, { protected_branches: ['trunk'] });
  assert.match(guard('git push origin trunk', wt, own)?.permissionDecisionReason ?? '', /protected branch "trunk"/);

  // saved in a folder under a .planning one with no .git of its own: its list counts
  const component = join(project(t, 'main'), 'component');
  mkdirSync(component);
  const nested = knows(t, component, true, { protected_branches: ['stable'] });
  assert.match(guard('git push origin stable:stable', component, nested)?.permissionDecisionReason ?? '', /protected branch "stable"/);

  const refusal = { ok: false, reason: 'database', detail: 'the database is locked', hint: 'try again' };
  const refuses = { CADENCE_PROGRAM: answers(tmp(t, 'cad-guard-program-'), refusal, 1) };
  const { on_protected: _, ...older } = DEFAULTS;
  const lacks = { CADENCE_PROGRAM: answers(tmp(t, 'cad-guard-program-'), older) };
  for (const [env, why] of /** @type {[object, RegExp][]} */ ([[NOT_BUILT, /not-built isn't there, so run cargo build --release/],
    [refuses, /the database is locked/], [lacks, /the program gave no answer/]])) {
    const d = guard('git push origin feat', dir, env);
    assert.equal(d?.permissionDecision, 'ask');
    assert.match(d.permissionDecisionReason, /couldn't check whether this push can reach a protected branch/);
    assert.match(d.permissionDecisionReason, why);
  }
});

test('in a project without .planning, a commit or merge on a protected branch follows git.on_protected', (t) => {
  const dir = repository(tmp(t, 'cad-guard-v7-'), 'main');
  for (const command of ['git commit -m x', 'git merge feat']) {
    for (const [setting, decision] of [['ask', 'ask'], ['refuse', 'deny'], ['allow', undefined]]) {
      const env = knows(t, dir, true, { on_protected: setting });
      assert.equal(guard(command, dir, env)?.permissionDecision, decision, `${command} on ${setting}`);
    }
    const unchecked = printed(command, dir, NOT_BUILT);
    assert.equal(unchecked.hookSpecificOutput, undefined);
    assert.match(unchecked.systemMessage, /wasn't checked for a protected branch: .*isn't there/);
  }
  // the line goes along with what another part of the command asks about
  const both = printed('git commit -m x && git push', dir, NOT_BUILT);
  assert.equal(both.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(both.systemMessage, /this commit wasn't checked/);
});

test('in a project without .planning, opening or merging a request asks', (t) => {
  const dir = repository(tmp(t, 'cad-guard-v7-'), 'feat');
  for (const command of ['gh pr create', 'gh pr merge 5']) {
    for (const env of [knows(t, dir, true), NOT_BUILT]) {
      const d = guard(command, dir, env);
      assert.equal(d?.permissionDecision, 'ask', command);
      assert.match(d.permissionDecisionReason, /pull or merge request \(gh\)/);
    }
  }
  assert.match(guard('gh pr merge 5', dir, NOT_BUILT).permissionDecisionReason,
    /this merges .*couldn't check whether it's for one of its projects.*mean to merge/);
});

test('in a repository inside a project the guard covers pushes and nothing else', (t) => {
  const dir = repository(tmp(t, 'cad-guard-v7-'), 'main');
  mkdirSync(join(dir, 'tests'));
  const inner = repository(join(dir, 'tests'), 'trunk');
  const env = knows(t, dir, false, { protected_branches: ['trunk'] });
  assert.equal(guard('git push origin trunk', inner, env)?.permissionDecision, 'ask');
  for (const command of ['git push origin main', 'git commit -m x', 'git merge feat', 'gh pr create']) {
    assert.equal(printed(command, inner, env), null, command);
  }
});

test('a .planning folder inside a project goes by the settings of the project around it', (t) => {
  const dir = repository(tmp(t, 'cad-guard-v7-'), 'main');
  mkdirSync(join(dir, 'tests', '.planning'), { recursive: true });
  const inner = repository(join(dir, 'tests'), 'trunk');
  const env = knows(t, dir, false, { protected_branches: ['trunk'], on_protected: 'refuse' });
  assert.match(guard('git push origin trunk', inner, env)?.permissionDecisionReason ?? '', /protected branch "trunk"/);
  for (const command of ['git commit -m x', 'git merge feat']) {
    assert.equal(guard(command, inner, env)?.permissionDecision, 'deny', command);
  }
});

test('in a .planning folder, a push, a commit and a merge all ask when the program cannot answer', (t) => {
  const dir = project(t, 'feat');
  for (const verb of ['commit', 'merge']) {
    const { permissionDecision, permissionDecisionReason } = guard(`git ${verb} -m x`, dir, NOT_BUILT);
    assert.equal(permissionDecision, 'ask');
    assert.match(permissionDecisionReason, new RegExp(`^Cadence rail: this ${verb} wasn't checked for a protected branch: `
      + `.*isn't there.*\\. Approve only if you mean to ${verb} here\\.$`));
  }
  const push = guard('git push origin feat', dir, NOT_BUILT);
  assert.equal(push.permissionDecision, 'ask');
  assert.match(push.permissionDecisionReason, /couldn't check whether this push can reach a protected branch: .*isn't there/);
});
