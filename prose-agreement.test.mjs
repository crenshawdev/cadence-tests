import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { scratch, writeSprint } from './planning.test.mjs';
import { join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { weighAll } from '../cadence-core/bin/lib/surface-weight.mjs';
import { DEFERRED_READS, deferredReadIssues } from '../cadence-core/bin/lib/deferred-reads.mjs';
import { CATEGORIES, scanTree, interviewOptions } from '../cadence-core/bin/lib/surface-scan.mjs';
import { CONTRACTS } from '../cadence-core/bin/lib/arg-contract.mjs';
import { BULK_OUTPUT } from '../cadence-core/bin/lib/bulk-output.mjs';
import { DATA_RULE } from '../cadence-core/bin/lib/data-rule.mjs';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', 'cadence-core', 'bin');
const REPO = join(HERE, '..', '..');
const doc = (...parts) => readFileSync(join(REPO, ...parts), 'utf8');
const flat = (text) => text.replace(/\s+/g, ' ');
const workflow = (name) => doc('cadence-core', 'workflows', `${name}.md`);
const reference = (name) => doc('cadence-core', 'references', `${name}.md`);
const skill = (name) => doc('skills', `cad-${name}`, 'SKILL.md');
const schema = JSON.parse(doc('cadence-core', 'config.schema.json')).keys;

function step(text, name) {
  const start = `<step name="${name}">`;
  assert.ok(text.includes(start), start);
  return flat(text.split(start)[1].split('</step>')[0]);
}

function ordered(text, ...tokens) {
  let last = -1;
  for (const token of tokens) {
    const at = text.indexOf(token, last + 1);
    assert.ok(at > last, `${token} missing or out of order`);
    last = at;
  }
}

function checkFlags(line, bin, command) {
  const table = CONTRACTS[bin + '.mjs'];
  assert.ok(table[command], command);
  const row = { ...table['*'], ...table[command] };
  const flags = line.match(/--[\w-]+/g) || [];
  for (const flag of flags) assert.ok(row[flag], `${command} rejects ${flag}`);
  for (const [flag, spec] of Object.entries(row)) {
    if (spec.required) assert.ok(flags.includes(flag), `${line} needs ${flag}`);
  }
}

const task = workflow('task');
const build = workflow('build');
const review = workflow('build-review');
const executor = skill('executor-contract');
const planner = skill('planner-contract');
const risk = reference('risk-surface');
const gate = reference('triage-gate');
const triggers = reference('review-triggers');
const record = reference('review-record');

test('the schema, detector and surface interview offer the same categories', () => {
  const spec = schema['review.triggers.risk_surface.surfaces'];
  const names = [...risk.matchAll(/^- `([a-z_]+)` - /gm)].map((m) => m[1]);
  assert.deepEqual([...CATEGORIES], spec.values);
  assert.deepEqual(names, spec.values);
  assert.equal(spec.default, null);
});

test('a plan cannot prescribe guessed names and its verification decides completion', () => {
  assert.match(doc('cadence-core/templates/PLAN.md'), /\*\*Action:\*\*[\s\S]*?\*\*Verify:\*\*/);
  assert.match(flat(planner), /Don't name ones that don't exist/);
  assert.match(flat(skill('plan-checker-contract')), /invents a name.*blocker/);
  assert.match(flat(executor), /passes a task's \*\*Verify\*\*.*allowed/);
});

test('the planner names lockfiles and the executor checks leases before committing', () => {
  assert.match(flat(planner), /lockfile.*dependency/);
  const lease = doc('cadence-core/bin/planning/lease-check.mjs');
  assert.match(lease, /reason: 'undeclared-files'/);
  assert.match(lease, /reason: 'needs-main-tree'/);
  assert.match(doc('cadence-core/bin/lib/agile-records.mjs'), /'claimed-by'/);
  const commits = executor.split('<commits>')[1].split('</commits>')[0];
  ordered(commits, 'lease-check --sprint', '--story', 'undeclared-files', '--add <path>', 'claimed-by', 'needs-main-tree', '`waiting`', '3. Commit');
  const call = commits.split('\n').find((l) => l.includes('planning.mjs" lease-check'));
  checkFlags(call + ' ' + commits.match(/--add <path>/)[0], 'planning', 'lease-check');
});

test('each deferred reference is measured and reachable at its registered anchors', () => {
  const measured = new Set(weighAll(REPO).map((s) => s.surface));
  assert.ok(DEFERRED_READS.length);
  for (const row of DEFERRED_READS) {
    assert.ok(measured.has(`cadence-core/${row.reference}`), row.reference);
    assert.equal(row.read_paragraphs, row.anchors.length);
  }
  assert.deepEqual(deferredReadIssues(REPO), []);
});

test('local and outside reviewers use the same four severities and can return no findings', () => {
  for (const text of [skill('reviewer-contract'), reference('reviewer-brief')]) {
    assert.deepEqual([...text.matchAll(/^- `(\w+)`:/gm)].map((m) => m[1]), ['blocker', 'high', 'medium', 'low']);
    assert.match(text, /findings"?: \[\]/);
  }
  const brief = flat(reference('reviewer-brief'));
  assert.match(brief, /attempt to falsify/);
  assert.match(brief, /Approach differences are not findings/i);
});

test('the reviewer brief costs under 1% of the default review.max_prompt_tokens', () => {
  const measured = new Map(weighAll(REPO).map((s) => [s.surface, s]));
  const brief = measured.get('cadence-core/references/reviewer-brief.md');
  assert.ok(brief, 'reviewer-brief.md is not a measured surface');

  const schema = JSON.parse(doc('cadence-core', 'config.schema.json'));
  const cap = schema.keys['review.max_prompt_tokens'].default;
  assert.ok(Number.isInteger(cap), 'review.max_prompt_tokens has no integer default');

  assert.ok(brief.estTokens < cap / 100,
    `the brief estimates ${brief.estTokens} tokens, over 1% of the ${cap} default cap`);
});

test('the turn bound: every rung file and the spawn-agent seam name one maxTurns value', () => {
  const files = readdirSync(join(REPO, 'agents')).filter((f) => f.endsWith('.md')).sort();
  assert.ok(files.length, 'no agent files under agents/');

  const byFile = new Map(files.map((f) => {
    const front = doc('agents', f).split(/^---$/m)[1];
    assert.ok(front, `agents/${f} has no frontmatter block`);
    const m = front.match(/^maxTurns: (\d+)$/m);
    assert.ok(m, `agents/${f} states no maxTurns bound in its frontmatter`);
    return [f, m[1]];
  }));

  const [firstFile] = byFile.keys();
  const bound = byFile.get(firstFile);
  const drifted = [...byFile].filter(([, v]) => v !== bound).map(([f, v]) => `agents/${f}=${v}`);
  assert.deepEqual(drifted, [],
    `these rung files disagree with agents/${firstFile}=${bound}: ${drifted.join(', ')}`);

  const seam = doc('cadence-core', 'references', 'seam-spawn-agent.md')
    .split('## Seam: spawn-agent')[1];
  assert.ok(seam, 'seam-spawn-agent.md has no spawn-agent seam section');
  const stated = [...seam.split(/\n## /)[0].matchAll(/maxTurns: (\d+)/g)].map((m) => m[1]);
  assert.ok(stated.length,
    'the spawn-agent seam states no maxTurns value, so it is back to describing a seam with no bound');
  const wrong = [...new Set(stated.filter((v) => v !== bound))];
  assert.deepEqual(wrong, [],
    `references/seam-spawn-agent.md's spawn-agent bullet states maxTurns ${wrong.join('/')}, `
    + `which no rung file carries - the 25 rung files carry ${bound}`);
});

test('the story prompt carries the resolved risk surfaces and the story commit scope', () => {
  const send = step(build, 'executor');
  ordered(send, 'story range --id <story> --start', 'sprint exec-prompt --id <N> --story <story> --out-dir',
    '<prompt_file>', 'story range --id <story> --last HEAD');
  const wave = doc('cadence-core/bin', 'lib/agile-wave-run.mjs');
  assert.match(wave, /route\.surfaces_answered === false\s*\? .*route\.surfaces\.join.*\n\s*: .*route\.surfaces \|\| \[\]/);
  assert.match(wave, /Commit scope: \${n}-\${id}/);
  const role = executor.split('<role>')[1].split('</role>')[0];
  const names = [...role.split('risk surfaces')[1].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
  assert.ok(names.length);
  for (const name of names) assert.ok(CATEGORIES.includes(name), name);
  assert.match(step(task, 'work'), /`surfaces`/);
});

test('land checks both config layers before choosing a publish path', () => {
  const land = skill('land');
  assert.doesNotMatch(land, /config\.mjs" get .*git\.auto_close/);
  ordered(land, 'git-publish.mjs" authorized --dir <root>', '`ok:true`', 'workflows/land-unattended.md',
    '`ok:false`', 'workflows/land-publish.md', 'workflows/land-after.md');
});

test('unattended publishing checks branch findings before opening or merging a request', () => {
  const chain = flat(workflow('land-unattended'));
  ordered(chain, 'land-cleanup.mjs" gate --dir <root> --base <base>', 'action: "halt"', '`overridden`',
    'git-publish.mjs" open --dir <root> --forge <github|gitlab|forgejo> --base <base>',
    'test-policy check', 'test-policy ci-status', 'git-publish.mjs" merge --dir <root> --forge <forge> --base <base>',
    '--sha <sha>', '--index <index>', 'glab mr view');
  assert.match(chain, /`ok:false`.*stops/);
  assert.match(chain, /action: "halt".*?stop/);
  for (const line of workflow('land-unattended').split('\n')) {
    const match = /bin\/(land-cleanup|git-publish|planning)\.mjs" (test-policy [\w-]+|\w+)/.exec(line);
    if (match) checkFlags(line, match[1], match[2]);
  }
});

test('the land setting controls tagging only after the base is updated', () => {
  const sites = ['skills', 'cadence-core/workflows'].flatMap((dir) =>
    readdirSync(join(REPO, dir), { recursive: true })
      .filter((file) => file.endsWith('.md') && doc(dir, file).includes('git.create_tag'))
      .map((file) => [dir, ...file.split(sep)].join('/')));
  assert.deepEqual(sites.sort(), ['cadence-core/workflows/land-after.md', 'skills/cad-land/SKILL.md']);
  assert.match(schema['git.create_tag'].purpose, /\bland\b/i);
  ordered(flat(workflow('land-after')), '--merged true --sync', 'action: "halt"', 'stop', 'action: "skip"', 'end',
    'git.create_tag', 'git tag -a', 'question:', 'never pushed', 'reap: true', 'git-publish.mjs" reap');
});

test('each story range is checked before status can allow review', () => {
  assert.match(review, /`<story flags>` is `--sprint <the sprint file> --story <the story's file>`/);
  assert.match(step(review, 'ranges'), /--repo <dir>.*git -C '<dir>' diff <first>\.\.<last>/);
  const body = step(review, 'risk');
  const scope = '<story flags> --base <first> --head <last>';
  ordered(body, 'risk-check run ' + scope, 'references/risk-surface.md', 'references/review-triggers.md',
    'risk-check status ' + scope, '`wanted`', '`recorded`', '`skipped`');
  for (const line of review.split('\n')) {
    const command = line.match(/planning\.mjs" (risk-check (?:run|status))/)?.[1];
    if (command) checkFlags(line.replace('<story flags>', '--sprint <file> --story <file>'), 'planning', command);
  }
  assert.match(body, /doesn't pass isn't moved or checked/);
  assert.match(flat(risk), /`matches`.*?`inconclusive: true`.*?fire `risk_surface`/);
  assert.match(flat(triggers), /`risk_surface`.*?always `blocking`/);
});

test('a story with no commits records a skip against its starting commit', () => {
  const line = review.split('\n').find((l) => l.includes('--event risk_check_skipped'));
  assert.match(line, /trace append <story flags> --family outcome --event risk_check_skipped --sha <that HEAD>/);
  checkFlags(line, 'planning', 'trace append');
  assert.match(step(review, 'risk'), /committed nothing.*risk_check_skipped/);
});

test('a fix uses the story executor, its own range and the shared recheck', () => {
  const fixes = step(review, 'fixes');
  ordered(fixes, '`cad-executor`', '`build.md`', 'risk run', 'references/triage-gate.md');
  assert.match(fixes, /`risk_surface`.*whether or not/);
});

test('a wave runs all ranges before status and advances only stories whose own ranges pass', () => {
  const reviews = step(workflow('build-wave'), 'reviews');
  ordered(reviews, 'workflows/build-review.md', 'story show --id <story>', 'run for every range',
    'Fire the risk reviews', 'status of every range', 'story move --id <story> --to review', 'workflows/build-check.md');
  assert.match(reviews, /doesn't pass stays `in-progress`/);
  const wave = doc('cadence-core/bin', 'lib/agile-wave-run.mjs');
  for (const command of ['run', 'status']) {
    assert.ok(wave.includes(`'risk-check', '${command}', '--sprint', p.sprint, '--story', p.story(s.story), '--base', s.first, '--head', s.last`));
  }
  assert.ok(wave.includes("'story', 'range', '--id', id, '--first', pre, '--last', tip.out"));
});

test('every risk check uses a committed range and the right scope', () => {
  const sites = [];
  for (const dir of ['workflows', 'references']) {
    for (const file of readdirSync(join(HERE, '..', dir), { recursive: true })) {
      if (!file.endsWith('.md')) continue;
      for (const line of doc('cadence-core', dir, file).split('\n')) {
        if (!line.includes('planning.mjs') || !line.includes('risk-check run')) continue;
        sites.push(file);
        checkFlags(line, 'planning', 'risk-check run');
        assert.match(line, /--base <[^>]+> --head <[^>]+>/);
        assert.doesNotMatch(line, /--staged/);
      }
    }
  }
  for (const name of ['build-review.md', 'risk-surface.md', 'task.md', 'debug.md']) assert.ok(sites.includes(name), name);
  for (const text of [task, workflow('debug')]) {
    assert.match(text, /risk-check run --phase 0 --base/);
    assert.match(text, /--repo <dir>/);
  }
  ordered(workflow('debug'), 'Check it before committing', 'Commit it', 'risk-check run');
  assert.doesNotMatch(executor, /git diff --cached|risk-check run/);
  assert.doesNotMatch(step(review, 'risk') + step(task, 'risk'), /git add|git diff --cached/);
  assert.match(reference('review-workflow'), /write the diff to a file in the scratch folder/);
});

test('a task checks for nested commits before reporting that nothing landed', () => {
  const risk = step(task, 'risk');
  assert.doesNotMatch(risk.split(/nested|each repo|all repo/)[0], /go to the report/);
});

test('a missing planning folder permits an unrecorded task but a failed trace write blocks completion', () => {
  const body = step(task, 'risk');
  ordered(body, 'With no `.planning/`', '`written: false`', 'With a `.planning/`', '`trace.written`', 'run the check again');
  assert.match(body, /isn't done/);
});

test('unanswered surfaces are chosen before retrying, with an in-memory option outside a project', () => {
  assert.match(step(task, 'risk'), /references\/risk-surface\.md/);
  ordered(flat(risk), '`surfaces-unanswered`', 'stop until', 'ask, as below', 'run it again',
    'detect-surfaces --root .', 'config.mjs" set', '--surfaces <');
});

test('outcome receipts identify their work and both commits, with settled counts only on completion', () => {
  const scopes = triggers.split('`trace append`, `rearm-count`')[1].split('\n').filter((line) => line.startsWith('| a '));
  assert.match(scopes[0], /--sprint <sprint file> --story <story file>` \| the same/);
  assert.match(scopes[1], /--sprint <sprint file>` \| the same/);
  assert.match(scopes[2], /--phase 0 --task <slug>` \| `--phase 0`/);
  for (const command of ['review-file', 'adjudication']) {
    const call = record.split('\n').find((l) => l.includes('planning.mjs" ' + command + ' '));
    assert.match(call, /<whose> --trigger <trigger> --discriminator <name> --base <base> --head <head> --payload <file>/);
    checkFlags(call, 'planning', command);
  }
  const commands = [gate, record].flatMap((text) => text.split('\n').filter((l) => l.includes('trace append')));
  assert.equal(commands.length, 2);
  for (const line of commands) {
    assert.match(line, /trace append <whose> --family outcome --event (rearm|<event>) --trigger <trigger> --base <base> --sha <head>/);
    checkFlags(line, 'planning', 'trace append');
  }
  assert.doesNotMatch(commands[0], /--raised|--survivors|--refuted|--downgraded/);
  assert.match(commands[1], /--raised <n> --survivors <n> --downgraded <n> --refuted <n>/);
  const receipt = record.split('## The receipt')[1];
  assert.deepEqual([...receipt.matchAll(/^- `(\w+)`:/gm)].map((m) => m[1]), ['override', 'gate_pass', 'adjudication']);
  assert.match(flat(receipt), /`override`.*?--detail-file <file>.*?--authorization-id/);
  assert.match(flat(receipt), /`written: false`.*blocked/);
});

test('an unfixed serious survivor needs an override, while a minor one may stand', () => {
  const rules = flat(record);
  assert.match(rules, /`survived` `blocker` or `high`.*?`fix_commit`.*?`fix_file`.*?"overridden": true/);
  assert.match(rules, /`survived` `medium` or `low`.*?takes none/);
  ordered(flat(gate), 'rearm-count', 'refused', 'ask', '`spent` 0', '--event rearm', '`--round 2`',
    '`spent` was already 1', "don't review again", 'question:', '## Recording it');
  assert.match(flat(gate), /A range:.*?before the fix.*?after it.*?A plan:.*?--round 2/);
});

function rearmReview(t) {
  const cwd = scratch('cad-rearm-run-', t);
  const dir = join(cwd, '.planning');
  const sprint = join(dir, writeSprint(dir, [{}, {}]));
  const start = execFileSync(process.execPath, [join(HERE, 'planning.mjs'), 'trace', 'append', '--sprint', sprint,
    '--family', 'lifecycle', '--event', 'phase_start', '--sha', 'abc1234'], { encoding: 'utf8', cwd });
  assert.equal(JSON.parse(start).written, true);
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['init', '-q', 'nested'], { cwd });
  writeFileSync(join(cwd, '.gitignore'), 'nested/\n');
  return (command, story, head = 'def5678', repo = '') => {
    const row = triggers.split('\n').find((l) => l.startsWith(story ? '| a story |' : '| a sprint |'));
    const scope = row.split('`')[1].replace('<sprint file>', '"$SPRINT"').replace('<story file>', '"$STORY"');
    const line = gate.split('\n').find((l) => l.includes('planning.mjs" ' + command));
    const call = line.replace('<whose>', scope).replace('<trigger>', story ? 'risk_surface' : 'diff')
      .replace('<base>', 'abc1234').replace('<head>', head).replace('[--repo <dir>]', repo ? '--repo ' + repo : '');
    const result = spawnSync('sh', ['-c', call], { cwd, encoding: 'utf8',
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO, SPRINT: sprint, STORY: join(dir, `agile/stories/ST-${story}.json`) } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
}

test('the gate counts a recheck only for its own story in the sprint', (t) => {
  const run = rearmReview(t);
  assert.equal(run('trace append', 1).written, true);
  assert.deepEqual(run('rearm-count', 1), { ok: true, spent: 1 });
  assert.deepEqual(run('rearm-count', 2), { ok: true, spent: 0 });
  assert.deepEqual(run('rearm-count', 1, 'aaa1111'), { ok: true, spent: 0 });
  assert.deepEqual(run('rearm-count', 1, 'def5678', 'nested'), { ok: true, spent: 0 });
  assert.equal(run('trace append', 1, 'def5678', 'nested').written, true);
  assert.deepEqual(run('rearm-count', 1, 'def5678', 'nested'), { ok: true, spent: 1 });
  assert.deepEqual(run('rearm-count', 1), { ok: true, spent: 1 });
});

test('the sprint diff gate can count a recheck without a story', (t) => {
  const run = rearmReview(t);
  assert.equal(run('trace append').written, true);
  assert.deepEqual(run('rearm-count'), { ok: true, spent: 1 });
});

test('a public risk issue needs a second confirmation and secrets are never offered', () => {
  const file = flat(reference('triage-gate-unfixed'));
  ordered(file, '`visibility_read` is false', 'public', '{repository}', '{visibility}', '`risk_surface`',
    'question:', '{repository}', 'declined', 'issue-filing.mjs" file --payload');
  assert.match(file, /public repository.*once more.*\{repository\}/);
  assert.match(file, /<redacted>.*secret.*don't offer/);
  for (const text of [file, flat(gate)]) {
    assert.match(text, /three (?:findings|to a question).*None first/i);
    assert.match(text, /None is picked together.*ask.*again.*second answer/);
  }
});

test('the catalog goes to a fresh file before the menu reads it back', () => {
  assert.match(reference('conventions'), /> "\$D\/<name>"/);
  const redirects = BULK_OUTPUT.filter((row) => row.transport === 'redirect');
  assert.deepEqual(redirects.map((row) => row.call), ['catalog']);
  ordered(doc(redirects[0].surface), 'mktemp -d', 'config.mjs" catalog > "$D/catalog.json"', "node -e '");
});

test('the byte figure never makes the planner return STORY TOO BIG', () => {
  const spec = schema['workflow.max_plan_tasks'];
  assert.equal(Number(/such as (\d+)/.exec(spec.hint)[1]), spec.default);
  assert.match(spec.purpose, /## STORY TOO BIG/);
  const script = doc('cadence-core/bin/lib/agile-plan-run.mjs');
  assert.match(script, /Task ceiling: \${v\['workflow\.max_plan_tasks'\]} tasks/);
  assert.match(flat(planner), /Task ceiling.*byte figure is only reported.*## STORY TOO BIG` - no plan file/);
  const reasons = flat(planner.split('<returns>')[1].split('</returns>')[0].split('## STORY TOO BIG')[1]);
  assert.match(reasons, /ceiling/);
  assert.doesNotMatch(reasons, /byte|KB/);
});

test('the build holds oversized plans and checks each rewritten plan before marking it ready', () => {
  const plan = workflow('build-plan');
  const back = step(plan, 'handed-back');
  for (const reason of ['too-big', 'over-ceiling']) assert.ok(back.includes('`' + reason + '` | Hold'));
  assert.match(back, /story hold --id <story> --why-file <that file>/);
  const revised = step(plan, 'plan-review');
  ordered(revised, 'sprint plan-step --id <N> --story <story>', '--step write', 'brief_ok: false', 'over_tasks: true', 'story edit --id');
  const wave = doc('workflows/plan-wave.js');
  assert.match(wave, /if \(w\.over_tasks\).*'over-ceiling'/);
  assert.match(wave, /if \(!again\.w\.brief_ok\).*'brief-refused'/);
});

function checkRecommendation(text, scans) {
  const count = flat(text).match(/\(recommended\).*?all (\w+)/)?.[1];
  assert.equal(count, 'eight');
  for (const scan of scans) {
    assert.equal(scan.recommended.length, 8);
    assert.deepEqual(scan.recommended, CATEGORIES);
    assert.deepEqual(interviewOptions(scan)[0].surfaces, scan.recommended);
  }
}

test('the first option covers every risk surface with or without detected evidence', () => {
  const blind = scanTree({});
  const seeing = scanTree({ dependencies: ['stripe'] });
  assert.equal(blind.inconclusive, true);
  assert.equal(seeing.inconclusive, false);
  checkRecommendation(risk, [blind, seeing]);
  assert.notEqual(interviewOptions(blind)[0].reason, interviewOptions(seeing)[0].reason);
  assert.throws(() => checkRecommendation(risk.replace('all eight', 'all seven'), [blind, seeing]));
  assert.throws(() => checkRecommendation(risk, [blind, { ...seeing, recommended: seeing.recommended.slice(1) }]));
});

test('both surface interviews respect the option limit and wait for a choice', () => {
  const cap = 4;
  assert.match(flat(reference('seam-ask-user')), /one possible answer.*?go on.*?Don't ask.*?already saved/);
  for (const text of [reference('seam-ask-user'), risk, workflow('config-surfaces')].map(flat)) {
    assert.match(text, /at most four options per question/);
    assert.match(text, /\bfirst\b[^.]*`\(recommended\)`/i);
    assert.match(text, /never a pre-selection.*still blocks/);
  }
  assert.match(flat(workflow('config-surfaces')), /every evidenced category.*`signal`/);
  const ALL_SIGNALS = {
    dependencies: ['express', 'stripe', 'prisma', 'passport'],
    dirs: ['auth', 'migrations', 'api', 'workers'],
    extensions: ['.sql'],
    files: ['openapi.yaml'],
  };
  const CASES = [
    ['an inconclusive scan, nobody answered', scanTree({}), []],
    ['an evidenced scan, nobody answered', scanTree(ALL_SIGNALS), []],
    ['an inconclusive scan, already answered', scanTree({}), ['secrets', 'destructive']],
    ['an evidenced scan, already answered', scanTree(ALL_SIGNALS), ['secrets', 'destructive']],
    ['an evidenced scan, everything already answered', scanTree(ALL_SIGNALS), [...CATEGORIES]],
  ];
  for (const [label, scan, answered] of CASES) {
    const options = interviewOptions(scan, answered);
    assert.ok(options.length >= 1 && options.length <= cap,
      `${label}: the builder returned ${options.length} options against the seam's cap of ${cap}`);
  }
});

test('the ask-user binding pushes once before both arms, one line under 200 characters, skipped without the tool', () => {
  const where = 'references/seam-ask-user.md `## Seam: ask-user`';
  const askUser = doc('cadence-core', 'references', 'seam-ask-user.md')
    .split('## Seam: ask-user')[1]?.split(/\n## /)[0];
  assert.ok(askUser, `${where}: no such section`);
  const binding = askUser.split('**Claude Code binding:**')[1]?.split('\n\n')[0];
  assert.ok(binding, `${where}: no **Claude Code binding:** list`);

  const bullets = binding.split(/\n- /).map(flat);
  const at = (lead) => bullets.findIndex((b) => b.startsWith(lead));
  const push = bullets.findIndex((b) => b.includes('`PushNotification`'));
  assert.ok(push >= 0, `${where}: the binding names no \`PushNotification\``);
  const rule = bullets[push];

  assert.match(rule, /`AskUserQuestion`/, `${where}: the push rule leaves out the structured-choice arm`);
  assert.match(rule, /open-ended question/, `${where}: the push rule leaves out the open-ended arm`);
  assert.match(rule, /one line under 200 characters/, `${where}: the push rule states no 200-character line`);
  assert.match(rule, /without the tool[^.]*skips the push/,
    `${where}: the push rule never says a host without the tool skips it`);
  assert.ok(push < at('Structured choice:') && push < at('Open-ended question:'),
    `${where}: the push rule sits after an arm it has to come before`);
});

function asksInWorkflow(text, seen = new Set()) {
  for (const [, path] of text.matchAll(/\${CLAUDE_PLUGIN_ROOT}\/(cadence-core\/workflows\/[\w-]+\.md)/g)) {
    if (seen.has(path)) continue;
    seen.add(path);
    const child = flat(doc(path));
    if (/\b(?:ask|question)\b[^.]*end the turn|end the turn[^.]*\bquestion\b/i.test(child)
        || asksInWorkflow(child, seen)) return true;
  }
  return false;
}

test('skills that ask directly or through a workflow can notify the user', () => {
  assert.ok(asksInWorkflow(skill('next')));
  for (const dir of readdirSync(join(REPO, 'skills'), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const [, front, ...body] = doc('skills', dir.name, 'SKILL.md').split(/^---$/m);
    assert.ok(front, dir.name);
    const text = flat(body.join('\n'));
    if (!front.includes('AskUserQuestion') && !asksInWorkflow(text)) continue;
    assert.match(front, /- PushNotification\b/, dir.name);
    assert.match(text, /one `PushNotification`.*references\/seam-ask-user\.md/, dir.name);
  }
});

function checkForge(text) {
  const ask = step(text, 'ask');
  const write = step(text, 'write');
  ordered(text, '<step name="ask">', '<step name="write">', 'config.mjs" set', 'forge.mjs" create');
  assert.match(ask, /`refuse`.*?end.*?nothing written/);
  assert.match(ask, /On "None of these".*?end with nothing written/);
  assert.doesNotMatch(ask, /config\.mjs" set|forge\.mjs" create/);
  assert.match(ask, /question: "Create \{owner\}\/\{name\}.*?private/);
  ordered(write, 'only after "Create it"', 'forge.mjs" create --provider <provider> --repo <owner/name> --confirmed');
  const calls = text.split('\n').filter((l) => l.includes('forge.mjs" create'));
  assert.equal(calls.length, 1);
  checkFlags(calls[0], 'forge', 'create');
}

test('declining a forge stops before writes and repository creation needs confirmation', () => {
  const text = workflow('agile-setup');
  checkForge(text);
  assert.throws(() => checkForge(text.replace('On "None of these"', '')));
  const create = text.split('\n').find((l) => l.includes('forge.mjs" create'));
  assert.throws(() => checkForge(create + '\n' + text.replace(create, '')));
});

function checkSuite(text) {
  const task = flat(text.split('<each_task>')[1].split('</each_task>')[0]);
  assert.match(task, /task's \*\*Verify\*\*.*run it and compare/);
  assert.match(task, /no command.*run the test file/);
  assert.doesNotMatch(task, /full suite|whole suite|workflow\.test_command|npm test|pytest|cargo test/);
  const command = 'config.mjs" get workflow.test_command';
  ordered(text, '</each_task>', '</commits>', '<the_suite>', command, '</the_suite>', '<report>');
  assert.equal(text.split('workflow.test_command').length, 2);
  const suite = flat(text.split('<the_suite>')[1].split('</the_suite>')[0]);
  assert.match(suite, /last task.*suite once.*nowhere earlier/);
  assert.match(suite, /test script when it is null/);
  assert.match(suite, /one repair.*once more.*`suite-red`/);
}

test('the executor checks each task by itself and saves the suite for the end', () => {
  checkSuite(executor);
  assert.throws(() => checkSuite(executor.replace("task's **Verify**", '')));
  assert.throws(() => checkSuite(executor.replace('config.mjs" get workflow.test_command', '')));
  assert.match(flat(skill('verifier-contract')), /full suite at most once/);
});

test('a Verify command with external effects requires a decision before running it', () => {
  const task = flat(executor.split('<each_task>')[1].split('</each_task>')[0]);
  assert.match(task, /Don't run.*network.*pushes.*outside the repository.*`decision` checkpoint/);
});

test('an oversized task stops before branching and points to capture or setup', () => {
  const scope = step(task, 'scope');
  ordered(scope, 'Too big', 'stop', '.planning/agile/', '/cad-capture <task>', '/cad-agile', 'grows');
  assert.match(skill('capture'), /^argument-hint: "<text> \|/m);
  assert.equal(task.split('references/git-guard.md').length, 2);
  ordered(task, '<step name="scope">', '<step name="start">', 'fix-branch --slug', 'references/git-guard.md',
    'git rev-parse HEAD', '<step name="work">');
  assert.doesNotMatch(step(task, 'ship'), /\bgit push\b/);
});

test('contracts and review handoffs treat supplied text as data', () => {
  for (const name of ['planner', 'plan-checker', 'executor', 'verifier', 'reviewer']) {
    assert.ok(skill(name + '-contract').includes(DATA_RULE), name);
  }
  for (const file of ['references/review-triggers', 'references/triage-gate-unfixed', 'references/consult',
    'workflows/build-review', 'workflows/build-check', 'workflows/task']) {
    assert.ok(flat(doc('cadence-core', file + '.md')).includes(DATA_RULE), file);
  }
});

test('the reviewer brief carries a path-free, tool-free data-not-instructions sentence', async () => {
  const { BRIEF_DATA_RULE } = await import('../cadence-core/bin/lib/data-rule.mjs');
  assert.ok(flat(doc('cadence-core', 'references', 'reviewer-brief.md')).includes(BRIEF_DATA_RULE),
    'reviewer-brief.md does not carry the brief\'s data-not-instructions sentence');
  assert.ok(!BRIEF_DATA_RULE.includes('/'), 'the brief sentence holds a slash');
  assert.ok(!BRIEF_DATA_RULE.includes('`'), 'the brief sentence holds a backtick');
  for (const tool of ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'Task']) {
    assert.ok(!new RegExp(`\\b${tool}\\b`).test(BRIEF_DATA_RULE), `the brief sentence names ${tool}`);
  }
});
