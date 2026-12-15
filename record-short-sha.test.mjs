// range-named record names spell each end 16 long, never git's default --short, whose length grows with the repository
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WHO, agileCli, agileEnv, payloadFile, startedAgile } from './planning.test.mjs';

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
const git = (dir, ...args) => execFileSync('git', ['-C', dirname(dir), ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
const cli = (dir, ...args) => JSON.parse(spawnSync('node', [join(ROOT, 'cadence-core', 'bin', 'agile.mjs'), ...args], { cwd: dirname(dir), encoding: 'utf8', env: agileEnv(dir) }).stdout);
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/** Two planned stories on a building sprint branch with the diff gate advisory, so a settle writes each reviewer's findings name. */
function project(t) {
  const dir = startedAgile('cad-short-', t);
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
  const cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  cfg.review = { ...(cfg.review || {}), triggers: { ...(cfg.review?.triggers || {}), diff: { gate: 'advisory' }, risk_surface: { surfaces: ['auth'] } } };
  writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
  mkdirSync(join(dirname(dir), '.claude'), { recursive: true });
  writeFileSync(join(dirname(dir), '.gitignore'), '/payload-*.json\n/no-global.json\n/.claude/\n');
  git(dir, 'add', '-f', '--', '.gitignore', join(dir, 'agile'), join(dir, 'config.json'));
  git(dir, 'commit', '-q', '-m', 'sprint 1 planned');
  assert.equal(agileCli(dir, 'sprint', 'branch', '--id', '1').ok, true);
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  assert.equal(agileCli(dir, 'sprint', 'move', '--id', '1', '--to', 'building').ok, true);
  return dir;
}

function branchWith(dir, story, from, file) {
  git(dir, 'switch', '-q', '-c', `cadence/sprint-1-${story}`, from);
  writeFileSync(join(dirname(dir), file), `export const x = '${story}';\n`);
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-q', '-m', `feat(1-${story}): ${file}`);
  const tip = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'switch', '-q', 'cadence/sprint-1');
  return tip;
}

test('the settle names each advisory findings file by 16-long ends whatever length git\'s own --short would print', (t) => {
  const dir = project(t);
  // git's default abbreviation moved off 7, as a growing repository moves it
  git(dir, 'config', 'core.abbrev', '11');
  const pre = git(dir, 'rev-parse', 'HEAD');
  for (const s of ['ST-1', 'ST-2']) assert.equal(agileCli(dir, 'story', 'move', '--id', s, '--to', 'in-progress').ok, true);
  const tips = { 'ST-1': branchWith(dir, 'ST-1', pre, 'a.mjs'), 'ST-2': branchWith(dir, 'ST-2', pre, 'b.mjs') };
  const out = mkdtempSync(join(tmpdir(), 'cadshort-'));
  made.push(out);
  const got = cli(dir, 'sprint', 'wave-settle', '--id', '1', '--pre', pre, '--stories', 'ST-1,ST-2', '--out-dir', out);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.cleared.map((c) => c.story), ['ST-1', 'ST-2']);
  for (const c of got.cleared) {
    assert.equal(basename(c.reviewer.findings), `REVIEW-diff-${pre.slice(0, 16)}-${tips[c.story].slice(0, 16)}.md`);
    assert.equal(git(dir, 'rev-parse', '--short', pre).length, 11, 'the default this name no longer follows');
  }
});

test('no code that names a range record asks git for its default --short', () => {
  for (const rel of ['cadence-core/bin/lib/agile-wave-run.mjs']) {
    const src = read(rel);
    assert.doesNotMatch(src, /'--short'/, rel);
    assert.match(src, /'--short=16'/, rel);
  }
});

test('the build\'s prose and the discriminator grammar spell every short sha of a range name 16 long', () => {
  for (const rel of ['cadence-core/workflows/build-review.md', 'cadence-core/workflows/build-unfinished.md', 'cadence-core/references/review-triggers.md']) {
    assert.doesNotMatch(read(rel), /rev-parse --short(?!=16)/, rel);
  }
  const unfinished = read('cadence-core/workflows/build-unfinished.md');
  assert.match(unfinished, /each short sha\s+as `git rev-parse --short=16` prints it/);
  const review = read('cadence-core/workflows/build-review.md');
  assert.match(review, /`REVIEW-diff-<short first>-<short last>\.md`, each end as `git rev-parse --short=16`\s+prints it/);
  const grammar = read('cadence-core/references/review-triggers.md');
  assert.match(grammar, /each end\s+as `git rev-parse --short=16 <ref>` prints the refs it passes as `--base` and\s+`--head`/);
});

test('a sprint\'s diff is out of the rule that keeps gate deferred on today\'s names, beside risk_surface and a story\'s diff', () => {
  const grammar = read('cadence-core/references/review-triggers.md');
  assert.match(grammar, /`risk_surface`, a story's `diff` and a sprint's `diff` \(`review\.md` step 2a\) are\s+out of both rules and take this grammar at every gate, `deferred` and `advisory` included\./);
});
