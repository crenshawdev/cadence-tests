// Zero-dep tests for moving an old-path project to the agile path: what agile.mjs check says moves, and what it refuses.
// Run: node --test tests/agile-switch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerSetup, fileTree as tree, scratch } from './planning.test.mjs';
import { existsSync } from 'node:fs';
import { markAgile, readState } from '../cadence-core/bin/lib/project-state.mjs';
import { OLD_PATH_ARCHIVED, oldPathArchive, switchListFile } from '../cadence-core/bin/lib/agile-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AGILE = join(HERE, '..', 'cadence-core', 'bin', 'agile.mjs');
const WHO = { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };

/** One agile.mjs call with no user-global config and none of this machine's git settings. */
function run(dir, args) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO };
  const r = spawnSync('node', [AGILE, ...args, '--dir', dir], { encoding: 'utf8', env });
  return { ...JSON.parse(r.stdout), _exit: r.status };
}
const check = (dir) => run(dir, ['check']);
const start = (dir) => run(dir, ['start']);

const put = (dir, rel, text = 'x\n') => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
const CLOSED = { cycleOpen: false, cursor: null, phases: [{ n: 1, name: 'Catalog', description: 'List all tools', status: 'complete', plans: [] }], requirements: [] };

/** A project with a layout-1 state file and its own config.json. */
function phaseProject(t, state = CLOSED) {
  const dir = answerSetup(join(scratch('cad-agile-switch-', t), '.planning'));
  put(dir, 'records/state.json', `${JSON.stringify({ layout: 1, ...state }, null, 2)}\n`);
  put(dir, 'PROJECT.md', '# Toolshed\n');
  put(dir, 'ROADMAP.md', '# Roadmap: Toolshed\n\n## Phases\n');
  return dir;
}

test('an old-path project is one a start may move: check answers the switch and writes nothing', (t) => {
  const dir = phaseProject(t);
  const before = tree(dirname(dir));
  const r = check(dir);
  assert.deepEqual([r.ok, r._exit, r.action], [true, 0, 'switch'], JSON.stringify(r));
  assert.ok(r.switch, JSON.stringify(r));
  assert.deepEqual(tree(dirname(dir)), before);
});

test('an old-path project with something in the way of the move is refused naming what to clear, by check and start alike, with nothing written', (t) => {
  /** @type {[string, (dir: string) => void, RegExp, RegExp][]} */
  const cases = [
    ['an archive no switch made', (d) => mkdirSync(join(d, '_archive-old-path')), /_archive-old-path is already there/, /move that folder aside/],
    ['a records folder that is a link', (d) => { renameSync(join(d, 'records'), join(d, 'real-records')); symlinkSync(join(d, 'real-records'), join(d, 'records')); },
      /records is not a real folder \(symlinked-records\)/, /put the records folder back as a real folder/],
  ];
  for (const [name, make, detail, hint] of cases) {
    const dir = phaseProject(t);
    make(dir);
    const before = tree(dirname(dir));
    for (const r of [check(dir), start(dir)]) {
      assert.deepEqual([r.ok, r._exit, r.reason], [false, 1, 'old-path'], `${name}: ${JSON.stringify(r)}`);
      assert.match(r.detail, detail, name);
      assert.match(r.hint, hint, name);
      assert.match(r.hint, /nothing was written$/, name);
    }
    assert.deepEqual(tree(dirname(dir)), before, name);
  }
});

test('a switch with a cycle open carries only unfinished phases and their success criteria into the backlog', (t) => {
  const dir = phaseProject(t, { ...CLOSED, cycleOpen: true });
  const roadmap = `# Roadmap: Toolshed

## Phases

- [x] **Phase 1: Catalog** - List all tools
- [ ] **Phase 2: Loans** - Lend a tool

## Phase Details

### Phase 1: Catalog
**Success Criteria:**
1. The catalog lists every tool.

### Phase 2: Loans
**Success Criteria:**
1. A member can borrow a tool.
2. The catalog shows the tool as on loan.
`;
  put(dir, 'ROADMAP.md', roadmap);
  const before = tree(dirname(dir));
  const preview = check(dir);
  assert.deepEqual([preview.ok, preview._exit, preview.action], [true, 0, 'switch'], JSON.stringify(preview));
  assert.deepEqual(preview.switch.copy, ['ROADMAP.md: 1 unfinished phase, added to agile/backlog.json']);
  assert.deepEqual(tree(dirname(dir)), before);
  const r = run(dir, ['start', '--expect', preview.digest]);
  assert.deepEqual([r.ok, r._exit, r.action], [true, 0, 'switch'], JSON.stringify(r));
  assert.deepEqual(r.switched.copy, preview.switch.copy);
  assert.deepEqual(run(dir, ['backlog', 'show']).record.map(({ record }) => [record.name, record.outcome, record.done_when]), [
    ['Loans', 'Lend a tool', ['A member can borrow a tool.', 'The catalog shows the tool as on loan.']],
  ]);
  assert.equal(readFileSync(join(oldPathArchive(dir), 'ROADMAP.md'), 'utf8'), roadmap);
  assert.equal(readState(dir).reason, 'agile-path');
  assert.equal(existsSync(switchListFile(dir)), false);
});

const MEMBER = 'records/deferred/2/DEFERRED-diff-plan-1.json';
const putMember = (dir, rel = MEMBER) => put(dir, rel, `${JSON.stringify({ phase: '2', trigger: 'diff', discriminator: 'plan-1', round: 1,
  base: 'abc1234', head: 'HEAD', base_id: 'a'.repeat(40), head_id: 'b'.repeat(40),
  findings: [{ file: 'tools.mjs', line: 1, severity: 'high', claim: 'missing tool', failure_scenario: 'search misses a tool' }] })}\n`);

/** An old-path project with no state file, as a first switch from a hand-made planning folder finds it. */
function bareProject(t) {
  const dir = answerSetup(join(scratch('cad-agile-switch-', t), '.planning'));
  put(dir, 'PROJECT.md', '# Toolshed\n');
  assert.equal(existsSync(join(dir, 'records', 'state.json')), false);
  return dir;
}

test('a switch before landing archives the release and queues review files with no ruling, even when unreadable as JSON', (t) => {
  /** @type {[string, (dir: string) => void, string][]} */
  const cases = [
    ['an unruled deferred member', (d) => putMember(d), MEMBER],
    ['a risk-carry folder', (d) => mkdirSync(join(d, 'records', 'risk-carry'), { recursive: true }), 'records/risk-carry'],
    ['a deferred member that is not JSON', (d) => put(d, MEMBER, 'not json\n'), MEMBER],
  ];
  for (const [name, make, path] of cases) {
    for (const dir of [phaseProject(t), bareProject(t)]) {
      make(dir);
      const ruled = 'phases/2/records/DEFERRED-diff-plan-1.json';
      putMember(dir, ruled);
      put(dir, ruled.replace('DEFERRED-', 'ADJUDICATION-'), '{}\n');
      const before = tree(dirname(dir));
      const preview = check(dir);
      assert.deepEqual([preview.ok, preview._exit, preview.action], [true, 0, 'switch'], name);
      assert.deepEqual(preview.switch.copy, path === MEMBER
        ? ['Review findings with no ruling: 1 file, added to agile/backlog.json as one item'] : [], name);
      assert.deepEqual(tree(dirname(dir)), before, name);
      const r = start(dir);
      assert.deepEqual([r.ok, r._exit, r.action], [true, 0, 'switch'], `${name}: ${JSON.stringify(r)}`);
      assert.deepEqual(r.switched.copy, preview.switch.copy, name);
      assert.deepEqual(run(dir, ['backlog', 'show']).record.map(({ record }) => [record.outcome, record.done_when]), path === MEMBER
        ? [[`.planning/_archive-old-path/${MEMBER}`, ['Each finding in those files is fixed, filed or declined']]] : [], name);
      assert.equal(existsSync(join(oldPathArchive(dir), path)), true, name);
      if (path === MEMBER) assert.equal(readFileSync(join(oldPathArchive(dir), path), 'utf8'), before[`.planning/${path}`], name);
      assert.equal(existsSync(switchListFile(dir)), false, name);
    }
  }
});

test('a project with just PROJECT.md and its config switches without a state file', (t) => {
  const bare = bareProject(t);
  assert.equal(check(bare).ok, true);
  assert.equal(start(bare).ok, true);
  assert.equal(readState(bare).reason, 'agile-path');
  assert.equal(readFileSync(join(oldPathArchive(bare), 'PROJECT.md'), 'utf8'), '# Toolshed\n');
  assert.equal(existsSync(join(oldPathArchive(bare), 'records', 'state.json')), false, 'no state to copy, no copy');
});

test('a switch interrupted after the marker archives the deferred file and queues its findings on restart', (t) => {
  const dir = phaseProject(t);
  putMember(dir);
  const listed = check(dir).switch.archive;
  writeFileSync(switchListFile(dir), `${listed.join('\n')}\n`);
  mkdirSync(join(oldPathArchive(dir), 'records'), { recursive: true });
  cpSync(join(dir, 'records', 'state.json'), join(oldPathArchive(dir), 'records', 'state.json'));
  assert.equal(markAgile(dir, join(oldPathArchive(dir), 'records', 'state.json')).ok, true);
  const r = start(dir);
  assert.deepEqual([r.ok, r.finished], [true, true], JSON.stringify(r));
  assert.equal(existsSync(join(oldPathArchive(dir), MEMBER)), true);
  assert.deepEqual(run(dir, ['backlog', 'show']).record.map(({ record }) => record.outcome), ['.planning/_archive-old-path/' + MEMBER]);
  assert.equal(existsSync(switchListFile(dir)), false);
});

test('check names what a switch archives and what it leaves, the user\'s own files and a design among the left', (t) => {
  const dir = phaseProject(t);
  for (const rel of ['REQUIREMENTS.md', 'STATE.md', 'CAPTURE.md', 'CAPTURE.md.lock', 'ARCHIVE.md', 'state.json', 'tasks/fix-typo/RECORD.md',
    'spikes/probe/SPIKE.md', 'debug/hang.md', 'research/RESEARCH.md', '_archive-v1.0.0/1/PLAN-1.md', 'REVIEW-risk_surface-v1.0.0.md',
    'trace.jsonl', 'reads.1.jsonl.claim.123', 'records/ARCHIVE.md', 'records/DECLINED.md', 'records/FILED.md', 'records/FILED.md.lock',
    'records/trace.jsonl', 'records/reads.jsonl', 'records/deferred/1/ADJUDICATION-diff-plan-1.json', 'records/codemap/index.json',
    'records/.gitignore', 'drafts/notes.md', 'notes.txt', 'config.json.bak']) put(dir, rel);
  mkdirSync(join(dir, 'phases'));
  // Cadence never wrote seldon/, so the switch leaves it where it is
  put(dir, 'seldon/brief.md');
  put(dir, 'seldon/next/prd.md');
  const before = tree(dirname(dir));
  const r = check(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.switch.archive, ['ARCHIVE.md', 'CAPTURE.md', 'CAPTURE.md.lock', 'PROJECT.md', 'REQUIREMENTS.md', 'REVIEW-risk_surface-v1.0.0.md',
    'ROADMAP.md', 'STATE.md', '_archive-v1.0.0', 'debug', 'phases', 'reads.1.jsonl.claim.123', 'records/.gitignore', 'records/ARCHIVE.md', 'records/DECLINED.md',
    'records/FILED.md', 'records/FILED.md.lock', 'records/deferred', 'records/reads.jsonl', 'records/state.json', 'records/trace.jsonl', 'research',
    'spikes', 'state.json', 'tasks', 'trace.jsonl']);
  // the ignore file goes with the logs it ignores: its rules are anchored to its folder, so left behind they'd ignore nothing
  assert.deepEqual(r.switch.leave, ['config.json', 'config.json.bak', 'drafts', 'notes.txt', 'records/codemap', 'seldon']);
  assert.deepEqual(tree(dirname(dir)), before);
});

// The project holds every kind of file a switch moves or leaves.
function richProject(t) {
  const dir = phaseProject(t);
  for (const rel of ['REQUIREMENTS.md', 'STATE.md', 'CAPTURE.md', 'ARCHIVE.md', 'state.json', 'tasks/fix-typo/RECORD.md', 'spikes/probe/SPIKE.md',
    '_archive-v1.0.0/1/PLAN-1.md', 'trace.jsonl', 'records/ARCHIVE.md', 'records/DECLINED.md', 'records/FILED.md', 'records/trace.jsonl',
    'records/reads.jsonl', 'records/codemap/index.json', 'records/.gitignore', 'drafts/notes.md', 'notes.txt']) put(dir, rel, `${rel}\n`);
  mkdirSync(join(dir, 'phases'));
  put(dir, 'seldon/brief.md');
  return { dir };
}

const LEFT = ['config.json', 'drafts/notes.md', 'notes.txt', 'records/codemap/index.json', 'seldon/brief.md'];

test('a start on an old-path project moves every listed path into the archive byte for byte, marks it and leaves the rest', (t) => {
  const { dir } = richProject(t);
  const listed = check(dir).switch.archive;
  const before = tree(dir);
  const state = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
  const r = start(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.switched.archive, listed);
  const archive = oldPathArchive(dir);
  for (const [p, bytes] of Object.entries(before)) {
    const moved = listed.some((rel) => p === rel || p.startsWith(`${rel}/`)) && p !== 'records/state.json';
    if (moved) assert.equal(tree(archive)[p], bytes, `${p} in the archive`);
    // the records ignore file is the one path a start writes again, below
    if (moved && p !== 'records/.gitignore') assert.equal(existsSync(join(dir, p.replace(/\/$/, ''))), false, `${p} gone from the top`);
    if (LEFT.includes(p)) assert.equal(readFileSync(join(dir, p), 'utf8'), bytes, `${p} left`);
  }
  assert.equal(readFileSync(join(archive, 'records', 'state.json'), 'utf8'), state);
  assert.equal(readState(dir).reason, 'agile-path');
  for (const name of OLD_PATH_ARCHIVED) assert.equal(existsSync(join(dir, name)), false, name);
  assert.equal(existsSync(switchListFile(dir)), false);
  assert.match(readFileSync(join(dir, 'records', '.gitignore'), 'utf8'), /^\/trace\.jsonl$/m);
});

test('a start stopped after each of its writes is finished by the next to the tree a clean start leaves', (t) => {
  const clean = richProject(t);
  const listed = check(clean.dir).switch.archive;
  assert.equal(start(clean.dir).ok, true);
  const want = tree(clean.dir);
  const paths = listed.filter((rel) => rel !== 'records/state.json');
  const moveBy = (dir, rels) => { for (const rel of rels) { mkdirSync(dirname(join(oldPathArchive(dir), rel)), { recursive: true }); renameSync(join(dir, rel), join(oldPathArchive(dir), rel)); } };
  const listAndCopy = (dir, copy = true) => {
    writeFileSync(switchListFile(dir), `${listed.join('\n')}\n`);
    if (!copy) return;
    mkdirSync(join(oldPathArchive(dir), 'records'), { recursive: true });
    cpSync(join(dir, 'records', 'state.json'), join(oldPathArchive(dir), 'records', 'state.json'));
  };
  const marked = (dir) => { listAndCopy(dir); assert.equal(markAgile(dir, join(oldPathArchive(dir), 'records', 'state.json')).ok, true); };
  /** @type {[string, (dir: string) => void][]} */
  const rows = [
    ['the list', (d) => listAndCopy(d, false)],
    ['the state copy', (d) => listAndCopy(d)],
    ['inside the copy\'s write', (d) => { listAndCopy(d, false); put(oldPathArchive(d), 'records/state.json.99999.0.tmp', '{"half\n'); }],
    ['the marker', marked],
    ['some moves', (d) => { marked(d); moveBy(d, paths.slice(0, 6)); }],
    ['every move', (d) => { marked(d); moveBy(d, paths); }],
  ];
  for (const [name, stop] of rows) {
    const { dir } = richProject(t);
    stop(dir);
    const r = start(dir);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`);
    assert.deepEqual(tree(dir), want, name);
  }
  // a hook writing the run record after it moved: the new log is the new path's own, and the archived one keeps its bytes
  const hooked = richProject(t);
  marked(hooked.dir);
  moveBy(hooked.dir, ['records/trace.jsonl', 'PROJECT.md']);
  put(hooked.dir, 'records/trace.jsonl', 'a new run\n');
  assert.equal(start(hooked.dir).ok, true);
  assert.deepEqual(tree(hooked.dir), { ...want, 'records/trace.jsonl': 'a new run\n' });
  // the rename done and the list not yet removed: the next start removes it and says the move is finished
  const late = richProject(t);
  assert.equal(start(late.dir).ok, true);
  writeFileSync(switchListFile(late.dir), `${listed.join('\n')}\n`);
  const r = start(late.dir);
  assert.deepEqual([r.ok, r.finished, r.switched.archive], [true, true, listed], JSON.stringify(r));
  assert.deepEqual(tree(late.dir), want);
});

test('a list left by a stopped move that names a path no switch moves is refused, and nothing moves', (t) => {
  for (const wrong of ['drafts', 'records/codemap', '../outside', 'seldon/a/b', 'agile.switch', 'seldon/next', 'records/..\\..\\..\\victim.txt', '_archive-x\\..\\..\\victim.txt', '']) {
    const { dir } = richProject(t);
    writeFileSync(switchListFile(dir), `PROJECT.md\n${wrong}\n`);
    mkdirSync(join(oldPathArchive(dir), 'records'), { recursive: true });
    cpSync(join(dir, 'records', 'state.json'), join(oldPathArchive(dir), 'records', 'state.json'));
    assert.equal(markAgile(dir, join(oldPathArchive(dir), 'records', 'state.json')).ok, true);
    const before = tree(dirname(dir));
    const r = start(dir);
    if (wrong === '') { assert.equal(r.ok, true, JSON.stringify(r)); continue; }
    assert.deepEqual([r.ok, r.reason], [false, 'switch-list'], `${wrong}: ${JSON.stringify(r)}`);
    assert.match(r.detail, new RegExp(`names ${JSON.stringify(wrong).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`), wrong);
    assert.deepEqual(tree(dirname(dir)), before, wrong);
  }
});

test('the marker takes an old-path state\'s place only with a copy of its bytes beside it, and a marked project\'s copy is never written again', (t) => {
  const dir = phaseProject(t);
  const copy = join(oldPathArchive(dir), 'records', 'state.json');
  const old = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
  assert.equal(markAgile(dir).reason, 'state-present');
  assert.equal(readState(dir).kind, 'valid');
  mkdirSync(dirname(copy), { recursive: true });
  assert.deepEqual(markAgile(dir, copy), { ok: true, changed: true });
  assert.equal(readFileSync(copy, 'utf8'), old);
  assert.equal(readState(dir).reason, 'agile-path');
  assert.deepEqual(markAgile(dir, copy), { ok: true, changed: false });
  assert.equal(readFileSync(copy, 'utf8'), old);
});

test('the marker preserves an open cycle byte for byte in the archive', (t) => {
  const dir = phaseProject(t, { ...CLOSED, cycleOpen: true });
  const old = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
  const copy = join(oldPathArchive(dir), 'records', 'state.json');
  mkdirSync(dirname(copy), { recursive: true });
  const r = markAgile(dir, copy);
  assert.deepEqual(r, { ok: true, changed: true });
  assert.equal(readState(dir).reason, 'agile-path');
  assert.equal(readFileSync(copy, 'utf8'), old);
});

test('two starts at once switch the project once, and the archived state is always the old one', async (t) => {
  for (let i = 0; i < 10; i++) {
    const { dir } = richProject(t);
    const old = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json'), ...WHO };
    const both = [0, 1].map(() => spawn('node', [AGILE, 'start', '--dir', dir], { env }));
    const outs = both.map((c) => new Promise((done) => { let out = ''; c.stdout.on('data', (b) => { out += b; }); c.on('close', () => done(JSON.parse(out))); }));
    const rs = await Promise.all(outs);
    assert.equal(readFileSync(join(oldPathArchive(dir), 'records', 'state.json'), 'utf8'), old, `trial ${i}`);
    assert.ok(rs.some((r) => r.ok), JSON.stringify(rs));
    for (const r of rs) assert.ok(r.ok || r.reason === 'switch-locked', JSON.stringify(r));
    assert.equal(existsSync(switchListFile(dir)), false);
    assert.equal(readState(dir).reason, 'agile-path');
  }
});

test('a held switch lock, an archive that is a link or a file, and a path in both places are refused by name, and nothing moves', (t) => {
  const outside = scratch('cad-agile-outside-', t);
  /** @type {[string, string, (dir: string) => void, RegExp][]} */
  const cases = [
    ['another start moving it', 'switch-locked', (d) => writeFileSync(`${switchListFile(d)}.lock`, ''), /another start is moving this project/],
    ['an archive linked out of the tree', 'old-path', (d) => { writeFileSync(switchListFile(d), 'PROJECT.md\n'); symlinkSync(outside, oldPathArchive(d)); }, /move that folder aside/],
    ['an archived file the switch didn\'t put there', 'old-path', (d) => { writeFileSync(switchListFile(d), 'PROJECT.md\n'); put(oldPathArchive(d), 'PROJECT.md'); }, /move that folder aside/],
    ['a marked project with its archive\'s records linked out', 'switch-archive', (d) => {
      writeFileSync(switchListFile(d), 'PROJECT.md\nROADMAP.md\n');
      mkdirSync(oldPathArchive(d));
      assert.equal(markAgile(d, join(scratch('cad-agile-copy-', t), 'state.json')).ok, true);
      symlinkSync(outside, join(oldPathArchive(d), 'records'));
    }, /records is not a real folder/],
    ['a marked project with a path in both places', 'switch-twins', (d) => {
      writeFileSync(switchListFile(d), 'PROJECT.md\nROADMAP.md\n');
      mkdirSync(join(oldPathArchive(d), 'records'), { recursive: true });
      assert.equal(markAgile(d, join(oldPathArchive(d), 'records', 'state.json')).ok, true);
      put(oldPathArchive(d), 'PROJECT.md', '# an older copy\n');
    }, /PROJECT\.md is both at the top of .* and in .*_archive-old-path/],
  ];
  for (const [name, reason, make, hint] of cases) {
    const { dir } = richProject(t);
    make(dir);
    const before = tree(dirname(dir));
    const away = tree(outside);
    const r = start(dir);
    assert.deepEqual([r.ok, r.reason], [false, reason], `${name}: ${JSON.stringify(r)}`);
    assert.match(`${r.detail} ${r.hint}`, hint, name);
    assert.deepEqual(tree(dirname(dir)), before, name);
    assert.deepEqual(tree(outside), away, name);
  }
  // a link where the state's copy goes is replaced, never written through
  const { dir } = richProject(t);
  const target = join(outside, 'precious');
  writeFileSync(target, 'precious\n');
  writeFileSync(switchListFile(dir), 'PROJECT.md\n');
  mkdirSync(join(oldPathArchive(dir), 'records'), { recursive: true });
  symlinkSync(target, join(oldPathArchive(dir), 'records', 'state.json'));
  const old = readFileSync(join(dir, 'records', 'state.json'), 'utf8');
  assert.equal(start(dir).ok, true);
  assert.equal(readFileSync(target, 'utf8'), 'precious\n');
  assert.equal(lstatSync(join(oldPathArchive(dir), 'records', 'state.json')).isSymbolicLink(), false);
  assert.equal(readFileSync(join(oldPathArchive(dir), 'records', 'state.json'), 'utf8'), old);
});


/** The lines agile.md's commit step runs, its stage-switch paths put where it says. @param {string[]} paths */
function commitStep(paths) {
  const md = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile.md'), 'utf8');
  const block = md.split('```').find((b) => b.includes('commit -m "docs: move to the agile path"'));
  assert.ok(block, 'agile.md has the commit step');
  assert.match(block, / '<each path stage-switch named>'\n$/, 'its paths go on the commit line alone');
  return block.replace("'<each path stage-switch named>'", paths.map((p) => `'${p}'`).join(' '));
}

test('/cad-agile has no "isn\'t built yet" line, and runs the setup ask before the start, the setup write and git init before the commit, and the epic after it', () => {
  const md = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile.md'), 'utf8');
  const skill = readFileSync(join(HERE, '..', 'skills', 'cad-agile', 'SKILL.md'), 'utf8');
  const block = md.split('```').find((b) => b.includes('Switched: {N of start\'s switched.archive}'));
  assert.ok(block, 'agile.md has the report step');
  for (const [name, text] of [['the report', block], ['agile.md', md], ['the skill', skill]]) assert.ok(!/isn't built yet/.test(text), `${name} says adding an epic isn't built yet`);
  const at = (needle) => { const i = md.indexOf(needle); assert.ok(i >= 0, `agile.md has ${needle}`); return i; };
  const start = at('<step name="start">');
  const commit = at('<step name="commit">');
  const askRead = md.search(/agile-setup\.md` and run its ask\s+step/);
  const writeRead = md.search(/agile-setup\.md`'s write step/);
  assert.ok(askRead > 0 && askRead < start, 'the setup ask is read before the start step');
  assert.ok(writeRead > start && writeRead < commit, 'the setup write is run after the start and before the commit step');
  assert.ok(at('agile-epic.md') > commit, 'the epic workflow is read after the commit step');
  assert.equal((md.match(/git init/g) ?? []).length, 1, 'git init is named once');
  assert.ok(at('git init') > start && at('git init') < commit, 'the git init line is after the start and before the commit step');
  assert.ok(!md.slice(commit, at('<step name="report">')).includes('git init'), 'the commit step holds no git init');
  assert.match(skill, /argument-hint: "\[--brief <design folder>\]"/);
});

test('/cad-agile shows the copy list after the leave list and before the Switch question, and the report counts what was copied', () => {
  const md = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile.md'), 'utf8');
  const ask = md.slice(md.indexOf('<step name="ask">'), md.indexOf('<step name="start">'));
  const at = (needle) => { const i = ask.indexOf(needle); assert.ok(i >= 0, `the ask step has ${needle}`); return i; };
  assert.ok(at('switch.leave') < at('switch.copy') && at('switch.copy') < at('header: "Switch"'), 'the copy list comes between the leave list and the question');
  assert.match(ask.slice(at('switch.copy'), at('header: "Switch"')), /left out when\s+that list is empty/);
  const report = md.slice(md.indexOf('<step name="report">'), md.indexOf('<step name="epic">'));
  assert.match(report, /switched\.copy/);
});

test('a switch commit that was refused ends the run at the report, so no epic is added on top of it', () => {
  const md = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile.md'), 'utf8');
  const commit = md.slice(md.indexOf('<step name="commit">'), md.indexOf('<step name="report">'));
  assert.match(commit, /`stage-switch`'s `ok:false`, a guard stop or a git refusal, go to `report` with the reason and end the run: no epic is added\./);
  assert.ok(md.indexOf('agile-epic.md') > md.indexOf('<step name="report">'), 'the epic step follows the report');
});

test('a switch commits each file git tracked at its archived place and the marker, and nothing else, by the lines agile.md gives', (t) => {
  const { dir } = richProject(t);
  const root = dirname(dir);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  // anchored, so once the log is under the archive no line ignores it
  writeFileSync(join(root, '.gitignore'), '/.planning/trace.jsonl\n');
  put(root, 'notes.md', 'mine\n');
  put(dir, 'spikes/gone/SPIKE.md');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  assert.equal(git('commit', '-q', '-m', 'old path').status, 0);
  const tracked = git('ls-files', '--', '.planning').stdout.split('\n').filter(Boolean);
  // the user's own: a tracked file removed, an untracked review beside a phase, another file staged
  rmSync(join(dir, 'spikes', 'gone'), { recursive: true });
  put(dir, '_archive-v1.0.0/1/REVIEW-diff.md', 'unruled\n');
  put(root, 'notes.md', 'mine, edited\n');
  git('add', 'notes.md');

  assert.equal(start(dir).ok, true);
  const staged = run(dir, ['stage-switch']);
  assert.equal(staged.ok, true, JSON.stringify(staged));
  const index = git('diff', '--cached', '--name-only').stdout;
  assert.deepEqual(run(dir, ['stage-switch']), staged, 'a run stopped before the commit stages the same again');
  assert.equal(git('diff', '--cached', '--name-only').stdout, index);
  assert.ok(staged.paths.includes('.planning/_archive-old-path') && staged.paths.includes('.planning/records/state.json'), JSON.stringify(staged.paths));
  assert.ok(!staged.paths.includes('.planning/records'), 'records/ is named by the entries that moved, never whole');

  const committed = spawnSync('sh', ['-c', commitStep(staged.paths)], { cwd: root, encoding: 'utf8', env });
  assert.equal(committed.status, 0, committed.stderr);
  const files = git('show', '--no-renames', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean);
  const moved = tracked.filter((p) => existsSync(join(oldPathArchive(dir), p.slice('.planning/'.length))));
  for (const p of moved) {
    assert.ok(files.includes(`.planning/_archive-old-path/${p.slice('.planning/'.length)}`), `${p} committed at its archived place`);
    if (p !== '.planning/records/state.json' && p !== '.planning/records/.gitignore') assert.ok(files.includes(p), `${p} committed gone`);
  }
  for (const p of ['.planning/records/state.json', '.planning/records/.gitignore']) assert.ok(files.includes(p), p);
  const theirs = (p) => moved.includes(p) || p === '.planning/spikes/gone/SPIKE.md' || p.startsWith('.planning/_archive-old-path/') || p.startsWith('.planning/agile/')
    || ['.planning/records/state.json', '.planning/records/.gitignore', '.planning/config.json', '.github/cadence/coverage-policy.json'].includes(p);
  assert.deepEqual(files.filter((p) => !theirs(p)), [], 'the commit holds the switch and the start alone');
  for (const p of ['.planning/_archive-old-path/trace.jsonl', '.planning/_archive-old-path/_archive-v1.0.0/1/REVIEW-diff.md']) {
    assert.ok(!files.includes(p), `${p} was never tracked, so the switch doesn't commit it`);
    assert.match(git('status', '--porcelain', '--', p).stdout, /^\?\? /, p);
  }
  assert.equal(git('diff', '--cached', '--name-only').stdout, 'notes.md\n', 'the user\'s own staged file stays staged and out of the commit');
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'nothing tracked under .planning is left changed');
  assert.deepEqual(run(dir, ['stage-switch']), { ok: true, staged: 0, paths: [], _exit: 0 }, 'once committed there is nothing to stage');
});

test('a start that isn\'t a switch stages nothing', (t) => {
  const plain = join(scratch('cad-agile-plain-', t), '.planning');
  spawnSync('git', ['init', '-q'], { cwd: dirname(plain) });
  assert.equal(start(answerSetup(plain)).ok, true);
  assert.deepEqual(run(plain, ['stage-switch']), { ok: true, staged: 0, paths: [], _exit: 0 });
});

// Start switches a project with its planning folder tracked in git.
function switchedTracked(t, extra = () => {}) {
  const { dir } = richProject(t);
  const root = dirname(dir);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  extra(dir);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  assert.equal(git('commit', '-q', '-m', 'old path').status, 0);
  return { dir, root, env, git };
}

test('a switch whose staged copies the user committed by hand still commits the old places gone, and a file written later under an archived name stays the user\'s', (t) => {
  const { dir, root, env, git } = switchedTracked(t);
  assert.equal(start(dir).ok, true);
  assert.equal(run(dir, ['stage-switch']).ok, true);
  // a run stopped here, and the user's own plain commit took the staged copies with it
  assert.equal(git('commit', '-q', '-m', 'mine').status, 0);
  const again = run(dir, ['stage-switch']);
  assert.ok(again.paths.includes('.planning/PROJECT.md'), JSON.stringify(again));
  assert.equal(spawnSync('sh', ['-c', commitStep(again.paths)], { cwd: root, encoding: 'utf8', env }).status, 0);
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'no old place is left deleted and uncommitted');
  // a design the user writes under a name the switch archived is theirs, not a move
  put(dir, 'PROJECT.md', '# my own notes\n');
  git('add', '.planning/PROJECT.md');
  assert.deepEqual(run(dir, ['stage-switch']), { ok: true, staged: 0, paths: [], _exit: 0 });
});

test('a tracked name holding a glob character stages that file alone, never an untracked neighbour it would match', (t) => {
  const { dir, root, env, git } = switchedTracked(t, (d) => put(d, 'tasks/fix-typo/NOTE*.md', 'tracked\n'));
  put(dir, 'tasks/fix-typo/NOTE-x.md', 'untracked\n');
  assert.equal(start(dir).ok, true);
  const staged = run(dir, ['stage-switch']);
  assert.equal(spawnSync('sh', ['-c', commitStep(staged.paths)], { cwd: root, encoding: 'utf8', env }).status, 0);
  const files = git('show', '--no-renames', '--name-only', '--format=', 'HEAD').stdout.split('\n');
  assert.ok(files.includes('.planning/_archive-old-path/tasks/fix-typo/NOTE*.md'));
  assert.ok(!files.includes('.planning/_archive-old-path/tasks/fix-typo/NOTE-x.md'));
  assert.match(git('status', '--porcelain', '--', '.planning/_archive-old-path/tasks/fix-typo/NOTE-x.md').stdout, /^\?\? /);
});

test('an old-path project that keeps a folder of its own named agile is switched, and that folder stays', (t) => {
  const dir = phaseProject(t);
  put(dir, 'agile/mine.md', 'mine\n');
  assert.equal(start(dir).ok, true);
  assert.equal(readFileSync(join(dir, 'agile', 'mine.md'), 'utf8'), 'mine\n');
  assert.equal(readState(dir).reason, 'agile-path');
});

test('a switch archives CAPTURE.md and the debug folder even when the project holds nothing else', (t) => {
  const dir = join(scratch('cad-agile-capture-', t), '.planning');
  put(dir, 'CAPTURE.md', '## Todos\n\n- [ ] one\n');
  put(dir, 'debug/hang.md', 'hang\n');
  const r = start(dir);
  assert.deepEqual([r.ok, r.action, r.switched?.archive], [true, 'switch', ['CAPTURE.md', 'debug']], JSON.stringify(r));
  assert.equal(readFileSync(join(oldPathArchive(dir), 'CAPTURE.md'), 'utf8'), '## Todos\n\n- [ ] one\n');
  assert.equal(readFileSync(join(oldPathArchive(dir), 'debug', 'hang.md'), 'utf8'), 'hang\n');
  assert.deepEqual(readdirSync(dir).sort(), ['_archive-old-path', 'agile', 'records']);
});

test('a project 4.5.1\'s agile path made is refused as needing converting, and its tree is as it was', (t) => {
  const dir = join(scratch('cad-agile-legacy-', t), '.planning');
  put(dir, 'records/state.json', '{\n  "layout": 2,\n  "path": "agile"\n}\n');
  put(dir, 'agile/release.md', '# a 4.5.1 release\n');
  const before = tree(dirname(dir));
  for (const r of [check(dir), start(dir)]) {
    assert.deepEqual([r.ok, r._exit, r.reason], [false, 1, 'agile-needs-converting'], JSON.stringify(r));
    assert.match(r.hint, /needs converting/);
  }
  assert.deepEqual(tree(dirname(dir)), before);
});

test('a project already on this path is left unchanged by a second start, and a missing agile folder is made', (t) => {
  const dir = phaseProject(t);
  assert.equal(start(dir).action, 'switch');
  const before = tree(dirname(dir));
  const again = start(dir);
  assert.deepEqual([again.ok, again.action], [true, 'already'], JSON.stringify(again));
  assert.deepEqual(tree(dirname(dir)), before);
  rmSync(join(dir, 'agile'), { recursive: true });
  assert.equal(start(dir).ok, true);
  assert.equal(lstatSync(join(dir, 'agile')).isDirectory(), true);
});

test('planning calls except capture refuse a phase project until it switches, and only why.mjs reads the archive', (t) => {
  const dir = phaseProject(t);
  const planning = join(HERE, '..', 'cadence-core', 'bin', 'planning.mjs');
  const call = (args) => JSON.parse(spawnSync('node', [planning, ...args, '--dir', dir], { encoding: 'utf8' }).stdout);
  const commands = call([]).detail.match(/subcommand: (.*) \(got/)[1].split(' | ');
  const before = tree(dir);
  for (const name of commands.filter((n) => n !== 'capture')) {
    const r = call([name]);
    assert.deepEqual([r.ok, r.reason], [false, 'old-path'], `${name}: ${JSON.stringify(r)}`);
    assert.match(r.hint, /\/cad-agile/);
  }
  assert.deepEqual(tree(dir), before);
  assert.equal(start(dir).ok, true);
  assert.equal(call(['deferred', 'list']).ok, true);
  // the archive has one reader: oldPathArchive is called in the module that spells it, in this script and in why.mjs, and no other file spells the folder
  const bin = join(HERE, '..', 'cadence-core', 'bin');
  const sources = readdirSync(bin, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs'));
  const using = (needle) => sources.filter((f) => readFileSync(join(bin, f), 'utf8').includes(needle)).map((f) => f.split('\\').join('/')).sort();
  assert.deepEqual(using('oldPathArchive'), ['agile.mjs', 'lib/agile-paths.mjs', 'why.mjs']);
  assert.deepEqual(using('_archive-old-path'), ['lib/agile-paths.mjs']);
});

test('two starts at once on a new folder both end on the same marked project', async (t) => {
  const dir = join(scratch('cad-agile-two-new-', t), '.planning');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  const rs = await Promise.all([0, 1].map(() => new Promise((done) => {
    const c = spawn('node', [AGILE, 'start', '--dir', dir], { env });
    let out = '';
    c.stdout.on('data', (b) => { out += b; });
    c.on('close', () => done(JSON.parse(out)));
  })));
  for (const r of rs) assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(Object.keys(tree(dir)), ['agile/', 'records/', 'records/.gitignore', 'records/state.json']);
  assert.equal(readState(dir).reason, 'agile-path');
});

test('a switch whose commit never happened is committed by the commit step\'s next run, though that run\'s start changes nothing', (t) => {
  const { dir, root, env, git } = switchedTracked(t);
  assert.equal(start(dir).action, 'switch');
  // the run stopped before its commit; the list is gone, so the next start has nothing to move
  const again = start(dir);
  assert.deepEqual([again.ok, again.action], [true, 'already'], JSON.stringify(again));
  const staged = run(dir, ['stage-switch']);
  assert.ok(staged.paths.includes('.planning/PROJECT.md') && staged.paths.includes('.planning/_archive-old-path'), JSON.stringify(staged.paths));
  const committed = spawnSync('sh', ['-c', commitStep(staged.paths)], { cwd: root, encoding: 'utf8', env });
  assert.equal(committed.status, 0, committed.stderr);
  const files = git('show', '--no-renames', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean);
  for (const p of ['.planning/PROJECT.md', '.planning/_archive-old-path/PROJECT.md', '.planning/records/state.json']) assert.ok(files.includes(p), p);
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'nothing tracked under .planning is left changed');
});

test('a tracked link among the old path\'s files is committed at its archived place with the rest of the move', (t) => {
  const { dir, root, env, git } = switchedTracked(t, (d) => { rmSync(join(d, 'REQUIREMENTS.md')); symlinkSync('PROJECT.md', join(d, 'REQUIREMENTS.md')); });
  assert.equal(start(dir).ok, true);
  const staged = run(dir, ['stage-switch']);
  assert.ok(staged.paths.includes('.planning/REQUIREMENTS.md'), JSON.stringify(staged));
  assert.equal(spawnSync('sh', ['-c', commitStep(staged.paths)], { cwd: root, encoding: 'utf8', env }).status, 0);
  assert.equal(git('ls-tree', 'HEAD', '.planning/_archive-old-path/REQUIREMENTS.md').stdout.split(' ')[0], '120000', 'committed as a link');
  assert.deepEqual(git('status', '--porcelain', '--', '.planning').stdout.split('\n').filter((l) => l && !l.startsWith('??')), [], 'no old place is left deleted');
});

test('a start told what the check showed refuses a project that has changed since, and writes nothing', (t) => {
  const dir = answerSetup(join(scratch('cad-agile-expect-', t), '.planning'));
  const marking = check(dir);
  assert.equal(marking.action, 'mark');
  put(dir, 'PROJECT.md', '# written after the check\n');
  const before = tree(dirname(dir));
  const r = run(dir, ['start', '--expect', marking.digest]);
  assert.deepEqual([r.ok, r.reason], [false, 'changed'], JSON.stringify(r));
  assert.deepEqual(tree(dirname(dir)), before);

  const shown = check(dir);
  put(dir, 'ROADMAP.md', '# added after the list was approved\n');
  const wider = run(dir, ['start', '--expect', shown.digest]);
  assert.deepEqual([wider.ok, wider.reason], [false, 'changed'], JSON.stringify(wider));
  assert.equal(existsSync(oldPathArchive(dir)), false);

  const now = check(dir);
  const last = run(dir, ['start', '--expect', now.digest]);
  assert.equal(last.action, 'switch', `${JSON.stringify(last)} the digest of what is there now lets the start through`);
});

const CAPTURE_TEXT = '# Capture\n\n## Todos\n- [ ] first open todo\n- [x] a closed todo\n- [ ] second open todo\n\n## Seeds\n- None.\n';
const REQUIREMENTS_TEXT = '# Requirements: Toolshed\n\n## Active\n\n- [ ] **XX-02**: two\n- [ ] **XX-05**: five\n- [x] **XX-01**: shipped\n';

/** A project with open work in five files. */
function carryProject(t) {
  const dir = phaseProject(t);
  put(dir, 'PROJECT.md', '# Toolshed\n\n## Core Value\nTools, found fast.\n');
  put(dir, 'REQUIREMENTS.md', REQUIREMENTS_TEXT);
  put(dir, 'CAPTURE.md', CAPTURE_TEXT);
  put(dir, 'records/DECLINED.md', '# Declined\n\n- no to a thing\n');
  put(dir, 'records/FILED.md', '# Filed\n\n- an issue\n');
  return dir;
}

test('check lists what a switch copies beside what it archives, one line for each old file that carries something, and writes nothing', (t) => {
  const dir = carryProject(t);
  const before = tree(dirname(dir));
  const r = check(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  const [project, requirements, capture, declined, filed] = r.switch.copy;
  assert.equal(r.switch.copy.length, 5, JSON.stringify(r.switch.copy));
  assert.match(project, /^PROJECT\.md:.*agile\/project\.md$/);
  assert.match(requirements, /^REQUIREMENTS\.md: 2 open requirements.*XX-05.*agile\/REQUIREMENTS\.md$/);
  assert.match(capture, /^CAPTURE\.md: 2 items.*agile\/backlog\.json$/);
  assert.match(declined, /^records\/DECLINED\.md:.*agile\/declined\.md$/);
  assert.match(filed, /^records\/FILED\.md:.*agile\/filed\.md$/);
  assert.deepEqual(tree(dirname(dir)), before, 'every file, bytes included');
});

test('a project whose old files carry nothing has an empty copy list, and a link among them is never followed', (t) => {
  const dir = phaseProject(t);
  assert.deepEqual(check(dir).switch.copy, []);
  writeFileSync(join(dirname(dir), 'outside.md'), CAPTURE_TEXT);
  symlinkSync(join(dirname(dir), 'outside.md'), join(dir, 'CAPTURE.md'));
  assert.deepEqual(check(dir).switch.copy, []);
});

test('a capture added after the check makes a start with its digest refuse as changed, with nothing written', (t) => {
  const dir = carryProject(t);
  const { digest } = check(dir);
  put(dir, 'CAPTURE.md', `${CAPTURE_TEXT}- [ ] a third\n`);
  const before = tree(dirname(dir));
  const r = run(dir, ['start', '--expect', digest]);
  assert.deepEqual([r.ok, r.reason], [false, 'changed'], JSON.stringify(r));
  assert.deepEqual(tree(dirname(dir)), before);
});

test('an old file that is not a plain file refuses check and start naming it, and a copy target already in agile/ does too, with nothing written', (t) => {
  const folder = carryProject(t);
  rmSync(join(folder, 'CAPTURE.md'));
  mkdirSync(join(folder, 'CAPTURE.md'));
  const inWay = carryProject(t);
  put(inWay, 'agile/filed.md', 'mine\n');
  for (const [dir, named] of [[folder, join(folder, 'CAPTURE.md')], [inWay, 'agile/filed.md']]) {
    const before = tree(dirname(dir));
    for (const r of [check(dir), start(dir)]) {
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.ok(r.detail.includes(named), r.detail);
      assert.match(r.hint, /nothing was written$/);
    }
    assert.deepEqual(tree(dirname(dir)), before, named);
  }
});

const items = (dir) => run(dir, ['backlog', 'show']).record.map((e) => [e.record.name, e.record.epic]);
const OPEN_ITEMS = [['first open todo', ''], ['second open todo', '']];

test('a start copies the open work: captures become backlog items, requirements and the highest number reach agile/, and the old files stay archived byte for byte', (t) => {
  const dir = carryProject(t);
  const copy = check(dir).switch.copy;
  const old = Object.fromEntries(['PROJECT.md', 'REQUIREMENTS.md', 'CAPTURE.md', 'records/DECLINED.md', 'records/FILED.md'].map((rel) => [rel, readFileSync(join(dir, rel), 'utf8')]));
  const r = start(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.switched.copy, copy);
  assert.deepEqual(items(dir), OPEN_ITEMS);
  const requirements = readFileSync(join(dir, 'agile', 'REQUIREMENTS.md'), 'utf8');
  assert.match(requirements, /^- \*\*XX-02\*\*: two\n- \*\*XX-05\*\*: five\n/m);
  assert.doesNotMatch(requirements, /\*\*XX-01\*\*/);
  assert.match(requirements, /\n## Highest IDs carried from the old path\n\n- XX-05\n$/);
  assert.match(readFileSync(join(dir, 'agile', 'project.md'), 'utf8'), /### Core Value\n\nTools, found fast\./);
  assert.equal(readFileSync(join(dir, 'agile', 'filed.md'), 'utf8'), old['records/FILED.md']);
  assert.equal(readFileSync(join(dir, 'agile', 'declined.md'), 'utf8'), old['records/DECLINED.md']);
  for (const [rel, bytes] of Object.entries(old)) assert.equal(readFileSync(join(oldPathArchive(dir), rel), 'utf8'), bytes, `${rel} archived`);
  assert.equal(existsSync(switchListFile(dir)), false);
});

test('a switched todo is named by its first sentence with the (backlog) tag off, and its whole text, tag off, is the outcome', (t) => {
  const dir = carryProject(t);
  const long = `(backlog) ${'Make the archive walk skip every link it meets on the way down '.repeat(2).trim()} and say so. More after.`;
  put(dir, 'CAPTURE.md', `# Capture\n\n## Todos\n- [ ] (backlog) Fix the flaky clock. It drifts when the host sleeps.\n- [ ] ${long}\n`);
  assert.equal(start(dir).ok, true);
  const got = run(dir, ['backlog', 'show']).record.map((e) => [e.record.name, e.record.outcome]);
  assert.deepEqual(got[0], ['Fix the flaky clock', 'Fix the flaky clock. It drifts when the host sleeps.']);
  assert.equal(got[1][1], long.replace('(backlog) ', ''));
  assert.ok(got[1][0].length <= 101 && got[1][0].endsWith('…') && long.includes(got[1][0].slice(0, -1)), got[1][0]);
});

test('a start stopped after its moves, with the journal down and none, some or all of its writes applied, is finished by the next with each item once', (t) => {
  const clean = carryProject(t);
  const listed = check(clean).switch.archive;
  assert.equal(start(clean).ok, true);
  const want = tree(clean);
  const agile = join(clean, 'agile');
  const written = ['backlog.json', 'project.md', 'filed.md', 'declined.md', 'REQUIREMENTS.md'];
  const journal = JSON.stringify({ writes: written.map((path) => ({ path, text: readFileSync(join(agile, path), 'utf8') })) }, null, 2);
  /** @type {[string, number | null][]} each stop: how many writes are applied, null for no journal */
  const rows = [['before the journal', null], ['journal down, none applied', 0], ['journal down, first applied', 1], ['every write applied, journal still down', 5]];
  for (const [name, applied] of rows) {
    const dir = carryProject(t);
    // the stop is a finished switch with the copy taken back out and the list put back: the archive holds the old files and the marker is down
    assert.equal(start(dir).ok, true);
    for (const f of written) rmSync(join(dir, 'agile', f), { force: true });
    writeFileSync(switchListFile(dir), `${listed.join('\n')}\n`);
    if (applied !== null) {
      writeFileSync(join(dir, 'agile', 'pending.json'), `${journal}\n`);
      for (const f of written.slice(0, applied)) writeFileSync(join(dir, 'agile', f), readFileSync(join(agile, f), 'utf8'));
    }
    const r = start(dir);
    assert.deepEqual([r.ok, r.finished], [true, true], `${name}: ${JSON.stringify(r)}`);
    assert.deepEqual(tree(dir), want, name);
    assert.deepEqual(items(dir), OPEN_ITEMS, name);
  }
});

test('a finish with no sign finds a file of its own kind already in agile/ and refuses naming it, leaving every file as it was, then finishes once it is moved', (t) => {
  const clean = carryProject(t);
  const listed = check(clean).switch.archive;
  assert.equal(start(clean).ok, true);
  const want = tree(clean);
  const written = ['backlog.json', 'project.md', 'filed.md', 'declined.md', 'REQUIREMENTS.md'];
  const fenced = '# Requirements\n\n```\n## Highest IDs carried from the old path\n```\n';
  for (const [rel, text] of [['project.md', 'mine\n'], ['REQUIREMENTS.md', fenced]]) {
    const dir = carryProject(t);
    assert.equal(start(dir).ok, true);
    for (const f of written) rmSync(join(dir, 'agile', f), { force: true });
    writeFileSync(switchListFile(dir), `${listed.join('\n')}\n`);
    put(dir, `agile/${rel}`, text);
    const before = tree(dirname(dir));
    const r = start(dir);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.ok(r.detail.includes(join(dir, 'agile', rel)), r.detail);
    assert.deepEqual(tree(dirname(dir)), before, `${rel}: nothing was written`);
    renameSync(join(dir, 'agile', rel), join(dirname(dir), `moved-${rel}`));
    const again = start(dir);
    assert.deepEqual([again.ok, again.finished], [true, true], JSON.stringify(again));
    assert.deepEqual(tree(dir), want, rel);
    assert.deepEqual(items(dir), OPEN_ITEMS, rel);
  }
});

test('a second start on the finished project says it is already on the agile path and changes no file', (t) => {
  const dir = carryProject(t);
  assert.equal(start(dir).ok, true);
  const before = tree(dirname(dir));
  const r = start(dir);
  assert.deepEqual([r.ok, r.action], [true, 'already'], JSON.stringify(r));
  assert.deepEqual(tree(dirname(dir)), before);
});

/** The carry project with everything committed in a repository, as switchedTracked does for the rich one. */
function carryTracked(t, extra = () => {}) {
  const dir = carryProject(t);
  extra(dir);
  const root = dirname(dir);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  assert.equal(git('commit', '-q', '-m', 'old path').status, 0);
  return { dir, root, env, git };
}

const AGILE_FILES = ['backlog.json', 'declined.md', 'filed.md', 'project.md', 'REQUIREMENTS.md'].map((f) => `.planning/agile/${f}`);

test('the switch commit holds the five files the copy wrote, and stage-switch asks for nothing once it has landed', (t) => {
  const { dir, root, env, git } = carryTracked(t);
  assert.equal(start(dir).ok, true);
  const staged = run(dir, ['stage-switch']);
  for (const p of AGILE_FILES) assert.ok(staged.paths.includes(p), `${p} in ${JSON.stringify(staged.paths)}`);
  const index = git('diff', '--cached', '--name-only').stdout;
  const again = run(dir, ['stage-switch']);
  assert.deepEqual([again.staged, again.paths], [staged.staged, staged.paths]);
  assert.equal(git('diff', '--cached', '--name-only').stdout, index, 'a second call leaves the index as it was');
  const committed = spawnSync('sh', ['-c', commitStep(staged.paths)], { cwd: root, encoding: 'utf8', env });
  assert.equal(committed.status, 0, committed.stderr);
  const held = git('ls-tree', '-r', '--name-only', 'HEAD').stdout.split('\n');
  for (const p of AGILE_FILES) assert.ok(held.includes(p), `HEAD holds ${p}`);
  assert.equal(git('status', '--porcelain', '--', '.planning/agile').stdout, '');
  assert.deepEqual(run(dir, ['stage-switch']), { ok: true, staged: 0, paths: [], _exit: 0 });
});

test('an agile file written after the switch landed is never taken into a move-to-the-agile-path commit', (t) => {
  const { dir, root, env } = carryTracked(t, (d) => rmSync(join(d, 'records', 'FILED.md')));
  assert.equal(start(dir).ok, true);
  const staged = run(dir, ['stage-switch']);
  assert.equal(spawnSync('sh', ['-c', commitStep(staged.paths)], { cwd: root, encoding: 'utf8', env }).status, 0);
  put(dir, 'agile/filed.md', 'written later\n');
  assert.deepEqual(run(dir, ['stage-switch']), { ok: true, staged: 0, paths: [], _exit: 0 });
});

test('stage-switch takes no agile file on a project that never switched', (t) => {
  const fresh = answerSetup(join(scratch('cad-agile-switch-', t), '.planning'));
  assert.equal(start(fresh).action, 'mark');
  const root = dirname(fresh);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...WHO };
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root, env });
  put(fresh, 'agile/backlog.json', '{"order":[],"items":[]}\n');
  assert.deepEqual(run(fresh, ['stage-switch']), { ok: true, staged: 0, paths: [], _exit: 0 });
});

test('a switch leaves the settings and the code map where they are, and the setup questions still read the answers', (t) => {
  const dir = phaseProject(t);
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  config.workflow = { max_plan_tasks: 5 };
  const configText = `${JSON.stringify(config, null, 2)}\n`;
  writeFileSync(join(dir, 'config.json'), configText);
  put(dir, 'records/codemap/index.json', '{"modules":[]}\n');
  const setup = () => run(dir, ['setup']);
  const read = () => spawnSync('node', [join(HERE, '..', 'cadence-core', 'bin', 'config.mjs'), 'get', 'workflow.max_plan_tasks'],
    { cwd: dirname(dir), encoding: 'utf8', env: { ...process.env, CADENCE_GLOBAL_CONFIG: join(dirname(dir), 'no-global.json') } });
  const open = setup().open;
  assert.deepEqual(open, []);
  assert.equal(JSON.parse(read().stdout).values['workflow.max_plan_tasks'], 5);
  assert.equal(start(dir).ok, true);
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), configText);
  assert.equal(readFileSync(join(dir, 'records', 'codemap', 'index.json'), 'utf8'), '{"modules":[]}\n');
  assert.equal(existsSync(join(oldPathArchive(dir), 'config.json')), false);
  assert.equal(existsSync(join(oldPathArchive(dir), 'records', 'codemap')), false);
  assert.deepEqual(setup().open, open);
  assert.equal(JSON.parse(read().stdout).values['workflow.max_plan_tasks'], 5);
});

test('a switch leaves a project\'s branch settings in config.json byte for byte, and archives no config', (t) => {
  const dir = phaseProject(t);
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  config.git = { ...config.git, auto_branch: 'off', on_protected: 'allow' };
  const before = `${JSON.stringify(config, null, 2)}\n`;
  writeFileSync(join(dir, 'config.json'), before);
  const r = start(dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), before);
  assert.equal(existsSync(join(oldPathArchive(dir), 'config.json')), false);
});
