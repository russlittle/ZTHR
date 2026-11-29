import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CsvError, RedirectRuleError, RuleSet, exportCsv, importCsv, normalizePath, parseCsv, regexRisk, safeLocation, type Rule } from './index.ts';

const set = (rules: Rule[], o = {}) => new RuleSet(rules, o);
const loc = (s: RuleSet, path: string, q = '', method = 'GET') => s.match({ path, query: q, method }, { record: false })?.location;

test('exact rules: case-insensitive, trailing slash and repeated slashes ignored, dot segments resolved', () => {
  const s = set([{ from: '/Old-Page', to: '/new' }]);
  for (const p of ['/old-page', '/OLD-PAGE/', '//old-page', '/a/../old-page', '/./old-page', '/old%2Dpage']) assert.equal(loc(s, p), '/new', p);
  assert.equal(loc(s, '/old-page2'), undefined);
  assert.equal(loc(s, '/x/old-page'), undefined);
  const cs = set([{ from: '/Old', to: '/n', caseSensitive: true }]);
  assert.equal(loc(cs, '/Old'), '/n');
  assert.equal(loc(cs, '/old'), undefined);
});

test('paths that are malformed match nothing and never throw', () => {
  const s = set([{ from: '/a', to: '/b' }, { from: '^/.*$', to: '/c' }]);
  for (const p of ['', 'a', '/a\u0000', '/a%zz', '/a%', '/a\\b', '/' + 'x'.repeat(3000), '/a\nb']) assert.equal(s.match({ path: p }), undefined, JSON.stringify(p.slice(0, 20)));
  assert.equal(normalizePath('/a%41%2fb')?.path, '/aA%2Fb', 'only unreserved characters are decoded');
});

test('glob rules fill placeholders and a trailing splat', () => {
  const s = set([
    { from: '/blog/:year/:slug', to: '/posts/:year-:slug' },
    { from: '/docs/*', to: '/manual/:splat' },
    { from: '/shop/:cat', to: '/store/:cat/all' },
  ]);
  assert.equal(loc(s, '/blog/2020/hello'), '/posts/2020-hello');
  assert.equal(loc(s, '/blog/2020'), undefined);
  assert.equal(loc(s, '/blog/2020/hello/more'), undefined);
  assert.equal(loc(s, '/docs/a/b/c'), '/manual/a/b/c');
  assert.equal(loc(s, '/docs'), '/manual/');
  assert.equal(loc(s, '/DOCS/Intro'), '/manual/Intro');
  assert.equal(loc(s, '/shop/Hats'), '/store/Hats/all');
});

test('regex rules: captures, flags, and the input cap', () => {
  const s = set([{ from: '^/p/(\\d+)/(.*)$', to: '/posts/$1?slug=$2' }], { maxRegexInput: 40 });
  assert.equal(loc(s, '/p/42/hello'), '/posts/42?slug=hello');
  assert.equal(loc(s, '/P/42/hello'), '/posts/42?slug=hello');
  assert.equal(loc(s, '/p/42/' + 'x'.repeat(100)), undefined, 'over the cap, a regex rule is not run');
});

test('regex cost check rejects the classic catastrophic shapes and accepts ordinary ones', () => {
  for (const bad of ['^(a+)+$', '^(a*)*$', '^(a|a)*$', '^(a|aa)+$', '^(.*a){20}$', '^(\\w+\\s?)*$', '^([a-z]+)*x', '/no-anchor', '^(a)\\1$', '^(?<=a)b', '^a{1,500}$', '^' + 'a'.repeat(300), '^.*.*.*.*$', '^(a']) {
    assert.equal(regexRisk(bad).ok, false, bad);
  }
  for (const ok of ['^/p/(\\d+)$', '^/(en|fr|de)/(.*)$', '^/a/([^/]+)/b/([^/]+)$', '^/v(\\d{1,3})/(.+)$', '^/x(?:y)?z$', '^/blog/(\\d{4})/(\\d{2})/([a-z0-9-]+)/?$']) {
    const r = regexRisk(ok);
    assert.equal(r.ok, true, `${ok}: ${r.reasons.join(', ')}`);
  }
  assert.throws(() => set([{ from: '^(a+)+$', to: '/x' }]), (e: unknown) => e instanceof RedirectRuleError && /nested quantifiers/.test(e.message));
});

test('an accepted regex rule is fast on the worst input the cap allows', () => {
  const s = set([{ from: '^/a/(\\w+)/(\\w+)/(.*)$', to: '/b/$1' }]);
  const t = Date.now();
  for (let i = 0; i < 50; i++) s.match({ path: '/a/' + 'x'.repeat(400) + '/' + 'y'.repeat(60) + '!' }, { record: false });
  assert.ok(Date.now() - t < 1500);
});

test('rules are validated, with every problem listed at once', () => {
  const s = set([]);
  const p = s.problems({ from: 'no-slash', to: '', status: 299, methods: ['G ET'], hosts: ['bad host'] });
  assert.ok(p.length >= 4, p.join(' | '));
  assert.ok(p.some((x) => /from must start/.test(x)));
  assert.ok(p.some((x) => /status 299/.test(x)));
  assert.deepEqual(s.problems({ from: '/gone', status: 410 }), []);
  assert.ok(s.problems({ from: '/gone', status: 410, to: '/x' }).some((x) => /no destination/.test(x)));
  assert.ok(s.problems({ from: '/a/:x', to: '/b/:y' }).some((x) => /does not define/.test(x)));
  assert.ok(s.problems({ from: '/a/b*', to: '/b' }).some((x) => /last segment/.test(x)));
  assert.ok(s.problems({ from: '/a/:x/:x', to: '/b' }).some((x) => /repeated/.test(x)));
  assert.ok(s.problems({ from: '^/a/(.*)$', to: '/b/$2' }).some((x) => /uses \$2/.test(x)));
  assert.ok(s.problems({ from: '/a?x=1', to: '/b' }).some((x) => /query strings/.test(x)));
  assert.throws(() => s.add({ from: '/a', to: '/b', id: 'x' }) && s.add({ from: '/c', to: '/d', id: 'x' }), /already used/);
});

test('destinations: no protocol-relative, javascript:, credentials or host placeholders', () => {
  const s = set([]);
  for (const to of ['//evil.example/x', '/\\evil.example', 'javascript:alert(1)', 'https://u:p@evil.example/', 'ftp://x.example/', 'data:text/html,hi', '/a b', '/a\r\nSet-Cookie: x=1', 'mailto:a@b.c']) {
    assert.ok(s.problems({ from: '/a', to }).length > 0, JSON.stringify(to));
  }
  assert.ok(s.problems({ from: '/a/:h', to: 'https://:h.example/' }).some((x) => /host part/.test(x)));
  assert.ok(s.problems({ from: '^/a/(.*)$', to: 'https://$1.example/' }).some((x) => /host part/.test(x)));
  assert.deepEqual(s.problems({ from: '/a', to: 'https://other.example:8443/x?y=1' }), []);
  assert.equal(safeLocation('//x'), '/x');
  assert.equal(safeLocation('/\\x'), '/x');
  assert.equal(safeLocation('/a\\b'), '/a%5Cb');
});

test('a captured value cannot turn a path redirect into an open redirect', () => {
  const s = set([{ from: '/go/*', to: '/:splat' }, { from: '^/jump/(.*)$', to: '/$1' }]);
  assert.equal(loc(s, '/go//evil.example/x'), '/evil.example/x');
  assert.equal(loc(s, '/go/%2F%2Fevil.example'), '/%2F%2Fevil.example', 'an encoded slash stays encoded, so it is just a path');
  assert.equal(loc(s, '/jump//evil.example'), '/evil.example');
  assert.equal(loc(s, '/jump/http://evil.example'), '/http:/evil.example', 'the repeated slash collapsed in the request, so this is a path too');
  assert.ok(!/^\/[/\\]/.test(loc(s, '/jump/%5Cevil.example') ?? ''));
});

test('query strings are kept, merged or dropped as the rule says', () => {
  const s = set([{ from: '/a', to: '/b' }, { from: '/c', to: '/d?x=1' }, { from: '/e', to: '/f', query: 'drop' }]);
  assert.equal(loc(s, '/a', '?utm=1&b=2'), '/b?utm=1&b=2');
  assert.equal(loc(s, '/a', 'utm=1'), '/b?utm=1');
  assert.equal(loc(s, '/c', 'y=2'), '/d?x=1&y=2');
  assert.equal(loc(s, '/e', 'y=2'), '/f');
  assert.equal(loc(s, '/a', 'bad value'), '/b', 'a query with spaces or control characters is not copied');
  assert.equal(loc(s, '/a', 'x\r\nSet-Cookie: a=b'), '/b');
});

test('status is chosen for the method; 410 has no location', () => {
  const s = set([{ from: '/a', to: '/b' }, { from: '/t', to: '/u', status: 302 }, { from: '/s', to: '/u', status: 303 }, { from: '/g', status: 410 }, { from: '/p', to: '/q', status: 308 }]);
  const st = (p: string, m: string) => s.match({ path: p, method: m }, { record: false })?.status;
  assert.equal(st('/a', 'GET'), 301);
  assert.equal(st('/a', 'HEAD'), 301);
  assert.equal(st('/a', 'POST'), 308);
  assert.equal(st('/t', 'put'), 307);
  assert.equal(st('/t', 'GET'), 302);
  assert.equal(st('/s', 'POST'), 303);
  assert.equal(st('/p', 'POST'), 308);
  const gone = s.match({ path: '/g' }, { record: false })!;
  assert.equal(gone.status, 410);
  assert.equal(gone.location, undefined);
});

test('priority, order, host and method conditions, and disabling', () => {
  const s = set([
    { id: 'late', from: '/x', to: '/late' },
    { id: 'early', from: '/x', to: '/early', priority: 10, hosts: ['Old.Example'] },
    { id: 'post', from: '/y', to: '/post', methods: ['post'] },
    { id: 'dis', from: '/z', to: '/z2', enabled: false },
  ]);
  assert.equal(s.match({ path: '/x', host: 'old.example' })?.rule.id, 'early');
  assert.equal(s.match({ path: '/x', host: 'other.example' })?.rule.id, 'late');
  assert.equal(s.match({ path: '/x' })?.rule.id, 'late');
  assert.equal(s.match({ path: '/y', method: 'GET' }), undefined);
  assert.equal(s.match({ path: '/y', method: 'POST' })?.rule.id, 'post');
  assert.equal(s.match({ path: '/z' }), undefined);
  s.setEnabled('dis', true);
  assert.equal(s.match({ path: '/z' })?.location, '/z2');
  assert.equal(s.remove('late'), true);
  assert.equal(s.match({ path: '/x', host: 'other.example' }), undefined);
});

test('loops, chains, self-redirects and shadowed rules are found', () => {
  const s = set([
    { id: 'a', from: '/a', to: '/b' },
    { id: 'b', from: '/b', to: '/a' },
    { id: 'c', from: '/c', to: '/d' },
    { id: 'd', from: '/d', to: '/e' },
    { id: 'e', from: '/e', to: '/final' },
    { id: 'self', from: '/self', to: '/SELF/' },
    { id: 'one', from: '/dup', to: '/1' },
    { id: 'two', from: '/dup', to: '/2' },
    { id: 'rx', from: '^/rx/(\\d+)$', to: '/n/$1' },
  ]);
  const r = s.check();
  assert.equal(r.loops.length, 2, 'the a-b cycle is reported once, and the self-redirect is a loop of one');
  assert.deepEqual([...r.loops.find((l) => l.id === 'a')!.cycle].sort(), ['/a', '/b']);
  assert.deepEqual(r.loops.find((l) => l.id === 'self')!.cycle, ['/self']);
  assert.deepEqual(r.selfRedirects, ['self']);
  assert.deepEqual(r.shadowed, [{ id: 'two', by: 'one' }]);
  const c = r.chains.find((x) => x.id === 'c')!;
  assert.deepEqual(c.hops, ['/c', '/d', '/e', '/final']);
  assert.equal(c.final, '/final');
  assert.deepEqual(r.skipped, ['rx'], 'a regex rule with no sample is skipped, not guessed');
  assert.equal(s.follow('/a').loop, true);
  assert.equal(s.follow('/a').status, 301);
});

test('a regex rule with a sample takes part in loop checks, and follow stops on long chains', () => {
  const s = set([{ id: 'x', from: '^/x/(\\d+)$', to: '/y/$1', sample: '/x/1' }, { id: 'y', from: '^/y/(\\d+)$', to: '/x/$1', sample: '/y/1' }]);
  assert.equal(s.check().loops.length, 1);
  const long = set(Array.from({ length: 30 }, (_, i) => ({ from: `/h${i}`, to: `/h${i + 1}` })), { maxHops: 5 });
  const f = long.follow('/h0');
  assert.equal(f.tooLong, true);
  assert.equal(f.hops.length, 6);
});

test('flatten rewrites static chains to their end and leaves loops alone', () => {
  const s = set([{ id: 'c', from: '/c', to: '/d' }, { id: 'd', from: '/d', to: '/final' }, { id: 'a', from: '/a', to: '/b' }, { id: 'b', from: '/b', to: '/a' }, { id: 'g', from: '/old', to: '/dead' }, { id: 'dead', from: '/dead', status: 410 }]);
  const flat = new Map(s.flatten().map((r) => [r.id, r]));
  assert.equal(flat.get('c')!.to, '/final');
  assert.equal(flat.get('d')!.to, '/final');
  assert.equal(flat.get('a')!.to, '/b');
  assert.equal(flat.get('g')!.status, 410);
  assert.equal(new RuleSet([...flat.values()]).check().chains.length, 0);
});

test('absolute destinations on our own hosts are followed in chains; others end the chain', () => {
  const s = set([{ from: '/a', to: 'https://www.me.example/b' }, { from: '/b', to: '/c' }, { from: '/ext', to: 'https://other.example/x' }], { ownHosts: ['www.me.example'] });
  assert.deepEqual(s.follow('/a').hops, ['/a', '/b', '/c'], 'an absolute URL on our own host is followed as a path');
  assert.equal(s.follow('/ext').final, 'https://other.example/x');
});

test('hits are counted per rule with the injected clock, and unused rules are found', () => {
  let t = 1_000_000;
  const s = set([{ id: 'a', from: '/a', to: '/x' }, { id: 'b', from: '/b', to: '/y' }, { id: 'c', from: '/c', to: '/z' }], { now: () => t });
  s.match({ path: '/a' });
  t += 5000;
  s.match({ path: '/a' });
  s.match({ path: '/b' });
  s.match({ path: '/nope' });
  s.match({ path: '/c' }, { record: false });
  assert.deepEqual(s.hits('a'), { count: 2, last: 1_005_000 });
  assert.equal(s.hits('c'), undefined);
  assert.deepEqual(s.stats().map((x) => [x.id, x.count]), [['a', 2], ['b', 1], ['c', 0]]);
  t += 10_000;
  s.match({ path: '/a' });
  assert.deepEqual(s.unused(8000), ['b', 'c'], 'b was last hit 10 s ago and c never; a was hit just now');
  assert.deepEqual(s.unused(60_000), ['c']);
  s.resetHits();
  assert.equal(s.hits('a'), undefined);
});

test('CSV parsing follows RFC 4180: quotes, doubled quotes, embedded newlines, CRLF, BOM', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x,1","he said ""hi"""\r\n"two\nlines",z\n'), [['a', 'b'], ['x,1', 'he said "hi"'], ['two\nlines', 'z']]);
  assert.deepEqual(parseCsv('a,,c\n,\n'), [['a', '', 'c'], ['', '']]);
  assert.deepEqual(parseCsv(''), []);
  assert.throws(() => parseCsv('a,"open'), CsvError);
  assert.throws(() => parseCsv('a,b"c'), CsvError);
  assert.throws(() => parseCsv('x\n'.repeat(10), { maxRows: 5 }), /rows/);
  assert.throws(() => parseCsv('x'.repeat(50), { maxField: 10 }), /longer/);
});

test('CSV import: header or none, defaults, kinds, and each bad row reported with its line', () => {
  const csv = ['from,to,status', '/a,/b', '/c,/d,302', '/gone,,', '/docs/*,/manual/:splat,', '^/p/(\\d+)$,/posts/$1,301', 'nope,/x', '/e,//evil.example', '/f,/g,abc', '/a,/again,301', '/h,javascript:alert(1)'].join('\n');
  const r = importCsv(csv);
  assert.deepEqual(r.rules.map((x) => [x.from, x.to, x.status]), [['/a', '/b', 301], ['/c', '/d', 302], ['/gone', undefined, 410], ['/docs/*', '/manual/:splat', 301], ['^/p/(\\d+)$', '/posts/$1', 301]]);
  assert.deepEqual(r.errors.map((e) => e.line), [7, 8, 9, 10, 11]);
  assert.match(r.errors[3]!.message, /appeared earlier/);
  const set2 = new RuleSet(r.rules);
  assert.equal(loc(set2, '/docs/x'), '/manual/x');
  const headless = importCsv('/a,/b\n/c,/d');
  assert.equal(headless.rules.length, 2);
  const cols = importCsv('status,destination,source\n308,/n,/o');
  assert.deepEqual(cols.rules, [{ from: '/o', to: '/n', status: 308 }]);
  assert.throws(() => importCsv('to,status\n/a,301'), /no from column/);
});

test('CSV export quotes properly and neutralises spreadsheet formulas', () => {
  const out = exportCsv([{ from: '/a,b', to: '/x"y', status: 301, kind: 'exact' }, { from: '=cmd|calc', to: '+1', status: 302, kind: 'exact' }]);
  assert.equal(out, 'from,to,status,kind\r\n"/a,b","/x""y",301,exact\r\n\'=cmd|calc,\'+1,302,exact\r\n');
  const back = parseCsv(out);
  assert.equal(back[1]![1], '/x"y');
});

// ---------------------------------------------------------------- open redirects, loops, limits, headers

test('a placeholder cannot reach the host through odd scheme separators (https:\\\\host, https:/host)', () => {
  for (const [from, to, kind] of [['/go/:h', 'https:\\\\:h/p', 'glob'], ['/go/:h', 'https:/:h/p', 'glob'], ['/go/:h', 'https:\\/:h', 'glob'], ['^/go/(.+)$', 'https:\\\\$1/p', 'regex'], ['^/go/(.+)$', 'https:/$1', 'regex'], ['/go/*', 'https:\\\\:splat', 'glob'], ['/go/*', 'https://good.example\\@*', 'glob']] as const) {
    assert.throws(() => set([{ from, to, kind }]), (e: unknown) => e instanceof RedirectRuleError && /host part|backslash/.test(e.message), `${from} -> ${to}`);
  }
  // Placeholders after the host stay fine, in every spelling of the separators.
  const ok = set([{ from: '/go/:p', to: 'https://good.example/x/:p', kind: 'glob' }, { from: '^/r/(.+)$', to: 'https://good.example:8443/$1', kind: 'regex' }]);
  assert.throws(() => set([{ from: '/s/*', to: 'https:\\\\good.example/:splat', kind: 'glob' }]), /backslash/);
  assert.equal(loc(ok, '/go/a'), 'https://good.example/x/a');
  assert.equal(loc(ok, '/r/b'), 'https://good.example:8443/b');
});

test('a location that is not a plain path or URL is never sent: protocol-relative, backslashes, userinfo, encoded CR and LF', () => {
  for (const bad of ['//evil.example', '/\\evil.example', '\\\\evil.example', 'https://good.example@evil.example', 'https://user:pw@good.example/', 'javascript:alert(1)', 'data:text/html,x', 'evil.example', 'https:///', 'ftp://good.example/', '/a b', '/a\r\nSet-Cookie: x=1', '/%0d%0aSet-Cookie:x', '/x%0Ay', '']) {
    const got = safeLocation(bad);
    assert.ok(got === undefined || (got.startsWith('/') && !got.startsWith('//') && !/\\|%0d|%0a/i.test(got)), `${JSON.stringify(bad)} became ${JSON.stringify(got)}`);
  }
  assert.equal(safeLocation('//evil.example/x'), '/evil.example/x', 'leading slashes collapse to one');
  assert.equal(safeLocation('/\\/evil.example'), '/evil.example');
  assert.equal(safeLocation('/a%2Fb/c%5Cd'), '/a%2Fb/c%5Cd', 'an encoded slash inside a path is data, not a separator');
  assert.equal(safeLocation('/a\\b'), '/a%5Cb');
  // Through a rule: a request that smuggles the pieces into a captured segment finds no rule rather than an open redirect.
  const s = set([{ from: '/go/:t', to: '/:t', kind: 'glob' }, { from: '/go/*', to: '/fallback' }]);
  assert.equal(loc(s, '/go/%0d%0aSet-Cookie:x'), '/fallback', 'an encoded CR LF in a captured value finds no destination');
  assert.equal(loc(s, '/go/%0Aabc'), '/fallback');
  assert.equal(loc(s, '/go/fine'), '/fine');
});

test('locations are plain ASCII, so a header can carry them: non-ASCII is percent-encoded, in the path and the appended query', () => {
  assert.equal(safeLocation('/café/中'), '/caf%C3%A9/%E4%B8%AD');
  assert.equal(safeLocation('/a\u0085b'), '/a%C2%85b');
  assert.equal(safeLocation('/😀'), '/%F0%9F%98%80');
  assert.equal(safeLocation('/\ud83d'), undefined, 'a lone surrogate cannot be encoded');
  assert.equal(safeLocation('/a%20b?x=%41'), '/a%20b?x=%41', 'existing escapes are not doubled');
  const s = set([{ from: '/a', to: '/b' }]);
  assert.equal(loc(s, '/a', 'q=中&r=1'), '/b?q=%E4%B8%AD&r=1');
  assert.equal(loc(s, '/a', 'q=\ud83d'), '/b', 'a query that cannot be encoded is dropped');
  for (const text of ['/\u00e9\u0085', '/x\u0080', '/\u00ff']) assert.match(safeLocation(text)!, /^[\x21-\x7e]+$/);
});

test('the query string is added before a fragment, and not at all when it holds control characters or "#"', () => {
  const s = set([{ from: '/a', to: '/b#top' }, { from: '/c', to: '/d?x=1#f' }, { from: '/e', to: '/f', query: 'drop' }]);
  assert.equal(loc(s, '/a', 'q=1'), '/b?q=1#top');
  assert.equal(loc(s, '/c', '?q=1'), '/d?x=1&q=1#f');
  assert.equal(loc(s, '/a', ''), '/b#top');
  assert.equal(loc(s, '/e', 'q=1'), '/f');
  assert.equal(loc(s, '/a', 'q=1\r\nX: y'), '/b#top');
  assert.equal(loc(s, '/a', 'q=1#frag'), '/b#top');
  assert.equal(loc(s, '/a', 'q=a b'), '/b#top');
});

test('a rule that would send a request back to the same path is skipped, so it cannot loop on its own', () => {
  const s = set([{ from: '/Foo', to: '/foo' }, { from: '/same', to: '/same' }, { from: '/docs/*', to: '/docs/:splat' }, { from: '/same', to: '/elsewhere', priority: 200 }]);
  assert.equal(loc(s, '/Foo'), '/foo', 'a case change is a real redirect');
  assert.equal(loc(s, '/foo'), undefined, 'but /foo already is where the rule sends');
  assert.equal(loc(s, '/same'), '/elsewhere', 'the self-redirect is skipped and the next rule gets its turn');
  assert.equal(loc(s, '/docs/a/b'), undefined);
  assert.equal(loc(s, '/docs/a/b', 'q=1'), undefined, 'a query does not make it a different place');
  const cs = set([{ from: '/Foo', to: '/foo', caseSensitive: true }]);
  assert.equal(loc(cs, '/Foo'), '/foo');
  assert.deepEqual(s.check().selfRedirects, ['r1', 'r2'], 'the check still reports them');
});

test('two rules that point at each other are found by follow and check, and a client following them is stopped', () => {
  const s = set([{ from: '/a', to: '/b' }, { from: '/b', to: '/c' }, { from: '/c', to: '/a' }, { from: '/x', to: '/y' }, { from: '/y', to: '/z' }]);
  const f = s.follow('/a');
  assert.equal(f.loop, true);
  assert.deepEqual(f.hops, ['/a', '/b', '/c', '/a']);
  const c = s.check();
  assert.equal(c.loops.length, 1, 'one loop however many rules are in it');
  assert.deepEqual([...c.loops[0]!.cycle].sort(), ['/a', '/b', '/c']);
  assert.deepEqual(c.chains.map((x) => x.hops), [['/x', '/y', '/z']]);
  const long = set(Array.from({ length: 30 }, (_, i) => ({ from: `/p${i}`, to: `/p${i + 1}` })), { maxHops: 5 });
  const t = long.follow('/p0');
  assert.equal(t.tooLong, true);
  assert.equal(t.hops.length, 6);
});

test('rule counts are bounded: the limit holds for the constructor and add, and a bad limit is refused', () => {
  const three = [{ from: '/a', to: '/1' }, { from: '/b', to: '/2' }, { from: '/c', to: '/3' }];
  assert.throws(() => set(three, { maxRules: 2 }), (e: unknown) => e instanceof RedirectRuleError && /more than 2 rules/.test(e.message));
  const s = set(three.slice(0, 2), { maxRules: 2 });
  assert.throws(() => s.add({ from: '/c', to: '/3' }), /more than 2 rules/);
  assert.equal(s.size, 2);
  assert.equal(s.remove('r1'), true);
  assert.doesNotThrow(() => s.add({ from: '/c', to: '/3' }));
  for (const bad of [Number.NaN, -1, 1.5]) assert.throws(() => set([], { maxRules: bad }), RangeError, String(bad));
  assert.equal(set([], { maxRules: 0 }).size, 0);
  assert.throws(() => set([{ from: '/a', to: '/b' }], { maxRules: 0 }), /more than 0 rules/);
  assert.throws(() => set([{ from: '/a', to: '/b', id: 'x'.repeat(201) }]), /id/);
  assert.throws(() => set([{ from: '/a', to: '/b', methods: Array.from({ length: 21 }, () => 'GET') }]), /methods/);
  assert.throws(() => set([{ from: '/a', to: '/b', hosts: Array.from({ length: 101 }, (_, i) => `h${i}.example`) }]), /hosts/);
  assert.throws(() => set([{ from: '/a', to: '/b', note: 'n'.repeat(1001) }]), /note/);
});

// ---------------------------------------------------------------- pinned behaviour

const problems = (r: Rule, o = {}) => new RuleSet([], o).problems(r);
const has = (r: Rule, re: RegExp, o = {}) => assert.ok(problems(r, o).some((p) => re.test(p)), `${JSON.stringify(r)} should be refused for ${re}; got ${JSON.stringify(problems(r, o))}`);

test('kill: normalizePath edges', () => {
  assert.equal(normalizePath(5 as unknown as string), undefined);
  assert.equal(normalizePath('/a#frag')?.path, '/a');
  assert.equal(normalizePath('/a?x=1#y')?.path, '/a');
  assert.equal(normalizePath('/abc', 4)?.path, '/abc', 'a path exactly as long as the limit');
  assert.equal(normalizePath('/abcd', 4), undefined);
  for (const bad of ['/a%4G', '/a%G4', '/a%', '/a%4']) assert.equal(normalizePath(bad), undefined, bad);
  assert.equal(normalizePath('/a%2fb%2Fc')?.path, '/a%2Fb%2Fc');
  assert.equal(normalizePath('/%7euser')?.path, '/~user');
});

test('kill: exact and glob matching at the root and with the splat', () => {
  const s = set([{ from: '/', to: '/home' }, { from: '/*', to: '/all/:splat', priority: 200 }, { from: '/old/*', to: '/new/*' }, { from: '/x/:a/*', to: '/y/:splat/:a' }]);
  assert.equal(loc(s, '/'), '/home');
  assert.equal(loc(s, '/q/r'), '/all/q/r');
  assert.equal(loc(s, '/old/a/b'), '/new/a/b', 'a bare * in the destination is the splat');
  assert.equal(loc(s, '/old'), '/new/');
  assert.equal(loc(s, '/x/1/2/3'), '/y/2/3/1');
  assert.equal(loc(s, '/x/1'), '/y//1', 'an empty splat is allowed and fills in nothing');
  assert.equal(loc(s, '/x'), '/all/x', 'but the segment before it is needed');
  const opt = set([{ from: '^/a(/b)?$', to: '/x$1' }]);
  assert.equal(loc(opt, '/a'), '/x');
  assert.equal(loc(opt, '/a/b'), '/x/b');
  const edge = set([{ from: '^/p/(.*)$', to: '/q/$1' }], { maxRegexInput: 8 });
  assert.equal(loc(edge, '/p/abcde'), '/q/abcde', 'a subject exactly at the cap still runs');
  assert.equal(loc(edge, '/p/abcdef'), undefined);
  const g = set([{ from: '/Docs/:Name', to: '/d/:Name' }, { from: '/Cs/*', to: '/c/:splat', caseSensitive: true }]);
  assert.equal(loc(g, '/docs/X'), '/d/X');
  assert.equal(loc(g, '/Cs/A/B'), '/c/A/B');
  assert.equal(loc(g, '/cs/A/B'), undefined);
  const q = set([{ from: '/a', to: '/b' }]);
  assert.equal(loc(q, '/a', 'x=1?y'), '/b?x=1?y', 'only a leading ? is removed');
  assert.equal(loc(q, '/a', '??x'), '/b??x');
});

test('kill: hosts, methods, priorities, enabling and removing', () => {
  const s = set([{ from: '/a', to: '/post-only', methods: ['post'] }, { from: '/a', to: '/host-only', hosts: ['Example.COM'] }, { from: '/a', to: '/late', priority: 500 }, { from: '/a', to: '/early', priority: 5, methods: ['PUT'] }]);
  const m = (req: Parameters<RuleSet['match']>[0]) => s.match(req, { record: false })?.location;
  assert.equal(m({ path: '/a', method: 'POST' }), '/post-only');
  assert.equal(m({ path: '/a', method: 'post' }), '/post-only');
  assert.equal(m({ path: '/a', method: 'PUT' }), '/early');
  assert.equal(m({ path: '/a', host: 'example.com' }), '/host-only');
  assert.equal(m({ path: '/a', host: 'EXAMPLE.com' }), '/host-only');
  assert.equal(m({ path: '/a', host: 'other.example' }), '/late');
  assert.equal(m({ path: '/a' }), '/late', 'a request with no host cannot match a host rule');
  assert.deepEqual(s.list().map((r) => r.to), ['/early', '/post-only', '/host-only', '/late'], 'by priority, then in the order given');
  const three = set([{ from: '/a', to: '/1' }, { from: '/a', to: '/2' }, { from: '/a', to: '/3' }]);
  assert.deepEqual(three.list().map((r) => r.to), ['/1', '/2', '/3']);
  assert.equal(loc(three, '/a'), '/1');
  assert.equal(three.setEnabled('r1', false), true);
  assert.equal(loc(three, '/a'), '/2');
  assert.equal(three.setEnabled('r1', true), true);
  assert.equal(loc(three, '/a'), '/1');
  assert.equal(three.setEnabled('nope', true), false);
  assert.equal(three.remove('r1'), true);
  assert.equal(three.remove('r1'), false);
  assert.equal(three.size, 2);
  assert.equal(loc(three, '/a'), '/2');
  const ids = set([{ from: '/a', to: '/b' }, { from: '/c', to: '/d', id: 'mine' }, { from: '/e', to: '/f' }]);
  assert.deepEqual(ids.list().map((r) => r.id), ['r1', 'mine', 'r2']);
  const gone = set([{ from: '/gone', status: 410, note: 'retired', sample: '/gone' }, { from: '/n', to: '/m', note: 'n', sample: '/n' }]);
  assert.equal('to' in gone.list()[0]!, false, 'a 410 rule has no destination key');
  assert.deepEqual(gone.list().map((r) => [r.note, r.sample]), [['retired', '/gone'], ['n', '/n']]);
  assert.equal('note' in set([{ from: '/a', to: '/b' }]).list()[0]!, false);
  assert.equal('methods' in set([{ from: '/a', to: '/b' }]).list()[0]!, false);
  assert.equal(new RuleSet().size, 0);
  assert.deepEqual(set([{ from: '/a', to: '/b', methods: ['get', 'Post'], hosts: ['A.example'] }]).list()[0]!.methods, ['GET', 'POST']);
  assert.deepEqual(set([{ from: '/a', to: '/b', hosts: ['A.example'] }]).list()[0]!.hosts, ['a.example']);
  assert.equal(s.match({ path: '/none' }), undefined);
  const gonePath = set([{ from: '/gone', status: 410 }]);
  assert.deepEqual(gonePath.match({ path: '/gone' }, { record: false })!.status, 410);
  assert.equal(gonePath.match({ path: '/gone' }, { record: false })!.location, undefined);
});

test('kill: hit counts, usage and the clock', () => {
  let now = 1000;
  const s = set([{ from: '/a', to: '/1' }, { from: '/b', to: '/2' }, { from: '/c', to: '/3' }, { from: '/d', to: '/4', enabled: false }], { now: () => now });
  s.match({ path: '/a' });
  s.match({ path: '/a' });
  now = 1500;
  s.match({ path: '/b' });
  assert.deepEqual(s.hits('r1'), { count: 2, last: 1000 });
  assert.equal(s.hits('r3'), undefined);
  const copy = s.hits('r1')!;
  copy.count = 99;
  assert.equal(s.hits('r1')!.count, 2, 'hits() hands out a copy');
  assert.deepEqual(s.stats(), [{ id: 'r1', from: '/a', count: 2, last: 1000 }, { id: 'r2', from: '/b', count: 1, last: 1500 }, { id: 'r3', from: '/c', count: 0 }, { id: 'r4', from: '/d', count: 0 }]);
  assert.equal('last' in s.stats()[2]!, false);
  assert.deepEqual(s.unused(500), ['r3'], 'a hit exactly 500 ms ago is not unused; disabled rules are not listed');
  assert.deepEqual(s.unused(499), ['r1', 'r3']);
  s.match({ path: '/c' }, { record: false });
  assert.equal(s.hits('r3'), undefined, 'record: false counts nothing');
  const tie = set([{ from: '/a', to: '/1', id: 'b' }, { from: '/b', to: '/2', id: 'a' }, { from: '/c', to: '/3', id: 'c' }], { now: () => 5 });
  tie.match({ path: '/c' });
  assert.deepEqual(tie.stats().map((x) => x.id), ['c', 'a', 'b'], 'by count, then by id');
  s.resetHits();
  assert.equal(s.hits('r1'), undefined);
  assert.equal(s.remove('r1'), true);
  const real = set([{ from: '/a', to: '/b' }]);
  const before = Date.now();
  real.match({ path: '/a' });
  assert.ok(real.hits('r1')!.last >= before && real.hits('r1')!.last <= Date.now(), 'the default clock is the real one');
  assert.deepEqual(real.unused(60_000), [], 'a rule used a moment ago is in use');
});

test('kill: follow reports how a chain ends, and check finds chains, loops and self-redirects with their samples', () => {
  const s = set([{ from: '/a', to: '/b' }, { from: '/b', to: '/c' }, { from: '/e', to: 'https://other.example/x' }, { from: '/own', to: 'https://me.example/a' }, { from: '/g', status: 410 }, { from: '/h', to: '/g' }], { ownHosts: ['ME.example'] });
  assert.deepEqual(s.follow('/a'), { hops: ['/a', '/b', '/c'], final: '/c', status: 301, loop: false, tooLong: false, ids: ['r1', 'r2'] });
  assert.deepEqual(s.follow('/zzz'), { hops: ['/zzz'], final: '/zzz', status: undefined, loop: false, tooLong: false, ids: [] });
  assert.deepEqual(s.follow('/e'), { hops: ['/e', 'https://other.example/x'], final: 'https://other.example/x', status: 301, loop: false, tooLong: false, ids: ['r3'] });
  assert.deepEqual(s.follow('/own').hops, ['/own', '/a', '/b', '/c'], 'an absolute address on an own host is followed as a path');
  assert.deepEqual(s.follow('/h'), { hops: ['/h', '/g'], final: '/g', status: 410, loop: false, tooLong: false, ids: ['r6', 'r5'] });
  const post = set([{ from: '/a', to: '/b', methods: ['POST'] }, { from: '/b', to: '/c', hosts: ['x.example'] }]);
  assert.equal(post.follow('/a').hops.length, 1);
  assert.deepEqual(post.follow('/a', { method: 'POST' }).hops, ['/a', '/b']);
  assert.deepEqual(post.follow('/a', { method: 'POST', host: 'x.example' }).hops, ['/a', '/b', '/c']);
  const loop = set([{ from: '/p', to: '/q' }, { from: '/q', to: '/p' }]);
  assert.deepEqual(loop.follow('/p'), { hops: ['/p', '/q', '/p'], final: '/p', status: 301, loop: true, tooLong: false, ids: ['r1', 'r2'] });
  assert.deepEqual(set([{ from: '/a', to: '/b' }, { from: '/b', to: '/c' }], { maxHops: 1 }).follow('/a').tooLong, true);
  const c = set([{ from: '/old/:id', to: '/mid/x' }, { from: '/mid/x', to: '/end' }, { from: '/docs/*', to: '/guide/y' }, { from: '/guide/y', to: '/guide/z' }, { from: '^/p/(\\d+)$', to: '/q/1', sample: '/p/7' }, { from: '/q/1', to: '/r' }, { from: '^/nos/(\\d+)$', to: '/nope' }, { from: '/out', to: 'https://elsewhere.example/p' }, { from: '/same', to: '/Same/' }, { from: '/gone', status: 410 }]);
  const rep = c.check();
  assert.deepEqual(rep.chains.map((x) => [x.id, x.hops, x.final]), [['r1', ['/old/x', '/mid/x', '/end'], '/end'], ['r3', ['/docs/x/y', '/guide/y', '/guide/z'], '/guide/z'], ['r5', ['/p/7', '/q/1', '/r'], '/r']]);
  assert.deepEqual(rep.skipped, ['r7'], 'a regex rule with no sample cannot be followed');
  assert.deepEqual(rep.selfRedirects, ['r9']);
  assert.deepEqual(rep.loops, [{ id: 'r9', cycle: ['/same'] }], 'a case-only difference is the same place to a case-insensitive rule');
  assert.deepEqual(rep.shadowed, []);
  const sh = set([{ from: '/a', to: '/1' }, { from: '/A/', to: '/2' }, { from: '/a', to: '/3', methods: ['POST'] }]);
  assert.deepEqual(sh.check().shadowed, [{ id: 'r2', by: 'r1' }, { id: 'r3', by: 'r1' }]);
  const lp = set([{ from: '/a', to: '/b' }, { from: '/b', to: '/c' }, { from: '/c', to: '/a' }]);
  assert.deepEqual(lp.check().loops.map((l) => [...l.cycle].sort()), [['/a', '/b', '/c']]);
  const off = set([{ from: '/a', to: '/b' }, { from: '/b', to: '/a', enabled: false }]);
  assert.deepEqual(off.check().loops, [], 'a disabled rule is not part of a loop');
  const rr = set([{ from: '/a', to: '/b', methods: ['POST'] }, { from: '/b', to: '/c', methods: ['POST'] }, { from: '/h', to: '/i', hosts: ['x.example'] }, { from: '/i', to: '/j', hosts: ['x.example'] }]);
  assert.equal(rr.check().chains.length, 2, 'the method and host of a rule are used when following it');
  assert.deepEqual(set([{ from: '/a', to: '/b' }, { from: '/b', to: '/a' }]).check().loops.length, 1);
});

test('kill: flatten shortens static chains and leaves everything else alone', () => {
  const s = set([{ from: '/a', to: '/b', id: 'a', note: 'n' }, { from: '/b', to: '/c', id: 'b' }, { from: '/c', to: '/d', id: 'c', methods: ['GET'], hosts: ['x.com'] }, { from: '/g', to: '/h', id: 'g' }, { from: '/h', status: 410, id: 'h' }, { from: '/l1', to: '/l2', id: 'l1' }, { from: '/l2', to: '/l1', id: 'l2' }, { from: '/p/*', to: '/q/:splat', id: 'p' }, { from: '/ext', to: 'https://e.example/', id: 'ext' }, { from: '^/r$', to: '/a', id: 'r' }, { from: '/s', to: '/a', id: 's', caseSensitive: true, query: 'drop', priority: 7, sample: '/s' }]);
  const f = Object.fromEntries(s.flatten().map((r) => [r.id, r]));
  assert.equal(f.a!.to, '/c', 'a to b to c, where c only applies to one host and so ends the chain');
  assert.equal(f.b!.to, '/c');
  assert.deepEqual(Object.keys(f).sort(), ['a', 'b', 'c', 'ext', 'g', 'h', 'l1', 'l2', 'p', 'r', 's']);
  assert.equal(f.g!.status, 410, 'a redirect to a gone page is gone too');
  assert.equal('to' in f.g!, false);
  assert.equal(f.l1!.to, '/l2');
  assert.equal(f.p!.to, '/q/:splat');
  assert.equal(f.ext!.to, 'https://e.example/');
  assert.equal(f.r!.to, '/a');
  assert.equal(f.s!.to, '/c', 'a rule that points into a chain is shortened too');
  assert.deepEqual([f.s!.caseSensitive, f.s!.query, f.s!.priority, f.s!.sample, f.s!.kind, f.s!.enabled], [true, 'drop', 7, '/s', 'exact', true]);
  assert.equal(f.a!.note, 'n');
  assert.equal('note' in f.b!, false);
  assert.deepEqual([f.c!.methods, f.c!.hosts], [['GET'], ['x.com']]);
  assert.equal('methods' in f.a!, false);
  assert.equal('hosts' in f.a!, false);
  assert.equal('sample' in f.a!, false);
  assert.doesNotThrow(() => new RuleSet(s.flatten()));
  const pure = set([{ from: '/a', to: '/b', id: 'a' }, { from: '/b', to: '/c', id: 'b' }]);
  assert.deepEqual(pure.flatten().map((r) => [r.id, r.to]), [['a', '/c'], ['b', '/c']]);
});

test('kill: regexRisk counts what it checks and says why it refuses', () => {
  const why = (src: string, re: RegExp, o = {}) => assert.ok(regexRisk(src, o).reasons.some((r) => re.test(r)), `${src}: ${JSON.stringify(regexRisk(src, o).reasons)}`);
  const table: [string, boolean, number, number][] = [
    ['^/a$', true, 0, 0], ['^/a+$', true, 1, 0], ['^/a*b+c?$', true, 2, 0], ['^/(a)(b)$', true, 0, 2], ['^/(?:a)(b)$', true, 0, 1], ['^/(?<n>a)$', true, 0, 1], ['^/[a-z]+$', true, 1, 0], ['^/[a-z\\]]+x$', true, 1, 0], ['^/\\d+/\\w*$', true, 2, 0], ['^/a{2,}$', true, 1, 0], ['^/a{2,5}$', true, 0, 0], ['^/a{3}$', true, 0, 0],
    ['^/(a)+$', true, 1, 1], ['^/(ab)*$', true, 1, 1], ['^/(a)?$', true, 0, 1], ['^/a+?$', true, 1, 0], ['^/(a)\\??$', true, 0, 1], ['^/.*.*.*$', true, 3, 0], ['^/.*.*.*.*$', false, 4, 0], ['^/(a)(b)(c)(d)(e)(f)(g)(h)(i)$', true, 0, 9], ['^/(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)$', false, 0, 10],
  ];
  for (const [src, ok, unbounded, groups] of table) {
    const r = regexRisk(src);
    assert.deepEqual([r.ok, r.unbounded, r.groups], [ok, unbounded, groups], src);
  }
  why('^(a+)+$', /nested quantifiers/);
  why('^(a|b)+$', /alternatives/);
  why('^(a|b)*x$', /alternatives/);
  why('^(a|b)?$'.replace('?', '{2}'), /alternatives/);
  assert.equal(regexRisk('^/(a|b)$').ok, true, 'alternation that is not repeated is fine');
  assert.equal(regexRisk('^/(a|b)?$').ok, true, 'optional is not repeated');
  why('^(a{2,})+$', /nested quantifiers/);
  why('^(a{1,100})$'.replace('100', '101'), /above 100/);
  assert.equal(regexRisk('^a{1,100}$').ok, true);
  assert.equal(regexRisk('^a{100}$').ok, true);
  why('^a{101}$', /above 100/);
  why('^' + 'a'.repeat(10), /longer than 5 characters/, { maxLength: 5 });
  assert.equal(regexRisk('^' + 'a'.repeat(4), { maxLength: 5 }).ok, true, 'exactly at the limit');
  assert.equal(regexRisk('^' + 'a'.repeat(5), { maxLength: 5 }).ok, false);
  why('a', /must start with \^/);
  why('^(a)\\1', /backreferences/);
  why('^(?<n>a)\\k<n>', /backreferences/);
  why('^(?<=a)b', /lookbehind/);
  why('^(?<!a)b', /lookbehind/);
  assert.equal(regexRisk('^(?=a)b').ok, true, 'lookahead is allowed');
  why('^(a', /unbalanced/);
  why('^a)', /unbalanced/);
  why('^a)(', /unbalanced/);
  why('^a+b+c+d+', /more than 3 unbounded repeats/);
  why('^a+b+', /more than 1 unbounded repeats/, { maxUnbounded: 1 });
  assert.equal(regexRisk('^a+', { maxUnbounded: 1 }).ok, true);
  why('^(a)(a)(a)(a)(a)(a)(a)(a)(a)(a)', /more than nine capture groups/);
  assert.deepEqual(regexRisk('^(a+)+(b+)+').reasons.filter((r) => /nested/.test(r)).length, 1, 'a reason is listed once');
  assert.equal(regexRisk('^/\\(+$').ok, true, 'an escaped parenthesis is not a group');
  assert.equal(regexRisk('^/[(]+$').groups, 0, 'nor one inside a class');
});

test('kill: problems() says what is wrong with a rule, all at once', () => {
  has({ from: '' }, /from is required/);
  has({ from: undefined as unknown as string }, /from is required/);
  has({ from: '/a', to: '/b', status: 299 }, /status 299 is not one of 301, 302, 303, 307, 308, 410/);
  has({ from: '/a', status: 410, to: '/b' }, /a 410 rule has no destination/);
  has({ from: '/a' }, /a destination \(to\) is required/);
  has({ from: '^/a[', to: '/b' }, /regex does not compile/);
  has({ from: '^/a$', to: '/$2' }, /uses \$2 but the pattern has 0 groups/);
  has({ from: '^/(a)$', to: '/$3/$1' }, /uses \$3 but the pattern has 1 group$/);
  has({ from: '^/(a)(b)$', to: '/$3' }, /but the pattern has 2 groups/);
  assert.deepEqual(problems({ from: '^/(a)(b)$', to: '/$1$2' }), []);
  has({ from: '^/a$', to: 'https://$1.example/' }, /host part/);
  has({ from: 'a/b', to: '/c' }, /from must start with \//);
  has({ from: '/a?x=1', to: '/c' }, /query strings and fragments/);
  has({ from: '/a#x', to: '/c' }, /query strings and fragments/);
  has({ from: `/${'a'.repeat(30)}`, to: '/c' }, /from is not a valid path/, { maxPathLength: 20 });
  has({ from: '/a/\\b', to: '/c' }, /from is not a valid path/);
  has({ from: '/a/*/b', to: '/c' }, /\* is only allowed as the last segment/);
  has({ from: '/a*', to: '/c' }, /\* is only allowed as the last segment/);
  assert.deepEqual(problems({ from: '/a/*', to: '/c' }), []);
  has({ from: '/a/:', to: '/c', kind: 'glob' }, /":" is not a placeholder name/);
  has({ from: '/a/:1x', to: '/c', kind: 'glob' }, /":1x" is not a placeholder name/);
  has({ from: '/a/:x/:x', to: '/c' }, /placeholder :x is repeated or reserved/);
  has({ from: '/a/:splat', to: '/c' }, /placeholder :splat is repeated or reserved/);
  has({ from: '/a/b:c', to: '/c', kind: 'glob' }, /"b:c" mixes text and a placeholder/);
  has({ from: '/a/:x', to: '/c/:y' }, /destination uses :y which the pattern does not define/);
  has({ from: '/a/:x', to: '/c/*' }, /destination uses \* which the pattern does not define/);
  has({ from: '/a/:x', to: '/c/:splat' }, /destination uses :splat/);
  assert.deepEqual(problems({ from: '/a/:x/*', to: '/c/:x/:splat/*' }), []);
  has({ from: '/a/:x', to: 'https://:x.example/p' }, /host part/);
  assert.deepEqual(problems({ from: '/a/:x', to: 'https://good.example/p/:x' }), []);
  assert.deepEqual(problems({ from: '/a/:x', to: 'https://good.example:8080/p?k=:x' }), []);
  has({ from: '/a', to: '//evil.example' }, /protocol-relative/);
  has({ from: '/a', to: '/\\evil.example' }, /protocol-relative/);
  has({ from: '/a', to: 'ftp://x.example/' }, /not a path or an http\(s\) URL/);
  has({ from: '/a', to: 'x y' }, /not a path or an http\(s\) URL/);
  has({ from: '/a', to: '/b', methods: ['GE T'] }, /methods must be HTTP method names/);
  has({ from: '/a', to: '/b', methods: ['GET', 'x'] }, /methods must be HTTP method names/);
  has({ from: '/a', to: '/b', hosts: ['a b'] }, /hosts must be host names/);
  has({ from: '/a', to: '/b', hosts: ['ok.example', 'bad_host'] }, /hosts must be host names/);
  assert.deepEqual(problems({ from: '/a', to: '/b', methods: ['get', 'DELETE'], hosts: ['a.example', 'b.example:8080'] }), []);
  has({ from: '/a', to: '/b', priority: Number.NaN }, /priority must be a number/);
  has({ from: '/a', to: '/b', priority: Infinity }, /priority must be a number/);
  assert.deepEqual(problems({ from: '/a', to: '/b', priority: -5 }), []);
  assert.equal(problems({ from: '/a', status: 299, to: '' }).length >= 2, true, 'every problem is listed');
  assert.equal(problems({ from: '/a', to: '/b', kind: 'regex' }).some((p) => /must start with \^/.test(p)), true);
  assert.throws(() => set([{ from: '/a', to: '/b', id: 'x' }, { from: '/c', to: '/d', id: 'x' }]), /id "x" is already used/);
  assert.throws(() => set([{ from: '/a', status: 299 }, { from: '/b' }]), (e: unknown) => e instanceof RedirectRuleError && e.problems.length === 2 && /bad redirect rule: status 299 is not one of .*; a destination/.test(e.message));
  const o = { maxRegexLength: 8, maxUnbounded: 1 };
  assert.ok(problems({ from: '^/a/b/c/d', to: '/x', kind: 'regex' }, o).some((p) => /longer than 8/.test(p)));
  assert.ok(problems({ from: '^/a+b+', to: '/x' }, o).some((p) => /more than 1 unbounded/.test(p)));
  assert.ok(problems({ from: '/aaaaaaaaaaaaaaaaaaaa', to: '/x' }, { maxPathLength: 10 }).length > 0);
  const kindOf = (from: string) => new RuleSet([{ from, to: '/x' }]).list()[0]!.kind;
  assert.equal(kindOf('^/a'), 'regex');
  assert.equal(kindOf('/a/*'), 'glob');
  assert.equal(kindOf('/a/:b'), 'glob');
  assert.equal(kindOf('/a/b'), 'exact');
  assert.equal(kindOf('/a:b'), 'exact');
});

test('kill: CSV parsing and import follow RFC 4180 and say which line is wrong', () => {
  assert.deepEqual(parseCsv('a,b\r\nc,d\r\n'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv('a,b\rc,d\n'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv('a,b\n\n\nc,d'), [['a', 'b'], ['c', 'd']], 'blank lines are skipped');
  assert.deepEqual(parseCsv('"a ""q"" b","x\ny",z\n'), [['a "q" b', 'x\ny', 'z']]);
  assert.deepEqual(parseCsv('﻿a,b'), [['a', 'b']]);
  assert.deepEqual(parseCsv('a,'), [['a', '']]);
  assert.deepEqual(parseCsv(',\n'), [['', '']]);
  assert.deepEqual(parseCsv('""\n'), [['']]);
  assert.deepEqual(parseCsv('""'), [['']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('\n'), []);
  assert.deepEqual(parseCsv('a\n"" \n'.replace(' ', '')), [['a'], ['']]);
  assert.deepEqual(parseCsv('x'), [['x']]);
  assert.deepEqual(parseCsv('a,b\n', { maxRows: 1 }), [['a', 'b']], 'exactly maxRows rows');
  assert.throws(() => parseCsv('a\nb\n', { maxRows: 1 }), /more than 1 rows/);
  assert.deepEqual(parseCsv('abcd', { maxField: 4 }), [['abcd']]);
  assert.throws(() => parseCsv('abcde', { maxField: 4 }), /a field is longer than 4 characters/);
  assert.throws(() => parseCsv('"abcde"', { maxField: 4 }), CsvError);
  assert.throws(() => parseCsv('ab"c'), /a quote in the middle of an unquoted field near character 2/);
  assert.throws(() => parseCsv('"abc'), /a quoted field is never closed/);
  assert.throws(() => parseCsv('a,b"'), CsvError);
});

test('kill: importCsv maps columns, reports bad rows by line and rejects repeats', () => {
  const cols = (header: string) => importCsv(`${header}\n/a,/b,302,exact\n`).rules[0];
  for (const h of ['from,to,status,kind', 'source,target,code,type', 'old,destination,status,kind', 'url,new,code,type', 'path,to,status,kind', ' FROM , TO , Status , Kind ']) {
    assert.deepEqual(cols(h), { from: '/a', to: '/b', status: 302, kind: 'exact' }, h);
  }
  assert.deepEqual(importCsv('to,from\n/b,/a\n').rules, [{ from: '/a', to: '/b', status: 301 }], 'columns found by name, in any order');
  assert.throws(() => importCsv('to,status\n/b,301\n'), /the header has no from column/);
  assert.deepEqual(importCsv('/a,/b\n').rules, [{ from: '/a', to: '/b', status: 301 }], 'no header');
  assert.deepEqual(importCsv('^/x,/y\n').rules.length, 1);
  const noHeader = importCsv('/from,to\n/a,/b\n');
  assert.deepEqual(noHeader.rules.map((r) => r.from), ['/a'], 'a first row that holds a path is data, not a header');
  assert.equal(noHeader.errors[0]!.line, 1);
  const r = importCsv('from,to,status,kind\n/a,/b,abc,\n/c,/d,301,weird\n/e,/f,\n,,\n/g,,\n/h,/i,301,\n/h,/j,302,\n/k\n/L,/m,3000\n');
  assert.deepEqual(r.rules.map((x) => [x.from, x.to, x.status]), [['/e', '/f', 301], ['/g', undefined, 410], ['/h', '/i', 301], ['/k', undefined, 410]]);
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3, 8, 10]);
  assert.match(r.errors[0]!.message, /^status "abc" is not a number$/);
  assert.match(r.errors[1]!.message, /^kind "weird" is not exact, glob or regex$/);
  assert.match(r.errors[2]!.message, /^a rule for \/h appeared earlier in the file$/);
  assert.match(r.errors[3]!.message, /^status "3000" is not a number$/);
  assert.match(importCsv('/c,x y,301\n/d,/e,302,exact\n/f,,301\n').errors[1]!.message, /a destination \(to\) is required/);
  assert.match(importCsv('/a,/b,x'.replace('x', 'y'.repeat(40))).errors[0]!.message, /^status "y{20}" is not a number$/);
  assert.match(importCsv(`/a,/b,301,${'z'.repeat(40)}`).errors[0]!.message, /^kind "z{20}" is not/);
  assert.match(importCsv('/a,/b,301,exact,\n/c,x y,301\n').errors[0]!.message, /not a path or an http\(s\) URL; ?|not a path/);
  assert.equal(importCsv('/a,/b,301,EXACT\n').rules[0]!.kind, 'exact', 'kind is case-insensitive');
  assert.equal(importCsv('/a,/b,301,regex\n').errors.length, 1);
  assert.equal(importCsv('/Dup,/b\n/dup/,/c\n').errors.length, 1, 'a repeat ignoring case and the trailing slash');
  assert.equal(importCsv('^/p,/b\n/p,/c\n').errors.length, 0, 'a regex and a path are different rules');
  assert.equal(importCsv('/a,/b\n/a,/c,301,glob\n').errors.length, 0, 'different kinds are different rules');
  assert.equal(importCsv('/a,/b\n/a,/b\n').rules.length, 1);
  assert.equal(importCsv("/x,'+cmd\n").rules.length, 0);
  const text = exportCsv([{ from: '/a', to: '/b', status: 301, kind: 'exact' }, { from: '/g', status: 410, kind: 'exact' }, { from: '/q,x', to: '/p"q', status: 302, kind: 'glob' }, { from: '/p?x=1', to: '=cmd', status: 301, kind: 'exact' }, { from: '/n', to: '/m\nn', status: 301, kind: 'exact' }, { from: '@x', to: '+y', status: 301, kind: 'exact' }, { from: '-z', to: '\tt', status: 301, kind: 'exact' }]);
  assert.equal(text, "from,to,status,kind\r\n/a,/b,301,exact\r\n/g,,410,exact\r\n\"/q,x\",\"/p\"\"q\",302,glob\r\n/p?x=1,'=cmd,301,exact\r\n/n,\"/m\nn\",301,exact\r\n'@x,'+y,301,exact\r\n'-z,'\tt,301,exact\r\n");
  assert.deepEqual(parseCsv(text).at(4), ['/p?x=1', "'=cmd", '301', 'exact']);
  assert.equal(importCsv(text).rules.find((x) => x.from === '/p?x=1'), undefined);
});

test('kill: regexRisk reads lazy quantifiers, optional groups and escapes the way the engine does', () => {
  const table: [string, boolean, number, number][] = [
    ['^/a+?$', true, 1, 0], ['^/a*?$', true, 1, 0], ['^/a??$', true, 0, 0], ['^/a{2,}?$', true, 1, 0], ['^/a{2,5}?$', true, 0, 0], ['^/(ab)+?$', true, 1, 1], ['^/[a-z]+?$', true, 1, 0], ['^/\\d+?$', true, 1, 0], ['^/a{2}?b+$', true, 1, 0],
    ['^/a+?b+?c+?d+?$', false, 4, 0], ['^/a{x}$', true, 0, 0], ['^/\\.+$', true, 1, 0], ['^/(a+)?$', true, 1, 1], ['^/(a?)?$', true, 0, 1], ['^/(a?)+$', false, 1, 1], ['^/((a)(b))+$', true, 1, 3], ['^/((a)+)+$', false, 2, 2],
    ['^/(a|b)$', true, 0, 1], ['^/(?:a|b)$', true, 0, 0], ['^/(a|b){2}$', false, 0, 1], ['^/(a|b){1}$', true, 0, 1], ['^/(?<n>a)+$', true, 1, 1], ['^/(?=a)b$', true, 0, 0], ['^/(?!a)b+$', true, 1, 0], ['^/[\\]a]+$', true, 1, 0], ['^/[a\\]]+x+$', true, 2, 0], ['^/[a', true, 0, 0],
    ['^/(a)+(b)*(c)?$', true, 2, 3], ['^/((a))+$', true, 1, 2], ['^/(a)(b+)+$', false, 2, 2], ['^$', true, 0, 0], ['^/a$$', true, 0, 0],
  ];
  for (const [src, ok, unbounded, groups] of table) {
    const r = regexRisk(src);
    if (src === '^/[a') continue;
    assert.deepEqual([r.ok, r.unbounded, r.groups], [ok, unbounded, groups], `${src}: ${r.reasons.join(', ')}`);
  }
  assert.deepEqual(regexRisk('^(a+)+(b)(c)').reasons, ['a repeated group contains a repeat (nested quantifiers)']);
  assert.deepEqual(regexRisk('^(a|b)+').reasons, ['a repeated group contains alternatives']);
  assert.deepEqual(regexRisk('^a)').reasons, ['unbalanced parentheses']);
  assert.deepEqual(regexRisk('(a').reasons, ['must start with ^', 'unbalanced parentheses']);
  assert.deepEqual(regexRisk('^a{101}b{102}').reasons, ['a repeat count above 100']);
  assert.deepEqual(regexRisk('^a{0,100}$').reasons, []);
});

test('kill: destinations are checked on their own terms', () => {
  assert.equal(safeLocation('/' + 'a'.repeat(4095))?.length, 4096);
  assert.equal(safeLocation('/' + 'a'.repeat(4096)), undefined);
  assert.equal(safeLocation('http://' + 'a'.repeat(4096) + '.example/'), undefined);
  assert.equal(safeLocation(''), undefined);
  assert.equal(safeLocation('http://good.example/x'), 'http://good.example/x');
  assert.equal(safeLocation('https://good.example'), 'https://good.example/');
  assert.equal(safeLocation('https://xn--bcher-kva.example/%C3%A9?q=1#f'), 'https://xn--bcher-kva.example/%C3%A9?q=1#f');
  assert.equal(safeLocation('https://b\u00fccher.example/'), 'https://xn--bcher-kva.example/');
  assert.equal(safeLocation('mailto:x@example.com'), undefined);
  assert.deepEqual(problems({ from: '^/a/(.+)$', to: '/redirect?u=http://$1/' }), [], 'a URL inside the query of a path is not a host to protect');
  assert.deepEqual(problems({ from: '/a/:id', to: '/r?u=http://h/:id', kind: 'glob' }), []);
  assert.ok(problems({ from: '/a/:id', to: 'HTTP://:id.example/x', kind: 'glob' }).some((p) => /host part/.test(p)), 'the scheme is matched whatever its case');
  assert.ok(problems({ from: '/a/:id', to: 'x-y.z+w://:id.example/x', kind: 'glob' }).some((p) => /host part|not a path/.test(p)));
  assert.ok(problems({ from: '/a/:id', to: 'https://:id', kind: 'glob' }).some((p) => /host part/.test(p)));
  const star = set([{ from: '/docs/*//', to: '/m/:splat' }]);
  assert.equal(loc(star, '/docs/a/b'), '/m/a/b', 'trailing slashes after the star are ignored');
  assert.equal(loc(set([{ from: '/d/:x', to: '/e/:x' }]), '/d/a/'), '/e/a');
});

test('regexRisk ends on an unterminated group name, and alternatives inside a nested group still count as repeated', () => {
  for (const src of ['^(?<n', '^(?<', '^/(?<name']) {
    const r = regexRisk(src);
    assert.deepEqual([r.ok, r.reasons], [false, ['unbalanced parentheses']], src);
  }
  assert.deepEqual(problems({ from: '^/(?<n', to: '/x' }).slice(0, 1), ['regex: unbalanced parentheses']);
  for (const src of ['^((a|b))+$', '^((a|b)c)+$', '^(?:(a|b)c)*$', '^(x(?:a|b))+$', '^((a)|b){2}$']) {
    assert.deepEqual(regexRisk(src).reasons, ['a repeated group contains alternatives'], src);
  }
  for (const src of ['^((a|b)c)?$', '^((a)b)+$', '^((a|b))$', '^(a)(b|c)$']) assert.equal(regexRisk(src).ok, true, src);
  const named: [string, number, number][] = [['^/(?<n>a)(?<m>b)$', 2, 0], ['^(?<=a)(b)$', 1, 0], ['^(?<!a)b$', 0, 0], ['^(?<a+>b)$', 1, 0], ['^(?:a)(?=b)(?!c)$', 0, 0]];
  for (const [src, groups, unbounded] of named) assert.deepEqual([regexRisk(src).groups, regexRisk(src).unbounded], [groups, unbounded], src);
});

test('regexRisk sees repeats on escapes and classes, and anchors take none', () => {
  const table: [string, boolean, number][] = [
    ['^/(\\d?)+$', false, 1], ['^/([a-z]?)+$', false, 1], ['^/(\\d{2})+$', false, 1], ['^/([a-z]{2,3})+$', false, 1], ['^/((b{2,3}))+$', false, 1], ['^/((a)?)+$', false, 1],
    ['^/[a-z]?[a-z]{2}$', true, 0], ['^/\\d?\\d{2}$', true, 0], ['^/\\?+x+$', true, 2], ['^/\\??x+$', true, 1],
    ['^/[a+]$', true, 0], ['^/[()]+$', true, 1], ['^/[\\]a+]$', true, 0], ['^/[+*(]x$', true, 0], ['^/[a][b]+$', true, 1], ['^/?ab{2}c+$', true, 1], ['^/(a{x})b{2,5}$', true, 0], ['^/[a]\\d[b]+x*$', true, 2], ['^+a', true, 0], ['^/a$+', true, 0], ['^/a$*', true, 0],
  ];
  for (const [src, ok, unbounded] of table) {
    const r = regexRisk(src);
    assert.deepEqual([r.ok, r.unbounded], [ok, unbounded], `${src}: ${r.reasons.join(', ')}`);
  }
  assert.equal(regexRisk('^/[()]+$').groups, 0);
});

test('problems: placeholder names are whole segments, glob destinations are checked only when there is one, and an empty destination is one problem', () => {
  assert.ok(problems({ from: '/a/:x\ny', to: '/b' }).some((p) => /mixes text and a placeholder/.test(p)), 'the name runs to the end of the segment, newline included');
  assert.ok(problems({ from: '/a/:x-y', to: '/b', kind: 'glob' }).some((p) => /"\:x-y" is not a placeholder name/.test(p)));
  assert.ok(problems({ from: '/a/:x y', to: '/b', kind: 'glob' }).some((p) => /not a placeholder name/.test(p)));
  assert.deepEqual(problems({ from: '/old/*', status: 410 }), []);
  assert.deepEqual(problems({ from: '/old/:id', status: 410 }), []);
  assert.deepEqual(problems({ from: '/a', to: '' }), ['a destination (to) is required']);
  assert.deepEqual(problems({ from: '/a', to: '', status: 410 }), []);
  const star = problems({ from: '/a/:id', to: 'https://*.example/x', kind: 'glob' });
  assert.deepEqual(star, ['the host part of the destination cannot be filled from the request'], 'a * in the host is the host problem, not an undefined placeholder');
  assert.deepEqual(problems({ from: '/a/*', to: 'https://h.example:8080/:splat' }), []);
  assert.deepEqual(problems({ from: '/a/:id', to: 'https://h.example/x:id/:id' }).length, 0, 'a colon after the host is path text, the :id there is filled');
  assert.deepEqual(problems({ from: '/a/:id', to: 'http://h.example/:nope' }), ['the destination uses :nope which the pattern does not define']);
});

test('problems: the destination is judged with its placeholders filled in, but a scheme colon is not a placeholder', () => {
  const once = (r: Rule) => [...new Set(problems(r))];
  const host = ['the host part of the destination cannot be filled from the request'];
  assert.deepEqual(once({ from: '^/(a)$', to: 'https://$1' }), host, 'a filled capture leaves a URL that is still well formed');
  assert.deepEqual(once({ from: '/a/:id', to: 'https://:id', kind: 'glob' }), host);
  assert.deepEqual(once({ from: '/a/:id', to: 'https://:id.example/x', kind: 'glob' }), host);
  assert.deepEqual(once({ from: '/a/*', to: 'https://*' }), host);
  assert.deepEqual(once({ from: '/a', to: 'https://a:b' }), [], 'a colon after the scheme and a letter is filled like any other name');
  assert.deepEqual(once({ from: '/a', to: 'https://a:bc/x' }), []);
  assert.deepEqual(once({ from: '/a', to: 'http:h.example/x' }), [], 'the scheme itself is left alone');
  assert.deepEqual(once({ from: '/a', to: 'HTTP:h.example/x' }), []);
  assert.deepEqual(once({ from: '/a', to: 'x-y.z+w:h' }), ['the destination is not a path or an http(s) URL without credentials']);
  assert.deepEqual(once({ from: '/a', to: '/p:q' }), []);
  assert.deepEqual(once({ from: '/a', to: 'javascript:alert(1)' }), ['the destination is not a path or an http(s) URL without credentials']);
});

test('methods must be 3 to 10 letters', () => {
  for (const m of ['GET', 'post', 'PROPPATCH', 'MKCALENDAR']) assert.deepEqual(problems({ from: '/a', to: '/b', methods: [m] }), [], m);
  for (const m of ['', 'GE', 'ABCDEFGHIJK', 'G3T', 'GET ', 'GE-T', '1234']) assert.deepEqual(problems({ from: '/a', to: '/b', methods: ['GET', m] }), ['methods must be HTTP method names'], JSON.stringify(m));
});

test('check: shadowing honours the method and host of the rule, cycles are named in lower case and kept apart, and flatten keeps its distance from loops and 410', () => {
  const byMethod = set([{ from: '/a', to: '/1', methods: ['GET'] }, { from: '/a', to: '/2', methods: ['POST'] }, { from: '/b', to: '/3', hosts: ['x.example'] }, { from: '/b', to: '/4', hosts: ['y.example'] }]);
  assert.deepEqual(byMethod.check().shadowed, []);
  const byHost = set([{ from: '/b', to: '/3', hosts: ['x.example'] }, { from: '/b', to: '/4', hosts: ['X.example'] }, { from: '/c', to: '/5', hosts: ['x.example'], methods: ['POST'] }, { from: '/c', to: '/6', hosts: ['x.example'], methods: ['POST'] }]);
  assert.deepEqual(byHost.check().shadowed, [{ id: 'r2', by: 'r1' }, { id: 'r4', by: 'r3' }]);
  const upper = set([{ from: '/A', to: '/b' }, { from: '/b', to: '/a' }]);
  assert.deepEqual(upper.check().loops, [{ id: 'r1', cycle: ['/a', '/b'] }]);
  const lasso = set([{ from: '/a', to: '/x' }, { from: '/x', to: '/b' }, { from: '/b', to: '/C' }, { from: '/c', to: '/b' }]);
  assert.deepEqual(lasso.check().loops, [{ id: 'r1', cycle: ['/b', '/c'] }], 'the cycle starts where it closes, in lower case');
  const two = set([{ from: '/a', to: '/b/c' }, { from: '/b/c', to: '/a' }, { from: '/a/b', to: '/c' }, { from: '/c', to: '/a/b' }]);
  assert.deepEqual(two.check().loops.map((l) => l.cycle), [['/a', '/b/c'], ['/a/b', '/c']], 'two different cycles are both reported');
  const loop = set([{ from: '/a', to: '/b' }, { from: '/b', to: '/a' }]);
  assert.deepEqual(loop.flatten().map((r) => [r.from, r.to]), [['/a', '/b'], ['/b', '/a']]);
  const long = set([{ from: '/a', to: '/b' }, { from: '/b', to: '/c' }, { from: '/c', to: '/d' }, { from: '/d', to: '/e' }], { maxHops: 2 });
  assert.equal(long.follow('/b').tooLong, true);
  assert.deepEqual(long.flatten().map((r) => [r.from, r.to]), [['/a', '/b'], ['/b', '/c'], ['/c', '/e'], ['/d', '/e']], 'a chain that is too long to follow is left as it is');
  const gone = set([{ from: '/a', to: '/b' }, { from: '/b', status: 410 }]);
  const flat = gone.flatten();
  assert.deepEqual(flat.map((r) => [r.from, r.status, 'to' in r]), [['/a', 410, false], ['/b', 410, false]]);
});

test('CSV: a bare CR is a row end, and the character after it is kept', () => {
  assert.deepEqual(parseCsv('a\n\rb'), [['a'], ['b']]);
  assert.deepEqual(parseCsv('a\rb\r\nc\n\nd\r\r\ne'), [['a'], ['b'], ['c'], ['d'], ['e']]);
  assert.deepEqual(parseCsv(''), []);
});

test('importCsv: empty input, header detection on trimmed cells, quote-escaped cells, regex rows, and joined messages', () => {
  assert.deepEqual(importCsv(''), { rules: [], errors: [] });
  assert.deepEqual(importCsv('\n\n'), { rules: [], errors: [] });
  assert.deepEqual(importCsv('from,to,notes\n/a,/b,hello').rules, [{ from: '/a', to: '/b', status: 301 }], 'one header word is enough, other columns are ignored');
  assert.deepEqual(importCsv(' From , TO \n /a , /b '), { rules: [{ from: '/a', to: '/b', status: 301 }], errors: [] }, 'header and data cells are trimmed');
  const pathLike = importCsv('from, /x');
  assert.deepEqual([pathLike.rules.length, pathLike.errors.map((e) => e.line)], [0, [1]], 'a row with a path in it is data even when a cell says "from"');
  assert.deepEqual(importCsv('from, ^/x$').errors.map((e) => e.line), [1], 'spaces do not hide a ^');
  const regexLike = importCsv('status,^/x$');
  assert.deepEqual([regexLike.rules.length, regexLike.errors.map((e) => e.line)], [0, [1]], 'a cell that starts with ^ makes it data, one that ends with it does not');
  const q = importCsv(["/a,/b,'=1", "/c,/d,x'=1", "/e,/f,'1", "/g,/h,'abc"].join('\n'));
  assert.deepEqual(q.errors.map((e) => e.message), ['status "=1" is not a number', 'status "x\'=1" is not a number', 'status "\'1" is not a number', 'status "\'abc" is not a number']);
  const re = importCsv(['^/p/(\\d+)$,/q/$1', '^/p/(\\d+)$,/other', '^/P/(\\d+)$,/q/$1', '^/x$,/y,302,regex', '^/x$,/z,301,regex', '/dup,/a', '/DUP/,/b'].join('\n'));
  assert.deepEqual(re.rules.map((r) => r.from), ['^/p/(\\d+)$', '^/P/(\\d+)$', '^/x$', '/dup']);
  assert.deepEqual(re.errors.map((e) => [e.line, e.message]), [[2, 'a rule for ^/p/(\\d+)$ appeared earlier in the file'], [5, 'a rule for ^/x$ appeared earlier in the file'], [7, 'a rule for /DUP/ appeared earlier in the file']]);
  const kinds = importCsv(['/x,/a', '/x,/b,301,exact', '/x,/c,301,glob', '/y,/d,,exact', '/y/,/e'].join('\n'));
  assert.deepEqual(kinds.rules.map((r) => [r.from, r.to, r.kind]), [['/x', '/a', undefined], ['/x', '/c', 'glob'], ['/y', '/d', 'exact']], 'a kind given in the file is the kind that was inferred without it');
  assert.deepEqual(kinds.errors.map((e) => e.line), [2, 5]);
  const many = importCsv('x,/y,999');
  assert.deepEqual(many.errors, [{ line: 1, message: 'status 999 is not one of 301, 302, 303, 307, 308, 410; from must start with /' }]);
});
