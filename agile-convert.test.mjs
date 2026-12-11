// Zero-dep tests for what converting a 4.5.x agile tree does: the one epic, the backlog items, the requirements text and the moves, read and never written.
// Run: node --test tests/agile-convert.test.mjs
// Also the shared fixture for agile-conversion.test.mjs: `write45` and the answers below are exported, and the tests register only when this file is the entry.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { convertPlan } from '../cadence-core/bin/lib/agile-convert.mjs';
import { agileDir, backlogFile } from '../cadence-core/bin/lib/agile-paths.mjs';
import { fileTree, isEntryFile, scratch } from './planning.test.mjs';

const test = isEntryFile(import.meta.url) ? nodeTest : () => {};

const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

const epicText = ({ id, title, status, requirements, doneWhen, outcome }) => `---
epic: ${id}
title: ${title}
status: ${status}
builds_on: None
requirements: ${requirements.join(', ')}
---

# ${id}: ${title}

## Outcome

${outcome}

## Boundaries

Nothing else.

## Done when

${doneWhen.map((l) => `- ${l}`).join('\n')}

## Spine decisions

None.

## Decisions

None yet.
`;

const storyText = ({ id, title, status, requirements, acceptedWhen, delivers }) => `---
story: ${id}
title: ${title}
size: S
status: ${status}
builds_on: None
requirements: ${requirements.join(', ')}
---

# ${id}: ${title}

## Delivers

${delivers}

## Accepted when

${acceptedWhen.map((l) => `- ${l}`).join('\n')}

## Result

None yet.
`;

/** A requirements file as 4.5.1's close and start write it. */
const requirementsText = ({ title, held, deferred = [], earlier = [] }) => `# Requirements: ${title}

## Requirements

### Loans

${held.map(([id, text]) => `- **${id}**: ${text}`).join('\n') || ''}

## Deferred

${deferred.map(([id, text]) => `- **${id}**: ${text}`).join('\n') || 'None.'}
${earlier.length ? `\n## Highest IDs of earlier releases\n\n${earlier.map((id) => `- ${id}`).join('\n')}\n` : ''}`;

/** An epic's folder with its file and stories. */
function epic45(where, e, stories = []) {
  put(join(where, 'epics', e.id, 'epic.md'), epicText(e));
  for (const s of stories) put(join(where, 'epics', e.id, `${s.id}.md`), storyText(s));
}

export const LENDING = { id: 'E-04', title: 'Lending desk', status: 'in-progress', requirements: ['LOAN-09'], doneWhen: ['a member borrows a tool', 'a member returns it'], outcome: 'The desk lends tools.' };
export const STORIES = [
  { id: 'E-04-1', title: 'Borrow', status: 'done', requirements: ['LOAN-09'], acceptedWhen: ['borrowing works'], delivers: 'A borrow.' },
  { id: 'E-04-2', title: 'Return', status: 'review', requirements: ['LOAN-09'], acceptedWhen: ['returning works', 'a late return is flagged'], delivers: 'A return.' },
  { id: 'E-04-3', title: 'Renew', status: 'backlog', requirements: ['LOAN-09'], acceptedWhen: ['renewing works'], delivers: 'A renewal.' },
];

/**
 * A 4.5.x agile folder under `agile`, as the released path wrote it: the release "Lending" listing E-03, E-04 and E-05, the closed release 1.0.0,
 * the open requirements, one capture, and the files a conversion leaves where they are.
 * @param {string} agile
 */
export function write45(agile) {
  put(join(agile, 'release.md'), '# Release: Lending\n\n## Goal\n\nMembers borrow tools from the shed.\n\n## Epics\n\n- E-03: Catalogue\n- E-04: Lending desk\n- E-05: Late fees\n');
  epic45(agile, { id: 'E-03', title: 'Catalogue', status: 'done', requirements: ['LOAN-08'], doneWhen: ['tools are listed'], outcome: 'A catalogue.' }, [
    { id: 'E-03-1', title: 'List', status: 'done', requirements: ['LOAN-08'], acceptedWhen: ['listing works'], delivers: 'A list.' },
    { id: 'E-03-2', title: 'Search', status: 'done', requirements: ['LOAN-08'], acceptedWhen: ['search works'], delivers: 'A search.' },
  ]);
  put(join(agile, 'epics', 'E-03', 'retro.md'), '# Retro\n');
  epic45(agile, LENDING, STORIES);
  epic45(agile, { id: 'E-05', title: 'Late fees', status: 'backlog', requirements: ['LOAN-09'], doneWhen: ['a late fee is charged'], outcome: 'Fees.' });
  put(join(agile, 'REQUIREMENTS.md'), requirementsText({
    title: 'Lending', held: [['LOAN-08', 'tools are listed'], ['LOAN-09', 'a member borrows a tool']], deferred: [['CAT-04', 'photos of tools']], earlier: ['LOAN-07'],
  }));
  put(join(agile, 'project.md'), '# Project\n\nA shed.\n');
  put(join(agile, 'backlog.md'), '## Todos\n- [ ] label the shelves\n');
  closed45(agile, '1.0.0', { held: [['LOAN-07', 'a tool is listed']] }, ['E-01', 'E-02']);
  put(join(agile, 'tasks', 'fix-typo', 'RECORD.md'), '# fix-typo\n');
  put(join(agile, 'filed.md'), '# Filed\n');
  put(join(agile, 'declined.md'), '# Declined\n');
}

/** A closed release's folder, its requirements file and the epic folders it holds. */
function closed45(agile, version, req, epics, home = join(agile, 'releases', version)) {
  put(join(home, 'REQUIREMENTS.md'), requirementsText({ title: `Release ${version}`, ...req }));
  put(join(home, 'release.md'), `# Release: ${version}\n\n## Epics\n\n${epics.map((e) => `- ${e}: x`).join('\n')}\n`);
  for (const e of epics) put(join(home, 'epics', e, 'epic.md'), '---\n---\n');
}

/** A 4.5.x folder between releases: two closed releases, one capture and no release at the top; with `stopped`, the last close under way. */
export function writeBetween(agile, stopped = false) {
  closed45(agile, '1.0.0', { held: [['LOAN-07', 'a tool is listed']], deferred: [['CAT-04', 'photos of tools']] }, ['E-01', 'E-02']);
  if (stopped) {
    // 4.5.1's close moves epics, REQUIREMENTS.md and release.md into .closing-<version>, in that order: this one stopped after the requirements
    const home = join(agile, 'releases', '.closing-1.1.0');
    put(join(home, 'REQUIREMENTS.md'), requirementsText({ title: 'Release 1.1.0', held: [['LOAN-08', 'a'], ['LOAN-09', 'b']], deferred: [['CAT-05', 'c']] }));
    put(join(agile, 'release.md'), '# Release: 1.1.0\n\n## Epics\n\n- E-03: x\n');
    put(join(agile, 'epics', 'E-03', 'epic.md'), '---\n---\n');
  } else {
    closed45(agile, '1.1.0', { held: [['LOAN-08', 'a'], ['LOAN-09', 'b']], deferred: [['CAT-05', 'c']] }, ['E-03']);
  }
  put(join(agile, 'backlog.md'), '## Todos\n- [ ] sweep the floor\n');
}

const planOf = (root) => {
  const got = convertPlan(root);
  assert.equal(got.ok, true, JSON.stringify(got));
  return got.plan;
};

/** A scratch planning folder. @param {import('node:test').TestContext} t */
const tree = (t) => join(scratch('cad-convert-', t), '.planning');

test('a closed capture is not carried into the backlog as an open item', (t) => {
  const root = tree(t);
  write45(agileDir(root));
  put(join(agileDir(root), 'backlog.md'), '## Todos\n- [x] deploy.sh has no rollback\n- [ ] label the shelves\n');
  const names = planOf(root).backlog.items.map((i) => i.name);
  assert.ok(names.includes('label the shelves'), names.join(' | '));
  assert.ok(!names.some((n) => n.includes('deploy.sh')), names.join(' | '));
});

test('a release in progress converts to one epic, an item for each unfinished story and each epic not yet cut, the open requirements and the moves', (t) => {
  const root = tree(t);
  write45(agileDir(root));
  const before = fileTree(root);
  const plan = planOf(root);
  assert.deepEqual(fileTree(root), before, 'the plan writes nothing');

  assert.deepEqual([plan.epic.id, plan.epic.name, plan.epic.status], ['E-06', 'Lending', 'open']);
  assert.deepEqual(plan.epic.requirements, ['LOAN-09']);
  const items = plan.backlog.items;
  assert.deepEqual(plan.backlog.order, ['BL-1', 'BL-2', 'BL-3', 'BL-4']);
  // Lending desk is cut into stories, so its unfinished ones carry it and its done Borrow doesn't come back; Late fees has none, so it's one item
  assert.deepEqual(items.map((i) => i.name), ['Return', 'Renew', 'Late fees', 'label the shelves']);
  assert.deepEqual(items.map((i) => i.epic), ['E-06', 'E-06', 'E-06', '']);
  assert.deepEqual(items[0].done_when, ['returning works', 'a late return is flagged']);
  assert.equal(items[0].outcome, 'A return.');
  assert.deepEqual(items[0].requirements, ['LOAN-09']);
  assert.deepEqual(items[2].done_when, ['a late fee is charged']);
  assert.equal(items[2].outcome, 'Fees.');

  assert.match(plan.requirements, /- \*\*LOAN-09\*\*: a member borrows a tool/);
  assert.match(plan.requirements, /- \*\*CAT-04\*\*: photos of tools/);
  assert.doesNotMatch(plan.requirements, /\*\*LOAN-08\*\*/);
  assert.match(plan.requirements.split('## Highest IDs carried from the old path')[1], /^\n\n- LOAN-09\n- CAT-04\n$/);

  // the open requirements file goes too, last: its text of what was delivered is on disk nowhere else once it is rewritten
  assert.deepEqual(plan.moves.map((m) => m.from), ['epics', 'releases', 'release.md', 'project.md', 'backlog.md', 'REQUIREMENTS.md']);
  assert.deepEqual(plan.moves.map((m) => m.to), ['epics', 'releases', 'release.md', 'project.md', 'backlog.md', 'REQUIREMENTS.md'].map((n) => `_archive-4.5/${n}`));
  assert.deepEqual(plan.stays, ['tasks', 'filed.md', 'declined.md']);
  assert.deepEqual(plan.writes.map((w) => w.path), ['epics/E-06/epic.json', 'backlog.json', 'REQUIREMENTS.md']);
});

test('an epic file cut off before its Decisions section refuses the whole conversion, naming it', (t) => {
  const root = tree(t);
  write45(agileDir(root));
  const file = join(agileDir(root), 'epics', 'E-04', 'epic.md');
  writeFileSync(file, readFileSync(file, 'utf8').split('## Decisions')[0]);
  const got = convertPlan(root);
  assert.equal(got.ok, false);
  assert.ok(got.detail.includes(file), got.detail);
  assert.match(got.hint, /nothing was written$/);
});

test('a tree between releases makes no epic, carries the closed releases\' deferred requirements, and a close stopped partway is finished first', (t) => {
  const plain = tree(t);
  writeBetween(agileDir(plain));
  const one = planOf(plain);
  assert.equal(one.epic, null);
  assert.deepEqual(one.backlog.items.map((i) => i.name), ['sweep the floor']);
  assert.deepEqual(one.backlog.items[0].epic, '');
  assert.match(one.requirements, /\*\*CAT-04\*\*/);
  assert.match(one.requirements, /\*\*CAT-05\*\*/);
  assert.doesNotMatch(one.requirements, /LOAN-0[89]\*\*/);
  assert.match(one.requirements.split('## Highest IDs carried from the old path')[1], /^\n\n- LOAN-09\n- CAT-05\n$/);
  assert.deepEqual(one.moves.map((m) => m.from), ['releases', 'backlog.md']);

  const stopped = tree(t);
  writeBetween(agileDir(stopped), true);
  const two = planOf(stopped);
  assert.deepEqual(two.moves.slice(0, 3).map((m) => [m.from, m.to]), [
    ['epics', 'releases/.closing-1.1.0/epics'],
    ['release.md', 'releases/.closing-1.1.0/release.md'],
    ['releases/.closing-1.1.0', 'releases/1.1.0'],
  ]);
  assert.deepEqual(two.moves.slice(3), one.moves);
  assert.deepEqual([two.epic, two.backlog, two.requirements, two.writes], [one.epic, one.backlog, one.requirements, one.writes]);
});

/** Change one of the fixture's files in place. */
const edit = (file, from, to) => {
  const text = readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${file} holds ${from}`);
  writeFileSync(file, text.replace(from, to));
};

test('a story not done under a done epic is an item, and a requirement a done epic lists stays open while an item names it', (t) => {
  const root = tree(t);
  write45(agileDir(root));
  edit(join(agileDir(root), 'epics', 'E-03', 'E-03-2.md'), 'status: done', 'status: review');
  const plan = planOf(root);
  assert.deepEqual(plan.backlog.items.map((i) => i.name), ['Search', 'Return', 'Renew', 'Late fees', 'label the shelves']);
  assert.deepEqual(plan.backlog.items[0].requirements, ['LOAN-08']);
  assert.match(plan.requirements, /- \*\*LOAN-08\*\*: tools are listed/);
  assert.deepEqual(plan.epic.requirements, ['LOAN-08', 'LOAN-09']);
});

/** The check every refusal shares: the fixture is changed, the plan says no naming a file, and the tree is as it was. @param {import('node:test').TestContext} t */
const refusing = (t) => (name, fill, named) => {
  const root = tree(t);
  write45(agileDir(root));
  fill(agileDir(root), root);
  const before = fileTree(dirname(root));
  const got = convertPlan(root);
  assert.equal(got.ok, false, name);
  assert.ok(got.detail.includes(named(agileDir(root))), `${name}: ${got.detail}`);
  assert.match(got.hint, /nothing was written$/, name);
  assert.deepEqual(fileTree(dirname(root)), before, name);
};

test('a conversion refuses what would lose a line or move a file out of the project, naming the file, and writes nothing', (t) => {
  const refuses = refusing(t);
  const req = (agile) => join(agile, 'REQUIREMENTS.md');
  // one number spelled two ways would keep one of the two lines
  refuses('a padded duplicate requirement', (agile) => edit(req(agile), '- **LOAN-09**: a member borrows a tool', '- **LOAN-09**: a member borrows a tool\n- **LOAN-009**: again'), req);
  // a wrapped bullet and a prose line would be cut from the item's done-when
  refuses('a wrapped Done when bullet', (agile) => edit(join(agile, 'epics', 'E-04', 'epic.md'), '- a member borrows a tool', '- a member borrows a tool\n  from the shelf'), (agile) => join(agile, 'epics', 'E-04', 'epic.md'));
  refuses('a Done when prose line', (agile) => edit(join(agile, 'epics', 'E-05', 'epic.md'), '- a late fee is charged', 'Fees are charged.'), (agile) => join(agile, 'epics', 'E-05', 'epic.md'));
  // a close under way next to its finished folder
  refuses('a close and its finished folder', (agile) => {
    writeBetween(agile, true);
    mkdirSync(join(agile, 'releases', '1.1.0'));
  }, (agile) => join(agile, 'releases', '.closing-1.1.0'));
  // the close under way a link or a file: the closing moves write into it
  const closingAt = (agile) => join(agile, 'releases', '.closing-1.1.0');
  refuses('a linked close under way', (agile, root) => {
    writeBetween(agile, true);
    const target = join(dirname(root), 'elsewhere');
    mkdirSync(target);
    rmSync(closingAt(agile), { recursive: true });
    symlinkSync(target, closingAt(agile));
  }, closingAt);
  refuses('a close under way that is a file', (agile) => {
    writeBetween(agile, true);
    rmSync(closingAt(agile), { recursive: true });
    writeFileSync(closingAt(agile), 'x\n');
  }, closingAt);
  // releases/ or epics/ a link: the closing moves would land in its target
  for (const name of ['releases', 'epics']) {
    refuses(`a linked ${name}`, (agile, root) => {
      const target = join(dirname(root), 'elsewhere');
      mkdirSync(target);
      writeFileSync(join(target, 'keep.md'), 'x\n');
      const at = join(agile, name);
      rmSync(at, { recursive: true });
      symlinkSync(target, at);
    }, (agile) => join(agile, name));
  }
});

test('a conversion refuses a tree it can\'t read whole or a folder it would overwrite, naming the file, and writes nothing', (t) => {
  const refuses = refusing(t);
  const at = (...parts) => (agile) => join(agile, ...parts);
  const closing = (v) => at('releases', `.closing-${v}`);
  // what the conversion would write into or over
  refuses('an archive folder already there', (agile) => mkdirSync(join(agile, '_archive-4.5')), at('_archive-4.5'));
  refuses('a backlog already written', (agile) => put(backlogFile(agile), '{}\n'), backlogFile);
  // a close under way: two of them, or one no tag could carry, or its files at the top and inside it
  refuses('two closes under way', (agile) => { writeBetween(agile, true); mkdirSync(join(agile, 'releases', '.closing-1.2.0')); }, at('releases'));
  refuses('a close under way that no tag could name', (agile) => {
    writeBetween(agile, true);
    renameSync(join(agile, 'releases', '.closing-1.1.0'), join(agile, 'releases', '.closing-1..1'));
  }, closing('1..1'));
  refuses('a close under way and its file at the top too', (agile) => {
    writeBetween(agile, true);
    put(join(agile, 'REQUIREMENTS.md'), 'x\n');
  }, closing('1.1.0'));
  refuses('a file among the closed releases', (agile) => put(join(agile, 'releases', 'notes.txt'), 'x\n'), at('releases', 'notes.txt'));
  // a closed release whose requirements can't be read, so the IDs it used aren't known
  const closedReq = at('releases', '1.0.0', 'REQUIREMENTS.md');
  refuses('a closed release without its requirements', (agile) => rmSync(closedReq(agile)), closedReq);
  refuses('a closed release whose requirements is a folder', (agile) => { rmSync(closedReq(agile)); mkdirSync(closedReq(agile)); }, closedReq);
  refuses('a requirements file with no release to belong to', (agile) => { writeBetween(agile); put(join(agile, 'REQUIREMENTS.md'), 'x\n'); }, at('REQUIREMENTS.md'));
  // the open release and what it lists
  refuses('a release file no 4.5.1 start wrote', (agile) => writeFileSync(join(agile, 'release.md'), 'nothing\n'), at('release.md'));
  refuses('an epic folder the release does not list', (agile) => put(join(agile, 'epics', 'E-09', 'epic.md'), 'x\n'), at('epics', 'E-09'));
  refuses('an epic number too large to count past', (agile) => edit(join(agile, 'release.md'), '- E-05: Late fees', '- E-05: Late fees\n- E-99999999999999999999: Huge'), at('release.md'));
  refuses('a listed epic without its file', (agile) => rmSync(join(agile, 'epics', 'E-05', 'epic.md')), at('epics', 'E-05', 'epic.md'));
  refuses('a story file with no Delivers section', (agile) => edit(join(agile, 'epics', 'E-04', 'E-04-2.md'), '## Delivers', '## Elsewhere'), at('epics', 'E-04', 'E-04-2.md'));
  refuses('a story filed under another ID', (agile) => edit(join(agile, 'epics', 'E-04', 'E-04-2.md'), 'story: E-04-2', 'story: E-04-9'), at('epics', 'E-04', 'E-04-2.md'));
  refuses('a requirements file cut off before its Deferred section', (agile) => edit(join(agile, 'REQUIREMENTS.md'), '## Deferred', '## Elsewhere'), at('REQUIREMENTS.md'));
  refuses('a capture list that is a folder', (agile) => { rmSync(join(agile, 'backlog.md')); mkdirSync(join(agile, 'backlog.md')); }, at('backlog.md'));
});
