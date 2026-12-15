// sprint wave-check for build-check.md's one-at-a-time check: step 10's verifier dispatch, and --round 2 for step 11's check after the fix
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHO, agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';
import { CONTRACTS } from '../cadence-core/bin/lib/arg-contract.mjs';

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'cadcheck-')); made.push(d); return d; };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args], { cwd: dirname(dir), encoding: 'utf8', env: agileEnv(dir) }).stdout);
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const step = (text, name) => { const at = text.indexOf(`<step name="${name}">`); return text.slice(at, text.indexOf('</step>', at)); };

/** One story built in the main tree on a building sprint branch, its range closed over one commit; the planning folder. */
function built(t) {
  const dir = startedAgile('cad-check-', t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '--allow-empty', '-q', '-m', 'root');
  assert.equal(agileCli(dir, 'release-branch').ok, true);
  git(dir, 'switch', '-q', 'release/v5.0');
  const got = agileCli(dir, 'story', 'add', '--payload', payloadFile(dir, { delivers: 'the a.mjs piece', acceptance: ['it works'], files: ['a.mjs'], builds_on: [], size: 'S' }));
  const id = got.record.id;
  assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'ready').ok, true);
  assert.equal(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { plan: '## Tasks\n\n### Task 1: a.mjs\n- **Files:** a.mjs\n- **Action:** make it\n- **Verify:** `node --test`\n' })).ok, true);
  assert.equal(agileCli(dir, 'story', 'edit', '--id', id, '--payload', payloadFile(dir, { planned: true })).ok, true);
  assert.equal(agileCli(dir, 'sprint', 'add', '--payload', payloadFile(dir, { stories: [id] })).ok, true);
  writeFileSync(join(dirname(dir), '.gitignore'), '/payload-*.json\n/no-global.json\n');
  git(dir, 'add', '-f', '--', '.gitignore', join(dir, 'agile'), join(dir, 'config.json'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  assert.equal(agileCli(dir, 'story', 'move', '--id', id, '--to', 'in-progress').ok, true);
  assert.equal(agileCli(dir, 'story', 'range', '--id', id, '--start').ok, true);
  writeFileSync(join(dirname(dir), 'a.mjs'), 'export const a = 1;\n');
  git(dir, 'add', '--', 'a.mjs');
  git(dir, 'commit', '-q', '-m', `feat(1-${id}): a.mjs`);
  const closed = agileCli(dir, 'story', 'range', '--id', id, '--last', 'HEAD');
  assert.equal(closed.ok, true, JSON.stringify(closed));
  return dir;
}

test('wave-check answers step 10\'s dispatch for one story: the prompt file, the agent, built at HEAD and <story>-result.json', (t) => {
  const dir = built(t);
  const out = temp();
  const got = cli(dir, 'sprint', 'wave-check', '--id', '1', '--story', 'ST-1', '--out-dir', out);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.result_file, join(out, 'ST-1-result.json'));
  assert.equal(got.prompt_file, join(out, 'ST-1-verifier-prompt.md'));
  assert.equal(got.built, git(dir, 'rev-parse', 'HEAD'));
  assert.match(got.agent_type, /^cadence:cad-verifier(-[a-z]+)?$/);
  assert.ok(Array.isArray(got.warnings));
  const prompt = readFileSync(got.prompt_file, 'utf8');
  assert.match(prompt, new RegExp(`^Sprint 1\\. Story ST-1\\. built: ${got.built}\\.$`, 'm'));
  assert.match(prompt, new RegExp(`Write your result to ${got.result_file.replace(/[.]/g, '\\.')}, the one file you write\\.`));
  const input = prompt.match(/^Your input: (\S+)$/m);
  assert.ok(input && existsSync(input[1]), 'the verifier input is written');
  // --round 1 is the same as none
  assert.equal(cli(dir, 'sprint', 'wave-check', '--id', '1', '--story', 'ST-1', '--out-dir', out, '--round', '1').result_file, join(out, 'ST-1-result.json'));
});

test('wave-check --round 2 names <story>-result-2.json, the file step 11\'s second check writes, in the answer and the prompt', (t) => {
  const dir = built(t);
  const out = temp();
  const got = cli(dir, 'sprint', 'wave-check', '--id', '1', '--story', 'ST-1', '--out-dir', out, '--round', '2');
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.result_file, join(out, 'ST-1-result-2.json'));
  const prompt = readFileSync(got.prompt_file, 'utf8');
  assert.match(prompt, /ST-1-result-2\.json, the one file you write/);
  assert.doesNotMatch(prompt, /ST-1-result\.json/);
});

test('wave-check refuses a --round other than 1 or 2, and an unknown story comes back unusable with a hint', (t) => {
  const dir = built(t);
  const out = temp();
  for (const round of ['3', '0', 'two']) {
    const got = cli(dir, 'sprint', 'wave-check', '--id', '1', '--story', 'ST-1', '--out-dir', out, '--round', round);
    assert.deepEqual([got.ok, got.reason], [false, 'bad-args'], round);
  }
  const unknown = cli(dir, 'sprint', 'wave-check', '--id', '1', '--story', 'ST-9', '--out-dir', out);
  assert.deepEqual([unknown.ok, unknown.reason], [false, 'check-unusable']);
  assert.ok(unknown.detail && unknown.hint);
});

test('--round is registered on wave-check, and build-check.md steps 10 and 11 dispatch from wave-check instead of composing the verifier by hand', () => {
  assert.ok('--round' in CONTRACTS['agile.mjs']['sprint wave-check']);
  const check = read('cadence-core/workflows/build-check.md');
  const ten = step(check, 'check');
  assert.match(ten, /agile\.mjs" sprint wave-check --id <N> --story <story> --out-dir <the scratch directory>/);
  assert.doesNotMatch(ten, /story brief --id <story> --sprint <N> --role verifier/);
  assert.doesNotMatch(ten, /route\.mjs" resolve --role cad-verifier/);
  assert.doesNotMatch(ten, /git rev-parse HEAD/);
  assert.match(step(check, 'fix'), /`sprint wave-check` call with `--round 2` added/);
});
