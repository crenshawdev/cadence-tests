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
        const res = Object.assign(new EventEmitter(), { statusCode: Number(process.env.WIRE_STATUS || 200) });
        answer(res);
        res.emit('data', Buffer.from(JSON.stringify({ output_text: process.env.WIRE_TEXT ?? JSON.stringify({ findings: [${JSON.stringify(finding)}] }) })));
        res.emit('end');
      },
    }));
  `);
  const env = { ...process.env, OPENAI_API_KEY: 'test-only', CADENCE_GLOBAL_CONFIG: join(cwd, 'global.json') };
  const launch = (argv, extra = {}) => spawnSync(process.execPath, ['--import', join(cwd, 'wire.mjs'), join(bin, 'outside-review.mjs'), ...argv],
    { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  // A refusal is one JSON line on stdout, exit 1, and nothing sent to the provider.
  const refuse = (argv, extra) => {
    const result = launch(argv, extra);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 1);
    assert.equal(existsSync(join(cwd, 'request')), false);
    const { reason, detail } = JSON.parse(result.stdout);
    return { reason, detail };
  };
  const run = (...args) => {
    const scope = args.includes('--sprint') ? [] : ['--phase', '0'];
    const result = spawnSync(process.execPath, ['--import', join(cwd, 'wire.mjs'), join(bin, 'outside-review.mjs'), 'run',
      ...scope, '--instruction-file', 'instruction', '--out', 'result', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 1);
    return JSON.parse(result.stdout);
  };
  return { cwd, put, get, run, launch, refuse };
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

const base = { '--trigger': 'plan', '--phase': '0', '--path': 'plan', '--instruction-file': 'instruction', '--out': 'result' };
const argv = (over = {}) => ['run', ...Object.entries({ ...base, ...over }).filter(([, v]) => v !== undefined).flat()];
const USE = 'use --sprint <file> [--story <file>] or --phase 0 [--task <slug>]';
const SOURCE = 'use --range <base>..<head> [--repo <clone>] or --path <file>';
const refusals = [
  ['a wrong subcommand', ['review'], 'use outside-review.mjs run'],
  ['a missing --trigger', argv({ '--trigger': undefined }), 'run needs --trigger'],
  ['a missing --out', argv({ '--out': undefined }), 'run needs --out'],
  ['an unexpected argument', [...argv(), '--bogus', 'x'], 'unexpected argument --bogus'],
  ['a duplicate flag', [...argv(), '--path', 'plan'], 'duplicate flag --path'],
  ['a trigger with a separator', argv({ '--trigger': 'a/b' }), 'invalid --trigger'],
  ['a sprint with a phase', argv({ '--sprint': 'x' }), 'use --sprint without --phase or --task'],
  ['a sprint with a task', argv({ '--sprint': 'x', '--phase': undefined, '--task': 't' }), 'use --sprint without --phase or --task'],
  ['a sprint off the agile path', argv({ '--sprint': 'x', '--phase': undefined }),
    '--sprint .planning is not on the agile path, so it has no sprint or story to name'],
  ['no phase', argv({ '--phase': undefined }), USE],
  ['a phase other than 0', argv({ '--phase': '1' }), USE],
  ['a story without a sprint', argv({ '--story': 'x' }), USE],
  ['a task that is not a token', argv({ '--task': 'a/b' }), USE],
  ['both a range and a path', argv({ '--range': 'HEAD~1..HEAD' }), SOURCE],
  ['neither a range nor a path', argv({ '--path': undefined }), SOURCE],
  ['a repo with a path', argv({ '--repo': 'tests' }), SOURCE],
  ['an unknown provider', argv({ '--provider': 'nobody' }), 'unknown --provider'],
  ['an out equal to the advisory', argv({ '--advisory': './result' }), '--out and --advisory must be separate files'],
  ['an unknown review trigger', argv({ '--trigger': 'nonsense' }), 'unknown review trigger'],
  ['an instruction that is not a regular file', argv({ '--instruction-file': '.planning' }), '.planning must be a regular file'],
  ['a path that is not a regular file', argv({ '--path': '.planning' }), '.planning must be a regular file'],
  ['an empty instruction', argv({ '--instruction-file': 'blank' }), 'blank is empty'],
  ['an empty path', argv({ '--path': 'blank' }), 'blank is empty'],
  ['an empty --against file', [...argv(), '--against', 'blank'], 'blank is empty'],
  ['a range with one ref', argv({ '--path': undefined, '--range': 'HEAD' }), 'use --range <base>..<head>'],
  ['a flag with no value', ['run', ...argv().slice(1, -1)], 'run needs a value for --out'],
  ['a range with three refs', argv({ '--path': undefined, '--range': 'a..b..c' }), 'use --range <base>..<head>'],
];
for (const [name, args, detail] of refusals) {
  test(`${name} is refused before anything is sent`, (t) => {
    const { put, refuse } = project(t);
    put('blank', '  \n');
    assert.deepEqual(refuse(args), { reason: 'bad-args', detail });
  });
}

test('a story file that is refused names --story and sends nothing', (t) => {
  const { cwd, refuse } = project(t);
  const sprint = writeSprint(join(cwd, '.planning'));
  const got = refuse(argv({ '--sprint': join('.planning', sprint), '--story': '.planning/agile/stories/ST-9.json', '--phase': undefined }));
  assert.deepEqual(got, { reason: 'bad-args', detail: '--story .planning/agile/stories/ST-9.json is not a file' });
});

test('an unresolvable range and an empty diff are refused before anything is sent', (t) => {
  const { cwd, put, refuse } = project(t);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...a], { cwd, encoding: 'utf8' });
  git('init', '-q');
  put('src.js', 'one');
  git('add', 'src.js');
  git('commit', '-q', '-m', 'one');
  const range = (r) => argv({ '--path': undefined, '--range': r });
  assert.deepEqual(refuse(range('HEAD..HEAD')), { reason: 'bad-args', detail: 'the selected range has an empty diff' });
  const got = refuse(range('nope..HEAD'));
  assert.equal(got.reason, 'bad-args');
  assert.match(got.detail, /nope/);
});

test('a repo that is not an ignored nested repository is refused before anything is sent', (t) => {
  const { cwd, refuse } = project(t);
  execFileSync('git', ['init', '-q'], { cwd });
  const got = refuse(argv({ '--path': undefined, '--range': 'HEAD~1..HEAD', '--repo': 'elsewhere' }));
  assert.equal(got.reason, 'bad-args');
  assert.ok(got.detail.startsWith('outside-review run --repo '), got.detail);
});

test('an advisory file without a findings list is refused and left as it was', (t) => {
  const { put, launch, cwd } = project(t);
  put('review.md', '{"findings":1}');
  const got = JSON.parse(launch(argv({ '--provider': 'openai', '--advisory': 'review.md' })).stdout);
  assert.deepEqual({ reason: got.reason, detail: got.detail }, { reason: 'bad-args', detail: 'review.md needs a findings array' });
  assert.equal(readFileSync(join(cwd, 'review.md'), 'utf8'), '{"findings":1}');
});

test('an advisory file held by another writer is reported as locked', (t) => {
  const { put, launch } = project(t);
  put('review.md.lock', '');
  const result = launch(argv({ '--provider': 'openai', '--advisory': 'review.md' }));
  assert.equal(result.status, 1);
  const got = JSON.parse(result.stdout);
  assert.equal(got.reason, 'review-locked');
  assert.match(got.detail, /review\.md\.lock/);
});

test('a sprint review without a story saves the advisory gate', (t) => {
  const { cwd, run, get } = project(t);
  const sprint = writeSprint(join(cwd, '.planning'));
  run('--trigger', 'plan', '--provider', 'openai', '--sprint', join('.planning', sprint), '--path', 'plan', '--advisory', 'review.md');
  assert.deepEqual(get('review.md'), { findings: [finding], gate: 'advisory' });
});

test('a review of a nested repository saves which repository it read', (t) => {
  const { cwd, put, run, get } = project(t);
  execFileSync('git', ['init', '-q'], { cwd });
  put('.gitignore', 'tests/\n');
  mkdirSync(join(cwd, 'tests'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...a], { cwd: join(cwd, 'tests') });
  git('init', '-q');
  for (const value of ['before', 'after']) {
    put('tests/src.js', value);
    git('add', 'src.js');
    git('commit', '-q', '-m', value);
  }
  run('--trigger', 'diff', '--provider', 'openai', '--range', 'HEAD~1..HEAD', '--repo', 'tests', '--advisory', 'review.md');
  assert.deepEqual(get('review.md'), { findings: [finding], repo: 'tests' });
});

test('redactions and config warnings from the provider call are kept on the saved voice', (t) => {
  const { put, run, get } = project(t);
  put('.planning/config.json', '{ torn');
  put('plan', 'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz012345\nrun it');
  run('--trigger', 'plan', '--provider', 'openai', '--path', 'plan');
  const [voice] = get('result').voices;
  assert.equal(voice.redactions, 1);
  assert.equal(voice.warnings.length, 2);
  assert.match(voice.warnings[0], /^config layer \.planning\/config\.json failed to parse/);
  assert.ok(!JSON.stringify(get('request').body).includes('sk-abcdef'));
});

test('a provider call that fails is dropped with its reason and the others still run', (t) => {
  const { launch, get } = project(t);
  const result = launch(argv({ '--provider': 'openai' }), { WIRE_STATUS: '500' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const got = JSON.parse(result.stdout);
  assert.deepEqual(got.ran, []);
  assert.equal(got.dropped.length, 1);
  assert.equal(got.dropped[0].voice, 'openai');
  assert.equal(got.dropped[0].reason, 'http');
  assert.deepEqual(get('result').voices, got.dropped);
});

test('a provider answer that is not a findings list is dropped as bad-shape', (t) => {
  const { launch } = project(t);
  const got = JSON.parse(launch(argv({ '--provider': 'openai' }), { WIRE_TEXT: 'null' }).stdout);
  assert.deepEqual(got.dropped, [{ voice: 'openai', reason: 'bad-shape' }]);
});

test('a voice with no warnings or redactions carries neither, and a range of the project itself is labelled with a dot', (t) => {
  const { cwd, put, run, get } = project(t);
  put('global.json', JSON.stringify({ review: { ...review, reviewers: ['openai'] } }));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...a], { cwd });
  git('init', '-q');
  for (const value of ['before', 'after']) {
    put('src.js', value);
    git('add', 'src.js');
    git('commit', '-q', '-m', value);
  }
  run('--trigger', 'diff', '--range', 'HEAD~1..HEAD');
  const [voice] = get('result').voices;
  assert.deepEqual(Object.keys(voice), ['voice', 'model', 'returned']);
  assert.ok(JSON.stringify(get('request').body).includes('Repository . at '));
});
