import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_MD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'config.md'), 'utf8');
const CONFIG_MJS = join(ROOT, 'cadence-core', 'bin', 'config.mjs');
const MENU_MD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'config-menu.md'), 'utf8');
const TESTING_MD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'config-testing.md'), 'utf8');
const ROLES_MD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'config-roles.md'), 'utf8');
const REVIEW_MD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'config-review.md'), 'utf8');
const SURFACES_MD = readFileSync(join(ROOT, 'cadence-core', 'workflows', 'config-surfaces.md'), 'utf8');

const flat = (text) => text.replace(/\s+/g, ' ');

function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}`);
  assert.notEqual(start, -1, `no "## ${heading}" heading`);
  const next = text.indexOf('\n## ', start + 4);
  return text.slice(start, next === -1 ? undefined : next);
}

function inOrder(text, ...tokens) {
  let last = -1;
  for (const token of tokens) {
    const at = text.indexOf(token);
    assert.ok(at > last, `${token} missing or out of order`);
    last = at;
  }
}

const route = section(CONFIG_MD, '2. What was asked');
const walk = flat(section(CONFIG_MD, 'The walk'));
const saving = flat(section(CONFIG_MD, 'Saving'));
const opening = section(MENU_MD, 'Opening screen');
const group = flat(section(MENU_MD, 'A group'));
const sentence = flat(section(MENU_MD, 'A sentence'));

test('flags and a leading assignment take precedence over the menu', () => {
  inOrder(route, '`--review`', '`--surfaces`', '`--testing`', '`--roles`', '`--walk`', 'starts with `<key>=`', 'Opening screen');
  assert.match(route, /`--walk`.*The walk/);
  assert.match(route, /starts with `<key>=`.*Direct set/);
  assert.match(route, /next `<key>=`.*end.*spaces/);
  assert.doesNotMatch(section(CONFIG_MD, 'Direct set'), /config-menu\.md/);
});

test('the switch selects the opening screen or the walk and blocks sentences when off', () => {
  assert.match(CONFIG_MD, /config\.mjs" get workflow\.config_menu\b/);
  assert.match(route, /nothing.*`workflow\.config_menu` true.*\${CLAUDE_PLUGIN_ROOT}\/cadence-core\/workflows\/config-menu\.md.*Opening screen/);
  assert.match(route, /nothing, otherwise.*The walk/);
  assert.match(route, /sentence.*menu on.*A sentence/);
  assert.match(route, /sentence.*menu off.*\/cad-config workflow\.config_menu=true.*change nothing/);
  assert.match(walk, /\/cad-config workflow\.config_menu=true/);
});

test('the menu reads layers and waits for a number or a sentence without a choice box', () => {
  assert.match(opening, /config\.mjs" layers\n/);
  assert.doesNotMatch(opening, /\.planning\/config\.json|~\/\.claude/);
  assert.match(flat(opening), /`unreadable`.*never 0/);
  assert.match(opening, /number.*group.*A sentence/);
  assert.match(MENU_MD, /ends the turn/);
  assert.doesNotMatch(opening + group, /AskUserQuestion/);
});

test('group choices use layer values and send guided changes to their own setup', () => {
  inOrder(group, 'layers --group "<name>"', '`dropped`', '`applies: false`', 'layers --key <key>', '`no_effect`', '**Saving**');
  for (const [flag, name] of [['--roles', 'Models and effort'], ['--surfaces', 'When reviews run'],
    ['--review', 'Who reviews'], ['--testing', 'Testing']]) {
    assert.ok(group.includes('`' + flag + '` for ' + name), flag);
  }
  assert.match(group, /layers --group "<name>" --advanced/);
  assert.match(group, /Risk surfaces.*`review\.providers`.*Review provider setup/);
  assert.match(group, /`git\.auto_close`.*`review\.reviewers`.*file being written/);
  assert.match(group, /`done`.*Where worktrees start.*Before ending/);
});

test('a sentence filters the redirected catalog before provider setup or saving', () => {
  inOrder(sentence, 'mktemp -d', '"$D/run-token"', 'config.mjs" catalog > "$D/catalog.json"',
    'node -e', 'scratch-stale', 'scratch-unreadable', 'scratch-shape', 'Review provider setup', '**Saving**', '`done`');
  assert.match(sentence, /`scratch-`.*stop/);
  assert.match(sentence, /outside reviewer/);
});

test('walk, menu and guided settings use the same guarded save', () => {
  const guided = [TESTING_MD, ROLES_MD, REVIEW_MD, SURFACES_MD];
  for (const text of [walk, group, sentence, ...guided]) {
    assert.match(text, /\*\*Saving\*\*/);
    assert.doesNotMatch(text, /config\.mjs" set /);
  }
  for (const text of [MENU_MD, CONFIG_MD, ...guided]) {
    for (const line of text.split('\n').filter((l) => l.includes('mktemp -d'))) {
      inOrder(line, 'mktemp -d', 'case "$D" in (*[!A-Za-z0-9._/-]*)', 'exit 1', 'esac');
    }
  }
  inOrder(saving, 'mktemp -d', 'config.mjs" preview <key>="$(cat <D>/<file>)"', 'Ask for a yes',
    'call for each file', 'config.mjs" set [--global] <key>="$(cat <D>/<file>)"');
  assert.doesNotMatch(saving + walk + group + sentence, /(?:preview|set) (?:\[--global\] )?<key>=<value>/);
});

test('explicit assignments go through saving without an extra confirmation', () => {
  const direct = flat(section(CONFIG_MD, 'Direct set'));
  assert.match(direct, /Saving.*no question/);
  assert.doesNotMatch(direct, /preview|AskUserQuestion/);
});

test('auto-close asks separately about the second file even if the project already opted in', () => {
  assert.match(group, /already turns `git\.auto_close` on.*second file.*asked/);
  inOrder(saving, 'config.mjs" set [--global]', '`git.auto_close`', '`second_file`', 'question:', 'options:');
  assert.match(saving, /every project.*stays off/);
});

test('the read-back one-liner finds a setting by a word only its label holds and prints the label', () => {
  const oneLiner = MENU_MD.split('\n').find((l) => l.startsWith("node -e '"));
  const [, body] = oneLiner.match(/^node -e '([^']+)' "<[^"]+>" "<[^"]+>"$/);
  const d = mkdtempSync(join(tmpdir(), 'cad-menu-'));
  try {
    writeFileSync(join(d, 'run-token'), 'T1');
    writeFileSync(join(d, 'catalog.json'), JSON.stringify({ settings: [
      { key: 'a.one', label: 'Zebra stripes', question: 'First?', purpose: 'p1', explain: [{ value: 1, text: 'Stripes enabled' }], value: 1 },
      { key: 'b.two', label: 'Other name', question: 'Second?', purpose: 'p2', explain: null, value: 2 },
    ] }));
    const search = (term) => {
      writeFileSync(join(d, 'terms.json'), JSON.stringify([term]));
      return execFileSync('node', ['-e', body, d, 'T1'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    };
    const lines = search('zebra');
    for (const term of ['a.one', 'first', 'p1', 'enabled']) assert.deepEqual(search(term), lines);
    assert.deepEqual(search('absent'), []);
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].split('\t').slice(0, 3), ['a.one', 'Zebra stripes', '1']);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

function readSwitch(repo, global) {
  const root = mkdtempSync(join(tmpdir(), 'cad-switch-'));
  try {
    mkdirSync(join(root, '.planning'));
    if (repo !== undefined) writeFileSync(join(root, '.planning', 'config.json'), JSON.stringify(repo));
    const g = join(root, 'g.json');
    if (global !== undefined) writeFileSync(g, JSON.stringify(global));
    const out = execFileSync('node', [CONFIG_MJS, 'get', 'workflow.config_menu'],
      { encoding: 'utf8', cwd: root, env: { ...process.env, CADENCE_GLOBAL_CONFIG: g } });
    return JSON.parse(out).values['workflow.config_menu'];
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('workflow.config_menu reads false when unset and true when the repo or the global layer sets it', () => {
  assert.equal(readSwitch({}), false);
  assert.equal(readSwitch({ workflow: { config_menu: true } }), true);
  assert.equal(readSwitch({}, { workflow: { config_menu: true } }), true);
  assert.equal(readSwitch({ workflow: { config_menu: false } }, { workflow: { config_menu: true } }), false);
});

test('the repo write leaves each both-file key off, and the global write the menu offers turns it on', () => {
  for (const key of ['git.auto_close']) {
    const root = mkdtempSync(join(tmpdir(), 'cad-second-file-'));
    try {
      mkdirSync(join(root, '.planning'));
      writeFileSync(join(root, '.planning', 'config.json'), '{}');
      const g = join(root, 'g.json');
      const run = (...args) => JSON.parse(execFileSync('node', [CONFIG_MJS, ...args],
        { encoding: 'utf8', cwd: root, env: { ...process.env, CADENCE_GLOBAL_CONFIG: g } }));
      run('set', `${key}=true`);
      const pair = run('preview', `${key}=true`).files[0].pairs[0];
      assert.equal(pair.stays_off, true, key);
      assert.equal(pair.second_file.layer, 'global', key);
      assert.equal(run('layers', '--key', key).row.value, false, key);
      run('set', '--global', `${key}=true`);
      assert.equal(run('layers', '--key', key).row.value, true, key);
      assert.equal(run('preview', `${key}=true`).files[0].pairs[0].stays_off, undefined, key);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('the docs and the skill say the menu is opt-in and how to turn it on', () => {
  const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
  for (const [name, text] of [['skill', read('skills', 'cad-config', 'SKILL.md')],
    ['guide', read('docs', 'guide', 'configuration', 'index.md')],
    ['commands', read('docs', 'guide', 'reference', 'commands.md')],
    ['COMMANDS', read('cadence-core', 'references', 'COMMANDS.md')]]) {
    assert.match(flat(text), /workflow\.config_menu/, `${name} does not name the switch`);
    assert.match(flat(text), /off( by default)?/i, `${name} does not say it is off`);
  }
  assert.match(flat(read('docs', 'guide', 'configuration', 'index.md')), /`\/cadence:cad-config workflow\.config_menu=true`|\/cadence:cad-config workflow\.config_menu=true/);
});
