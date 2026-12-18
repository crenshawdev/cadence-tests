// Unit tests for lib/redact-url.mjs (EXP-01, AC8). Pure function, no fixtures:
// every input here is a REAL message, measured 2026-08-13 on git 2.55.0 by
// pointing a fixture repo's remote at each transport and running the publish
// seam, so an arm cannot go green against a message git never emits.
//
// Every arm asserts BOTH halves: the credential substring is gone, AND the text
// a reader needs to act on the failure - the host, the path, git's own wording -
// survives. A redactor that returned the empty string would pass the first half
// alone, and it would make `detail` useless for the thing it exists for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactUrl, redactCredentials, redactOutbound, REDACTION_MARK } from '../cadence-core/bin/lib/redact-url.mjs';

/** The credential halves every arm below asserts are absent. */
const USER = 'cad';
const SECRET = 's3cr3t-tok';

/** @param {string} out @param {string} label */
function assertClean(out, label) {
  assert.equal(out.includes(SECRET), false, `${label}: the secret survived: ${out}`);
  assert.equal(out.includes(`${USER}:`), false, `${label}: the userinfo survived: ${out}`);
  assert.ok(out.length > 0, `${label}: redacted to nothing`);
}

test('redactUrl: the git:// form, which git does NOT anonymize', () => {
  // Measured: `git remote add origin git://cad:s3cr3t-tok@host.invalid/r.git`
  // then push - git prints the userinfo verbatim as part of the host it looked
  // up. This is the form a credential actually reaches the envelope through.
  const msg = 'Command failed: git -C /tmp/fx push --set-upstream -- origin '
    + 'refs/heads/cadence/v9.9.9:refs/heads/cadence/v9.9.9\n'
    + 'fatal: unable to look up cad:s3cr3t-tok@host.invalid (port 9418) (Name or service not known)\n';
  const out = redactUrl(msg);
  assertClean(out, 'git://');
  assert.ok(out.includes('host.invalid'), out);
  assert.ok(out.includes('unable to look up'), out);
  assert.ok(out.includes('(port 9418)'), out);
  assert.ok(out.includes('<redacted>@host.invalid'), out);
});

test('redactUrl: the path/scp-shaped form, the second one measured to leak', () => {
  // Measured: a remote whose URL is a filesystem path carrying the same
  // userinfo. git quotes the whole path back, so the credential rides the error
  // even though no network transport was involved.
  const msg = "Command failed: git -C /tmp/fx push --set-upstream -- pathy refs/heads/w:refs/heads/w\n"
    + "fatal: '/nonexistent/cad:s3cr3t-tok@host.invalid/r.git' does not appear to be a git repository\n"
    + 'fatal: Could not read from remote repository.\n';
  const out = redactUrl(msg);
  assertClean(out, 'path-shaped');
  assert.ok(out.includes('/nonexistent/'), out);
  assert.ok(out.includes('host.invalid/r.git'), out);
  assert.ok(out.includes('does not appear to be a git repository'), out);

  // The scp-shaped remote itself, which git would hand to ssh as a user name.
  const scp = redactUrl('fatal: could not read from cad:s3cr3t-tok@host.invalid:org/r.git');
  assertClean(scp, 'scp');
  assert.ok(scp.includes('host.invalid:org/r.git'), scp);
});

test('redactUrl: an https:// form carrying userinfo, which git anonymizes itself', () => {
  // Covered anyway (see the module header): git anonymizing this today is a
  // behaviour no test here owns, and the helper must not depend on it.
  const out = redactUrl("fatal: unable to access 'https://cad:s3cr3t-tok@host.invalid/r.git/': "
    + 'Could not resolve host: host.invalid');
  assertClean(out, 'https');
  assert.ok(out.includes("'https://<redacted>@host.invalid/r.git/'"), out);
  assert.ok(out.includes('Could not resolve host'), out);
});

test('redactUrl: a password-less userinfo is the whole credential and still goes', () => {
  // `https://<token>@host` is how a forge PAT is usually spelled - there is no
  // password half, so a redactor keyed on the colon would ship the token. The
  // `://` anchor is what makes this unambiguous without a token-prefix list.
  const out = redactUrl("fatal: unable to access 'https://fakeLiveTokenValue@host.invalid/o/r.git/'");
  assert.equal(out.includes('fakeLiveTokenValue'), false, out);
  assert.ok(out.includes("'https://<redacted>@host.invalid/o/r.git/'"), out);

  // The counter-rail, and the reason the scheme-less rule needs the colon: an
  // ORDINARY scp remote has a user and no secret at all, and must survive
  // byte-identical or every ssh push failure comes back unreadable.
  const plain = 'fatal: Could not read from git@github.com:crenshawdev/cadence.git';
  assert.equal(redactUrl(plain), plain);
});

test('redactUrl: a message with no URL in it comes back byte-identical', () => {
  const msg = 'Command failed: git -C /tmp/fx push --set-upstream -- origin refs/heads/w:refs/heads/w\n'
    + 'error: failed to push some refs\nhint: Updates were rejected because the tip is behind.\n';
  assert.equal(redactUrl(msg), msg);
});

test('redactUrl: an email address is an address, not a credential', () => {
  // The shape rule's whole cost is here: `john@jcrenshaw.dev` has no userinfo
  // colon and no `://`, so a commit trailer git echoed back survives intact.
  const msg = 'error: cannot lock ref: committer John Crenshaw <john@jcrenshaw.dev> '
    + 'authored 2026-08-13\nAuthor: someone@example.com\n';
  assert.equal(redactUrl(msg), msg);
});

test('redactUrl: the credential on the second line of a multi-line message', () => {
  // The real shape: execFileSync puts the command line first and git's stderr
  // after it, so a redactor anchored at the start of the string sees nothing.
  const msg = 'Command failed: git -C /tmp/fx push --set-upstream -- origin refs/heads/w:refs/heads/w\n'
    + 'fatal: unable to look up cad:s3cr3t-tok@host.invalid (port 9418)\n'
    + 'fatal: second one at git://cad:s3cr3t-tok@other.invalid/r.git too\n';
  const out = redactUrl(msg);
  assertClean(out, 'multi-line');
  assert.ok(out.includes('host.invalid'), out);
  assert.ok(out.includes('git://<redacted>@other.invalid/r.git'), out);
  assert.equal(out.split('\n').length, msg.split('\n').length, 'line count preserved');
});

test('redactUrl: a non-string input is coerced, not passed through', () => {
  // The callers hand it `e.message ?? String(e)`, always a string. Coercing
  // rather than returning the input untouched is what stops an Error object
  // carrying the same URL from routing around the redaction.
  const err = new Error('fatal: unable to look up cad:s3cr3t-tok@host.invalid (port 9418)');
  const out = redactUrl(err);
  assert.equal(typeof out, 'string');
  assertClean(out, 'Error');
  assert.ok(out.includes('host.invalid'), out);

  // Total: no input throws, whatever it is.
  assert.equal(redactUrl(undefined), 'undefined');
  assert.equal(redactUrl(null), 'null');
  assert.equal(redactUrl(7), '7');
});

test('redactUrl: a userinfo span the window cut before its `@` still goes', () => {
  // EXP-02, the URL-position twin of the quoted-value case at the end of this
  // file. `bodyExcerpt` sanitizes a bounded 4096-byte PREFIX of a provider
  // body, so a credentialed URL straddling that edge arrives with its userinfo
  // and no `@` at all. Rules 1 and 2 are both `@`-anchored, so the whole span
  // used to come back byte-identical and rode the failure envelope.
  const scheme = redactUrl("fatal: unable to access 'https://cad:s3cr3t-tok");
  assertClean(scheme, 'scheme-anchored, cut');
  assert.ok(scheme.includes('https://<redacted>'), scheme);
  assert.ok(scheme.includes('unable to access'), scheme);

  const bare = redactUrl('fatal: unable to look up cad:s3cr3t-tok');
  assertClean(bare, 'scheme-less, cut');
  assert.ok(bare.includes('<redacted>'), bare);
  assert.ok(bare.includes('unable to look up'), bare);

  // Inside a JSON string, which is where a cut URL in a provider-controlled
  // body actually sits - the quote is what the span starts after.
  const json = redactUrl('{"remote":"git://cad:s3cr3t-tok');
  assertClean(json, 'JSON-embedded, cut');

  // The password-less PAT has no colon to key on, so cut before its `@` it is
  // byte-for-byte a plain host and the scheme anchor is the only signal left.
  // Redacting it is why rule 1b does NOT require a colon.
  const pat = redactUrl("fatal: unable to access 'https://fakeLiveTokenValue");
  assert.equal(pat.includes('fakeLiveTokenValue'), false, pat);
});

test('redactUrl: a port is not userinfo, at end-of-input as much as mid-body', () => {
  // The boundary the end-of-input anchor could plausibly break (AC3): `:8080`
  // is a colon-separated pair sitting right where a cut userinfo span would.
  // The `/` exclusion both classes carry is what keeps them apart, so the same
  // URL is byte-identical whether or not it ends the string.
  const url = 'https://example.com:8080/path';
  assert.equal(redactUrl(url), url);
  assert.equal(redactUrl(`see ${url} for more`), `see ${url} for more`);
});

test('redactUrl: the end-of-input rules stay inside redactUrl\'s own half', () => {
  // The split issue-check.mjs:41-47 states in these words: a `name=value` pair
  // is in URL position to nobody, and the new anchors must not widen redactUrl
  // into redactCredentials' coverage to reach the window edge.
  const pair = 'key=fake-key-abc123';
  assert.equal(redactUrl(pair), pair);

  // And the tail the `"`/`'` exclusion protects: a JSON body's own closing
  // `"name":"value"}}` is the diagnostic the excerpt exists to carry. Without
  // the exclusion it reads as one scheme-less userinfo span running to the end
  // of the input, and the excerpt comes back saying nothing.
  const body = '{"error":{"message":"upstream rejected","code":"model_not_found"}}';
  assert.equal(redactUrl(body), body);
});

// --- redactCredentials: the spans a URL-position rule cannot see (RVP-01) -----
//
// The provider seam's HTTP failure envelope carries an excerpt of a body nobody
// in this repo wrote. A misconfigured gateway echoes request headers; a proxy
// error page quotes the URL it was given. Neither is in URL userinfo position,
// so `redactUrl` sees nothing, and both carry the key the seam just sent.
//
// Every arm asserts BOTH halves, same as the arms above: the credential is gone
// AND the diagnostic a reader needs is still there. A redactor that ate the
// whole body would pass the first half and make the excerpt worthless.

test('redactCredentials: an authorization echo loses the scheme word too', () => {
  const out = redactCredentials('authorization: Bearer fake-key-abc123');
  assert.equal(out.includes('Bearer'), false, out);
  assert.equal(out.includes('fake-key-abc123'), false, out);
  assert.equal(out, '<redacted>');

  // The JSON spelling of the same header, where the name is quoted away from
  // its colon so only the scheme word anchors the match.
  const json = redactCredentials('{"headers": {"authorization": "Bearer fake-key-abc123"}}');
  assert.equal(json.includes('Bearer'), false, json);
  assert.equal(json.includes('fake-key-abc123'), false, json);
  assert.ok(json.includes('headers'), json);
});

test('redactCredentials: a credential-shaped query parameter, name and value', () => {
  const out = redactCredentials('proxy error fetching https://api.example/v1?key=fake-key-abc123&x=1');
  assert.equal(out.includes('key='), false, out);
  assert.equal(out.includes('fake-key-abc123'), false, out);
  // The half that makes the excerpt worth carrying: the endpoint and the
  // non-credential parameter survive, so a reader can still see WHAT failed.
  assert.ok(out.includes('https://api.example/v1?'), out);
  assert.ok(out.includes('&x=1'), out);
  assert.ok(out.includes('proxy error fetching'), out);
});

test('redactCredentials: the JSON pair spelling, and the bare form-body one', () => {
  const json = redactCredentials('{"api_token": "fake-pat-xyz", "model": "gpt-5"}');
  assert.equal(json.includes('token'), false, json);
  assert.equal(json.includes('fake-pat-xyz'), false, json);
  assert.ok(json.includes('"model": "gpt-5"'), json);

  const form = redactCredentials('secret=hunter2');
  assert.equal(form.includes('secret'), false, form);
  assert.equal(form.includes('hunter2'), false, form);

  // The prefixed spellings a real header dump carries.
  for (const line of ['x-api-key: fake-key-abc123', 'OPENAI_API_KEY=fake-key-abc123',
    'access_token=fake-key-abc123', 'password: hunter2']) {
    const out = redactCredentials(line);
    assert.equal(out, '<redacted>', line);
  }
});

test('redactCredentials: GitHub\'s `Authorization: token` header, and separator-less credential names', () => {
  // The PAT form `gh` and curl users write; neither `bearer` nor `basic`.
  for (const line of ['Authorization: token ghp_SECRET1234', 'authorization=token ghp_SECRET1234']) {
    assert.equal(redactCredentials(line), '<redacted>', line);
  }
  const quoted = redactCredentials('curl -H "Authorization: token ghp_SECRET1234" https://api.github.com');
  assert.equal(quoted.includes('ghp_SECRET1234'), false, quoted);
  assert.ok(quoted.includes('https://api.github.com'), quoted);

  // Env names with no `_` before the credential word, and `PWD`/`PASS` forms.
  for (const line of ['PGPASSWORD=hunter2SECRET', 'MYSQL_PWD=hunter2SECRET', 'DB_PASS=hunter2SECRET',
    'MYSQLPASSWORD=hunter2SECRET', 'GITHUBTOKEN=hunter2SECRET']) {
    const out = redactCredentials(line);
    assert.equal(out.includes('hunter2SECRET'), false, `${line} -> ${out}`);
  }

  // What must survive: the word `token` after prose, a bare `pass` / `pwd`, a
  // shell's own PWD, and a name that only ends in the word mid-token.
  for (const keep of ['the token expired at 12:00', 'tests pass: 3', 'pwd: /home/u', 'OLDPWD=/tmp/x',
    'BYPASS=1', 'PWD=/code/cadence', 'monkey=1']) {
    assert.equal(redactCredentials(keep), keep, keep);
  }
});

test('redactCredentials: a bare credential WORD is not a credential shape', () => {
  // The boundary that keeps this from eating the diagnostic the excerpt exists
  // for: no separator, no value, nothing to redact.
  const msg = 'the request carried an invalid token';
  assert.equal(redactCredentials(msg), msg);

  // The real one this protects: OpenAI's model_not_found body, which is the one
  // thing /cad-config's review arm reads the envelope for.
  const real = '{"error":{"message":"The model \'gpt-fault-fixture\' does not exist or you '
    + 'do not have access to it.","type":"invalid_request_error","code":"model_not_found"}}';
  assert.equal(redactCredentials(real), real);

  // A name that merely ENDS in a credential word mid-token is not one.
  assert.equal(redactCredentials('monkey=1'), 'monkey=1');
});

test('redactCredentials: total - a non-string input is coerced, nothing throws', () => {
  assert.equal(redactCredentials(undefined), 'undefined');
  assert.equal(redactCredentials(null), 'null');
  assert.equal(redactCredentials(7), '7');
  assert.equal(typeof redactCredentials(new Error('key=fake-key-abc123')), 'string');
  assert.equal(redactCredentials(new Error('key=fake-key-abc123')).includes('fake-key-abc123'), false);
});

test('redactCredentials and redactUrl each keep their own coverage', () => {
  // Neither is a superset. The split is the reason issue-check.mjs:41-47 can go
  // on saying redactUrl covers URL position and nothing else.
  const userinfo = 'https://cad:s3cr3t-tok@host.invalid/r.git';
  assert.equal(redactCredentials(userinfo), userinfo, 'userinfo is redactUrl\'s job');
  const pair = 'key=fake-key-abc123';
  assert.equal(redactUrl(pair), pair, 'a name=value pair is redactCredentials\' job');
});

test('redactCredentials: a QUOTED value goes whole, spaces and all', () => {
  // The value class stops at whitespace, so a multi-word secret used to lose
  // only its first word and ride the excerpt with the rest intact. A quoted
  // value now runs to its closing quote.
  for (const [body, leak] of [
    ['{"password":"correct horse battery staple"}', 'horse battery staple'],
    ["{'passwd': 'hunter2 two'}", 'two'],
    ['{"api_token": "glpat one two"}', 'one two'],
  ]) {
    const out = redactCredentials(body);
    assert.equal(out.includes(leak), false, `${leak} survived in ${out}`);
    assert.ok(out.includes("<redacted>"), `nothing was redacted in ${out}`);
  }
  // An UNquoted value still stops at the delimiter that ends it - the boundary
  // that keeps this from eating the diagnostic around it.
  assert.equal(redactCredentials('key=abc&next=1'), "<redacted>&next=1");
});

test('redactCredentials: camelCase names are credential names too', () => {
  // Rule 4 crosses a `_`, `-` or `.` only, so the ordinary spelling of a JSON
  // key went through byte-identical. Case is the discriminator here.
  for (const name of ['apiSecret', 'clientSecret', 'apiKey', 'accessToken', 'refreshToken']) {
    const body = `{"${name}":"fake-key-abc123"}`;
    assert.equal(redactCredentials(body).includes('fake-key-abc123'), false,
      `${name} leaked its value`);
  }
  // And the same false positives rule 4's lookbehind exists to prevent: a
  // lowercase word merely ENDING in a credential word is not a credential name.
  assert.equal(redactCredentials('monkey=1'), 'monkey=1');
  assert.equal(redactCredentials('turkey: soup'), 'turkey: soup');
  assert.equal(redactCredentials('mistoken=1'), 'mistoken=1');
});

test('redactCredentials: a quoted value cut before its closing quote still goes', () => {
  // The window-edge case. `bodyExcerpt` sanitizes a bounded PREFIX of a large
  // body, so a credential straddling that window arrives with its opening quote
  // and no closing one. The terminated alternatives could not match it, the
  // bare class excludes `"` and `'`, and the pair survived byte-identical.
  for (const body of [
    '{"other":1, "password":"SUPERSECRET_TAIL_KEEPS_GOING',
    "{'other':1, 'passwd': 'SUPERSECRET_TAIL_KEEPS_GOING",
    '{"apiSecret": "SUPERSECRET_TAIL_KEEPS_GOING',
    '{"x-api-key":"SUPERSECRET_TAIL_KEEPS_GOING',
  ]) {
    const out = redactCredentials(body);
    assert.equal(out.includes('SUPERSECRET'), false,
      `a window-truncated value survived: ${out}`);
    assert.ok(out.includes('<redacted>'), `nothing was redacted in ${out}`);
  }
  // The terminated forms are tried FIRST, so a well-formed body is untouched
  // past the value it was always going to redact - the diagnostic the excerpt
  // exists to carry must not be eaten by the new alternatives.
  assert.equal(
    redactCredentials('{"password":"hunter2", "error":"model not found: gpt-9"}'),
    '{<redacted>, "error":"model not found: gpt-9"}');
  // And a lone unmatched quote carrying no credential name is still not a
  // credential span.
  assert.equal(redactCredentials('the "quick brown fox'), 'the "quick brown fox');
});

test('REDACTION_MARK is the string both redactors actually write', () => {
  // A caller that COUNTS redactions - review-provider.mjs's outbound payload
  // fence - reads this constant rather than a copy of the literal, so it has to
  // be the same string the two functions put on the page. A drift here would
  // make that fence report zero on a payload it had redacted.
  assert.ok(redactUrl('git://cad:s3cr3t-tok@host.invalid/r.git').includes(REDACTION_MARK));
  assert.ok(redactCredentials('{"password":"hunter2"}').includes(REDACTION_MARK));
});

test('cost: a whole ARTIFACT is linear, not quadratic (#167)', () => {
  // WATCHED FAILING. Before the whitespace segmentation and the literal
  // pre-checks, `redactUrl` backtracked once per start position: measured
  // 2026-08-30, 431ms on 16,000 characters, 6.4s on 64,000 and 25.5s on
  // 128,000 - so a review payload at the 120,000-token default cap (~480,000
  // characters) took minutes and hung the suite outright.
  //
  // This is a COST arm, and the bound is deliberately loose - two orders of
  // magnitude above the 9ms the shipped form measures - so it fails on the
  // return of the quadratic walk and not on a slow machine or a cold JIT.
  const cases = {
    'no whitespace at all, the base64 / hash shape': 'A'.repeat(480000),
    // The shape bound 2 alone let through, and the reason each rule carries a
    // lookbehind: one segment holding both the literal a pre-check looks for
    // and a long delimiter-free run. Measured at 84 SECONDS before the
    // lookbehinds, on the cut rule alone.
    'one segment, a colon, and two long runs': 'A'.repeat(240000) + ':' + 'B'.repeat(240000) + '/',
    'the same with an @, so the terminated rules run too':
      'A'.repeat(240000) + ':' + 'B'.repeat(240000) + '/@',
    // The scheme rules' own version, which a lookbehind of "not preceded by a
    // letter" did NOT bound: a scheme continues with digits, so in an
    // alternating run every letter was still a legal start. Measured at 99.6
    // SECONDS before the continuation class went into the lookbehind.
    'alternating letters and digits, a scheme, and no userinfo':
      '1a'.repeat(240000) + ':///@',
    'a minified bundle, every delimiter present': 'a:b/c;d(e)'.repeat(48000),
    'an ordinary diff of ordinary code': Array(6000).fill(
      '+  const value = compute(alpha, beta); // https://cad:tok@host.invalid/r.git').join('\n'),
    'dense @ with no other delimiter': ('x'.repeat(100) + '@').repeat(4752),
    // a name may start after a run-opening `-` and with underscores, so long runs of each must not multiply the starts
    'a long underscore run': '_'.repeat(480000) + '=',
    'double hyphens before every word': '--a'.repeat(160000) + '=',
    'one flag with a long name and no value': '--' + 'a'.repeat(480000) + '=',
    'a flag on every word': '--a=b '.repeat(80000),
  };
  for (const [name, body] of Object.entries(cases)) {
    const started = Date.now();
    const out = redactCredentials(redactUrl(body));
    const ms = Date.now() - started;
    assert.ok(ms < 2000, `${name}: the fence took ${ms}ms on ${body.length} characters`);
    assert.ok(out.length > 0, `${name}: redacted to nothing`);
  }
  // And the coverage the speed is not allowed to cost: the credential in the
  // ordinary-diff case is still gone, at that size, through the same call.
  const diff = Array(6000).fill(
    '+  const value = compute(alpha, beta); // https://cad:tok@host.invalid/r.git').join('\n');
  const out = redactCredentials(redactUrl(diff));
  assert.equal(out.includes('cad:tok'), false, 'the userinfo survived at artifact scale');
  assert.ok(out.includes('compute(alpha, beta)'), 'the code a reviewer needs was eaten');
});

test('the start lookbehinds remove attempts, never matches', () => {
  // Each rule is pinned to the beginning of a run for cost. The claim that
  // makes that safe is that a match starting mid-run never survived leftmost
  // anyway, so these are the spans where a naive pin WOULD have cost coverage:
  // a run character sitting immediately before the credential, with no
  // delimiter between them.
  for (const [body, gone] of [
    // A digit immediately before a scheme - the scheme rule starts at a letter,
    // so the run begins at the digit and the match begins one later.
    ['see 9abc://cad:s3cr3t-tok@host.invalid/r.git now', 's3cr3t-tok'],
    ['x9https://fake_deadbeef@host/r.git', 'fake_deadbeef'],
    // A `+`, a `.` and a `-` are scheme-class characters in the same position.
    ['v1.2+git://cad:s3cr3t-tok@host.invalid/r.git', 's3cr3t-tok'],
    // The scheme-less rule, with an ordinary word character in front.
    ['prefixcad:s3cr3t-tok@host.invalid/r.git', 's3cr3t-tok'],
    // And the two cut rules, which end the input rather than at an `@`.
    ['9abc://cad:s3cr3t-tok', 's3cr3t-tok'],
    ['9a9b://fake_deadbeef', 'fake_deadbeef'],
    ['prefixcad:s3cr3t-tok', 's3cr3t-tok'],
  ]) {
    const out = redactUrl(body);
    assert.equal(out.includes(gone), false, `the credential survived: ${out}`);
    assert.ok(out.includes(REDACTION_MARK), `nothing was redacted in ${out}`);
  }
});

test('the scheme pin writes back the prefix it absorbed', () => {
  // The scheme rules are pinned at the START of a run, and a run may begin with
  // a character a scheme may not: `[0-9+.-]*` inside the capture is what lets
  // the match begin there anyway. Inside, because `$1` is written back - a
  // prefix matched outside it would be deleted from the output rather than
  // preserved, which is a corruption and not a redaction.
  assert.equal(redactUrl('9a9b://x@'), `9a9b://${REDACTION_MARK}@`);
  assert.equal(redactUrl('x9https://fake_tok@h'), `x9https://${REDACTION_MARK}@h`);
  assert.equal(redactUrl('v1.2+git://cad:tok@host/r.git'),
    `v1.2+git://${REDACTION_MARK}@host/r.git`);
  // And the cut twin, which ends the input instead of at an `@`.
  assert.equal(redactUrl('9a9b://fake_tok'), `9a9b://${REDACTION_MARK}`);
});

// P2-5-01: the two bare-userinfo rules restarted at every colon of a long colon run, so a hostile text cost tens of
// seconds. Each case ends the run with a `/`, which no userinfo can cross, so nothing matches and every start is wasted.
test('redactUrl: a long colon run before a slash returns in bounded time', () => {
  for (const tail of ['/@', '/']) {
    const hostile = ':a'.repeat(128000) + tail;
    const t0 = process.hrtime.bigint();
    const out = redactUrl(hostile);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 1000, `redactUrl took ${ms} ms on a 256k colon run ending ${tail}`);
    assert.equal(out, hostile, 'no userinfo can cross the slash, so the text is unchanged');
  }
});

// redactOutbound: the outbound fence's narrow rule. Four shapes go, ordinary code crosses byte for byte.
test('redactOutbound: each of the four shapes with a literal value loses the value', () => {
  for (const [body, value] of [
    ['export OPENAI_API_KEY=sk-fake-0123456789', 'sk-fake-0123456789'],
    ['remote = git://cad:s3cr3t-tok@host.invalid/r.git', 's3cr3t-tok'],
    ['Authorization: Bearer fake.bearer-0123456789', 'fake.bearer-0123456789'],
    ['{"api_key": "fake-key-AAAA1111"}', 'fake-key-AAAA1111'],
    // a password-less userinfo is the whole credential
    ['https://ghp_abc123@github.com/o/r.git', 'ghp_abc123'],
  ]) {
    const out = redactOutbound(body);
    assert.equal(out.includes(value), false, `the value survived: ${out}`);
    assert.ok(out.includes(REDACTION_MARK), `nothing was redacted in ${out}`);
  }
});

test('redactOutbound: ordinary code and look-alikes cross byte-identical', () => {
  for (const body of [
    'const token = getToken();',
    'const apiKey = process.env.OPENAI_API_KEY;',
    "if (key === 'files') return;",
    'FOO=bar',
    'KEY=VALUE',
    'CADENCE_TEST_SEAM=1',
    'ssh://git@github.com/o/r.git',
    'Authorization: Bearer $OPENAI_API_KEY',
    // the wide rules' cut rule eats this host; the fence never windows, so it's a host
    'see https://docs.example.com',
  ]) {
    assert.equal(redactOutbound(body), body);
  }
});

/** A diff header naming `path` on both sides, so the fence picks its rules by that path. @param {string} path */
const header = (path) => `diff --git a/${path} b/${path}\n`;

// The five inputs the plan-1 risk review found crossing whole. Each was watched failing before the fix.
test('redactOutbound: under a .env path, a quoted env value that spans lines goes whole', () => {
  const body = '+PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n+MIIEowIBAAKCAQEAfake0123\n+-----END RSA PRIVATE KEY-----"\n+NEXT=1';
  assert.equal(redactOutbound(header('.env') + body), `${header('.env')}+${REDACTION_MARK}\n+NEXT=1`);
});

test("redactOutbound: a userinfo password holding ' ( or ) still goes", () => {
  for (const [body, value] of [
    ['DATABASE_URL=postgres://admin:Pa(ss)w0rd@db.internal:5432/app', 'Pa(ss)w0rd'],
    ['redis://:p4ss(w0rd)@cache:6379', 'p4ss(w0rd)'],
    ["amqp://u:it's-fake@mq.invalid/", "it's-fake"],
  ]) {
    const out = redactOutbound(body);
    assert.equal(out.includes(value), false, `the password survived: ${out}`);
    assert.ok(out.includes(`://${REDACTION_MARK}@`), `nothing was redacted in ${out}`);
  }
});

test('redactOutbound: a backtick-quoted Authorization Bearer header loses its literal token', () => {
  const body = 'headers: { Authorization: `Bearer sk-live-0123456789abcdef` },';
  assert.equal(redactOutbound(body), `headers: { Authorization: \`Bearer ${REDACTION_MARK}\` },`);
  // a template variable is not a literal and still crosses
  const variable = 'headers: { Authorization: `Bearer ${key}` },';
  assert.equal(redactOutbound(variable), variable);
});

test('redactOutbound: a value starting with $ that is not a variable still goes', () => {
  for (const [body, value] of [
    // single quotes never expand, so this is a literal
    ["export DB_PASSWORD='$9xK!q2zz'", '$9xK!q2zz'],
    // the user is a variable, the password is not
    ['git clone https://$GITHUB_ACTOR:ghp_literal123456@github.com/o/r.git', 'ghp_literal123456'],
  ]) {
    const out = redactOutbound(body);
    assert.equal(out.includes(value), false, `the value survived: ${out}`);
    assert.ok(out.includes(REDACTION_MARK), `nothing was redacted in ${out}`);
  }
});

test('redactOutbound: under a .yml path, a YAML env-map entry with a credential name and a literal value goes', () => {
  for (const [body, value] of [
    ['  environment:\n    POSTGRES_PASSWORD: s3cr3t-literal\n', 's3cr3t-literal'],
    ['+    env:\n+      OPENAI_API_KEY: "sk-fake-0123456789"\n', 'sk-fake-0123456789'],
    ['      - AWS_SECRET_ACCESS_KEY: fakeAWS/0123456789\n', 'fakeAWS/0123456789'],
  ]) {
    const out = redactOutbound(header('docker-compose.yml') + body);
    assert.equal(out.includes(value), false, `the value survived: ${out}`);
    assert.ok(out.includes(REDACTION_MARK), `nothing was redacted in ${out}`);
  }
});

test('redactOutbound: variables in the newly covered spellings still cross', () => {
  for (const body of [
    '      OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}',
    '    DB_PASSWORD: $DB_PASSWORD',
    'git clone https://$GITHUB_ACTOR:$GITHUB_TOKEN@github.com/o/r.git',
    'export API_TOKEN="$API_TOKEN"',
  ]) {
    assert.equal(redactOutbound(body), body);
  }
});

// The four inputs the round 2 risk review found. Each was watched failing before the fix.
test('redactOutbound: a quote that closes a string literal never opens a value across lines', () => {
  for (const [body, expected] of [
    ["+const header = 'GITHUB_TOKEN=' + token;\n+const body = { 'api_key': 'sk-live-0123456789abcdef' };",
      `+const header = 'GITHUB_TOKEN=' + token;\n+const body = { 'api_key': '${REDACTION_MARK}' };`],
    ['+const header = "GITHUB_TOKEN=" + token;\n+const body = { "api_key": "sk-live-0123456789abcdef" };',
      `+const header = "GITHUB_TOKEN=" + token;\n+const body = { "api_key": "${REDACTION_MARK}" };`],
    ["+  echo 'SLACK_TOKEN='\n+  SLACK_TOKEN='xoxb-literal-0123'",
      `+  echo 'SLACK_TOKEN='\n+  SLACK_TOKEN=${REDACTION_MARK}`],
  ]) {
    assert.equal(redactOutbound(body), expected);
  }
  for (const body of [
    // tests/review-provider.test.mjs's own fence fixture, as the source reads
    "    '+OPENAI_API_KEY=' + SECRET,\n    'the surrounding prose a reviewer needs to act on the diff',",
    'if (line.startsWith(\'API_TOKEN="\')) {\n  console.log("done");\n}',
  ]) {
    assert.equal(redactOutbound(body), body);
  }
});

test('redactOutbound: positional and special parameters and Makefile $$NAME are variables', () => {
  for (const body of [
    'GITHUB_TOKEN="$1"',
    'GITHUB_TOKEN=$1',
    'export API_TOKEN="$2"',
    'API_TOKEN="$@"',
    'DB_PASSWORD=$?',
    'API_TOKEN=$$API_TOKEN',
    '    DB_PASSWORD: $1',
    // a positional parameter followed by `:` or `/` is still the parameter
    'AUTH_TOKEN="$1:$2"',
    'API_TOKEN=$1/x',
  ]) {
    assert.equal(redactOutbound(body), body);
  }
});

test('redactOutbound: a type annotation or an expression under a credential name is not a YAML literal', () => {
  for (const body of [
    'class Settings(BaseSettings):\n    OPENAI_API_KEY: str\n    GITHUB_TOKEN: Optional[str]',
    'interface ProcessEnv {\n  GITHUB_TOKEN: string\n}',
    'const env = {\n  GITHUB_TOKEN: process.env.GITHUB_TOKEN\n}',
  ]) {
    assert.equal(redactOutbound(body), body);
  }
});

test('redactOutbound: a ${NAME} or ${{ ... }} user does not carry a literal password across', () => {
  for (const [body, value] of [
    ['git clone https://${GITHUB_ACTOR}:ghp_literal123456@github.com/o/r.git', 'ghp_literal123456'],
    ['https://${{ github.actor }}:ghp_literal@github.com', 'ghp_literal'],
  ]) {
    const out = redactOutbound(body);
    assert.equal(out.includes(value), false, `the password survived: ${out}`);
    assert.ok(out.includes(`://${REDACTION_MARK}@`), `nothing was redacted in ${out}`);
  }
  const variable = 'https://${GITHUB_ACTOR}:${{ secrets.GITHUB_TOKEN }}@github.com/o/r.git';
  assert.equal(redactOutbound(variable), variable);
});

test('redactOutbound: under a .yml path, a YAML block scalar under a credential name loses the block', () => {
  const yml = header('.github/workflows/ci.yml');
  // the wide rules take the key line's `|`, so the key goes with it; the PEM under it is the block rule's
  const body = '+  env:\n+    PRIVATE_KEY: |\n+      -----BEGIN RSA PRIVATE KEY-----\n+      MIIEowIBAAKCAQEAfake0123\n'
    + '+      -----END RSA PRIVATE KEY-----\n+    NEXT: 1';
  assert.equal(redactOutbound(yml + body), `${yml}+  env:\n+    ${REDACTION_MARK}\n+      ${REDACTION_MARK}\n+    NEXT: 1`);
  // CRLF: each line keeps its own `\r\n`
  const crlf = '  env:\r\n    PRIVATE_KEY: |\r\n      -----BEGIN RSA PRIVATE KEY-----\r\n      MIIEowIBAAKCAQEAfake0123\r\n'
    + '    NEXT: 1\r\n';
  assert.equal(redactOutbound(yml + crlf),
    `${yml}  env:\r\n    ${REDACTION_MARK}\r\n      ${REDACTION_MARK}\r\n    NEXT: 1\r\n`);
  // a lower-case credential name is still a credential in a config file
  const lower = '+  env:\n+    private_key: |\n+      MIIEowIBAAKCAQEAfake0123\n+    next: 1';
  assert.ok(!redactOutbound(yml + lower).includes('MIIEowIBAAKCAQEAfake0123'));
  const script = '  steps:\n    - run: |\n        echo "$GITHUB_TOKEN" | gh auth login --with-token\n        gh pr list\n';
  assert.equal(redactOutbound(yml + script), yml + script);
});

test('redactOutbound: a credential on a removed diff line or in a --flag goes, as on an added line', () => {
  for (const [path, body, values] of [
    ['config/app.yml', '-password: hunter2\n+password: ${DB_PASSWORD}\n', ['hunter2']],
    ['config/app.ini', '-aws_secret_access_key = AKIAfake0123\n-DB_PASS=pw-literal\n', ['AKIAfake0123', 'pw-literal']],
    ['deploy.sh', '+  mysql --password=hunter2 --token=tok0123 -u root\n', ['hunter2', 'tok0123']],
    ['.github/workflows/ci.yml', '+    - run: mysql --password=hunter2 --token=tok0123\n', ['hunter2', 'tok0123']],
  ]) {
    const out = redactOutbound(header(path) + body);
    for (const value of values) assert.equal(out.includes(value), false, `${path}: ${value} survived: ${out}`);
  }
});

test('redactOutbound: a --flag credential goes whole, and an empty one takes no other argument', () => {
  const sh = header('deploy.sh');
  const comma = redactOutbound(`${sh}+tool --password=sample,private-tail -u root\n`);
  for (const value of ['sample', 'private-tail']) assert.equal(comma.includes(value), false, `${value} survived: ${comma}`);
  assert.ok(comma.endsWith(' -u root\n'), comma);
  const empty = `${sh}+tool --token= --no-verify\n`;
  assert.equal(redactOutbound(empty), `${sh}+tool --${REDACTION_MARK} --no-verify\n`);
  assert.equal(redactCredentials('tool --api-key=a,b --monkey=1'), `tool --${REDACTION_MARK} --monkey=1`);
});

test('redactOutbound: a name joined to a word by its hyphen still starts at the word, so look-alikes cross unchanged', () => {
  const lookAlike = '+monkey=1 git --no-verify\n';
  // the .sh path takes the wide rules a config part runs, and redactCredentials is the rules themselves
  assert.equal(redactOutbound(header('deploy.sh') + lookAlike), header('deploy.sh') + lookAlike);
  assert.equal(redactCredentials('monkey=1 git --no-verify'), 'monkey=1 git --no-verify');
});

test("redactOutbound: npm's underscored .npmrc credentials go", () => {
  const body = '+//registry.npmjs.org/:_authToken=npm_fake0123\n+_password=cGFzc3dvcmQ=\n+_auth=dXNlcjpwYXNz\n+registry=https://registry.npmjs.org/\n';
  const out = redactOutbound(header('.npmrc') + body);
  for (const value of ['npm_fake0123', 'cGFzc3dvcmQ=', 'dXNlcjpwYXNz']) assert.equal(out.includes(value), false, `${value} survived: ${out}`);
  assert.ok(out.includes('registry=https://registry.npmjs.org/'), out);
});

test('redactOutbound: a YAML block under a dotted, hyphenated, camelCase or quoted credential key loses the block', () => {
  const yml = header('k8s/secret.yml');
  for (const key of ['tls.key', 'private-key', 'privateKey', '"private_key"', "'clientSecret'"]) {
    const out = redactOutbound(`${yml}+stringData:\n+  ${key}: |\n+    MIIEowIBAAKCAQEAfake0123\n+  next: 1`);
    assert.equal(out.includes('MIIEowIBAAKCAQEAfake0123'), false, `${key}: the block survived: ${out}`);
    assert.ok(out.endsWith('\n+  next: 1'), `${key}: ${out}`);
  }
  // an indentation indicator, an anchor or a tag on the header is still a block header
  for (const head of ['private-key: |2', 'tls.key: &pem |', 'privateKey: !!binary |', '"private_key": >-2', 'clientSecret: |+']) {
    const out = redactOutbound(`${yml}+stringData:\n+  ${head}\n+    MIIEowIBAAKCAQEAfake0123\n+  next: 1`);
    assert.equal(out.includes('MIIEowIBAAKCAQEAfake0123'), false, `${head}: the block survived: ${out}`);
    assert.ok(out.endsWith('\n+  next: 1'), `${head}: ${out}`);
  }
  // a block under a name that is no credential crosses as written, with and without diff markers
  for (const plain of ['  monkey: |\n    banana\n  run: |\n    gh pr list\n', '+  monkey: |\n+    banana\n+  run: |\n+    gh pr list\n']) {
    assert.equal(redactOutbound(yml + plain), yml + plain);
  }
});

// Round 3: the fence picks its rules by the file's path. Config files get the wide rules, source files the narrow ones.
test('redactOutbound: every risk-review input under the path its spelling belongs to loses each literal', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAfake0123\n-----END RSA PRIVATE KEY-----';
  for (const [path, body, values] of [
    ['.env', 'DATABASE_URL=postgres://admin:Pa(ss)w0rd@db.internal:5432/app\nREDIS=redis://:p4ss(w0rd)@cache:6379\n',
      ['Pa(ss)w0rd', 'p4ss(w0rd)']],
    ['src/client.mjs', 'headers: { Authorization: `Bearer sk-live-0123456789abcdef` },', ['sk-live-0123456789abcdef']],
    ['deploy.sh', "export DB_PASSWORD='$9xK!q2zz'\ngit clone https://$GITHUB_ACTOR:ghp_literal123456@github.com/o/r.git\n",
      ['$9xK!q2zz', 'ghp_literal123456']],
    ['src/client.mjs', "+const header = 'GITHUB_TOKEN=' + token;\n+const body = { 'api_key': 'sk-live-0123456789abcdef' };",
      ['sk-live-0123456789abcdef']],
    ['deploy.sh', 'git clone https://${GITHUB_ACTOR}:ghp_literal123456@github.com/o/r.git\n', ['ghp_literal123456']],
    ['.github/workflows/ci.yml', '        run: git push https://${{ github.actor }}:ghp_literal@github.com\n', ['ghp_literal']],
    ['.env', `PRIVATE_KEY="\n${pem}\n"\nNEXT=1`, ['MIIEowIBAAKCAQEAfake0123']],
    ['deploy.sh', `export PRIVATE_KEY='\n${pem}\n'\nNEXT=1`, ['MIIEowIBAAKCAQEAfake0123']],
    ['.env', `PRIVATE_KEY="${pem}" # deploy key\nNEXT=1`, ['MIIEowIBAAKCAQEAfake0123']],
    ['deploy.sh', `PRIVATE_KEY="${pem}" ./deploy.sh\nNEXT=1`, ['MIIEowIBAAKCAQEAfake0123']],
    ['deploy.sh', `export PRIVATE_KEY="${pem}";\nNEXT=1`, ['MIIEowIBAAKCAQEAfake0123']],
    ['.env', 'DB_PASSWORD=" hunter2-literal"\nNEXT=1', ['hunter2-literal']],
    ['docker-compose.yml', '  environment:\n    POSTGRES_PASSWORD: example\n    MYSQL_ROOT_PASSWORD: supersecretpassword\n'
      + '    JWT_SECRET: myJwtSecretForProduction\n    API_TOKEN: correct.horse.battery.staple\n',
    ['example', 'supersecretpassword', 'myJwtSecretForProduction', 'correct.horse.battery.staple']],
    ['docker-compose.yml', '  environment:\n    POSTGRES_PASSWORD: $$ecretP4ss\n', ['ecretP4ss']],
  ]) {
    const out = redactOutbound(header(path) + body);
    for (const value of values) assert.equal(out.includes(value), false, `${path}: ${value} survived: ${out}`);
    assert.ok(out.includes(REDACTION_MARK), `${path}: nothing was redacted in ${out}`);
    // a line nobody quoted across stays a line of its own
    if (body.includes('NEXT=1')) assert.ok(out.endsWith('\nNEXT=1'), `${path}: the next line was joined: ${out}`);
  }
});

test('redactOutbound: on a config path, whatever the wide or the narrow rules take goes', () => {
  for (const path of ['notify.sh', '.github/workflows/ci.yml']) {
    for (const [body, expected] of [
      // the wide rules pair the quote closing the echo with the next line's opening one; the narrow fence takes the value
      ["+  echo 'SLACK_TOKEN='\n+  SLACK_TOKEN='xoxb-literal-0123'", `+  echo ${REDACTION_MARK}`],
      // run in turn, one set's mark shifts the quotes the other pairs and a value crosses; run on the original, none does
      ["echo 'SLACK_TOKEN='\nA_TOKEN='abc'\npassword='hunter2'", `echo ${REDACTION_MARK}\n${REDACTION_MARK}`],
    ]) {
      assert.equal(redactOutbound(header(path) + body), header(path) + expected, `${path}: ${body}`);
    }
  }
});

test('redactOutbound: under a source path, code reading like a credential pair crosses as written', () => {
  for (const [path, body] of [
    ['src/env.mjs', 'const env = {\n  GITHUB_TOKEN: getToken()\n}'],
    ['src/env.mjs', "{\n  GITHUB_TOKEN: core.getInput('token')\n}"],
    ['src/env.mjs', "{\n  GITHUB_TOKEN: process.env['GITHUB_TOKEN']\n}"],
    ['src/env.ts', '{\n  GITHUB_TOKEN: process.env.GITHUB_TOKEN!\n}'],
    ['src/keys.ts', 'interface Keys {\n  PRIVATE_KEY: Uint8Array\n}'],
    ['app/settings.py', 'class Settings(BaseSettings):\n    OPENAI_API_KEY: str\n    GITHUB_TOKEN: Optional[str]'],
    ['src/token.mjs', 'const token = getToken();'],
  ]) {
    assert.equal(redactOutbound(header(path) + body), header(path) + body);
  }
});

test('cost: redactOutbound on a 480,000-character input stays linear', () => {
  // same loose bound as the #167 cost arm: it fails on a quadratic walk, not a slow machine
  for (const [name, body] of Object.entries({
    'one long upper-case run, an env name with no end': 'A'.repeat(480000) + '=',
    'alternating letters and digits, a scheme, and no userinfo': '1a'.repeat(240000) + ':///@',
    'a quote every forty characters and an api key name': ('"' + 'x'.repeat(39)).repeat(12000) + 'apikey',
  })) {
    const started = Date.now();
    const out = redactOutbound(body);
    const ms = Date.now() - started;
    assert.ok(ms < 2000, `${name}: took ${ms}ms on ${body.length} characters`);
    assert.equal(out, body, `${name}: nothing here is a credential`);
  }
  // a config path runs both rule sets and unions their marks, so a mark on every line is the case to time
  for (const [name, body] of Object.entries({
    'one long upper-case run under .env': 'A'.repeat(480000) + '=',
    'a credential on every line under .env': 'X_TOKEN=abc\n'.repeat(40000),
    'a PEM block under a credential name under .env': 'PRIVATE_KEY: |\n' + '  MIIEowIBAAKCAQEAfake0123\n'.repeat(18000),
  })) {
    const started = Date.now();
    redactOutbound(header('.env') + body);
    const ms = Date.now() - started;
    assert.ok(ms < 2000, `${name}: took ${ms}ms on ${body.length} characters`);
  }
});
