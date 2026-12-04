import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccessPolicy, AccessPolicyError, DecisionLog, checkRegex, clientIp, clientIpByHops, inCidr, normalizeHost, normalizePath } from './index.ts';
import type { AccessRequest, Config, Subject } from './index.ts';

const cfg: Config = {
  networks: { office: ['203.0.113.0/24', '2001:db8:1::/48'] },
  rules: [
    { id: 'public', domain: 'www.example.com', path: '/public/*', policy: 'bypass' },
    { id: 'health', path: '/healthz', methods: ['GET'], policy: 'bypass' },
    { id: 'admin-from-office', domain: 'admin.example.com', networks: ['office'], subject: [['group:admins'], ['user:root']], policy: 'two_factor', maxAgeSec: 3600 },
    { id: 'admin-closed', domain: 'admin.example.com', policy: 'deny' },
    { id: 'app-read', domain: 'app.example.com', path: ['/api/*', '/static/*'], methods: ['GET', 'HEAD'], policy: 'one_factor' },
    { id: 'app-write', domain: 'app.example.com', path: '/api/*', methods: ['POST', 'PUT', 'DELETE'], policy: 'two_factor' },
    { id: 'reports', domain: '*.example.com', pathRegex: '/reports/[0-9]{4}/[a-z-]+', policy: 'one_factor' },
  ],
  domains: [{ domain: '*.example.com', policy: 'one_factor' }, { domain: 'locked.example.net', policy: 'deny' }],
  defaultPolicy: 'deny',
};
const engine = new AccessPolicy(cfg);
const NOW = 1_800_000_000_000;
const alice = (over: Partial<Subject> = {}): Subject => ({ user: 'alice', groups: ['staff'], level: 'one_factor', authenticatedAt: NOW - 60_000, ...over });
const req = (host: string, path: string, over: Partial<AccessRequest> = {}): AccessRequest => ({ host, path, method: 'GET', remoteIp: '198.51.100.9', subject: null, ...over });
const decide = (r: AccessRequest) => engine.decide(r, NOW);

test('a bypass rule lets an anonymous request through, and the decision names the rule and says why', () => {
  const d = decide(req('www.example.com', '/public/logo.png'));
  assert.equal(d.action, 'allow');
  assert.equal(d.policy, 'bypass');
  assert.equal(d.required, 'none');
  assert.equal(d.rule, 'public');
  assert.deepEqual(d.reasons, ['matched public', 'policy is bypass: no sign-in needed']);
  assert.equal(decide(req('www.example.com', '/public')).rule, 'public', '"/public/*" also covers "/public" itself');
  assert.equal(decide(req('www.example.com', '/publicity')).rule, 'domain-default');
});

test('paths are normalised before matching, so traversal cannot ride a bypass rule', () => {
  for (const path of ['/public/../admin', '/public/%2e%2e/admin', '/public/./../x', '/public//../private', '/%70ublic/../private']) {
    const d = decide(req('www.example.com', path));
    assert.notEqual(d.rule, 'public', path);
    assert.equal(d.action, 'authenticate', path);
  }
  assert.equal(decide(req('www.example.com', '/public/a/../b.png')).rule, 'public', 'a dot-dot that stays inside is fine');
  assert.equal(decide(req('www.example.com', '//public///x?token=1#f')).rule, 'public');
});

test('paths that cannot be matched safely are refused outright', () => {
  for (const path of ['/public/..%2fadmin', '/public/%2Fadmin', '/public\\..\\admin', '/public/%5cadmin', '/public/%00', '/public/\u0000', '/public/%zz', '/public/%2', '/public/%252fadmin', '/public/a\nb', 'public/x', `/${'a'.repeat(5000)}`]) {
    const d = decide(req('www.example.com', path));
    assert.equal(d.action, 'deny', JSON.stringify(path));
    assert.equal(d.rule, 'invalid-request');
  }
  assert.equal(decide(req('bad host', '/x')).rule, 'invalid-request');
  assert.equal(decide(req('a..b', '/x')).rule, 'invalid-request');
});

test('normalisation of paths and hosts, in detail', () => {
  assert.equal(normalizePath('/a//b/./c/../d/?q=1#x'), '/a/b/d/');
  assert.equal(normalizePath('/a//b/./c/../d?q=1#x'), '/a/b/d');
  assert.equal(normalizePath('/a/b/'), '/a/b/', 'a trailing slash is kept');
  assert.equal(normalizePath('/'), '/');
  assert.equal(normalizePath('/../../x'), '/x', 'cannot climb above the root');
  assert.equal(normalizePath('/caf%C3%A9'), '/café');
  assert.equal(normalizePath('/a%20b'), '/a b');
  assert.equal(normalizePath('/100%25'), '/100%');
  assert.equal(normalizePath('/x%e0'), null, 'invalid UTF-8');
  assert.equal(normalizeHost('WWW.Example.COM:8443'), 'www.example.com');
  assert.equal(normalizeHost('www.example.com.'), 'www.example.com');
  assert.equal(normalizeHost('[2001:db8::1]:443'), '[2001:db8::1]');
  for (const bad of ['', 'a b', 'evil.com@good.com', 'x/y', '.example.com', 'ex ample.com', 'a?b']) assert.throws(() => normalizeHost(bad), AccessPolicyError, bad);
});

test('hosts: wildcards cover subdomains but never the bare domain, ports and case do not matter', () => {
  assert.equal(decide(req('WWW.EXAMPLE.COM:443', '/public/x')).rule, 'public');
  assert.equal(decide(req('a.b.example.com', '/other')).rule, 'domain-default');
  assert.equal(decide(req('example.com', '/other')).rule, 'default', 'the apex is not under *.example.com');
  assert.equal(decide(req('badexample.com', '/other')).rule, 'default');
  assert.equal(decide(req('locked.example.net', '/x', { subject: alice({ level: 'two_factor' }) })).action, 'deny');
});

test('rules are tried in order and the first match wins', () => {
  const e = new AccessPolicy({ rules: [{ id: 'first', path: '/x/*', policy: 'deny' }, { id: 'second', path: '/x/*', policy: 'bypass' }, { id: 'broad', policy: 'bypass' }] });
  assert.equal(e.decide(req('h.example', '/x/y'), NOW).rule, 'first');
  assert.equal(e.decide(req('h.example', '/x/y'), NOW).action, 'deny');
  assert.equal(e.decide(req('h.example', '/z'), NOW).rule, 'broad');
  assert.equal(new AccessPolicy({ rules: [] }).decide(req('h.example', '/z'), NOW).rule, 'default', 'with nothing configured, deny');
  assert.equal(new AccessPolicy({ rules: [], defaultPolicy: 'one_factor' }).decide(req('h.example', '/z'), NOW).action, 'authenticate');
});

test('authentication levels: sign in, step up, or allow', () => {
  const read = (s: Subject | null) => decide(req('app.example.com', '/api/items', { subject: s }));
  assert.deepEqual([read(null).action, read(null).required], ['authenticate', 'one_factor']);
  assert.equal(read({ user: 'x', level: 'none' }).action, 'authenticate');
  assert.equal(read(alice()).action, 'allow');
  assert.equal(read(alice({ level: 'two_factor' })).action, 'allow', 'a stronger sign-in satisfies a weaker rule');
  const write = (s: Subject | null) => decide(req('app.example.com', '/api/items', { method: 'POST', subject: s }));
  assert.equal(write(null).action, 'authenticate');
  const up = write(alice());
  assert.equal(up.action, 'step-up');
  assert.equal(up.rule, 'app-write');
  assert.match(up.reasons.join(' '), /signed in at one_factor but two_factor is needed/);
  assert.equal(write(alice({ level: 'two_factor' })).action, 'allow');
});

test('methods are matched case-insensitively on the request and exactly on the rule', () => {
  assert.equal(decide(req('app.example.com', '/api/x', { method: 'get', subject: alice() })).rule, 'app-read');
  assert.equal(decide(req('app.example.com', '/api/x', { method: 'PATCH', subject: alice() })).rule, 'domain-default', 'PATCH is in neither rule');
  assert.equal(decide(req('any.example.org', '/healthz')).rule, 'health');
  assert.equal(decide(req('any.example.org', '/healthz', { method: 'POST' })).rule, 'default');
  assert.throws(() => new AccessPolicy({ rules: [{ methods: ['get'], policy: 'deny' }] }), /not a method/);
});

test('networks: named lists, CIDR blocks and IPv6; an unknown client address never matches a network rule', () => {
  const admin = (ip: string | undefined, s: Subject | null) => decide(req('admin.example.com', '/', { ...(ip ? { remoteIp: ip } : { remoteIp: undefined as never }), subject: s }));
  const boss = alice({ groups: ['admins'], level: 'two_factor' });
  assert.equal(admin('203.0.113.77', boss).action, 'allow');
  assert.equal(admin('203.0.113.77', boss).rule, 'admin-from-office');
  assert.equal(admin('2001:db8:1::5', boss).rule, 'admin-from-office');
  assert.equal(admin('198.51.100.1', boss).action, 'deny', 'right person, wrong place');
  assert.equal(admin('198.51.100.1', boss).rule, 'admin-closed');
  assert.equal(admin(undefined, boss).rule, 'admin-closed');
  assert.equal(inCidr('203.0.113.255', '203.0.113.0/24'), true);
  assert.equal(inCidr('203.0.114.0', '203.0.113.0/24'), false);
  assert.equal(inCidr('1.2.3.4', 'garbage'), false);
});

test('subject rules: anonymous callers are sent to sign in, then the rule is applied to who they are', () => {
  const at = (s: Subject | null) => decide(req('admin.example.com', '/x', { remoteIp: '203.0.113.5', subject: s }));
  const anon = at(null);
  assert.equal(anon.action, 'authenticate');
  assert.equal(anon.rule, 'admin-from-office');
  assert.match(anon.reasons[0]!, /depends on who the caller is/);
  assert.equal(at(alice({ groups: ['staff'] })).rule, 'admin-closed', 'not an admin: falls through to the next rule');
  assert.equal(at(alice({ groups: ['staff'] })).action, 'deny');
  assert.equal(at(alice({ user: 'root', groups: [], level: 'two_factor' })).action, 'allow', 'the other alternative: user root');
  assert.equal(at(alice({ groups: ['admins'] })).action, 'step-up', 'admins need a second factor');
  assert.equal(decide(req('admin.example.com', '/x', { remoteIp: '198.51.100.1' })).action, 'deny', 'anonymous but outside the network: no subject question is even asked');
});

test('a sign-in older than maxAgeSec must be repeated', () => {
  const boss = (age: number) => alice({ groups: ['admins'], level: 'two_factor', authenticatedAt: NOW - age });
  const at = (s: Subject) => decide(req('admin.example.com', '/x', { remoteIp: '203.0.113.5', subject: s }));
  assert.equal(at(boss(3_599_000)).action, 'allow');
  assert.equal(at(boss(3_601_000)).action, 'authenticate');
  assert.match(at(boss(3_601_000)).reasons.join(' '), /older than 3600 seconds/);
  const missing = at({ user: 'a', groups: ['admins'], level: 'two_factor' });
  assert.equal(missing.action, 'authenticate', 'no sign-in time recorded counts as stale');
});

test('domain defaults and the global default apply when no rule does', () => {
  const d = decide(req('wiki.example.com', '/anything', { subject: alice() }));
  assert.deepEqual([d.rule, d.action, d.policy], ['domain-default', 'allow', 'one_factor']);
  assert.equal(decide(req('wiki.example.com', '/anything')).action, 'authenticate');
  const g = decide(req('unknown.test', '/anything', { subject: alice({ level: 'two_factor' }) }));
  assert.deepEqual([g.rule, g.action], ['default', 'deny'], 'unlisted hosts are denied even to a strongly signed-in person');
});

test('regular expressions on paths match the whole path, and dangerous ones are refused when the policy is built', () => {
  assert.equal(decide(req('x.example.com', '/reports/2024/q-one', { subject: alice() })).rule, 'reports');
  assert.equal(decide(req('x.example.com', '/reports/2024/q-one/extra')).rule, 'domain-default', 'anchored at both ends');
  assert.equal(decide(req('x.example.com', '/reports/24/q')).rule, 'domain-default');
  for (const bad of ['(a+)+$', '(.*)*x', '(a+|b)*c', '(?=x)y', '(x)\\1', 'a'.repeat(201), '([a-z]+){2,}', '((a*))+']) assert.throws(() => checkRegex(bad), AccessPolicyError, bad);
  for (const ok of ['/user/[0-9]+/files', '/a(b|c)d', '/[a-z]+(-[a-z]+)?', '(\\+)x', '[(]+']) assert.doesNotThrow(() => checkRegex(ok), ok);
  assert.throws(() => checkRegex('(unclosed'), /not a valid regular expression/);
  const started = Date.now();
  const e = new AccessPolicy({ rules: [{ pathRegex: '/[a-z]+(/[a-z]+)?', policy: 'bypass' }] });
  e.decide(req('h.example', `/${'a'.repeat(2000)}!`), NOW);
  assert.ok(Date.now() - started < 1000);
});

test('the client address comes from X-Forwarded-For only through proxies you trust', () => {
  const trusted = ['10.0.0.0/8', 'fd00::/8'];
  assert.equal(clientIp('198.51.100.7', '10.0.0.5', trusted), '198.51.100.7');
  assert.equal(clientIp('1.1.1.1, 198.51.100.7, 10.0.0.9', '10.0.0.5', trusted), '198.51.100.7', 'what the client wrote on the left is ignored');
  assert.equal(clientIp('10.0.0.1, 198.51.100.7', '10.0.0.5', trusted), '198.51.100.7', 'a spoofed internal address is behind the real one');
  assert.equal(clientIp('1.1.1.1', '198.51.100.99', trusted), '198.51.100.99', 'an untrusted connection cannot set the header at all');
  assert.equal(clientIp('not-an-ip, 10.0.0.1', '10.0.0.5', trusted), '10.0.0.5', 'garbage falls back to the connecting address');
  assert.equal(clientIp(undefined, '10.0.0.5', trusted), '10.0.0.5');
  assert.equal(clientIp('2001:db8::9, fd00::2', 'fd00::1', trusted), '2001:db8::9');
});

test('explain lists every rule with the first reason it did not match', () => {
  const t = engine.explain(req('app.example.com', '/api/x', { method: 'POST', subject: alice() }));
  assert.deepEqual(t.map((x) => [x.rule, x.matched, x.why]), [
    ['public', false, 'domain did not match'],
    ['health', false, 'path did not match'],
    ['admin-from-office', false, 'domain did not match'],
    ['admin-closed', false, 'domain did not match'],
    ['app-read', false, 'method did not match'],
    ['app-write', true, 'matched'],
    ['reports', false, 'path did not match'],
  ]);
  assert.deepEqual(engine.explain(req('bad host', '/')), []);
});

test('the decision log is bounded, newest first, filterable, and never records a query string', () => {
  const log = new DecisionLog(3);
  for (const [path, subject] of [['/public/a?token=SECRET', null], ['/api/b?x=1', alice()], ['/nope', null], ['/api/c', alice()]] as const) log.record(decide(req(path.startsWith('/public') ? 'www.example.com' : 'app.example.com', path, { subject })));
  assert.equal(log.size, 3);
  const all = log.recent();
  assert.deepEqual(all.map((e) => e.path), ['/api/c', '/nope', '/api/b']);
  assert.ok(!JSON.stringify(all).includes('SECRET') && !JSON.stringify(all).includes('x=1'));
  assert.deepEqual(log.recent(10, { user: 'alice' }).map((e) => e.path), ['/api/c', '/api/b']);
  assert.deepEqual(log.recent(10, { action: 'authenticate' }).map((e) => e.path), ['/nope']);
  assert.equal(log.recent(1)[0]!.at, NOW);
  assert.deepEqual(Object.keys(all[0]!).sort(), ['action', 'at', 'host', 'method', 'path', 'reasons', 'remoteIp', 'rule', 'user']);
  assert.throws(() => new DecisionLog(0), /at least one/);
});

test('bad configurations are refused when the policy is built', () => {
  const bad = (rules: Config['rules'], re: RegExp, networks?: Config['networks']) => assert.throws(() => new AccessPolicy({ rules, ...(networks ? { networks } : {}) }), re);
  bad([{ id: 'a', policy: 'deny' }, { id: 'a', policy: 'deny' }], /two rules are called "a"/);
  bad([{ policy: 'allow' as never }], /not a policy/);
  bad([{ policy: 'bypass', subject: [['user:x']] }], /cannot depend on who/);
  bad([{ policy: 'deny', maxAgeSec: 5 }], /only applies to one_factor and two_factor/);
  bad([{ policy: 'one_factor', maxAgeSec: 0 }], /must be positive/);
  bad([{ path: 'relative', policy: 'deny' }], /must start with "\/"/);
  bad([{ domain: 'a b', policy: 'deny' }], /not a domain pattern/);
  bad([{ networks: ['nowhere'], policy: 'deny' }], /not a network/);
  bad([{ subject: [['everyone']], policy: 'one_factor' }], /must be "user:name" or "group:name"/);
  bad([{ policy: 'deny' }], /not an address/, { office: ['not-an-ip'] });
});

// ---------------------------------------------------------------------------------------------------------------
// Hostile and boundary cases added by the mutation crew.

const BAD_HOSTS = ['[::1]/evil', '[::1]@evil.example', '[::1] x', '[::1]evil', '[::1', '[]', '[zz]', 'good.com:80evil.com', 'ex!ample.com', 'example.com!', 'example.com..', 'a.b..', '..', '.', 'ex ample', 'a\tb', 'host:', 'host:1234567', 'ünicode.example'];

test('hosts: userinfo, slashes, stray characters, bracket tricks and doubled trailing dots are all refused', () => {
  for (const h of BAD_HOSTS) assert.throws(() => normalizeHost(h), AccessPolicyError, JSON.stringify(h));
  assert.throws(() => normalizeHost('A B'), { message: '"A B" is not a host' }, 'the message quotes the original text');
  assert.throws(() => normalizeHost('[::1'), { message: '"[::1" is not a host' });
  assert.throws(() => normalizeHost(''), { message: '"" is not a host' });
  assert.equal(normalizeHost('  www.example.com  '), 'www.example.com', 'surrounding white space is trimmed');
  assert.equal(normalizeHost('Host_1.EXAMPLE.com.:8080'), 'host_1.example.com');
  assert.equal(normalizeHost('[2001:DB8::1]'), '[2001:db8::1]');
  assert.equal(normalizeHost('[::1]:65535'), '[::1]');
  assert.equal(normalizeHost('a'), 'a');
  assert.equal(normalizeHost('xn--bcher-kva.example'), 'xn--bcher-kva.example');
});

test('a host with a trailing dot, a doubled trailing dot or a port cannot step around a rule written for the plain name', () => {
  const e = new AccessPolicy({ rules: [{ id: 'closed', domain: 'admin.example.com', policy: 'deny' }, { id: 'rest', policy: 'bypass' }] });
  for (const host of ['admin.example.com', 'ADMIN.example.com.', 'admin.example.com:443', 'admin.example.com.:443']) assert.equal(e.decide(req(host, '/'), NOW).rule, 'closed', host);
  for (const host of ['admin.example.com..', 'admin.example.com...', 'admin.example.com.:443.', 'admin..example.com']) {
    const d = e.decide(req(host, '/'), NOW);
    assert.equal(d.rule, 'invalid-request', host);
    assert.equal(d.action, 'deny', host);
  }
});

test('paths: length limits sit exactly where they are documented', () => {
  assert.equal(normalizePath('/'.repeat(5000)), null, 'more than 4096 raw characters is refused even if it collapses to "/"');
  assert.equal(normalizePath('/'.repeat(4096)), '/');
  assert.equal(normalizePath(`/${'a'.repeat(2047)}`), `/${'a'.repeat(2047)}`, '2048 characters is allowed');
  assert.equal(normalizePath(`/${'a'.repeat(2048)}`), null, '2049 characters is not');
  assert.equal(normalizePath('/a/../'), '/', 'a trailing slash after climbing out is just the root');
  assert.equal(normalizePath('/a/b/../'), '/a/', 'a trailing slash survives when something is left');
  assert.equal(normalizePath('/a/./'), '/a/');
  assert.equal(normalizePath('/a/.'), '/a');
  assert.equal(normalizePath('/a/..'), '/');
  assert.equal(normalizePath('?x=1'), null);
  assert.equal(normalizePath('/%7e'), '/~');
  assert.equal(normalizePath('/a%3Fb'), '/a?b', 'an encoded question mark is data, not a query');
});

test('paths: dot segments in any encoding, double encoding and encoded separators never reach a match', () => {
  const direct = ['/public/..', '/public/%2e%2e', '/public/%2E%2E', '/public/.%2e', '/public/%2e.', '/public/./..'];
  for (const p of direct) assert.equal(normalizePath(p), '/', p);
  const refused = ['/public/%252e%252e/admin', '/public/%252E%252E/admin', '/public/%252e./admin', '/public/.%252e/admin', '/public/%252e/admin', '/public/%2e%2e%2fadmin', '/public/%2e%2e%5cadmin', '/public/%252f/admin', '/public/%255c/admin', '/public/%2500', '/public/%u002e%u002e/admin', '/public/%c0%ae%c0%ae/admin', '/public/%e0%80%ae/admin'];
  for (const p of refused) assert.equal(normalizePath(p), null, p);
  assert.equal(normalizePath('/100%25'), '/100%', 'a literal percent sign is still fine');
  assert.equal(normalizePath('/a%252Bb'), '/a%2Bb', 'other double-encoded characters are plain text');
  const e = new AccessPolicy({ rules: [{ id: 'public', path: '/public/*', policy: 'bypass' }] });
  for (const p of ['/public/%252e%252e/admin', '/public/..%252fadmin', '/public/%2e%2e/%2e%2e/admin']) assert.notEqual(e.decide(req('h.example', p), NOW).rule, 'public', p);
});

test('IPv4: strict dotted quads only, octets 0 to 255, no leading zeros, no extra parts', () => {
  assert.equal(inCidr('1.2.3.4', '1.2.3.4'), true, 'a bare address matches itself');
  assert.equal(inCidr('1.2.3.5', '1.2.3.4'), false);
  assert.equal(inCidr('255.255.255.255', '255.255.255.255/32'), true);
  assert.equal(inCidr('0.0.0.0', '0.0.0.0/0'), true);
  assert.equal(inCidr('1.2.3.4', '0.0.0.0/0'), true);
  assert.equal(inCidr('1.2.3.4', '1.2.3.4/32'), true, '/32 is the whole address');
  assert.equal(inCidr('1.2.3.5', '1.2.3.4/32'), false);
  assert.equal(inCidr('1.2.3.5', '1.2.3.4/31'), true);
  assert.equal(inCidr('1.2.3.6', '1.2.3.4/31'), false);
  for (const a of ['256.0.0.1', '1.2.3.256', '1.2.3.999', '1.2.3', '1.2.3.4.5', 'x1.2.3.4', '1.2.3.4x', ' 1.2.3.4', '1.2.3.4 ', '1.2.3.-4', '01.2.3.4', '1.02.3.4', '010.0.0.1', '1.2.3.04', '1..3.4', '1.2.3.', '0x7f.0.0.1', '2130706433', '٣.٣.٣.٣']) assert.equal(inCidr(a, '0.0.0.0/0'), false, JSON.stringify(a));
  for (const c of ['010.0.0.0/8', '10.0.0.0/8/8', '10.0.0.0/', '10.0.0.0/abc', '10.0.0.0/8x', 'x8/8', '10.0.0.0/-1', '10.0.0.0/33', '10.0.0.0/ 8', '10.0.0.0/1.5', '10.0.0.0//8', '/8', '']) assert.equal(inCidr('10.1.2.3', c), false, JSON.stringify(c));
  assert.equal(inCidr('10.1.2.3', '10.0.0.0/08'), true, 'a prefix length of 08 is just 8');
  assert.equal(inCidr('10.1.2.3', '10.0.0.0/8'), true);
  assert.equal(inCidr('11.1.2.3', '10.0.0.0/8'), false);
});

test('IPv6: full, compressed and mixed forms agree; malformed ones never match', () => {
  assert.equal(inCidr('2001:db8::1', '2001:db8:0:0:0:0:0:1'), true);
  assert.equal(inCidr('2001:DB8::1', '2001:db8::1'), true, 'case does not matter');
  assert.equal(inCidr('2001:db8::1', '2001:db8:0:0:0:0:1:1'), false);
  assert.equal(inCidr('1::8', '1:0:0:0:0:0:0:8/128'), true);
  assert.equal(inCidr('1::8', '1:0:0:0:0:0:1:8/128'), false);
  assert.equal(inCidr('::1', '::1/128'), true);
  assert.equal(inCidr('::1', '::/128'), false);
  assert.equal(inCidr('::', '::/128'), true);
  assert.equal(inCidr('::', '0:0:0:0:0:0:0:0/128'), true);
  assert.equal(inCidr('1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7:8'), true, 'eight groups need no ::');
  assert.equal(inCidr('1:2:3:4:5:6:7::', '1:2:3:4:5:6:7:0/128'), true, ':: may stand for a single zero group');
  assert.equal(inCidr('::2:3:4:5:6:7:8', '0:2:3:4:5:6:7:8/128'), true);
  assert.equal(inCidr('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff/128'), true);
  assert.equal(inCidr('2001:db8:1::5', '2001:db8:1::/48'), true);
  assert.equal(inCidr('2001:db8:2::5', '2001:db8:1::/48'), false);
  assert.equal(inCidr('2001:db8:1:ffff::', '2001:db8:1::/48'), true);
  assert.equal(inCidr('::1', '::/0'), true);
  assert.equal(inCidr('::1', '::1/129'), false);
  assert.equal(inCidr('::1', '::1/abc'), false);
  const malformed = ['1::2::3', '1:2:3', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7:8::', '1:2:3:4:5:6:7:12345', ':::', '1:::2', '12345::', 'g::1', '::g', '1:2:3:4:5:6:7:1.2', '1.2:2:3:4:5:6:7:8', '::1.2.3', '::1.2.3.4.5', '::1.2.3.4:5', '1.2.3.4::', '::1.2.3.256', '::f1.2.3.4', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:', 'fe80::1%eth0', '[::1]', '::1 ', ' ::1', 'abc', '1234', 'abcd:', ':'];
  for (const a of malformed) assert.equal(inCidr(a, '::/0'), false, JSON.stringify(a));
  for (const c of ['1::2::3/64', '::g/64', '1:2:3/64', '::1/64/64']) assert.equal(inCidr('::1', c), false, c);
});

test('IPv4 inside IPv6: the dotted tail is read as two groups, and a mapped address is judged as the IPv4 address it carries', () => {
  assert.equal(inCidr('::ffff:192.168.100.200', '::ffff:c0a8:64c8/128'), true);
  assert.equal(inCidr('::ffff:255.255.255.255', '::ffff:ffff:ffff/128'), true);
  assert.equal(inCidr('::ffff:0.0.0.1', '::ffff:0:1/128'), true);
  assert.equal(inCidr('::1.2.3.4', '::102:304/128'), true);
  assert.equal(inCidr('::ffff:192.168.100.200', '::ffff:c0a8:64c9/128'), false);
  assert.equal(inCidr('::ffff:10.1.2.3', '10.0.0.0/8'), true, 'a mapped client address cannot step around an IPv4 rule');
  assert.equal(inCidr('::ffff:a01:203', '10.0.0.0/8'), true, 'in hex form too');
  assert.equal(inCidr('::ffff:11.1.2.3', '10.0.0.0/8'), false);
  assert.equal(inCidr('::ffff:10.1.2.3', '10.1.2.3'), true);
  assert.equal(inCidr('::fffe:10.1.2.3', '10.0.0.0/8'), false, 'only the ::ffff:0:0/96 block is a mapped address');
  assert.equal(inCidr('1::ffff:10.1.2.3', '10.0.0.0/8'), false);
  assert.equal(inCidr('10.1.2.3', '::/0'), false, 'an IPv4 address is not inside an IPv6 block');
  assert.equal(inCidr('10.1.2.3', '::ffff:0:0/96'), false);
  assert.equal(inCidr('::1', '0.0.0.0/0'), false);
});

test('a mapped IPv6 address cannot slip past an IPv4 deny rule', () => {
  const e = new AccessPolicy({ rules: [{ id: 'block', networks: ['10.0.0.0/8'], policy: 'deny' }, { id: 'rest', policy: 'bypass' }] });
  for (const ip of ['10.9.9.9', '::ffff:10.9.9.9', '::ffff:a09:909']) assert.equal(e.decide(req('h.example', '/', { remoteIp: ip }), NOW).rule, 'block', ip);
  assert.equal(e.decide(req('h.example', '/', { remoteIp: '::ffff:11.9.9.9' }), NOW).rule, 'rest');
});

test('network rules: literal blocks, bare addresses and named lists work together; validation checks the prefix length', () => {
  const e = new AccessPolicy({ networks: { office: ['203.0.113.0/24'] }, rules: [{ id: 'in', networks: ['office', '198.51.100.0/24', '192.0.2.7', '2001:db8::/32'], policy: 'bypass' }] });
  const at = (ip: string) => e.decide(req('h.example', '/', { remoteIp: ip }), NOW).rule;
  assert.equal(at('203.0.113.9'), 'in', 'in the named list');
  assert.equal(at('198.51.100.9'), 'in', 'in a literal block that is not the first entry');
  assert.equal(at('192.0.2.7'), 'in', 'a bare address');
  assert.equal(at('2001:db8::5'), 'in');
  assert.equal(at('192.0.2.8'), 'default');
  assert.equal(at('8.8.8.8'), 'default');
  const only = new AccessPolicy({ rules: [{ id: 'lit', networks: ['10.0.0.0/8'], policy: 'bypass' }] });
  assert.equal(only.decide(req('h.example', '/', { remoteIp: '10.2.3.4' }), NOW).rule, 'lit', 'literal networks need no networks section');
  const bad = (networks: string[], re: RegExp) => assert.throws(() => new AccessPolicy({ rules: [{ networks, policy: 'deny' }] }), re);
  for (const n of ['10.0.0.0/33', '10.0.0.0/abc', '10.0.0.0/', '::1/129', '10.0.0.0/8/8', '010.0.0.0/8', 'nowhere/8', '10.0.0.0/-1']) bad([n], /not a network/);
  assert.throws(() => new AccessPolicy({ rules: [], networks: { office: ['10.0.0.0/33'] } }), /not an address or CIDR block/);
  assert.throws(() => new AccessPolicy({ rules: [], networks: { office: ['10.0.0.0/8/8'] } }), /office/);
  assert.doesNotThrow(() => new AccessPolicy({ rules: [{ networks: ['10.0.0.0/32', '::/0', '::1/128', '0.0.0.0/0'], policy: 'deny' }] }));
});

test('a network name that is only an inherited object property is not a network', () => {
  for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
    assert.throws(() => new AccessPolicy({ rules: [{ networks: [name], policy: 'deny' }] }), /not a network/, name);
    assert.throws(() => new AccessPolicy({ networks: { office: ['10.0.0.0/8'] }, rules: [{ networks: [name], policy: 'deny' }] }), /not a network/, name);
  }
  const e = new AccessPolicy({ networks: { constructor: ['10.0.0.0/8'] }, rules: [{ id: 'own', networks: ['constructor'], policy: 'bypass' }] });
  assert.equal(e.decide(req('h.example', '/', { remoteIp: '10.1.1.1' }), NOW).rule, 'own', 'a list that really is named that works');
});

test('the client address: only trusted proxies are skipped, empty hops are ignored, an all-trusted chain gives its first entry', () => {
  const trusted = ['10.0.0.0/8'];
  assert.equal(clientIp('198.51.100.7,', '10.0.0.5', trusted), '198.51.100.7', 'a trailing comma is an empty hop, not garbage');
  assert.equal(clientIp(',198.51.100.7, ,10.0.0.1', '10.0.0.5', trusted), '198.51.100.7');
  assert.equal(clientIp('10.0.0.1, 10.0.0.2', '10.0.0.5', trusted), '10.0.0.1', 'every hop is a trusted proxy');
  assert.equal(clientIp('junk', '10.0.0.5', trusted), '10.0.0.5');
  assert.equal(clientIp('', '10.0.0.5', trusted), '10.0.0.5');
  assert.equal(clientIp('198.51.100.7', '10.0.0.5', []), '10.0.0.5', 'no trusted proxies: the header is never read');
  assert.equal(clientIp('198.51.100.7', 'not an ip', trusted), 'not an ip');
  assert.equal(clientIp('198.51.100.7, 010.0.0.1', '10.0.0.5', trusted), '10.0.0.5', 'an octal-looking hop is garbage, never "trusted"');
  assert.equal(clientIp('198.51.100.7, ::ffff:10.0.0.1', '10.0.0.5', trusted), '198.51.100.7', 'a mapped hop is the proxy it carries');
  assert.equal(clientIp('1.1.1.1', '::ffff:10.0.0.5', trusted), '1.1.1.1', 'a mapped connecting address is the proxy it carries');
});

test('path globs: stars match across slashes, in order, without overlapping the parts', () => {
  const m = (pattern: string, path: string) => new AccessPolicy({ rules: [{ id: 'g', path: pattern, policy: 'bypass' }] }).decide(req('h.example', path), NOW).rule === 'g';
  assert.equal(m('/a/*/c', '/a/b/c'), true);
  assert.equal(m('/a/*/c', '/a/b/b/c'), true, 'a star crosses slashes');
  assert.equal(m('/a/*/c', '/a/c'), false);
  assert.equal(m('/x/*/y/*/z', '/x/1/y/2/z'), true);
  assert.equal(m('/x/*/y/*/z', '/x/1/z'), false, 'the middle part must be there');
  assert.equal(m('/x/*/y/*/z', '/x/1/y/z'), false);
  assert.equal(m('/a*b*c', '/aXbYc'), true);
  assert.equal(m('/a*b*c', '/abc'), true);
  assert.equal(m('/a*b*c', '/ac'), false);
  assert.equal(m('/a*b*c', '/aXcYb'), false, 'parts in the wrong order');
  assert.equal(m('/a*b*c', '/aXbc'), true);
  assert.equal(m('/a*b*c', '/ab'), false);
  assert.equal(m('/a*b', '/ab'), true, 'a star may match nothing');
  assert.equal(m('/a*b', '/aXb'), true);
  assert.equal(m('/a*b', '/aXc'), false);
  assert.equal(m('/a*ab', '/ab'), false, 'the end part cannot reuse the start');
  assert.equal(m('/a*ab', '/aab'), true);
  assert.equal(m('/*x*x', '/x'), false, 'nor can it reuse a middle part');
  assert.equal(m('/*x*x', '/xx'), true);
  assert.equal(m('/*x*x', '/axbx'), true);
  assert.equal(m('/a*', '/a'), true);
  assert.equal(m('/a*', '/abc/d'), true);
  assert.equal(m('/a*', '/b'), false);
  assert.equal(m('*', '/anything/at/all'), true);
  assert.equal(m('/exact', '/exact'), true);
  assert.equal(m('/exact', '/exac'), false, 'an exact path is not a prefix of itself');
  assert.equal(m('/healthz', '/health'), false, 'an exact path does not also match its own truncation');
  assert.equal(m('/healthz', '/healthz/'), false);
  assert.equal(m('/healthz', '/healthzz'), false);
  assert.equal(m('/api/*', '/api'), true, '"/api/*" also covers "/api"');
  assert.equal(m('/api/*', '/api/'), true);
  assert.equal(m('/api/*', '/apix'), false);
  assert.equal(m('/api/*', '/ap'), false);
  assert.equal(m('/api*', '/ap'), false);
  assert.equal(m('/*.png', '/a/b.png'), true);
  assert.equal(m('/*.png', '/a/b.pngx'), false);
  assert.equal(m('/*.png', '/a/b.PNG'), false, 'paths are case sensitive');
});

test('host patterns: "*" is any host, "*.x" is any subdomain, an exact name is not a suffix match', () => {
  const m = (pattern: string | string[], host: string) => new AccessPolicy({ rules: [{ id: 'd', domain: pattern, policy: 'bypass' }] }).decide(req(host, '/'), NOW).rule === 'd';
  assert.equal(m('*', 'anything.example'), true);
  assert.equal(m('*', 'localhost'), true);
  assert.equal(m('www.example.com', 'www.example.com'), true);
  assert.equal(m('www.example.com', 'awww.example.com'), false, 'an exact name is not a suffix');
  assert.equal(m('www.example.com', 'ww.example.com'), false);
  assert.equal(m('www.example.com', 'www.example.com.evil.net'), false);
  assert.equal(m('WWW.Example.COM', 'www.example.com'), true, 'patterns are case-insensitive too');
  assert.equal(m('*.example.com', 'a.example.com'), true);
  assert.equal(m('*.example.com', 'a.b.example.com'), true);
  assert.equal(m('*.example.com', 'example.com'), false);
  assert.equal(m('*.example.com', 'aexample.com'), false, 'the dot is part of the suffix');
  assert.equal(m('*.example.com', 'a.example.com.evil.net'), false);
  assert.equal(m('*.example.com', 'a.example.org'), false);
  assert.equal(m(['a.example.com', 'b.example.com'], 'a.example.com'), true, 'any one of the listed domains');
  assert.equal(m(['a.example.com', 'b.example.com'], 'b.example.com'), true);
  assert.equal(m(['a.example.com', 'b.example.com'], 'c.example.com'), false);
  const dd = new AccessPolicy({ rules: [], domains: [{ domain: ['a.example.com', 'b.example.com'], policy: 'bypass' }], defaultPolicy: 'deny' });
  assert.equal(dd.decide(req('a.example.com', '/'), NOW).rule, 'domain-default', 'a domain default may list several domains');
  assert.equal(dd.decide(req('b.example.com', '/'), NOW).rule, 'domain-default');
  assert.equal(dd.decide(req('c.example.com', '/'), NOW).rule, 'default');
});

test('regular expressions that can backtrack catastrophically are refused, whatever shape the repetition takes', () => {
  const refused = ['(a|aa)+', '(a|a)*', '(a|aa)*b', '(a|a?)+', '(\\w|\\d)+x', '(x|x)+', '(.|a)*', '(a+)+', '(a*)*', '(a+|b)*c', '(.*a){20}x', '([a-z]+){2,}', '((a*))+', '(a+){1,2}', '(a+){10,20}', '(a+){,5}', '(a+){1000000000,}', '(a+){1,100000000000}', '(a+)+?', '(?:a+)+', '(?:a|aa)+', '(a{2,5})+', '(a{2,})+', '(x(a|aa)+)+', '(b|(a|aa)+)*', '(?:(?:a+))*', '(a+)*b', '(a*)+', '(a+)*', '(a|b|ab)+', '(?=x)y', '(?!x)y', '(?<=x)y', '(?<!x)y', '(?<n>a)', '(x)\\1', '(x)\\k<n>', 'a'.repeat(201)];
  for (const re of refused) assert.throws(() => checkRegex(re), AccessPolicyError, re);
  assert.throws(() => checkRegex('a'.repeat(201)), { message: 'a path regular expression may be at most 200 characters' });
  assert.throws(() => checkRegex('(?=x)y'), { message: '"(?=x)y": lookarounds and back-references are not allowed' });
  assert.throws(() => checkRegex('(a+)+'), { message: '"(a+)+": a repeated group that itself repeats can take exponential time' });
  assert.throws(() => checkRegex('(a|aa)+'), /exponential/);
  assert.throws(() => checkRegex('(a+){10,20}'), /exponential/);
  assert.throws(() => checkRegex('(a+){1,2}'), /exponential/);
  assert.throws(() => checkRegex('(a+){1000000000,}'), /exponential/);
  const accepted = ['a'.repeat(200), '/user/[0-9]+/files', '/a(b|c)d', '/(a|b)', '(a|b)', '(ab)+', '(ab)*', '(a)+', '(ab){2}', '(a|b){2}', '((a)b)+', '(a(b)c)*', '(a+)b+', '(a+)b', '(a+)?', '(a+)', '(a|b)c+', '(\\+)x', '(\\+)+', '\\(a+\\)+', '\\(a+\\)', '\\\\x+', '[(]+', '[)]+', '([+])+', '([*])*', '([(])+', '[+](a)+', '([a-z])+', '(?:ab)+', '(?:a|b)', '/[a-z]+(-[a-z]+)?', '/[a-z]+(/[a-z]+)?', '\\p{L}+', '[\\p{L}\\d]+', '/a.b', '(x{2})?y'];
  for (const re of accepted) assert.doesNotThrow(() => checkRegex(re), re);
  assert.throws(() => checkRegex('a\\-b'), /not a valid regular expression/, 'the pattern is compiled in unicode mode, where an unnecessary escape is an error');
  assert.throws(() => checkRegex('a)+'), { message: '"a)+" is not a valid regular expression' });
  assert.throws(() => checkRegex('(a'), /not a valid regular expression/);
  assert.throws(() => checkRegex('[a'), /not a valid regular expression/);
  assert.throws(() => checkRegex('a**'), /not a valid regular expression/);
  assert.throws(() => checkRegex('(a+)b)+'), /not a valid regular expression/);
});

test('an accepted regular expression holds up against a hostile path: the work stays small', () => {
  const hostile = `/${'a'.repeat(2000)}!`;
  for (const pathRegex of ['/(a|b)+', '/[a-z]+(/[a-z]+)?', '/(ab)*c', '/a+b*']) {
    const e = new AccessPolicy({ rules: [{ pathRegex, policy: 'bypass' }] });
    const t = process.hrtime.bigint();
    e.decide(req('h.example', hostile), NOW);
    assert.ok(process.hrtime.bigint() - t < 500_000_000n, pathRegex);
  }
  assert.throws(() => new AccessPolicy({ rules: [{ pathRegex: '/(a|aa)+$', policy: 'bypass' }] }), AccessPolicyError);
});

test('regular expressions are unicode aware and anchored at both ends', () => {
  const e = new AccessPolicy({ rules: [{ id: 'emoji', pathRegex: '/e/.', policy: 'bypass' }, { id: 'letters', pathRegex: '/l/\\p{L}+', policy: 'bypass' }] });
  assert.equal(e.decide(req('h.example', '/e/%F0%9F%98%80'), NOW).rule, 'emoji', '"." is one code point, not half a surrogate pair');
  assert.equal(e.decide(req('h.example', '/l/%C3%A9t%C3%A9'), NOW).rule, 'letters');
  assert.equal(e.decide(req('h.example', '/l/1'), NOW).rule, 'default');
  assert.equal(e.decide(req('h.example', '/e/ab'), NOW).rule, 'default');
  assert.equal(e.decide(req('h.example', '/x/e/a'), NOW).rule, 'default');
});

test('unnamed rules are called rule-1, rule-2 and so on', () => {
  const e = new AccessPolicy({ rules: [{ path: '/a', policy: 'bypass' }, { path: '/b', policy: 'deny' }, { id: 'named', path: '/c', policy: 'bypass' }, { path: '/d', policy: 'bypass' }] });
  assert.deepEqual(['/a', '/b', '/c', '/d'].map((p) => e.decide(req('h.example', p), NOW).rule), ['rule-1', 'rule-2', 'named', 'rule-4']);
  assert.deepEqual(e.explain(req('h.example', '/a')).map((t) => t.rule), ['rule-1', 'rule-2', 'named', 'rule-4']);
  assert.throws(() => new AccessPolicy({ rules: [{ policy: 'deny' }, { id: 'rule-1', policy: 'deny' }] }), /two rules are called "rule-1"/);
  assert.throws(() => new AccessPolicy({ rules: [{ policy: 'deny' }, { policy: 'deny' }, { id: 'rule-2', policy: 'deny' }] }), /two rules are called "rule-2"/);
});

test('the configuration checks that matter for safety', () => {
  const bad = (rules: Config['rules'], re: RegExp) => assert.throws(() => new AccessPolicy({ rules }), re);
  bad([{ policy: 'bypass', maxAgeSec: 5 }], /only applies to one_factor and two_factor/);
  bad([{ policy: 'deny', maxAgeSec: 5 }], /only applies to one_factor and two_factor/);
  bad([{ policy: 'one_factor', maxAgeSec: -1 }], /must be positive/);
  bad([{ policy: 'one_factor', maxAgeSec: Number.NaN }], /must be positive/);
  assert.doesNotThrow(() => new AccessPolicy({ rules: [{ policy: 'one_factor', maxAgeSec: 1 }, { policy: 'two_factor', maxAgeSec: 0.5 }] }));
  bad([{ methods: ['GET1'], policy: 'deny' }], /not a method/);
  bad([{ methods: ['1GET'], policy: 'deny' }], /not a method/);
  bad([{ methods: ['GET '], policy: 'deny' }], /not a method/);
  bad([{ methods: [''], policy: 'deny' }], /not a method/);
  bad([{ subject: [['xuser:a']], policy: 'one_factor' }], /must be "user:name"/);
  bad([{ subject: [['user:a\nb']], policy: 'one_factor' }], /must be "user:name"/);
  bad([{ subject: [['user:']], policy: 'one_factor' }], /must be "user:name"/);
  bad([{ subject: [['users:a']], policy: 'one_factor' }], /must be "user:name"/);
  bad([{ subject: [['group:']], policy: 'one_factor' }], /must be "user:name"/);
  bad([{ subject: [['user:a', 'bad']], policy: 'one_factor' }], /must be "user:name"/);
  bad([{ domain: 'a_b.example', policy: 'deny' }], /not a domain pattern/);
  bad([{ domain: '*example.com', policy: 'deny' }], /not a domain pattern/);
  bad([{ domain: '**', policy: 'deny' }], /not a domain pattern/);
  bad([{ domain: 'a/b', policy: 'deny' }], /not a domain pattern/);
  bad([{ domain: '', policy: 'deny' }], /not a domain pattern/);
  bad([{ domain: ['ok.example', 'a b'], policy: 'deny' }], /not a domain pattern/);
  bad([{ path: ['/ok', 'nope'], policy: 'deny' }], /must start with "\/"/);
  bad([{ path: '', policy: 'deny' }], /must start with "\/"/);
  bad([{ pathRegex: '(a+)+', policy: 'deny' }], /exponential/);
  bad([{ pathRegex: ['/ok', '(a|aa)+'], policy: 'deny' }], /exponential/);
  assert.throws(() => new AccessPolicy({ rules: [{ policy: 'one_factor', id: 'x' }], domains: [{ domain: 'a.example', policy: 'allow' as never }] }), { message: 'domain default: "allow" is not a policy' });
  assert.throws(() => new AccessPolicy({ rules: [], domains: [{ domain: 'a b', policy: 'deny' }] }), /domain default: "a b" is not a domain pattern/);
  assert.throws(() => new AccessPolicy({ rules: [{ id: 'x', policy: 'nope' as never }] }), { message: 'x: "nope" is not a policy' });
  assert.doesNotThrow(() => new AccessPolicy({ rules: [{ path: '*', policy: 'bypass' }, { domain: '*', policy: 'bypass' }] }));
  assert.doesNotThrow(() => new AccessPolicy({ rules: [{ methods: ['GET', 'M-SEARCH'.replace('-', '')], policy: 'bypass' }] }));
  assert.equal(new AccessPolicy({ rules: [{ path: '*', policy: 'bypass' }] }).decide(req('h.example', '/any/thing'), NOW).action, 'allow');
});

test('subject rules: every part of an alternative must hold, and any alternative will do', () => {
  const e = new AccessPolicy({ rules: [{ id: 'both', subject: [['group:admins', 'user:root'], ['user:alice', 'group:staff', 'group:oncall']], policy: 'one_factor' }, { id: 'rest', policy: 'deny' }] });
  const at = (s: Subject) => e.decide(req('h.example', '/', { subject: s }), NOW).rule;
  assert.equal(at({ user: 'root', groups: ['admins'], level: 'one_factor' }), 'both');
  assert.equal(at({ user: 'bob', groups: ['admins'], level: 'one_factor' }), 'rest', 'the group alone is not enough');
  assert.equal(at({ user: 'root', groups: [], level: 'one_factor' }), 'rest', 'the user alone is not enough');
  assert.equal(at({ user: 'alice', groups: ['staff', 'oncall'], level: 'one_factor' }), 'both');
  assert.equal(at({ user: 'alice', groups: ['staff'], level: 'one_factor' }), 'rest');
  assert.equal(at({ user: 'Alice', groups: ['staff', 'oncall'], level: 'one_factor' }), 'rest', 'names are case sensitive');
  assert.equal(at({ user: 'alice', level: 'one_factor' }), 'rest', 'no groups at all');
  assert.equal(at({ user: 'x', groups: ['group:admins'], level: 'one_factor' }), 'rest', 'a group literally called "group:admins" is not "admins"');
});

test('explain gives the first reason each rule failed, with the exact wording', () => {
  const e = new AccessPolicy({
    networks: { office: ['203.0.113.0/24'] },
    rules: [
      { id: 'by-net', domain: 'a.example', networks: ['office'], policy: 'bypass' },
      { id: 'by-subject', domain: 'a.example', subject: [['user:alice']], policy: 'one_factor' },
      { id: 'by-method', methods: ['POST'], policy: 'bypass' },
      { id: 'by-path', path: '/zzz', policy: 'bypass' },
      { id: 'by-regex', pathRegex: '/r[0-9]', policy: 'bypass' },
    ],
  });
  const why = (r: AccessRequest) => e.explain(r).map((t) => [t.rule, t.matched, t.why]);
  assert.deepEqual(why(req('a.example', '/x', { remoteIp: undefined as never })), [
    ['by-net', false, 'the client address is unknown, so networks cannot match'],
    ['by-subject', false, 'depends on who the caller is'],
    ['by-method', false, 'method did not match'],
    ['by-path', false, 'path did not match'],
    ['by-regex', false, 'path did not match'],
  ]);
  assert.deepEqual(why(req('a.example', '/r1', { remoteIp: '8.8.8.8', subject: alice({ user: 'bob' }) })), [
    ['by-net', false, 'network did not match'],
    ['by-subject', false, 'subject did not match'],
    ['by-method', false, 'method did not match'],
    ['by-path', false, 'path did not match'],
    ['by-regex', true, 'matched'],
  ]);
  assert.deepEqual(why(req('a.example', '/zzz', { remoteIp: '203.0.113.1', subject: alice({ user: 'alice' }), method: 'post' })).map((x) => x[1]), [true, true, true, true, false]);
  assert.deepEqual(why(req('other.example', '/x', { remoteIp: '203.0.113.1' })).slice(0, 2), [['by-net', false, 'domain did not match'], ['by-subject', false, 'domain did not match']]);
  assert.deepEqual(e.explain(req('a.example', '/%zz')), [], 'an unmatchable path explains nothing');
  assert.deepEqual(e.explain(req('a..example', '/x')), []);
});

test('decisions state their reasons in full', () => {
  const e = new AccessPolicy({ rules: [{ id: 'r1', path: '/one', policy: 'one_factor' }, { id: 'r2', path: '/two', policy: 'two_factor', maxAgeSec: 60 }, { id: 'r3', path: '/no', policy: 'deny' }, { id: 'r4', path: '/open', policy: 'bypass' }, { id: 'r5', path: '/who', subject: [['user:alice']], policy: 'two_factor' }, { id: 'r6', path: '/denywho', subject: [['user:mallory']], policy: 'deny' }], domains: [{ domain: 'wiki.example', policy: 'one_factor' }, { domain: 'void.example', policy: 'deny' }], defaultPolicy: 'deny' });
  const d = (path: string, over: Partial<AccessRequest> = {}, host = 'h.example') => e.decide(req(host, path, over), NOW);
  assert.deepEqual(d('/no').reasons, ['matched r3', 'policy is deny']);
  assert.deepEqual([d('/no').action, d('/no').policy, d('/no').required], ['deny', 'deny', 'deny']);
  assert.deepEqual(d('/open').reasons, ['matched r4', 'policy is bypass: no sign-in needed']);
  assert.deepEqual(d('/one').reasons, ['matched r1', 'needs one_factor; the caller is not signed in']);
  assert.deepEqual(d('/one', { subject: { user: 'x', level: 'none' } }).reasons, ['matched r1', 'needs one_factor; the caller is not signed in']);
  assert.deepEqual(d('/one', { subject: alice() }).reasons, ['matched r1', 'signed in as alice at one_factor, which meets one_factor']);
  assert.deepEqual(d('/two', { subject: alice() }).reasons, ['matched r2', 'signed in at one_factor but two_factor is needed'], 'a recent one-factor sign-in needs a step up');
  assert.deepEqual([d('/two', { subject: alice() }).action, d('/two', { subject: alice() }).required], ['step-up', 'two_factor']);
  assert.deepEqual(d('/two', { subject: alice({ level: 'two_factor', authenticatedAt: NOW - 61_000 }) }).reasons, ['matched r2', 'the sign-in is older than 60 seconds; sign in again']);
  assert.equal(d('/two', { subject: alice({ level: 'two_factor', authenticatedAt: NOW - 60_000 }) }).action, 'allow', 'exactly maxAgeSec old is still fresh');
  assert.equal(d('/two', { subject: alice({ level: 'two_factor', authenticatedAt: NOW - 60_001 }) }).action, 'authenticate');
  assert.deepEqual(d('/nowhere', {}, 'wiki.example').reasons, ['no rule matched; the default for wiki.example applies', 'needs one_factor; the caller is not signed in']);
  assert.deepEqual(d('/nowhere', {}, 'void.example').reasons, ['no rule matched; the default for void.example applies', 'policy is deny']);
  assert.deepEqual(d('/nowhere').reasons, ['no rule or domain default matched; the global default applies', 'policy is deny']);
  assert.deepEqual(new AccessPolicy({ rules: [] }).decide(req('h.example', '/'), NOW).reasons, ['no rule or domain default matched; the global default applies', 'policy is deny']);
  assert.deepEqual([new AccessPolicy({ rules: [] }).decide(req('h.example', '/'), NOW).action, new AccessPolicy({ rules: [] }).decide(req('h.example', '/'), NOW).policy], ['deny', 'deny']);
  assert.equal(new AccessPolicy({ rules: [], defaultPolicy: 'bypass' }).decide(req('h.example', '/'), NOW).action, 'allow');
  const bad = d('/%2f');
  assert.deepEqual([bad.action, bad.policy, bad.required, bad.rule], ['deny', 'deny', 'deny', 'invalid-request']);
  assert.equal(bad.reasons.length, 1);
  assert.match(bad.reasons[0]!, /^the host or path cannot be matched safely: encoded slash, backslash, NUL, broken escape, control character or oversize$/);
  assert.deepEqual(d('/one', { subject: { user: 'x', level: 'two_factor' } }).required, 'one_factor');
  assert.equal(d('/two').required, 'two_factor');
  assert.equal(d('/open').required, 'none');
});

test('an anonymous caller who meets a rule that depends on who they are is asked for the sign-in that rule needs', () => {
  const e = new AccessPolicy({ rules: [{ id: 'strong', path: '/s', subject: [['user:alice']], policy: 'two_factor' }, { id: 'weak', path: '/w', subject: [['user:alice']], policy: 'one_factor' }, { id: 'ban', path: '/b', subject: [['user:mallory']], policy: 'deny' }] });
  const s = e.decide(req('h.example', '/s'), NOW);
  assert.deepEqual([s.action, s.policy, s.required, s.rule], ['authenticate', 'two_factor', 'two_factor', 'strong']);
  assert.deepEqual(s.reasons, ['strong depends on who the caller is; sign in first']);
  const w = e.decide(req('h.example', '/w'), NOW);
  assert.deepEqual([w.action, w.policy, w.required], ['authenticate', 'one_factor', 'one_factor']);
  const b = e.decide(req('h.example', '/b'), NOW);
  assert.deepEqual([b.action, b.policy, b.required], ['authenticate', 'one_factor', 'one_factor'], 'a deny rule cannot ask for a deny-level sign-in: any sign-in will do to find out who it is');
  assert.equal(e.decide(req('h.example', '/b', { subject: alice({ user: 'mallory' }) }), NOW).action, 'deny');
  assert.equal(e.decide(req('h.example', '/b', { subject: alice() }), NOW).rule, 'default', 'someone else falls through');
});

test('a sign-in time that is not a real number counts as stale', () => {
  const e = new AccessPolicy({ rules: [{ id: 'fresh', policy: 'one_factor', maxAgeSec: 60 }] });
  const at = (authenticatedAt: number | undefined) => e.decide(req('h.example', '/', { subject: { user: 'a', level: 'two_factor', ...(authenticatedAt === undefined ? {} : { authenticatedAt }) } }), NOW).action;
  assert.equal(at(NOW - 1000), 'allow');
  assert.equal(at(NOW), 'allow');
  assert.equal(at(Number.NaN), 'authenticate');
  assert.equal(at(Number.NEGATIVE_INFINITY), 'authenticate');
  assert.equal(at(undefined), 'authenticate');
  assert.equal(at(NOW - 61_000), 'authenticate');
});

test('an unknown sign-in level never satisfies a rule', () => {
  const e = new AccessPolicy({ rules: [{ policy: 'one_factor' }] });
  for (const level of ['admin', '__proto__', 'constructor', '', 'ONE_FACTOR']) assert.equal(e.decide(req('h.example', '/', { subject: { user: 'a', level: level as never } }), NOW).action, 'step-up', level);
});

test('the log entry records the normalised request: upper-case method, host without port, path without query, address or null', () => {
  const e = new AccessPolicy({ rules: [{ policy: 'bypass' }] });
  const d = e.decide(req('WWW.Example.com:8443', '/a//b/../c?secret=1', { method: 'get', remoteIp: '203.0.113.9', subject: alice() }), NOW);
  assert.deepEqual(d.log, { at: NOW, host: 'www.example.com', path: '/a/c', method: 'GET', remoteIp: '203.0.113.9', user: 'alice', action: 'allow', rule: 'rule-1', reasons: d.reasons });
  const n = e.decide({ host: 'h.example', path: '/', method: 'post' }, NOW);
  assert.equal(n.log.remoteIp, null);
  assert.equal(n.log.user, null);
  assert.equal(n.log.method, 'POST');
  const inv = e.decide(req('bad host', '/%2f?token=1', { method: 'Get' }), NOW);
  assert.deepEqual([inv.log.host, inv.log.path, inv.log.method, inv.log.action, inv.log.rule], ['(invalid)', '(invalid)', 'GET', 'deny', 'invalid-request']);
  assert.equal(e.decide(req('good.example', '/%00'), NOW).log.host, 'good.example');
  assert.equal(e.decide(req('good.example', '/%00'), NOW).log.path, '(invalid)');
});

test('the decision log: empty to begin with, holds exactly its size, returns the newest n, filters by host too', () => {
  const log = new DecisionLog(1);
  assert.equal(log.size, 0);
  assert.deepEqual(log.recent(), []);
  const e = new AccessPolicy({ rules: [{ policy: 'bypass' }] });
  log.record(e.decide(req('a.example', '/1'), NOW));
  assert.equal(log.size, 1, 'a log of one holds one');
  log.record(e.decide(req('a.example', '/2'), NOW));
  assert.deepEqual(log.recent().map((x) => x.path), ['/2']);
  assert.throws(() => new DecisionLog(Number.NaN), /at least one/);
  assert.throws(() => new DecisionLog(-5), /at least one/);
  const big = new DecisionLog();
  for (const [host, path] of [['a.example', '/1'], ['b.example', '/2'], ['a.example', '/3'], ['b.example', '/4']] as const) big.record(e.decide(req(host, path), NOW));
  assert.deepEqual(big.recent(2).map((x) => x.path), ['/4', '/3'], 'the newest two, newest first');
  assert.deepEqual(big.recent(3).map((x) => x.path), ['/4', '/3', '/2']);
  assert.deepEqual(big.recent(100).map((x) => x.path), ['/4', '/3', '/2', '/1']);
  assert.deepEqual(big.recent(10, { host: 'a.example' }).map((x) => x.path), ['/3', '/1']);
  assert.deepEqual(big.recent(1, { host: 'b.example' }).map((x) => x.path), ['/4']);
  assert.deepEqual(big.recent(10, { host: 'c.example' }), []);
  assert.deepEqual(big.recent(10, { host: 'a.example', action: 'deny' }), []);
  assert.deepEqual(big.recent(10, { host: 'a.example', action: 'allow' }).map((x) => x.path), ['/3', '/1']);
  assert.deepEqual(big.recent(0), [], 'asking for none returns none, not everything');
  assert.deepEqual(big.recent(-1), []);
  assert.equal(big.recent().length, 4);
});

test('bracketed hosts: one IPv6 literal and an optional port, nothing before, between or after', () => {
  for (const h of ['[::1][::2]', '[zz][::1]', '[::1][::1]:80', 'x[::1]', '[::1]:', '[::1]:123456', '[::1]:80:80', '[::1].evil.example', '[1:2]', '[::1]]', '[[::1]']) assert.throws(() => normalizeHost(h), AccessPolicyError, h);
  assert.throws(() => normalizeHost('ex!ample.com'), { message: '"ex!ample.com" is not a host' });
  assert.throws(() => normalizeHost('example.com.:'), { message: '"example.com.:" is not a host' });
  assert.equal(normalizeHost('[::1]'), '[::1]');
  assert.equal(normalizeHost('[::ffff:1.2.3.4]:80'), '[::ffff:1.2.3.4]');
});

test('paths: a segment that only contains dots is not a dot segment, and only literal %2e pairs are refused', () => {
  assert.equal(normalizePath('/file.'), '/file.');
  assert.equal(normalizePath('/dir/ver..'), '/dir/ver..');
  assert.equal(normalizePath('/.hidden'), '/.hidden');
  assert.equal(normalizePath('/..data/x'), '/..data/x');
  assert.equal(normalizePath('/...'), '/...');
  assert.equal(normalizePath('/a./b'), '/a./b');
  assert.equal(normalizePath('/%252e%252ex'), '/%2e%2ex', 'not a dot segment even if decoded again');
  assert.equal(normalizePath('/x%252e'), '/x%2e');
  assert.equal(normalizePath('/%252ex'), '/%2ex');
  assert.equal(normalizePath('/%2e%2e%2e'), '/...');
  assert.equal(normalizePath('/%252e%252e%252e'), '/%2e%2e%2e');
});

test('an address with more groups than eight is refused rather than crashing the parser', () => {
  for (const a of ['1:2:3:4::5:6:7:8:9', '1:2:3:4:5::6:7:8:9', '1:2:3:4:5:6:7:8:9::', '::1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7:8:9:a::b']) assert.equal(inCidr(a, '::/0'), false, a);
});

test('prefix lengths in a network entry are plain numbers', () => {
  for (const n of ['10.0.0.0/8x', '10.0.0.0/1e1', '10.0.0.0/0x8', '10.0.0.0/8 ', '10.0.0.0/+8', '10.0.0.0/1000', '::1/1e2']) assert.throws(() => new AccessPolicy({ rules: [{ networks: [n], policy: 'deny' }] }), /not a network/, n);
  for (const n of ['10.0.0.0/8', '10.0.0.0/0', '10.0.0.0/032', '::/0', '::1/128']) assert.doesNotThrow(() => new AccessPolicy({ rules: [{ networks: [n], policy: 'deny' }] }), n);
});

test('domain patterns: no empty labels, no leading or trailing dot', () => {
  for (const d of ['example.com.', '.example.com', 'a..b', '*.example.com.', '*..example.com', '.', '..', '*.']) {
    assert.throws(() => new AccessPolicy({ rules: [{ domain: d, policy: 'deny' }] }), /not a domain pattern/, d);
    assert.throws(() => new AccessPolicy({ rules: [], domains: [{ domain: d, policy: 'deny' }] }), /domain default: ".*" is not a domain pattern/, d);
  }
  for (const d of ['example.com', '*.example.com', '*', 'a-b.example', 'EXAMPLE.com', 'a']) assert.doesNotThrow(() => new AccessPolicy({ rules: [{ domain: d, policy: 'deny' }], domains: [{ domain: d, policy: 'deny' }] }), d);
});

test('regular expressions: plain alternatives with different first characters are fine to repeat, anything else is not', () => {
  for (const ok of ['(ab|cd)+', '(png|jpg)*', '(?:a|b)+', '(?:ab|cd)*', '(x|y|z)+', '/files/(png|jpg|gif)+', '(a|b)+(c|d)+', '(foo|bar|qux-1)+']) assert.doesNotThrow(() => checkRegex(ok), ok);
  for (const bad of ['(ab|c.)+', '(ab|.c)+', '(ab|c*)+', '(ab|c[d])+', '(ab|c\\d)+', '(ab|c(d))+', '(ab|cd|ce)+', '(ab|ac)*', '(a|)+', '(|a)+', '(a||b)+', '(?:ab|c.)+', '(a|b|a)+']) assert.throws(() => checkRegex(bad), /exponential/, bad);
  assert.doesNotThrow(() => checkRegex('(a|b){2}'), 'a fixed count of alternatives is bounded work');
});

test('regular expressions: character classes may hold any repetition characters, and end where they end', () => {
  for (const ok of ['([a+])+', '([ab*])*', '([ab+*{])+', '([a+]b)+', '/[+*]+/[+*]+', '[a+*]a', '([^+])+', '([a\\]+])+', '([a-z+*]+)', '[(a+)+]']) assert.doesNotThrow(() => checkRegex(ok), ok);
  for (const bad of ['[a](b+)+', '([a]b+)+', '([ab]+)+', '([a]+)*', '[a+](b*)*']) assert.throws(() => checkRegex(bad), /exponential/, bad);
});

test('regular expressions: at most two unbounded repetitions, counting *, + and {n,} but not classes, bounded counts or optionals', () => {
  const unbounded = (p: string) => assert.throws(() => checkRegex(p), { message: `"${p}": at most two unbounded repetitions are allowed` }, p);
  for (const ok of ['/a+/b*', '/a*', '/a+', '/a{2,}b{3,}', '/a+b{3,}', '/a{3,}b*', '/a*b+', '/a?/b?/c?/d?', '/a{2}/b{2,5}/c{3}/d{1,2}', '/a{2}b{2}c{2}d{3,}', '/[+*]+/[+*]+', '/[a*+]/x/[+*{2,}]', '/x/y/z', '/a{10,}/b{10,}', '/a*?/b+?', '/\\*+/\\++', '/a+/b+(?:c|d)', '/(ab)+/c*']) assert.doesNotThrow(() => checkRegex(ok), ok);
  for (const p of ['/a*/b*/c*', '/a+/b+/c+', '/a{1,}/b{1,}/c{1,}', '/a*/b+/c{1,}', '/a*/b*/c{1,}', '/a+/b+/c*', '/a{2,}/b{2,}/c{2,}', '/a{10,}/b{10,}/c{10,}', '/a{100,}/b{100,}/c{100,}', '/.*.*.*x', '/.*a.*a.*x', '/a*b*c*d*e*', '/(a+)b+c+', '/a*a*a*', '/x{1,}y{1,}z{1,}']) unbounded(p);
  assert.throws(() => checkRegex('/a+/b+/c+'), /at most two unbounded repetitions/);
  // and a rule with such a pattern is not built at all
  assert.throws(() => new AccessPolicy({ rules: [{ pathRegex: '/.*.*.*.*x', policy: 'bypass' }] }), AccessPolicyError);
  const t = process.hrtime.bigint();
  new AccessPolicy({ rules: [{ pathRegex: '/.*.*x', policy: 'bypass' }] }).decide(req('h.example', `/${'a'.repeat(2000)}`), NOW);
  assert.ok(process.hrtime.bigint() - t < 500_000_000n, 'two wildcards are still fast');
});

test('clientIpByHops: the entry that many from the right, when it is an address; otherwise the connecting address', () => {
  assert.equal(clientIpByHops('203.0.113.4', '10.0.0.5', 1), '203.0.113.4', 'one proxy in front (Cloud Run)');
  assert.equal(clientIpByHops('1.1.1.1, 203.0.113.4', '10.0.0.5', 1), '203.0.113.4', 'what the client wrote on the left is ignored');
  assert.equal(clientIpByHops('1.1.1.1, 203.0.113.4, 10.0.0.9', '10.0.0.5', 2), '203.0.113.4', 'two proxies');
  assert.equal(clientIpByHops('2001:db8::9', 'fd00::1', 1), '2001:db8::9');
  assert.equal(clientIpByHops('203.0.113.4', '10.0.0.5', 0), '10.0.0.5', 'no proxy: the header is not believed');
  assert.equal(clientIpByHops(undefined, '10.0.0.5', 1), '10.0.0.5');
  assert.equal(clientIpByHops('', '10.0.0.5', 1), '10.0.0.5');
  assert.equal(clientIpByHops('203.0.113.4', '10.0.0.5', 2), '10.0.0.5', 'fewer entries than proxies: the connecting address');
  assert.equal(clientIpByHops('not-an-ip', '10.0.0.5', 1), '10.0.0.5', 'an entry that is not an address is not believed');
  assert.equal(clientIpByHops('10.0.0.1 x', '10.0.0.5', 1), '10.0.0.5');
  assert.equal(clientIpByHops('203.0.113.4, ,', '10.0.0.5', 1), '203.0.113.4', 'an empty entry is not a hop');
  assert.equal(clientIpByHops(' 203.0.113.4 ', '10.0.0.5', 1), '203.0.113.4', 'spaces around an entry are not part of it');
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => clientIpByHops('203.0.113.4', '10.0.0.5', bad), (e: unknown) => e instanceof AccessPolicyError && e.message === 'hops is a whole number, 0 or more', String(bad));
});
