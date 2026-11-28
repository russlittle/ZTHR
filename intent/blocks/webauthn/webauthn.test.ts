import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign, X509Certificate } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { bitString, boolean, explicit, integer, octetString, oid, oidOf, sequence, set, time, toPem, utf8String } from '../asn1-der/index.ts';
import { BadCbor, Challenges, coseToKey, FLAG, MemoryCredentials, Rejected, WebAuthn, decodeCbor, encodeCbor, parseAuthData, parseCbor } from './index.ts';
import type { Alg, AttestationPolicy, Cbor, RelyingParty } from './index.ts';

// A throwaway attestation CA and authenticator certificate (EC P-256, valid for a century), made fresh for each run.
/** A throwaway certificate made at run time: DER from the asn1-der writers, signed with node:crypto (ECDSA P-256 / SHA-256). */
const certName = (cn: string) => sequence(set(sequence(oid(oidOf('CN')), utf8String(cn))));
function makeCert(o: { subject: string; publicKey: KeyObject; issuer?: string; issuerKey: KeyObject; ca?: boolean; from?: Date; to?: Date }): string {
  const algId = sequence(oid(oidOf('ecdsa-with-SHA256')));
  const exts = o.ca ? [explicit(3, sequence(sequence(oid(oidOf('basicConstraints')), boolean(true), octetString(sequence(boolean(true))))))] : [];
  const tbs = sequence(
    explicit(0, integer(2)), integer(BigInt(`0x${randomBytes(12).toString('hex')}`)), algId, certName(o.issuer ?? o.subject),
    sequence(time(o.from ?? new Date(Date.UTC(2020, 0, 1))), time(o.to ?? new Date(Date.UTC(2120, 0, 1)))),
    certName(o.subject), Buffer.from(o.publicKey.export({ type: 'spki', format: 'der' })), ...exts,
  );
  return toPem('CERTIFICATE', sequence(tbs, algId, bitString(cryptoSign('sha256', tbs, o.issuerKey)))).trim();
}
const rootPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const leafPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const foreignPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ROOT_PEM = `${makeCert({ subject: 'Test Attestation Root', publicKey: rootPair.publicKey, issuerKey: rootPair.privateKey, ca: true })}\n`;
const LEAF_PEM = `${makeCert({ subject: 'Test Authenticator', issuer: 'Test Attestation Root', publicKey: leafPair.publicKey, issuerKey: rootPair.privateKey })}\n`;
const FOREIGN_PEM = `${makeCert({ subject: 'Some Other Root', publicKey: foreignPair.publicKey, issuerKey: foreignPair.privateKey, ca: true })}\n`;
const LEAF_KEY = leafPair.privateKey;

const ORIGIN = 'https://app.example.org';
const RP_ID = 'app.example.org';
const NOW = Date.parse('2030-01-01T00:00:00Z');
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
const hex = (s: string) => Buffer.from(s.replace(/\s+/g, ''), 'hex');

let counter = 0;
const rnd = (n: number) => Buffer.alloc(n, 1 + (counter++ % 250));

const make = (o: Partial<RelyingParty> = {}) => {
  const t = { now: NOW };
  const wa = new WebAuthn({ rpId: RP_ID, rpName: 'Example', origins: [ORIGIN], now: () => t.now, random: rnd, ...o });
  return { wa, t };
};

const coseEc = (pub: KeyObject): Map<number, Cbor> => {
  const j = pub.export({ format: 'jwk' });
  return new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(String(j['x']), 'base64url')], [-3, Buffer.from(String(j['y']), 'base64url')]]);
};
const coseRsa = (pub: KeyObject): Map<number, Cbor> => {
  const j = pub.export({ format: 'jwk' });
  return new Map<number, Cbor>([[1, 3], [3, -257], [-1, Buffer.from(String(j['n']), 'base64url')], [-2, Buffer.from(String(j['e']), 'base64url')]]);
};
const coseEd = (pub: KeyObject): Map<number, Cbor> => new Map<number, Cbor>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(String(pub.export({ format: 'jwk' })['x']), 'base64url')]]);

const authData = (o: { flags: number; count: number; rpId?: string; attested?: { aaguid?: Buffer; id: Buffer; cose: Map<number, Cbor> } }): Buffer => {
  const parts: Buffer[] = [sha(o.rpId ?? RP_ID), Buffer.from([o.flags]), Buffer.alloc(4)];
  parts[2]!.writeUInt32BE(o.count);
  if (o.attested) {
    const len = Buffer.alloc(2);
    len.writeUInt16BE(o.attested.id.length);
    parts.push(o.attested.aaguid ?? Buffer.alloc(16, 0), len, o.attested.id, encodeCbor(o.attested.cose));
  }
  return Buffer.concat(parts);
};

interface Fake {
  readonly id: Buffer;
  readonly alg: Alg;
  readonly pub: KeyObject;
  readonly priv: KeyObject;
  count: number;
  flags: number;
}
const fake = (alg: Alg = -7, flags = FLAG.UP | FLAG.UV): Fake => {
  const id = Buffer.from(sha(String(counter++)));
  if (alg === -7) {
    const k = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    return { id, alg, pub: k.publicKey, priv: k.privateKey, count: 0, flags };
  }
  if (alg === -8) {
    const k = generateKeyPairSync('ed25519');
    return { id, alg, pub: k.publicKey, priv: k.privateKey, count: 0, flags };
  }
  const k = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { id, alg, pub: k.publicKey, priv: k.privateKey, count: 0, flags };
};
const cose = (f: Fake) => (f.alg === -7 ? coseEc(f.pub) : f.alg === -8 ? coseEd(f.pub) : coseRsa(f.pub));
const sign = (f: Fake | KeyObject, data: Buffer): Buffer => {
  if (f instanceof Object && 'priv' in f) return f.alg === -8 ? cryptoSign(null, data, f.priv) : cryptoSign('sha256', data, f.priv);
  return cryptoSign('sha256', data, f as KeyObject);
};

const clientData = (type: string, challenge: string, origin = ORIGIN, extra: object = {}) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }));

interface CreateOpts {
  fmt?: 'none' | 'packed-self' | 'packed-x5c' | 'u2f';
  type?: string;
  origin?: string;
  challenge?: string;
  rpId?: string;
  flags?: number;
  aaguid?: Buffer;
  id?: string;
  badSig?: boolean;
  chain?: Buffer[];
  crossOrigin?: boolean;
}
const create = (f: Fake, options: Record<string, unknown>, o: CreateOpts = {}) => {
  const cd = clientData(o.type ?? 'webauthn.create', o.challenge ?? String(options['challenge']), o.origin, o.crossOrigin ? { crossOrigin: true } : {});
  const ad = authData({ flags: (o.flags ?? f.flags) | FLAG.AT, count: f.count, ...(o.rpId ? { rpId: o.rpId } : {}), attested: { id: f.id, cose: cose(f), ...(o.aaguid ? { aaguid: o.aaguid } : {}) } });
  const ch = sha(cd);
  const fmt = o.fmt ?? 'none';
  const leafKey = LEAF_KEY;
  const stmt = new Map<string, Cbor>();
  let name = 'none';
  if (fmt === 'packed-self') {
    name = 'packed';
    const sig = sign(f, Buffer.concat([ad, ch]));
    if (o.badSig) sig[sig.length - 1]! ^= 1;
    stmt.set('alg', f.alg);
    stmt.set('sig', sig);
  } else if (fmt === 'packed-x5c') {
    name = 'packed';
    const sig = cryptoSign('sha256', Buffer.concat([ad, ch]), leafKey);
    if (o.badSig) sig[sig.length - 1]! ^= 1;
    stmt.set('alg', -7);
    stmt.set('sig', sig);
    stmt.set('x5c', o.chain ?? [new X509Certificate(LEAF_PEM).raw]);
  } else if (fmt === 'u2f') {
    name = 'fido-u2f';
    const j = f.pub.export({ format: 'jwk' });
    const point = Buffer.concat([Buffer.from([4]), Buffer.from(String(j['x']), 'base64url'), Buffer.from(String(j['y']), 'base64url')]);
    const sig = cryptoSign('sha256', Buffer.concat([Buffer.from([0]), sha(RP_ID), ch, f.id, point]), leafKey);
    stmt.set('sig', sig);
    stmt.set('x5c', [new X509Certificate(LEAF_PEM).raw]);
  }
  const ao = encodeCbor(new Map<string, Cbor>([['fmt', name], ['attStmt', stmt], ['authData', ad]]));
  return { id: o.id ?? f.id.toString('base64url'), response: { clientDataJSON: cd.toString('base64url'), attestationObject: ao.toString('base64url'), transports: ['internal'] } };
};

interface GetOpts {
  type?: string;
  origin?: string;
  challenge?: string;
  rpId?: string;
  flags?: number;
  count?: number;
  userHandle?: string | null;
  signWith?: Fake;
}
const get = (f: Fake, options: Record<string, unknown>, o: GetOpts = {}) => {
  const cd = clientData(o.type ?? 'webauthn.get', o.challenge ?? String(options['challenge']), o.origin);
  f.count = o.count ?? f.count + 1;
  const ad = authData({ flags: o.flags ?? f.flags, count: f.count, ...(o.rpId ? { rpId: o.rpId } : {}) });
  const sig = sign(o.signWith ?? f, Buffer.concat([ad, sha(cd)]));
  return { id: f.id.toString('base64url'), response: { clientDataJSON: cd.toString('base64url'), authenticatorData: ad.toString('base64url'), signature: sig.toString('base64url'), ...(o.userHandle !== undefined ? { userHandle: o.userHandle } : {}) } };
};

const coseCheck = (m: Map<number, Cbor>) => coseToKey(encodeCbor(m));
const user = { id: 'user-1', name: 'ana@example.org', displayName: 'Ana' };
const code = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof Rejected, String(e));
    return e.code;
  }
  return 'ok';
};
const register = (w: ReturnType<typeof make>, f: Fake, o: CreateOpts = {}) => {
  const { ceremony, options } = w.wa.beginRegistration(user);
  return w.wa.finishRegistration(ceremony, create(f, options, o));
};

test('RFC 8949 appendix A: the published examples decode, and encode back byte for byte', () => {
  const cases: [string, Cbor][] = [
    ['00', 0], ['01', 1], ['0a', 10], ['17', 23], ['1818', 24], ['1819', 25], ['1864', 100], ['1903e8', 1000], ['1a000f4240', 1000000],
    ['20', -1], ['29', -10], ['3863', -100], ['3903e7', -1000], ['f4', false], ['f5', true], ['f6', null],
    ['40', Buffer.alloc(0)], ['4401020304', Buffer.from([1, 2, 3, 4])], ['60', ''], ['6161', 'a'], ['6449455446', 'IETF'], ['62225c', '"\\'], ['62c3bc', 'ü'], ['63e6b0b4', '水'],
    ['80', []], ['83010203', [1, 2, 3]], ['8301820203820405', [1, [2, 3], [4, 5]]], ['a0', new Map()], ['a201020304', new Map<number | string, Cbor>([[1, 2], [3, 4]])],
    ['a26161016162820203', new Map<number | string, Cbor>([['a', 1], ['b', [2, 3]]])],
  ];
  for (const [h, v] of cases) {
    assert.deepEqual(parseCbor(hex(h)), v, h);
    assert.equal(encodeCbor(v).toString('hex'), h, `encode ${h}`);
  }
  assert.equal(parseCbor(hex('1bffffffffffffffff')), 18446744073709551615n);
  assert.equal(parseCbor(hex('3bffffffffffffffff')), -18446744073709551616n);
});

test('CBOR outside the deterministic subset is refused: floats, tags, indefinite lengths, odd numbers, duplicate keys, depth', () => {
  for (const [h, why] of [['f93c00', /floats/], ['fb3ff199999999999a', /floats/], ['c074323031332d30332d32315432303a30343a30305a', /tags/], ['5f42010243030405ff', /indefinite/], ['9f0102ff', /indefinite/], ['1800', /shortest/], ['190001', /shortest/], ['a201010102', /twice/], ['a2616101616102', /twice/], ['a1f401', /keys/], ['8301', /ran out/], ['41', /longer/], ['62c328', /UTF-8/]] as const) {
    assert.throws(() => parseCbor(hex(h)), (e: Error) => e instanceof BadCbor && why.test(e.message), h);
  }
  assert.throws(() => parseCbor(hex('0001')), /left over/);
  assert.throws(() => parseCbor(Buffer.from('81'.repeat(40) + '00', 'hex')), /deeply/);
  assert.deepEqual(decodeCbor(hex('a1010201'), 0).end, 3, 'what follows is left for the caller');
});

test('registration options carry a challenge, the algorithms, and exclude what is already registered', () => {
  const w = make();
  const first = w.wa.beginRegistration(user);
  assert.match(String(first.options['challenge']), /^[A-Za-z0-9_-]{43}$/, '32 random bytes');
  assert.notEqual(w.wa.beginRegistration(user).options['challenge'], first.options['challenge']);
  assert.deepEqual((first.options['pubKeyCredParams'] as { alg: number }[]).map((p) => p.alg), [-7, -257, -8]);
  assert.deepEqual(first.options['rp'], { id: RP_ID, name: 'Example' });
  assert.deepEqual(first.options['excludeCredentials'], []);
  assert.equal(first.options['attestation'], 'none');
  const f = fake();
  register(w, f);
  const again = w.wa.beginRegistration(user);
  assert.deepEqual((again.options['excludeCredentials'] as { id: string }[]).map((c) => c.id), [f.id.toString('base64url')]);
});

test('a "none" registration is verified and stored with what the authenticator said about itself', () => {
  const w = make();
  const f = fake(-7, FLAG.UP | FLAG.UV | FLAG.BE | FLAG.BS);
  const c = register(w, f, { aaguid: Buffer.alloc(16, 0xab) });
  assert.deepEqual([c.id, c.userId, c.alg, c.signCount, c.aaguid, c.backupEligible, c.backedUp, c.fmt, c.attestationTrusted, c.createdAt, c.transports], [f.id.toString('base64url'), 'user-1', -7, 0, 'abababab-abab-abab-abab-abababababab', true, true, 'none', false, NOW, ['internal']]);
  assert.equal(w.wa.credentials.get(c.id), c);
});

test('registration refuses a wrong challenge, origin, type, rp id, missing presence and a cross-origin frame', () => {
  const run = (o: CreateOpts, rp: Partial<RelyingParty> = {}) => {
    const w = make(rp);
    return code(() => register(w, fake(), o));
  };
  assert.equal(run({ challenge: 'AAAA' }), 'challenge');
  assert.equal(run({ origin: 'https://evil.example' }), 'origin');
  assert.equal(run({ origin: 'https://app.example.org.evil.example' }), 'origin');
  assert.equal(run({ crossOrigin: true }), 'origin');
  assert.equal(run({ type: 'webauthn.get' }), 'client_data');
  assert.equal(run({ rpId: 'evil.example' }), 'rp_id');
  assert.equal(run({ flags: FLAG.UV }), 'presence');
  assert.equal(run({ flags: FLAG.UP }, { userVerification: 'required' }), 'verification');
  assert.equal(run({ flags: FLAG.UP | FLAG.BS }), 'flags', 'backed up but not eligible');
  assert.equal(run({ id: 'AAAA' }), 'attestation', 'reported id is not the credential id');
});

test('a ceremony is single-use and lapses', () => {
  const w = make();
  const { ceremony, options } = w.wa.beginRegistration(user);
  const f = fake();
  const resp = create(f, options);
  w.wa.finishRegistration(ceremony, resp);
  assert.equal(code(() => w.wa.finishRegistration(ceremony, create(fake(), options))), 'challenge', 'the same ceremony twice');
  const slow = w.wa.beginRegistration(user);
  w.t.now += 5 * 60_000;
  assert.equal(code(() => w.wa.finishRegistration(slow.ceremony, create(fake(), slow.options))), 'challenge');
  const login = w.wa.beginAuthentication('user-1');
  assert.equal(code(() => w.wa.finishRegistration(login.ceremony, create(fake(), login.options))), 'challenge', 'a sign-in challenge cannot register');
});

test('the same credential cannot be registered twice', () => {
  const w = make();
  const f = fake();
  register(w, f);
  assert.equal(code(() => register(w, f)), 'duplicate');
});

test('packed self attestation proves possession of the key; a bad signature is refused', () => {
  const policy: AttestationPolicy = { formats: ['none', 'packed'] };
  const w = make({ attestation: policy });
  assert.equal(register(w, fake(), { fmt: 'packed-self' }).fmt, 'packed');
  assert.equal(code(() => register(w, fake(), { fmt: 'packed-self', badSig: true })), 'attestation');
  assert.equal(register(w, fake(-8), { fmt: 'packed-self' }).alg, -8);
  const strict = make();
  assert.equal(code(() => register(strict, fake(), { fmt: 'packed-self' })), 'attestation', 'a format the policy does not list');
});

test('packed x5c: the signature is checked with the certificate and the chain must reach a trusted root', () => {
  const trusted = make({ attestation: { formats: ['packed'], trustedRoots: [ROOT_PEM] } });
  const withLeaf = (rp: Partial<RelyingParty>) => make(rp);
  const c = register(trusted, fake(), { fmt: 'packed-x5c', chain: [new X509Certificate(LEAF_PEM).raw, new X509Certificate(ROOT_PEM).raw] });
  assert.equal(c.attestationTrusted, true);
  assert.equal(register(withLeaf({ attestation: { formats: ['packed'], trustedRoots: [ROOT_PEM] } }), fake(), { fmt: 'packed-x5c' }).attestationTrusted, true, 'the leaf alone, signed by the root');
  assert.equal(code(() => register(trusted, fake(), { fmt: 'packed-x5c', badSig: true })), 'attestation');
  const noRoots = make({ attestation: { formats: ['packed'] } });
  assert.equal(register(noRoots, fake(), { fmt: 'packed-x5c' }).attestationTrusted, false, 'verified, but not chained to anything the policy trusts');
  const wrongRoot = make({ attestation: { formats: ['packed'], trustedRoots: [FOREIGN_PEM] } });
  assert.equal(code(() => register(wrongRoot, fake(), { fmt: 'packed-x5c' })), 'attestation');
  const late = make({ attestation: { formats: ['packed'], trustedRoots: [ROOT_PEM] } });
  late.t.now = Date.parse('2200-01-01T00:00:00Z');
  assert.equal(code(() => register(late, fake(), { fmt: 'packed-x5c' })), 'attestation', 'a certificate past its dates');
  const needsProof = make({ attestation: { formats: ['none', 'packed'], trustedRoots: [ROOT_PEM] } });
  assert.equal(code(() => register(needsProof, fake(), { fmt: 'none' })), 'attestation', 'trusted roots set: "none" is not enough');
  assert.equal(code(() => register(needsProof, fake(), { fmt: 'packed-self' })), 'attestation', 'nor is a self attestation');
});

test('fido-u2f attestation is verified over the U2F registration message', () => {
  const w = make({ attestation: { formats: ['fido-u2f'], trustedRoots: [ROOT_PEM] } });
  const c = register(w, fake(), { fmt: 'u2f' });
  assert.deepEqual([c.fmt, c.attestationTrusted], ['fido-u2f', true]);
  assert.equal(code(() => register(w, fake(-8), { fmt: 'u2f' })), 'attestation', 'U2F is P-256 only');
});

test('the policy can allow or deny authenticator models by AAGUID', () => {
  const good = Buffer.alloc(16, 0x11);
  const bad = Buffer.alloc(16, 0x22);
  const allow = make({ attestation: { formats: ['none'], allowedAaguids: ['11111111-1111-1111-1111-111111111111'] } });
  assert.equal(register(allow, fake(), { aaguid: good }).aaguid, '11111111-1111-1111-1111-111111111111');
  assert.equal(code(() => register(allow, fake(), { aaguid: bad })), 'aaguid');
  const deny = make({ attestation: { formats: ['none'], deniedAaguids: ['22222222-2222-2222-2222-222222222222'] } });
  assert.equal(code(() => register(deny, fake(), { aaguid: bad })), 'aaguid');
  assert.equal(register(deny, fake(), { aaguid: good }).alg, -7);
});

test('unsupported attestation formats and malformed objects are refused', () => {
  const w = make({ attestation: { formats: ['none'] } });
  const { ceremony, options } = w.wa.beginRegistration(user);
  const f = fake();
  const resp = create(f, options);
  const ao = parseCbor(Buffer.from(resp.response.attestationObject, 'base64url')) as Map<string, Cbor>;
  const tpm = encodeCbor(new Map<string, Cbor>([['fmt', 'tpm'], ['attStmt', new Map()], ['authData', ao.get('authData')!]])).toString('base64url');
  assert.equal(code(() => w.wa.finishRegistration(ceremony, { ...resp, response: { ...resp.response, attestationObject: tpm } })), 'attestation');
  const b = w.wa.beginRegistration(user);
  assert.equal(code(() => w.wa.finishRegistration(b.ceremony, { ...create(f, b.options), response: { clientDataJSON: create(f, b.options).response.clientDataJSON, attestationObject: Buffer.from('ff', 'hex').toString('base64url') } })), 'attestation');
  const c = w.wa.beginRegistration(user);
  const junk = { ...create(f, c.options), response: { clientDataJSON: Buffer.from('not json').toString('base64url'), attestationObject: '' } };
  assert.equal(code(() => w.wa.finishRegistration(c.ceremony, junk)), 'client_data');
});

test('authenticator data is parsed strictly', () => {
  const f = fake();
  const ok = authData({ flags: FLAG.UP | FLAG.AT, count: 7, attested: { id: f.id, cose: cose(f) } });
  const a = parseAuthData(ok);
  assert.deepEqual([a.signCount, a.attested!.credentialId.equals(f.id), a.attested!.aaguid], [7, true, '00000000-0000-0000-0000-000000000000']);
  assert.throws(() => parseAuthData(ok.subarray(0, 36)), /too short/);
  assert.throws(() => parseAuthData(ok.subarray(0, 60)), /cut short|impossible|ran out|CBOR/);
  assert.throws(() => parseAuthData(Buffer.concat([ok, Buffer.from([0])])), /left over/);
  const withExt = parseAuthData(Buffer.concat([authData({ flags: FLAG.UP | FLAG.ED, count: 1 }), encodeCbor(new Map<string, Cbor>([['credProtect', 2]]))]));
  assert.equal(withExt.hasExtensions, true);
  assert.throws(() => parseAuthData(authData({ flags: FLAG.UP | FLAG.ED, count: 1 })), /extensions/);
});

test('sign-in: verified for ES256, RS256 and EdDSA credentials, with the counter and last use recorded', () => {
  for (const alg of [-7, -257, -8] as const) {
    const w = make();
    const f = fake(alg);
    register(w, f);
    w.t.now += 1000;
    const { ceremony, options } = w.wa.beginAuthentication('user-1');
    assert.deepEqual((options['allowCredentials'] as { id: string }[]).map((c) => c.id), [f.id.toString('base64url')]);
    const r = w.wa.finishAuthentication(ceremony, get(f, options));
    assert.deepEqual([r.credential.signCount, r.credential.lastUsedAt, r.counterWarning], [1, NOW + 1000, false], String(alg));
  }
});

test('sign-in refuses a bad signature, another key, a wrong challenge, origin, type, rp id and missing presence', () => {
  const w = make({ userVerification: 'required' });
  const f = fake();
  register(w, f);
  const attempt = (o: GetOpts) => {
    const { ceremony, options } = w.wa.beginAuthentication('user-1');
    return code(() => w.wa.finishAuthentication(ceremony, get(f, options, o)));
  };
  assert.equal(attempt({ signWith: fake() }), 'signature');
  assert.equal(attempt({ challenge: 'AAAA' }), 'challenge');
  assert.equal(attempt({ origin: 'https://evil.example' }), 'origin');
  assert.equal(attempt({ type: 'webauthn.create' }), 'client_data');
  assert.equal(attempt({ rpId: 'evil.example' }), 'rp_id');
  assert.equal(attempt({ flags: FLAG.UV }), 'presence');
  assert.equal(attempt({ flags: FLAG.UP }), 'verification');
  assert.equal(attempt({}), 'ok');
});

test('a signature over different data (a replayed assertion for another challenge) does not verify', () => {
  const w = make();
  const f = fake();
  register(w, f);
  const first = w.wa.beginAuthentication('user-1');
  const captured = get(f, first.options);
  w.wa.finishAuthentication(first.ceremony, captured);
  const second = w.wa.beginAuthentication('user-1');
  assert.equal(code(() => w.wa.finishAuthentication(second.ceremony, captured)), 'challenge', 'the old response carries the old challenge');
  assert.equal(code(() => w.wa.finishAuthentication(first.ceremony, captured)), 'challenge', 'and a ceremony is used once');
});

test('counters: a counter that does not rise is refused as a possible clone, unless the policy only warns; zeros are allowed', () => {
  const w = make();
  const f = fake();
  register(w, f);
  const step = (o: GetOpts, ww = w) => {
    const { ceremony, options } = ww.wa.beginAuthentication('user-1');
    return ww.wa.finishAuthentication(ceremony, get(f, options, o));
  };
  assert.equal(step({ count: 5 }).credential.signCount, 5);
  assert.equal(code(() => step({ count: 5 })), 'counter');
  assert.equal(code(() => step({ count: 3 })), 'counter');
  assert.equal(step({ count: 6 }).credential.signCount, 6);
  const warn = make({ onCounterRegression: 'warn' });
  register(warn, f);
  step({ count: 9 }, warn);
  const r = step({ count: 2 }, warn);
  assert.deepEqual([r.counterWarning, r.credential.signCount], [true, 9], 'the highest value is kept');
  const zero = make();
  const z = fake();
  register(zero, z);
  for (let i = 0; i < 2; i++) {
    const { ceremony, options } = zero.wa.beginAuthentication('user-1');
    assert.equal(zero.wa.finishAuthentication(ceremony, get(z, options, { count: 0 })).counterWarning, false, 'authenticators with no counter stay at zero');
  }
});

test('whose credential: a credential of another person, and a discoverable sign-in with the right and wrong user handle', () => {
  const w = make();
  const f = fake();
  register(w, f);
  const other = w.wa.beginAuthentication('user-2');
  assert.equal(code(() => w.wa.finishAuthentication(other.ceremony, get(f, other.options))), 'credential');
  const unknown = w.wa.beginAuthentication('user-1');
  assert.equal(code(() => w.wa.finishAuthentication(unknown.ceremony, { ...get(f, unknown.options), id: 'AAAA' })), 'credential');
  const handle = Buffer.from('user-1').toString('base64url');
  const d1 = w.wa.beginAuthentication();
  assert.deepEqual(d1.options['allowCredentials'], []);
  assert.equal(w.wa.finishAuthentication(d1.ceremony, get(f, d1.options, { userHandle: handle })).credential.userId, 'user-1');
  const d2 = w.wa.beginAuthentication();
  assert.equal(code(() => w.wa.finishAuthentication(d2.ceremony, get(f, d2.options))), 'credential', 'a discoverable sign-in must name its user');
  const d3 = w.wa.beginAuthentication();
  assert.equal(code(() => w.wa.finishAuthentication(d3.ceremony, get(f, d3.options, { userHandle: Buffer.from('user-2').toString('base64url') }))), 'credential');
});

test('backup eligibility cannot change; backup state follows the authenticator', () => {
  const w = make();
  const f = fake(-7, FLAG.UP | FLAG.UV | FLAG.BE);
  register(w, f);
  const a = w.wa.beginAuthentication('user-1');
  assert.equal(w.wa.finishAuthentication(a.ceremony, get(f, a.options, { flags: FLAG.UP | FLAG.UV | FLAG.BE | FLAG.BS })).credential.backedUp, true);
  const b = w.wa.beginAuthentication('user-1');
  assert.equal(code(() => w.wa.finishAuthentication(b.ceremony, get(f, b.options, { flags: FLAG.UP | FLAG.UV }))), 'flags', 'was eligible, now says it is not');
});

test('credential management: list without keys, rename, and the last passkey is kept', () => {
  const w = make();
  const a = fake();
  const b = fake();
  register(w, a);
  w.t.now += 10;
  register(w, b);
  const list = w.wa.credentialList('user-1');
  assert.deepEqual(list.map((c) => c.id), [a.id.toString('base64url'), b.id.toString('base64url')]);
  assert.ok(!JSON.stringify(list).includes('cosePublicKey'));
  w.wa.rename('user-1', list[0]!.id, ' Work laptop ');
  assert.equal(w.wa.credentialList('user-1')[0]!.name, 'Work laptop');
  assert.equal(code(() => w.wa.rename('user-1', list[0]!.id, '  ')), 'name');
  assert.equal(code(() => w.wa.rename('user-2', list[0]!.id, 'x')), 'credential', 'not someone else\'s');
  assert.equal(code(() => w.wa.remove('user-2', list[0]!.id)), 'credential');
  w.wa.remove('user-1', list[0]!.id);
  assert.equal(code(() => w.wa.remove('user-1', list[1]!.id)), 'last');
  w.wa.remove('user-1', list[1]!.id, { otherSignIn: true });
  assert.deepEqual(w.wa.credentialList('user-1'), []);
  const ceremony = w.wa.beginAuthentication('user-1');
  assert.equal(code(() => w.wa.finishAuthentication(ceremony.ceremony, get(a, ceremony.options))), 'credential', 'a removed passkey no longer signs in');
});

test('the relying party refuses origins that are not exact https origins, and keys that are too weak or unknown', () => {
  for (const bad of [[], ['http://app.example.org'], ['https://app.example.org/path'], ['*'], ['app.example.org']]) assert.throws(() => new WebAuthn({ rpId: RP_ID, rpName: 'x', origins: bad }), RangeError);
  assert.doesNotThrow(() => new WebAuthn({ rpId: 'localhost', rpName: 'x', origins: ['http://localhost:3000'] }));
  const w = make({ algs: [-7] });
  assert.equal(code(() => register(w, fake(-8))), 'alg', 'an algorithm that was not offered');
  const smallRsa = new Map<number, Cbor>([[1, 3], [3, -257], [-1, Buffer.alloc(128, 1)], [-2, Buffer.from([1, 0, 1])]]);
  assert.throws(() => parseAuthData(authData({ flags: FLAG.UP | FLAG.AT, count: 0, attested: { id: Buffer.alloc(16, 1), cose: smallRsa } })).attested && coseCheck(smallRsa), /2048/);
  const wrongCurve = new Map<number, Cbor>([[1, 2], [3, -7], [-1, 2], [-2, Buffer.alloc(32)], [-3, Buffer.alloc(32)]]);
  assert.throws(() => coseCheck(wrongCurve), /P-256/);
});

test('a registered ceremony state belongs to the library and can be shared storage: challenges expire and are swept', () => {
  const t = { now: 0 };
  const c = new Challenges({ now: () => t.now, random: rnd, ttlMs: 1000 });
  const one = c.issue('get', 'u');
  t.now = 999;
  assert.equal(c.take(one.id, 'get').user, 'u');
  const two = c.issue('get');
  t.now = 2000;
  assert.throws(() => c.take(two.id, 'get'), /too long/);
  assert.throws(() => c.take('nope', 'get'), /not started here/);
  const store = new MemoryCredentials();
  assert.deepEqual(store.forUser('x'), []);
});

// ---------------------------------------------------------------------------------------------------------------
// Hostile and boundary cases. Every check, comparison, bound, counter, flag, expiry and canonicalisation step has a
// test that fails if the step is removed or shifted by one, and the reason given is asserted, not just the code.
// ---------------------------------------------------------------------------------------------------------------
import { ALGS, checkSignature } from './index.ts';
import type { Credential, CredentialStore, RegistrationResponse } from './index.ts';

const rej = (f: () => unknown): [string, string] => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof Rejected, `expected Rejected, got ${String(e)}`);
    return [e.code, e.message];
  }
  return assert.fail('nothing was thrown');
};
const bad = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof BadCbor, `expected BadCbor, got ${String(e)}`);
    return e.message;
  }
  return assert.fail('nothing was thrown');
};
const nest = (k: number) => Buffer.from('81'.repeat(k) + '00', 'hex');
const ecKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const bytes = (n: number, v = 1) => Buffer.alloc(n, v);

type AoMap = Map<string, Cbor>;
/** Registers `f`, optionally editing the attestation object (and the client data) on the way. */
const reg = (w: ReturnType<typeof make>, f: Fake, o: CreateOpts = {}, tweak?: (ao: AoMap, r: { response: { clientDataJSON: string; attestationObject: string; transports?: readonly string[] | undefined } }) => void, fin: { name?: string; userHandle?: string } = {}) => {
  const { ceremony, options } = w.wa.beginRegistration(user);
  const r = create(f, options, o) as { id: string; response: { clientDataJSON: string; attestationObject: string; transports?: readonly string[] | undefined } };
  if (tweak) {
    const ao = parseCbor(Buffer.from(r.response.attestationObject, 'base64url')) as AoMap;
    const before = r.response.attestationObject;
    tweak(ao, r);
    if (r.response.attestationObject === before) r.response.attestationObject = encodeCbor(ao).toString('base64url');
  }
  return w.wa.finishRegistration(ceremony, r as RegistrationResponse, fin);
};
const dataOf = (ao: AoMap, r: { response: { clientDataJSON: string } }) => Buffer.concat([ao.get('authData') as Buffer, sha(Buffer.from(r.response.clientDataJSON, 'base64url'))]);

test('CBOR bounds: nesting of exactly 16 is fine, 17 is refused, in arrays, map values and map keys', () => {
  assert.doesNotThrow(() => parseCbor(nest(16)));
  assert.match(bad(() => parseCbor(nest(17))), /nested too deeply/);
  assert.match(bad(() => parseCbor(Buffer.concat([Buffer.from('a100', 'hex'), nest(16)]))), /nested too deeply/, 'a map value starts one level down');
  assert.doesNotThrow(() => parseCbor(Buffer.concat([Buffer.from('a100', 'hex'), nest(15)])));
  assert.match(bad(() => parseCbor(Buffer.concat([Buffer.from('a1', 'hex'), nest(16), Buffer.from('00', 'hex')]))), /nested too deeply/, 'so does a map key');
});

test('CBOR truncation: each head width says it ran out of bytes (a RangeError never escapes)', () => {
  assert.equal(bad(() => parseCbor(Buffer.alloc(0))), 'bad CBOR: ran out of bytes');
  assert.equal(bad(() => decodeCbor(hex('01'), 1)), 'bad CBOR: ran out of bytes', 'reading from the very end');
  for (const h of ['18', '19', '1900', '1a', '1a000000', '1b', '1b00000000000000']) assert.equal(bad(() => parseCbor(hex(h))), 'bad CBOR: ran out of bytes', h);
  assert.equal(bad(() => parseCbor(hex('1a0000'))), 'bad CBOR: ran out of bytes');
  assert.equal(bad(() => parseCbor(hex('1c'))), 'bad CBOR: reserved additional information');
  assert.equal(bad(() => parseCbor(hex('1e'))), 'bad CBOR: reserved additional information');
  assert.match(bad(() => parseCbor(hex('1f'))), /indefinite/);
});

test('CBOR shortest form: the boundary of each width, and what a 64-bit head turns into', () => {
  assert.equal(parseCbor(hex('1818')), 24);
  assert.equal(parseCbor(hex('18ff')), 255);
  assert.equal(parseCbor(hex('190100')), 256);
  assert.equal(parseCbor(hex('19ffff')), 65535);
  assert.match(bad(() => parseCbor(hex('1a0000ffff'))), /shortest/);
  assert.match(bad(() => parseCbor(hex('1a000000ff'))), /shortest/);
  assert.equal(parseCbor(hex('1a00010000')), 65536);
  assert.equal(parseCbor(hex('1affffffff')), 4294967295);
  assert.match(bad(() => parseCbor(hex('1b0000000000000001'))), /shortest/);
  assert.match(bad(() => parseCbor(hex('1b00000000ffffffff'))), /shortest/);
  assert.equal(parseCbor(hex('1b0000000100000000')), 4294967296);
  assert.equal(parseCbor(hex('1b001fffffffffffff')), 9007199254740991, 'a safe integer comes back as a number');
  assert.equal(typeof parseCbor(hex('1b001fffffffffffff')), 'number');
  assert.equal(parseCbor(hex('1b0020000000000000')), 9007199254740992n, 'one more stays a bigint');
  assert.equal(parseCbor(hex('3b001fffffffffffff')), -9007199254740992, 'negative: -1 - n');
  assert.equal(parseCbor(hex('3b0020000000000000')), -9007199254740993n);
});

test('CBOR sizes: strings, arrays and maps over their limits are refused with their own reasons (bigint lengths too)', () => {
  assert.equal(bad(() => parseCbor(hex('5b0020000000000000'))), 'bad CBOR: a string longer than the data');
  assert.equal(bad(() => parseCbor(hex('7b0020000000000000'))), 'bad CBOR: a string longer than the data');
  assert.equal(bad(() => parseCbor(hex('4501020304'))), 'bad CBOR: a string longer than the data');
  assert.equal(bad(() => parseCbor(hex('9b0020000000000000'))), 'bad CBOR: an array that is too long');
  assert.equal(bad(() => parseCbor(hex('990401'))), 'bad CBOR: an array that is too long');
  assert.equal((parseCbor(Buffer.concat([hex('990400'), Buffer.alloc(1024)])) as Cbor[]).length, 1024, 'exactly 1024 elements is allowed');
  assert.equal(bad(() => parseCbor(hex('bb0020000000000000'))), 'bad CBOR: a map that is too long');
  assert.equal(bad(() => parseCbor(hex('b90401'))), 'bad CBOR: a map that is too long');
  const big = new Map<number | string, Cbor>();
  for (let i = 0; i < 1024; i++) big.set(i, 0);
  assert.equal((parseCbor(encodeCbor(big)) as Map<number, Cbor>).size, 1024, 'exactly 1024 pairs is allowed');
  assert.match(bad(() => parseCbor(hex('62c328'))), /UTF-8/);
  assert.match(bad(() => parseCbor(hex('a18100 00'.replace(' ', '')))), /map keys must be/);
});

test('CBOR writer: widths at the edges, canonical key order, and what it will not write', () => {
  assert.equal(encodeCbor(23).toString('hex'), '17');
  assert.equal(encodeCbor(255).toString('hex'), '18ff');
  assert.equal(encodeCbor(256).toString('hex'), '190100');
  assert.equal(encodeCbor(65535).toString('hex'), '19ffff');
  assert.equal(encodeCbor(65536).toString('hex'), '1a00010000');
  assert.equal(encodeCbor(-65537).toString('hex'), '3a00010000');
  assert.equal(encodeCbor(new Map<number | string, Cbor>([['bb', 0], ['a', 1], [1, 2], ['b', 3], [-1, 4], [100, 5]])).toString('hex'), 'a6' + '0102' + '2004' + '186405' + '616101' + '616203' + '62626200');
  assert.equal(bad(() => encodeCbor(1.5)), 'bad CBOR: no floats');
  assert.equal(bad(() => encodeCbor({} as never)), 'bad CBOR: cannot write that');
  assert.equal(bad(() => encodeCbor(undefined as never)), 'bad CBOR: cannot write that');
});

test('authenticator data: length limits, flag-driven sections and the reason for each refusal', () => {
  const f = fake();
  const header = (flags: number) => Buffer.concat([sha(RP_ID), Buffer.from([flags]), Buffer.alloc(4)]);
  assert.deepEqual(rej(() => parseAuthData(Buffer.alloc(36))), ['authdata', 'authenticator data is too short']);
  assert.equal(parseAuthData(header(FLAG.UP)).hasExtensions, false);
  assert.equal(parseAuthData(header(FLAG.UP)).attested, undefined);
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([header(FLAG.UP | FLAG.AT), Buffer.alloc(10)]))), ['authdata', 'attested credential data is cut short']);
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([header(FLAG.UP | FLAG.AT), Buffer.alloc(17)]))), ['authdata', 'attested credential data is cut short']);
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([header(FLAG.UP | FLAG.AT), Buffer.alloc(18)]))), ['authdata', 'the credential id has an impossible length'], 'a zero-length credential id');
  const withId = (len: number, have = len) => {
    const l = Buffer.alloc(2);
    l.writeUInt16BE(len);
    return Buffer.concat([header(FLAG.UP | FLAG.AT), Buffer.alloc(16), l, bytes(have), encodeCbor(cose(f))]);
  };
  assert.equal(parseAuthData(withId(1)).attested!.credentialId.length, 1);
  assert.equal(parseAuthData(withId(1023)).attested!.credentialId.length, 1023);
  assert.deepEqual(rej(() => parseAuthData(withId(1024))), ['authdata', 'the credential id has an impossible length']);
  assert.deepEqual(rej(() => parseAuthData(withId(40, 10).subarray(0, 37 + 18 + 10))), ['authdata', 'the credential id has an impossible length'], 'an id longer than the data');
  const l = Buffer.alloc(2);
  l.writeUInt16BE(16);
  const noKey = Buffer.concat([header(FLAG.UP | FLAG.AT), Buffer.alloc(16), l, bytes(16)]);
  assert.deepEqual(rej(() => parseAuthData(noKey)), ['authdata', 'the credential public key: bad CBOR: ran out of bytes'], 'the id fits exactly and there is no key after it');
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([noKey, hex('01')]))), ['authdata', 'the credential public key is not a COSE key']);
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([noKey, hex('1c')]))), ['authdata', 'the credential public key: bad CBOR: reserved additional information']);
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([header(FLAG.UP | FLAG.ED), hex('01')]))), ['authdata', 'the extensions are not valid CBOR'], 'extensions must be a map');
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([header(FLAG.UP | FLAG.ED), hex('a1')]))), ['authdata', 'the extensions are not valid CBOR']);
  assert.equal(parseAuthData(Buffer.concat([header(FLAG.UP | FLAG.ED), hex('a0')])).hasExtensions, true);
  assert.deepEqual(rej(() => parseAuthData(Buffer.concat([header(FLAG.UP), hex('00')]))), ['authdata', 'bytes left over after authenticator data']);
});

test('COSE keys: each refusal has its code and reason, and mismatched key type / algorithm pairs are never mixed', () => {
  const ec = () => coseEc(ecKey().publicKey);
  assert.match(rej(() => coseToKey(hex('ff')))[1], /^bad CBOR: /);
  assert.equal(rej(() => coseToKey(hex('ff')))[0], 'key');
  assert.deepEqual(rej(() => coseToKey(hex('01'))), ['key', 'a COSE key is a map']);
  const without = (m: Map<number, Cbor>, k: number) => { const c = new Map(m); c.delete(k); return c; };
  assert.deepEqual(rej(() => coseCheck(without(ec(), -2))), ['key', 'COSE key parameter -2 is missing']);
  assert.deepEqual(rej(() => coseCheck(without(ec(), -3))), ['key', 'COSE key parameter -3 is missing']);
  assert.deepEqual(rej(() => coseCheck(new Map(ec()).set(-3, 5))), ['key', 'COSE key parameter -3 is missing'], 'a coordinate that is not bytes');
  assert.deepEqual(rej(() => coseCheck(new Map(ec()).set(-1, 2))), ['key', 'ES256 needs the P-256 curve']);
  assert.deepEqual(rej(() => coseCheck(new Map(ec()).set(-2, bytes(31)))), ['key', 'a P-256 coordinate is 32 bytes']);
  assert.deepEqual(rej(() => coseCheck(new Map(ec()).set(-3, bytes(33)))), ['key', 'a P-256 coordinate is 32 bytes']);
  assert.deepEqual(rej(() => coseCheck(new Map(ec()).set(-2, bytes(33)))), ['key', 'a P-256 coordinate is 32 bytes']);
  assert.deepEqual(rej(() => coseCheck(new Map(ec()).set(-2, bytes(32)).set(-3, bytes(32)))), ['key', 'that is not a usable public key'], 'a point that is not on the curve');
  const rsa = coseRsa(generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey);
  assert.equal(coseCheck(rsa).alg, -257);
  assert.deepEqual(rej(() => coseCheck(new Map(rsa).set(-1, bytes(255)))), ['key', 'an RSA key under 2048 bits']);
  assert.deepEqual(rej(() => coseCheck(without(rsa, -2))), ['key', 'COSE key parameter -2 is missing']);
  assert.deepEqual(rej(() => coseCheck(without(rsa, -1))), ['key', 'COSE key parameter -1 is missing']);
  const ed = coseEd(generateKeyPairSync('ed25519').publicKey);
  assert.equal(coseCheck(ed).alg, -8);
  assert.deepEqual(rej(() => coseCheck(new Map(ed).set(-1, 7))), ['key', 'EdDSA needs the Ed25519 curve']);
  assert.deepEqual(rej(() => coseCheck(new Map(ed).set(-2, bytes(31)))), ['key', 'an Ed25519 key is 32 bytes']);
  assert.deepEqual(rej(() => coseCheck(new Map(ed).set(-2, bytes(33)))), ['key', 'an Ed25519 key is 32 bytes']);
  // The three key types each with the other two algorithms, and a stranger.
  const pairs: [number, number][] = [[2, -257], [2, -8], [3, -7], [3, -8], [1, -7], [1, -257], [4, -7], [2, 0], [0, -7]];
  for (const [kty, alg] of pairs) assert.deepEqual(rej(() => coseCheck(new Map<number, Cbor>([[1, kty], [3, alg], [-1, 1], [-2, bytes(32)], [-3, bytes(32)]]))), ['alg', `the key type or algorithm (${kty}, ${alg}) is not supported`]);
  assert.deepEqual(rej(() => coseCheck(new Map<number, Cbor>([[3, -7]]))), ['alg', 'the key type or algorithm (undefined, -7) is not supported']);
});

test('checkSignature answers false (not undefined, not a throw) when the key and the algorithm do not fit', () => {
  const ed = generateKeyPairSync('ed25519');
  assert.equal(checkSignature(ed.publicKey, -7, Buffer.from('x'), Buffer.from('y')), false);
  const e = ecKey();
  const data = Buffer.from('data');
  assert.equal(checkSignature(e.publicKey, -7, data, cryptoSign('sha256', data, e.privateKey)), true);
  assert.equal(checkSignature(e.publicKey, -7, Buffer.from('other'), cryptoSign('sha256', data, e.privateKey)), false);
  assert.equal(checkSignature(ed.publicKey, -8, data, cryptoSign(null, data, ed.privateKey)), true);
  assert.equal(checkSignature(ed.publicKey, -8, Buffer.from('other'), cryptoSign(null, data, ed.privateKey)), false);
  assert.equal(checkSignature(e.publicKey, -7, data, Buffer.alloc(0)), false);
  assert.deepEqual([...ALGS], [-7, -257, -8]);
});

test('Challenges: injected randomness is used, expired ones are swept at exactly their expiry, and fresh ones are never swept', () => {
  const t = { now: 0 };
  const size = (c: Challenges) => (c as unknown as { m: Map<string, unknown> }).m.size;
  const fixed = new Challenges({ now: () => t.now, random: (n) => Buffer.alloc(n, 7), ttlMs: 1000 });
  const a = fixed.issue('create', 'u');
  assert.equal(a.challenge, Buffer.alloc(32, 7).toString('base64url'));
  assert.equal(a.id, Buffer.alloc(12, 7).toString('base64url'));
  assert.equal(a.expiresAt, 1000);
  let n = 0;
  const c = new Challenges({ now: () => t.now, random: (len) => Buffer.alloc(len, ++n), ttlMs: 1000 });
  const first = c.issue('get', 'u');
  t.now = 500;
  c.issue('get');
  assert.equal(size(c), 2, 'a challenge that has not expired is kept');
  assert.equal(c.take(first.id, 'get').user, 'u', 'and can still be used');
  assert.equal(size(c), 1);
  t.now = 1500;
  c.issue('get');
  assert.equal(size(c), 1, 'at 1500 the challenge issued at 500 expires exactly now and is swept');
  t.now = 2499;
  c.issue('get');
  assert.equal(size(c), 2, 'one millisecond before expiry it stays');
  const real = new Challenges();
  const r1 = real.issue('get');
  const r2 = real.issue('get');
  assert.match(r1.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(r1.challenge, r2.challenge, 'the default source is random');
  assert.equal(r1.expiresAt - Date.now() > 4 * 60_000, true, 'the default lifetime is five minutes');
  assert.deepEqual(rej(() => real.take(r1.id, 'create')), ['challenge', 'that challenge is for something else']);
  assert.deepEqual(rej(() => real.take(r1.id, 'get')), ['challenge', 'that ceremony was not started here, or has been used'], 'a wrong-purpose attempt still uses the challenge up');
});

test('MemoryCredentials: duplicates are refused, lists are per user and ordered by creation time', () => {
  const store = new MemoryCredentials();
  const mk = (id: string, userId: string, createdAt: number): Credential => ({ id, userId, userHandle: 'h', cosePublicKey: '', alg: -7, signCount: 0, aaguid: '', transports: [], backupEligible: false, backedUp: false, fmt: 'none', attestationTrusted: false, name: id, createdAt, lastUsedAt: undefined });
  store.add(mk('c', 'u1', 30));
  store.add(mk('a', 'u1', 10));
  store.add(mk('x', 'u2', 5));
  store.add(mk('b', 'u1', 20));
  assert.deepEqual(store.forUser('u1').map((c) => c.id), ['a', 'b', 'c']);
  assert.deepEqual(store.forUser('u2').map((c) => c.id), ['x']);
  assert.deepEqual(rej(() => store.add(mk('a', 'u9', 1))), ['duplicate', 'that credential is already registered']);
  assert.equal(store.get('a')!.userId, 'u1', 'the original is untouched');
  store.remove('a');
  assert.equal(store.get('a'), undefined);
});

test('relying party configuration: only exact https origins (and localhost over http) are accepted, and one bad entry spoils the list', () => {
  const mk = (origins: string[]) => () => new WebAuthn({ rpId: RP_ID, rpName: 'x', origins });
  for (const ok of ['https://app.example.org', 'https://app.example.org:8443', 'http://localhost', 'http://localhost:3000']) assert.doesNotThrow(mk([ok]), ok);
  for (const no of ['x-https://a.example', 'https://', 'https://a.example/', 'http://a.example', 'xhttp://localhost', 'http://localhost:abc', 'http://localhost:3000/path', 'http://localhost:', 'ftp://a.example', '']) assert.throws(mk([no]), RangeError, no);
  assert.throws(mk(['https://good.example', 'http://bad.example']), RangeError, 'a good origin does not excuse a bad one');
  assert.throws(mk(['http://bad.example', 'https://good.example']), /origins must be exact https origins \(http only for localhost\)/);
});

test('the injected randomness reaches the challenges the relying party issues', () => {
  const wa = new WebAuthn({ rpId: RP_ID, rpName: 'x', origins: [ORIGIN], now: () => NOW, random: (n) => Buffer.alloc(n, 9) });
  const reg1 = wa.beginRegistration(user);
  assert.equal(reg1.options['challenge'], Buffer.alloc(32, 9).toString('base64url'));
  assert.equal(reg1.ceremony, Buffer.alloc(12, 9).toString('base64url'));
});

test('registration options: user, key parameters, selection defaults and overrides, and when attestation is requested', () => {
  const w = make();
  const o = w.wa.beginRegistration(user).options;
  assert.deepEqual(o['user'], { id: Buffer.from('user-1').toString('base64url'), name: 'ana@example.org', displayName: 'Ana' });
  assert.deepEqual(o['pubKeyCredParams'], [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }, { type: 'public-key', alg: -8 }]);
  assert.deepEqual(o['authenticatorSelection'], { residentKey: 'preferred', userVerification: 'preferred' });
  assert.equal(o['timeout'], 300_000);
  const strict = make({ userVerification: 'required' });
  assert.deepEqual(strict.wa.beginRegistration(user, { residentKey: 'required' }).options['authenticatorSelection'], { residentKey: 'required', userVerification: 'required' });
  assert.deepEqual(make({ userVerification: 'discouraged' }).wa.beginRegistration(user, { residentKey: 'discouraged' }).options['authenticatorSelection'], { residentKey: 'discouraged', userVerification: 'discouraged' });
  assert.equal(make({ attestation: { formats: ['none'] } }).wa.beginRegistration(user).options['attestation'], 'none');
  assert.equal(make({ attestation: { formats: ['none', 'packed'] } }).wa.beginRegistration(user).options['attestation'], 'direct');
  assert.equal(make({ attestation: { formats: ['fido-u2f'] } }).wa.beginRegistration(user).options['attestation'], 'direct');
  const f = fake();
  register(w, f);
  assert.deepEqual(w.wa.beginRegistration(user).options['excludeCredentials'], [{ type: 'public-key', id: f.id.toString('base64url'), transports: ['internal'] }]);
  assert.equal(make({ algs: [-8] }).wa.beginRegistration(user).options['pubKeyCredParams'] instanceof Array, true);
  assert.deepEqual((make({ algs: [-8] }).wa.beginRegistration(user).options['pubKeyCredParams'] as { alg: number }[]).map((p) => p.alg), [-8]);
});

test('registration: the client data is checked piece by piece, with its own reason', () => {
  const run = (cdBytes: Buffer | string) => {
    const w = make();
    const { ceremony, options } = w.wa.beginRegistration(user);
    const r = create(fake(), options);
    return rej(() => w.wa.finishRegistration(ceremony, { ...r, response: { ...r.response, clientDataJSON: Buffer.from(cdBytes).toString('base64url') } }));
  };
  const good = (o: object) => JSON.stringify({ type: 'webauthn.create', challenge: 'x', origin: ORIGIN, ...o });
  assert.deepEqual(run('{nope'), ['client_data', 'clientDataJSON is not JSON']);
  assert.deepEqual(run(''), ['client_data', 'clientDataJSON is not JSON']);
  assert.deepEqual(run('null'), ['client_data', 'clientDataJSON is not an object']);
  assert.deepEqual(run('123'), ['client_data', 'clientDataJSON is not an object']);
  assert.deepEqual(run('"text"'), ['client_data', 'clientDataJSON is not an object']);
  assert.deepEqual(run('[]'), ['client_data', 'the ceremony type is not webauthn.create']);
  assert.deepEqual(run(good({ type: 'webauthn.get' })), ['client_data', 'the ceremony type is not webauthn.create']);
  assert.deepEqual(run(good({ type: undefined })), ['client_data', 'the ceremony type is not webauthn.create']);
  assert.deepEqual(run(good({ challenge: 123 })), ['challenge', 'the challenge is not the one issued']);
  assert.deepEqual(run(good({ challenge: null })), ['challenge', 'the challenge is not the one issued']);
  assert.deepEqual(run(good({ challenge: undefined })), ['challenge', 'the challenge is not the one issued']);
});

test('registration: origin and frame checks come with their reasons, whatever order the fields come in', () => {
  const w = make();
  const attempt = (o: CreateOpts) => rej(() => register(w, fake(), o));
  assert.deepEqual(attempt({ origin: 'https://evil.example' }), ['origin', 'the origin is not one this service accepts']);
  assert.deepEqual(attempt({ origin: 'HTTPS://APP.EXAMPLE.ORG' }), ['origin', 'the origin is not one this service accepts']);
  assert.deepEqual(attempt({ origin: ORIGIN + '/' }), ['origin', 'the origin is not one this service accepts']);
  assert.deepEqual(attempt({ origin: 'http://app.example.org' }), ['origin', 'the origin is not one this service accepts']);
  assert.deepEqual(attempt({ crossOrigin: true }), ['origin', 'the ceremony ran in a cross-origin frame']);
  assert.deepEqual(attempt({ challenge: 'AAAA' }), ['challenge', 'the challenge is not the one issued']);
  assert.deepEqual(attempt({ type: 'webauthn.get' }), ['client_data', 'the ceremony type is not webauthn.create']);
});

test('registration: authenticator data flags and rp id hash come with their reasons', () => {
  const w = make();
  const attempt = (o: CreateOpts, rp?: Partial<RelyingParty>) => rej(() => register(rp ? make(rp) : w, fake(), o));
  assert.deepEqual(attempt({ rpId: 'evil.example' }), ['rp_id', 'the relying party id hash is not ours']);
  assert.deepEqual(attempt({ rpId: 'app.example.orG' }), ['rp_id', 'the relying party id hash is not ours'], 'a near miss');
  assert.deepEqual(attempt({ rpId: 'sub.app.example.org' }), ['rp_id', 'the relying party id hash is not ours']);
  assert.deepEqual(attempt({ flags: FLAG.UV }), ['presence', 'the user was not present']);
  assert.deepEqual(attempt({ flags: 0 }), ['presence', 'the user was not present']);
  assert.deepEqual(attempt({ flags: FLAG.UP }, { userVerification: 'required' }), ['verification', 'the user was not verified']);
  assert.deepEqual(attempt({ flags: FLAG.UP | FLAG.BS }), ['flags', 'a credential cannot be backed up if it is not backup eligible']);
  assert.equal(register(make({ userVerification: 'preferred' }), fake(), { flags: FLAG.UP }).id.length > 0, true, 'verification is only demanded when required');
  assert.equal(register(make({ userVerification: 'required' }), fake(), { flags: FLAG.UP | FLAG.UV }).id.length > 0, true);
  assert.equal(register(make(), fake(), { flags: FLAG.UP | FLAG.BE | FLAG.BS }).backedUp, true, 'backed up and eligible is fine');
});

test('registration: the attestation object is parsed strictly, with the reason for each way it can be wrong', () => {
  const w = make();
  const f = () => fake();
  assert.match(rej(() => reg(w, f(), {}, (_ao, r) => { r.response.attestationObject = 'ff'; }))[1], /^bad CBOR: /);
  const raw = (cbor: Cbor) => (_ao: AoMap, r: { response: { attestationObject: string } }) => { r.response.attestationObject = encodeCbor(cbor).toString('base64url'); };
  assert.deepEqual(rej(() => reg(w, f(), {}, raw([1, 2]))), ['attestation', 'the attestation object is not a map']);
  assert.deepEqual(rej(() => reg(w, f(), {}, raw('text'))), ['attestation', 'the attestation object is not a map']);
  for (const [name, edit] of [['fmt', (ao: AoMap) => ao.set('fmt', 5)], ['attStmt', (ao: AoMap) => ao.set('attStmt', [])], ['authData', (ao: AoMap) => ao.set('authData', 'text')], ['no fmt', (ao: AoMap) => ao.delete('fmt')], ['no attStmt', (ao: AoMap) => ao.delete('attStmt')], ['no authData', (ao: AoMap) => ao.delete('authData')]] as const) {
    assert.deepEqual(rej(() => reg(w, f(), {}, (ao) => { edit(ao); })), ['attestation', 'the attestation object is missing parts'], name);
  }
  assert.deepEqual(rej(() => reg(w, f(), {}, (ao) => { ao.set('authData', authData({ flags: FLAG.UP | FLAG.UV, count: 0 })); })), ['attestation', 'a registration carries the new credential']);
  assert.deepEqual(rej(() => register(w, f(), { id: 'AAAA' })), ['attestation', 'the credential id does not match the one reported']);
  assert.deepEqual(rej(() => reg(w, f(), {}, (ao) => { ao.set('attStmt', new Map([['x', 1]])); })), ['attestation', 'a "none" attestation has an empty statement']);
  assert.deepEqual(rej(() => reg(w, f(), {}, (ao) => { ao.set('fmt', 'packed'); })), ['attestation', 'the packed attestation format is not accepted']);
});

test('registration: a credential id that is already stored is refused even when the store itself would overwrite', () => {
  const items = new Map<string, Credential>();
  const loose: CredentialStore = { add: (c) => { items.set(c.id, c); }, get: (id) => items.get(id), forUser: (u) => [...items.values()].filter((c) => c.userId === u), remove: (id) => { items.delete(id); } };
  const w = make({ credentials: loose });
  const f = fake();
  register(w, f);
  const { ceremony, options } = w.wa.beginRegistration({ ...user, id: 'user-2' });
  assert.deepEqual(rej(() => w.wa.finishRegistration(ceremony, create(f, options))), ['duplicate', 'that credential is already registered']);
  assert.equal(items.get(f.id.toString('base64url'))!.userId, 'user-1', 'the first owner keeps it');
  assert.equal(items.size, 1);
});

test('registration: an algorithm that was not offered is refused with its reason, and the stored fields are bounded', () => {
  const w = make({ algs: [-7] });
  assert.deepEqual(rej(() => register(w, fake(-8))), ['alg', 'that algorithm was not offered']);
  const w2 = make();
  const long = 'n'.repeat(100);
  assert.equal(reg(w2, fake(), {}, undefined, { name: long }).name, 'n'.repeat(80));
  assert.equal(reg(w2, fake(), {}, undefined, {}).name, 'Passkey');
  assert.equal(reg(w2, fake(), {}, undefined, { userHandle: 'custom-handle' }).userHandle, 'custom-handle');
  assert.equal(reg(w2, fake()).userHandle, Buffer.from('user-1').toString('base64url'));
  const t = reg(w2, fake(), {}, (_ao, r) => { r.response.transports = ['internal', 'usb', 'NFC', 'x', 'y'.repeat(21), '1ab', 'ab1', 'ble', 'hybrid', 'smart-card', 'a-b', 'cc-dd', 'ee-ff', 'gg-hh']; });
  assert.deepEqual(t.transports, ['internal', 'usb', 'ble', 'hybrid', 'smart-card', 'a-b', 'cc-dd', 'ee-ff'], 'invalid names dropped, then at most eight kept');
  assert.deepEqual(reg(w2, fake(), {}, (_ao, r) => { delete r.response.transports; }).transports, []);
});

test('registration policy: roots, formats and AAGUIDs each refuse with their own reason', () => {
  const rootsOnly = { formats: ['none', 'packed'], trustedRoots: [ROOT_PEM] } as const;
  assert.deepEqual(rej(() => register(make({ attestation: { formats: ['none'], trustedRoots: [ROOT_PEM] } }), fake(), { fmt: 'none' })), ['attestation', 'this relying party needs a verifiable attestation']);
  assert.deepEqual(rej(() => register(make({ attestation: rootsOnly }), fake(), { fmt: 'packed-self' })), ['attestation', 'the attestation does not chain to a trusted root']);
  assert.deepEqual(rej(() => register(make({ attestation: { formats: ['packed'], trustedRoots: [FOREIGN_PEM] } }), fake(), { fmt: 'packed-x5c' })), ['attestation', 'the attestation does not chain to a trusted root']);
  assert.equal(register(make({ attestation: { formats: ['packed'], trustedRoots: [] } }), fake(), { fmt: 'packed-self' }).attestationTrusted, false, 'an empty root list means no roots are required');  const allowed = '11111111-1111-1111-1111-111111111111';
  assert.deepEqual(rej(() => register(make({ attestation: { formats: ['none'], allowedAaguids: [allowed] } }), fake(), { aaguid: Buffer.alloc(16, 0x22) })), ['aaguid', 'that kind of authenticator is not allowed']);
  assert.deepEqual(rej(() => register(make({ attestation: { formats: ['none'], deniedAaguids: [allowed] } }), fake(), { aaguid: Buffer.alloc(16, 0x11) })), ['aaguid', 'that kind of authenticator is not allowed']);
  assert.equal(register(make({ attestation: { formats: ['none'], deniedAaguids: [] } }), fake()).aaguid.length, 36, 'an empty deny list denies nothing');
  assert.deepEqual(rej(() => register(make({ attestation: { formats: ['none'], allowedAaguids: [] } }), fake())), ['aaguid', 'that kind of authenticator is not allowed'], 'an empty allow list allows nothing');
});

test('packed self attestation: algorithm, signature and key are all bound to the credential', () => {
  const w = make({ attestation: { formats: ['packed'] } });
  const self = (tweak: (ao: AoMap, r: { response: { clientDataJSON: string } }) => void, f: Fake = fake()) => rej(() => reg(w, f, { fmt: 'packed-self' }, (ao, r) => { tweak(ao, r); }));
  const stmt = (ao: AoMap) => ao.get('attStmt') as Map<string, Cbor>;
  assert.deepEqual(self((ao) => { stmt(ao).delete('sig'); }), ['attestation', 'the attestation has no signature']);
  assert.deepEqual(self((ao) => { stmt(ao).set('sig', 'text'); }), ['attestation', 'the attestation has no signature']);
  assert.deepEqual(self((ao) => { stmt(ao).delete('alg'); }), ['attestation', 'the attestation algorithm is missing or unsupported']);
  assert.deepEqual(self((ao) => { stmt(ao).set('alg', -35); }), ['attestation', 'the attestation algorithm is missing or unsupported']);
  assert.deepEqual(self((ao) => { stmt(ao).set('alg', 'ES256'); }), ['attestation', 'the attestation algorithm is missing or unsupported']);
  assert.deepEqual(self((ao) => { stmt(ao).set('alg', -257); }), ['attestation', 'a self attestation is made with the credential algorithm'], 'a valid signature with a different stated algorithm');
  assert.deepEqual(self((ao, r) => { stmt(ao).set('sig', cryptoSign('sha256', dataOf(ao, r), ecKey().privateKey)); }), ['attestation', 'the self attestation signature is wrong'], 'signed by a different key than the credential');
  assert.deepEqual(self((ao, r) => { stmt(ao).set('sig', cryptoSign('sha256', Buffer.concat([dataOf(ao, r), Buffer.from('!')]), fake().priv)); }), ['attestation', 'the self attestation signature is wrong']);
  const f = fake();
  assert.deepEqual(rej(() => reg(w, f, { fmt: 'packed-self', badSig: true })), ['attestation', 'the self attestation signature is wrong']);
});

test('packed with a certificate: the signature, the validity dates and the chain are each checked, with reasons', () => {
  const noRoots = make({ attestation: { formats: ['packed'] } });
  assert.deepEqual(rej(() => register(noRoots, fake(), { fmt: 'packed-x5c', badSig: true })), ['attestation', 'the attestation signature is wrong']);
  const leaf = new X509Certificate(LEAF_PEM).raw;
  const x5c = (v: Cbor) => (ao: AoMap) => { (ao.get('attStmt') as Map<string, Cbor>).set('x5c', v); };
  const malformed = ['attestation', 'the certificate chain is malformed'];
  assert.deepEqual(rej(() => reg(noRoots, fake(), { fmt: 'packed-x5c' }, x5c(leaf))), malformed, 'a single blob is not a list');
  assert.deepEqual(rej(() => reg(noRoots, fake(), { fmt: 'packed-x5c' }, x5c([]))), malformed);
  assert.deepEqual(rej(() => reg(noRoots, fake(), { fmt: 'packed-x5c' }, x5c([leaf, 'text']))), malformed, 'every entry must be bytes');
  assert.deepEqual(rej(() => reg(noRoots, fake(), { fmt: 'packed-x5c' }, x5c([leaf, leaf, leaf, leaf, leaf, leaf]))), malformed, 'six is too many');
  assert.deepEqual(rej(() => reg(noRoots, fake(), { fmt: 'packed-x5c' }, x5c([bytes(40)]))), ['attestation', 'a certificate in the chain cannot be read']);
  assert.deepEqual(rej(() => reg(noRoots, fake(), { fmt: 'packed-x5c' }, (ao) => { (ao.get('attStmt') as Map<string, Cbor>).delete('x5c'); })), ['attestation', 'the self attestation signature is wrong'], 'without the certificate it is a self attestation, and the leaf key did not sign for the credential');
  const dates = { from: new Date(Date.UTC(2040, 0, 1)), to: new Date(Date.UTC(2050, 0, 1)) };
  const shortLeaf = `${makeCert({ subject: 'Short Leaf', issuer: 'Test Attestation Root', publicKey: leafPair.publicKey, issuerKey: rootPair.privateKey, ...dates })}\n`;
  const at = (ms: number, policy: AttestationPolicy = { formats: ['packed'] }) => {
    const w = make({ attestation: policy });
    w.t.now = ms;
    return rej(() => register(w, fake(), { fmt: 'packed-x5c', chain: [new X509Certificate(shortLeaf).raw] }));
  };
  const from = Date.UTC(2040, 0, 1);
  const to = Date.UTC(2050, 0, 1);
  const outside = ['attestation', 'an attestation certificate is outside its validity dates'];
  const w0 = make({ attestation: { formats: ['packed'] } });
  w0.t.now = from;
  assert.equal(register(w0, fake(), { fmt: 'packed-x5c', chain: [new X509Certificate(shortLeaf).raw] }).fmt, 'packed', 'valid from the very first second');
  const w1 = make({ attestation: { formats: ['packed'] } });
  w1.t.now = to;
  assert.equal(register(w1, fake(), { fmt: 'packed-x5c', chain: [new X509Certificate(shortLeaf).raw] }).fmt, 'packed', 'and up to the very last');
  assert.deepEqual(at(from - 1), outside);
  assert.deepEqual(at(to + 1), outside);
  assert.deepEqual(at(from - 1, { formats: ['packed'], trustedRoots: [ROOT_PEM] }), outside, 'dates are checked before the chain');
  assert.deepEqual(at(Date.parse('2200-01-01T00:00:00Z')), outside, 'a certificate that has expired, with no roots configured');
  assert.deepEqual(at(Date.parse('2010-01-01T00:00:00Z')), outside, 'and one that is not yet valid');
});

test('attestation roots: the root has to be inside its own dates, and every configured root is tried', () => {
  const dates = { from: new Date(Date.UTC(2040, 0, 1)), to: new Date(Date.UTC(2050, 0, 1)) };
  const shortRoot = `${makeCert({ subject: 'Test Attestation Root', publicKey: rootPair.publicKey, issuerKey: rootPair.privateKey, ca: true, ...dates })}\n`;
  const from = Date.UTC(2040, 0, 1);
  const to = Date.UTC(2050, 0, 1);
  const run = (ms: number, roots: string[]) => {
    const w = make({ attestation: { formats: ['packed'], trustedRoots: roots } });
    w.t.now = ms;
    return rej(() => register(w, fake(), { fmt: 'packed-x5c' }));
  };
  const mustChain = ['attestation', 'the attestation does not chain to a trusted root'];
  const w = make({ attestation: { formats: ['packed'], trustedRoots: [shortRoot] } });
  w.t.now = from;
  assert.equal(register(w, fake(), { fmt: 'packed-x5c' }).attestationTrusted, true, 'first second of the root');
  const w2 = make({ attestation: { formats: ['packed'], trustedRoots: [shortRoot] } });
  w2.t.now = to;
  assert.equal(register(w2, fake(), { fmt: 'packed-x5c' }).attestationTrusted, true, 'last second of the root');
  assert.deepEqual(run(from - 1, [shortRoot]), mustChain);
  assert.deepEqual(run(to + 1, [shortRoot]), mustChain);
  assert.deepEqual(run(NOW, [shortRoot]), mustChain, 'a root that is not yet valid does not vouch for anything');
  const past = `${makeCert({ subject: 'Test Attestation Root', publicKey: rootPair.publicKey, issuerKey: rootPair.privateKey, ca: true, from: new Date(Date.UTC(2000, 0, 1)), to: new Date(Date.UTC(2010, 0, 1)) })}\n`;
  assert.deepEqual(run(NOW, [past]), mustChain, 'an expired root does not vouch for anything');
  const many = make({ attestation: { formats: ['packed'], trustedRoots: [FOREIGN_PEM, past, ROOT_PEM] } });
  assert.equal(register(many, fake(), { fmt: 'packed-x5c' }).attestationTrusted, true, 'any one root is enough');
  const broken = make({ attestation: { formats: ['packed'], trustedRoots: ['not a certificate'] } });
  assert.throws(() => register(broken, fake(), { fmt: 'packed-x5c' }), (e: Error) => e instanceof RangeError && e.message === 'a trusted root is not a certificate');
});

test('attestation chains: every link must be signed by the next, up to five certificates', () => {
  const k1 = ecKey();
  const k2 = ecKey();
  const k3 = ecKey();
  const other = ecKey();
  const pem = (subject: string, pub: KeyObject, issuer: string, issuerKey: KeyObject, ca = true) => new X509Certificate(`${makeCert({ subject, publicKey: pub, issuer, issuerKey, ca })}\n`).raw;
  const c1 = pem('CA One', k1.publicKey, 'Test Attestation Root', rootPair.privateKey);
  const c2 = pem('CA Two', k2.publicKey, 'CA One', k1.privateKey);
  const c3 = pem('CA Three', k3.publicKey, 'CA Two', k2.privateKey);
  const leaf = (issuer: string, key: KeyObject) => new X509Certificate(`${makeCert({ subject: 'Leaf', issuer, publicKey: leafPair.publicKey, issuerKey: key })}\n`).raw;
  const root = new X509Certificate(ROOT_PEM).raw;
  const policy = { formats: ['packed'] as const, trustedRoots: [ROOT_PEM] };
  const run = (chain: Buffer[]) => rej(() => register(make({ attestation: policy }), fake(), { fmt: 'packed-x5c', chain }));
  const ok = (chain: Buffer[]) => register(make({ attestation: policy }), fake(), { fmt: 'packed-x5c', chain }).attestationTrusted;
  const mustChain = ['attestation', 'the attestation does not chain to a trusted root'];
  assert.equal(ok([leaf('CA Three', k3.privateKey), c3, c2, c1]), true, 'four certificates, the last signed by the root');
  assert.equal(ok([leaf('CA Three', k3.privateKey), c3, c2, c1, root]), true, 'five, ending in the root itself');
  assert.deepEqual(run([leaf('CA Three', k3.privateKey), c3, c2, c1, root, root]), ['attestation', 'the certificate chain is malformed']);
  assert.deepEqual(run([leaf('CA Three', other.privateKey), c3, c2, c1]), mustChain, 'the leaf is not signed by the certificate after it');
  assert.deepEqual(run([leaf('CA Three', k3.privateKey), c2, c1]), mustChain, 'a certificate missing from the middle');
  assert.deepEqual(run([leaf('CA Three', k3.privateKey), c3, c1]), mustChain, 'the middle link is not signed by its successor');
  assert.equal(ok([leaf('CA One', k1.privateKey), c1]), true, 'two links, the second signed by the root');});

test('fido-u2f attestation: one certificate, an ES256 credential, and a signature over the registration message', () => {
  const w = make({ attestation: { formats: ['fido-u2f'] } });
  const u2f = (tweak: (ao: AoMap, r: { response: { clientDataJSON: string } }) => void, f: Fake = fake()) => rej(() => reg(w, f, { fmt: 'u2f' }, (ao, r) => { tweak(ao, r); }));
  const stmt = (ao: AoMap) => ao.get('attStmt') as Map<string, Cbor>;
  const leaf = new X509Certificate(LEAF_PEM).raw;
  const one = ['attestation', 'a fido-u2f attestation has exactly one certificate'];
  assert.deepEqual(u2f((ao) => { stmt(ao).set('x5c', [leaf, leaf]); }), one);
  assert.deepEqual(u2f((ao) => { stmt(ao).set('x5c', []); }), one);
  assert.deepEqual(u2f((ao) => { stmt(ao).set('x5c', leaf); }), one);
  assert.deepEqual(u2f((ao) => { stmt(ao).delete('x5c'); }), one);
  assert.deepEqual(u2f((ao) => { stmt(ao).delete('sig'); }), ['attestation', 'the attestation has no signature']);
  assert.deepEqual(u2f(() => undefined, fake(-8)), ['attestation', 'fido-u2f needs an ES256 credential']);
  assert.deepEqual(u2f(() => undefined, fake(-257)), ['attestation', 'fido-u2f needs an ES256 credential']);
  assert.deepEqual(u2f((ao) => { const s = stmt(ao).get('sig') as Buffer; s[s.length - 1]! ^= 1; }), ['attestation', 'the attestation signature is wrong']);
  assert.deepEqual(u2f((ao) => { stmt(ao).set('sig', cryptoSign('sha256', Buffer.from('some other message'), LEAF_KEY)); }), ['attestation', 'the attestation signature is wrong'], 'a signature by the right certificate over the wrong message (another key, say)');
  assert.deepEqual(u2f((ao) => { stmt(ao).set('x5c', [bytes(10)]); }), ['attestation', 'a certificate in the chain cannot be read']);
  const f = fake();
  assert.equal(reg(w, f, { fmt: 'u2f' }).fmt, 'fido-u2f');
});

test('an attestation format the library does not implement is refused as unsupported, even if the policy lists it', () => {
  const w = make({ attestation: { formats: ['tpm' as never] } });
  const sup = ['attestation', 'the tpm attestation format is not supported'];
  assert.deepEqual(rej(() => reg(w, fake(), {}, (ao) => { ao.set('fmt', 'tpm'); ao.set('attStmt', new Map<string, Cbor>([['sig', bytes(8)]])); })), sup);
  assert.deepEqual(rej(() => reg(w, fake(), {}, (ao) => { ao.set('fmt', 'tpm'); ao.set('attStmt', new Map<string, Cbor>([['x5c', [bytes(8)]]])); })), ['attestation', 'the attestation has no signature']);
});

// ---- sign-in

const signedIn = () => {
  const w = make();
  const f = fake();
  register(w, f);
  return { w, f };
};
const manualGet = (f: Fake, options: Record<string, unknown>, ad: Buffer, extra: { userHandle?: string } = {}) => {
  const cd = clientData('webauthn.get', String(options['challenge']));
  return { id: f.id.toString('base64url'), response: { clientDataJSON: cd.toString('base64url'), authenticatorData: ad.toString('base64url'), signature: sign(f, Buffer.concat([ad, sha(cd)])).toString('base64url'), ...extra } };
};

test('sign-in options: user verification follows the policy, and credentials are listed with their type', () => {
  const { w, f } = signedIn();
  const o = w.wa.beginAuthentication('user-1').options;
  assert.equal(o['userVerification'], 'preferred');
  assert.equal(o['rpId'], RP_ID);
  assert.equal(o['timeout'], 300_000);
  assert.deepEqual(o['allowCredentials'], [{ type: 'public-key', id: f.id.toString('base64url'), transports: ['internal'] }]);
  assert.equal(make({ userVerification: 'required' }).wa.beginAuthentication().options['userVerification'], 'required');
  assert.equal(make({ userVerification: 'discouraged' }).wa.beginAuthentication().options['userVerification'], 'discouraged');
});

test('sign-in refuses with a reason: unknown credential, someone else\'s, bad signature, backup flag change', () => {
  const { w, f } = signedIn();
  const a1 = w.wa.beginAuthentication('user-1');
  assert.deepEqual(rej(() => w.wa.finishAuthentication(a1.ceremony, { ...get(f, a1.options), id: 'AAAA' })), ['credential', 'that credential is not registered']);
  const a2 = w.wa.beginAuthentication('user-2');
  assert.deepEqual(rej(() => w.wa.finishAuthentication(a2.ceremony, get(f, a2.options))), ['credential', 'that credential belongs to someone else']);
  const a3 = w.wa.beginAuthentication('user-1');
  assert.deepEqual(rej(() => w.wa.finishAuthentication(a3.ceremony, get(f, a3.options, { signWith: fake() }))), ['signature', 'the signature is not valid for this credential']);
  const a4 = w.wa.beginAuthentication('user-1');
  assert.deepEqual(rej(() => w.wa.finishAuthentication(a4.ceremony, get(f, a4.options, { flags: FLAG.UP | FLAG.UV | FLAG.BE }))), ['flags', 'the backup eligibility of the credential changed'], 'registered as not eligible, now claims to be');
  const a5 = w.wa.beginAuthentication('user-1');
  assert.deepEqual(rej(() => w.wa.finishAuthentication(a5.ceremony, get(f, a5.options, { flags: FLAG.UP | FLAG.BS }))), ['flags', 'a credential cannot be backed up if it is not backup eligible']);
});

test('sign-in: an assertion whose flags, rp id or ceremony are wrong carries the reason', () => {
  const { w, f } = signedIn();
  const t = (o: GetOpts) => { const a = w.wa.beginAuthentication('user-1'); return rej(() => w.wa.finishAuthentication(a.ceremony, get(f, a.options, o))); };
  assert.deepEqual(t({ rpId: 'evil.example' }), ['rp_id', 'the relying party id hash is not ours']);
  assert.deepEqual(t({ flags: FLAG.UV }), ['presence', 'the user was not present']);
  assert.deepEqual(t({ type: 'webauthn.create' }), ['client_data', 'the ceremony type is not webauthn.get']);
  assert.deepEqual(t({ origin: 'https://evil.example' }), ['origin', 'the origin is not one this service accepts']);
  assert.deepEqual(t({ challenge: 'AAAA' }), ['challenge', 'the challenge is not the one issued']);
  const strict = make({ userVerification: 'required' });
  const g = fake();
  register(strict, g);
  const a = strict.wa.beginAuthentication('user-1');
  assert.deepEqual(rej(() => strict.wa.finishAuthentication(a.ceremony, get(g, a.options, { flags: FLAG.UP }))), ['verification', 'the user was not verified']);
});

test('sign-in: authenticator data that carries a new credential is not a sign-in', () => {
  const { w, f } = signedIn();
  const a = w.wa.beginAuthentication('user-1');
  const ad = authData({ flags: FLAG.UP | FLAG.UV | FLAG.AT, count: 1, attested: { id: bytes(16, 5), cose: coseEc(ecKey().publicKey) } });
  assert.deepEqual(rej(() => w.wa.finishAuthentication(a.ceremony, manualGet(f, a.options, ad))), ['authdata', 'a sign-in carries no new credential']);
});

test('sign-in: user handles. A named user may omit the handle but not contradict it; a discoverable sign-in must match it', () => {
  const { w, f } = signedIn();
  const good = Buffer.from('user-1').toString('base64url');
  const other = Buffer.from('user-2').toString('base64url');
  const named = (h: string | null | undefined) => { const a = w.wa.beginAuthentication('user-1'); return w.wa.finishAuthentication(a.ceremony, get(f, a.options, h === undefined ? {} : { userHandle: h })); };
  assert.equal(named(good).credential.userId, 'user-1');
  assert.equal(named(undefined).credential.userId, 'user-1');
  assert.equal(named(null).credential.userId, 'user-1');
  assert.equal(named('').credential.userId, 'user-1', 'an empty handle is "none given"');
  assert.deepEqual(rej(() => named(other)), ['credential', 'the user handle does not match the credential']);
  const disc = (h: string | null | undefined) => { const a = w.wa.beginAuthentication(); return w.wa.finishAuthentication(a.ceremony, get(f, a.options, h === undefined ? {} : { userHandle: h })); };
  assert.equal(disc(good).credential.userId, 'user-1');
  for (const h of [undefined, null, '', other]) assert.deepEqual(rej(() => disc(h)), ['credential', 'the user handle does not match the credential'], String(h));
});

test('sign-in counters: a counter that falls back, repeats or drops to zero is a clone signal; zero stays allowed from zero', () => {
  const { w, f } = signedIn();
  const step = (count: number, ww = w, ff = f) => { const a = ww.wa.beginAuthentication('user-1'); return ww.wa.finishAuthentication(a.ceremony, get(ff, a.options, { count })); };
  assert.equal(step(7).credential.signCount, 7);
  const cloned = ['counter', 'the sign-in counter did not go up: this authenticator may have been cloned'];
  assert.deepEqual(rej(() => step(7)), cloned, 'the same value again');
  assert.deepEqual(rej(() => step(6)), cloned, 'one lower');
  assert.deepEqual(rej(() => step(0)), cloned, 'back to zero after it had counted');
  assert.equal(w.wa.credentials.get(f.id.toString('base64url'))!.signCount, 7, 'a refused sign-in leaves the stored counter alone');
  assert.equal(step(8).credential.signCount, 8);
  const warn = make({ onCounterRegression: 'warn' });
  const g = fake();
  register(warn, g);
  step(5, warn, g);
  const r = step(0, warn, g);
  assert.deepEqual([r.counterWarning, r.credential.signCount], [true, 5], 'warn mode lets zero through, says so, and keeps the high mark');
  assert.equal(step(6, warn, g).counterWarning, false);
  const fresh = make();
  const h = fake();
  register(fresh, h);
  assert.equal(step(1, fresh, h).counterWarning, false, 'zero stored, one seen');
});

test('sign-in: a counter that starts above zero at registration must still rise', () => {
  const w = make();
  const f = fake();
  f.count = 10;
  register(w, f);
  const t = (count: number) => { const a = w.wa.beginAuthentication('user-1'); return rej(() => w.wa.finishAuthentication(a.ceremony, get(f, a.options, { count }))); };
  assert.equal(w.wa.credentials.get(f.id.toString('base64url'))!.signCount, 10);
  assert.equal(t(10)[0], 'counter');
  assert.equal(t(0)[0], 'counter');
  const a = w.wa.beginAuthentication('user-1');
  assert.equal(w.wa.finishAuthentication(a.ceremony, get(f, a.options, { count: 11 })).credential.signCount, 11);});

test('credential management: reasons, and the name limit is 80 characters', () => {
  const w = make();
  const a = fake();
  const b = fake();
  const ca = register(w, a);
  w.t.now += 10;
  register(w, b);
  assert.deepEqual(rej(() => w.wa.rename('user-1', 'AAAA', 'x')), ['credential', 'no such credential']);
  assert.deepEqual(rej(() => w.wa.rename('user-2', ca.id, 'x')), ['credential', 'no such credential']);
  assert.deepEqual(rej(() => w.wa.rename('user-1', ca.id, '')), ['name', 'a name is 1 to 80 characters']);
  assert.deepEqual(rej(() => w.wa.rename('user-1', ca.id, 'n'.repeat(81))), ['name', 'a name is 1 to 80 characters']);
  w.wa.rename('user-1', ca.id, 'n'.repeat(80));
  assert.equal(ca.name, 'n'.repeat(80));
  assert.deepEqual(rej(() => w.wa.remove('user-1', 'AAAA')), ['credential', 'no such credential']);
  assert.deepEqual(rej(() => w.wa.remove('user-2', ca.id)), ['credential', 'no such credential']);
  w.wa.remove('user-1', ca.id);
  assert.deepEqual(rej(() => w.wa.remove('user-1', b.id.toString('base64url'))), ['last', 'that is the last way to sign in']);
  assert.equal(w.wa.credentials.get(b.id.toString('base64url'))!.id, b.id.toString('base64url'), 'the last one is still there');
});
