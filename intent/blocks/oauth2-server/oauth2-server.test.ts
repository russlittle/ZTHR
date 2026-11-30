import assert from 'node:assert/strict';
import { createHash, createHmac, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ClientRegistry } from '../client-registry/index.ts';
import type { ClientRegistry as Registry } from '../client-registry/index.ts';
import { AuthorizationServer, BadJwt, OAuthError, parseParams, pkceChallenge, signJwt, verifyJwt } from './index.ts';
import type { AuthorizeResult, ServerOptions, SigningKey, Subject } from './index.ts';

function counter() {
  let n = 0;
  return (len: number) => {
    n += 1;
    return Uint8Array.from({ length: len }, (_, i) => (n * 37 + i * 11 + (n >> 3)) & 0xff);
  };
}
const SCOPES = [
  { name: 'openid', description: 'Know who you are' },
  { name: 'profile', description: 'See your name' },
  { name: 'read', description: 'Read your data' },
  { name: 'write', description: 'Change your data', implies: ['read'] },
  { name: 'admin', description: 'Administer everything', implies: ['write'], sensitive: true },
  { name: 'offline_access', description: 'Stay signed in' },
];
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const ALICE: Subject = { id: 'alice', authTime: 1_800_000_000_000 };

function setup(over: Partial<ServerOptions> = {}) {
  const t = { v: 1_800_000_000_000 };
  const registry = new ClientRegistry({ now: () => t.v, randomBytes: counter(), policy: { allowedScopes: SCOPES.map((s) => s.name), defaultScopes: ['openid'] } });
  const web = registry.create({ name: 'Web', clientId: 'web', redirectUris: ['https://app.example.org/cb'], grantTypes: ['authorization_code', 'refresh_token', 'client_credentials'], scopes: ['openid', 'profile', 'read', 'write', 'admin', 'offline_access'] });
  const pub = registry.create({ name: 'Native', clientId: 'native', redirectUris: ['http://127.0.0.1/cb'], authMethod: 'none', grantTypes: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'], scopes: ['openid', 'read', 'profile'], applicationType: 'native' });
  const tv = registry.create({ name: 'TV', clientId: 'tv', authMethod: 'none', grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'], scopes: ['read', 'profile'] });
  const server = new AuthorizationServer({ issuer: 'https://as.example.org', registry, signing: { alg: 'HS256', key: 'a-signing-secret-of-decent-length', kid: 'k1' }, scopes: SCOPES, now: () => t.v, randomBytes: counter(), ...over });
  const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
  return { t, registry, server, web, pub, tv, webAuth: basic('web', web.secret!), basic };
}
const redirectOf = (r: AuthorizeResult) => {
  assert.equal(r.kind, 'redirect', JSON.stringify(r));
  return new URL((r as { url: string }).url);
};
const authReq = (o: Record<string, string> = {}) => ({ client_id: 'web', redirect_uri: 'https://app.example.org/cb', response_type: 'code', scope: 'openid read', state: 'xyz', code_challenge: CHALLENGE, code_challenge_method: 'S256', nonce: 'n-1', ...o });
function getCode(s: ReturnType<typeof setup>, o: Record<string, string> = {}) {
  const r = s.server.authorize(authReq(o), ALICE);
  if (r.kind === 'consent') return redirectOf(s.server.approve(r.request, ALICE)).searchParams.get('code')!;
  return redirectOf(r).searchParams.get('code')!;
}
const exchange = (s: ReturnType<typeof setup>, code: string, extra: Record<string, string> = {}) =>
  s.server.token({ authorization: s.webAuth, body: { grant_type: 'authorization_code', code, redirect_uri: 'https://app.example.org/cb', code_verifier: VERIFIER, ...extra } });

test('RFC 7636 appendix B: the published verifier produces the published challenge', () => {
  assert.equal(pkceChallenge(VERIFIER), CHALLENGE);
});

test('RFC 7515 appendix A.1: the published HS256 example verifies, and one changed byte does not', () => {
  const key = Buffer.from('AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow', 'base64url');
  const header = Buffer.from('{"typ":"JWT",\r\n "alg":"HS256"}').toString('base64url');
  const payload = Buffer.from('{"iss":"joe",\r\n "exp":1300819380,\r\n "http://example.com/is_root":true}').toString('base64url');
  assert.equal(header, 'eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9');
  const token = `${header}.${payload}.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk`;
  const claims = verifyJwt(token, [{ alg: 'HS256', key }], { now: 1_300_819_000_000 });
  assert.equal(claims.iss, 'joe');
  assert.equal(claims['http://example.com/is_root'], true);
  assert.throws(() => verifyJwt(token.slice(0, -2) + 'AA', [{ alg: 'HS256', key }], { now: 1_300_819_000_000 }), /signature/);
  // And a change well inside the signature, which always alters its decoded bytes (the last character carries padding bits).
  const at = token.lastIndexOf('.') + 5;
  assert.throws(() => verifyJwt(token.slice(0, at) + (token[at] === 'A' ? 'B' : 'A') + token.slice(at + 1), [{ alg: 'HS256', key }], { now: 1_300_819_000_000 }), /signature/);
  assert.throws(() => verifyJwt(token, [{ alg: 'HS256', key }], { now: 1_300_819_381_000 }), /expired/);
});

test('JWTs: RS256 and ES256 round-trip, and the token cannot choose its own algorithm', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const now = 1_800_000_000_000;
  const claims = { sub: 'a', exp: now / 1000 + 60 };
  const rs = signJwt({ alg: 'RS256', key: rsa.privateKey, kid: 'r' }, claims);
  const es = signJwt({ alg: 'ES256', key: ec.privateKey, kid: 'e' }, claims);
  assert.equal(verifyJwt(rs, [{ alg: 'RS256', key: rsa.publicKey, kid: 'r' }], { now }).sub, 'a');
  assert.equal(verifyJwt(es, [{ alg: 'ES256', key: ec.publicKey, kid: 'e' }], { now }).sub, 'a');
  assert.throws(() => verifyJwt(rs, [{ alg: 'ES256', key: ec.publicKey, kid: 'r' }], { now }), /says RS256 but its key is ES256/);
  // The classic confusion: an RS256 token re-signed as HS256 using the public key text as the secret.
  const pem = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const forged = signJwt({ alg: 'HS256', key: pem, kid: 'r' }, claims);
  assert.throws(() => verifyJwt(forged, [{ alg: 'RS256', key: rsa.publicKey, kid: 'r' }], { now }), /says HS256 but its key is RS256/);
  const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;
  assert.throws(() => verifyJwt(none, [{ alg: 'RS256', key: rsa.publicKey }], { now }), BadJwt);
  assert.throws(() => verifyJwt('a.b', [], { now }), /compact/);
  assert.throws(() => verifyJwt(rs, [{ alg: 'RS256', key: rsa.publicKey, kid: 'other' }], { now }), /no key/);
});

test('authorization: login first, then consent with each scope described, then a code on the registered redirect with state and iss', () => {
  const s = setup();
  const r0 = s.server.authorize(authReq(), undefined);
  assert.equal(r0.kind, 'login');
  const r1 = s.server.authorize(authReq(), ALICE);
  assert.equal(r1.kind, 'consent');
  if (r1.kind !== 'consent') return;
  assert.deepEqual(r1.scopes.map((x) => [x.name, x.description, x.alreadyGranted]), [['openid', 'Know who you are', false], ['read', 'Read your data', false]]);
  const u = redirectOf(s.server.approve(r1.request, ALICE));
  assert.equal(u.origin + u.pathname, 'https://app.example.org/cb');
  assert.equal(u.searchParams.get('state'), 'xyz');
  assert.equal(u.searchParams.get('iss'), 'https://as.example.org');
  assert.ok(u.searchParams.get('code'));
  // The person agreed once: the same request does not ask again, but a wider one asks only about the new scope.
  assert.equal(s.server.authorize(authReq(), ALICE).kind, 'redirect');
  const wider = s.server.authorize(authReq({ scope: 'openid read write' }), ALICE);
  assert.equal(wider.kind, 'consent');
  if (wider.kind === 'consent') assert.deepEqual(wider.scopes.map((x) => [x.name, x.alreadyGranted]), [['openid', true], ['read', true], ['write', false]]);
  s.server.withdrawConsent('alice', 'web');
  assert.equal(s.server.authorize(authReq(), ALICE).kind, 'consent');
});

test('a bad client or redirect is shown to the person and never redirected to', () => {
  const s = setup();
  for (const p of [authReq({ redirect_uri: 'https://evil.example.com/cb' }), authReq({ redirect_uri: 'https://app.example.org/cb/' }), authReq({ client_id: 'ghost' }), { response_type: 'code' }]) {
    const r = s.server.authorize(p, ALICE);
    assert.equal(r.kind, 'error-page', JSON.stringify(p));
  }
});

test('every other authorization problem goes back to the client with its error, state and iss', () => {
  const s = setup();
  const err = (o: Record<string, string>) => {
    const u = redirectOf(s.server.authorize(authReq(o), ALICE));
    assert.equal(u.searchParams.get('state'), 'xyz');
    assert.equal(u.searchParams.get('iss'), 'https://as.example.org');
    return u.searchParams.get('error');
  };
  assert.equal(err({ response_type: 'token' }), 'unsupported_response_type');
  assert.equal(err({ code_challenge: '' }), 'invalid_request');
  assert.equal(err({ code_challenge_method: 'plain' }), 'invalid_request');
  assert.equal(err({ code_challenge: 'short' }), 'invalid_request');
  assert.equal(err({ scope: 'openid nonsense' }), 'invalid_scope');
  assert.equal(err({ scope: 'read', max_age: 'soon' }), 'invalid_request');
  const clean = { ...authReq() } as Record<string, string | undefined>;
  delete clean.code_challenge_method;
  const u = redirectOf(s.server.authorize(clean, ALICE));
  assert.equal(u.searchParams.get('error'), 'invalid_request');
});

test('prompt=none never shows a page, prompt=login and a short max_age force a new sign-in, sensitive scopes always ask', () => {
  const s = setup();
  assert.equal(redirectOf(s.server.authorize(authReq({ prompt: 'none' }), undefined)).searchParams.get('error'), 'login_required');
  assert.equal(redirectOf(s.server.authorize(authReq({ prompt: 'none' }), ALICE)).searchParams.get('error'), 'consent_required');
  assert.equal(s.server.authorize(authReq({ prompt: 'login' }), ALICE).kind, 'login');
  s.t.v += 120_000;
  assert.equal(s.server.authorize(authReq({ max_age: '60' }), ALICE).kind, 'login');
  assert.equal(s.server.authorize(authReq({ max_age: '600' }), ALICE).kind, 'consent');
  const r = s.server.authorize(authReq({ scope: 'admin' }), ALICE);
  assert.equal(r.kind, 'consent');
  if (r.kind === 'consent') s.server.approve(r.request, ALICE);
  assert.equal(s.server.authorize(authReq({ scope: 'admin' }), ALICE).kind, 'consent', 'agreeing to a sensitive scope is not remembered');
});

test('denying, and granting less than was asked, are honoured; granting more is refused', () => {
  const s = setup();
  const r = s.server.authorize(authReq({ scope: 'openid read profile' }), ALICE);
  assert.equal(r.kind, 'consent');
  if (r.kind !== 'consent') return;
  const d = redirectOf(s.server.deny(r.request));
  assert.equal(d.searchParams.get('error'), 'access_denied');
  assert.equal(d.searchParams.get('state'), 'xyz');
  assert.throws(() => s.server.approve(r.request, ALICE, ['openid', 'write']), (e: Error) => e instanceof OAuthError && e.code === 'invalid_scope');
  const code = redirectOf(s.server.approve(r.request, ALICE, ['openid'])).searchParams.get('code')!;
  const tok = exchange(s, code);
  assert.equal(tok.body.scope, 'openid');
});

test('the code exchange issues a JWT access token, a refresh token and an ID token with nonce and at_hash, with no-store headers', () => {
  const s = setup();
  const res = exchange(s, getCode(s));
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const b = res.body as Record<string, string | number>;
  assert.equal(b.token_type, 'Bearer');
  assert.equal(b.expires_in, 600);
  assert.equal(b.scope, 'openid read');
  const at = s.server.verifyAccessToken(String(b.access_token));
  assert.deepEqual([at.sub, at.clientId, at.scopes], ['alice', 'web', ['openid', 'read']]);
  const keys = [{ alg: 'HS256' as const, key: 'a-signing-secret-of-decent-length', kid: 'k1' }];
  const idt = verifyJwt(String(b.id_token), keys, { now: s.t.v, issuer: 'https://as.example.org', audience: 'web' });
  assert.equal(idt.sub, 'alice');
  assert.equal(idt.nonce, 'n-1');
  assert.equal(idt.auth_time, 1_800_000_000);
  assert.equal(idt.at_hash, createHash('sha256').update(String(b.access_token)).digest().subarray(0, 16).toString('base64url'));
  assert.ok(b.refresh_token);
  const noOpenid = exchange(s, getCode(s, { scope: 'read' }));
  assert.equal(noOpenid.body.id_token, undefined);
});

test('a wrong verifier, redirect, client, expiry or missing parameter fails the exchange with invalid_grant or invalid_request', () => {
  const s = setup();
  const bad = (r: ReturnType<typeof exchange>, err: string, status = 400) => {
    assert.equal(r.body.error, err, JSON.stringify(r.body));
    assert.equal(r.status, status);
  };
  bad(exchange(s, getCode(s), { code_verifier: 'x'.repeat(43) }), 'invalid_grant');
  bad(exchange(s, getCode(s), { code_verifier: 'short' }), 'invalid_grant');
  bad(exchange(s, getCode(s), { redirect_uri: 'https://app.example.org/other' }), 'invalid_grant');
  bad(exchange(s, 'not-a-code'), 'invalid_grant');
  const c = getCode(s);
  s.t.v += 61_000;
  bad(exchange(s, c), 'invalid_grant');
  bad(s.server.token({ authorization: s.webAuth, body: { grant_type: 'authorization_code', code_verifier: VERIFIER } }), 'invalid_request');
  bad(s.server.token({ authorization: s.webAuth, body: { grant_type: 'authorization_code', code: 'x' } }), 'invalid_request');
  bad(s.server.token({ authorization: s.webAuth, body: {} }), 'invalid_request');
  bad(s.server.token({ authorization: s.webAuth, body: { grant_type: 'password', username: 'a', password: 'b' } }), 'unsupported_grant_type');
  bad(s.server.token({ authorization: s.basic('web', 'wrong'), body: { grant_type: 'authorization_code', code: 'x', code_verifier: VERIFIER } }), 'invalid_client', 401);
});

test('a code is single use, and presenting it again revokes the tokens it produced', () => {
  const s = setup();
  const code = getCode(s);
  const first = exchange(s, code);
  const access = String(first.body.access_token);
  assert.equal(s.server.verifyAccessToken(access).sub, 'alice');
  const again = exchange(s, code);
  assert.equal(again.body.error, 'invalid_grant');
  assert.throws(() => s.server.verifyAccessToken(access), (e: Error) => e instanceof OAuthError && e.code === 'invalid_token');
  assert.equal(s.server.familyRevoked(String(first.body.refresh_token)), true);
});

test("a code issued to one client does not work for another", () => {
  const s = setup();
  const codeForWeb = getCode(s);
  const r = s.server.token({ authorization: undefined, body: { grant_type: 'authorization_code', client_id: 'native', code: codeForWeb, redirect_uri: 'https://app.example.org/cb', code_verifier: VERIFIER } });
  assert.equal(r.body.error, 'invalid_grant');
});

test('a public client uses PKCE alone, and a loopback redirect on any port works', () => {
  const s = setup();
  const r = s.server.authorize({ client_id: 'native', redirect_uri: 'http://127.0.0.1:50123/cb', response_type: 'code', scope: 'read', code_challenge: CHALLENGE, code_challenge_method: 'S256' }, ALICE);
  assert.equal(r.kind, 'consent');
  if (r.kind !== 'consent') return;
  const u = redirectOf(s.server.approve(r.request, ALICE));
  assert.equal(u.host, '127.0.0.1:50123');
  const tok = s.server.token({ body: { grant_type: 'authorization_code', client_id: 'native', code: u.searchParams.get('code')!, redirect_uri: 'http://127.0.0.1:50123/cb', code_verifier: VERIFIER } });
  assert.equal(tok.status, 200);
  const noVerifier = s.server.token({ body: { grant_type: 'authorization_code', client_id: 'native', code: 'x' } });
  assert.equal(noVerifier.body.error, 'invalid_request');
});

test('refresh tokens rotate; a used one presented again revokes the family and every access token in it', () => {
  const s = setup();
  const first = exchange(s, getCode(s)).body;
  const rt1 = String(first.refresh_token);
  const second = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt1 } });
  assert.equal(second.status, 200);
  const rt2 = String(second.body.refresh_token);
  assert.notEqual(rt2, rt1);
  assert.equal(s.server.verifyAccessToken(String(second.body.access_token)).sub, 'alice');
  const replay = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt1 } });
  assert.equal(replay.body.error, 'invalid_grant');
  const after = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt2 } });
  assert.equal(after.body.error, 'invalid_grant', 'the newest token died with the family');
  assert.throws(() => s.server.verifyAccessToken(String(second.body.access_token)), /revoked/);
  assert.throws(() => s.server.verifyAccessToken(String(first.access_token)), /revoked/);
});

test('refresh: a parallel retry inside the grace window is refused without killing the family', () => {
  const s = setup({ reuseGraceMs: 2000 });
  const rt1 = String(exchange(s, getCode(s)).body.refresh_token);
  const a = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt1 } });
  s.t.v += 500;
  assert.equal(s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt1 } }).body.error, 'invalid_grant');
  assert.equal(s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: String(a.body.refresh_token) } }).status, 200, 'the family lives');
  s.t.v += 5000;
  s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt1 } });
  assert.equal(s.server.familyRevoked(rt1), true, 'a late replay is theft');
});

test('refresh: scope may narrow but never widen, idle and absolute lifetimes end it, another client cannot use it', () => {
  const s = setup({ refreshIdleSec: 100, refreshAbsoluteSec: 250 });
  const rt = String(exchange(s, getCode(s, { scope: 'read write' })).body.refresh_token);
  const narrow = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt, scope: 'read' } });
  assert.equal(narrow.body.scope, 'read');
  const rt2 = String(narrow.body.refresh_token);
  const wide = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt2, scope: 'read admin' } });
  assert.equal(wide.body.error, 'invalid_scope');
  s.t.v += 90_000;
  const step = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt2 } });
  assert.equal(step.status, 200, 'used inside the idle time');
  s.t.v += 90_000;
  const third = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: String(step.body.refresh_token) } });
  assert.equal(third.status, 200);
  s.t.v += 90_000;
  const fourth = s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: String(third.body.refresh_token) } });
  assert.equal(fourth.body.error, 'invalid_grant', 'the absolute lifetime of 250 seconds has passed');
  const s2 = setup();
  const rt3 = String(exchange(s2, getCode(s2)).body.refresh_token);
  assert.equal(s2.server.token({ body: { grant_type: 'refresh_token', client_id: 'native', refresh_token: rt3 } }).body.error, 'invalid_grant');
  assert.equal(s2.server.familyRevoked(rt3), true, 'a token shown by the wrong client is treated as stolen');
});

test('client credentials: confidential clients only, scopes limited, no refresh token and no ID token', () => {
  const s = setup();
  const r = s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'read' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.refresh_token, undefined);
  assert.equal(r.body.id_token, undefined);
  const a = s.server.verifyAccessToken(String(r.body.access_token));
  assert.deepEqual([a.sub, a.scopes], ['web', ['read']]);
  assert.equal(s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'openid' } }).body.error, 'invalid_scope');
  assert.equal(s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'bogus' } }).body.error, 'invalid_scope');
  assert.equal(s.server.token({ body: { grant_type: 'client_credentials', client_id: 'native' } }).body.error, 'unauthorized_client');
});

test('device flow: codes in the RFC 8628 shape, pending, slow_down, approval, single use', () => {
  const s = setup();
  const dev = s.server.deviceAuthorization({ body: { client_id: 'tv', scope: 'read' } });
  assert.equal(dev.status, 200);
  const d = dev.body as { device_code: string; user_code: string; verification_uri: string; verification_uri_complete: string; expires_in: number; interval: number };
  assert.match(d.user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  assert.equal(d.verification_uri, 'https://as.example.org/device');
  assert.equal(d.verification_uri_complete, `https://as.example.org/device?user_code=${d.user_code}`);
  assert.deepEqual([d.expires_in, d.interval], [600, 5]);
  const poll = () => s.server.token({ body: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: 'tv', device_code: d.device_code } });
  assert.equal(poll().body.error, 'slow_down', 'polling at once is too fast');
  s.t.v += 11_000;
  assert.equal(poll().body.error, 'authorization_pending');
  s.t.v += 11_000;
  const looked = s.server.lookupUserCode(` ${d.user_code.toLowerCase().replace('-', ' ')} `, 'ip1');
  assert.equal(looked.client.clientId, 'tv');
  assert.deepEqual(looked.scopes, [{ name: 'read', description: 'Read your data' }]);
  s.server.approveDevice(d.user_code, ALICE, 'ip1');
  const ok = poll();
  assert.equal(ok.status, 200);
  assert.equal(s.server.verifyAccessToken(String(ok.body.access_token)).sub, 'alice');
  assert.ok(ok.body.refresh_token);
  s.t.v += 11_000;
  assert.equal(poll().body.error, 'invalid_grant', 'the device code is spent');
});

test('device flow: denial, expiry, another client, and a locked-out guesser', () => {
  const s = setup();
  const start = () => (s.server.deviceAuthorization({ body: { client_id: 'tv' } }).body as { device_code: string; user_code: string });
  const poll = (code: string, client = 'tv') => s.server.token({ body: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: client, device_code: code } });
  const a = start();
  s.server.denyDevice(a.user_code, 'ip1');
  s.t.v += 6000;
  assert.equal(poll(a.device_code).body.error, 'access_denied');
  const b = start();
  s.t.v += 6000;
  assert.equal(poll(b.device_code, 'native').body.error, 'invalid_grant');
  s.t.v += 601_000;
  assert.equal(poll(b.device_code).body.error, 'expired_token');
  const s2 = setup({ deviceTtlSec: 5000 });
  const c = s2.server.deviceAuthorization({ body: { client_id: 'tv' } }).body as { device_code: string; user_code: string };
  for (let i = 0; i < 5; i++) assert.throws(() => s2.server.lookupUserCode('BBBB-BBBB', 'evil'), (e: Error) => e instanceof OAuthError && e.code === 'invalid_grant');
  assert.throws(() => s2.server.lookupUserCode(c.user_code, 'evil'), (e: Error) => e instanceof OAuthError && e.status === 429, 'even the right code is refused during the lockout');
  assert.equal(s2.server.lookupUserCode(c.user_code, 'honest').client.clientId, 'tv', 'another source is unaffected');
  s2.t.v += 901_000;
  assert.equal(s2.server.lookupUserCode(c.user_code, 'evil').client.clientId, 'tv', 'the lockout ends');
  assert.equal(s.server.deviceAuthorization({ body: { client_id: 'web' } }).status, 401, 'a confidential client must authenticate');
  assert.equal(s.server.deviceAuthorization({ body: { client_id: 'tv', scope: 'admin' } }).body.error, 'invalid_scope');
});

test('scope model: implications expand, unknown and unregistered scopes are refused', () => {
  const s = setup();
  assert.deepEqual(s.server.expandScopes(['admin']).sort(), ['admin', 'read', 'write']);
  assert.deepEqual(s.server.expandScopes(['read']), ['read']);
  assert.deepEqual(s.server.expandScopes([]), []);
  const client = s.registry.get('native')!;
  assert.deepEqual(s.server.parseScopes('read read profile', client), ['read', 'profile']);
  assert.throws(() => s.server.parseScopes('admin', client), /may not ask for the scope admin/);
  assert.throws(() => s.server.parseScopes('nothing', client), /not known/);
  assert.deepEqual(s.server.parseScopes(undefined, client), []);
});

test('revocation: a refresh token ends its grant, an access token ends itself, other clients and strangers change nothing', () => {
  const s = setup();
  const t = exchange(s, getCode(s)).body;
  const other = s.registry.create({ name: 'Other', clientId: 'other', redirectUris: ['https://o.example.org/cb'] });
  const otherAuth = s.basic('other', other.secret!);
  assert.equal(s.server.revoke({ authorization: otherAuth, body: { token: String(t.access_token) } }).status, 200);
  assert.equal(s.server.verifyAccessToken(String(t.access_token)).sub, 'alice', 'not theirs to revoke');
  assert.equal(s.server.revoke({ authorization: s.webAuth, body: { token: 'garbage' } }).status, 200);
  assert.equal(s.server.revoke({ authorization: s.webAuth, body: { token: String(t.access_token) } }).status, 200);
  assert.throws(() => s.server.verifyAccessToken(String(t.access_token)), /revoked/);
  assert.equal(s.server.revoke({ authorization: s.webAuth, body: { token: String(t.refresh_token) } }).status, 200);
  assert.equal(s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: String(t.refresh_token) } }).body.error, 'invalid_grant');
  assert.equal(s.server.revoke({ authorization: s.basic('web', 'bad'), body: { token: 'x' } }).status, 401);
  assert.equal(s.server.revoke({ authorization: s.webAuth, body: {} }).body.error, 'invalid_request');
});

test('introspection reports live tokens and says only "inactive" for everything else; revokeSubject ends all of a person\'s grants', () => {
  const s = setup();
  const t = exchange(s, getCode(s)).body;
  const live = s.server.introspect(String(t.access_token));
  assert.deepEqual([live.active, live.scope, live.client_id, live.sub], [true, 'openid read', 'web', 'alice']);
  assert.equal(s.server.introspect(String(t.refresh_token)).active, true);
  assert.deepEqual(s.server.introspect('nonsense'), { active: false });
  assert.equal(s.server.revokeSubject('alice'), 1);
  assert.equal(s.server.revokeSubject('alice'), 0);
  assert.deepEqual(s.server.introspect(String(t.access_token)), { active: false });
  assert.deepEqual(s.server.introspect(String(t.refresh_token)), { active: false });
});

test('access tokens expire, and tokens signed by a retired key still verify while the key is listed', () => {
  const s = setup();
  const t = exchange(s, getCode(s)).body;
  s.t.v += 601_000;
  assert.throws(() => s.server.verifyAccessToken(String(t.access_token)), /expired/);
  const old = setup();
  const issued = exchange(old, getCode(old)).body;
  const rotated = new AuthorizationServer({
    issuer: 'https://as.example.org', registry: old.registry, signing: { alg: 'HS256', key: 'a-brand-new-signing-secret-here!', kid: 'k2' }, scopes: SCOPES,
    now: () => old.t.v, randomBytes: counter(), oldKeys: [{ alg: 'HS256', kid: 'k1', key: 'a-signing-secret-of-decent-length' }],
  });
  assert.equal(rotated.verifyAccessToken(String(issued.access_token)).sub, 'alice', 'a server that never saw the token still accepts it by its signature');
});

test('query parameters given twice are refused', () => {
  assert.deepEqual({ ...parseParams('a=1&b=2') }, { a: '1', b: '2' });
  assert.throws(() => parseParams('scope=read&scope=admin'), (e: Error) => e instanceof OAuthError && /more than once/.test(e.message));
});


// ======================================================================= hardening: JWT

const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;
const hsKey = randomBytes(32);
const b64 = (x: string | Buffer) => Buffer.from(x).toString('base64url');
/** A compact HS256 token assembled by hand, so malformed headers and claims can be signed too. */
function raw(header: unknown, claims: unknown, o: { key?: Buffer; sig?: string } = {}) {
  const h = typeof header === 'string' ? header : JSON.stringify(header);
  const c = typeof claims === 'string' ? claims : JSON.stringify(claims);
  const input = `${b64(h)}.${b64(c)}`;
  return `${input}.${o.sig ?? createHmac('sha256', o.key ?? hsKey).update(input).digest('base64url')}`;
}
const HS = [{ alg: 'HS256' as const, key: hsKey }];
const good = { exp: NOW_S + 60 };
const verifyHs = (token: string, o: Partial<Parameters<typeof verifyJwt>[2]> = {}) => verifyJwt(token, HS, { now: NOW, ...o });
const badJwt = (re: RegExp) => (e: unknown) => e instanceof BadJwt && re.test(e.message);

test('signing: the header names the algorithm, the kid and the type; a key of the wrong kind is refused', () => {
  const tok = signJwt({ alg: 'HS256', key: hsKey, kid: 'kk' }, good);
  assert.deepEqual(JSON.parse(Buffer.from(tok.split('.')[0]!, 'base64url').toString()), { alg: 'HS256', typ: 'JWT', kid: 'kk' });
  assert.deepEqual(JSON.parse(Buffer.from(signJwt({ alg: 'HS256', key: hsKey }, good, 'at+jwt').split('.')[0]!, 'base64url').toString()), { alg: 'HS256', typ: 'at+jwt' });
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => signJwt({ alg: 'HS256', key: rsa.publicKey }, good), badJwt(/^an HS256 key must be a secret$/));
  assert.throws(() => verifyJwt(tok, [{ alg: 'HS256', key: rsa.publicKey, kid: 'kk' }], { now: NOW }), badJwt(/^an HS256 key must be a secret$/));
  // a string and the same bytes sign alike
  const text = hsKey.toString('base64');
  assert.equal(signJwt({ alg: 'HS256', key: text }, good), signJwt({ alg: 'HS256', key: Buffer.from(text) }, good));
});

test('RS256 and ES256 keys may be given as KeyObjects, PEM text or PEM bytes; a private key may stand in for its public half', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  for (const [alg, pair] of [['RS256', rsa], ['ES256', ec]] as const) {
    const privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    for (const priv of [pair.privateKey, privPem, Buffer.from(privPem)]) {
      const tok = signJwt({ alg, key: priv }, good);
      for (const pub of [pair.publicKey, pubPem, Buffer.from(pubPem), pair.privateKey]) assert.equal(verifyJwt(tok, [{ alg, key: pub }], { now: NOW }).exp, good.exp, `${alg} ${typeof pub}`);
    }
  }
  // a signature by another key of the same kind is not accepted
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  assert.throws(() => verifyJwt(signJwt({ alg: 'ES256', key: other.privateKey }, good), [{ alg: 'ES256', key: ec.publicKey }], { now: NOW }), badJwt(/signature does not match/));
});

test('ES256: only a 64-byte raw signature is read; a DER or truncated one is called malformed', () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const input = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify(good))}`;
  const der = createSign('SHA256').update(input).sign(ec.privateKey);
  assert.ok(der.length !== 64);
  assert.throws(() => verifyJwt(`${input}.${b64(der)}`, [{ alg: 'ES256', key: ec.publicKey }], { now: NOW }), badJwt(/^a malformed ES256 signature$/));
  const p1363 = createSign('SHA256').update(input).sign({ key: ec.privateKey, dsaEncoding: 'ieee-p1363' });
  assert.equal(p1363.length, 64);
  assert.equal(verifyJwt(`${input}.${b64(p1363)}`, [{ alg: 'ES256', key: ec.publicKey }], { now: NOW }).exp, good.exp);
  assert.throws(() => verifyJwt(`${input}.${b64(p1363.subarray(0, 63))}`, [{ alg: 'ES256', key: ec.publicKey }], { now: NOW }), badJwt(/^a malformed ES256 signature$/));
  assert.throws(() => verifyJwt(`${input}.${b64(Buffer.concat([p1363, Buffer.from([0])]))}`, [{ alg: 'ES256', key: ec.publicKey }], { now: NOW }), badJwt(/^a malformed ES256 signature$/));
});

test('a token must be exactly three non-empty base64url parts and no longer than 16384 characters', () => {
  const t = raw({ alg: 'HS256' }, good);
  const [h, c, sg] = t.split('.') as [string, string, string];
  const compact = badJwt(/^not a compact JWT$/);
  for (const bad of ['', 'a', 'a.b', `${h}.${c}`, `${t}.x`, `${t}.`, `.${c}.${sg}`, `${h}..${sg}`, `${h}.${c}.`, `${h}+.${c}.${sg}`, `${h}.${c}/.${sg}`, `${h}.${c}.${sg}=`, `!${h}.${c}.${sg}`, `${h}.!${c}.${sg}`, `${h}.${c}.!${sg}`, `${h}.${c}.${sg}!`, `${h} .${c}.${sg}`, `${h}.${c}.${sg}\n`])
    assert.throws(() => verifyHs(bad), compact, JSON.stringify(bad));
  // padding: the claims grow the token; exactly 16384 characters is accepted, one more is refused
  const sized = (n: number) => {
    for (let pad = 0; pad < 20_000; pad++) {
      const tok = signJwt({ alg: 'HS256', key: hsKey }, { ...good, pad: 'a'.repeat(pad) });
      if (tok.length === n) return tok;
      if (tok.length > n) break;
    }
    throw new Error(`no token of ${n} characters`);
  };
  assert.equal(verifyHs(sized(16_384)).exp, good.exp);
  assert.throws(() => verifyHs(sized(16_385)), badJwt(/^the token is too long$/));
});

test('a header or claims that are not JSON objects are refused, signed or not', () => {
  assert.throws(() => verifyHs('abc.def.ghi'), badJwt(/^the header or claims are not JSON$/));
  assert.throws(() => verifyHs(raw('{nope', good)), badJwt(/^the header or claims are not JSON$/));
  assert.throws(() => verifyHs(raw({ alg: 'HS256' }, '{nope')), badJwt(/^the header or claims are not JSON$/));
  const objects = badJwt(/^the header or claims are not objects$/);
  for (const header of ['null', '5', '"HS256"', 'true']) assert.throws(() => verifyHs(raw(header, good)), objects, `header ${header}`);
  for (const claims of ['null', '5', '"x"', '[1]', '[]', 'true']) assert.throws(() => verifyHs(raw({ alg: 'HS256' }, claims)), objects, `claims ${claims}`);
});

test('the algorithm: "none", a missing or non-string alg, and critical headers are refused', () => {
  const unsigned = badJwt(/^unsigned or unnamed algorithm$/);
  assert.throws(() => verifyHs(raw({ alg: 'none' }, good, { sig: 'abc' })), unsigned);
  assert.throws(() => verifyHs(raw({ alg: 'none' }, good)), unsigned);
  assert.throws(() => verifyHs(raw({ typ: 'JWT' }, good)), unsigned);
  assert.throws(() => verifyHs(raw({ alg: 5 }, good)), unsigned);
  assert.throws(() => verifyHs(raw({ alg: null }, good)), unsigned);
  assert.throws(() => verifyHs(raw({ alg: ['HS256'] }, good)), unsigned);
  const crit = badJwt(/^critical header extensions are not supported$/);
  assert.throws(() => verifyHs(raw({ alg: 'HS256', crit: ['exp'] }, good)), crit);
  assert.throws(() => verifyHs(raw({ alg: 'HS256', crit: [] }, good)), crit);
  assert.equal(verifyHs(raw({ alg: 'HS256' }, good)).exp, good.exp);
});

test('which key checks a token: by kid, else the only key; never a guess among several', () => {
  const other = randomBytes(32);
  const withKid = raw({ alg: 'HS256', kid: 'b' }, good, { key: other });
  const keys = [{ alg: 'HS256' as const, key: hsKey, kid: 'a' }, { alg: 'HS256' as const, key: other, kid: 'b' }];
  assert.equal(verifyJwt(withKid, keys, { now: NOW }).exp, good.exp);
  assert.throws(() => verifyJwt(raw({ alg: 'HS256', kid: 'a' }, good, { key: other }), keys, { now: NOW }), badJwt(/signature does not match/), 'the kid picks the key, and it is the wrong one');
  assert.throws(() => verifyJwt(raw({ alg: 'HS256', kid: 'zzz' }, good), keys, { now: NOW }), badJwt(/^no key for this token$/));
  // no kid: one key is the key (even a key that has a kid), several keys are not a choice
  assert.equal(verifyJwt(raw({ alg: 'HS256' }, good), [{ alg: 'HS256', key: hsKey, kid: 'only' }], { now: NOW }).exp, good.exp);
  assert.throws(() => verifyJwt(raw({ alg: 'HS256' }, good), keys, { now: NOW }), badJwt(/^no key for this token$/));
  assert.throws(() => verifyJwt(raw({ alg: 'HS256' }, good), [], { now: NOW }), badJwt(/^no key for this token$/));
  assert.throws(() => verifyJwt(raw({ alg: 'HS256', kid: 7 }, good), keys, { now: NOW }), badJwt(/^no key for this token$/), 'a kid that is not text selects nothing among several keys');
});

test('an HS256 signature of the wrong length is a bad signature, not a crash', () => {
  const t = raw({ alg: 'HS256' }, good);
  for (const cut of [1, 4, 40]) assert.throws(() => verifyHs(t.slice(0, -cut)), badJwt(/^the signature does not match$/), `cut ${cut}`);
  assert.throws(() => verifyHs(`${t}AAAA`), badJwt(/^the signature does not match$/));
  assert.throws(() => verifyHs(raw({ alg: 'HS256' }, good, { key: randomBytes(32) })), badJwt(/^the signature does not match$/));
});

test('expiry and not-before: exact edges, the clock skew in the right direction, and a missing or malformed time refused', () => {
  const at = (claims: Record<string, unknown>, o: Partial<Parameters<typeof verifyJwt>[2]> = {}) => verifyHs(raw({ alg: 'HS256' }, claims), o);
  assert.throws(() => at({}), badJwt(/^the token has no expiry$/));
  assert.throws(() => at({ exp: String(NOW_S + 60) }), badJwt(/^the token has no expiry$/));
  assert.throws(() => at({ exp: null }), badJwt(/^the token has no expiry$/));
  assert.equal(at({ exp: NOW_S + 1 }).exp, NOW_S + 1);
  assert.throws(() => at({ exp: NOW_S }), badJwt(/^the token has expired$/), 'valid up to, not including, its expiry second');
  assert.throws(() => at({ exp: NOW_S - 1 }), badJwt(/^the token has expired$/));
  assert.equal(verifyHs(raw({ alg: 'HS256' }, { exp: NOW_S + 1 }), { now: NOW + 999 }).exp, NOW_S + 1, 'milliseconds within the second do not count');
  // skew extends the life of an expired token by that many seconds, no more
  assert.equal(at({ exp: NOW_S - 29 }, { clockSkewSec: 30 }).exp, NOW_S - 29);
  assert.throws(() => at({ exp: NOW_S - 30 }, { clockSkewSec: 30 }), badJwt(/expired/));
  assert.throws(() => at({ exp: NOW_S - 31 }, { clockSkewSec: 30 }), badJwt(/expired/));
  // not before
  assert.equal(at({ ...good, nbf: NOW_S }).exp, good.exp, 'valid from its not-before second');
  assert.throws(() => at({ ...good, nbf: NOW_S + 1 }), badJwt(/^the token is not valid yet$/));
  assert.throws(() => at({ ...good, nbf: NOW_S + 3600 }), badJwt(/^the token is not valid yet$/));
  assert.equal(at({ ...good, nbf: NOW_S + 30 }, { clockSkewSec: 30 }).exp, good.exp, 'skew lets a token in early');
  assert.throws(() => at({ ...good, nbf: NOW_S + 31 }, { clockSkewSec: 30 }), badJwt(/not valid yet/));
  assert.equal(at({ ...good, nbf: NOW_S - 100 }, { clockSkewSec: 30 }).exp, good.exp);
  for (const nbf of [String(NOW_S + 3600), null, true, [NOW_S + 3600], {}]) assert.throws(() => at({ ...good, nbf }), badJwt(/^the not-before time is not a number$/), JSON.stringify(nbf));
});

test('issuer, audience and type are checked only when asked, and exactly', () => {
  const t = (claims: Record<string, unknown>, header: Record<string, unknown> = {}) => raw({ alg: 'HS256', ...header }, { ...good, ...claims });
  assert.equal(verifyHs(t({ iss: 'x' })).iss, 'x', 'nothing asked, nothing checked');
  assert.equal(verifyHs(t({ iss: 'https://as' }), { issuer: 'https://as' }).iss, 'https://as');
  assert.throws(() => verifyHs(t({ iss: 'https://as/' }), { issuer: 'https://as' }), badJwt(/^the token is from another issuer$/));
  assert.throws(() => verifyHs(t({}), { issuer: 'https://as' }), badJwt(/^the token is from another issuer$/));
  assert.throws(() => verifyHs(t({ iss: ['https://as'] }), { issuer: 'https://as' }), badJwt(/another issuer/));
  const aud = badJwt(/^the token is for another audience$/);
  assert.equal(verifyHs(t({ aud: 'api' }), { audience: 'api' }).aud, 'api');
  assert.equal(verifyHs(t({ aud: ['x', 'api'] }), { audience: 'api' }).exp, good.exp);
  assert.throws(() => verifyHs(t({ aud: 'api-two' }), { audience: 'api' }), aud, 'a longer name that contains the audience is another audience');
  assert.throws(() => verifyHs(t({ aud: 'other' }), { audience: 'api' }), aud);
  assert.throws(() => verifyHs(t({ aud: ['x', 'y'] }), { audience: 'api' }), aud);
  assert.throws(() => verifyHs(t({ aud: [] }), { audience: 'api' }), aud);
  assert.throws(() => verifyHs(t({}), { audience: 'api' }), aud);
  assert.throws(() => verifyHs(t({ aud: { api: true } }), { audience: 'api' }), aud);
  assert.equal(verifyHs(t({ aud: 'anything' })).aud, 'anything', 'no audience asked');
  assert.equal(verifyHs(t({}, { typ: 'at+jwt' }), { typ: 'at+jwt' }).exp, good.exp);
  assert.throws(() => verifyHs(t({}, { typ: 'JWT' }), { typ: 'at+jwt' }), badJwt(/^the token type is not at\+jwt$/));
  assert.throws(() => verifyHs(t({}), { typ: 'at+jwt' }), badJwt(/^the token type is not at\+jwt$/));
  assert.equal(verifyHs(t({}, { typ: 'whatever' })).exp, good.exp, 'no type asked');
});

test('parseParams names the offender, takes a string or URLSearchParams, and has no prototype to poison', () => {
  assert.throws(() => parseParams('a=1&a=2'), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_request' && e.status === 400 && e.message === 'the parameter a appears more than once');
  assert.deepEqual({ ...parseParams(new URLSearchParams('x=1&y=%20z')) }, { x: '1', y: ' z' });
  const p = parseParams('__proto__=x&constructor=y&toString=z');
  assert.equal(p['__proto__'], 'x');
  assert.equal(Object.getPrototypeOf(p), null);
  assert.equal(({} as Record<string, unknown>)['x'], undefined);
  assert.throws(() => parseParams('__proto__=1&__proto__=2'), /more than once/);
  assert.deepEqual({ ...parseParams('') }, {});
});

// ======================================================================= hardening: authorization endpoint

type Setup = ReturnType<typeof setup>;
const tokenErr = (r: { status: number; body: Record<string, unknown> }) => [r.status, r.body.error, r.body.error_description];
const pageOrRedirect = (r: AuthorizeResult) => (r.kind === 'redirect' ? { error: new URL(r.url).searchParams.get('error'), description: new URL(r.url).searchParams.get('error_description') } : r.kind === 'error-page' ? { page: r.error, description: r.description } : { kind: r.kind });
const BOB: Subject = { id: 'bob', authTime: NOW };
const withClient = (s: Setup, over: Record<string, unknown>) => s.registry.create({ name: 'Extra', redirectUris: ['https://x.example.org/cb'], grantTypes: ['authorization_code'], scopes: ['read'], ...over } as never);

test('a client or redirect that cannot be trusted is described to the person, with the reason', () => {
  const s = setup();
  s.registry.create({ name: 'Off', clientId: 'off', redirectUris: ['https://off.example/cb'], grantTypes: ['authorization_code'], scopes: ['read'] });
  s.registry.disable('off');
  assert.deepEqual(pageOrRedirect(s.server.authorize({ response_type: 'code' }, ALICE)), { page: 'invalid_request', description: 'the request names no client' });
  assert.deepEqual(pageOrRedirect(s.server.authorize({ client_id: '', response_type: 'code' }, ALICE)), { page: 'invalid_request', description: 'the request names no client' });
  assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ client_id: 'ghost' }), ALICE)), { page: 'invalid_request', description: 'the client is not known here' });
  assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ client_id: 'off', redirect_uri: 'https://off.example/cb' }), ALICE)), { page: 'invalid_request', description: 'the client is not known here' });
  assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ redirect_uri: 'https://evil.example.com/cb' }), ALICE)), { page: 'invalid_request', description: 'that redirect_uri is not registered for this client' });
  // a client with two redirects must name one
  withClient(s, { clientId: 'two', redirectUris: ['https://two.example/a', 'https://two.example/b'] });
  const none = pageOrRedirect(s.server.authorize({ ...authReq({ client_id: 'two' }), redirect_uri: undefined }, ALICE));
  assert.equal((none as { page: string }).page, 'invalid_request');
  // a registered one is used when the request names none
  const dflt = s.server.authorize({ ...authReq(), redirect_uri: undefined }, ALICE);
  assert.equal(dflt.kind, 'consent');
  if (dflt.kind === 'consent') assert.equal(dflt.request.redirectUri, 'https://app.example.org/cb');
});

test('PKCE cannot be downgraded: a missing challenge, a missing or other method, or a malformed challenge never yields a code', () => {
  const s = setup();
  const cases: [Record<string, string | undefined>, string][] = [
    [{ code_challenge: undefined }, 'code_challenge is required (PKCE)'],
    [{ code_challenge: '' }, 'code_challenge is required (PKCE)'],
    [{ code_challenge_method: 'plain' }, 'code_challenge_method must be S256'],
    [{ code_challenge_method: 's256' }, 'code_challenge_method must be S256'],
    [{ code_challenge_method: '' }, 'code_challenge_method must be S256'],
    [{ code_challenge_method: undefined }, 'code_challenge_method must be S256'],
    [{ code_challenge: 'x'.repeat(42) }, 'code_challenge is not a base64url SHA-256'],
    [{ code_challenge: 'x'.repeat(44) }, 'code_challenge is not a base64url SHA-256'],
    [{ code_challenge: `!${'x'.repeat(43)}` }, 'code_challenge is not a base64url SHA-256'],
    [{ code_challenge: `${'x'.repeat(43)}!` }, 'code_challenge is not a base64url SHA-256'],
    [{ code_challenge: `${'x'.repeat(42)}+` }, 'code_challenge is not a base64url SHA-256'],
    [{ code_challenge: `${'x'.repeat(42)}=` }, 'code_challenge is not a base64url SHA-256'],
    [{ code_challenge: `${'x'.repeat(42)}\n` }, 'code_challenge is not a base64url SHA-256'],
  ];
  for (const [over, description] of cases) {
    const r = s.server.authorize({ ...authReq(), ...over }, ALICE);
    assert.deepEqual(pageOrRedirect(r), { error: 'invalid_request', description }, JSON.stringify(over));
    assert.equal(new URL((r as { url: string }).url).searchParams.get('code'), null);
  }
  assert.equal(s.server.authorize(authReq({ code_challenge: 'A'.repeat(43) }), ALICE).kind, 'consent', 'any 43 base64url characters have the shape of a challenge');
  assert.equal(s.server.authorize(authReq({ code_challenge: `-_${'0'.repeat(41)}` }), ALICE).kind, 'consent');
  // the same for a public client
  const r = s.server.authorize({ client_id: 'native', redirect_uri: 'http://127.0.0.1:9/cb', response_type: 'code', scope: 'read' }, ALICE);
  assert.equal(pageOrRedirect(r).description, 'code_challenge is required (PKCE)');
});

test('other authorization errors go to the registered redirect with their reasons', () => {
  const s = setup();
  withClient(s, { clientId: 'cc2', grantTypes: ['client_credentials'], redirectUris: ['https://cc.example.org/cb'] });
  const e = (o: Record<string, string | undefined>) => {
    const r = s.server.authorize({ ...authReq(), ...o }, ALICE);
    assert.equal(r.kind, 'redirect', JSON.stringify(o));
    return pageOrRedirect(r);
  };
  assert.deepEqual(e({ response_type: 'token' }), { error: 'unsupported_response_type', description: 'only response_type=code is supported' });
  assert.deepEqual(e({ response_type: undefined }), { error: 'unsupported_response_type', description: 'only response_type=code is supported' });
  assert.deepEqual(e({ client_id: 'cc2', redirect_uri: 'https://cc.example.org/cb', scope: 'read' }), { error: 'unauthorized_client', description: 'the client may not use the authorization code grant' });
  assert.deepEqual(e({ scope: 'openid nonsense' }), { error: 'invalid_scope', description: 'the scope nonsense is not known here' });
  assert.deepEqual(e({ client_id: 'native', redirect_uri: 'http://127.0.0.1:1/cb', scope: 'admin' }), { error: 'invalid_scope', description: 'the client may not ask for the scope admin' });
  // the error redirect keeps the registered query and carries state and iss only when there is a state
  const u = new URL((s.server.authorize({ ...authReq(), response_type: 'x', state: undefined }, ALICE) as { url: string }).url);
  assert.equal(u.searchParams.get('state'), null);
  assert.equal(u.searchParams.get('iss'), 'https://as.example.org');
  assert.equal(u.searchParams.get('error_description'), 'only response_type=code is supported');
  assert.equal(u.origin + u.pathname, 'https://app.example.org/cb');
  const withState = new URL((s.server.authorize({ ...authReq(), response_type: 'x', state: 'a b&c' }, ALICE) as { url: string }).url);
  assert.equal(withState.searchParams.get('state'), 'a b&c');
});

test('prompt is split on spaces without empty words; none, login, consent and max_age behave to the second', () => {
  const s = setup();
  const login = s.server.authorize(authReq({ prompt: 'login  consent' }), ALICE);
  assert.equal(login.kind, 'login');
  if (login.kind === 'login') assert.deepEqual(login.request.prompt, ['login', 'consent']);
  const plain = s.server.authorize(authReq(), undefined);
  if (plain.kind === 'login') assert.deepEqual(plain.request.prompt, []);
  assert.equal(plain.kind, 'login');
  assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ prompt: 'none' }), undefined)), { error: 'login_required', description: 'the person is not signed in' });
  assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ prompt: ' none ' }), ALICE)), { error: 'consent_required', description: 'the person has not agreed to this' });
  assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ prompt: 'none', max_age: '0' }), ALICE)), { error: 'consent_required', description: 'the person has not agreed to this' });
  // max_age: a whole number of seconds, zero allowed
  for (const bad of ['1.5', '-1', '-0.5', 'soon', '1e400', 'NaN', 'Infinity']) assert.deepEqual(pageOrRedirect(s.server.authorize(authReq({ max_age: bad }), ALICE)), { error: 'invalid_request', description: 'max_age must be a whole number of seconds' }, bad);
  assert.equal(s.server.authorize(authReq({ max_age: '0' }), ALICE).kind, 'consent', 'signed in this very instant is not older than 0');
  assert.equal(s.server.authorize(authReq({ max_age: '60' }), undefined).kind, 'login', 'no one signed in, a max_age changes nothing');
  s.t.v += 60_000;
  assert.equal(s.server.authorize(authReq({ max_age: '60' }), ALICE).kind, 'consent', 'exactly max_age old is still fresh');
  s.t.v += 1;
  assert.equal(s.server.authorize(authReq({ max_age: '60' }), ALICE).kind, 'login', 'a millisecond older is stale');
  assert.equal(s.server.authorize(authReq({ max_age: '0' }), ALICE).kind, 'login');
  assert.equal(s.server.authorize(authReq(), ALICE).kind, 'consent', 'no max_age, no limit');
});

test('consent: sensitive scopes always ask even for a first-party client, prompt=consent forces it, and agreement belongs to one person and one client', () => {
  const s = setup();
  withClient(s, { clientId: 'fp', trusted: true, scopes: ['read', 'admin', 'profile'], redirectUris: ['https://fp.example/cb'] });
  const fp = (o: Record<string, string> = {}, who: Subject = ALICE) => s.server.authorize({ ...authReq({ client_id: 'fp', redirect_uri: 'https://fp.example/cb', scope: 'read profile' }), ...o }, who);
  assert.equal(fp().kind, 'redirect', 'a first-party client is not asked about ordinary scopes');
  const adm = fp({ scope: 'read admin' });
  assert.equal(adm.kind, 'consent');
  if (adm.kind === 'consent') assert.deepEqual(adm.scopes, [
    { name: 'read', description: 'Read your data', sensitive: false, alreadyGranted: true },
    { name: 'admin', description: 'Administer everything', sensitive: true, alreadyGranted: false },
  ]);
  const forced = fp({ prompt: 'consent' });
  assert.equal(forced.kind, 'consent');
  if (forced.kind === 'consent') assert.deepEqual(forced.scopes.map((x) => [x.name, x.alreadyGranted]), [['read', false], ['profile', false]]);
  assert.deepEqual(pageOrRedirect(fp({ prompt: 'consent none' })), { error: 'consent_required', description: 'the person has not agreed to this' });
  // an ordinary client: forced consent even after agreeing
  const first = s.server.authorize(authReq({ scope: 'read' }), ALICE);
  if (first.kind === 'consent') s.server.approve(first.request, ALICE);
  assert.equal(s.server.authorize(authReq({ scope: 'read' }), ALICE).kind, 'redirect');
  assert.equal(s.server.authorize(authReq({ scope: 'read', prompt: 'consent' }), ALICE).kind, 'consent');
  // agreement is Alice's, for 'web': not Bob's, not another client's
  assert.equal(s.server.authorize(authReq({ scope: 'read' }), BOB).kind, 'consent');
  assert.equal(s.server.authorize({ client_id: 'native', redirect_uri: 'http://127.0.0.1:1/cb', response_type: 'code', scope: 'read', code_challenge: CHALLENGE, code_challenge_method: 'S256' }, ALICE).kind, 'consent');
  withClient(s, { clientId: 'web2', scopes: ['read'], redirectUris: ['https://app.example.org/cb'], secretless: true });
  assert.equal(s.server.authorize(authReq({ client_id: 'web2', scope: 'read' }), ALICE).kind, 'consent');
  // names that would run together do not share a key
  const A: Subject = { id: 'a', authTime: NOW }, AB: Subject = { id: 'ab', authTime: NOW };
  withClient(s, { clientId: 'bc', scopes: ['read'], redirectUris: ['https://bc.example/cb'] });
  withClient(s, { clientId: 'c', scopes: ['read'], redirectUris: ['https://c.example/cb'] });
  const r = s.server.authorize(authReq({ client_id: 'bc', redirect_uri: 'https://bc.example/cb', scope: 'read' }), A);
  if (r.kind === 'consent') s.server.approve(r.request, A);
  assert.equal(s.server.authorize(authReq({ client_id: 'c', redirect_uri: 'https://c.example/cb', scope: 'read' }), AB).kind, 'consent');
  assert.equal(s.server.authorize(authReq({ client_id: 'bc', redirect_uri: 'https://bc.example/cb', scope: 'read' }), A).kind, 'redirect');
});

test('what the person agreed to is not widened by a narrower grant, and a sensitive scope is never remembered', () => {
  const s = setup();
  const r = s.server.authorize(authReq({ scope: 'read profile' }), ALICE);
  if (r.kind !== 'consent') throw new Error('consent expected');
  s.server.approve(r.request, ALICE, ['read']);
  const again = s.server.authorize(authReq({ scope: 'read profile' }), ALICE);
  assert.equal(again.kind, 'consent');
  if (again.kind === 'consent') assert.deepEqual(again.scopes.map((x) => [x.name, x.alreadyGranted]), [['read', true], ['profile', false]]);
  assert.throws(() => s.server.approve(r.request, ALICE, ['read', 'write']), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_scope' && e.message === 'the scope write was not requested');
  assert.equal(redirectOf(s.server.deny(r.request)).searchParams.get('error_description'), 'the person did not agree');
});

test('a request that comes back from the browser is checked again: forged redirects, scopes and clients never get a code or an error redirect', () => {
  const s = setup();
  const r = s.server.authorize(authReq({ scope: 'read' }), ALICE);
  if (r.kind !== 'consent') throw new Error('consent expected');
  const req = r.request;
  const refuses = (f: () => unknown, code: string, message: string) => assert.throws(f, (e: unknown) => e instanceof OAuthError && e.code === code && e.status === 400 && e.message === message);
  for (const redirectUri of ['https://evil.example.com/cb', 'https://app.example.org/cb/', 'https://app.example.org/cb?x=1', '', 'javascript:alert(1)']) {
    refuses(() => s.server.approve({ ...req, redirectUri }, ALICE), 'invalid_request', 'the redirect is not valid');
    refuses(() => s.server.deny({ ...req, redirectUri }), 'invalid_request', 'the redirect is not valid');
  }
  refuses(() => s.server.approve({ ...req, clientId: 'ghost' }, ALICE), 'invalid_request', 'the client is not known here');
  refuses(() => s.server.deny({ ...req, clientId: 'ghost' }), 'invalid_request', 'the client is not known here');
  refuses(() => s.server.approve({ ...req, scopes: ['read', 'ghost'] }, ALICE), 'invalid_scope', 'the scope ghost is not known here');
  refuses(() => s.server.approve({ ...req, clientId: 'native', redirectUri: 'http://127.0.0.1:5/cb', scopes: ['admin'] }, ALICE), 'invalid_scope', 'the client may not ask for the scope admin');
  refuses(() => s.server.approve({ ...req, codeChallenge: 'short' }, ALICE), 'invalid_request', 'code_challenge is not a base64url SHA-256');
  refuses(() => s.server.approve({ ...req, codeChallenge: `${CHALLENGE}x` }, ALICE), 'invalid_request', 'code_challenge is not a base64url SHA-256');
  withClient(s, { clientId: 'cc3', grantTypes: ['client_credentials'], redirectUris: ['https://cc3.example/cb'] });
  refuses(() => s.server.approve({ ...req, clientId: 'cc3', redirectUri: 'https://cc3.example/cb' }, ALICE), 'unauthorized_client', 'the client may not use the authorization code grant');
  assert.equal(s.server.deny({ ...req, clientId: 'cc3', redirectUri: 'https://cc3.example/cb' }).kind, 'redirect', 'a denial needs only a trusted client and redirect');
  s.registry.disable('web');
  refuses(() => s.server.approve(req, ALICE), 'invalid_request', 'the client is not known here');
  refuses(() => s.server.deny(req), 'invalid_request', 'the client is not known here');
  s.registry.disable('web', false);
  assert.equal(redirectOf(s.server.approve(req, ALICE)).searchParams.get('iss'), 'https://as.example.org');
});

test('a code redirect carries state only when there was one, and every code is different', () => {
  const s = setup();
  const r = s.server.authorize({ ...authReq({ scope: 'read' }), state: undefined }, ALICE);
  if (r.kind !== 'consent') throw new Error('consent expected');
  const u = redirectOf(s.server.approve(r.request, ALICE));
  assert.equal(u.searchParams.has('state'), false);
  assert.deepEqual([...u.searchParams.keys()].sort(), ['code', 'iss']);
  const codes = new Set<string>();
  for (let i = 0; i < 5; i++) codes.add(redirectOf(s.server.approve(r.request, ALICE)).searchParams.get('code')!);
  assert.equal(codes.size, 5);
});

// ======================================================================= hardening: token endpoint

/** The registry, but its client check fails the way a broken store would, not the way a wrong secret does. */
function brokenStore(s: Setup): Registry {
  return Object.assign(Object.create(s.registry) as Registry, { authenticate() { throw new Error('the store is down'); } });
}
const GRANT_DEVICE = 'urn:ietf:params:oauth:grant-type:device_code';

test('every token endpoint answer carries the no-store headers; a 401 asks for Basic only when Basic was tried', () => {
  const s = setup();
  const headers = { 'cache-control': 'no-store', pragma: 'no-cache', 'content-type': 'application/json' };
  const ok = exchange(s, getCode(s));
  assert.deepEqual(ok.headers, headers);
  const e400 = s.server.token({ authorization: s.webAuth, body: {} });
  assert.deepEqual(e400.headers, headers);
  assert.equal(e400.status, 400);
  const e401 = s.server.token({ authorization: s.basic('web', 'wrong'), body: { grant_type: 'client_credentials' } });
  assert.deepEqual(e401.headers, { ...headers, 'www-authenticate': 'Basic realm="token"' });
  assert.equal(e401.status, 401);
  const post = s.server.token({ body: { grant_type: 'client_credentials', client_id: 'web', client_secret: 'wrong' } });
  assert.equal(post.status, 401);
  assert.deepEqual(post.headers, headers, 'no Basic attempt, no Basic challenge');
  // the headers of one answer are not shared with the next
  assert.equal((e401.headers as Record<string, string>)['www-authenticate'], 'Basic realm="token"');
  assert.equal(s.server.token({ authorization: s.webAuth, body: {} }).headers['www-authenticate'], undefined);
});

test('the token endpoint reports protocol errors with their reasons, and lets a broken store fail loudly instead of passing for a client error', () => {
  const s = setup();
  const t = (body: Record<string, string>, authorization: string | null = s.webAuth) => tokenErr(s.server.token({ authorization: authorization ?? undefined, body }));
  assert.deepEqual(t({}), [400, 'invalid_request', 'grant_type is required']);
  assert.deepEqual(t({ grant_type: '' }), [400, 'invalid_request', 'grant_type is required']);
  assert.deepEqual(t({ grant_type: 'password' }), [400, 'unsupported_grant_type', 'the grant type password is not supported']);
  assert.deepEqual(t({ grant_type: 'implicit' }), [400, 'unsupported_grant_type', 'the grant type implicit is not supported']);
  assert.deepEqual(t({ grant_type: 'authorization_code' }), [400, 'invalid_request', 'code is required']);
  assert.deepEqual(t({ grant_type: 'authorization_code', code: 'x' }), [400, 'invalid_request', 'code_verifier is required']);
  assert.deepEqual(t({ grant_type: 'authorization_code', code_verifier: VERIFIER }), [400, 'invalid_request', 'code is required']);
  assert.deepEqual(t({ grant_type: 'authorization_code', code: 'nope', code_verifier: VERIFIER }), [400, 'invalid_grant', 'the code is not valid']);
  assert.deepEqual(t({ grant_type: 'refresh_token' }), [400, 'invalid_request', 'refresh_token is required']);
  assert.deepEqual(t({ grant_type: 'refresh_token', refresh_token: 'nope' }), [400, 'invalid_grant', 'the refresh token is not valid']);
  assert.deepEqual(t({ grant_type: GRANT_DEVICE, client_id: 'tv' }, null), [400, 'invalid_request', 'device_code is required']);
  assert.deepEqual(t({ grant_type: GRANT_DEVICE, client_id: 'tv', device_code: 'nope' }, null), [400, 'invalid_grant', 'the device code is not valid']);
  // a client that does not hold the grant is told so, before anything else about the request is looked at
  assert.deepEqual(t({ grant_type: 'authorization_code', client_id: 'tv' }, null), [400, 'unauthorized_client', 'the client may not use that grant type']);
  assert.deepEqual(t({ grant_type: 'client_credentials', client_id: 'tv' }, null), [400, 'unauthorized_client', 'the client may not use that grant type']);
  assert.deepEqual(t({ grant_type: GRANT_DEVICE, device_code: 'x' }), [400, 'unauthorized_client', 'the client may not use that grant type']);
  assert.deepEqual(t({ grant_type: 'authorization_code', code: 'x', code_verifier: VERIFIER }, s.basic('web', 'wrong')), [401, 'invalid_client', 'client authentication failed']);
  // a store that is down is not "invalid_client"
  const down = new AuthorizationServer({ issuer: 'https://as.example.org', registry: brokenStore(s), signing: { alg: 'HS256', key: hsKey }, scopes: SCOPES, now: () => s.t.v, randomBytes: counter() });
  assert.throws(() => down.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials' } }), /the store is down/);
  assert.throws(() => down.deviceAuthorization({ body: { client_id: 'tv' } }), /the store is down/);
  assert.throws(() => down.revoke({ authorization: s.webAuth, body: { token: 'x' } }), /the store is down/);
});

test('an authorization code: how long it lives, what burns it, and what it must be presented with', () => {
  const s = setup();
  const bad = (r: ReturnType<typeof exchange>) => [r.body.error, r.body.error_description];
  // default life is sixty seconds, the last second included, the sixtieth not
  const c1 = getCode(s);
  s.t.v += 59_999;
  assert.equal(exchange(s, c1).status, 200);
  const c2 = getCode(s);
  s.t.v += 60_000;
  assert.deepEqual(bad(exchange(s, c2)), ['invalid_grant', 'the code has expired']);
  const short = setup({ codeTtlSec: 5 });
  const c3 = getCode(short);
  short.t.v += 4_999;
  assert.equal(exchange(short, c3).status, 200);
  const c4 = getCode(short);
  short.t.v += 5_000;
  assert.deepEqual(bad(exchange(short, c4)), ['invalid_grant', 'the code has expired']);
  // a wrong attempt burns the code: the right verifier afterwards is too late, and nothing is issued
  const c5 = getCode(s);
  assert.deepEqual(bad(exchange(s, c5, { code_verifier: 'z'.repeat(43) })), ['invalid_grant', 'the code_verifier does not match the code_challenge']);
  assert.deepEqual(bad(exchange(s, c5)), ['invalid_grant', 'the code was already used']);
  // another client's attempt burns it too, with its own reason
  const c6 = getCode(s);
  assert.deepEqual(bad(s.server.token({ body: { grant_type: 'authorization_code', client_id: 'native', code: c6, redirect_uri: 'https://app.example.org/cb', code_verifier: VERIFIER } })), ['invalid_grant', 'the code was issued to another client']);
  assert.deepEqual(bad(exchange(s, c6)), ['invalid_grant', 'the code was already used']);
  // redirect_uri: the same as asked for, or left out when the client has registered one
  assert.deepEqual(bad(exchange(s, getCode(s), { redirect_uri: 'https://app.example.org/cb/' })), ['invalid_grant', 'redirect_uri differs from the authorization request']);
  assert.deepEqual(bad(exchange(s, getCode(s), { redirect_uri: '' })), ['invalid_grant', 'redirect_uri differs from the authorization request']);
  const omitted = s.server.token({ authorization: s.webAuth, body: { grant_type: 'authorization_code', code: getCode(s), code_verifier: VERIFIER } });
  assert.equal(omitted.status, 200, 'one registered redirect: naming it is optional');
  withClient(s, { clientId: 'two', redirectUris: ['https://two.example/a', 'https://two.example/b'], grantTypes: ['authorization_code'], scopes: ['read'], authMethod: 'none' });
  const r = s.server.authorize({ ...authReq({ client_id: 'two', redirect_uri: 'https://two.example/b', scope: 'read' }) }, ALICE);
  if (r.kind !== 'consent') throw new Error('consent expected');
  const code2 = redirectOf(s.server.approve(r.request, ALICE)).searchParams.get('code')!;
  assert.deepEqual(bad(s.server.token({ body: { grant_type: 'authorization_code', client_id: 'two', code: code2, code_verifier: VERIFIER } })), ['invalid_grant', 'redirect_uri is required']);
  const code3 = redirectOf(s.server.approve(r.request, ALICE)).searchParams.get('code')!;
  assert.equal(s.server.token({ body: { grant_type: 'authorization_code', client_id: 'two', code: code3, redirect_uri: 'https://two.example/b', code_verifier: VERIFIER } }).status, 200, 'naming the redirect satisfies a client with several');
});

test('PKCE verifier: 43 to 128 characters of the unreserved set whose SHA-256 is the challenge; a verifier outside the set never works even when it hashes to the challenge', () => {
  const s = setup();
  const attempt = (verifier: string) => {
    const r = s.server.authorize(authReq({ scope: 'read', code_challenge: pkceChallenge(verifier) }), ALICE);
    const code = redirectOf(r.kind === 'consent' ? s.server.approve(r.request, ALICE) : r).searchParams.get('code')!;
    return exchange(s, code, { code_verifier: verifier });
  };
  const ok = ['a'.repeat(43), 'a'.repeat(128), 'Aa0-._~'.repeat(10), VERIFIER, '~'.repeat(60), '.'.repeat(50), '_'.repeat(50)];
  for (const v of ok) assert.equal(attempt(v).status, 200, v.slice(0, 20));
  const refused = ['a'.repeat(42), 'a'.repeat(129), 'a'.repeat(200), `!${'a'.repeat(43)}`, `${'a'.repeat(43)}!`, `${'a'.repeat(20)}+${'a'.repeat(30)}`, `${'a'.repeat(20)}/${'a'.repeat(30)}`, `${'a'.repeat(20)} ${'a'.repeat(30)}`, `${'a'.repeat(50)}\n`, `${'é'.repeat(50)}`, '=' + 'a'.repeat(50)];
  for (const v of refused) {
    const r = attempt(v);
    assert.deepEqual([r.status, r.body.error, r.body.error_description], [400, 'invalid_grant', 'the code_verifier does not match the code_challenge'], JSON.stringify(v).slice(0, 30));
    assert.equal(r.body.access_token, undefined);
  }
  assert.equal(pkceChallenge('a'.repeat(43)).length, 43);
});

test('client credentials: a public client is refused, openid needs a person, and an empty scope gives an empty token', () => {
  const s = setup();
  // the registry itself will not register such a client; a store that did would still not get a token
  assert.throws(() => s.registry.create({ name: 'Pub', clientId: 'pubcc', authMethod: 'none', grantTypes: ['client_credentials'], scopes: ['read'] }), /public client/);
  const lax = Object.assign(Object.create(s.registry) as Registry, { authenticate: () => ({ ...s.registry.get('native')!, grantTypes: ['client_credentials'] }) });
  const server = new AuthorizationServer({ issuer: 'https://as.example.org', registry: lax, signing: { alg: 'HS256', key: hsKey }, scopes: SCOPES, now: () => s.t.v, randomBytes: counter() });
  assert.deepEqual(tokenErr(server.token({ body: { grant_type: 'client_credentials', client_id: 'native', scope: 'read' } })), [400, 'unauthorized_client', 'a public client cannot use client credentials']);
  assert.deepEqual(tokenErr(s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'openid' } })), [400, 'invalid_scope', 'openid needs a person']);
  const none = s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials' } });
  assert.equal(none.status, 200);
  assert.equal(none.body.scope, '');
  assert.deepEqual(s.server.verifyAccessToken(String(none.body.access_token)).scopes, []);
  const two = s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'read  write read' } });
  assert.equal(two.body.scope, 'read write');
  assert.equal(s.server.introspect(String(two.body.access_token)).scope, 'read write');
});

test('refresh tokens: unknown, used, expired and over-scoped ones are refused with their reasons, and expiry is exact', () => {
  const s = setup({ refreshIdleSec: 100, refreshAbsoluteSec: 1000 });
  const refresh = (rt: string, extra: Record<string, string> = {}, who: Setup = s) => who.server.token({ authorization: who.webAuth, body: { grant_type: 'refresh_token', refresh_token: rt, ...extra } });
  const start = () => String(exchange(s, getCode(s, { scope: 'read write' })).body.refresh_token);
  // idle: valid until, not at, the idle second
  const a = start();
  s.t.v += 99_999;
  assert.equal(refresh(a).status, 200);
  const b = start();
  s.t.v += 100_000;
  assert.deepEqual(tokenErr(refresh(b)), [400, 'invalid_grant', 'the refresh token has expired']);
  // each use renews the idle time, up to the absolute limit
  let rt = start();
  for (let i = 0; i < 11; i++) {
    s.t.v += 90_000;
    const r = refresh(rt);
    assert.equal(r.status, 200, `step ${i}`);
    rt = String(r.body.refresh_token);
  }
  s.t.v += 90_000;
  assert.equal(tokenErr(refresh(rt))[2], 'the refresh token has expired', 'the thousand seconds are up');
  // used: refused with its own reason, and the family goes
  const u = start();
  refresh(u);
  assert.deepEqual(tokenErr(refresh(u)), [400, 'invalid_grant', 'the refresh token was already used']);
  assert.equal(s.server.familyRevoked(u), true);
  // scope
  const w = start();
  assert.deepEqual(tokenErr(refresh(w, { scope: 'read admin' })), [400, 'invalid_scope', 'the scope admin was not in the original grant']);
  const sp = refresh(w, { scope: 'write   read  write' });
  assert.equal(sp.body.scope, 'write read', 'repeats and blanks are dropped');
  assert.equal(s.server.verifyAccessToken(String(sp.body.access_token)).scopes.join(), 'write,read');
  assert.equal(refresh(String(sp.body.refresh_token), { scope: '' }).body.scope, '', 'asking for nothing gives nothing');
  assert.equal(refresh(String(sp.body.refresh_token)).status, 400, 'that one was used');
});

test('refresh lifetime follows the shorter of idle and absolute, and shows in introspection', () => {
  const s = setup({ refreshAbsoluteSec: 100 });
  const t0 = s.t.v;
  const rt = String(exchange(s, getCode(s)).body.refresh_token);
  assert.deepEqual(s.server.introspect(rt), { active: true, scope: 'openid read', client_id: 'web', sub: 'alice', exp: (t0 + 100_000) / 1000, token_type: 'refresh_token' });
  s.t.v = t0 + 99_999;
  assert.equal(s.server.introspect(rt).active, true);
  s.t.v = t0 + 100_000;
  assert.deepEqual(s.server.introspect(rt), { active: false });
  const idle = setup({ refreshIdleSec: 50, refreshAbsoluteSec: 5000 });
  const rt2 = String(exchange(idle, getCode(idle)).body.refresh_token);
  assert.equal(idle.server.introspect(rt2).exp, (idle.t.v + 50_000) / 1000);
  idle.t.v += 49_999;
  assert.equal(idle.server.introspect(rt2).active, true);
  idle.t.v += 1;
  assert.deepEqual(idle.server.introspect(rt2), { active: false }, 'idle time alone ends it');
  // a token that was rotated is no longer live
  const s3 = setup();
  const first = String(exchange(s3, getCode(s3)).body.refresh_token);
  s3.server.token({ authorization: s3.webAuth, body: { grant_type: 'refresh_token', refresh_token: first } });
  assert.deepEqual(s3.server.introspect(first), { active: false });
});

test('a refresh token with no person behind it has no sub; a client-credentials grant gets none at all', () => {
  const s = setup();
  const cc = s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'read' } });
  assert.equal(cc.body.refresh_token, undefined);
  const live = s.server.introspect(String(cc.body.access_token));
  assert.deepEqual(Object.keys(live).sort(), ['active', 'client_id', 'exp', 'iss', 'jti', 'scope', 'sub', 'token_type']);
  assert.deepEqual([live.sub, live.token_type, live.iss, live.client_id], ['web', 'Bearer', 'https://as.example.org', 'web']);
});

test('the access token: audience, key, type, scope claim and refusal reasons', () => {
  const api = setup({ audience: 'https://api.example.org' });
  const t = exchange(api, getCode(api)).body;
  assert.equal(api.server.verifyAccessToken(String(t.access_token)).sub, 'alice');
  const claims = JSON.parse(Buffer.from(String(t.access_token).split('.')[1]!, 'base64url').toString());
  assert.equal(claims.aud, 'https://api.example.org');
  assert.equal(claims.iss, 'https://as.example.org');
  assert.equal(claims.exp - claims.iat, 600);
  // the same token is for another audience at a server that expects the issuer
  const plain = new AuthorizationServer({ issuer: 'https://as.example.org', registry: api.registry, signing: { alg: 'HS256', key: 'a-signing-secret-of-decent-length', kid: 'k1' }, scopes: SCOPES, now: () => api.t.v, randomBytes: counter() });
  assert.throws(() => plain.verifyAccessToken(String(t.access_token)), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_token' && e.status === 401 && /another audience/.test(e.message));
  // an ID token is not an access token
  const s0 = setup();
  const idt = String(exchange(s0, getCode(s0)).body.id_token);
  assert.throws(() => s0.server.verifyAccessToken(idt), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_token' && e.status === 401);
  const typed = signJwt({ alg: 'HS256', key: 'a-signing-secret-of-decent-length', kid: 'k1' }, { iss: 'https://as.example.org', sub: 'x', aud: 'https://as.example.org', exp: NOW_S + 60, jti: 'j0', client_id: 'web' });
  assert.throws(() => plain.verifyAccessToken(typed), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_token' && /^the token type is not at\+jwt$/.test(e.message));
  // a token from another key, from nowhere, and an expired one
  const stranger = signJwt({ alg: 'HS256', key: randomBytes(32), kid: 'k1' }, { iss: 'https://as.example.org', aud: 'https://as.example.org', exp: NOW_S + 60, jti: 'x' }, 'at+jwt');
  assert.throws(() => plain.verifyAccessToken(stranger), (e: unknown) => e instanceof OAuthError && e.status === 401 && /signature/.test(e.message));
  assert.throws(() => plain.verifyAccessToken('x.y'), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_token');
  assert.throws(() => plain.verifyAccessToken(''), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_token');
  // a token this server signed without a scope claim has no scopes
  const bare = signJwt({ alg: 'HS256', key: 'a-signing-secret-of-decent-length', kid: 'k1' }, { iss: 'https://as.example.org', sub: 'x', aud: 'https://as.example.org', exp: NOW_S + 60, jti: 'j1', client_id: 'web' }, 'at+jwt');
  const v = plain.verifyAccessToken(bare);
  assert.deepEqual([v.sub, v.clientId, v.scopes, v.jti, v.exp], ['x', 'web', [], 'j1', NOW_S + 60]);
  assert.equal(plain.introspect(bare).scope, '');
});

test('a server whose key has no kid, and one signing with RS256 or ES256, issue tokens it can check', () => {
  const noKid = setup({ signing: { alg: 'HS256', key: hsKey } });
  assert.equal(noKid.server.verifyAccessToken(String(exchange(noKid, getCode(noKid)).body.access_token)).sub, 'alice');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  for (const signing of [{ alg: 'RS256', key: rsa.privateKey, kid: 'r' }, { alg: 'ES256', key: ec.privateKey, kid: 'e' }, { alg: 'RS256', key: rsa.privateKey }] as SigningKey[]) {
    const s = setup({ signing });
    const t = exchange(s, getCode(s)).body;
    assert.equal(s.server.verifyAccessToken(String(t.access_token)).sub, 'alice', signing.alg);
    assert.equal(s.server.introspect(String(t.access_token)).active, true);
    const pub = signing.alg === 'RS256' ? rsa.publicKey : ec.publicKey;
    assert.equal(verifyJwt(String(t.id_token), [{ alg: signing.alg, key: pub, ...(signing.kid ? { kid: signing.kid } : {}) }], { now: s.t.v, audience: 'web' }).sub, 'alice');
  }
  // one signed by a different key of the same kind is not ours
  const s = setup({ signing: { alg: 'ES256', key: ec.privateKey } });
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const forged = signJwt({ alg: 'ES256', key: other.privateKey }, { iss: 'https://as.example.org', aud: 'https://as.example.org', exp: NOW_S + 60, jti: 'j' }, 'at+jwt');
  assert.throws(() => s.server.verifyAccessToken(forged), /signature/);
});

test('scope implications are followed once, even in a loop, and unknown names pass through', () => {
  const s = setup({ scopes: [{ name: 'a', description: 'A', implies: ['b', 'c'] }, { name: 'b', description: 'B', implies: ['a', 'd'] }, { name: 'c', description: 'C', implies: ['d'] }, { name: 'd', description: 'D' }] });
  assert.deepEqual(s.server.expandScopes(['a']).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(s.server.expandScopes(['b']).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(s.server.expandScopes(['c']).sort(), ['c', 'd']);
  assert.deepEqual(s.server.expandScopes(['d', 'd', 'c']).sort(), ['c', 'd']);
  assert.deepEqual(s.server.expandScopes(['unlisted']), ['unlisted']);
});

// ======================================================================= hardening: device grant

type DeviceStart = { device_code: string; user_code: string; interval: number; expires_in: number };
const startDevice = (s: Setup, scope = 'read profile') => s.server.deviceAuthorization({ body: { client_id: 'tv', scope } }).body as unknown as DeviceStart;
const pollDevice = (s: Setup, code: string, client = 'tv') => s.server.token({ body: { grant_type: GRANT_DEVICE, client_id: client, device_code: code } });

test('the device authorization answer has the no-store headers and refuses a client without the device grant', () => {
  const s = setup();
  const ok = s.server.deviceAuthorization({ body: { client_id: 'tv' } });
  assert.deepEqual(ok.headers, { 'cache-control': 'no-store', 'content-type': 'application/json' });
  const bad = s.server.deviceAuthorization({ authorization: s.webAuth, body: {} });
  assert.deepEqual([bad.status, bad.body.error, bad.body.error_description], [400, 'unauthorized_client', 'the client may not use the device grant']);
  assert.deepEqual(bad.headers, { 'cache-control': 'no-store', 'content-type': 'application/json' });
  const custom = setup({ deviceTtlSec: 90, deviceIntervalSec: 7, deviceVerificationUri: 'https://short.example/go' });
  const d = custom.server.deviceAuthorization({ body: { client_id: 'tv' } }).body as unknown as DeviceStart & { verification_uri: string; verification_uri_complete: string };
  assert.deepEqual([d.expires_in, d.interval, d.verification_uri], [90, 7, 'https://short.example/go']);
  assert.equal(d.verification_uri_complete, `https://short.example/go?user_code=${d.user_code}`);
});

test('device polling: exact intervals, slow_down growth and its message, expiry to the millisecond', () => {
  const s = setup();
  const d = startDevice(s);
  const err = (r: ReturnType<typeof pollDevice>) => [r.body.error, r.body.error_description];
  s.t.v += 1_000;
  assert.deepEqual(err(pollDevice(s, d.device_code)), ['slow_down', 'poll no faster than every 5 seconds']);
  s.t.v += 6_000;
  assert.deepEqual(err(pollDevice(s, d.device_code)), ['slow_down', 'poll no faster than every 10 seconds'], 'the interval grew by five');
  s.t.v += 14_999;
  assert.deepEqual(err(pollDevice(s, d.device_code)), ['slow_down', 'poll no faster than every 15 seconds'], 'one millisecond early at the new interval of 15 seconds');
  s.t.v += 20_000;
  assert.deepEqual(err(pollDevice(s, d.device_code)), ['authorization_pending', 'the person has not approved yet'], 'exactly on time');
  const s2 = setup();
  const e = startDevice(s2);
  s2.t.v += 5_000;
  assert.equal(pollDevice(s2, e.device_code).body.error, 'authorization_pending', 'exactly the interval after the last poll is allowed');
  // expiry: the last millisecond is still open, the expiry instant is not
  const s3 = setup({ deviceTtlSec: 100 });
  const f = startDevice(s3);
  s3.t.v += 99_999;
  assert.equal(pollDevice(s3, f.device_code).body.error, 'authorization_pending');
  s3.t.v += 1;
  assert.deepEqual(err(pollDevice(s3, f.device_code)), ['expired_token', 'the device code has expired']);
  assert.equal(pollDevice(s3, f.device_code).body.error, 'invalid_grant', 'an expired code is forgotten');
  const s4 = setup({ deviceTtlSec: 100 });
  const g = startDevice(s4);
  s4.t.v += 100_000;
  assert.equal(pollDevice(s4, g.device_code).body.error, 'expired_token', 'exactly at the instant');
  assert.throws(() => s4.server.lookupUserCode(g.user_code, 'ip'), (x: unknown) => x instanceof OAuthError && x.code === 'invalid_grant', 'the user code went with it');
  const early = setup({ deviceIntervalSec: 2 });
  const h = startDevice(early);
  early.t.v += 1_999;
  assert.deepEqual(err(pollDevice(early, h.device_code)), ['slow_down', 'poll no faster than every 2 seconds']);
  const onTime = setup({ deviceIntervalSec: 2 });
  const i = startDevice(onTime);
  onTime.t.v += 2_000;
  assert.equal(pollDevice(onTime, i.device_code).body.error, 'authorization_pending');
});

test('device user codes: expired, approved, denied and unknown ones are not valid, and what is approved is what was asked for or less', () => {
  const s = setup({ deviceTtlSec: 100 });
  const invalid = (f: () => unknown) => assert.throws(f, (e: unknown) => e instanceof OAuthError && e.code === 'invalid_grant' && e.status === 400 && e.message === 'that code is not valid');
  const d = startDevice(s);
  s.t.v += 99_999;
  assert.equal(s.server.lookupUserCode(d.user_code, 'ip').client.clientId, 'tv');
  s.t.v += 1;
  invalid(() => s.server.lookupUserCode(d.user_code, 'ip'));
  const a = startDevice(s);
  assert.throws(() => s.server.approveDevice(a.user_code, ALICE, 'ip', ['read', 'admin']), (e: unknown) => e instanceof OAuthError && e.code === 'invalid_scope' && e.message === 'the scope admin was not requested');
  s.server.approveDevice(a.user_code, ALICE, 'ip', ['read']);
  invalid(() => s.server.approveDevice(a.user_code, BOB, 'ip'));
  invalid(() => s.server.denyDevice(a.user_code, 'ip'));
  invalid(() => s.server.lookupUserCode(a.user_code, 'ip'));
  s.t.v += 6_000;
  const tok = pollDevice(s, a.device_code);
  assert.equal(tok.status, 200);
  assert.equal(tok.body.scope, 'read', 'the person gave less than was asked');
  assert.deepEqual(s.server.verifyAccessToken(String(tok.body.access_token)).scopes, ['read']);
  assert.equal(s.server.verifyAccessToken(String(tok.body.access_token)).sub, 'alice');
  const b = startDevice(s);
  s.server.denyDevice(b.user_code, 'ip');
  invalid(() => s.server.lookupUserCode(b.user_code, 'ip'));
  s.t.v += 6_000;
  assert.deepEqual(tokenErr(pollDevice(s, b.device_code)), [400, 'access_denied', 'the person refused']);
  assert.equal(pollDevice(s, b.device_code).body.error, 'invalid_grant', 'a refused code is forgotten');
  const c = startDevice(s, 'read');
  s.server.approveDevice(c.user_code, ALICE, 'ip');
  s.t.v += 6_000;
  assert.equal(pollDevice(s, c.device_code).body.scope, 'read', 'approving without a list grants what was asked');
  const none = startDevice(s, 'read profile');
  s.server.approveDevice(none.user_code, ALICE, 'ip', []);
  s.t.v += 6_000;
  assert.equal(pollDevice(s, none.device_code).body.scope, '', 'an empty list grants nothing');
  assert.equal(startDevice(s, '').user_code.length, 9);
});

test('device user-code guessing: the lockout ends exactly on time and failures older than the window are forgotten', () => {
  const lock = (o: Partial<ServerOptions> = {}) => {
    const s = setup({ deviceTtlSec: 100_000, ...o });
    const d = startDevice(s);
    const guess = (src = 'evil') => { try { s.server.lookupUserCode('BBBB-BBBB', src); } catch { /* wrong on purpose */ } };
    const tryReal = (src = 'evil') => { try { return s.server.lookupUserCode(d.user_code, src).client.clientId; } catch (e) { return (e as OAuthError).status; } };
    return { s, d, guess, tryReal };
  };
  // five wrong codes lock a source for 15 minutes: to the millisecond
  const a = lock();
  for (let i = 0; i < 4; i++) a.guess();
  assert.equal(a.tryReal(), 'tv', 'four wrong codes do not lock; a right one clears the count');
  for (let i = 0; i < 5; i++) a.guess();
  assert.throws(() => a.s.server.lookupUserCode(a.d.user_code, 'evil'), (e: unknown) => e instanceof OAuthError && e.code === 'access_denied' && e.status === 429 && e.message === 'too many wrong codes; try again later');
  a.s.t.v += 899_999;
  assert.equal(a.tryReal(), 429);
  a.s.t.v += 1;
  assert.equal(a.tryReal(), 'tv', 'the lock ends at its instant');
  // failures spread over more than the window do not add up
  const b = lock();
  for (let i = 0; i < 4; i++) b.guess();
  b.s.t.v += 900_001;
  for (let i = 0; i < 4; i++) b.guess();
  assert.equal(b.tryReal(), 'tv', 'a new window starts after the old one');
  // exactly one window later still counts as the same window
  const c = lock();
  for (let i = 0; i < 4; i++) c.guess();
  c.s.t.v += 900_000;
  c.guess();
  assert.equal(c.tryReal(), 429);
  // the window and the limit are the server's own when set
  const d = lock({ deviceLockMs: 1_000, deviceMaxFailures: 3 });
  d.guess(); d.guess();
  d.s.t.v += 1_500;
  d.guess(); d.guess();
  assert.equal(d.tryReal(), 'tv', 'two and two over a 1 s window never reach three');
  d.guess(); d.guess(); d.guess();
  assert.equal(d.tryReal(), 429);
  d.s.t.v += 1_000;
  assert.equal(d.tryReal(), 'tv');
});

// ======================================================================= hardening: revocation and introspection

test('revocation answers are the same for every outcome and never leak who owns what', () => {
  const s = setup();
  const t = exchange(s, getCode(s)).body;
  const other = s.registry.create({ name: 'Other', clientId: 'other', redirectUris: ['https://o.example.org/cb'] });
  const otherAuth = s.basic('other', other.secret!);
  const same = s.server.revoke({ authorization: s.webAuth, body: { token: 'garbage' } });
  assert.deepEqual([same.status, same.body, same.headers], [200, {}, { 'cache-control': 'no-store' }]);
  assert.deepEqual(s.server.revoke({ authorization: otherAuth, body: { token: String(t.refresh_token) } }).body, {});
  assert.equal(s.server.familyRevoked(String(t.refresh_token)), false, 'another client cannot end this grant');
  assert.equal(s.server.verifyAccessToken(String(t.access_token)).sub, 'alice');
  assert.equal(s.server.token({ authorization: s.webAuth, body: { grant_type: 'refresh_token', refresh_token: String(t.refresh_token) } }).status, 200, 'and the token still works for its owner');
  const missing = s.server.revoke({ authorization: s.webAuth, body: {} });
  assert.deepEqual([missing.status, missing.body.error, missing.body.error_description, missing.headers], [400, 'invalid_request', 'token is required', { 'cache-control': 'no-store' }]);
  const unauth = s.server.revoke({ authorization: s.basic('web', 'wrong'), body: { token: 'x' } });
  assert.deepEqual([unauth.status, unauth.body.error, unauth.headers], [401, 'invalid_client', { 'cache-control': 'no-store' }]);
  const t2 = exchange(s, getCode(s)).body;
  assert.equal(s.server.revoke({ authorization: s.webAuth, body: { token: String(t2.refresh_token) } }).status, 200);
  assert.equal(s.server.familyRevoked(String(t2.refresh_token)), true);
  assert.equal(s.server.familyRevoked('never-issued'), undefined);
  assert.throws(() => s.server.verifyAccessToken(String(t2.access_token)), /the token was revoked/);
});

test('revoking a person ends only that person\'s grants', () => {
  const s = setup();
  const codeFor = (who: Subject) => {
    const r = s.server.authorize(authReq(), who);
    if (r.kind !== 'consent') throw new Error('consent expected');
    return redirectOf(s.server.approve(r.request, who)).searchParams.get('code')!;
  };
  const a = exchange(s, codeFor(ALICE)).body;
  const b = exchange(s, codeFor(BOB)).body;
  const machine = s.server.token({ authorization: s.webAuth, body: { grant_type: 'client_credentials', scope: 'read' } }).body;
  assert.equal(s.server.revokeSubject('alice'), 1);
  assert.throws(() => s.server.verifyAccessToken(String(a.access_token)), /revoked/);
  assert.equal(s.server.verifyAccessToken(String(b.access_token)).sub, 'bob');
  assert.equal(s.server.verifyAccessToken(String(machine.access_token)).sub, 'web');
  assert.equal(s.server.introspect(String(b.refresh_token)).active, true);
  assert.equal(s.server.revokeSubject('nobody'), 0);
  assert.equal(s.server.revokeSubject('bob'), 1);
});

test('introspection names the token type and ends a token when its grant is revoked', () => {
  const s = setup();
  const t = exchange(s, getCode(s)).body;
  const live = s.server.introspect(String(t.access_token));
  assert.deepEqual([live.token_type, live.iss, live.jti === s.server.verifyAccessToken(String(t.access_token)).jti, live.exp === s.server.verifyAccessToken(String(t.access_token)).exp], ['Bearer', 'https://as.example.org', true, true]);
  assert.equal(s.server.introspect(String(t.refresh_token)).token_type, 'refresh_token');
  s.server.revoke({ authorization: s.webAuth, body: { token: String(t.access_token) } });
  assert.deepEqual(s.server.introspect(String(t.access_token)), { active: false });
  assert.equal(s.server.introspect(String(t.refresh_token)).active, true, 'revoking an access token leaves the refresh token');
  assert.deepEqual(s.server.introspect(''), { active: false });
});

test('a registry that fails to resolve a redirect is treated as "not registered", never as permission', () => {
  const s = setup();
  const r = s.server.authorize(authReq({ scope: 'read' }), ALICE);
  if (r.kind !== 'consent') throw new Error('consent expected');
  const broken = Object.assign(Object.create(s.registry) as Registry, { resolveRedirect() { throw new Error('lookup failed'); } });
  const server = new AuthorizationServer({ issuer: 'https://as.example.org', registry: broken, signing: { alg: 'HS256', key: hsKey }, scopes: SCOPES, now: () => s.t.v, randomBytes: counter() });
  assert.deepEqual(pageOrRedirect(server.authorize(authReq(), ALICE)), { page: 'invalid_request', description: 'the redirect is not valid' });
  assert.throws(() => server.approve(r.request, ALICE), (e: unknown) => e instanceof OAuthError && e.message === 'the redirect is not valid');
  assert.throws(() => server.deny(r.request), (e: unknown) => e instanceof OAuthError && e.message === 'the redirect is not valid');
});
