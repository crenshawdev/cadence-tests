import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, sprintsDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { readRange } from '../cadence-core/bin/lib/agile-git.mjs';
import { WHO, answerSetup, ignoreScratch, scratch } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const NEXT = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'next.md'), 'utf8');
const REFINE = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'refine.md'), 'utf8');
const SKILL = readFileSync(join(ROOT, 'skills', 'cad-next', 'SKILL.md'), 'utf8');

/** One of refine.md's steps, by its name. */
const step = (name) => {
  const m = new RegExp(`<step name="${name}">([\\s\\S]*?)</step>`).exec(REFINE);
  assert.ok(m, `refine.md has no step ${name}`);
  return m[1];
};
const flat = (s) => s.replace(/\s+/g, ' ');
const branch = readFileSync(join(ROOT, 'cadence-core', 'references', 'release-branch.md'), 'utf8');
const backlog = readFileSync(join(ROOT, 'skills', 'cad-backlog', 'SKILL.md'), 'utf8');
const commands = readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8');

test('one approval covers the count, sizes and cost of the proposed stories before any write', () => {
  const ask = step('ask');
  assert.equal(REFINE.match(/- question:/g).length, 1);
  assert.match(flat(ask), /size[^]*costs money[^]*runs[^]*question:.*\{the stories\}.*\{count\}.*\{N\}.*approve/i);
  assert.match(REFINE, /<step name="ask">[^]*<step name="write">/);
  const before = REFINE.slice(0, REFINE.indexOf('<step name="ask">'));
  assert.deepEqual(before.match(/backlog cut|story (?:edit|split|move|unhold)\b/g) ?? [], []);
});

test('the cut payload names the accepted story fields and numbers local dependencies from one', () => {
  const write = step('write');
  const story = JSON.parse(write.match(/```json\s+([^]*?)```/)[1]);
  assert.deepEqual(Object.keys(story).sort(), ['acceptance', 'builds_on', 'delivers', 'files', 'requirements', 'size']);
  assert.match(write, /builds_on[^]*counted from 1/);
  assert.match(write, /backlog cut --id <item> --payload <file>[^]*"stories": \[<story>/);
});

test('refinement uses only backlog and story calls, then reads the next step', () => {
  const calls = [...REFINE.matchAll(/agile\.mjs"? ([^`\n]+)/g)].map(m => m[1]);
  assert.deepEqual(calls.sort(), [
    'backlog show', 'story show --id <story>', 'story unhold --id <story>',
    'backlog cut --id <item> --payload <file>', 'story edit --id <story> --payload <file>',
    'story show --id <story>', 'story split --id <story> --payload <file>',
    'story move --id <story> --to ready', 'step',
  ].sort());
  assert.match(step('report'), /agile\.mjs step/);
  assert.match(step('write'), /node "\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/bin\/agile\.mjs"/);
  assert.deepEqual(REFINE.match(/--to \S+/g), ['--to ready']);
});

test('only held ready stories need refinement and a split rechecks dependents before writing', () => {
  assert.match(step('read'), /`ready`[^]*`held`[^]*Skip the other ready/);
  assert.match(flat(step('propose')), /failed its check twice[^]*split[^]*built_on_by/);
  assert.match(flat(step('write')), /story show --id <story>[^]*built_on_by[^]*back to the proposal[^]*story split[^]*"rev"[^]*"repoint"[^]*"parts"/);
  assert.match(flat(step('write')), /not the ones[^.]*re-pointed[^]*story move/);
});

test('a failed refinement still commits saved stories under the branch guard, using only existing paths', () => {
  assert.match(flat(step('write')), /story move[^]*ok:false[^]*commit what was written[^]*end/);
  const commit = flat(step('commit'));
  assert.match(commit, /git-guard\.md[^]*only the paths that exist/);
  const paths = '.planning/agile/backlog.json .planning/agile/stories/ .planning/agile/sprints/';
  assert.ok(commit.includes(`git add -- ${paths} git commit -m "docs: refine the backlog" -- ${paths}`));
});

test('backlog commits respect commit_docs and include a migrated capture file deletion', () => {
  const capture = readFileSync(join(ROOT, 'skills', 'cad-capture', 'SKILL.md'), 'utf8');
  for (const text of [capture, backlog, step('commit')]) {
    assert.match(text, /config\.mjs" get planning\.commit_docs/);
    assert.match(flat(text), /commit_docs` is false[^]*git commit/);
    assert.match(text, /git status --porcelain -- \.planning\/agile\/backlog\.md[^]*git rm --cached --quiet --ignore-unmatch -- \.planning\/agile\/backlog\.md/);
  }
});

test('backlog edits pass a payload file and commit every affected sprint', () => {
  assert.match(backlog, /^argument-hint: .*edit <item> <done-when lines>/m);
  assert.match(backlog, /^  - Write$/m);
  assert.match(backlog, /agile\.mjs"[^]*backlog edit --id <item> --payload <file>/);
  assert.match(flat(backlog), /"done_when": \["<one line>"\][^]*Write tool[^]*\.planning\/agile\/sprints\/<n>\/sprint\.json[^]*both commands[^]*`sprints`/);
  assert.match(commands, /\/cad-backlog .*edit <item> <done-when lines>/);
});

test('next routes one step and passes the sprint to build, review and retrospective', () => {
  assert.match(SKILL, /@\$\{CLAUDE_PLUGIN_ROOT\}\/cadence-core\/workflows\/next\.md/);
  assert.deepEqual([...NEXT.matchAll(/agile\.mjs" (.+)/g)].map(m => m[1]), ['step']);
  assert.match(NEXT, /agile\.mjs" step[^]*ok:false[^.]*end[^]*<step name="act">/);
  for (const name of ['build', 'review', 'retrospective']) {
    const route = NEXT.split('\n').find(line => line.startsWith('| `' + name + '`'));
    assert.ok(route.includes('Read `${CLAUDE_PLUGIN_ROOT}/cadence-core/workflows/' + name + '.md`'), name);
    assert.match(route, /`sprint`/);
    assert.equal(NEXT.split(name + '.md').length, 2);
    assert.doesNotMatch(route, /node |agile\.mjs/);
  }
  assert.match(NEXT, /\| `nothing` .*\/cad-agile.*\/cad-capture.*\/cad-release.*End/);
});

test('refinement and sprint planning enter the release branch and recheck the next step after switching', () => {
  for (const [key, file] of [['refinement', 'refine.md'], ['sprint-planning', 'sprint-planning.md']]) {
    const route = NEXT.split('\n').find(line => line.startsWith('| `' + key + '`'));
    assert.match(route, /release's branch.*Then Read/);
    assert.ok(route.includes('`${CLAUDE_PLUGIN_ROOT}/cadence-core/workflows/' + file + '`'));
    assert.equal(NEXT.split(file).length, 2);
  }
  assert.match(flat(NEXT), /references\/release-branch\.md[^]*switched branches[^]*`step` call again[^]*another step[^]*take that one/);
  assert.match(flat(branch), /agile\.mjs" release-branch[^]*on_branch` is false[^]*git switch --no-overwrite-ignore '<branch>'[^]*refuses[^.]*end/);
});

test('only an unanswered version prompts for one, with bad or released versions retried', () => {
  assert.match(flat(branch), /release-version-unanswered[^]*suggest no version[^]*--version '<version>'[^]*space or a quote[^]*bad-version[^]*release-branch-released[^]*ask again/);
  assert.match(flat(branch), /other `ok:false`[^]*detail[^]*hint[^]*end/);
});

test('cad-next permits all three build workflows', () => {
  const tools = /allowed-tools:\n((?:  - .*\n)+)/.exec(SKILL)[1].split('\n').filter(Boolean).map((l) => l.replace(/^  - /, ''));
  assert.deepEqual(tools, ['Read', 'Write', 'Grep', 'Glob', 'AskUserQuestion', 'PushNotification', 'Task', 'Workflow', 'Workflow(cadence:build-wave)', 'Workflow(cadence:plan-wave)', 'Workflow(cadence:review-panel)']);
});

const ENV = (dir) => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO });
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env: ENV(dir) }).stdout);
let seq = 0;
const payload = (dir, body) => {
  const file = join(dirname(dir), `payload-${seq++}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
};

test('the calls next.md names, run on two items, end with four ready stories in the items\' places, each naming its item, and no sprint', (t) => {
  const dir = answerSetup(join(scratch('cad-next-', t), '.planning'));
  assert.equal(cli(dir, 'start').ok, true);
  assert.equal(cli(dir, 'epic', 'add', '--payload', payload(dir, { id: 'E-02', name: 'e', outcome: 'o' })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'in an epic', epic: 'E-02', done_when: ['it works'] })).ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'standalone' })).ok, true);
  const shown = cli(dir, 'backlog', 'show');
  assert.deepEqual(shown.record.map((e) => [e.id, e.kind]), [['BL-1', 'item'], ['BL-2', 'item']]);
  const half = (name, size, builds_on) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size, builds_on });
  for (const id of ['BL-1', 'BL-2']) {
    const cut = cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: [half(`${id} first`, 'S', []), half(`${id} second`, 'M', [1])] }));
    assert.equal(cut.ok, true, JSON.stringify(cut));
    for (const r of cut.record) assert.equal(cli(dir, 'story', 'move', '--id', r.id, '--to', 'ready').ok, true);
  }
  const done = cli(dir, 'backlog', 'show');
  assert.deepEqual(done.record.map((e) => [e.id, e.record.status, e.record.item, e.record.epic, e.record.size]), [
    ['ST-1', 'ready', 'BL-1', 'E-02', 'S'], ['ST-2', 'ready', 'BL-1', 'E-02', 'M'],
    ['ST-3', 'ready', 'BL-2', '', 'S'], ['ST-4', 'ready', 'BL-2', '', 'M'],
  ]);
  assert.equal(existsSync(sprintsDir(agileDir(dir))), false);
});

test('the calls next.md names, run in its order on a repository on main, commit refinement on the release branch and leave main where it was', (t) => {
  const dir = answerSetup(join(scratch('cad-next-branch-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  const main = git('rev-parse', 'main');
  assert.equal(cli(dir, 'start').ok, true);
  assert.equal(cli(dir, 'backlog', 'add', '--payload', payload(dir, { name: 'standalone' })).ok, true);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = cli(dir, 'release-branch');
  assert.deepEqual([release.ok, release.branch, release.on_branch], [true, 'release/v5.0', false]);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const half = (name) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
  const cut = cli(dir, 'backlog', 'cut', '--id', 'BL-1', '--payload', payload(dir, { stories: [half('first')] }));
  assert.equal(cut.ok, true, JSON.stringify(cut));
  assert.equal(cli(dir, 'story', 'move', '--id', cut.record[0].id, '--to', 'ready').ok, true);
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'release/v5.0');
  assert.equal(git('rev-parse', 'main'), main);
  assert.equal(git('rev-parse', 'release/v5.0~1'), main);
  assert.equal(cli(dir, 'release-branch').on_branch, true);
});

test('the calls next.md names, run in its order for sprint planning on a repository on main, commit the sprint on the release branch and leave main where it was', (t) => {
  const dir = answerSetup(join(scratch('cad-next-planning-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  const main = git('rev-parse', 'main');
  assert.equal(cli(dir, 'start').ok, true);
  const made = cli(dir, 'story', 'add', '--payload', payload(dir, { delivers: 'one', acceptance: ['it works'], files: ['f.mjs'], builds_on: [], size: 'S' }));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(cli(dir, 'story', 'move', '--id', made.record.id, '--to', 'ready').ok, true);
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  const release = cli(dir, 'release-branch');
  assert.deepEqual([release.ok, release.branch, release.on_branch], [true, 'release/v5.0', false]);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  // sprint-planning.md's calls and commit
  const listed = cli(dir, 'sprint', 'ready');
  assert.deepEqual(listed.stories.map((s) => s.id), [made.record.id]);
  const checked = cli(dir, 'sprint', 'ready', '--set', made.record.id);
  assert.deepEqual([checked.ok, checked.epic], [true, '']);
  const sprint = cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories }));
  assert.deepEqual([sprint.ok, sprint.record.number], [true, 1]);
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'release/v5.0');
  assert.equal(git('log', '-1', '--format=%s'), 'docs: plan sprint 1');
  assert.equal(git('rev-parse', 'main'), main);
  assert.equal(cli(dir, 'step').step, 'build');
});

test('the calls next.md, refine.md and sprint-planning.md name, run in order from epic intake on a repository on main, end with a planned sprint holding each item\'s done-when lines and the build next', (t) => {
  const dir = answerSetup(join(scratch('cad-next-whole-', t), '.planning'));
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(cli(dir, 'start').ok, true);
  const items = [{ name: 'Catalog', done_when: ['a book is listed', 'a section is browsable'] }, { name: 'Loans', done_when: ['a loan is recorded'] }];
  const intake = cli(dir, 'epic', 'intake', '--payload', payload(dir, { name: 'Lending', outcome: 'A reader can borrow a book', items }));
  assert.equal(intake.ok, true, JSON.stringify(intake));
  git('add', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  git('commit', '-q', '-m', 'docs: add epic E-01', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  // refinement
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = cli(dir, 'release-branch');
  assert.deepEqual([release.ok, release.branch, release.on_branch], [true, 'release/v5.0', false]);
  git('switch', release.branch);
  const half = (name) => ({ delivers: name, acceptance: [`${name} works`], files: [`${name}.mjs`], size: 'S', builds_on: [] });
  const shown = cli(dir, 'backlog', 'show').record.map((e) => e.id);
  assert.equal(shown.length, 2);
  for (const id of shown) {
    const cut = cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: [half(`${id} story`)] }));
    assert.equal(cut.ok, true, JSON.stringify(cut));
    assert.equal(cli(dir, 'story', 'move', '--id', cut.record[0].id, '--to', 'ready').ok, true);
  }
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  // sprint planning
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  const listed = cli(dir, 'sprint', 'ready').stories.map((s) => s.id);
  assert.equal(listed.length, 2);
  const checked = cli(dir, 'sprint', 'ready', '--set', listed.join(','));
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const sprint = cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories }));
  assert.equal(sprint.ok, true, JSON.stringify(sprint));
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  // the end state
  const last = cli(dir, 'step');
  assert.deepEqual([last.ok, last.step, last.sprint], [true, 'build', 1]);
  const planned = cli(dir, 'sprint', 'show', '--id', '1').record;
  assert.equal(planned.status, 'planned');
  assert.deepEqual(planned.done_when, shown.map((item, i) => ({ item, lines: items[i].done_when })));
  assert.deepEqual(cli(dir, 'backlog', 'show').record.filter((e) => listed.includes(e.id)), []);
  assert.deepEqual(git('branch', '--list', '--format=%(refname:short)').split('\n').sort(), ['main', 'release/v5.0']);
  assert.equal(planned.branch, '');
  for (const id of listed) assert.notEqual(cli(dir, 'story', 'show', '--id', id).record.status, 'in-progress');
  assert.equal(git('log', '-1', '--format=%s'), 'docs: plan sprint 1');
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
});

// Use real story commits and results so the second build must recover the sprint from its branch.
function runToReview(t) {
  const dir = answerSetup(join(scratch('cad-next-built-', t), '.planning'));
  const out = scratch('cad-next-out-', t);
  const root = dirname(dir);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO } }).trim();
  const ok = (got) => { assert.equal(got.ok, true, JSON.stringify(got)); return got; };
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-q', '-m', 'root');
  ok(cli(dir, 'start'));
  const items = [{ name: 'Catalog', done_when: ['a book is listed'] }, { name: 'Loans', done_when: ['a loan is recorded'] }];
  ok(cli(dir, 'epic', 'intake', '--payload', payload(dir, { name: 'Lending', outcome: 'A reader can borrow a book', items })));
  git('add', '--', '.planning/agile/epics', '.planning/agile/backlog.json');
  git('commit', '-q', '-m', 'docs: add epic E-01', '--', '.planning/agile/epics', '.planning/agile/backlog.json');

  // refinement: BL-1 becomes ST-1 and ST-2 (which builds on ST-1), BL-2 becomes ST-3
  assert.equal(cli(dir, 'step').step, 'refinement');
  const release = ok(cli(dir, 'release-branch'));
  assert.equal(release.on_branch, false);
  git('switch', release.branch);
  assert.equal(cli(dir, 'step').step, 'refinement');
  const piece = (file, size, builds_on) => ({ delivers: `the ${file} piece`, acceptance: [`${file} runs`, `${file} is exported`], files: [file], size, builds_on });
  const cuts = { 'BL-1': [piece('a.mjs', 'S', []), piece('b.mjs', 'M', [1])], 'BL-2': [piece('c.mjs', 'S', [])] };
  for (const id of cli(dir, 'backlog', 'show').record.map((e) => e.id)) {
    for (const r of ok(cli(dir, 'backlog', 'cut', '--id', id, '--payload', payload(dir, { stories: cuts[id] }))).record) ok(cli(dir, 'story', 'move', '--id', r.id, '--to', 'ready'));
  }
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: refine the backlog', '--', '.planning/agile/backlog.json', '.planning/agile/stories/');

  // sprint planning
  assert.equal(cli(dir, 'step').step, 'sprint-planning');
  assert.deepEqual(cli(dir, 'sprint', 'ready').stories.map((s) => s.id), ['ST-1', 'ST-2', 'ST-3']);
  const checked = ok(cli(dir, 'sprint', 'ready', '--set', 'ST-1,ST-2,ST-3'));
  ok(cli(dir, 'sprint', 'add', '--payload', payload(dir, { epic: checked.epic, stories: checked.stories })));
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  git('commit', '-q', '-m', 'docs: plan sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/');
  const before = { main: git('rev-parse', 'main'), release: git('rev-parse', release.branch) };
  const planned = cli(dir, 'sprint', 'show', '--id', '1').record.done_when;
  const stepOf = () => { const s = cli(dir, 'step'); return [s.ok, s.step, s.sprint]; };
  assert.deepEqual(stepOf(), [true, 'build', 1]);

  const built = {};
  const records = (n) => {
    git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    git('commit', '-q', '-m', 'docs: build sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
    return n;
  };
  /** One story's steps 6 to 10 as build.md orders them; a test can't dispatch an agent, so the plan, the commit and the result file are written here. */
  const buildStory = (id) => {
    const rec = ok(cli(dir, 'story', 'show', '--id', id)).record;
    const file = rec.files[0];
    ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'story', '--out-dir', out));
    const plan = `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n`;
    ok(cli(dir, 'story', 'edit', '--id', id, '--payload', payload(dir, { plan })));
    assert.deepEqual([ok(cli(dir, 'story', 'size', '--id', id, '--max-tasks', '4')).within, ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'executor')).ok], [true, true]);
    ok(cli(dir, 'story', 'move', '--id', id, '--to', 'in-progress'));
    ok(cli(dir, 'story', 'range', '--id', id, '--start'));
    writeFileSync(join(root, file), 'export const made = true;\n');
    git('add', '--', file);
    git('commit', '-q', '-m', `feat(1-${id}): add ${file}`);
    built[id] = git('rev-parse', 'HEAD');
    ok(cli(dir, 'story', 'range', '--id', id, '--last', 'HEAD'));
    ok(cli(dir, 'story', 'move', '--id', id, '--to', 'review'));
    ok(cli(dir, 'story', 'brief', '--id', id, '--sprint', '1', '--role', 'verifier', '--out-dir', out));
    const shown = ok(cli(dir, 'story', 'show', '--id', id)).record;
    assert.equal(shown.range.at(-1).last, built[id]);
    const verdict = { built: built[id], lines: shown.acceptance.map((line, i) => ({ line, ruling: 'pass', showed: `line ${i + 1} passed` })) };
    const done = ok(cli(dir, 'story', 'result', '--id', id, '--payload', payload(dir, verdict)));
    assert.deepEqual([done.record.status, done.failed], ['done', []]);
  };

  // the first build: the stories free of each other
  const first = ok(cli(dir, 'sprint', 'branch', '--id', '1'));
  assert.equal(first.on_branch, false);
  git('switch', first.branch);
  const wave1 = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave1.kind, wave1.sprint_status, wave1.stories.map((s) => s.id)], ['wave', 'planned', ['ST-1', 'ST-3']]);
  assert.deepEqual(wave1.left_out.map((s) => [s.id, s.waits_on]), [['ST-2', ['ST-1']]]);
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'building'));
  for (const s of wave1.stories) buildStory(s.id);
  records();
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-2').record.status, 'ready');

  // the second build starts from the release branch, where the sprint's record still reads planned
  git('switch', release.branch);
  assert.equal(cli(dir, 'sprint', 'show', '--id', '1').record.status, 'planned');
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  const second = ok(cli(dir, 'sprint', 'branch', '--id', '1'));
  assert.deepEqual([second.branch, second.on_branch, second.hint], [first.branch, false, undefined]);
  git('switch', second.branch);
  const wave2 = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave2.kind, wave2.sprint_status, wave2.stories.map((s) => s.id), wave2.left_out], ['wave', 'building', ['ST-2'], []]);
  buildStory('ST-2');
  records();
  assert.deepEqual(stepOf(), [true, 'review', 1]);
  return { dir, root, git, ok, release, first, before, built, planned, stepOf, buildStory, records };
}

test('the calls next.md, refine.md, sprint-planning.md and build.md name, run in order from epic intake through two builds, end with every story done, and the step call answering review, so the run ends with the review next', (t) => {
  const { dir, root, git, release, first, before, built } = runToReview(t);

  // the end state: every story done through the result call, with a plan, a result and its one range
  const tip = git('rev-parse', first.branch);
  for (const id of ['ST-1', 'ST-2', 'ST-3']) {
    const rec = cli(dir, 'story', 'show', '--id', id).record;
    assert.equal(rec.status, 'done', id);
    assert.match(rec.plan, /### Task 1/, id);
    assert.match(rec.result, /^1\. pass: .*\n2\. pass: /, id);
    assert.equal(rec.range.length, 1, id);
    assert.deepEqual(readRange(root, tip, rec.range[0]), { ok: true, picks: [built[id]] }, id);
  }
  const subjects = git('log', '--format=%s', `${release.branch}..${first.branch}`).split('\n').sort();
  assert.deepEqual(subjects, ['docs: build sprint 1', 'docs: build sprint 1', 'feat(1-ST-1): add a.mjs', 'feat(1-ST-2): add b.mjs', 'feat(1-ST-3): add c.mjs']);
  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git('ls-files', '--others', '--cached', '--', '*PLAN.md', '.planning/phases'), '');
  assert.deepEqual({ main: git('rev-parse', 'main'), release: git('rev-parse', release.branch) }, before);
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
});

test('COMMANDS says /cad-next refines on the release branch the way next.md does, and no command doc names a step no command reaches', () => {
  const docs = {
    COMMANDS: readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8'),
    README: readFileSync(join(ROOT, 'README.md'), 'utf8'),
    guide: readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8'),
  };
  assert.match(NEXT, /`refinement` .*release's branch.*refine\.md/);
  assert.match(docs.COMMANDS.split('\n').filter((l) => /cad-next/.test(l)).join('\n'), /release(?:'s)? branch/);
  for (const [name, text] of Object.entries(docs)) assert.doesNotMatch(text, /merge-back|merges back|cherry-pick/i, name);
});

/** The sentences of the cad-next lines or of a skill that say something isn't built yet. */
const unbuiltSentences = (text) => text.split(/(?<=\.)\s+|, and /).filter((x) => /built yet/.test(x));

test('the skill, the COMMANDS row, the README and the guide name every step /cad-next runs, and none names a step as not built', () => {
  const row = readFileSync(join(ROOT, 'cadence-core', 'references', 'COMMANDS.md'), 'utf8').split('\n').filter((l) => l.includes('/cad-next')).join('\n');
  const description = /^description: (.*)$/m.exec(SKILL)[1];
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n').filter((l) => l.includes('/cadence:cad-next')).join('\n');
  const guide = readFileSync(join(ROOT, 'docs', 'guide', 'reference', 'commands.md'), 'utf8').split('\n').filter((l) => l.includes('/cadence:cad-next')).join('\n');
  for (const [name, text] of [['skill description', description], ['skill objective', flat(/<objective>[^]*<\/objective>/.exec(SKILL)[0])], ['COMMANDS row', row], ['guide row', guide]]) {
    assert.match(text, /sprint planning/i, name);
    assert.match(text, /review/i, name);
    assert.match(text, /retrospective/i, name);
    assert.deepEqual(unbuiltSentences(text), [], name);
  }
  for (const step of ['Refine the top of it into stories', 'Plan a sprint', 'Build it', 'Review the sprint', 'Look back']) assert.ok(readme.includes(`| ${step} |`), step);
  assert.deepEqual(unbuiltSentences(readme), []);
  assert.match(NEXT, /`sprint-planning`[^]*sprint-planning\.md/);
  assert.match(row, /acceptance lines pass/);
});

function showReview({ dir, ok }) {
  assert.equal(cli(dir, 'step').step, 'review');
  assert.equal(ok(cli(dir, 'sprint', 'standing', '--id', '1')).standing, 'no-outcome');
  assert.equal(ok(cli(dir, 'sprint', 'show', '--id', '1')).record.status, 'building');
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'in-review'));
  const shown = ok(cli(dir, 'sprint', 'review', '--id', '1'));
  assert.deepEqual(shown.not_done, []);
  return shown;
}

function acceptSprint({ dir, git, ok }) {
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'accepted'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const rel = ok(cli(dir, 'release-branch'));
  git('switch', rel.branch);
  const merged = ok(cli(dir, 'sprint', 'merge-back', '--id', '1'));
  assert.equal(typeof merged.commit, 'string');
  return rel.branch;
}

// Each run leaves the records tracked and clean with plans stored in stories.
function endState({ dir, git }) {
  assert.equal(git('status', '--porcelain', '--', '.planning/agile'), '');
  assert.equal(existsSync(join(dir, 'phases')), false);
  assert.equal(git('ls-files', '--others', '--cached', '--', '*PLAN.md', '.planning/phases'), '');
}

test('the calls next.md and review.md name, run from epic intake through the review, accept the sprint onto the release branch and leave main where it was', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before, built, planned } = ctx;
  showReview(ctx);
  assert.equal(release.branch, acceptSprint(ctx));
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), release.branch);
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(git('merge-base', '--is-ancestor', built[id], release.branch) || 'held', 'held', id);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['in-review', 'accepted']);
  assert.deepEqual(sprint.done_when, planned);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
});

test('the calls next.md and review.md name, run from epic intake through the review, send back a story another builds on, land the one left and put both at the top of the backlog as ready', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before } = ctx;
  showReview(ctx);
  // the landing's suite runs the user-global test command, which the scratch repository's environment reads from this file
  writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  ignoreScratch(dir);
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const start = ok(cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1'));
  assert.deepEqual([start.going_back, start.accepted.map((s) => s.story), start.release_branch, start.nothing_to_land], [['ST-1', 'ST-2'], ['ST-3'], release.branch, false]);
  git('switch', start.landing_branch);
  ok(cli(dir, 'sprint', 'landing-pick', '--id', '1'));
  ok(cli(dir, 'sprint', 'landing-suite', '--id', '1'));
  git('switch', start.release_branch);
  const finish = ok(cli(dir, 'sprint', 'landing-finish', '--id', '1'));
  assert.equal(typeof finish.commit, 'string');
  git('add', '--', '.planning/agile/');
  git('commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');

  const landed = git('log', '--format=%s', `${before.main}..${release.branch}`).split('\n');
  assert.ok(landed.includes('feat(1-ST-3): add c.mjs'), landed.join('\n'));
  for (const gone of ['feat(1-ST-1): add a.mjs', 'feat(1-ST-2): add b.mjs']) assert.ok(!landed.includes(gone), gone);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.slice(0, 2).map((e) => e.id).sort(), ['ST-1', 'ST-2']);
  for (const e of backlog.slice(0, 2)) assert.equal(e.record.status, 'ready', e.id);
  assert.equal(git('branch', '--list', 'cadence/sprint-1'), '');
  assert.equal(finish.sprint_branch_deleted, true);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['in-review', 'sent-back']);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  assert.equal(git('symbolic-ref', '--short', 'HEAD'), release.branch);
  endState(ctx);
});

test('the calls next.md and review.md name, run from epic intake through the review, fix inside the sprint, build the fix story, review again and accept with the fix on the release branch', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before, built, planned, stepOf, buildStory, records } = ctx;
  showReview(ctx);
  const fix = ok(cli(dir, 'sprint', 'fix-story', '--id', '1', '--payload', payload(dir, { stories: [{ delivers: 'the d.mjs piece', acceptance: ['d.mjs runs'], files: ['d.mjs'], builds_on: [], size: 'S' }] })));
  assert.equal(fix.record[0].id, 'ST-4');
  git('add', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/backlog.json', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  assert.deepEqual(stepOf(), [true, 'build', 1]);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review, sprint.stories.at(-1)], ['building', '', 'ST-4']);

  // the fix story's build, on the sprint's branch as the first build was
  assert.equal(ok(cli(dir, 'sprint', 'branch', '--id', '1')).on_branch, true);
  const wave = ok(cli(dir, 'sprint', 'wave', '--id', '1'));
  assert.deepEqual([wave.kind, wave.sprint_status, wave.stories.map((s) => s.id), wave.left_out], ['wave', 'building', ['ST-4'], []]);
  buildStory('ST-4');
  records();
  assert.deepEqual(stepOf(), [true, 'review', 1]);

  // the second review and its acceptance
  showReview(ctx);
  assert.equal(release.branch, acceptSprint(ctx));
  for (const id of ['ST-1', 'ST-2', 'ST-3']) assert.equal(git('merge-base', '--is-ancestor', built[id], release.branch) || 'held', 'held', id);
  const landed = git('log', '--format=%s', `${before.main}..${release.branch}`).split('\n');
  assert.ok(landed.includes('feat(1-ST-4): add d.mjs'), landed.join('\n'));
  assert.equal(git('merge-base', '--is-ancestor', built['ST-4'], release.branch) || 'held', 'held');
  const accepted = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([accepted.status, accepted.review], ['in-review', 'accepted']);
  assert.deepEqual(accepted.done_when, planned);
  assert.deepEqual(ctx.stepOf(), [true, 'retrospective', 1]);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
});

// Supply the user's draft so both acceptance and send-back can reach the retrospective.
function runRetrospective({ dir, root, git, ok, release }) {
  const rel = ok(cli(dir, 'release-branch'));
  assert.deepEqual([rel.branch, rel.on_branch], [release.branch, true]);
  assert.deepEqual([ok(cli(dir, 'step')).step, cli(dir, 'step').sprint], ['retrospective', 1]);
  const read = ok(cli(dir, 'sprint', 'retro', '--id', '1'));
  assert.equal(read.written, false);
  assert.deepEqual(ok(cli(dir, 'sprint', 'lessons', '--id', '1')).lessons, []);
  const change = ['Cut a story before the build when two files change together', 'Name the acceptance line a reviewer will check first'];
  ok(cli(dir, 'sprint', 'retro-write', '--id', '1', '--payload', payload(dir, { went_well: ['The waves ran in order'], do_better: ['A story went back late'], change_next: change.map((line) => ({ line })) })));
  // the records commit, with its staged check as retrospective.md orders it: exit 1 means something is staged
  const staged = (...paths) => spawnSync('git', ['-C', root, 'diff', '--cached', '--quiet', '--', ...paths], { env: ENV(dir) }).status;
  const records = ['.planning/agile/backlog.json', '.planning/agile/sprints/1/retro.json'];
  git('add', '--', ...records);
  assert.equal(staged(...records), 1);
  git('commit', '-q', '-m', 'docs: retrospective for sprint 1', '--', ...records);
  ok(cli(dir, 'sprint', 'move', '--id', '1', '--to', 'closed'));
  const closed = ['.planning/agile/sprints/1/sprint.json'];
  git('add', '--', ...closed);
  assert.equal(staged(...closed), 1);
  git('commit', '-q', '-m', 'docs: close sprint 1', '--', ...closed);
  return { read, change };
}

/** What both runs hold at their end: the sprint closed, no retrospective next, the release branch's two docs commits over its tip, and main where it was. */
function closedEnd(ctx, { read, change }) {
  const { dir, git, ok, release, before } = ctx;
  assert.equal(ok(cli(dir, 'sprint', 'show', '--id', '1')).record.status, 'closed');
  const after = ok(cli(dir, 'step'));
  assert.notEqual(after.step, 'retrospective');
  assert.equal(after.sprint, undefined);
  const tail = (n) => git('log', '-1', '--format=%s', `${release.branch}~${n}`);
  assert.deepEqual([git('symbolic-ref', '--short', 'HEAD'), tail(0), tail(1)], [release.branch, 'docs: close sprint 1', 'docs: retrospective for sprint 1']);
  assert.deepEqual(JSON.parse(git('show', `${release.branch}:.planning/agile/sprints/1/sprint.json`)).status, 'closed');
  assert.equal(JSON.parse(git('show', `${release.branch}~1:.planning/agile/sprints/1/retro.json`)).change_next.length, change.length);
  assert.equal(git('rev-parse', 'main'), before.main);
  endState(ctx);
}

test('the calls next.md, review.md and retrospective.md name, run from epic intake through the retrospective, close an accepted sprint on the release branch with two docs commits and put its two Change next items at the bottom of the backlog', (t) => {
  const ctx = runToReview(t);
  const { dir, ok } = ctx;
  showReview(ctx);
  acceptSprint(ctx);
  const run = runRetrospective(ctx);
  // the Evidence the read showed: each story's acceptance lines passed, and a commit count for each
  assert.deepEqual(run.read.evidence.stories.map((s) => s.id), ['ST-1', 'ST-2', 'ST-3']);
  for (const s of run.read.evidence.stories) {
    assert.deepEqual(s.acceptance.lines.map((l) => l.ruling), ['pass', 'pass'], s.id);
    assert.equal(s.commits, 1, s.id);
  }
  assert.equal(run.read.evidence.sent_back, null);
  closedEnd(ctx, run);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.map((e) => e.record.name ?? e.record.line), run.change);
  for (const e of backlog) assert.deepEqual([e.kind, e.record.epic ?? '', e.record.stories ?? []], ['item', '', []], e.id);
});

test('the calls next.md, review.md and retrospective.md name, run from epic intake through the retrospective, close a sent-back sprint and leave the stories that went back ready above the two Change next items', (t) => {
  const ctx = runToReview(t);
  const { dir, git, ok, release, before } = ctx;
  showReview(ctx);
  writeFileSync(join(dirname(dir), 'no-global.json'), JSON.stringify({ workflow: { test_command: 'exit 0' } }));
  ignoreScratch(dir);
  ok(cli(dir, 'sprint', 'outcome', '--id', '1', '--to', 'sent-back'));
  git('add', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  git('commit', '-q', '-m', 'docs: review sprint 1', '--', '.planning/agile/sprints/1/', '.planning/agile/stories/');
  const start = ok(cli(dir, 'sprint', 'landing-start', '--id', '1', '--back', 'ST-1'));
  git('switch', start.landing_branch);
  ok(cli(dir, 'sprint', 'landing-pick', '--id', '1'));
  ok(cli(dir, 'sprint', 'landing-suite', '--id', '1'));
  git('switch', start.release_branch);
  ok(cli(dir, 'sprint', 'landing-finish', '--id', '1'));
  git('add', '--', '.planning/agile/');
  git('commit', '-q', '-m', 'docs: send sprint 1 back', '--', '.planning/agile/');
  const run = runRetrospective(ctx);
  assert.deepEqual(run.read.evidence.sent_back.went_back, ['ST-1', 'ST-2']);
  closedEnd(ctx, run);
  const sprint = ok(cli(dir, 'sprint', 'show', '--id', '1')).record;
  assert.deepEqual([sprint.status, sprint.review], ['closed', 'sent-back']);
  const backlog = ok(cli(dir, 'backlog', 'show')).record;
  assert.deepEqual(backlog.slice(0, 2).map((e) => e.id).sort(), ['ST-1', 'ST-2']);
  for (const e of backlog.slice(0, 2)) assert.equal(e.record.status, 'ready', e.id);
  assert.deepEqual(backlog.slice(2).map((e) => e.record.name ?? e.record.line), run.change);
  assert.equal(before.main, git('rev-parse', 'main'));
  assert.equal(release.branch, git('symbolic-ref', '--short', 'HEAD'));
});
