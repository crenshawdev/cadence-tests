import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeSprint } from './planning.test.mjs';

const bin = join(import.meta.dirname, '..', 'cadence-core', 'bin');
const finding = { file: 'src.js', line: 2, severity: 'high', claim: 'lost update', failure_scenario: 'another edit disappears' };
const review = {
  reviewers: ['openai', 'gemini'],
  providers: { openai: { tiers: { cheap: 'gpt-5-mini', flagship: 'gpt-5' } } },
  request_timeout_ms: 90000,
  triggers: { diff: { tier: 'cheap' } },
  decision_review: { tier: 'flagship', effort: 'medium' },
};

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'cad-outside-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const put = (name, text) => writeFileSync(join(cwd, name), text);
  const get = (name) => JSON.parse(readFileSync(join(cwd, name), 'utf8'));
  mkdirSync(join(cwd, '.planning'));
  put('global.json', JSON.stringify({ review }));
  put('instruction', 'Check the undo step.');
  put('plan', 'Apply the update.\nUndo it.');
  put('input', 'first line\nsecond line');
  put('rules', 'rule');
  put('wire.mjs', `
    import { EventEmitter } from 'node:events';
    import { writeFileSync } from 'node:fs';
    import { __setTransportForTests } from '${new URL('../cadence-core/bin/review-provider.mjs', import.meta.url)}';
    __setTransportForTests((url, opts, answer) => Object.assign(new EventEmitter(), {
      write(data) { writeFileSync('request', JSON.stringify({ body: JSON.parse(data), timeout: opts.timeout })); },
      end() {
        const res = Object.assign(new EventEmitter(), { statusCode: 200 });
        answer(res);
        res.emit('data', Buffer.from(JSON.stringify({ output_text: JSON.stringify({ findings: [${JSON.stringify(finding)}] }) })));
        res.emit('end');
      },
    }));
  `);
  const env = { ...process.env, OPENAI_API_KEY: 'test-only', CADENCE_GLOBAL_CONFIG: join(cwd, 'global.json') };
  const run = (...args) => {
    const scope = args.includes('--sprint') ? [] : ['--phase', '0'];
    const result = spawnSync(process.execPath, ['--import', join(cwd, 'wire.mjs'), join(bin, 'outside-review.mjs'), 'run',
      ...scope, '--instruction-file', 'instruction', '--out', 'result', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 1);
    return JSON.parse(result.stdout);
  };
  return { cwd, put, get, run };
}

test('outside voices alone leave an advisory review and the summary contains no findings', (t) => {
  const { run, get, cwd } = project(t);
  writeSprint(join(cwd, '.planning'));
  const got = run('--trigger', 'plan', '--sprint', '.planning/agile/sprints/1/sprint.json', '--story', '.planning/agile/stories/ST-1.json',
    '--path', 'plan', '--against', 'input', '--against', 'rules', '--advisory', 'reviews/plan.md');
  assert.deepEqual(got, { ok: true, out: 'result', ran: ['openai'], dropped: [{ voice: 'gemini', reason: 'no-model' }] });
  const [voice, dropped] = get('result').voices;
  assert.equal(voice.model, 'gpt-5-mini');
  assert.deepEqual(voice.returned.findings, [finding]);
  assert.deepEqual(dropped, got.dropped[0]);
  assert.deepEqual(get('reviews/plan.md'), { findings: [finding] });
  const { body, timeout } = get('request');
  assert.equal(timeout, 90000);
  const wire = JSON.stringify(body);
  for (const text of ['# Reviewer brief', 'Check the undo step.', 'plan\\n1: Apply the update.', 'input\\n1: first line\\n2: second line', 'rules\\n1: rule']) {
    assert.ok(wire.includes(text), text);
  }
});

test('one requested decision provider uses its tier and effort and merges beside the local voice', (t) => {
  const { run, get, put } = project(t);
  const local = { ...finding, file: 'local.js' };
  put('review.md', JSON.stringify({ findings: [local] }));
  const got = run('--trigger', 'decision_review', '--decision', '--provider', 'openai', '--path', 'plan', '--advisory', 'review.md');
  assert.deepEqual(got.ran, ['openai']);
  assert.deepEqual(got.dropped, []);
  const { body } = get('request');
  assert.equal(body.model, 'gpt-5');
  assert.equal(body.reasoning.effort, 'medium');
  assert.deepEqual(get('review.md').findings, [local, finding]);
});

test('a project alone cannot enable a provider or leave an empty advisory review in its place', (t) => {
  const { cwd, put, run } = project(t);
  put('global.json', '{}');
  put('.planning/config.json', JSON.stringify({ review }));
  const got = run('--trigger', 'plan', '--provider', 'openai', '--path', 'plan', '--advisory', 'review.md');
  assert.deepEqual(got.dropped, [{ voice: 'openai', reason: 'not-enabled-globally' }]);
  assert.deepEqual(got.ran, []);
  for (const name of ['request', 'review.md']) assert.equal(existsSync(join(cwd, name)), false);
});

test('the reviewed diff and its label name the ignored nested repository', (t) => {
  const { cwd, put, run, get } = project(t);
  execFileSync('git', ['init', '-q'], { cwd });
  put('.gitignore', 'tests/\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args],
    { cwd: join(cwd, 'tests'), encoding: 'utf8' }).trim();
  mkdirSync(join(cwd, 'tests'));
  git('init', '-q');
  for (const value of ['before', 'after']) {
    put('src.js', 'project');
    put('tests/src.js', value);
    git('add', 'src.js');
    git('commit', '-q', '-m', value);
  }
  const got = run('--trigger', 'diff', '--provider', 'openai', '--range', 'HEAD~1..HEAD', '--repo', 'tests');
  assert.deepEqual(got.ran, ['openai']);
  const wire = JSON.stringify(get('request').body);
  for (const text of ['Repository tests', '-before', '+after']) assert.ok(wire.includes(text), text);
});
