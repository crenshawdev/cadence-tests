// Zero-dep tests for epic intake: the new epic call, end to end on scratch projects started through agile.mjs.
// Run: node --test tests/agile-intake.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agileDir, backlogFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { DESIGN_FILES, readDesign } from '../cadence-core/bin/lib/seldon-design.mjs';
import { AGILE_BIN, agileCli as cli, agileEnv as envFor, answerSetup, payloadFile as payload, scratch, stampState, startedAgile } from './planning.test.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const started = (t) => startedAgile('cad-intake-', t);

const made = (dir, ...args) => { const r = cli(dir, ...args.slice(0, 2), '--payload', payload(dir, args[2])); assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const intake = (dir, body) => cli(dir, 'epic', 'intake', '--payload', payload(dir, body));

/** Every file under the agile folder with its bytes, as one sorted list. */
function tree(dir) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(agileDir(dir), rel)).sort()) {
      const p = rel ? `${rel}/${name}` : name;
      if (lstatSync(join(agileDir(dir), p)).isDirectory()) { out.push(`${p}/`); walk(p); } else out.push([p, readFileSync(join(agileDir(dir), p), 'utf8')]);
    }
  };
  walk('');
  return out;
}
const backlog = (dir) => JSON.parse(readFileSync(backlogFile(agileDir(dir)), 'utf8'));

const TWO = {
  name: 'Lending', outcome: 'A reader can borrow a book',
  items: [
    { name: 'Catalog', done_when: ['a book is listed', 'every section is done  when its lines hold '] },
    { name: 'Loans', done_when: ['a loan is recorded'] },
  ],
};

test('--at top puts the new items above everything in payload order, --at bottom matches no --at, and another value is refused', (t) => {
  const dir = started(t);
  made(dir, 'backlog', 'add', { name: 'an old item' });
  made(dir, 'backlog', 'add', { name: 'another old item' });
  const top = cli(dir, 'epic', 'intake', '--payload', payload(dir, TWO), '--at', 'top');
  assert.equal(top.ok, true, JSON.stringify(top));
  assert.deepEqual(backlog(dir).order, ['BL-3', 'BL-4', 'BL-1', 'BL-2']);
  const bottom = cli(dir, 'epic', 'intake', '--payload', payload(dir, { ...TWO, name: 'Second' }), '--at', 'bottom');
  assert.equal(bottom.ok, true, JSON.stringify(bottom));
  assert.deepEqual(backlog(dir).order, ['BL-3', 'BL-4', 'BL-1', 'BL-2', 'BL-5', 'BL-6']);
  const before = tree(dir);
  const bad = cli(dir, 'epic', 'intake', '--payload', payload(dir, { ...TWO, name: 'Third' }), '--at', 'middle');
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'bad-placement');
  assert.deepEqual(tree(dir), before);
});

test('on a project with E-02 already there, a payload of two items writes E-03 and two items at the bottom, in order', (t) => {
  const dir = started(t);
  made(dir, 'epic', 'add', { id: 'E-02', name: 'Old', outcome: 'Already here' });
  made(dir, 'backlog', 'add', { name: 'an old item' });
  made(dir, 'story', 'add', { delivers: 'a story', acceptance: ['it works'], files: ['a.mjs'], builds_on: [], epic: '', size: 'S' });
  assert.deepEqual(backlog(dir).order, ['BL-1', 'ST-1']);
  const got = intake(dir, TWO);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record.id, 'E-03');
  assert.deepEqual(got.record, { id: 'E-03', name: 'Lending', outcome: 'A reader can borrow a book', status: 'open', requirements: [], spine_decisions: [], source: '' });
  assert.deepEqual(cli(dir, 'epic', 'show', '--id', 'E-03').record, got.record);
  const b = backlog(dir);
  assert.deepEqual(b.order, ['BL-1', 'ST-1', 'BL-2', 'BL-3']);
  assert.deepEqual(b.items.slice(1), TWO.items.map((it, i) => ({ id: `BL-${i + 2}`, name: it.name, epic: 'E-03', done_when: it.done_when, outcome: '', requirements: [], spine_decisions: [] })));
  assert.deepEqual(got.items, b.items.slice(1));
});

test('an epic folder spelled in lower case counts when the next ID is picked, so no existing epic.json is overwritten', (t) => {
  const dir = started(t);
  mkdirSync(join(agileDir(dir), 'epics', 'e-01'), { recursive: true });
  writeFileSync(join(agileDir(dir), 'epics', 'e-01', 'epic.json'), 'kept\n');
  const got = intake(dir, TWO);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record.id, 'E-02');
  assert.equal(readFileSync(join(agileDir(dir), 'epics', 'e-01', 'epic.json'), 'utf8'), 'kept\n');
});

test('a payload with no item, an empty epic name, or an unknown field is refused, and the agile folder is byte-identical', (t) => {
  const dir = started(t);
  made(dir, 'backlog', 'add', { name: 'an old item' });
  const before = tree(dir);
  for (const body of [{ ...TWO, items: [] }, { ...TWO, name: '  ' }, { ...TWO, extra: 1 }, { ...TWO, items: [{ name: 'x', done_when: [], extra: 1 }] }, { name: 'x', outcome: '' }]) {
    const r = intake(dir, body);
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.equal(typeof r.hint, 'string');
    assert.deepEqual(tree(dir), before);
  }
});

test('with a sprint open holding a story in progress, the add leaves every file that existed as it was, and backlog.json only grows at the bottom', (t) => {
  const dir = started(t);
  const story = { delivers: 'a story', acceptance: ['it works'], files: ['a.mjs'], builds_on: [], epic: '', size: 'S' };
  made(dir, 'story', 'add', story);
  made(dir, 'story', 'add', story);
  made(dir, 'backlog', 'add', { name: 'an uncut item', done_when: ['it is cut'] });
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'ready').ok, true);
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-2', '--to', 'ready').ok, true);
  made(dir, 'sprint', 'add', { epic: '', stories: ['ST-1'] });
  assert.equal(cli(dir, 'story', 'move', '--id', 'ST-1', '--to', 'in-progress').ok, true);
  assert.equal(cli(dir, 'story', 'show', '--id', 'ST-1').record.status, 'in-progress');
  const before = tree(dir);
  const oldBacklog = backlog(dir);
  const got = intake(dir, TWO);
  assert.equal(got.ok, true, JSON.stringify(got));
  const after = new Map(tree(dir).filter((e) => Array.isArray(e)));
  for (const e of before) {
    if (!Array.isArray(e) || e[0] === 'backlog.json') continue;
    assert.equal(after.get(e[0]), e[1], `${e[0]} changed`);
  }
  const b = backlog(dir);
  assert.deepEqual(b.order.slice(0, oldBacklog.order.length), oldBacklog.order);
  assert.deepEqual(b.items.slice(0, oldBacklog.items.length), oldBacklog.items);
  assert.equal(b.order.length, oldBacklog.order.length + 2);
});

test('two adds started at once leave two epics with distinct IDs and every item exactly once', async (t) => {
  const dir = started(t);
  const run = (name) => new Promise((res) => {
    const p = spawn('node', [AGILE_BIN, 'epic', 'intake', '--payload', payload(dir, { ...TWO, name }), '--dir', dir], { env: envFor(dir), stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => res(JSON.parse(out)));
  });
  const [a, b] = await Promise.all([run('First'), run('Second')]);
  const wins = [a, b].filter((r) => r.ok);
  for (const r of [a, b]) if (!r.ok) assert.equal(r.reason, 'agile-locked', JSON.stringify(r));
  assert.ok(wins.length >= 1);
  assert.equal(new Set(wins.map((r) => r.record.id)).size, wins.length);
  assert.deepEqual(readdirSync(join(agileDir(dir), 'epics')).sort(), wins.map((r) => r.record.id).sort());
  const b2 = backlog(dir);
  assert.equal(b2.items.length, wins.length * 2);
  assert.equal(new Set(b2.order).size, b2.order.length);
  for (const r of wins) assert.deepEqual(b2.items.filter((it) => it.epic === r.record.id).map((it) => it.name), ['Catalog', 'Loans']);
});

const FIXTURE = join(HERE, 'fixtures', 'seldon-design');
let copies = 0;
/** A copy of the fixture design beside the project, `edit` free to change it. */
function designCopy(dir, edit = () => {}) {
  const folder = join(dirname(dir), `design-${copies++}`);
  cpSync(FIXTURE, folder, { recursive: true });
  edit(folder);
  return folder;
}
const brief = (dir, folder) => cli(dir, 'epic', 'intake', '--brief', folder);
const texts = (folder) => Object.fromEntries(DESIGN_FILES.map((n) => [n, readFileSync(join(folder, n), 'utf8')]));

test('a design folder adds one epic named for its title and one item per epics.md section, in order, each keeping what the design holds', (t) => {
  const dir = started(t);
  const folder = designCopy(dir);
  const { design } = readDesign(texts(folder));
  const got = brief(dir, folder);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.record.id, 'E-01');
  assert.equal(got.record.name, design.title);
  assert.equal(got.record.name, 'Toolshed');
  assert.match(got.record.source, /^sha256:[0-9a-f]{64}$/);
  assert.equal(got.record.outcome.split('\n')[0], design.brief.Solution.split('\n')[0]);
  const b = backlog(dir);
  assert.deepEqual(b.items.map((it) => it.name), ['Catalog', 'Lending', 'Reminders']);
  assert.deepEqual(b.order, ['BL-1', 'BL-2', 'BL-3']);
  for (const [i, p] of design.phases.entries()) {
    const it = b.items[i];
    assert.equal(it.epic, 'E-01');
    assert.deepEqual(it.done_when, p.success_criteria);
    assert.match(it.done_when.at(-1), /^Everything built so far, this epic included/);
    assert.equal(it.outcome.split('\n')[0], p.description);
    for (const text of [it.outcome, got.record.outcome]) {
      assert.ok(text.includes(`Boundaries: ${p.boundaries}`));
      assert.ok(text.includes('Depends on: ' + (p.builds_on.map((id) =>
        `${id} (${design.phases.find((other) => other.epic === id).name})`).join(', ') || 'None')));
    }
    assert.deepEqual(it.requirements, p.requirements);
    assert.deepEqual(it.spine_decisions.map((d) => d.id), p.spine_decisions.map((d) => d.id));
    assert.deepEqual(it.spine_decisions, p.spine_decisions);
  }
  assert.deepEqual(got.record.requirements, ['CAT-01', 'CAT-02', 'LOAN-01', 'LOAN-02', 'NFR-01', 'NFR-02', 'LOAN-03']);
  assert.deepEqual(got.record.spine_decisions.map((d) => d.id), ['S-02', 'S-04', 'S-05', 'S-06', 'S-01', 'S-03']);
  assert.deepEqual(cli(dir, 'epic', 'show', '--id', 'E-01').record, got.record);
});

test("an apostrophe in the design folder reaches intake unchanged", (t) => {
  const dir = started(t);
  const path = join(dirname(dir), "owner's design");
  cpSync(FIXTURE, path, { recursive: true });
  assert.equal(brief(dir, path).record.name, 'Toolshed');
});

test('a refused intake offers no commit and an intake returns its paths and those of one that never committed', (t) => {
  const dir = started(t);
  const root = dirname(dir);
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root }).status, 0);
  const unrelated = join(dir, 'agile/epics/E-01/epic.json');
  const first = intake(dir, TWO);
  assert.equal(intake(dir, { items: [] }).paths, undefined);
  const again = intake(dir, TWO);
  assert.equal(again.resumed, true);
  assert.deepEqual(again.record, first.record);
  assert.equal(backlog(dir).items.length, 2);
  assert.deepEqual(again.paths, ['.planning/agile/epics/E-01/epic.json', '.planning/agile/backlog.json']);
  assert.equal(spawnSync('git', ['add', '--', ...again.paths], { cwd: root }).status, 0);
  assert.equal(intake(dir, TWO).resumed, true);
  assert.equal(backlog(dir).items.length, 2);
  assert.equal(JSON.parse(readFileSync(unrelated)).id, first.record.id);
  assert.deepEqual(intake(dir, { ...TWO, name: 'Another' }).paths,
    ['.planning/agile/epics/E-02/epic.json', '.planning/agile/backlog.json', '.planning/agile/epics/E-01/epic.json']);
});

test('the same design added again is refused naming the first epic and writes nothing, and one changed byte makes a second epic', (t) => {
  const dir = started(t);
  const folder = designCopy(dir);
  assert.equal(brief(dir, folder).record.id, 'E-01');
  const before = tree(dir);
  const again = brief(dir, folder);
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'already-added');
  assert.match(again.detail, /E-01/);
  assert.deepEqual(tree(dir), before);
  const changed = designCopy(dir, (f) => writeFileSync(join(f, 'brief.md'), `${readFileSync(join(f, 'brief.md'), 'utf8')} `));
  const second = brief(dir, changed);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.record.id, 'E-02');
  assert.notEqual(second.record.source, cli(dir, 'epic', 'show', '--id', 'E-01').record.source);
});

test('a design with a "done when" line that is not a list item, or with no spine.md, is refused with its issues and writes nothing', (t) => {
  const dir = started(t);
  const before = tree(dir);
  const plain = designCopy(dir, (f) => {
    const p = join(f, 'epics.md');
    writeFileSync(p, readFileSync(p, 'utf8').replace('**Done when:**\n', '**Done when:**\nA line that is no list item\n'));
  });
  const lost = brief(dir, plain);
  assert.equal(lost.ok, false);
  assert.equal(lost.reason, 'design-refused');
  assert.ok(lost.issues.some((i) => i.file === 'epics.md' && i.id === 'E-01' && i.problem.includes('A line that is no list item')), JSON.stringify(lost.issues));
  assert.deepEqual(tree(dir), before);
  const noSpine = designCopy(dir, (f) => rmSync(join(f, 'spine.md')));
  const missing = brief(dir, noSpine);
  assert.equal(missing.ok, false);
  assert.ok(missing.issues.some((i) => i.file === 'spine.md'), JSON.stringify(missing.issues));
  assert.deepEqual(tree(dir), before);
});

test('--brief with --payload, with neither, or with a path that is not a folder is refused and writes nothing', (t) => {
  const dir = started(t);
  const folder = designCopy(dir);
  const before = tree(dir);
  const both = cli(dir, 'epic', 'intake', '--brief', folder, '--payload', payload(dir, TWO));
  assert.deepEqual([both.ok, both.reason], [false, 'intake-source']);
  const neither = cli(dir, 'epic', 'intake');
  assert.deepEqual([neither.ok, neither.reason], [false, 'intake-source']);
  const gone = brief(dir, join(dirname(dir), 'no-such-design'));
  assert.deepEqual([gone.ok, gone.reason], [false, 'no-design-dir']);
  const file = brief(dir, join(folder, 'brief.md'));
  assert.deepEqual([file.ok, file.reason], [false, 'no-design-dir']);
  assert.deepEqual(tree(dir), before);
});

// The switch carries a single requirement from REQUIREMENTS.md.
function switched(t, line) {
  const dir = answerSetup(join(scratch('cad-intake-switch-', t), '.planning'));
  stampState(dir);
  writeFileSync(join(dir, 'PROJECT.md'), '# Toolshed\n');
  writeFileSync(join(dir, 'ROADMAP.md'), '# Roadmap: Toolshed\n\n## Phases\n');
  writeFileSync(join(dir, 'REQUIREMENTS.md'), `# Requirements: Toolshed\n\n## Active\n\n${line}\n`);
  const r = cli(dir, 'start');
  assert.equal(r.ok, true, JSON.stringify(r));
  return dir;
}

test('after a switch that carried CAT-02, a design using CAT-01 and CAT-02 is refused naming both and writes nothing, however the highest is padded', (t) => {
  for (const line of ['- [ ] **CAT-02**: search', '- [ ] **CAT-2**: search']) {
    const dir = switched(t, line);
    const before = tree(dir);
    const got = brief(dir, designCopy(dir));
    assert.equal(got.ok, false, JSON.stringify(got));
    assert.equal(got.reason, 'requirement-ids-used');
    assert.match(got.detail, /CAT-01/);
    assert.match(got.detail, /CAT-02/);
    assert.match(got.hint, /nothing was written$/);
    assert.deepEqual(tree(dir), before);
  }
});

test('the same switched project adds the design renumbered past the carried highest, and an --payload item naming CAT-01', (t) => {
  const dir = switched(t, '- [ ] **CAT-02**: search');
  const renumber = (f) => {
    for (const name of DESIGN_FILES) writeFileSync(join(f, name), readFileSync(join(f, name), 'utf8').replaceAll('CAT-02', 'CAT-04').replaceAll('CAT-01', 'CAT-03'));
  };
  const got = brief(dir, designCopy(dir, renumber));
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.ok(got.record.requirements.includes('CAT-03') && got.record.requirements.includes('CAT-04'), JSON.stringify(got.record.requirements));
  const viaPayload = intake(dir, { ...TWO, items: [{ name: 'Old name', done_when: ['it is done'], requirements: ['CAT-01'] }] });
  assert.equal(viaPayload.ok, true, JSON.stringify(viaPayload));
});

// /cad-agile reads agile-epic.md to add an epic.
const EPIC_MD = readFileSync(join(HERE, '..', 'cadence-core', 'workflows', 'agile-epic.md'), 'utf8');

test('intake asks placement only for a populated backlog and passes it on both paths', () => {
  assert.match(EPIC_MD, /agile\.mjs backlog show[^]*none recommended[^]*`bottom` and don't ask[^]*"Top -[^]*"Bottom -/);
  assert.deepEqual([...EPIC_MD.matchAll(/agile\.mjs" (.*)$/gm)].map(m => m[1]), [
    "epic intake --brief '<folder>' --at <top|bottom>", 'epic intake --payload <D>/payload.json --at <top|bottom>',
  ]);
});

test('only a successful intake that permits commits stages its own paths', () => {
  assert.match(EPIC_MD, /ok:false[^]*report[^]*`paths`[^]*`commit` is true[^]*git-guard\.md[^]*git add -- <each path>\ngit commit -m "docs: add epic <epic ID>" -- <each path>/);
});

function trackedIntake(t, capture = false) {
  const dir = started(t);
  const root = dirname(dir);
  const env = envFor(dir);
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  if (capture) writeFileSync(join(agileDir(dir), 'backlog.md'), '## Todos\n\n- [ ] an old capture\n');
  git('add', '-A');
  assert.equal(git('commit', '-qm', 'start').status, 0);
  return { dir, root, env, git };
}

test('ignored records and disabled documentation commits keep the epic local', (t) => {
  const { root, dir } = trackedIntake(t);
  assert.equal(intake(dir, TWO).commit, true);
  writeFileSync(join(root, '.gitignore'), '.planning/agile/epics/E-02/\n');
  const ignored = intake(dir, { ...TWO, name: 'Second' });
  assert.equal(ignored.commit, false);
  assert.ok(ignored.ignored.includes('.planning/agile/epics/E-02/epic.json'));
  const config = join(dir, 'config.json');
  const settings = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, JSON.stringify({ ...settings, planning: { commit_docs: false } }));
  const local = intake(dir, { ...TWO, name: 'Third' });
  assert.deepEqual([local.ok, local.commit, local.ignored], [true, false, []]);
});

test('after an interrupted intake the committed backlog has a record for every epic it names', (t) => {
  const { root, dir, env, git } = trackedIntake(t);
  const first = intake(dir, { ...TWO, name: 'First' });
  assert.deepEqual(first.paths, ['.planning/agile/epics/E-01/epic.json', '.planning/agile/backlog.json']);
  const second = intake(dir, { ...TWO, name: 'Second' });
  assert.deepEqual([second.ok, second.commit, second.record.id], [true, true, 'E-02']);
  const commands = EPIC_MD.match(/^git add .+\ngit commit .+$/m)[0];
  const run = spawnSync('sh', ['-c', commands.replaceAll('<each path>', second.paths.join(' ')).replace('<epic ID>', second.record.id)],
    { cwd: root, encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  const committed = JSON.parse(git('show', 'HEAD:.planning/agile/backlog.json').stdout);
  const ids = [...new Set(committed.items.map(item => item.epic))];
  assert.deepEqual(ids, ['E-01', 'E-02']);
  const paths = git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n');
  assert.deepEqual(paths, ['.planning/agile/backlog.json', ...ids.map(id => `.planning/agile/epics/${id}/epic.json`)]);
});

test('resuming intake keeps the tracked capture deletion beside the migrated backlog', (t) => {
  const { dir } = trackedIntake(t, true);
  const first = intake(dir, TWO);
  assert.deepEqual(first.paths, ['.planning/agile/epics/E-01/epic.json', '.planning/agile/backlog.json', '.planning/agile/backlog.md']);
  const again = intake(dir, TWO);
  assert.deepEqual([again.resumed, again.commit], [true, true]);
  assert.deepEqual(again.paths, first.paths);
});
