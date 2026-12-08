// Zero-dep tests for the old path's start commands stopping on a project the agile path owns.
// Run: node --test tests/agile-stops.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, scratch } from './planning.test.mjs';
import { markAgile, readState, statePath } from '../cadence-core/bin/lib/project-state.mjs';
import { appendRead } from '../cadence-core/bin/lib/read-trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE = join(HERE, '..', 'cadence-core');
const CHECK = 'trace ignore --check --root .';
const workflow = (name) => readFileSync(join(CORE, 'workflows', name), 'utf8');

const check = (root) => {
  const r = spawnSync('node', [join(CORE, 'bin', 'planning.mjs'), ...CHECK.split(' ')], { cwd: root, encoding: 'utf8' });
  return JSON.parse(r.stdout);
};
const tree = (root) => readdirSync(root, { recursive: true }).map(String).sort()
  .map((p) => [p, statSync(join(root, p)).mtimeMs, statSync(join(root, p)).isFile() ? readFileSync(join(root, p), 'utf8') : '']);

test('the check refuses a marked project and a 4.5.1 agile one, passes any other, and writes nothing in any', (t) => {
  const marked = scratch('cad-stop-marked-', t);
  mkdirSync(join(marked, '.planning'));
  assert.equal(markAgile(join(marked, '.planning')).ok, true);
  const legacy = scratch('cad-stop-legacy-', t);
  mkdirSync(join(legacy, '.planning', 'records'), { recursive: true });
  writeFileSync(statePath(join(legacy, '.planning')), '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  const seldon = scratch('cad-stop-seldon-', t);
  mkdirSync(join(seldon, '.planning', 'seldon'), { recursive: true });
  const cases = [[marked, 'agile-path', /\/cad-agile/], [legacy, 'agile-needs-converting', /convert/],
    [seldon, undefined], [scratch('cad-stop-empty-', t), undefined]];
  for (const [root, reason, hint] of cases) {
    const before = tree(root);
    const r = check(root);
    assert.deepEqual([r.ok, r.reason], [reason === undefined, reason], JSON.stringify(r));
    if (reason) assert.match(r.hint, hint);
    assert.deepEqual(tree(root), before);
  }
});

test('every kind of caller refuses a layout-2 agile project with a hint that names /cad-agile, and changes nothing', (t) => {
  const root = scratch('cad-stop-converting-', t);
  mkdirSync(join(root, '.planning', 'records'), { recursive: true });
  writeFileSync(statePath(join(root, '.planning')), '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  // an old-path seam's probe, the agile step, a record call and the agile check
  const calls = [['planning.mjs', ...CHECK.split(' ')], ['agile.mjs', 'step'], ['agile.mjs', 'backlog', 'show'], ['agile.mjs', 'check']];
  for (const [script, ...args] of calls) {
    const before = tree(root);
    const r = JSON.parse(spawnSync('node', [join(CORE, 'bin', script), ...args], { cwd: root, encoding: 'utf8' }).stdout);
    assert.equal(r.ok, false, `${script} ${args.join(' ')}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /\/cad-agile/, `${script} ${args.join(' ')}: ${r.hint}`);
    assert.deepEqual(tree(root), before, `${script} ${args.join(' ')}`);
  }
});

test('/cad-new-project and /cad-adopt run the check in their first stop, before anything they write', () => {
  for (const [name, writes] of [['new-project.md', ['run `git init`', '3. `mkdir -p .planning`']], ['adopt.md', ['mkdir -p .planning\n']]]) {
    const prose = workflow(name);
    const at = prose.indexOf(CHECK);
    const stop = prose.slice(prose.lastIndexOf('1. If `.planning/PROJECT.md` exists, stop', at), at).replace(/\s+/g, ' ');
    assert.match(stop, /Then, when the call below, which writes nothing, answers reason `agile-path`, stop: "This project is on the agile path, where this command doesn't run\." On reason `agile-needs-converting`, stop with the answer's `detail` and `hint`, one line each\./, name);
    assert.ok(!stop.includes('.planning/agile/'), `${name}: the stop tests for the agile folder`);
    for (const write of writes) {
      assert.ok(prose.indexOf(write) > at, `${name}: ${JSON.stringify(write)} comes before the check, or is gone`);
    }
  }
  const design = workflow('new-project-design.md').replace(/\s+/g, ' ');
  const item = design.indexOf("Run `new-project.md`'s `setup` item 1 and stop where it stops.");
  assert.ok(item > 0 && item < design.indexOf('design-read --design'), 'the design route reads the design before that stop');
});

test('each old command opens its process with the probe and the stop, before it can read or write anything', () => {
  for (const name of ['audit', 'context', 'coverage', 'execute', 'health', 'milestone', 'pause', 'phase', 'plan', 'progress', 'report', 'suggest', 'undo', 'verify']) {
    const process = readFileSync(join(HERE, '..', 'skills', `cad-${name}`, 'SKILL.md'), 'utf8').split('<process>')[1].replace(/\s+/g, ' ');
    assert.ok(process.startsWith(` Before anything else, run the read-only probe, which asks which path the project is on: \`\`\` node "\${CLAUDE_PLUGIN_ROOT}/cadence-core/bin/planning.mjs" ${CHECK} \`\`\` `
      + 'On reason `agile-path`, stop with this line and nothing after it: "This project is on the agile path, where this command doesn\'t run." '
      + "On reason `agile-needs-converting`, stop with the answer's `detail` and `hint`, one line each, and nothing after them. Any other answer goes on."), name);
    assert.ok(!process.includes('.planning/agile/'), `${name}: the stop tests for the agile folder`);
  }
});

const seam = (script, ...args) => JSON.parse(spawnSync('node', [join(CORE, 'bin', script), ...args], { encoding: 'utf8' }).stdout);

test('an agile project whose marker is gone or unreadable is neither stamped nor rebuilt by an old-path call', (t) => {
  const damage = (dir) => writeFileSync(statePath(dir), '<<<<\n');
  /** @type {[string, (dir: string) => void][]} */
  const cases = [
    ['the marker is gone', (d) => rmSync(statePath(d))],
    ['the records folder is gone', (d) => rmSync(dirname(statePath(d)), { recursive: true })],
    ['the marker is damaged', damage],
  ];
  for (const [name, spoil] of cases) {
    const dir = join(scratch('cad-stray-', t), '.planning');
    assert.equal(seam('agile.mjs', 'start', '--dir', answerSetup(dir)).ok, true);
    spoil(dir);
    const link = join(scratch('cad-stray-link-', t), '.planning');
    symlinkSync(dir, link);
    const before = tree(dir);
    const append = ['trace', 'append', '--phase', '0', '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'abc1234'];
    for (const args of [['status'], ['cursor', 'get'], ['state-rebuild'], ['recall', 'tool'], append]) {
      for (const at of [dir, link]) {
        const r = seam('planning.mjs', ...args, '--dir', at);
        assert.deepEqual([r.ok, r.reason], [false, 'agile-path'], `${name}: ${args.join(' ')} at ${at}: ${JSON.stringify(r)}`);
        assert.match(r.hint, /\/cad-agile/);
      }
    }
    // the hooks write past the gate, and a marker they can't read is no stamp
    assert.equal(appendRead(dir, { ts: '2026-01-01T00:00:00.000Z', tool: 'Read', target: '/a' }).written, false, name);
    assert.deepEqual(tree(dir), before, name);
  }
});

test('an old-path project that keeps its own agile folder is still stamped and still rebuilt', (t) => {
  const dir = join(scratch('cad-own-agile-', t), '.planning');
  mkdirSync(join(dir, 'agile'), { recursive: true });
  writeFileSync(join(dir, 'agile', 'release.md'), 'mine\n');
  writeFileSync(join(dir, 'PROJECT.md'), '# Old\n');
  assert.notEqual(seam('planning.mjs', 'status', '--dir', dir).reason, 'agile-path');
  assert.equal(readState(dir).kind, 'valid');
  writeFileSync(statePath(dir), '<<<<\n');
  assert.equal(seam('planning.mjs', 'state-rebuild', '--dir', dir).rebuilt, true);
  assert.equal(readState(dir).kind, 'valid');
});
