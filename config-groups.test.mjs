// Tests that every shipped config key sits in one of the six /cad-config groups. Run: node --test tests/config-groups.test.mjs
// Only node: builtins, no subprocess - it reads the shipped schema.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA = JSON.parse(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'config.schema.json'), 'utf8')).keys;

const GROUPS = ['Models and effort', 'When reviews run', 'Who reviews', 'Testing', 'Git and landing', 'How work runs'];
const shown = (k) => typeof SCHEMA[k].question === 'string';

test('every key sits in exactly one of the six groups', () => {
  const stray = Object.keys(SCHEMA).filter((k) => !GROUPS.includes(SCHEMA[k].section));
  assert.deepEqual(stray, []);
});

test('no group shows more than 16 settings', () => {
  for (const group of GROUPS) {
    const n = Object.keys(SCHEMA).filter((k) => SCHEMA[k].section === group && shown(k)).length;
    assert.ok(n > 0 && n <= 16, `${group} shows ${n}`);
  }
});

test('a key with no question is Advanced and takes no position, and a key with one takes a position', () => {
  for (const k of Object.keys(SCHEMA)) {
    assert.equal(SCHEMA[k].position !== undefined, shown(k), k);
  }
});

test('workflow.max_plan_bytes is Advanced under How work runs and keeps its purpose', () => {
  const spec = SCHEMA['workflow.max_plan_bytes'];
  assert.equal(spec.section, 'How work runs');
  assert.equal(shown('workflow.max_plan_bytes'), false);
  assert.ok(typeof spec.purpose === 'string' && spec.purpose.length > 0);
});

test('every key has a plain label', () => {
  const bare = Object.keys(SCHEMA).filter((k) => typeof SCHEMA[k].label !== 'string' || SCHEMA[k].label.trim() === '');
  assert.deepEqual(bare, []);
});

test('no two keys in one group share a label, ignoring case and spacing', () => {
  const seen = new Map();
  for (const k of Object.keys(SCHEMA)) {
    const id = `${SCHEMA[k].section}|${String(SCHEMA[k].label).toLowerCase().replace(/\s+/g, '')}`;
    assert.equal(seen.get(id), undefined, `${k} repeats the label of ${seen.get(id)}`);
    seen.set(id, k);
  }
});

// Each question names just one of the three reviews.
const REVIEWS = { plan: 'plan review', diff: 'commit review', risk_surface: 'risky code review' };

test('the 8 review gate, tier and effort questions are 8 different texts, each naming only its own review', () => {
  const all = [];
  for (const [t, name] of Object.entries(REVIEWS)) {
    // the risk review always blocks, so it has no gate to ask about
    for (const field of t === 'risk_surface' ? ['tier', 'effort'] : ['gate', 'tier', 'effort']) {
      const q = SCHEMA[`review.triggers.${t}.${field}`].question.toLowerCase();
      all.push(q);
      assert.ok(q.includes(name), `${t}.${field} does not name the ${name}`);
      for (const other of Object.values(REVIEWS).filter((n) => n !== name)) {
        assert.ok(!q.includes(other), `${t}.${field} names the ${other}`);
      }
    }
  }
  assert.equal(new Set(all).size, 8);
});

test('the roles interview covers each role and saves the routing waiver separately', () => {
  const md = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'workflows', 'config-roles.md'), 'utf8');
  const interview = md.split('## Stakes migration')[0].replace(/\s+/g, ' ');
  const roles = [...interview.matchAll(/- `(cad-[\w-]+)`:/g)].map((m) => m[1]);
  assert.deepEqual(roles.flatMap((role) => [`roles.${role}.model`, `roles.${role}.effort`]).sort(),
    Object.keys(SCHEMA).filter((key) => key.startsWith('roles.')).sort());
  for (const role of roles) {
    for (const effort of SCHEMA[`roles.${role}.effort`].values) assert.ok(interview.includes('`' + effort + '`'), role);
  }
  const waiver = 'review.triggers.risk_surface.waive_routing_floor';
  assert.ok(SCHEMA[waiver] && interview.includes(waiver));
  assert.match(interview, /waive_routing_floor`.*project.*call of its own.*only when/);
});
