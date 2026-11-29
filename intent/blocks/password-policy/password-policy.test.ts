import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { COMMON_SEED, estimate, rangeQuery, matchRange, History, baseOf, evaluate, mustChange, describePolicy, DEFAULT_POLICY, type Hasher } from './index.ts';

test('SHA-1 range split matches the published HIBP example for "password"', () => {
  // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
  const p = rangeQuery('password');
  assert.equal(p.prefix, '5BAA6');
  assert.equal(p.suffix, '1E4C9B93F3F0682250B6CF8331B7EE68FD8');
  assert.equal(p.prefix.length + p.suffix.length, 40);
});

test('matchRange finds the suffix, ignores padding rows and case, and misses otherwise', () => {
  const p = rangeQuery('password');
  const body = `0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${p.suffix.toLowerCase()}:9545824\r\n00D4F6E8FA6EECAD2A3AA415EEC418D38EC:0\r\n`;
  assert.equal(matchRange(p, body), 9545824);
  assert.equal(matchRange(p, '0018A45C4D1DEF81644B54AB7F969B88D65:1\n'), 0);
  assert.equal(matchRange(p, ''), 0);
  assert.equal(matchRange({ prefix: 'AAAAA', suffix: p.suffix }, `${p.suffix}:0`), 0);
  assert.throws(() => matchRange(p, 'x'.repeat(2 * 1024 * 1024 + 1)), RangeError);
});

test('the request never carries more than five hash characters', () => {
  const p = rangeQuery('correct horse battery staple');
  const full = createHash('sha1').update('correct horse battery staple').digest('hex').toUpperCase();
  assert.equal(p.prefix, full.slice(0, 5));
  assert.equal(p.prefix.length, 5);
});

test('common passwords score 0 with a warning', () => {
  const e = estimate('password');
  assert.equal(e.score, 0);
  assert.match(e.warning!, /most commonly used/);
  assert.equal(e.matches[0]!.kind, 'common');
});

test('l33t and capitalisation do not rescue a common word', () => {
  assert.ok(estimate('P@ssw0rd').score <= 1);
  assert.ok(estimate('Password1').score <= 1);
  assert.match(estimate('Dragon!').warning ?? '', /common/);
});

test('keyboard walks, sequences, repeats and dates are found', () => {
  assert.equal(estimate('qwertyui').matches[0]!.kind, 'keyboard');
  assert.equal(estimate('abcdefgh').matches[0]!.kind, 'sequence');
  assert.equal(estimate('aaaaaaaa').matches[0]!.kind, 'repeat');
  assert.equal(estimate('ababababab').matches[0]!.kind, 'repeat');
  assert.equal(estimate('19800101').matches[0]!.kind, 'date');
  for (const pw of ['qwertyui', 'abcdefgh', 'aaaaaaaa', '19800101']) assert.ok(estimate(pw).score <= 1, pw);
});

test('length wins: a long passphrase scores high, a short random one low', () => {
  assert.equal(estimate('lantern-orbit-velvet-quarry-ember').score, 4);
  assert.ok(estimate('xK9#m').log10 < estimate('zq7!Rt3$vN8').log10);
  assert.ok(estimate('zq7!Rt3$vN8').score >= 3);
});

test('context words are guessed first', () => {
  const plain = estimate('maria2024x', {});
  const ctx = estimate('maria2024x', { context: ['maria'] });
  assert.ok(ctx.guesses < plain.guesses);
  assert.ok(ctx.matches.some((m) => m.kind === 'context'));
  assert.match(ctx.warning ?? '', /information about you/);
});

test('empty and unicode input are handled', () => {
  assert.equal(estimate('').score, 0);
  assert.match(estimate('').warning!, /empty/);
  assert.ok(estimate('пароль-со-словами-длинный').score >= 3);
  assert.equal(estimate('ｐａｓｓｗｏｒｄ').score, 0, 'fullwidth letters fold to password');
});

test('guesses never decrease when characters are appended', () => {
  let prev = 0;
  for (const pw of ['t', 'tr', 'tr0', 'tr0u', 'tr0ub', 'tr0ub4', 'tr0ub4d', 'tr0ub4dor&3']) {
    const g = estimate(pw).guesses;
    assert.ok(g >= prev * 0.5, `${pw}: ${g} vs ${prev}`);
    prev = g;
  }
  assert.ok(estimate('correct horse battery staple').log10 > estimate('Tr0ub4dor&3').log10);
});

test('evaluate: length, breach, score, control characters, no echo of the password', () => {
  const pw = 'hunter2hunter2';
  const v = evaluate('short');
  assert.equal(v.ok, false);
  assert.match(v.problems[0]!, /at least 12/);
  const ok = evaluate('lantern-orbit-velvet-quarry', { breachCount: 0 });
  assert.equal(ok.ok, true);
  const breached = evaluate('lantern-orbit-velvet-quarry', { breachCount: 42 });
  assert.equal(breached.ok, false);
  assert.match(breached.problems.join(' '), /data breach/);
  assert.ok(!evaluate(pw).problems.join(' ').includes(pw));
  assert.match(evaluate('a\u0000b-long-enough-xyz').problems.join(' '), /control/);
  assert.match(evaluate('x'.repeat(200)).problems.join(' '), /at most 128/);
  assert.equal(evaluate('Kj7!vQ2#pL9@wZ', { policy: { ...DEFAULT_POLICY, requireClasses: 4 }, breachCount: 0 }).ok, true);
  assert.match(evaluate('lanternorbitvelvetquarry', { policy: { ...DEFAULT_POLICY, requireClasses: 3 } }).problems.join(' '), /3 kinds/);
});

test('evaluate: context blocks a name inside an otherwise long password', () => {
  const v = evaluate('maria-maria-maria-x9', { context: ['maria'] });
  assert.equal(v.ok, false);
});

test('mustChange: never on a schedule by default, but on compromise or a set age', () => {
  const day = 86_400_000;
  assert.equal(mustChange(DEFAULT_POLICY, 0, 1000 * day), false);
  assert.equal(mustChange(DEFAULT_POLICY, 0, 1, true), true);
  assert.equal(mustChange({ ...DEFAULT_POLICY, maxAgeDays: 90 }, 0, 91 * day), true);
  assert.equal(mustChange({ ...DEFAULT_POLICY, maxAgeDays: 90 }, 0, 89 * day), false);
});

// a test hasher: the hash is salted but trivially reversible-free for the purpose of the test
const hasher: Hasher = {
  async hash(pw) {
    const salt = Math.random().toString(36).slice(2);
    return `${salt}$${createHash('sha256').update(salt + pw).digest('hex')}`;
  },
  async verify(pw, h) {
    const [salt, d] = h.split('$');
    return createHash('sha256').update(salt + pw).digest('hex') === d;
  },
};

test('History refuses reuse and near-reuse, and keeps only the newest N', async () => {
  const hist = new History(hasher, 3);
  let e = await hist.record([], 'Winter2024!', 1);
  assert.equal(await hist.check(e, 'Winter2024!'), 'reused');
  assert.equal(await hist.check(e, 'Winter2025!'), 'near');
  assert.equal(await hist.check(e, 'lantern-orbit-velvet'), 'ok');
  for (const [i, p] of ['aaaa-one-1', 'bbbb-two-2', 'cccc-three-3'].entries()) e = await hist.record(e, p, 2 + i);
  assert.equal(e.length, 3);
  assert.equal(await hist.check(e, 'Winter2024!'), 'ok', 'fell out of the window');
  assert.equal(e[0]!.pw.at, 4);
});

test('baseOf strips trailing counters and symbols but not the middle', () => {
  assert.equal(baseOf('Winter2024!'), 'winter');
  assert.equal(baseOf('my-2nd-pass99'), 'my-2nd-pass');
});

test('describePolicy follows the policy', () => {
  const d = describePolicy();
  assert.match(d[0]!, /At least 12 characters; up to 128/);
  assert.ok(d.some((l) => /last 5 passwords/.test(l)));
  assert.ok(d.some((l) => /not be asked to change it on a schedule/.test(l)));
  const d2 = describePolicy({ ...DEFAULT_POLICY, maxAgeDays: 90, historySize: 0, blockBreached: false, requireClasses: 3 });
  assert.ok(d2.some((l) => /every 90 days/.test(l)));
  assert.ok(!d2.some((l) => /last/.test(l)));
  assert.ok(!d2.some((l) => /breach/.test(l)));
  assert.ok(d2.some((l) => /3 kinds/.test(l)));
});

// ---------------------------------------------------------------- NIST SP 800-63B hardening: failing-first tests

test('NIST 5.1.1.2: a password is judged after NFKC normalisation, so composed and decomposed forms are one password', async () => {
  const composed = 'caf\u00e9-orbit-velvet-quarry';
  const decomposed = 'cafe\u0301-orbit-velvet-quarry';
  assert.notEqual(composed, decomposed);
  assert.deepEqual(rangeQuery(composed), rangeQuery(decomposed));
  assert.equal(evaluate(composed).estimate.guesses, evaluate(decomposed).estimate.guesses);
  const hist = new History(hasher, 3);
  const e = await hist.record([], composed, 1);
  assert.equal(await hist.check(e, decomposed), 'reused', 'reuse is not hidden by a different Unicode form');
  const e2 = await hist.record([], decomposed, 1);
  assert.equal(await hist.check(e2, composed), 'reused');
  assert.equal(await hist.check(e2, 'cafe\u0301-orbit-velvet-quarry2'), 'near');
  // compatibility forms fold too: fullwidth digits and a ligature
  assert.equal(await hist.check(await hist.record([], 'office-orbit-velvet-1', 1), 'o\ufb03ce-orbit-velvet-\uff11'), 'reused');
});

test('context and common-word lists are folded the same way as the password', () => {
  const v = evaluate('maria-maria-maria-x9', { context: ['\uff2d\uff21\uff32\uff29\uff21'] });
  assert.equal(v.ok, false);
  assert.ok(estimate('maria2024x', { context: ['\uff2d\uff21\uff32\uff29\uff21'] }).matches.some((m) => m.kind === 'context'));
  assert.equal(estimate('Zebrafish', { common: ['\uff3aebrafish'] }).matches[0]!.kind, 'common');
});

test('text that is not well-formed Unicode is refused, not silently repaired', () => {
  for (const bad of ['lantern-orbit-velvet-\ud800', '\udc00lantern-orbit-velvet-x', 'lantern\udbff-orbit-velvet', 'lantern-orbit\ud800\ud800-velvet']) {
    const v = evaluate(bad);
    assert.equal(v.ok, false, JSON.stringify(bad));
    assert.match(v.problems.join(' '), /not valid text/);
  }
  assert.equal(evaluate('lantern-orbit-velvet-\u{1f600}-quarry', { breachCount: 0 }).ok, true, 'a real surrogate pair is fine');
  assert.equal(evaluate('lantern-orbit-velvet-quarry').problems.join(' ').includes('not valid text'), false);
});

test('control characters include DEL and the C1 range, but spaces and any language stay fine', () => {
  for (const c of ['\u0000', '\u0007', '\u001f', '\u007f', '\u0080', '\u0085', '\u009f', '\n', '\t']) {
    assert.match(evaluate(`lantern-orbit${c}velvet-quarry`).problems.join(' '), /control/, JSON.stringify(c));
  }
  for (const c of [' ', '\u00a0', '\u00a1', '\u3042', '\u{1f600}']) {
    assert.doesNotMatch(evaluate(`lantern-orbit${c}velvet-quarry`).problems.join(' '), /control/, JSON.stringify(c));
  }
});

test('the length floor of 8 and the ceiling of at least 64 hold whatever the policy says', () => {
  const lax = { ...DEFAULT_POLICY, minLength: 3, minScore: 0 as const, blockBreached: false };
  assert.match(evaluate('zq7!Rt3', { policy: lax }).problems.join(' '), /at least 8 characters/);
  assert.equal(evaluate('zq7!Rt3$', { policy: lax }).ok, true);
  const tight = { ...DEFAULT_POLICY, maxLength: 10, minScore: 0 as const };
  const long64 = 'lantern-orbit-velvet-quarry-ember-harbor-willow-prism-cobalt-fjord1'.slice(0, 64);
  assert.equal(long64.length, 64);
  assert.equal(evaluate(long64, { policy: tight, breachCount: 0 }).ok, true, '64 characters are always accepted');
  assert.match(evaluate(`${long64}x`, { policy: { ...tight, maxLength: 64 } }).problems.join(' '), /at most 64/);
  assert.match(evaluate('x'.repeat(65), { policy: tight }).problems.join(' '), /at most 64/);
  assert.match(describePolicy(lax)[0]!, /At least 8 characters/);
  assert.match(describePolicy(tight)[0]!, /up to 64 are accepted/);
  assert.match(describePolicy({ ...DEFAULT_POLICY, minLength: 20, maxLength: 90 })[0]!, /At least 20 characters; up to 90/);
});

test('a malformed breach count never reads as "not breached"', () => {
  const good = 'lantern-orbit-velvet-quarry';
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, 1.5, '3' as unknown as number]) {
    const v = evaluate(good, { breachCount: bad });
    assert.equal(v.ok, false, String(bad));
    assert.match(v.problems.join(' '), /breach check/);
  }
  assert.equal(evaluate(good, { breachCount: 0 }).ok, true);
  assert.equal(evaluate(good, { breachCount: 0, policy: { ...DEFAULT_POLICY, blockBreached: false } }).ok, true);
  assert.equal(evaluate(good, { breachCount: Number.NaN, policy: { ...DEFAULT_POLICY, blockBreached: false } }).ok, true, 'ignored when the policy does not check');
});

test('matchRange fails closed on a mangled matching row and accepts a lower-case plan', () => {
  const p = rangeQuery('password');
  for (const row of [`${p.suffix}:abc`, `${p.suffix}:-4`, `${p.suffix}:1.5`, `${p.suffix}:`, `${p.suffix}: `, `${p.suffix}:1e3`]) {
    assert.throws(() => matchRange(p, row), RangeError, row);
  }
  assert.equal(matchRange(p, `${p.suffix}: 7 \r\n`), 7);
  assert.equal(matchRange({ prefix: p.prefix, suffix: p.suffix.toLowerCase() }, `${p.suffix}:12`), 12);
  assert.equal(matchRange(p, `${p.suffix}:0`), 0);
  assert.equal(matchRange(p, ` ${p.suffix}:9`), 0, 'a row with leading space is not a row');
  assert.equal(matchRange(p, `${p.suffix}x9:9`), 0);
});

test('History needs a whole, non-negative size', () => {
  for (const bad of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) assert.throws(() => new History(hasher, bad), RangeError, String(bad));
  assert.doesNotThrow(() => new History(hasher, 0));
});

test('mustChange fails closed when the dates cannot be trusted', () => {
  const p = { ...DEFAULT_POLICY, maxAgeDays: 90 };
  assert.equal(mustChange(p, Number.NaN, 1), true);
  assert.equal(mustChange(p, 0, Number.NaN), true);
  assert.equal(mustChange({ ...p, maxAgeDays: Number.NaN }, 0, 10 ** 12), true);
  assert.equal(mustChange(DEFAULT_POLICY, Number.NaN, 1), false, 'no maximum age, nothing to enforce');
  assert.equal(mustChange(p, 0, 90 * 86_400_000), false, 'exactly at the limit is not over it');
  assert.equal(mustChange(p, 0, 90 * 86_400_000 + 1), true);
});

test('an over-long password is refused without estimating all of it', () => {
  const v = evaluate('x'.repeat(1200));
  assert.equal(v.ok, false);
  assert.match(v.problems.join(' '), /at most 128/);
  assert.ok(v.estimate.matches.at(-1)!.end <= 128, 'only the first maxLength characters are estimated');
  assert.equal(baseOf('1'.repeat(30) + 'a' + '9'.repeat(30)), '1'.repeat(30) + 'a');
});

// ---------------------------------------------------------------- the estimator, pinned case by case

test('the bundled common-password seed is exactly this list, and each word is guessed at its rank', () => {
  const seed: string[] = ["password","123456","12345678","123456789","qwerty","abc123","letmein","monkey","dragon","iloveyou","admin","welcome","login","passw0rd","master","sunshine","princess","football","baseball","shadow","superman","michael","trustno1","starwars","whatever","freedom","qazwsx","1q2w3e4r","zaq12wsx","hello","charlie","donald","mustang","access","flower","hottie","loveme","batman","ashley","jordan","summer","winter","secret","computer","internet","google","changeme","default","test","guest","root","p@ssw0rd","qwertyuiop","asdfghjkl","zxcvbnm","pass","love","angel","cookie","chocolate","orange","soccer","hockey","killer","pepper","tigger","cheese","banana","london","spring","autumn","purple","silver","golden","merlin","matrix","ranger","harley","thomas","robert","daniel","jessica","hunter","buster","soccer1","welcome1","password1","password123","iloveyou1","letmein1"];
  assert.deepEqual([...COMMON_SEED], seed);
  // these three are cheaper another way: leet-folded to "password", or "password" plus one character
  const other: Record<string, string> = { passw0rd: 'com:passw0rd:0:8:2', 'p@ssw0rd': 'com:p@ssw0rd:0:8:2', password1: 'com:password:0:8:1 bru:1:8:9:36' };
  seed.forEach((w, i) => {
    const m = estimate(w).matches.map((x) => `${x.kind.slice(0, 3)}:${x.token}:${x.start}:${x.end}:${x.guesses}`).join(' ');
    assert.equal(m, other[w] ?? `com:${w}:0:${w.length}:${i + 1}`, w);
  });
  assert.equal(estimate('Zebrafish', { common: ['zebrafish', 'x'] }).matches[0]!.guesses, 2, 'first on a caller list, capitalised');
  assert.equal(estimate('zebrafish', { common: ['x', 'zebrafish'] }).matches[0]!.guesses, 2, 'second on a caller list');
});

// [password, guesses, score, number of suggestions, matches as kind:token:start:end:guesses, start of the warning]
const GOLDEN: [string, number, number, number, string, string][] = [
  ["abc", 156, 0, 2, "seq:abc:0:3:156", "A run of consecu"],
  ["abcd", 208, 0, 2, "seq:abcd:0:4:208", "A run of consecu"],
  ["cba", 156, 0, 2, "seq:cba:0:3:156", "A run of consecu"],
  ["zyx", 156, 0, 2, "seq:zyx:0:3:156", "A run of consecu"],
  ["246", 156, 0, 2, "seq:246:0:3:156", "A run of consecu"],
  ["2468", 208, 0, 2, "seq:2468:0:4:208", "A run of consecu"],
  ["eca", 156, 0, 2, "seq:eca:0:3:156", "A run of consecu"],
  ["135", 156, 0, 2, "seq:135:0:3:156", "A run of consecu"],
  ["1357", 208, 0, 2, "seq:1357:0:4:208", "A run of consecu"],
  ["97531", 260, 0, 2, "seq:97531:0:5:260", "A run of consecu"],
  ["12345", 260, 0, 2, "seq:12345:0:5:260", "A run of consecu"],
  ["54321", 260, 0, 2, "seq:54321:0:5:260", "A run of consecu"],
  ["abcdefg", 364, 0, 2, "seq:abcdefg:0:7:364", "A run of consecu"],
  ["aaa", 78, 0, 2, "rep:aaa:0:3:78", "Repeated charact"],
  ["aaaa", 104, 0, 2, "rep:aaaa:0:4:104", "Repeated charact"],
  ["abab", 1352, 1, 2, "rep:abab:0:4:1352", "Repeated charact"],
  ["ababab", 2028, 1, 2, "rep:ababab:0:6:2028", "Repeated charact"],
  ["abcabc", 312, 0, 2, "rep:abcabc:0:6:312", "Repeated charact"],
  ["xyzxyz", 312, 0, 2, "rep:xyzxyz:0:6:312", "Repeated charact"],
  ["aabbaabb", 913952, 1, 2, "rep:aabbaabb:0:8:913952", "Repeated charact"],
  ["qwe", 240, 0, 2, "key:qwe:0:3:240", "A row of keys on"],
  ["ewq", 240, 0, 2, "key:ewq:0:3:240", "A row of keys on"],
  ["qwerty", 5, 0, 2, "com:qwerty:0:6:5", "This is one of t"],
  ["ytrewq", 480, 0, 2, "key:ytrewq:0:6:480", "A row of keys on"],
  ["asdf", 320, 0, 2, "key:asdf:0:4:320", "A row of keys on"],
  ["fdsa", 320, 0, 2, "key:fdsa:0:4:320", "A row of keys on"],
  ["zxcv", 320, 0, 2, "key:zxcv:0:4:320", "A row of keys on"],
  ["1234567890", 80, 0, 2, "com:123456789:0:9:4 bru:0:9:10:10", "This is a common"],
  ["!@#$", 320, 0, 2, "key:!@#$:0:4:320", "A row of keys on"],
  ["09876", 400, 0, 2, "key:09876:0:5:400", "A row of keys on"],
  ["4567", 208, 0, 2, "seq:4567:0:4:208", "A run of consecu"],
  ["1999", 120, 0, 2, "dat:1999:0:4:120", "Dates are easy t"],
  ["2025", 120, 0, 2, "dat:2025:0:4:120", "Dates are easy t"],
  ["1980", 120, 0, 2, "dat:1980:0:4:120", "Dates are easy t"],
  ["2039", 120, 0, 2, "dat:2039:0:4:120", "Dates are easy t"],
  ["1899", 10000, 1, 1, "bru:1899:0:4:10000", ""],
  ["2100", 3120, 1, 2, "seq:210:0:3:156 bru:0:3:4:10", ""],
  ["31121999", 21900, 1, 2, "dat:31121999:0:8:21900", "Dates are easy t"],
  ["12311999", 21900, 1, 2, "dat:12311999:0:8:21900", "Dates are easy t"],
  ["01012000", 21900, 1, 2, "dat:01012000:0:8:21900", "Dates are easy t"],
  ["99999999", 80, 0, 2, "rep:99999999:0:8:80", "Repeated charact"],
  ["20230112", 21900, 1, 2, "dat:20230112:0:8:21900", "Dates are easy t"],
  ["20231201", 21900, 1, 2, "dat:20231201:0:8:21900", "Dates are easy t"],
  ["19991231", 1123200, 2, 3, "dat:1999:0:4:120 seq:123:4:7:156 bru:1:7:8:10", ""],
  ["311299", 21900, 1, 2, "dat:311299:0:6:21900", "Dates are easy t"],
  ["123199", 21900, 1, 2, "dat:123199:0:6:21900", "Dates are easy t"],
  ["991299", 1000000, 2, 1, "bru:991299:0:6:1000000", ""],
  ["000000", 60, 0, 2, "rep:000000:0:6:60", "Repeated charact"],
  ["1234", 208, 0, 2, "seq:1234:0:4:208", "A run of consecu"],
  ["12", 100, 0, 1, "bru:12:0:2:100", ""],
  ["ab", 676, 0, 1, "bru:ab:0:2:676", ""],
  ["a", 26, 0, 1, "bru:a:0:1:26", ""],
  ["Password", 2, 0, 2, "com:Password:0:8:2", "This is one of t"],
  ["PASSWORD", 2, 0, 2, "com:PASSWORD:0:8:2", "This is one of t"],
  ["pAssword", 4, 0, 2, "com:pAssword:0:8:4", "This is one of t"],
  ["paSSword", 4, 0, 2, "com:paSSword:0:8:4", "This is one of t"],
  ["Password!", 340, 0, 2, "com:Password:0:8:2 bru:!:8:9:85", "This is a common"],
  ["P@ssw0rd", 4, 0, 2, "com:P@ssw0rd:0:8:4", "This is one of t"],
  ["p@55w0rd", 2, 0, 2, "com:p@55w0rd:0:8:2", "This is one of t"],
  ["d0g", 46656, 1, 1, "bru:d0g:0:3:46656", ""],
  ["dr4g0n", 18, 0, 2, "com:dr4g0n:0:6:18", "This is one of t"],
  ["L0veme", 148, 0, 2, "com:L0veme:0:6:148", "This is one of t"],
  ["l0veme", 74, 0, 2, "com:l0veme:0:6:74", "This is one of t"],
  ["lOveMe", 148, 0, 2, "com:lOveMe:0:6:148", "This is one of t"],
  ["I1ove", 14136, 1, 2, "bru:I:0:1:62 com:1ove:1:5:114", "This is a common"],
  ["ilove", 2964, 1, 2, "bru:i:0:1:26 com:love:1:5:57", "This is a common"],
  ["1love", 4104, 1, 2, "bru:1:0:1:36 com:love:1:5:57", "This is a common"],
  ["maria", 10, 0, 2, "con:maria:0:5:10", "This is easy to "],
  ["Maria", 20, 0, 2, "con:Maria:0:5:20", "This is easy to "],
  ["MARIA", 20, 0, 2, "con:MARIA:0:5:20", "This is easy to "],
  ["m4ria", 20, 0, 2, "con:m4ria:0:5:20", "This is easy to "],
  ["mari4", 20, 0, 2, "con:mari4:0:5:20", "This is easy to "],
  ["Zz9$", 81450625, 2, 1, "bru:Zz9$:0:4:81450625", ""],
  ["zz", 676, 0, 1, "bru:zz:0:2:676", ""],
  ["abcdef", 312, 0, 2, "seq:abcdef:0:6:312", "A run of consecu"],
  ["abcDEF", 312, 0, 2, "seq:abcDEF:0:6:312", "A run of consecu"],
  ["abc123", 6, 0, 2, "com:abc123:0:6:6", "This is one of t"],
  ["Abc123", 12, 0, 2, "com:Abc123:0:6:12", "This is one of t"],
  ["abc123!", 828, 0, 2, "com:abc123:0:6:6 bru:!:6:7:69", "This is a common"],
  ["hello1", 2160, 1, 2, "com:hello:0:5:30 bru:1:5:6:36", "This is a common"],
  ["hello!!", 208860, 1, 2, "com:hello:0:5:30 bru:!!:5:7:3481", "This is a common"],
  ["xhelloy", 121680, 1, 2, "bru:x:0:1:26 com:hello:1:6:30 bru:y:6:7:26", "This is a common"],
  ["xxhelloyy", 82255680, 2, 2, "bru:xx:0:2:676 com:hello:2:7:30 bru:yy:7:9:676", "This is a common"],
  ["correcthorse", 95428956661682180, 4, 0, "bru:correcthorse:0:12:95428956661682180", ""],
  ["CorrectHorse1", 2.000285392686698e+23, 4, 0, "bru:CorrectHorse1:0:13:2.000285392686698e+23", ""],
  ["tr0ub4dor&3", 168787390185178430000, 4, 0, "bru:tr0ub4dor&3:0:11:168787390185178430000", ""],
  ["Tr0ub4dor&3", 5.6880009227646e+21, 4, 0, "bru:Tr0ub4dor&3:0:11:5.6880009227646e+21", ""],
  ["lantern-orbit-velvet-quarry", 6.501361488481087e+47, 4, 0, "bru:lantern-orbit-velvet-quarry:0:27:6.501361488481087e+47", ""],
  ["zq7!Rt3$vN8", 5.6880009227646e+21, 4, 0, "bru:zq7!Rt3$vN8:0:11:5.6880009227646e+21", ""],
  ["correct horse battery staple", 3.8358032782038413e+49, 4, 0, "bru:correct horse battery staple:0:28:3.8358032782038413e+49", ""],
  ["aB3$", 81450625, 2, 1, "bru:aB3$:0:4:81450625", ""],
  ["aB3$xY", 735091890625, 4, 0, "bru:aB3$xY:0:6:735091890625", ""],
  ["aB3$xY9!", 6634204312890625, 4, 0, "bru:aB3$xY9!:0:8:6634204312890625", ""],
  ["12ab", 1679616, 2, 1, "bru:12ab:0:4:1679616", ""],
  ["ab12", 1679616, 2, 1, "bru:ab12:0:4:1679616", ""],
  ["a1", 1296, 1, 1, "bru:a1:0:2:1296", ""],
  ["1a", 1296, 1, 1, "bru:1a:0:2:1296", ""],
  ["A", 26, 0, 1, "bru:A:0:1:26", ""],
  ["AA", 676, 0, 1, "bru:AA:0:2:676", ""],
  ["Aa", 2704, 1, 1, "bru:Aa:0:2:2704", ""],
  ["aA", 2704, 1, 1, "bru:aA:0:2:2704", ""],
  ["z9", 1296, 1, 1, "bru:z9:0:2:1296", ""],
  ["Z9z9", 14776336, 2, 1, "bru:Z9z9:0:4:14776336", ""],
  ["qwertyuiop123", 16536, 1, 2, "com:qwertyuiop:0:10:53 seq:123:10:13:156", "This is a common"],
  ["1qaz2wsx", 2821109907456, 4, 0, "bru:1qaz2wsx:0:8:2821109907456", ""],
  ["letmein1!", 12420, 1, 2, "com:letmein1:0:8:90 bru:!:8:9:69", "This is a common"],
  ["winter2024", 10080, 1, 3, "com:winter:0:6:42 dat:2024:6:10:120", "This is a common"],
  ["Winter2024!", 5745600, 2, 3, "com:Winter:0:6:84 dat:2024:6:10:120 bru:!:10:11:95", ""],
  ["summer99", 106272, 1, 2, "com:summer:0:6:41 bru:99:6:8:1296", "This is a common"],
  ["sunshine1", 1152, 1, 2, "com:sunshine:0:8:16 bru:1:8:9:36", "This is a common"],
  ["Sunshine!", 5440, 1, 2, "com:Sunshine:0:8:32 bru:!:8:9:85", "This is a common"],
  ["mypassword", 1352, 1, 2, "bru:my:0:2:676 com:password:2:10:1", "This is a common"],
  ["passwordpassword", 2, 0, 1, "com:password:0:8:1 com:password:8:16:1", ""],
  ["abcabcabcabc", 624, 0, 1, "rep:abcabcabcabc:0:12:624", "Repeated charact"],
  ["111111", 60, 0, 2, "rep:111111:0:6:60", "Repeated charact"],
  ["1111", 40, 0, 2, "rep:1111:0:4:40", "Repeated charact"],
  ["11111111", 80, 0, 2, "rep:11111111:0:8:80", "Repeated charact"],
  ["112233", 21900, 1, 2, "dat:112233:0:6:21900", "Dates are easy t"],
  ["123123", 312, 0, 2, "rep:123123:0:6:312", "Repeated charact"],
  ["12341234", 416, 0, 2, "rep:12341234:0:8:416", "Repeated charact"],
  ["abcdabcd", 416, 0, 2, "rep:abcdabcd:0:8:416", "Repeated charact"],
  ["xyz", 156, 0, 2, "seq:xyz:0:3:156", "A run of consecu"],
  ["XYZ", 156, 0, 2, "seq:XYZ:0:3:156", "A run of consecu"],
  ["xYz", 156, 0, 2, "seq:xYz:0:3:156", "A run of consecu"],
];

test('the estimator gives these exact answers for patterns, case, substitution, dates and brute force', () => {
  for (const [pw, guesses, score, suggestions, matches, warning] of GOLDEN) {
    const e = estimate(pw, { context: ['maria', 'acme'] });
    assert.equal(e.guesses, guesses, `${pw} guesses`);
    assert.equal(e.score, score, `${pw} score`);
    assert.equal(e.suggestions.length, suggestions, `${pw} suggestions`);
    assert.equal(e.matches.map((x) => `${x.kind.slice(0, 3)}:${x.token}:${x.start}:${x.end}:${x.guesses}`).join(' '), matches, `${pw} matches`);
    assert.equal((e.warning ?? '').slice(0, 16), warning, `${pw} warning`);
    assert.equal(e.log10, Math.log10(Math.max(guesses, 1)), `${pw} log10`);
  }
});

test('six- and eight-digit runs are dates only when day and month fit, in either order', () => {
  const kinds = (d: string) => estimate(d).matches.map((m) => m.kind).join(' ');
  for (const d of ['311200', '011200', '121300', '130100', '011300', '31011999', '01311999', '13011999', '20230112', '20231201', '19993112', '12311999']) assert.equal(kinds(d), 'date', d);
  for (const d of ['320100', '001200', '311300', '010000', '321212', '20230012', '12341299x']) assert.notEqual(kinds(d), 'date', d);
  assert.equal(estimate('311200').guesses, 21_900);
  assert.equal(estimate('1999').guesses, 120);
  assert.equal(estimate('2039').guesses, 120);
  assert.notEqual(estimate('1899').matches[0]!.kind, 'date');
  assert.notEqual(estimate('2100').matches[0]!.kind, 'date');
  assert.notEqual(estimate('12345').matches[0]!.kind, 'date', 'five digits are not a date');
});

test('warnings and suggestions say the right thing for what was found', () => {
  const W = {
    seq: 'A run of consecutive characters is easy to guess.',
    common: 'This is one of the most commonly used passwords.',
    small: 'This is a common password with a small change, which attackers try first.',
    rep: 'Repeated characters are easy to guess.',
    key: 'A row of keys on the keyboard is easy to guess.',
    date: 'Dates are easy to guess.',
    ctx: 'This is easy to guess from information about you or this service.',
    part: 'Part of this is easy to guess from information about you or this service.',
  };
  const S = {
    longer: 'Use a longer password: several unrelated words make a good passphrase.',
    common: 'Avoid common passwords and common words with a number or symbol added.',
    pattern: 'Avoid patterns such as keyboard rows, runs and repeats.',
    date: 'Avoid dates and years.',
    ctx: 'Do not use your name, email or the name of this service.',
  };
  const e = (pw: string, context: string[] = ['maria']) => estimate(pw, { context });
  assert.equal(e('abc').warning, W.seq);
  assert.deepEqual(e('abc').suggestions, [S.longer, S.pattern]);
  assert.equal(e('password').warning, W.common);
  assert.deepEqual(e('password').suggestions, [S.longer, S.common]);
  assert.equal(e('qwertyui').warning, W.key);
  assert.equal(e('aaaaaaaaaaaaaa').warning, W.rep);
  assert.deepEqual(e('aaaaaaaaaaaaaa').suggestions, [S.pattern]);
  assert.equal(e('31011999').warning, W.date);
  assert.equal(e('maria').warning, W.ctx);
  assert.deepEqual(e('maria').suggestions, [S.longer, S.ctx]);
  assert.equal(e('xxmariaxx').warning, W.part);
  assert.deepEqual(e('xxmariaxx').suggestions, [S.longer, S.ctx]);
  assert.deepEqual(e('Maria1999').suggestions, [S.longer, S.date, S.ctx]);
  // a common word with a small change: the common part covers all but four characters or fewer
  assert.equal(e('hello9Q!x').warning, W.small, '5 of 9');
  assert.equal(e('hello9Q!xy').warning, undefined, '5 of 10');
  assert.equal(e('Hello9Q!x').warning, W.small);
  assert.deepEqual(e('qwertyuiop12').suggestions, [S.common], 'twelve characters need no length advice');
  assert.deepEqual(e('qwertyuiop1').suggestions, [S.longer, S.common], 'eleven do');
  assert.deepEqual(e('hello9Q!x').suggestions, [], 'a score of 3 needs no advice');
  assert.deepEqual(e('hello9Q!xy').suggestions, []);
  // the word must be at least three characters, and only context words that long count
  assert.equal(e('bob', ['bob']).matches[0]!.kind, 'context');
  assert.equal(e('abx', ['ab']).matches[0]!.kind, 'brute');
  assert.equal(e('BOB', ['Bob']).matches[0]!.kind, 'context');
  assert.equal(estimate('').warning, 'The password is empty.');
  assert.equal(estimate('').guesses, 1);
  assert.deepEqual(estimate('').matches, []);
  assert.equal(estimate('a').guesses, 26);
});

test('context words fold leet substitutions, count 10 guesses, and rank before brute force', () => {
  const g = (pw: string, ctx: string[]) => estimate(pw, { context: ctx }).guesses;
  assert.equal(g('maria', ['maria']), 10);
  assert.equal(g('Maria', ['maria']), 20, 'capitalised: x2');
  assert.equal(g('mArIa', ['maria']), 40, 'mixed case: x4');
  assert.equal(g('m4ria', ['maria']), 20, 'substitution: x2');
  assert.equal(g('M4ria', ['maria']), 40);
  assert.equal(g('MARIA', ['maria']), 20);
  assert.equal(g('xmariax', ['maria']) > g('maria', ['maria']), true);
  assert.equal(estimate('1ove', { common: ['iove'] }).matches[0]!.kind, 'common', 'a 1 may stand for i as well as l');
  assert.equal(estimate('1ove', { common: ['love'] }).matches[0]!.kind, 'common');
  assert.equal(estimate('l0ve', { common: [] }).matches[0]!.kind, 'brute', 'an empty common list means no common words');
});

test('estimator bounds: score thresholds at 10^3, 10^6, 10^8 and 10^10 guesses', () => {
  // lower-case brute force costs 26^n guesses
  assert.equal(estimate('xk').score, 0);
  assert.equal(estimate('xkq').guesses, 17_576);
  assert.equal(estimate('xkq').score, 1);
  assert.equal(estimate('xkqw').score, 1);
  assert.equal(estimate('xkqwj').score, 2, '11.9 million');
  assert.equal(estimate('xkqwjm').score, 3, '309 million');
  assert.equal(estimate('xkqwjmv').score, 3, '8 billion');
  assert.equal(estimate('xkqwjmvb').score, 4, '208 billion');
  assert.equal(estimate('xk9').score, 1);
});

test('evaluate: each rule on its own, with exact messages', () => {
  const lax = { ...DEFAULT_POLICY, minScore: 0 as const, blockBreached: false, blockContext: false };
  assert.deepEqual(evaluate('lantern-orbit-velvet-quarry', { breachCount: 0 }).problems, []);
  assert.deepEqual(evaluate('abcdefghijkl', { policy: lax }).problems, []);
  assert.deepEqual(evaluate('short', { policy: lax }).problems, ['Use at least 12 characters.']);
  assert.deepEqual(evaluate('x'.repeat(11), { policy: lax }).problems, ['Use at least 12 characters.']);
  assert.deepEqual(evaluate('lantern-orbit-velvet-quarry-ember-harbor-willow-prism-cobalt-fjord-azure-brook-cedar-dune-eagle-flint-grove-haven-iris-jade-knoll-lily', { policy: lax }).problems, ['Use at most 128 characters.']);
  assert.deepEqual(evaluate('a'.repeat(128), { policy: lax }).problems, []);
  assert.deepEqual(evaluate('a'.repeat(129), { policy: lax }).problems, ['Use at most 128 characters.']);
  assert.deepEqual(evaluate('lantern-orbit\u0001velvet-quarry', { policy: lax }).problems, ['Remove control characters.']);
  assert.deepEqual(evaluate('password', { policy: { ...lax, minLength: 8 } }).problems, []);
  assert.deepEqual(evaluate('password', { policy: { ...lax, minLength: 8, minScore: 1 } }).problems, ['This is one of the most commonly used passwords.']);
  assert.deepEqual(evaluate('pa55word-xx', { policy: { ...lax, minLength: 8, minScore: 4 } }).problems, ['This is a common password with a small change, which attackers try first.']);
  assert.deepEqual(evaluate('xkqwjmvb', { policy: { ...lax, minLength: 8, minScore: 4 } }).problems, []);
  assert.deepEqual(evaluate('xkqwjmvb', { policy: { ...lax, minLength: 8, minScore: 4 } }).estimate.matches.length, 1);
  assert.deepEqual(evaluate('abcabcabcabcx', { policy: { ...lax, minScore: 3 } }).problems, ['This password is too easy to guess.']);
  assert.deepEqual(evaluate('aaaaaaaa', { policy: { ...lax, minLength: 8, minScore: 4 } }).problems, ['Repeated characters are easy to guess.']);
  // each class requirement is counted
  const cls = (n: number) => ({ ...lax, requireClasses: n });
  assert.deepEqual(evaluate('lanternorbitvelvet', { policy: cls(1) }).problems, []);
  assert.deepEqual(evaluate('lanternorbitvelvet', { policy: cls(2) }).problems, ['Use at least 2 kinds of character (lowercase, uppercase, digits, symbols).']);
  assert.deepEqual(evaluate('Lanternorbitvelvet', { policy: cls(2) }).problems, []);
  assert.deepEqual(evaluate('lanternorbitvelvet1', { policy: cls(2) }).problems, []);
  assert.deepEqual(evaluate('lanternorbitvelvet!', { policy: cls(2) }).problems, []);
  assert.deepEqual(evaluate('lanternorbit velvet', { policy: cls(2) }).problems, []);
  assert.deepEqual(evaluate('LANTERNORBITVELVET', { policy: cls(2) }).problems, ['Use at least 2 kinds of character (lowercase, uppercase, digits, symbols).']);
  assert.deepEqual(evaluate('LANTERNORBIT1VELVET', { policy: cls(3) }).problems, ['Use at least 3 kinds of character (lowercase, uppercase, digits, symbols).']);
  assert.deepEqual(evaluate('12345678901234567', { policy: cls(2) }).problems, ['Use at least 2 kinds of character (lowercase, uppercase, digits, symbols).'].concat(evaluate('12345678901234567', { policy: cls(2) }).problems.slice(1)));
  // breach
  const br = { ...lax, blockBreached: true };
  assert.deepEqual(evaluate('lantern-orbit-velvet-quarry', { policy: br, breachCount: 1 }).problems, ['This password has appeared in a data breach. Choose another.']);
  assert.deepEqual(evaluate('lantern-orbit-velvet-quarry', { policy: br, breachCount: 0 }).problems, []);
  assert.deepEqual(evaluate('lantern-orbit-velvet-quarry', { policy: { ...br, blockBreached: false }, breachCount: 9 }).problems, []);
  // context only matters when the policy blocks it, and the caller's lists reach the estimator
  const ctxPw = 'xxmariaxxqj';
  assert.equal(evaluate(ctxPw, { policy: { ...DEFAULT_POLICY, minLength: 8, blockBreached: false, blockContext: false }, context: ['maria'] }).estimate.matches.some((m) => m.kind === 'context'), false);
  assert.equal(evaluate(ctxPw, { policy: { ...DEFAULT_POLICY, minLength: 8, blockBreached: false }, context: ['maria'] }).estimate.matches.some((m) => m.kind === 'context'), true);
  assert.equal(evaluate('zebrafish-quartz', { policy: lax, common: ['zebrafish-quartz'] }).estimate.matches[0]!.kind, 'common');
  assert.equal(evaluate('zebrafish-quartz', { policy: lax }).estimate.matches[0]!.kind, 'brute');
  // several problems come in a fixed order
  assert.deepEqual(evaluate('a\u0000', { policy: { ...DEFAULT_POLICY, requireClasses: 4 }, breachCount: 3 }).problems.map((x) => x.slice(0, 12)), ['Use at least', 'Remove contr', 'This passwor', 'Use at least', 'This passwor']);
});

test('describePolicy states exactly what is enforced', () => {
  assert.deepEqual(describePolicy(), [
    'At least 12 characters; up to 128 are accepted. Spaces and any language are fine.',
    'A passphrase of several unrelated words is a good choice.',
    'It must not be easy to guess: common passwords, keyboard patterns, dates and your own details are refused.',
    'It is checked against passwords known from data breaches, without sending the password anywhere.',
    'It must differ from your last 5 passwords.',
    'You will not be asked to change it on a schedule, only if it may have been exposed.',
  ]);
  assert.deepEqual(describePolicy({ minLength: 15, maxLength: 100, minScore: 2, blockContext: false, blockBreached: false, historySize: 0, maxAgeDays: 30, requireClasses: 2 }), [
    'At least 15 characters; up to 100 are accepted. Spaces and any language are fine.',
    'A passphrase of several unrelated words is a good choice.',
    'It must use at least 2 kinds of character.',
    'You will be asked to change it every 30 days.',
  ]);
  assert.ok(describePolicy({ ...DEFAULT_POLICY, minScore: 3 }).some((l) => /must not be easy to guess/.test(l)));
  assert.ok(!describePolicy({ ...DEFAULT_POLICY, minScore: 2 }).some((l) => /must not be easy to guess/.test(l)));
});

test('History: exact reuse, near reuse by base, the window, and what is stored', async () => {
  const hist = new History(hasher, 2);
  let e = await hist.record([], 'Alpha-Orbit-9', 10);
  assert.equal(e[0]!.pw.at, 10);
  assert.equal(e[0]!.base.at, 10);
  assert.equal(await hasher.verify('alpha-orbit', e[0]!.base.hash), true, 'the base is stored as a hash of the lower-case stem');
  assert.equal(await hasher.verify('Alpha-Orbit-9', e[0]!.pw.hash), true);
  assert.equal(await hist.check(e, 'Alpha-Orbit-9'), 'reused');
  assert.equal(await hist.check(e, 'Alpha-Orbit-10'), 'near');
  assert.equal(await hist.check(e, 'alpha-orbit-'), 'near', 'the same stem with other trailing symbols');
  assert.equal(await hist.check([], 'anything-at-all-1'), 'ok');
  // bases shorter than four characters are not compared
  const short = await hist.record([], 'ab-1', 1);
  assert.equal(await hist.check(short, 'ab-2'), 'ok');
  const four = await hist.record([], 'abcd-1', 1);
  assert.equal(await hist.check(four, 'abcd-2'), 'near');
  const three = await hist.record([], 'abc1', 1);
  assert.equal(await hist.check(three, 'abc2'), 'ok');
  // window of 2
  e = await hist.record(e, 'Beta-Orbit-9', 11);
  e = await hist.record(e, 'Gamma-Orbit-9', 12);
  assert.equal(e.length, 2);
  assert.equal(await hist.check(e, 'Beta-Orbit-9'), 'reused');
  assert.equal(await hist.check(e, 'Alpha-Orbit-9'), 'ok');
  assert.equal(await hist.check(e, 'Alpha-Orbit-5'), 'ok');
  assert.equal(await hist.check(e, 'Gamma-Orbit-1'), 'near');
  // entries beyond the window are ignored even if the caller passes more
  const wide = [...e, ...(await new History(hasher, 5).record([], 'Old-Orbit-9', 1))];
  assert.equal(await hist.check(wide, 'Old-Orbit-9'), 'ok');
  assert.equal(await hist.check(wide, 'Old-Orbit-8'), 'ok');
  const none = new History(hasher, 0);
  assert.deepEqual(await none.record(e, 'x-y-z-w-1', 1), []);
  assert.equal(await none.check(e, 'Gamma-Orbit-9'), 'ok');
});

test('baseOf and rangeQuery details', () => {
  assert.equal(baseOf('Winter2024!'), 'winter');
  assert.equal(baseOf('a-b_c.d'), 'a-b_c.d');
  assert.equal(baseOf('a-b_c.d9._-'), 'a-b_c.d');
  for (const c of '0123456789!@#$%^&*._-') assert.equal(baseOf(`abc${c}`), 'abc', c);
  for (const c of '+=~`,;:?/()[]') assert.equal(baseOf(`abc${c}`), `abc${c}`, c);
  assert.equal(baseOf('12345'), '');
  assert.equal(baseOf(''), '');
  assert.equal(baseOf('ABC\uff11'), 'abc', 'folded first');
  assert.equal(rangeQuery('').prefix, 'DA39A');
  assert.equal(rangeQuery('').suffix, '3EE5E6B4B0D3255BFEF95601890AFD80709');
  assert.throws(() => matchRange({ prefix: 'AAAAA', suffix: 'abc' }, ''), /35 hex/);
  assert.throws(() => matchRange({ prefix: 'AAAAA', suffix: `${'a'.repeat(35)}0` }, ''), /35 hex/);
  assert.throws(() => matchRange({ prefix: 'AAAAA', suffix: `x${'a'.repeat(34)}` }, ''), /35 hex/);
  assert.throws(() => matchRange({ prefix: 'AAAAA', suffix: `${'a'.repeat(35)}\n` }, ''), /35 hex/);
  const ok = { prefix: 'AAAAA', suffix: 'A'.repeat(35) };
  assert.equal(matchRange(ok, ''), 0);
  assert.equal(matchRange(ok, `${'0'.repeat(35)}:5\n${'A'.repeat(35)}:8`), 8);
  assert.equal(matchRange(ok, `${'a'.repeat(35)}:123456789012345`), 123456789012345);
  assert.throws(() => matchRange(ok, `${'a'.repeat(35)}:1234567890123456`), RangeError);
  assert.equal(matchRange(ok, 'x'.repeat(2 * 1024 * 1024)), 0, 'exactly 2 MiB is read');
  assert.throws(() => matchRange(ok, 'x'.repeat(2 * 1024 * 1024 + 1)), /too large/);
  assert.throws(() => matchRange(ok, `${'a'.repeat(35)}:x`), /not a whole number/);
  assert.throws(() => rangeQuery('x') && matchRange({ prefix: '', suffix: '' }, ''), /35 hex/);
});

test('mustChange with each input', () => {
  const day = 86_400_000;
  const p = { ...DEFAULT_POLICY, maxAgeDays: 1 };
  assert.equal(mustChange(p, 0, day), false);
  assert.equal(mustChange(p, 0, day + 1), true);
  assert.equal(mustChange(p, 5 * day, 6 * day), false);
  assert.equal(mustChange({ ...p, maxAgeDays: 0 }, 5, 5), false);
  assert.equal(mustChange({ ...p, maxAgeDays: 0 }, 5, 6), true);
  assert.equal(mustChange({ ...p, maxAgeDays: -1 }, 5, 5), true);
  assert.equal(mustChange(p, 0, Number.POSITIVE_INFINITY), true);
  assert.equal(mustChange(p, Number.NEGATIVE_INFINITY, 0), true);
  assert.equal(mustChange(DEFAULT_POLICY, 0, 10 ** 15, true), true);
});

// ---------------------------------------------------------------- failing-first: the breach check fails closed

test('NIST 5.1.1.2: with the breach check on and no count supplied, the password is not accepted', () => {
  const good = 'lantern-orbit-velvet-quarry';
  const v = evaluate(good);
  assert.equal(v.ok, false, 'a forgotten range query must not read as "not breached"');
  assert.deepEqual(v.problems, ['This password has not been checked against known breaches, so it cannot be accepted yet. Try again.']);
  assert.equal(evaluate(good, { breachCount: undefined as unknown as number }).ok, false);
  assert.equal(evaluate(good, { breachCount: 0 }).ok, true);
  assert.equal(evaluate(good, { policy: { ...DEFAULT_POLICY, blockBreached: false } }).ok, true, 'a policy that does not check needs no count');
  assert.ok(!v.problems.join(' ').includes(good));
});

// ---------------------------------------------------------------- failing-first: a long, strong password must not crash the estimator

test('estimate does not throw when the brute-force cost overflows a double', () => {
  const char = (i: number) => String.fromCharCode(33 + ((i * 37 + 11) % 94));
  for (const n of [155, 157, 160, 300]) {
    const pw = Array.from({ length: n }, (_, i) => char(i + (i % 3 === 0 ? 5 : 0) + Math.floor(i / 7))).join('');
    const e = estimate(pw);
    assert.equal(e.score, 4, `length ${n}`);
    assert.ok(e.matches.length >= 1 && e.matches.every((m) => m !== undefined), `length ${n}`);
    assert.ok(e.guesses >= 1e300, `length ${n}`);
  }
  const wide = { ...DEFAULT_POLICY, maxLength: 400, minScore: 4 as const };
  const pw = Array.from({ length: 200 }, (_, i) => char(i * 7 + Math.floor(i / 5))).join('');
  assert.equal(evaluate(pw, { policy: wide, breachCount: 0 }).ok, true, 'a 200-character random password is accepted where the policy allows it');
});

// ---------------------------------------------------------------- estimator: what each rule contributes

test('every l33t substitution reads back as its letter', () => {
  for (const [sub, letter] of [['0', 'o'], ['1', 'l'], ['3', 'e'], ['4', 'a'], ['5', 's'], ['7', 't'], ['8', 'b'], ['@', 'a'], ['$', 's'], ['!', 'i'], ['+', 't'], ['(', 'c'], ['9', 'g']] as const) {
    const e = estimate(`x${sub}x`, { common: [`x${letter}x`] });
    assert.equal(e.matches[0]!.kind, 'common', `${sub} reads as ${letter}`);
    assert.equal(e.matches.length, 1, sub);
    assert.equal(e.guesses, 2, `${sub}: rank 1, substituted, so doubled`);
  }
  // the alternative reading of 1 as i, found inside a longer password rather than only when it is the whole of it
  const inner = estimate('zzzh1tzzz', { common: ['hit', 'zzz'] });
  assert.ok(inner.matches.some((m) => m.kind === 'common' && m.token === 'h1t'));
  assert.equal(inner.guesses, 48);
});

test('a word list entry that already holds the substituted character is not charged for a substitution', () => {
  assert.equal(estimate('p@ss', { common: ['p@ss'] }).guesses, 1);
  assert.equal(estimate('p@ss', { context: ['p@ss'] }).guesses, 10, 'a context word written with its own symbols costs the base price');
  assert.equal(estimate('pass', { context: ['pass'] }).guesses, 10);
  assert.equal(estimate('p@ss', { context: ['pass'] }).guesses, 20, 'and a substituted one costs double');
});

test('capitals: first letter only and all capitals cost less than a scattering of them', () => {
  const c = { common: ['dragon'] };
  assert.equal(estimate('dragon', c).guesses, 1);
  assert.equal(estimate('Dragon', c).guesses, 2);
  assert.equal(estimate('DRAGON', c).guesses, 2);
  assert.equal(estimate('dRagon', c).guesses, 4);
  assert.equal(estimate('DrAGON', c).guesses, 4, 'a capital first letter does not excuse capitals after it');
});

test('context and the default word list are used only when given or bundled', () => {
  assert.ok(!estimate('stryker was here').matches.some((m) => m.kind === 'context' || m.kind === 'common'));
  assert.ok(!estimate('abc', { context: ['ab'] }).matches.some((m) => m.kind === 'context'));
});

test('sequences: steps of one to three in either direction, and only of letters and digits', () => {
  for (const s of ['abcd', 'dcba', 'acegi', 'adgj', 'jgda', '1357', '9753', '147']) assert.equal(estimate(s).matches[0]!.kind, 'sequence', s);
  assert.equal(estimate('adgj').guesses, 208);
  // a run of ASCII that steps by one but runs through punctuation is not a sequence
  for (const s of ['/01', '89:', '`ab']) assert.ok(!estimate(s).matches.some((m) => m.kind === 'sequence'), s);
  assert.equal(estimate('/01').guesses, 43 ** 3);
  assert.equal(estimate('89:').guesses, 43 ** 3);
  assert.ok(!estimate('adgjm').matches.some((m) => m.kind === 'keyboard'));
});

test('repeats: found after other characters and priced by the unit and the count', () => {
  const a = estimate('Xabababab');
  assert.deepEqual(a.matches.map((m) => [m.kind, m.token]), [['brute', 'X'], ['repeat', 'abababab']]);
  assert.equal(a.guesses, 52 * (26 * 26 * 4) * 2);
  const b = estimate('Xkmpkmp');
  assert.deepEqual(b.matches.map((m) => [m.kind, m.token]), [['brute', 'X'], ['repeat', 'kmpkmp']]);
  assert.equal(b.guesses, 52 * (26 ** 3 * 2) * 2, 'a unit of three starting at the second character');
  assert.equal(estimate('9aaaaaa').matches[1]!.guesses, 26 * 6);
});

test('keyboard walks are priced by their length wherever they start', () => {
  const e = estimate('9wertyu');
  assert.deepEqual(e.matches.map((m) => [m.kind, m.token]), [['brute', '9'], ['keyboard', 'wertyu']]);
  assert.equal(e.guesses, 36 * (40 * 6 * 2) * 2);
});

test('dates: only whole runs of 4, 6 or 8 digits are dates', () => {
  for (const pw of ['1203987', '120398765', '12039876543', '9120398', '9120398765']) {
    for (const m of estimate(pw).matches) if (m.kind === 'date') assert.ok([4, 6, 8].includes(m.token.length), `${pw}: ${m.token}`);
  }
  assert.equal(estimate('120398765').guesses, 365 * 60 * 10 * 2);
  assert.equal(estimate('12039876').matches[0]!.kind, 'date');
  assert.equal(estimate('310784').matches[0]!.kind, 'date');
});

test('on a tie the plain brute-force reading stands, and the score steps at exact powers of ten', () => {
  const words = Array.from({ length: 17575 }, (_, i) => `w${i.toString(36).padStart(5, '0')}`);
  words.push('zqx');
  const tie = estimate('zqx', { common: words });
  assert.equal(tie.guesses, 26 ** 3);
  assert.equal(tie.matches[0]!.kind, 'brute');
  assert.equal(estimate('739').guesses, 1000);
  assert.equal(estimate('739').score, 1, '10^3 is score 1');
  assert.equal(estimate('73951846').score, 3, '10^8 is score 3');
  assert.equal(estimate('7395184620').score, 4, '10^10 is score 4');
  assert.equal(estimate('73').score, 0);
});

test('History: a negative size is refused with a message that says why', () => {
  assert.throws(() => new History(hasher, -1), /whole number, 0 or more/);
  assert.throws(() => new History(hasher, 1.5), /whole number, 0 or more/);
});

test('mustChange: a maximum age below zero cannot be met, even by a password dated in the future', () => {
  const day = 86_400_000;
  assert.equal(mustChange({ ...DEFAULT_POLICY, maxAgeDays: -5 }, 10 * day, 0), true);
  assert.equal(mustChange({ ...DEFAULT_POLICY, maxAgeDays: 0 }, 0, 0), false, 'zero is a real (if strict) limit');
});
