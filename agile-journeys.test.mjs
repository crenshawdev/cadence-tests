// /cad-agile switches a project or converts its records before refinement.
// Run: node --test tests/agile-journeys.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGILE_BIN, agileCli, agileEnv, answerSetup, fileTree, scratch, stampState } from './planning.test.mjs';
import { write45 } from './agile-convert.test.mjs';
import { DESIGN_FILES } from '../cadence-core/bin/lib/seldon-design.mjs';
import { agileDir } from '../cadence-core/bin/lib/agile-paths.mjs';
import { ensureRecordsIgnore } from '../cadence-core/bin/lib/planning-store.mjs';
import { statePath } from '../cadence-core/bin/lib/project-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(dirname(dirname(AGILE_BIN)));
const PLANNING = join(PLUGIN_ROOT, 'cadence-core', 'bin', 'planning.mjs');
const workflow = (name) => readFileSync(join(PLUGIN_ROOT, 'cadence-core', 'workflows', name), 'utf8');

/** One step of a workflow, the tags to the close. */
function stepOf(md, name) {
  const from = md.indexOf(`<step name="${name}">`);
  assert.ok(from >= 0, `the workflow has the ${name} step`);
  return md.slice(from, md.indexOf('</step>', from));
}
/** A step's fenced blocks, in order. */
const blocksOf = (step) => step.split('```').filter((_, i) => i % 2 === 1).map((b) => b.replace(/^\n/, ''));

/** The workflow's lines for one step, run in the project's root as the session runs them. */
function sh(root, block) {
  return spawnSync('sh', ['-c', block], { cwd: root, encoding: 'utf8', env: { ...agileEnv(join(root, '.planning')), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT } });
}
/** The JSON objects a block printed, one per line that holds one. */
const objects = (out) => out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
const lines = (out) => out.split('\n').filter((l) => l && !l.startsWith('{'));

const gitIn = (root) => (...args) => spawnSync('git', ['--literal-pathspecs', ...args], { cwd: root, encoding: 'utf8', env: agileEnv(join(root, '.planning')) });
const tracked = (git) => git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??'));

function runCheck(root) {
  const got = sh(root, blocksOf(stepOf(workflow('agile.md'), 'look'))[0]);
  const json = objects(got.stdout);
  return { check: json[0], setup: json[json.length - 1], extra: lines(got.stdout), raw: got.stdout + got.stderr };
}

function runStartAndCommit(root, digest, convert) {
  const md = workflow('agile.md');
  const [convertBlock, startBlock] = blocksOf(stepOf(md, 'start'));
  if (convert) {
    const converted = sh(root, convertBlock);
    assert.equal(objects(converted.stdout)[0]?.ok, true, converted.stdout + converted.stderr);
  }
  const started = sh(root, startBlock.replace(' --expect <the check\'s digest>', digest === undefined ? '' : ` --expect ${digest}`));
  const [start, setup] = objects(started.stdout);
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual([start?.ok, setup?.ok], [true, true], started.stdout);
  const commit = stepOf(md, 'commit');
  const [stageBlock, commitBlock] = blocksOf(commit);
  const staged = sh(root, stageBlock);
  const [{ ok, paths }] = objects(staged.stdout);
  assert.equal(ok, true, staged.stdout);
  assert.ok(paths.length, staged.stdout);
  const listed = lines(staged.stdout).map(line => line.slice(3));
  const message = commit.match(convert ? /"(docs: convert[^"]+)"/ : /"(docs: move[^"]+)"/)[1].replace(/\s+/g, ' ');
  const committed = sh(root, commitBlock.replace('<message>', message)
    .replaceAll('<each listed file>', listed.join(' ')).replace('<each of paths>', paths.map(p => `'${p}'`).join(' ')));
  assert.equal(committed.status, 0, committed.stderr);
  return { start, paths, message };
}

/** Everything under `root` committed in a fresh repository. */
function commitAll(root) {
  const git = gitIn(root);
  git('init', '-q', '-b', 'main');
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', 'before').status, 0);
  return git;
}

const CAPTURE = '# Capture\n\n## Todos\n- [ ] first open todo\n- [x] a closed todo\n- [ ] second open todo\n\n## Seeds\n- None.\n';
const UNRULED = 'phases/2/records/DEFERRED-diff-plan-1.json';
const OLD_FILES = ['PROJECT.md', 'REQUIREMENTS.md', 'ROADMAP.md', 'CAPTURE.md', 'records/DECLINED.md', 'records/FILED.md', UNRULED];
const CODEMAP = 'records/codemap/index.json';
const put = (dir, rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };

// The project has one unruled finding and a clean working tree.
function phaseProject(t) {
  const root = scratch('cad-journey-switch-', t);
  const dir = answerSetup(join(root, '.planning'));
  stampState(dir);
  put(dir, 'PROJECT.md', '# Toolshed\n\n## Core Value\nTools, found fast.\n');
  put(dir, 'ROADMAP.md', '# Roadmap: Toolshed\n\n## Phases\n');
  put(dir, 'REQUIREMENTS.md', '# Requirements: Toolshed\n\n## Active\n\n- [ ] **CAT-02**: search the catalog\n- [x] **CAT-01**: shipped\n');
  put(dir, 'CAPTURE.md', CAPTURE);
  put(dir, 'records/DECLINED.md', '# Declined\n\n- no to a thing\n');
  put(dir, 'records/FILED.md', '# Filed\n\n- an issue\n');
  put(dir, CODEMAP, '{"modules":[]}\n');
  put(dir, UNRULED, JSON.stringify({ phase: '2', trigger: 'diff', discriminator: 'plan-1', round: 1,
    base: 'abc1234', head: 'HEAD', base_id: 'a'.repeat(40), head_id: 'b'.repeat(40),
    findings: [{ file: 'tools.mjs', line: 1, severity: 'high', claim: 'missing tool', failure_scenario: 'search misses a tool' }] }));
  return { root, dir, git: commitAll(root) };
}

test('switch journey: a project with unruled findings is checked, switched, committed and given a design, and the next step is refinement', (t) => {
  const { root, dir, git } = phaseProject(t);
  const config = readFileSync(join(dir, 'config.json'), 'utf8');
  const codemap = readFileSync(join(dir, CODEMAP), 'utf8');
  const old = Object.fromEntries(OLD_FILES.map((rel) => [rel, readFileSync(join(dir, rel), 'utf8')]));
  const head = git('rev-parse', 'HEAD').stdout;

  const { check, setup, extra } = runCheck(root);
  assert.deepEqual([check.ok, check.action], [true, 'switch'], JSON.stringify(check));
  assert.deepEqual(extra.filter((l) => /^(IGNORED|NO_COMMITS)$/.test(l)), [], 'a committed project that git does not ignore');
  assert.deepEqual([setup.open, setup.commit, setup.ignored], [[], true, []], 'the setup permits commits');
  assert.equal(check.switch.copy.length, 6, JSON.stringify(check.switch.copy));
  assert.match(check.switch.copy.find((l) => l.startsWith('CAPTURE.md')), /^CAPTURE\.md: 2 items/);

  assert.match(check.switch.copy.at(-1), /^Review findings with no ruling: 1 file, added to agile\/backlog\.json as one item$/);
  const { start } = runStartAndCommit(root, check.digest, false);
  assert.deepEqual(start.switched.copy, check.switch.copy);
  assert.notEqual(git('rev-parse', 'HEAD').stdout, head, 'the switch is a new commit');
  assert.deepEqual(tracked(git), [], 'nothing tracked under .planning is left changed');
  const expected = JSON.parse(config);
  expected.git.base_branch = 'main';
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), JSON.stringify(expected, null, 2) + '\n');
  assert.equal(readFileSync(join(dir, CODEMAP), 'utf8'), codemap);
  for (const rel of OLD_FILES) assert.equal(readFileSync(join(dir, '_archive-old-path', rel), 'utf8'), old[rel], `${rel} archived`);
  const held45 = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\n');
  const agileFiles = ['REQUIREMENTS.md', 'project.md', 'filed.md', 'declined.md', 'backlog.json'].map((f) => `.planning/agile/${f}`);
  for (const p of agileFiles) assert.ok(held45.includes(p), `HEAD holds ${p}`);
  assert.equal(git('status', '--porcelain', '--', ...agileFiles).stdout, '', 'none of them untracked');

  // the design with its own numbering reuses CAT-01 and CAT-02, which the switch carried
  const designs = scratch('cad-journey-design-', t);
  const intake = (folder) => {
    const block = blocksOf(stepOf(workflow('agile-epic.md'), 'add'))[0];
    assert.match(block, /--brief '<folder>'/);
    return objects(sh(root, block.replace("'<folder>'", `'${folder}'`).replace('<top|bottom>', 'bottom')).stdout)[0];
  };
  const own = join(designs, 'own');
  cpSync(join(HERE, 'fixtures', 'seldon-design'), own, { recursive: true });
  const before = fileTree(dir);
  const same = intake(own);
  assert.deepEqual([same.ok, same.reason], [false, 'requirement-ids-used'], JSON.stringify(same));
  assert.deepEqual(fileTree(dir), before, 'a refused design writes nothing');

  const renumbered = join(designs, 'renumbered');
  cpSync(own, renumbered, { recursive: true });
  for (const name of DESIGN_FILES) writeFileSync(join(renumbered, name), readFileSync(join(renumbered, name), 'utf8').replaceAll('CAT-02', 'CAT-04').replaceAll('CAT-01', 'CAT-03'));
  const added = intake(renumbered);
  assert.equal(added.ok, true, JSON.stringify(added));
  const backlog = agileCli(dir, 'backlog', 'show').record.map((e) => e.record);
  assert.deepEqual([backlog[0].outcome, backlog[0].epic], [`.planning/_archive-old-path/${UNRULED}`, '']);
  assert.deepEqual(backlog.slice(1, 3).map((i) => [i.name, i.epic]), [['first open todo', ''], ['second open todo', '']]);
  assert.deepEqual(backlog.slice(3).map((i) => i.epic), added.items.map(() => added.record.id));
  assert.ok(backlog.length > 3);
  assert.deepEqual(agileCli(dir, 'epic', 'show', '--id', added.record.id).record, added.record);

  const next = agileCli(dir, 'step');
  assert.deepEqual([next.ok, next.step], [true, 'refinement'], JSON.stringify(next));
});

test('conversion journey: a 4.5.x agile project is checked, converted, committed and started, and the next step is refinement', (t) => {
  const root = scratch('cad-journey-convert-', t);
  const dir = answerSetup(join(root, '.planning'));
  const agile = agileDir(dir);
  write45(agile);
  mkdirSync(dirname(statePath(dir)), { recursive: true });
  writeFileSync(statePath(dir), '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  ensureRecordsIgnore(dir);
  const git = commitAll(root);
  const head = git('rev-parse', 'HEAD').stdout;
  const stays = Object.fromEntries(['tasks/fix-typo/RECORD.md', 'filed.md', 'declined.md'].map((rel) => [rel, readFileSync(join(agile, rel), 'utf8')]));

  // the refusal every other command gives until the project is converted
  const step = agileCli(dir, 'step');
  assert.equal(step.ok, false, JSON.stringify(step));
  assert.match(step.hint, /\/cad-agile/);
  const probe = JSON.parse(spawnSync('node', [PLANNING, 'trace', 'render', '--phase', '0'], { cwd: root, encoding: 'utf8', env: agileEnv(dir) }).stdout);
  assert.deepEqual([probe.ok, probe.reason], [false, 'agile-needs-converting'], JSON.stringify(probe));
  assert.match(probe.hint, /\/cad-agile/);

  const { check, setup } = runCheck(root);
  assert.deepEqual([check.ok, check.reason, check.digest], [false, 'agile-needs-converting', undefined], JSON.stringify(check));
  assert.deepEqual([setup.open, setup.commit, setup.ignored], [[], true, []], 'the setup permits commits');

  runStartAndCommit(root, undefined, true);
  assert.notEqual(git('rev-parse', 'HEAD').stdout, head, 'the conversion is a new commit');
  assert.equal(git('rev-list', '--count', 'HEAD').stdout.trim(), '2');
  assert.deepEqual(tracked(git), [], 'nothing tracked under .planning is left changed');
  assert.equal(agileCli(dir, 'check').action, 'already');

  const items = agileCli(dir, 'backlog', 'show').record.map((e) => [e.record.name, e.record.epic]);
  assert.deepEqual(items, [['Return', 'E-06'], ['Renew', 'E-06'], ['Late fees', 'E-06'], ['label the shelves', '']]);
  for (const [rel, text] of Object.entries(stays)) assert.equal(readFileSync(join(agile, rel), 'utf8'), text, `${rel} stays`);
  const next = agileCli(dir, 'step');
  assert.deepEqual([next.ok, next.step], [true, 'refinement'], JSON.stringify(next));

  const after = fileTree(root);
  const again = agileCli(dir, 'convert');
  assert.equal(again.ok, false, JSON.stringify(again));
  assert.deepEqual(fileTree(root), after, 'a second conversion changes nothing');
});
