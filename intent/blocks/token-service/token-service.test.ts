import assert from 'node:assert/strict';
import { generateKeyPairSync, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { BadJwt, TokenRefused, TokenService, decodeJwt, encodeJwt, hs256, jwks } from './index.ts';
import type { JwtKey, Options } from './index.ts';

const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ES: JwtKey = { alg: 'ES256', publicKey: ec.publicKey, privateKey: ec.privateKey };
const HS: JwtKey = { alg: 'HS256', secret: Buffer.from('0123456789abcdef0123456789abcdef') };
let n = 0;
const rnd = (len: number) => Buffer.alloc(len, 0).fill(String.fromCharCode(97 + (n++ % 26)));
const make = (o: Partial<Options> = {}) => {
  const t = { now: 1_700_000_000_000 };
  const svc = new TokenService({ issuer: 'https://id.example.org', audience: 'api', keys: { k1: ES, h1: HS }, currentKid: 'k1', now: () => t.now, random: rnd, ...o });
  return { svc, t };
};
const grant = { sub: 'ana', clientId: 'web', scope: ['read', 'write'] };
const refused = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof TokenRefused, String(e));
    return e.why;
  }
  return 'ok';
};

test('RFC 7515 appendix A.1: the published HS256 token verifies, and one changed character does not', () => {
  const key = Buffer.from('AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow', 'base64url');
  // RFC 7515 A.1: header and payload are built from the RFC's JSON texts and signed with the RFC key; the computed signature must equal the published segment.
  const b64j = (s: string) => Buffer.from(s).toString('base64url');
  const input = `${b64j('{"typ":"JWT",\r\n "alg":"HS256"}')}.${b64j('{"iss":"joe",\r\n "exp":1300819380,\r\n "http://example.com/is_root":true}')}`;
  assert.equal(hs256(input, key), 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
  const token = `${input}.${hs256(input, key)}`;
  const [h, p, s] = token.split('.');
  assert.equal(hs256(`${h}.${p}`, key), s);
  const { claims } = decodeJwt(token, () => ({ alg: 'HS256', secret: key }), { typ: 'JWT' });
  assert.equal(claims['iss'], 'joe');
  assert.equal(claims['exp'], 1300819380);
  assert.throws(() => decodeJwt(`${h}.${p}.${s!.slice(0, -1)}A`, () => ({ alg: 'HS256', secret: key })), /signature/);
});

test('JWT hardening: none, algorithm confusion, foreign key headers and bad shapes are refused', () => {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const resolve = (kid: string | undefined): JwtKey | undefined => (kid === 'k1' ? ES : kid === 'h1' ? HS : undefined);
  const none = `${b({ alg: 'none', kid: 'k1' })}.${b({ sub: 'x' })}.`;
  assert.throws(() => decodeJwt(none, resolve), BadJwt);
  assert.throws(() => decodeJwt(`${b({ alg: 'none', kid: 'k1' })}.${b({ sub: 'x' })}.AAAA`, resolve), /algorithm/);
  // classic confusion: sign with HS256 using the public key bytes as the secret, naming the ES256 key
  const pub = ec.publicKey.export({ type: 'spki', format: 'der' });
  const input = `${b({ alg: 'HS256', kid: 'k1' })}.${b({ sub: 'x' })}`;
  const forged = `${input}.${createHmac('sha256', pub).update(input).digest('base64url')}`;
  assert.throws(() => decodeJwt(forged, resolve), /algorithm/);
  for (const bad of [{ jku: 'https://evil.example/keys' }, { jwk: {} }, { x5u: 'x' }, { crit: ['b64'] }]) {
    const tok = encodeJwt({ ...bad }, { sub: 'x' }, { ...HS, kid: 'h1' });
    assert.throws(() => decodeJwt(tok, resolve), /header is not accepted/);
  }
  assert.throws(() => decodeJwt(encodeJwt({}, { sub: 'x' }, { ...HS, kid: 'zzz' }), resolve), /unknown key/);
  assert.throws(() => decodeJwt('a.b', resolve), /three parts/);
  assert.throws(() => decodeJwt('a'.repeat(9000), resolve), /size/);
  assert.throws(() => decodeJwt(encodeJwt({}, { sub: 'x' }, { ...HS, kid: 'h1' }), resolve, { typ: 'at+jwt' }), /typ/);
  assert.throws(() => decodeJwt(`${b({ alg: 'ES256', kid: 'k1' })}.${b({})}.${Buffer.alloc(10).toString('base64url')}`, resolve), /signature/, 'a short ES256 signature');
});

test('issue gives a bearer pair; the access token is an RFC 9068 at+jwt with the standard claims', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  assert.equal(p.token_type, 'Bearer');
  assert.equal(p.expires_in, 600);
  assert.equal(p.scope, 'read write');
  const { header, claims } = decodeJwt(p.access_token, (k) => (k === 'k1' ? ES : undefined), { typ: 'at+jwt' });
  assert.equal(header['alg'], 'ES256');
  assert.equal(header['kid'], 'k1');
  assert.deepEqual([claims['iss'], claims['sub'], claims['aud'], claims['client_id'], claims['scope'], claims['iat'], claims['exp']], ['https://id.example.org', 'ana', 'api', 'web', 'read write', 1_700_000_000, 1_700_000_600]);
  assert.match(String(claims['jti']), /./);
  const i = svc.introspect(p.access_token);
  assert.deepEqual([i.active, i.sub, i.scope, i.token_type, i.client_id], [true, 'ana', 'read write', 'access_token', 'web']);
});

/** A token with one signature character changed for a different one, so the signature always differs. Changing the last characters can leave the decoded bytes the same, because base64url's last character carries padding bits. */
const tamper = (jwt: string): string => {
  const i = jwt.lastIndexOf('.') + 5;
  return jwt.slice(0, i) + (jwt[i] === 'A' ? 'B' : 'A') + jwt.slice(i + 1);
};

test('introspection says only {active:false} to anything wrong', () => {
  const { svc, t } = make();
  const p = svc.issue(grant);
  const other = make({ keys: { k1: { alg: 'ES256', ...generateKeyPairSync('ec', { namedCurve: 'P-256' }) } as JwtKey } });
  const foreign = other.svc.issue(grant).access_token;
  for (const bad of [foreign, 'nonsense', '', 'a.b.c', tamper(p.access_token), p.refresh_token + 'x', undefined as unknown as string]) assert.deepEqual(svc.introspect(bad), { active: false });
  t.now += 600_000;
  assert.deepEqual(svc.introspect(p.access_token), { active: false }, 'expired at its exp second');
  assert.equal(svc.introspect(p.refresh_token).active, true, 'the refresh token outlives it');
});

test('refresh rotates: a new pair each time, the old refresh token stops working, scope may narrow but not widen', () => {
  const { svc, t } = make();
  const p1 = svc.issue(grant);
  t.now += 20_000;
  const p2 = svc.refresh(p1.refresh_token, { clientId: 'web' });
  assert.notEqual(p2.refresh_token, p1.refresh_token);
  assert.equal(svc.introspect(p2.refresh_token).active, true);
  assert.equal(svc.introspect(p1.refresh_token).active, false, 'the used one is no longer a live token');
  assert.equal(refused(() => svc.refresh(p2.refresh_token, { clientId: 'web', scope: ['read', 'admin'] })), 'scope_widened');
  const p3 = svc.refresh(p2.refresh_token, { clientId: 'web', scope: ['read'] });
  assert.equal(p3.scope, 'read');
  t.now += 20_000;
  assert.equal(refused(() => svc.refresh(p3.refresh_token, { clientId: 'web', scope: ['read', 'write'] })), 'scope_widened', 'what was given up stays given up');
});

test('reusing a spent refresh token after the grace is theft: the family and its access tokens end', () => {
  const { svc, t } = make();
  const p1 = svc.issue(grant);
  t.now += 1000;
  const p2 = svc.refresh(p1.refresh_token, { clientId: 'web' });
  t.now += 11_000;
  assert.equal(refused(() => svc.refresh(p1.refresh_token, { clientId: 'web' })), 'reused');
  assert.equal(svc.introspect(p2.access_token).active, false, 'the thief\'s and the owner\'s tokens both end');
  assert.equal(svc.introspect(p2.refresh_token).active, false);
  assert.equal(refused(() => svc.refresh(p2.refresh_token, { clientId: 'web' })), 'revoked');
  assert.deepEqual(svc.sessions('ana'), []);
});

test('a retry within the grace is a lost response, not theft: it is answered, and the newest token is the one that counts', () => {
  const { svc, t } = make();
  const p1 = svc.issue(grant);
  const lost = svc.refresh(p1.refresh_token, { clientId: 'web' });
  t.now += 5000;
  const retry = svc.refresh(p1.refresh_token, { clientId: 'web' });
  assert.notEqual(retry.refresh_token, lost.refresh_token);
  assert.equal(svc.introspect(retry.refresh_token).active, true);
  assert.equal(svc.introspect(lost.refresh_token).active, false);
  t.now += 20_000;
  assert.equal(refused(() => svc.refresh(p1.refresh_token, { clientId: 'web' })), 'reused');
});

test('refresh is bound to its client; another client presenting it ends the family', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  assert.equal(refused(() => svc.refresh(p.refresh_token, { clientId: 'other' })), 'wrong_client');
  assert.equal(svc.introspect(p.refresh_token).active, false);
});

test('refresh lifetimes: idle expiry slides with use, the absolute limit does not', () => {
  const { svc, t } = make({ refreshIdleMs: 1000_000, refreshAbsoluteMs: 2500_000 });
  let p = svc.issue(grant);
  for (let i = 0; i < 2; i++) {
    t.now += 900_000;
    p = svc.refresh(p.refresh_token, { clientId: 'web' });
  }
  t.now += 700_000;
  assert.equal(refused(() => svc.refresh(p.refresh_token, { clientId: 'web' })), 'expired', 'sliding idle windows never carry it past the absolute limit');
  const q = make({ refreshIdleMs: 1000_000 });
  const a = q.svc.issue(grant);
  q.t.now += 1000_000;
  assert.equal(refused(() => q.svc.refresh(a.refresh_token, { clientId: 'web' })), 'expired');
});

test('sender binding: a bound token is useless without the key thumbprint it was made for', () => {
  const { svc } = make();
  const p = svc.issue({ ...grant, binding: 'thumb-1' });
  assert.equal(p.token_type, 'DPoP');
  assert.equal(svc.introspect(p.access_token).active, false, 'presented bare');
  assert.equal(svc.introspect(p.access_token, { binding: 'thumb-2' }).active, false);
  const ok = svc.introspect(p.access_token, { binding: 'thumb-1' });
  assert.deepEqual([ok.active, ok.cnf], [true, { jkt: 'thumb-1' }]);
  assert.equal(refused(() => svc.refresh(p.refresh_token, { clientId: 'web' })), 'wrong_binding');
  assert.equal(svc.refresh(p.refresh_token, { clientId: 'web', binding: 'thumb-1' }).token_type, 'DPoP');
});

test('revoking a refresh token ends its family; revoking an access token ends only that token', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  const q = svc.refresh(p.refresh_token, { clientId: 'web' });
  const other = svc.issue({ ...grant, sub: 'bo' });
  svc.revoke('not-a-token');
  svc.revoke(q.access_token);
  assert.equal(svc.introspect(q.access_token).active, false);
  assert.equal(svc.introspect(q.refresh_token).active, true);
  svc.revoke(q.refresh_token);
  assert.equal(svc.introspect(q.refresh_token).active, false);
  assert.equal(svc.introspect(other.access_token).active, true, 'nobody else is touched');
});

test('sessions: listed per person, and ending one ends its tokens and nothing else', () => {
  const { svc, t } = make();
  const a = svc.issue({ ...grant, sid: 'laptop' });
  t.now += 1000;
  const b = svc.issue({ ...grant, sid: 'phone', clientId: 'mobile' });
  assert.deepEqual(svc.sessions('ana').map((s) => [s.sid, s.clientId]), [['laptop', 'web'], ['phone', 'mobile']]);
  assert.equal(svc.revokeSession('laptop'), true);
  assert.equal(svc.introspect(a.access_token).active, false);
  assert.equal(svc.introspect(a.refresh_token).active, false);
  assert.equal(svc.introspect(b.access_token).active, true);
  assert.deepEqual(svc.sessions('ana').map((s) => s.sid), ['phone']);
  assert.equal(svc.revokeSession('nope'), false);
});

test('revoking a person ends everything issued up to then, and a later sign-in works', () => {
  const { svc, t } = make();
  const old = svc.issue(grant);
  const bo = svc.issue({ ...grant, sub: 'bo' });
  svc.revokeSubject('ana');
  assert.equal(svc.introspect(old.access_token).active, false);
  assert.equal(svc.introspect(old.refresh_token).active, false);
  assert.equal(refused(() => svc.refresh(old.refresh_token, { clientId: 'web' })), 'revoked');
  assert.equal(svc.introspect(bo.access_token).active, true);
  t.now += 1000;
  const fresh = svc.issue(grant);
  assert.equal(svc.introspect(fresh.access_token).active, true);
});

test('token exchange: narrower scope, an allowed audience, an actor, and never longer than the original', () => {
  const { svc, t } = make({ exchangeAudiences: ['billing'] });
  const p = svc.issue(grant);
  t.now += 300_000;
  const x = svc.exchange({ subjectToken: p.access_token, clientId: 'svc-reports', scope: ['read'], audience: 'billing', actor: 'svc-reports' });
  assert.equal(x.issued_token_type, 'urn:ietf:params:oauth:token-type:access_token');
  assert.equal(x.expires_in, 300, 'capped at what the original had left');
  const i = svc.introspect(x.access_token);
  assert.deepEqual([i.scope, i.aud, i.sub, i.client_id, i.act], ['read', 'billing', 'ana', 'svc-reports', { sub: 'svc-reports' }]);
  assert.equal(refused(() => svc.exchange({ subjectToken: p.access_token, clientId: 'x', scope: ['admin'] })), 'scope_widened');
  assert.equal(refused(() => svc.exchange({ subjectToken: p.access_token, clientId: 'x', audience: 'payroll' })), 'not_allowed');
  assert.equal(refused(() => svc.exchange({ subjectToken: p.refresh_token, clientId: 'x' })), 'unknown', 'a refresh token is not exchanged');
  svc.revokeSession(i.sid!);
  assert.equal(svc.introspect(x.access_token).active, false, 'the exchanged token ends with the session');
});

test('a token for one audience is refused by a resource that asks for another', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  assert.equal(svc.introspect(p.access_token, { audience: 'api' }).active, true);
  assert.equal(svc.introspect(p.access_token, { audience: 'billing' }).active, false);
});

test('keys rotate: tokens under the old key verify while it is in the ring, and the JWKS publishes only public ES256 keys', () => {
  const t = { now: 1_700_000_000_000 };
  const old = new TokenService({ issuer: 'i', audience: 'a', keys: { h1: HS }, currentKid: 'h1', now: () => t.now, random: rnd });
  const tok = old.issue(grant).access_token;
  const next = new TokenService({ issuer: 'i', audience: 'a', keys: { h1: HS, k2: ES }, currentKid: 'k2', now: () => t.now, random: rnd });
  assert.equal(next.introspect(tok).active, true);
  assert.equal(decodeJwt(next.issue(grant).access_token, () => ES).header['kid'], 'k2');
  const retired = new TokenService({ issuer: 'i', audience: 'a', keys: { k2: ES }, currentKid: 'k2', now: () => t.now, random: rnd });
  assert.equal(retired.introspect(tok).active, false);
  const set = jwks({ h1: HS, k2: ES });
  assert.equal(set.keys.length, 1);
  assert.deepEqual([set.keys[0]!['kid'], set.keys[0]!['alg'], set.keys[0]!['kty'], 'd' in set.keys[0]!], ['k2', 'ES256', 'EC', false]);
  assert.throws(() => new TokenService({ issuer: 'i', audience: 'a', keys: { h1: HS }, currentKid: 'nope' }), RangeError);
});

test('a token from another issuer, or from the future, is refused', () => {
  const { svc } = make();
  const evil = make({ issuer: 'https://evil.example' }).svc.issue(grant).access_token;
  assert.equal(svc.introspect(evil).active, false);
  const future = new TokenService({ issuer: 'https://id.example.org', audience: 'api', keys: { k1: ES }, currentKid: 'k1', now: () => 1_700_000_000_000 + 3600_000, random: rnd }).issue(grant).access_token;
  assert.equal(svc.introspect(future).active, false);
});

test('sweep drops dead families and old denylist entries and leaves live ones', () => {
  const { svc, t } = make({ refreshIdleMs: 100_000, refreshAbsoluteMs: 200_000 });
  const gone = svc.issue(grant);
  const kept = svc.issue({ ...grant, sub: 'bo' });
  svc.revoke(gone.access_token);
  t.now += 90_000;
  svc.refresh(kept.refresh_token, { clientId: 'web' });
  t.now += 200_000;
  assert.ok(svc.sweep() >= 2);
  assert.equal(svc.introspect(gone.refresh_token).active, false);
});

// ------------------------------------------------------------------------------------------------
// Hostile-input and boundary cases (written to kill surviving mutants).

const NOW = 1_700_000_000;
const b64o = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const msgOf = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return 'did not throw';
};
/** A token the service would accept if every claim were right: signed with the real key, so only the claims are on trial. */
const forge = (over: Record<string, unknown> = {}, header: Record<string, unknown> = { typ: 'at+jwt' }, key: JwtKey = { ...ES, kid: 'k1' }) =>
  encodeJwt(header, { iss: 'https://id.example.org', sub: 'ana', aud: 'api', exp: NOW + 600, iat: NOW, jti: 'jti-forged', client_id: 'web', scope: 'read', sid: 'sid-forged', fam: 'fam-none', ...over }, key);

test('JWT shape: every malformed token is refused with the reason that names it', () => {
  const resolve = (kid: string | undefined): JwtKey | undefined => (kid === 'h1' ? HS : undefined);
  const sig = 'AAAA';
  const h = b64o({ alg: 'HS256', kid: 'h1' });
  const p = b64o({ sub: 'x' });
  assert.throws(() => decodeJwt(123 as unknown as string, resolve), /wrong size/);
  assert.throws(() => decodeJwt(undefined as unknown as string, resolve), BadJwt);
  assert.throws(() => decodeJwt(`${h}.${p}`, resolve), /three parts/);
  assert.throws(() => decodeJwt(`${h}.${p}.${sig}.${sig}`, resolve), /three parts/);
  assert.throws(() => decodeJwt(`${h}.${p}.`, resolve), /three parts/, 'an empty signature segment');
  for (const bad of [`${h}+.${p}.${sig}`, `${h}.${p}x=.${sig}`, `${h}.${p}.${sig}!`, `!${h}.${p}.${sig}`, `${h}.${p}.=${sig}`, `${h} .${p}.${sig}`, `${h}.${p}.${sig}\n`]) assert.throws(() => decodeJwt(bad, resolve), /three parts/, bad);
  assert.throws(() => decodeJwt(`abc.${p}.${sig}`, resolve), /not JSON/);
  assert.throws(() => decodeJwt(`${h}.abc.${sig}`, resolve), /not JSON/);
  for (const notObj of ['[]', 'null', '"text"', '7', 'true']) {
    const o = Buffer.from(notObj).toString('base64url');
    assert.throws(() => decodeJwt(`${o}.${p}.${sig}`, resolve), /not objects/, `header ${notObj}`);
    assert.throws(() => decodeJwt(`${h}.${o}.${sig}`, resolve), /not objects/, `claims ${notObj}`);
    assert.throws(() => decodeJwt(`${o}.${o}.${sig}`, resolve), /not objects/, `both ${notObj}`);
  }
});

test('JWT size: exactly the limit is read, one more is refused', () => {
  const key: JwtKey = { ...HS, kid: 'h1' };
  const resolve = (kid: string | undefined): JwtKey | undefined => (kid === 'h1' ? HS : undefined);
  const build = (pad: number, pad2: number) => encodeJwt({ x: 'y'.repeat(pad2) }, { sub: 'x', pad: 'z'.repeat(pad) }, key);
  let exact = '';
  for (let a = 0; a < 6 && !exact; a++) for (let pad = 3000; pad < 7000 && !exact; pad++) if (build(pad, a).length === 8192) exact = build(pad, a);
  assert.equal(exact.length, 8192);
  assert.equal(decodeJwt(exact, resolve).claims['sub'], 'x');
  assert.throws(() => decodeJwt(`${exact}A`, resolve), /wrong size/);
});

test('JWT headers: x5c is refused like jku, jwk, x5u and crit; a non-string kid is never handed to the key lookup', () => {
  const seen: unknown[] = [];
  const resolve = (kid: string | undefined): JwtKey | undefined => {
    seen.push(kid);
    return HS;
  };
  assert.throws(() => decodeJwt(encodeJwt({ x5c: ['AAAA'] }, { sub: 'x' }, HS), resolve), /x5c header is not accepted/);
  for (const kid of [5, { a: 1 }, ['k1'], null, true]) {
    const tok = `${b64o({ alg: 'HS256', kid })}.${b64o({ sub: 'x' })}.${hs256(`${b64o({ alg: 'HS256', kid })}.${b64o({ sub: 'x' })}`, HS.secret)}`;
    decodeJwt(tok, resolve);
  }
  assert.deepEqual(seen, [undefined, undefined, undefined, undefined, undefined]);
});

test('an ES256 key without its private half cannot sign, and says so', () => {
  assert.throws(() => encodeJwt({}, { sub: 'x' }, { alg: 'ES256', publicKey: ec.publicKey }), (e: unknown) => e instanceof BadJwt && /this key cannot sign/.test((e as Error).message));
});

test('ES256 signatures: wrong lengths, DER form and a swapped r and s are all refused', () => {
  const resolve = (kid: string | undefined): JwtKey | undefined => (kid === 'k1' ? ES : undefined);
  const good = encodeJwt({}, { sub: 'x' }, { ...ES, kid: 'k1' });
  const [h, p, s] = good.split('.') as [string, string, string];
  assert.equal(decodeJwt(good, resolve).claims['sub'], 'x');
  const raw = Buffer.from(s, 'base64url');
  assert.equal(raw.length, 64);
  for (const bad of [raw.subarray(0, 63), Buffer.concat([raw, Buffer.alloc(1)]), Buffer.concat([raw, raw]), Buffer.concat([raw.subarray(32), raw.subarray(0, 32)]), Buffer.alloc(64)]) assert.throws(() => decodeJwt(`${h}.${p}.${bad.toString('base64url')}`, resolve), /signature does not match/);
  const input = `${h}.${p}`;
  const der = edSignDer(input);
  assert.throws(() => decodeJwt(`${input}.${der}`, resolve), /signature does not match/, 'a DER-encoded signature is not a JWS signature');
});
import { sign as nodeSign } from 'node:crypto';
function edSignDer(input: string): string {
  return nodeSign('sha256', Buffer.from(input), ec.privateKey).toString('base64url');
}

test('the key ring: a header kid that is not an own property of it (constructor, __proto__) or absent never finds a key', () => {
  const t = { now: 1_700_000_000_000 };
  const svc = new TokenService({ issuer: 'https://id.example.org', audience: 'api', keys: { k1: ES, undefined: HS }, currentKid: 'k1', now: () => t.now, random: rnd });
  for (const kid of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'zzz']) assert.equal(svc.introspect(forge({}, { typ: 'at+jwt', kid }, { ...ES })).active, false, kid);
  // a token with no kid at all, signed by a key the ring files under the literal name "undefined"
  const noKid = forge({}, { typ: 'at+jwt' }, { alg: 'HS256', secret: HS.secret });
  assert.equal(svc.introspect(noKid).active, false);
  assert.throws(() => decodeJwt(noKid, (k) => (k === undefined ? undefined : HS)), /unknown key/);
  assert.match(msgOf(() => new TokenService({ issuer: 'i', audience: 'a', keys: { h1: HS }, currentKid: 'nope' })), /currentKid is not in keys/);
});

test('with no random source given the service still issues unguessable, distinct tokens; with one, it uses exactly that', () => {
  const t = { now: 1_700_000_000_000 };
  const real = new TokenService({ issuer: 'i', audience: 'a', keys: { k1: ES }, currentKid: 'k1', now: () => t.now });
  const a = real.issue(grant);
  const b = real.issue(grant);
  assert.notEqual(a.refresh_token, b.refresh_token);
  assert.equal(Buffer.from(a.refresh_token, 'base64url').length, 32);
  assert.equal(real.introspect(a.access_token).active, true);
  const fixed = new TokenService({ issuer: 'i', audience: 'a', keys: { k1: ES }, currentKid: 'k1', now: () => t.now, random: (n) => Buffer.alloc(n, 7) });
  assert.equal(fixed.issue(grant).refresh_token, Buffer.alloc(32, 7).toString('base64url'));
});

test('refresh messages and reasons: unknown, revoked, wrong client, expired, bad binding, widened scope', () => {
  const { svc, t } = make();
  assert.equal(refused(() => svc.refresh('never-issued', { clientId: 'web' })), 'unknown');
  assert.equal(msgOf(() => svc.refresh('never-issued', { clientId: 'web' })), 'that refresh token is not valid');
  const p = svc.issue(grant);
  assert.equal(msgOf(() => svc.refresh(p.refresh_token, { clientId: 'other' })), 'that refresh token is not valid');
  assert.equal(msgOf(() => svc.refresh(p.refresh_token, { clientId: 'web' })), 'that refresh token is not valid', 'and the family stays ended');
  const q = svc.issue(grant);
  assert.equal(msgOf(() => svc.refresh(q.refresh_token, { clientId: 'web', scope: ['read', 'admin'] })), 'a refresh cannot add scope');
  t.now += 31 * 86_400_000;
  assert.equal(msgOf(() => svc.refresh(q.refresh_token, { clientId: 'web' })), 'that refresh token has expired');
  const b = make().svc;
  const bound = b.issue({ ...grant, binding: 'thumb' });
  assert.equal(msgOf(() => b.refresh(bound.refresh_token, { clientId: 'web', binding: 'other' })), 'that token is bound to a key that was not presented');
  const s = make();
  const r = s.svc.issue(grant);
  s.svc.revokeSubject('ana');
  assert.equal(msgOf(() => s.svc.refresh(r.refresh_token, { clientId: 'web' })), 'that refresh token is not valid');
  const sess = make();
  const w = sess.svc.issue({ ...grant, sid: 'one' });
  sess.svc.revokeSession('one');
  assert.equal(refused(() => sess.svc.refresh(w.refresh_token, { clientId: 'web' })), 'revoked');
});

test('a revoked family answers "revoked" whoever asks and however late: the wrong client is not told anything else, and its checks do not run', () => {
  const { svc, t } = make();
  const p = svc.issue({ ...grant, binding: 'thumb' });
  svc.revoke(p.refresh_token);
  assert.equal(refused(() => svc.refresh(p.refresh_token, { clientId: 'intruder' })), 'revoked');
  assert.equal(refused(() => svc.refresh(p.refresh_token, { clientId: 'web' })), 'revoked', 'no binding presented');
  t.now += 365 * 86_400_000;
  assert.equal(refused(() => svc.refresh(p.refresh_token, { clientId: 'web', binding: 'thumb' })), 'revoked', 'long after it would have expired');
});

test('an unbound family ignores a binding that is presented; a bound one needs exactly it', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  const r = svc.refresh(p.refresh_token, { clientId: 'web', binding: 'whatever' });
  assert.equal(r.token_type, 'Bearer');
  assert.equal(svc.introspect(r.refresh_token, { binding: 'whatever' }).active, true);
  assert.equal('cnf' in svc.introspect(r.refresh_token), false);
  const q = svc.issue({ ...grant, binding: 'thumb-1' });
  assert.equal(refused(() => svc.refresh(q.refresh_token, { clientId: 'web', binding: 'thumb-1 ' })), 'wrong_binding');
  assert.equal(svc.refresh(q.refresh_token, { clientId: 'web', binding: 'thumb-1' }).token_type, 'DPoP');
});

test('refresh reuse: a token two generations old is theft even inside the grace, and the grace edge is inclusive', () => {
  const { svc, t } = make({ reuseGraceMs: 10_000 });
  const p1 = svc.issue(grant);
  t.now += 1000;
  const p2 = svc.refresh(p1.refresh_token, { clientId: 'web' });
  t.now += 1000;
  const p3 = svc.refresh(p2.refresh_token, { clientId: 'web' });
  t.now += 1000;
  assert.equal(refused(() => svc.refresh(p1.refresh_token, { clientId: 'web' })), 'reused', 'p1 is not the previous token any more');
  assert.equal(svc.introspect(p3.refresh_token).active, false, 'and the whole family went with it');
  // the edge: exactly the grace after rotation is still a retry, one millisecond later is theft
  const a = make({ reuseGraceMs: 10_000 });
  const x1 = a.svc.issue(grant);
  const x2 = a.svc.refresh(x1.refresh_token, { clientId: 'web' });
  a.t.now += 10_000;
  const retry = a.svc.refresh(x1.refresh_token, { clientId: 'web' });
  assert.notEqual(retry.refresh_token, x2.refresh_token);
  const b = make({ reuseGraceMs: 10_000 });
  const y1 = b.svc.issue(grant);
  b.svc.refresh(y1.refresh_token, { clientId: 'web' });
  b.t.now += 10_001;
  assert.equal(msgOf(() => b.svc.refresh(y1.refresh_token, { clientId: 'web' })), 'that refresh token was already used; the session has been ended');
  assert.equal(refused(() => b.svc.refresh(y1.refresh_token, { clientId: 'web' })), 'revoked');
});

test('a retry in the grace does not extend it: the window is measured from the rotation, not from the retry', () => {
  const { svc, t } = make({ reuseGraceMs: 10_000 });
  const p1 = svc.issue(grant);
  svc.refresh(p1.refresh_token, { clientId: 'web' });
  t.now += 6000;
  svc.refresh(p1.refresh_token, { clientId: 'web' });
  t.now += 6000;
  assert.equal(refused(() => svc.refresh(p1.refresh_token, { clientId: 'web' })), 'reused', '12s after the rotation');
});

test('scope on refresh: an equal-size request does not reorder the family; narrowing sticks; duplicates collapse', () => {
  const { svc } = make();
  const p = svc.issue({ ...grant, scope: ['read', 'write', 'read'] });
  assert.equal(p.scope, 'read write', 'duplicates collapse at sign-in');
  const same = svc.refresh(p.refresh_token, { clientId: 'web', scope: ['write', 'read'] });
  assert.equal(same.scope, 'read write', 'the same set in another order changes nothing');
  const next = svc.refresh(same.refresh_token, { clientId: 'web' });
  assert.equal(next.scope, 'read write');
  const narrow = svc.refresh(next.refresh_token, { clientId: 'web', scope: ['write', 'write'] });
  assert.equal(narrow.scope, 'write');
  assert.equal(svc.refresh(narrow.refresh_token, { clientId: 'web' }).scope, 'write');
  assert.equal(refused(() => svc.refresh(narrow.refresh_token, { clientId: 'web', scope: ['write', 'read'] })), 'scope_widened', 'one allowed scope does not excuse another');
});

test('idle lifetime is the configured one, and the default is thirty days', () => {
  const { svc, t } = make({ refreshIdleMs: 1000_000 });
  const p = svc.issue(grant);
  t.now += 900_000;
  const q = svc.refresh(p.refresh_token, { clientId: 'web' });
  t.now += 999_999;
  assert.equal(svc.introspect(q.refresh_token).active, true);
  t.now += 1;
  assert.equal(svc.introspect(q.refresh_token).active, false, 'dead at exactly last use plus the idle time');
  assert.equal(refused(() => svc.refresh(q.refresh_token, { clientId: 'web' })), 'expired');
  const d = make();
  let r = d.svc.issue(grant);
  d.t.now += 29 * 86_400_000;
  r = d.svc.refresh(r.refresh_token, { clientId: 'web' });
  d.t.now += 29 * 86_400_000;
  r = d.svc.refresh(r.refresh_token, { clientId: 'web' });
  d.t.now += 31 * 86_400_000;
  assert.equal(refused(() => d.svc.refresh(r.refresh_token, { clientId: 'web' })), 'expired');
  const abs = make();
  let s = abs.svc.issue(grant);
  for (let i = 0; i < 3; i++) {
    abs.t.now += 29 * 86_400_000;
    s = abs.svc.refresh(s.refresh_token, { clientId: 'web' });
  }
  abs.t.now += 29 * 86_400_000;
  assert.equal(refused(() => abs.svc.refresh(s.refresh_token, { clientId: 'web' })), 'expired', 'ninety days from sign-in is the end whatever the idle time');
});

test('introspecting a refresh token gives exactly its facts, and nothing for an expired, bound-but-unpresented or superseded one', () => {
  const { svc, t } = make();
  const p = svc.issue({ ...grant, sid: 'sess' });
  assert.deepEqual(svc.introspect(p.refresh_token), { active: true, token_type: 'refresh_token', scope: 'read write', client_id: 'web', sub: 'ana', sid: 'sess', exp: 1_700_000_000 + 30 * 86_400, iat: 1_700_000_000 });
  const bound = svc.issue({ ...grant, binding: 'tb', sid: 's2' });
  assert.deepEqual(svc.introspect(bound.refresh_token), { active: false });
  assert.deepEqual(svc.introspect(bound.refresh_token, { binding: 'other' }), { active: false });
  assert.deepEqual(svc.introspect(bound.refresh_token, { binding: 'tb' }), { active: true, token_type: 'refresh_token', scope: 'read write', client_id: 'web', sub: 'ana', sid: 's2', exp: 1_700_000_000 + 30 * 86_400, iat: 1_700_000_000, cnf: { jkt: 'tb' } });
  t.now += 30 * 86_400_000 - 1;
  assert.equal(svc.introspect(p.refresh_token).active, true);
  t.now += 1;
  assert.deepEqual(svc.introspect(p.refresh_token), { active: false }, 'inactive at the exact expiry instant');
});

test('introspecting an access token gives exactly its claims, with cnf only when it was bound', () => {
  const { svc } = make();
  const p = svc.issue({ ...grant, sid: 'sess' });
  const c = decodeJwt(p.access_token, () => ES).claims;
  assert.deepEqual(svc.introspect(p.access_token), { active: true, token_type: 'access_token', scope: 'read write', client_id: 'web', sub: 'ana', aud: 'api', iss: 'https://id.example.org', exp: NOW + 600, iat: NOW, jti: c['jti'], sid: 'sess' });
  assert.equal(c['fam'] !== undefined, true);
  const bound = svc.issue({ ...grant, sid: 'b', binding: 'tb' });
  assert.deepEqual(svc.introspect(bound.access_token, { binding: 'tb' }).cnf, { jkt: 'tb' });
  assert.equal(svc.introspect(bound.access_token, { binding: 'tb ' }).active, false);
  assert.equal(svc.introspect(bound.access_token, { binding: '' }).active, false);
  const cl = decodeJwt(forge({ act: { sub: 'svc' } }), () => ES).claims;
  assert.deepEqual(cl['act'], { sub: 'svc' });
  assert.equal(svc.introspect(forge({ act: { sub: 'svc' } })).act?.sub, 'svc');
  assert.equal('act' in svc.introspect(forge()), false);
  assert.equal(svc.introspect(forge({ scope: undefined })).scope, '', 'no scope claim reads as empty scope');
});

test('claims on trial: a validly signed token with a missing or mistyped claim, another typ or another issuer is inactive', () => {
  const { svc } = make();
  assert.equal(svc.introspect(forge()).active, true, 'the control: every claim right');
  for (const k of ['exp', 'iat', 'sub', 'jti']) {
    assert.equal(svc.introspect(forge({ [k]: undefined })).active, false, `${k} missing`);
    assert.equal(svc.introspect(forge({ [k]: k === 'exp' || k === 'iat' ? String(NOW + 1) : 12345 })).active, false, `${k} of the wrong type`);
    assert.equal(svc.introspect(forge({ [k]: null })).active, false, `${k} null`);
  }
  assert.equal(svc.introspect(forge({}, { typ: 'JWT' })).active, false, 'an ID-token-like typ');
  assert.equal(svc.introspect(forge({}, {})).active, false, 'no typ');
  assert.equal(svc.introspect(forge({ iss: 'https://id.example.org/' })).active, false);
  assert.equal(svc.introspect(forge({ iss: undefined })).active, false);
  assert.equal(svc.introspect(forge({}, { typ: 'at+jwt' }, { alg: 'HS256', secret: HS.secret, kid: 'h1' })).active, true, 'a second key in the ring is a legitimate signer');
  assert.equal(svc.introspect(forge({}, { typ: 'at+jwt', alg: 'ES256' }, { alg: 'HS256', secret: HS.secret, kid: 'k1' })).active, false, 'an HS256 token naming the ES256 key');
});

test('expiry, skew and the future: the exact second, with and without clock skew', () => {
  const at = (ms: number, o: Partial<Options> = {}) => new TokenService({ issuer: 'https://id.example.org', audience: 'api', keys: { k1: ES }, currentKid: 'k1', now: () => ms, random: rnd, ...o });
  const tok = at(1_700_000_000_000).issue(grant).access_token; // iat = NOW, exp = NOW + 600
  assert.equal(at((NOW + 599) * 1000).introspect(tok).active, true);
  assert.equal(at((NOW + 600) * 1000).introspect(tok).active, false, 'dead at exp');
  assert.equal(at((NOW + 600) * 1000, { clockSkewMs: 5000 }).introspect(tok).active, true, 'skew keeps it a little longer');
  assert.equal(at((NOW + 604) * 1000, { clockSkewMs: 5000 }).introspect(tok).active, true);
  assert.equal(at((NOW + 605) * 1000, { clockSkewMs: 5000 }).introspect(tok).active, false, 'but not past exp + skew');
  // a token minted by a clock ahead of ours
  const early = at((NOW - 3) * 1000);
  assert.equal(early.introspect(tok).active, false, 'iat in the future, no skew');
  assert.equal(at((NOW - 3) * 1000, { clockSkewMs: 5000 }).introspect(tok).active, true, 'within skew');
  assert.equal(at((NOW - 5) * 1000, { clockSkewMs: 5000 }).introspect(tok).active, true, 'iat exactly now + skew');
  assert.equal(at((NOW - 6) * 1000, { clockSkewMs: 5000 }).introspect(tok).active, false, 'beyond skew');
});

test('the denylist and the session list reach tokens whose family the service does not know', () => {
  const { svc } = make();
  svc.revokeSession('ghost');
  assert.equal(svc.introspect(forge({ sid: 'ghost' })).active, false, 'a revoked session id kills its tokens even with no family behind them');
  assert.equal(svc.introspect(forge({ sid: 'alive', jti: 'j-1' })).active, true);
  assert.equal(svc.introspect(forge({ sid: 5 })).active, true, 'a non-string sid is not looked up');
});

test('a token whose fam names a revoked family is inactive even if its sid claim says otherwise', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  const fam = String(decodeJwt(p.access_token, () => ES).claims['fam']);
  assert.equal(svc.introspect(forge({ fam, sid: 'unrelated' })).active, true, 'the control: its family is live');
  svc.revoke(p.refresh_token);
  assert.equal(svc.introspect(forge({ fam, sid: 'unrelated' })).active, false);
  assert.equal(svc.introspect(forge({ fam: 12 as never, sid: 'unrelated' })).active, true, 'a non-string fam names no family');
});

test('subject cut-off: tokens and sign-ins made up to the revocation second die, the next second works', () => {
  const { svc, t } = make();
  const before = svc.issue(grant);
  svc.revokeSubject('ana');
  const sameSecond = svc.issue(grant);
  t.now += 999;
  assert.equal(svc.introspect(sameSecond.access_token).active, false, 'issued in the same whole second: cut');
  assert.equal(svc.introspect(sameSecond.refresh_token).active, false);
  t.now += 1;
  const next = svc.issue(grant);
  assert.equal(svc.introspect(next.access_token).active, true);
  assert.equal(svc.introspect(next.refresh_token).active, true);
  assert.deepEqual(svc.sessions('ana').map((s) => s.since), [t.now], 'only the new sign-in is listed');
  const r = svc.refresh(next.refresh_token, { clientId: 'web' });
  assert.equal(svc.introspect(r.access_token).active, true, 'a later family refreshes fine');
  assert.equal(refused(() => svc.refresh(before.refresh_token, { clientId: 'web' })), 'revoked');
  // another person's cut-off does not touch this one
  const other = make();
  const mine = other.svc.issue(grant);
  other.svc.revokeSubject('bo');
  assert.equal(other.svc.introspect(mine.access_token).active, true);
  assert.equal(other.svc.refresh(mine.refresh_token, { clientId: 'web' }).token_type, 'Bearer');
});

test('revoke never throws: junk, non-strings, three-part junk, and a valid token of the wrong typ or with odd claims', () => {
  const { svc } = make();
  const p = svc.issue(grant);
  for (const junk of [undefined, null, 42, {}, [], '', 'a.b.c', 'a.b.c.d', '..', 'x'.repeat(10_000)]) svc.revoke(junk as unknown as string);
  assert.equal(svc.introspect(p.access_token).active, true);
  // revoking a token that is not an access token must not blacklist the jti of one that is
  const c = decodeJwt(p.access_token, () => ES).claims;
  svc.revoke(forge({ jti: c['jti'] }, { typ: 'JWT' }));
  assert.equal(svc.introspect(p.access_token).active, true, 'wrong typ: ignored');
  svc.revoke(forge({ jti: c['jti'], exp: 'soon' }));
  assert.equal(svc.introspect(p.access_token).active, true, 'no numeric exp: ignored');
  svc.revoke(forge({ jti: c['jti'] }));
  assert.equal(svc.introspect(p.access_token).active, false, 'a genuine at+jwt with that jti: revoked');
});

test('sessions: only this person, only live ones, oldest first, with their scope and client', () => {
  const { svc, t } = make({ refreshIdleMs: 100_000 });
  t.now += 5000;
  const late = svc.issue({ ...grant, sid: 'late', scope: ['read'] });
  t.now -= 5000; // the clock stepped back: creation order is not time order
  svc.issue({ ...grant, sid: 'early' });
  svc.issue({ ...grant, sub: 'bo', sid: 'bo-1' });
  const rev = svc.issue({ ...grant, sid: 'revoked-one' });
  svc.revoke(rev.refresh_token);
  assert.deepEqual(svc.sessions('ana').map((s) => [s.sid, s.scope, s.clientId]), [['early', 'read write', 'web'], ['late', 'read', 'web']]);
  assert.deepEqual(svc.sessions('bo').map((s) => s.sid), ['bo-1']);
  assert.deepEqual(svc.sessions('nobody'), []);
  t.now += 100_000 - 1;
  assert.deepEqual(svc.sessions('ana').map((s) => s.sid), ['early', 'late']);
  t.now += 1;
  assert.deepEqual(svc.sessions('ana').map((s) => s.sid), ['late'], 'the one whose idle time ended at this instant is gone');
  void late;
  svc.revokeSession('late');
  assert.deepEqual(svc.sessions('ana'), []);
  const reuse = make();
  reuse.svc.revokeSession('again');
  reuse.svc.issue({ ...grant, sid: 'again' });
  assert.deepEqual(reuse.svc.sessions('ana'), [], 'a session id that was ended stays ended');
});

test('token exchange: messages, partial scope overlap, empty-string scope, bound subjects and the allow-list', () => {
  const { svc } = make();
  const p = svc.issue({ ...grant, scope: ['read'] });
  assert.equal(msgOf(() => svc.exchange({ subjectToken: 'junk', clientId: 'x' })), 'the subject token is not valid');
  assert.equal(msgOf(() => svc.exchange({ subjectToken: p.access_token, clientId: 'x', scope: ['read', 'admin'] })), 'an exchange cannot add scope', 'one right scope does not excuse a wrong one');
  const none = svc.issue({ ...grant, sub: 'ed', scope: [] });
  assert.equal(refused(() => svc.exchange({ subjectToken: none.access_token, clientId: 'x', scope: [''] })), 'scope_widened', 'an empty scope name is not a scope the token has');
  assert.equal(svc.exchange({ subjectToken: none.access_token, clientId: 'x' }).scope, '');
  assert.equal(msgOf(() => svc.exchange({ subjectToken: p.access_token, clientId: 'x', audience: 'payroll' })), 'that audience is not available by exchange');
  assert.equal(refused(() => svc.exchange({ subjectToken: p.access_token, clientId: 'x', audience: 'Stryker was here' })), 'not_allowed', 'with no allow-list nothing is');
  const same = svc.exchange({ subjectToken: p.access_token, clientId: 'x', audience: 'api' });
  assert.equal(same.scope, 'read', 'asking for the audience it already has needs no allow-list');
  const bare = svc.exchange({ subjectToken: p.access_token, clientId: 'svc' });
  assert.deepEqual(bare, { access_token: bare.access_token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 600, scope: 'read' });
  const both = svc.issue({ ...grant, sub: 'cy', scope: ['read', 'write', 'admin'] });
  const x = svc.exchange({ subjectToken: both.access_token, clientId: 'svc', scope: ['write', 'read', 'read'] });
  assert.equal(x.scope, 'write read');
  assert.equal(decodeJwt(x.access_token, () => ES).claims['fam'], decodeJwt(both.access_token, () => ES).claims['fam'], 'it stays in the family of the token it came from');
  // a sender-bound subject token can be exchanged only by presenting the key, and the result is bound to it too
  const bound = svc.issue({ ...grant, sub: 'di', binding: 'tb' });
  assert.equal(refused(() => svc.exchange({ subjectToken: bound.access_token, clientId: 'svc' })), 'unknown');
  assert.equal(refused(() => svc.exchange({ subjectToken: bound.access_token, clientId: 'svc', binding: 'other' })), 'unknown');
  const bx = svc.exchange({ subjectToken: bound.access_token, clientId: 'svc', binding: 'tb' });
  assert.equal(svc.introspect(bx.access_token).active, false, 'the new token still wants the key');
  assert.equal(svc.introspect(bx.access_token, { binding: 'tb' }).active, true);
  // revoking the family ends the exchanged token
  svc.revoke(both.refresh_token);
  assert.equal(svc.introspect(x.access_token).active, false);
});

test('jwks names its keys: use is "sig"', () => {
  const set = jwks({ k2: ES });
  assert.equal(set.keys[0]!['use'], 'sig');
});

test('sweep, exact counts: denylist entries go at exp + 60s; families at the absolute limit or ten minutes after idle expiry', () => {
  // denylist
  const d = make();
  const p = d.svc.issue(grant);
  d.svc.revoke(p.access_token);
  d.t.now += (600 + 59) * 1000;
  assert.equal(d.svc.sweep(), 0);
  assert.equal(d.svc.introspect(p.access_token).active, false);
  d.t.now += 1000;
  assert.equal(d.svc.sweep(), 1, 'exactly exp + 60 seconds');
  assert.equal(d.svc.sweep(), 0);
  // idle: ten minutes past the idle expiry, and only if not revoked
  const i = make({ refreshIdleMs: 100_000 });
  const a = i.svc.issue(grant);
  const b = i.svc.issue({ ...grant, sub: 'bo' });
  i.svc.revoke(b.refresh_token);
  i.t.now += 100_000 + 600_000 - 1;
  assert.equal(i.svc.sweep(), 0);
  i.t.now += 1;
  assert.equal(i.svc.sweep(), 1, 'the unrevoked, long-idle family only');
  assert.equal(refused(() => i.svc.refresh(a.refresh_token, { clientId: 'web' })), 'unknown');
  assert.equal(refused(() => i.svc.refresh(b.refresh_token, { clientId: 'web' })), 'revoked', 'the revoked family is kept');
  // absolute limit: a family that has never been idle is dropped at the limit, not a millisecond before
  const abs = make({ refreshIdleMs: 50_000, refreshAbsoluteMs: 60_000 });
  const c = abs.svc.issue(grant);
  abs.t.now += 59_999;
  assert.equal(abs.svc.sweep(), 0);
  abs.t.now += 1;
  assert.equal(abs.svc.sweep(), 1);
  assert.equal(refused(() => abs.svc.refresh(c.refresh_token, { clientId: 'web' })), 'unknown');
});

test('sweep keeps the other families: only the dead one loses its refresh tokens', () => {
  const { svc, t } = make({ refreshIdleMs: 1_000_000 });
  const dead = svc.issue(grant);
  t.now += 900_000;
  const live = svc.issue({ ...grant, sub: 'bo' });
  t.now += 690_000;
  const live2 = svc.refresh(live.refresh_token, { clientId: 'web' });
  t.now += 10_000;
  assert.equal(svc.sweep(), 1);
  assert.equal(refused(() => svc.refresh(dead.refresh_token, { clientId: 'web' })), 'unknown');
  assert.equal(svc.refresh(live2.refresh_token, { clientId: 'web' }).token_type, 'Bearer', 'the live family still has its tokens');
});

test('a revoked session stays revoked through a sweep: its access tokens cannot come back before they expire', () => {
  // The refresh limit and the access lifetime overlap: a refresh just before the absolute limit mints a token that outlives it.
  const { svc, t } = make({ refreshIdleMs: 100_000, refreshAbsoluteMs: 100_000, accessTtlMs: 600_000 });
  const p = svc.issue({ ...grant, sid: 'stolen' });
  t.now += 99_000;
  const q = svc.refresh(p.refresh_token, { clientId: 'web' });
  assert.equal(svc.introspect(q.access_token).active, true);
  svc.revokeSession('stolen');
  assert.equal(svc.introspect(q.access_token).active, false);
  t.now += 1_000; // the absolute limit: the family is due for sweeping, its access token still has minutes to run
  svc.sweep();
  assert.equal(svc.introspect(q.access_token).active, false, 'revoked is revoked');
  const r = make({ refreshIdleMs: 100_000, refreshAbsoluteMs: 100_000, accessTtlMs: 600_000 });
  const x = r.svc.issue(grant);
  r.t.now += 99_000;
  const y = r.svc.refresh(x.refresh_token, { clientId: 'web' });
  r.svc.revoke(y.refresh_token);
  r.t.now += 1_000;
  r.svc.sweep();
  assert.equal(r.svc.introspect(y.access_token).active, false, 'ending a family by its refresh token holds too');
  // once the access token has run out nothing is owed and the revocation record can go
  r.t.now += 600_000;
  assert.equal(r.svc.sweep(), 1);
});

test('sweeping one family does not forget that another family with the same session id was ended', () => {
  const { svc, t } = make({ refreshIdleMs: 100_000 });
  const a = svc.issue({ ...grant, sid: 'shared' });
  t.now += 90_000;
  const b = svc.issue({ ...grant, sid: 'shared' });
  svc.revoke(b.refresh_token);
  t.now += 10_000 + 600_000;
  assert.equal(svc.sweep(), 1, 'a is long idle, b is revoked and kept');
  assert.equal(refused(() => svc.refresh(a.refresh_token, { clientId: 'web' })), 'unknown');
  assert.equal(refused(() => svc.refresh(b.refresh_token, { clientId: 'web' })), 'revoked');
  assert.equal(svc.introspect(b.access_token).active, false);
  assert.equal(svc.introspect(b.refresh_token).active, false);
});

test('a session that was ended is not revived when an older family with the same id is swept', () => {
  const { svc, t } = make({ refreshIdleMs: 100_000, refreshAbsoluteMs: 1_000_000_000 });
  svc.issue({ ...grant, sid: 'dup' });
  svc.revokeSession('dup');
  t.now += 50_000;
  const later = svc.issue({ ...grant, sid: 'dup' });
  assert.equal(svc.introspect(later.access_token).active, false, 'an ended session id stays ended');
  t.now += 690_000;
  const live = svc.issue({ ...grant, sid: 'dup' });
  svc.issue({ ...grant, sub: 'bo', sid: 'unrelated' });
  t.now += 10_000; // the second family is now ten minutes past its idle expiry and is swept; the third carries the same id
  assert.equal(svc.sweep(), 1);
  assert.equal(svc.introspect(live.access_token).active, false, 'sweeping the old family left the session ended');
});

test('an ended family is remembered for exactly the access lifetime (plus skew) past the refresh limit, then forgotten along with its session id', () => {
  const opts = { refreshIdleMs: 100_000, refreshAbsoluteMs: 100_000, accessTtlMs: 300_000, clockSkewMs: 20_000 };
  const a = make(opts);
  const x = a.svc.issue({ ...grant, sid: 'gone' });
  a.svc.revoke(x.refresh_token);
  a.t.now += 100_000 + 320_000 - 1;
  assert.equal(a.svc.sweep(), 0);
  a.t.now += 1;
  assert.equal(a.svc.sweep(), 1);
  // with the session id forgotten, an unrelated sign-in that reuses it is a new session
  assert.equal(a.svc.introspect(a.svc.issue({ ...grant, sid: 'gone' }).access_token).active, true);
  // without a configured lifetime the access token lives ten minutes, and so does the memory of its family
  const d = make({ refreshIdleMs: 100_000, refreshAbsoluteMs: 100_000 });
  const y = d.svc.issue(grant);
  d.svc.revoke(y.refresh_token);
  d.t.now += 100_000 + 600_000 - 1;
  assert.equal(d.svc.sweep(), 0);
  d.t.now += 1;
  assert.equal(d.svc.sweep(), 1);
  // an ended session id is forgotten when no family carries it, even while families of other sessions remain
  const e = make({ refreshIdleMs: 100_000, refreshAbsoluteMs: 100_000 });
  e.svc.issue({ ...grant, sid: 'old' });
  e.svc.revokeSession('old');
  e.t.now += 640_000;
  e.svc.issue({ ...grant, sub: 'bo', sid: 'other' });
  e.t.now += 60_000;
  assert.equal(e.svc.sweep(), 1, 'only the ended family goes; the other is not yet past its limit');
  assert.equal(e.svc.introspect(e.svc.issue({ ...grant, sid: 'old' }).access_token).active, true);
});
