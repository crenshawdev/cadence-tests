// sprint exec-prompt: build.md step 9's executor dispatch for one story built in the main tree, the wave's prompt with the sequential mode line
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHO, agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';
import { CONTRACTS } from '../cadence-core/bin/lib/arg-contract.mjs';

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'cadexec-')); made.push(d); return d; };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args], { cwd: dirname(dir), encoding: 'utf8', env: agileEnv(dir) }).stdout);
const setConfig = (dir, edit) => { const cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')); edit(cfg); writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg)); };

/** Two planned stories on a building sprint branch; `surfaces` set answers the risk surfaces, unset leaves them unanswered. */
function project(t, { surfaces = ['auth'] } = {}) {
  const dir = startedAgile('cad-exec-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const ids = ['a.mjs', 'b.mjs'].map((file) => {
    const got = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: `the ${file} piece`, acceptance: ['it works'], files: [file], builds_on: [], size: 'S' }));
    assert.equal(agileCli(dir, 'story', 'move', '--id', got.record.id, '--to', 'ready').ok, true);
    assert.equal(agileCli(dir, 'story', 'edit', '--id', got.record.id, '--payload', payloadFile(dir, { plan: `## Tasks\n\n### Task 1: ${file}\n- **Files:** ${file}\n- **Action:** make it\n- **Verify:** \`node --test\`\n` })).ok, true);
    assert.equal(agileCli(dir, 'story', 'edit', '--id', got.record.id, '--payload', payloadFile(dir, { planned: true })).ok, true);
    return got.record.id;
  });
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: ids })).ok, true);
  setConfig(dir, (cfg) => {
    cfg.parallelization = { ...(cfg.parallelization || {}), enabled: true, use_worktrees: true };
    const rs = { ...(cfg.review?.triggers?.risk_surface || {}) };
    if (surfaces) rs.surfaces = surfaces; else delete rs.surfaces;
    cfg.review = { ...(cfg.review || {}), triggers: { ...(cfg.review?.triggers || {}), risk_surface: rs } };
  });
  mkdirSync(join(dirname(dir), '.claude'), { recursive: true });
  writeFileSync(join(dirname(dir), '.claude', 'settings.json'), JSON.stringify({ worktree: { baseRef: 'head' } }));
  writeFileSync(join(dirname(dir), '.gitignore'), '/payload-*.json\n/no-global.json\n/.claude/\n');
  git(dir, 'add', '-f', '--', '.gitignore', join(dir, 'agile'), join(dir, 'config.json'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return dir;
}

test('exec-prompt writes the main-tree executor prompt to a file and answers its path, agent and brief', (t) => {
  const dir = project(t);
  writeFileSync(join(dirname(dir), 'CLAUDE.md'), '# rules\n');
  assert.equal(agileCli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  const out = temp();
  const got = cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--story', 'ST-1', '--out-dir', out);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.prompt_file, join(out, 'ST-1-executor-prompt.md'));
  assert.equal(got.report, join(out, 'ST-1-report.md'));
  assert.match(got.agent_type, /^cadence:cad-executor(-[a-z]+)?$/);
  assert.ok(existsSync(got.brief), 'the brief is written beside the prompt');
  assert.ok(Array.isArray(got.warnings));
  const lines = readFileSync(got.prompt_file, 'utf8').trimEnd().split('\n');
  assert.equal(lines[0], 'Sprint 1. Story ST-1: the a.mjs piece');
  assert.equal(lines[1], `Read first: ${join(dirname(dir), 'CLAUDE.md')}`);
  assert.equal(lines[2], 'The risk surfaces this work is written to: auth.');
  assert.ok(lines.includes(`Your brief: ${got.brief}. Its \`## Standing rules\` bind the build; a brief with no such section has none.`));
  assert.ok(lines.includes(`The sprint file is ${join(dir, 'agile', 'sprints', '1', 'sprint.json')} and the story's file is ${join(dir, 'agile', 'stories', 'ST-1.json')}; your lease check takes them as --sprint and --story.`), lines.join('\n'));
  assert.ok(lines.includes(`Write your report to ${join(out, 'ST-1-report.md')}.`));
  assert.ok(lines.includes('Commit scope: 1-ST-1, spelled whole, as in feat(1-ST-1): ...'));
  assert.equal(lines.at(-1), 'Sequential executor on the normal working tree.');
  assert.doesNotMatch(lines.join('\n'), /worktree/i);
});

test('exec-prompt says all categories stand when no layer answered the risk surfaces', (t) => {
  const dir = project(t, { surfaces: null });
  const got = cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--story', 'ST-1', '--out-dir', temp());
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.match(readFileSync(got.prompt_file, 'utf8'), /^No layer answered the risk surfaces, so all of the table's categories stand\.$/m);
});

test('exec-prompt is the wave\'s executor prompt line for line, with the sequential mode line in place of the worktree lines', (t) => {
  const dir = project(t);
  const wave = cli(dir, 'sprint', 'wave-prep', '--id', '1', '--main-root', dirname(dir));
  if (wave.args?.scratch) made.push(wave.args.scratch);
  assert.equal(wave.side_by_side, true, JSON.stringify(wave));
  const got = cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--story', 'ST-1', '--out-dir', wave.scratch);
  assert.equal(got.ok, true, JSON.stringify(got));
  const waved = wave.args.stories.find((s) => s.story === 'ST-1').prompt.split('\n');
  const own = readFileSync(got.prompt_file, 'utf8').trimEnd().split('\n');
  assert.deepEqual(own.slice(0, -1), waved.slice(0, -2));
  assert.match(waved.at(-1), /^Workflow worktree executor on branch/);
  assert.equal(own.at(-1), 'Sequential executor on the normal working tree.');
});

test('exec-prompt refuses a bad story or out-dir before it runs anything, and an unknown story as brief-refused', (t) => {
  const dir = project(t);
  const out = temp();
  assert.equal(cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--out-dir', out).reason, 'bad-args');
  assert.equal(cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--story', 'nope', '--out-dir', out).reason, 'bad-args');
  assert.equal(cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--story', 'ST-1', '--out-dir', '/no/such/dir').reason, 'bad-args');
  assert.equal(cli(dir, 'sprint', 'exec-prompt', '--id', 'x', '--story', 'ST-1', '--out-dir', out).reason, 'bad-args');
  const unknown = cli(dir, 'sprint', 'exec-prompt', '--id', '1', '--story', 'ST-9', '--out-dir', out);
  assert.deepEqual([unknown.ok, unknown.reason], [false, 'brief-refused']);
  assert.ok(unknown.hint);
  assert.equal(existsSync(join(out, 'ST-9-executor-prompt.md')), false);
});

test('exec-prompt is registered with agile.mjs\'s other commands, and build.md step 9 dispatches from it, not from execute.md', () => {
  assert.deepEqual(Object.keys(CONTRACTS['agile.mjs']['sprint exec-prompt']).sort(), ['--id', '--out-dir', '--story']);
  const build = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'build.md'), 'utf8');
  const step = build.slice(build.indexOf('<step name="build">'), build.indexOf('</step>', build.indexOf('<step name="build">')));
  assert.match(step, /agile\.mjs" sprint exec-prompt --id <N> --story <story> --out-dir <the scratch directory>/);
  assert.doesNotMatch(step, /`execute_sequential` prompt/);
  assert.doesNotMatch(step, /story brief --id <story> --sprint <N> --role executor/);
});
