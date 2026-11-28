import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, randomBytes, sign as nodeSign, type KeyObject } from 'node:crypto';
import { bitString, boolean, explicit, integer, octetString, oid, oidOf, sequence, set, time, toPem, utf8String } from '../asn1-der/index.ts';
import { inflateRawSync, deflateRawSync } from 'node:zlib';
import { Sp, SamlError, MemoryRequestStore, MemoryReplayCache, parseTime, formatTime, inflateRedirect, verifyRedirectSignature, spMetadata, parseIdpMetadata, NS, BINDING, NAMEID, type SpConfig } from './index.ts';
import { sign, readXml, verifyDocument, childNamed, NS_DSIG } from '../xml-dsig/index.ts';
import { X509Certificate } from 'node:crypto';
import type { RequestStore, PendingRequest, ReplayCache } from './index.ts';

/** A throwaway certificate made at run time: DER from the asn1-der writers, signed with node:crypto (ECDSA P-256 / SHA-256). */
const certName = (cn: string) => sequence(set(sequence(oid(oidOf('CN')), utf8String(cn))));
function makeCert(o: { subject: string; publicKey: KeyObject; issuer?: string; issuerKey: KeyObject; ca?: boolean }): string {
  const algId = sequence(oid(oidOf('ecdsa-with-SHA256')));
  const exts = o.ca ? [explicit(3, sequence(sequence(oid(oidOf('basicConstraints')), boolean(true), octetString(sequence(boolean(true))))))] : [];
  const tbs = sequence(
    explicit(0, integer(2)), integer(BigInt(`0x${randomBytes(12).toString('hex')}`)), algId, certName(o.issuer ?? o.subject),
    sequence(time(new Date(Date.UTC(2020, 0, 1))), time(new Date(Date.UTC(2120, 0, 1)))),
    certName(o.subject), Buffer.from(o.publicKey.export({ type: 'spki', format: 'der' })), ...exts,
  );
  return toPem('CERTIFICATE', sequence(tbs, algId, bitString(nodeSign('sha256', tbs, o.issuerKey)))).trim();
}
// A fresh key pair and a self-signed certificate for it, made for each run.
const KEY_PAIR = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY = KEY_PAIR.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const CERT = makeCert({ subject: 'example.org', publicKey: KEY_PAIR.publicKey, issuerKey: KEY_PAIR.privateKey });
const SP = 'https://sp.example/metadata';
const ACS = 'https://sp.example/saml/acs';
const IDP = 'https://idp.example/entity';
const SSO = 'https://idp.example/sso';
const T = Date.UTC(2026, 11, 15, 12, 0, 0);
const iso = (ms: number) => formatTime(ms);
let clock = T;
let ctr = 0;
const random = (n: number) => Uint8Array.from({ length: n }, (_, i) => (ctr * 13 + i * 5 + 1) & 0xff);

const cfg = (o: Partial<SpConfig> = {}): SpConfig => ({ entityId: SP, acsUrl: ACS, idp: { entityId: IDP, ssoUrl: SSO, certificates: [CERT] }, now: () => clock, random: (n) => (ctr++, random(n)), ...o });
const mk = (o: Partial<SpConfig> = {}) => new Sp(cfg(o));
const fail = (f: () => unknown, code: string, re?: RegExp) => assert.throws(f, (e: unknown) => e instanceof SamlError && e.code === code && (!re || re.test(e.message)), `${code} ${re ?? ''}`);
const b64 = (s: string) => Buffer.from(s).toString('base64');

interface A {
  id?: string; issuer?: string; nameId?: string; recipient?: string; irt?: string | undefined; subjNoa?: number; condNb?: number | undefined; condNoa?: number; audience?: string | null; authnInstant?: number;
  attrs?: Record<string, string[]>; extraCond?: string; sessionIndex?: string; sessionNoa?: number; version?: string; confNb?: number; method?: string;
}
function assertion(a: A = {}): string {
  const irt = 'irt' in a ? a.irt : undefined;
  const attrs = Object.entries(a.attrs ?? {}).map(([n, vs]) => `<saml:Attribute Name="${n}">${vs.map((v) => `<saml:AttributeValue>${v}</saml:AttributeValue>`).join('')}</saml:Attribute>`).join('');
  return (
    `<saml:Assertion xmlns:saml="${NS.saml}" ID="${a.id ?? '_as1'}" Version="${a.version ?? '2.0'}" IssueInstant="${iso(T - 5000)}"><saml:Issuer>${a.issuer ?? IDP}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="${NAMEID.email}">${a.nameId ?? 'alice@example.com'}</saml:NameID><saml:SubjectConfirmation Method="${a.method ?? 'urn:oasis:names:tc:SAML:2.0:cm:bearer'}"><saml:SubjectConfirmationData Recipient="${a.recipient ?? ACS}" NotOnOrAfter="${iso(a.subjNoa ?? T + 300_000)}"${a.confNb ? ` NotBefore="${iso(a.confNb)}"` : ''}${irt ? ` InResponseTo="${irt}"` : ''}/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions${a.condNb === undefined ? '' : ` NotBefore="${iso(a.condNb)}"`} NotOnOrAfter="${iso(a.condNoa ?? T + 300_000)}">${a.audience === null ? '' : `<saml:AudienceRestriction><saml:Audience>${a.audience ?? SP}</saml:Audience></saml:AudienceRestriction>`}${a.extraCond ?? ''}</saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${iso(a.authnInstant ?? T - 10_000)}" SessionIndex="${a.sessionIndex ?? '_sess1'}"${a.sessionNoa ? ` SessionNotOnOrAfter="${iso(a.sessionNoa)}"` : ''}><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `${attrs ? `<saml:AttributeStatement>${attrs}</saml:AttributeStatement>` : ''}</saml:Assertion>`
  );
}
const signIssuer = { ns: NS.saml, local: 'Issuer' };
const signedAssertion = (a: A = {}, key: string | import('node:crypto').KeyObject = KEY) => sign(assertion(a), { privateKey: key, id: a.id ?? '_as1', after: signIssuer });
interface R { status?: string; dest?: string | null; irt?: string; inner: string; issuer?: string }
function response(r: R): string {
  return (
    `<samlp:Response xmlns:samlp="${NS.samlp}" xmlns:saml="${NS.saml}" ID="_r1" Version="2.0" IssueInstant="${iso(T - 1000)}"${r.dest === null ? '' : ` Destination="${r.dest ?? ACS}"`}${r.irt ? ` InResponseTo="${r.irt}"` : ''}>` +
    `<saml:Issuer>${r.issuer ?? IDP}</saml:Issuer><samlp:Status><samlp:StatusCode Value="${r.status ?? 'urn:oasis:names:tc:SAML:2.0:status:Success'}"/></samlp:Status>${r.inner}</samlp:Response>`
  );
}
const signResp = (xml: string, key: string | import('node:crypto').KeyObject = KEY) => sign(xml, { privateKey: key, id: '_r1', after: signIssuer });

function flow(opts: { a?: A; resp?: Partial<R>; sp?: Partial<SpConfig>; signA?: boolean; signR?: boolean; key?: import('node:crypto').KeyObject } = {}) {
  const sp = mk(opts.sp);
  const req = sp.authnRequest({ relayState: 'rs1' });
  const a = { irt: req.id, ...opts.a };
  const inner = opts.signA === false ? assertion(a) : signedAssertion(a, opts.key ?? KEY);
  let xml = response({ irt: req.id, inner, ...opts.resp });
  if (opts.signR) xml = signResp(xml, opts.key ?? KEY);
  return { sp, req, xml, wire: b64(xml) };
}

test('happy path: signed assertion, facts come back, relay state is restored', () => {
  clock = T;
  const f = flow({ a: { attrs: { mail: ['alice@example.com'], groups: ['a', 'b'] } } });
  const r = f.sp.consume(f.wire);
  assert.equal(r.nameId, 'alice@example.com');
  assert.equal(r.nameIdFormat, NAMEID.email);
  assert.equal(r.sessionIndex, '_sess1');
  assert.deepEqual(r.attributes.groups, ['a', 'b']);
  assert.deepEqual(r.attributes.mail, ['alice@example.com']);
  assert.equal(r.authnContext, 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport');
  assert.equal(r.relayState, 'rs1');
  assert.equal(r.inResponseTo, f.req.id);
  assert.deepEqual(r.signed, ['assertion']);
  assert.equal(r.authnInstant, T - 10_000);
});

test('a signed Response alone is enough; both signed is reported as such', () => {
  clock = T;
  const a = flow({ signA: false, signR: true });
  assert.deepEqual(a.sp.consume(a.wire).signed, ['response']);
  const b = flow({ signA: true, signR: true });
  assert.deepEqual(b.sp.consume(b.wire).signed, ['response', 'assertion']);
});

test('an unsigned message, or one signed by another key, is refused', () => {
  clock = T;
  const un = flow({ signA: false });
  fail(() => un.sp.consume(un.wire), 'signature', /neither/);
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const forged = flow({ key: other.privateKey });
  fail(() => forged.sp.consume(forged.wire), 'signature', /not valid for any trusted key/);
});

test('content changed after signing is refused', () => {
  clock = T;
  const f = flow();
  const tampered = Buffer.from(f.wire, 'base64').toString().replace('alice@example.com', 'root@example.com');
  fail(() => f.sp.consume(b64(tampered)), 'signature', /digest does not match/);
});

test('signature wrapping: an extra unsigned assertion, or a moved one, is refused', () => {
  clock = T;
  const f = flow();
  const xml = Buffer.from(f.wire, 'base64').toString();
  const evil = assertion({ id: '_evil', nameId: 'admin@example.com', irt: f.req.id });
  fail(() => f.sp.consume(b64(xml.replace('</samlp:Response>', `${evil}</samlp:Response>`))), 'assertion', /exactly one/);
  fail(() => f.sp.consume(b64(xml.replace('<samlp:Status>', `<samlp:Extensions>${/<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)![0]}</samlp:Extensions><samlp:Status>`).replace(/(<\/samlp:Status>)<saml:Assertion[\s\S]*<\/saml:Assertion>/, `$1${evil}`))), 'signature', /./);
  // a signature lifted from the real assertion onto a forged one
  const sig = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(xml)![0];
  const forged = assertion({ id: '_evil', nameId: 'admin@example.com', irt: f.req.id }).replace('</saml:Issuer>', `</saml:Issuer>${sig}`);
  fail(() => f.sp.consume(b64(response({ irt: f.req.id, inner: forged }))), 'signature', /does not point at the element|not in the document/);
});

test('a comment inside a signed NameID cannot change who the user is', () => {
  clock = T;
  const f = flow({ a: { nameId: 'alice@example.com<!-- x -->.evil' } });
  assert.equal(f.sp.consume(f.wire).nameId, 'alice@example.com.evil', 'the whole text, as signed, not a prefix');
});

test('time rules: expiry, not-yet-valid, and the stated skew', () => {
  clock = T;
  const old = flow({ a: { condNoa: T - 200_000, subjNoa: T + 300_000 } });
  fail(() => old.sp.consume(old.wire), 'time', /expired/);
  const early = flow({ a: { condNb: T + 200_000 } });
  fail(() => early.sp.consume(early.wire), 'time', /not valid yet/);
  const within = flow({ a: { condNoa: T - 60_000 } });
  assert.equal(within.sp.consume(within.wire).nameId, 'alice@example.com', 'inside the 120 s skew');
  const strict = flow({ a: { condNoa: T - 60_000 }, sp: { skewSeconds: 0 } });
  fail(() => strict.sp.consume(strict.wire), 'time', /expired/);
  const subj = flow({ a: { subjNoa: T - 200_000 } });
  fail(() => subj.sp.consume(subj.wire), 'confirmation', /expired/);
  const future = flow({ a: { authnInstant: T + 600_000 } });
  fail(() => future.sp.consume(future.wire), 'time', /future/);
  const ended = flow({ a: { sessionNoa: T - 300_000 } });
  fail(() => ended.sp.consume(ended.wire), 'time', /session has already ended/);
});

test('audience, conditions, recipient, destination, issuer, version', () => {
  clock = T;
  const wrongAud = flow({ a: { audience: 'https://other.example/' } });
  fail(() => wrongAud.sp.consume(wrongAud.wire), 'audience');
  const noAud = flow({ a: { audience: null } });
  fail(() => noAud.sp.consume(noAud.wire), 'audience', /no AudienceRestriction/);
  const unk = flow({ a: { extraCond: '<saml:ProxyRestriction Count="0"/>' } });
  fail(() => unk.sp.consume(unk.wire), 'conditions', /unknown condition/);
  const recip = flow({ a: { recipient: 'https://evil.example/acs' } });
  fail(() => recip.sp.consume(recip.wire), 'confirmation', /Recipient/);
  const dest = flow({ signA: false, signR: true, resp: { dest: 'https://evil.example/acs' } });
  fail(() => dest.sp.consume(dest.wire), 'destination');
  const iss = flow({ a: { issuer: 'https://evil.example/' } });
  fail(() => iss.sp.consume(iss.wire), 'issuer');
  const ver = flow({ a: { version: '1.1' } });
  fail(() => ver.sp.consume(ver.wire), 'assertion', /SAML 2.0/);
  const meth = flow({ a: { method: 'urn:oasis:names:tc:SAML:2.0:cm:holder-of-key' } });
  fail(() => meth.sp.consume(meth.wire), 'confirmation', /no bearer/);
  const nb = flow({ a: { confNb: T - 1000 } });
  fail(() => nb.sp.consume(nb.wire), 'confirmation', /NotBefore/);
});

test('InResponseTo: unknown, reused, expired, and IdP-initiated only when allowed', () => {
  clock = T;
  const f = flow();
  assert.ok(f.sp.consume(f.wire));
  fail(() => f.sp.consume(f.wire), 'in-response-to', /unknown, expired or already used/);
  const other = mk();
  fail(() => other.consume(f.wire), 'in-response-to');
  const late = flow({ a: { subjNoa: T + 2_000_000, condNoa: T + 2_000_000 } });
  clock = T + 700_000;
  fail(() => late.sp.consume(late.wire), 'in-response-to', /expired|unknown/);
  clock = T;
  const unsolicited = new Sp(cfg());
  const wire = b64(response({ inner: signedAssertion({ id: '_u1' }) }));
  fail(() => unsolicited.consume(wire), 'in-response-to', /IdP-initiated login is off/);
  const open = new Sp(cfg({ allowIdpInitiated: true }));
  assert.equal(open.consume(wire).inResponseTo, undefined);
});

test('replay: the same assertion is refused, and a failed check does not use up its ID', () => {
  clock = T;
  const replay = new MemoryReplayCache();
  const sp = new Sp(cfg({ allowIdpInitiated: true, replay }));
  const wire = b64(response({ inner: signedAssertion({ id: '_once' }) }));
  assert.ok(sp.consume(wire));
  fail(() => sp.consume(wire), 'replay');
  clock = T + 1_000_000;
  const old = b64(response({ inner: signedAssertion({ id: '_x', condNoa: T + 100_000, subjNoa: T + 100_000 }) }));
  fail(() => sp.consume(old), 'confirmation');
  assert.equal(replay.size, 1, 'the expired assertion was not remembered');
  clock = T;
});

test('status failure, encrypted assertions, DOCTYPE, junk and oversize input', () => {
  clock = T;
  const st = flow({ resp: { status: 'urn:oasis:names:tc:SAML:2.0:status:Responder' }, signA: true });
  fail(() => st.sp.consume(st.wire), 'status', /Responder/);
  const enc = flow();
  const xml = Buffer.from(enc.wire, 'base64').toString().replace('</samlp:Response>', '<saml:EncryptedAssertion/></samlp:Response>');
  fail(() => enc.sp.consume(b64(xml)), 'unsupported', /encrypted/);
  fail(() => mk().consume(b64('<!DOCTYPE x [<!ENTITY a "b">]><samlp:Response xmlns:samlp="x"/>')), 'xml', /document type/);
  fail(() => mk().consume('not base64!!'), 'format');
  fail(() => mk().consume(''), 'format');
  fail(() => mk({ maxResponseBytes: 100 }).consume(b64('<a>' + 'x'.repeat(200) + '</a>')), 'format', /too large/);
  fail(() => mk().consume(b64('<a/>')), 'format', /not a samlp:Response/);
  fail(() => mk().consume(b64(`<samlp:Response xmlns:samlp="${NS.samlp}"/>`)), 'assertion', /exactly one/);
});

test('authentication age and ForceAuthn', () => {
  clock = T;
  const old = flow({ a: { authnInstant: T - 3_600_000 }, sp: { maxAuthAgeSeconds: 600 } });
  fail(() => old.sp.consume(old.wire), 'time', /too long ago/);
  const fresh = flow({ a: { authnInstant: T - 100_000 }, sp: { maxAuthAgeSeconds: 600 } });
  assert.ok(fresh.sp.consume(fresh.wire));
  const sp = mk();
  const req = sp.authnRequest({ forceAuthn: true });
  assert.match(req.xml, /ForceAuthn="true"/);
  clock = T + 30_000;
  const stale = b64(response({ irt: req.id, inner: signedAssertion({ irt: req.id, authnInstant: T - 600_000, condNoa: T + 300_000 }) }));
  fail(() => sp.consume(stale), 'time', /ForceAuthn/);
  clock = T;
});

test('redirect-binding request: deflated, signed over the exact query, verifiable, tamper-evident', () => {
  clock = T;
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sp = mk({ signingKey: rsa.privateKey });
  const r = sp.authnRequest({ relayState: 'a b&c' });
  const u = new URL(r.redirectUrl!);
  assert.equal(u.origin + u.pathname, SSO);
  const query = r.redirectUrl!.slice(r.redirectUrl!.indexOf('?') + 1);
  assert.match(query, /^SAMLRequest=[^&]+&RelayState=a%20b%26c&SigAlg=[^&]+&Signature=[^&]+$/);
  assert.equal(inflateRedirect(decodeURIComponent(/SAMLRequest=([^&]+)/.exec(query)![1]!)), r.xml);
  assert.equal(verifyRedirectSignature(query, { key: rsa.publicKey }), true);
  assert.equal(verifyRedirectSignature(query.replace('a%20b', 'a%20c'), { key: rsa.publicKey }), false);
  assert.equal(verifyRedirectSignature(query, { key: generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey }), false);
  assert.equal(verifyRedirectSignature(query.replace(/SigAlg=[^&]+/, 'SigAlg=http%3A%2F%2Fevil'), { key: rsa.publicKey }), false);
  assert.match(r.xml, /AssertionConsumerServiceURL="https:\/\/sp.example\/saml\/acs"/);
  const unsigned = mk().authnRequest();
  assert.ok(!/Signature=/.test(unsigned.redirectUrl!));
});

test('post-binding request carries an enveloped signature after Issuer', () => {
  clock = T;
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const sp = mk({ signingKey: ec.privateKey });
  const r = sp.authnRequest({ binding: 'post', relayState: 'x' });
  assert.equal(r.post!.action, SSO);
  assert.equal(r.post!.fields.RelayState, 'x');
  const xml = Buffer.from(r.post!.fields.SAMLRequest!, 'base64').toString();
  assert.match(xml, /<\/saml:Issuer><ds:Signature/);
  assert.doesNotThrow(() => verifyDocument(xml, { keys: [ec.publicKey], after: signIssuer }));
});

test('inflate refuses a bomb and bad data', () => {
  const bomb = deflateRawSync(Buffer.alloc(50_000_000, 0x61)).toString('base64');
  assert.throws(() => inflateRedirect(bomb), SamlError);
  assert.throws(() => inflateRedirect('AAAA'), SamlError);
  assert.equal(inflateRawSync(deflateRawSync(Buffer.from('x'))).toString(), 'x');
});

test('SP metadata has the entity, the ACS, the certificate, and reads back as XML', () => {
  const m = spMetadata({ entityId: SP, acsUrl: ACS, signingCertificate: CERT, authnRequestsSigned: true, nameIdFormats: [NAMEID.email], validUntilMs: T + 86_400_000, organization: { name: 'Ex & Co', url: 'https://ex.example' } });
  const d = readXml(m);
  assert.equal(d.root.local, 'EntityDescriptor');
  assert.match(m, /entityID="https:\/\/sp.example\/metadata"/);
  assert.match(m, /AuthnRequestsSigned="true" WantAssertionsSigned="true"/);
  assert.match(m, new RegExp(`Binding="${BINDING.post}" Location="${ACS}"`));
  assert.match(m, /Ex &amp; Co/);
  assert.match(m, /validUntil="2026-12-16T12:00:00Z"/);
  assert.equal(mk().metadata().includes('<md:EntityDescriptor'), true);
});

test('IdP metadata: must be signed by a pinned certificate, honours validUntil, refuses federations', () => {
  const idpMd = (extra = '') => `<md:EntityDescriptor xmlns:md="${NS.md}" xmlns:ds="${NS_DSIG}" ID="_md1" entityID="${IDP}"${extra}><md:IDPSSODescriptor protocolSupportEnumeration="${NS.samlp}"><md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${CERT.replace(/-----[A-Z ]+-----|\s/g, '')}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor><md:SingleSignOnService Binding="${BINDING.redirect}" Location="${SSO}"/><md:SingleSignOnService Binding="${BINDING.post}" Location="http://insecure.example/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
  const now = () => T;
  const signed = sign(idpMd(), { privateKey: KEY });
  const m = parseIdpMetadata(signed, { pinned: [CERT], now });
  assert.equal(m.entityId, IDP);
  assert.equal(m.signed, true);
  assert.deepEqual(m.sso, [{ binding: BINDING.redirect, location: SSO }], 'the http endpoint is dropped');
  assert.equal(createPublicKey(m.certificates[0]!).asymmetricKeyType, 'ec');
  assert.throws(() => parseIdpMetadata(idpMd(), { now }), (e: unknown) => e instanceof SamlError && /must be verified/.test(e.message));
  assert.equal(parseIdpMetadata(idpMd(), { now, allowUnsigned: true }).signed, false);
  const forged = signed.replace(IDP, 'https://evil.example/entity');
  assert.throws(() => parseIdpMetadata(forged, { pinned: [CERT], now }), (e: unknown) => e instanceof SamlError && e.code === 'signature');
  const expired = idpMd(` validUntil="${iso(T - 1000)}"`);
  assert.throws(() => parseIdpMetadata(expired, { now, allowUnsigned: true }), (e: unknown) => e instanceof SamlError && e.code === 'time');
  assert.throws(() => parseIdpMetadata(`<md:EntitiesDescriptor xmlns:md="${NS.md}"/>`, { now, allowUnsigned: true }), (e: unknown) => e instanceof SamlError && e.code === 'unsupported');
  // metadata feeds the SP
  const sp = new Sp(cfg({ idp: { entityId: m.entityId, ssoUrl: m.sso[0]!.location, certificates: m.certificates } }));
  assert.ok(sp.authnRequest().redirectUrl);
});

test('times are strict UTC', () => {
  assert.equal(parseTime('2026-12-15T12:00:00Z', 't'), T);
  assert.equal(parseTime('2026-12-15T12:00:00.250Z', 't'), T + 250);
  for (const bad of ['2025-06-01T12:00:00+02:00', '2025-06-01T12:00:00', '2025-02-30T12:00:00Z', '2025-06-01 12:00:00Z', 'yesterday', '2025-06-01T25:00:00Z']) assert.throws(() => parseTime(bad, 't'), SamlError, bad);
  assert.throws(() => parseTime(undefined, 'x'), /x is missing/);
  assert.equal(formatTime(T), '2026-12-15T12:00:00Z');
});

test('stores: requests are single-use and expire; the replay cache refuses to forget live entries', () => {
  const s = new MemoryRequestStore(2);
  s.put({ id: 'a', issuedAt: 0, expiresAt: 100, forceAuthn: false });
  assert.equal(s.take('a', 50)?.id, 'a');
  assert.equal(s.take('a', 50), undefined);
  s.put({ id: 'b', issuedAt: 0, expiresAt: 100, forceAuthn: false });
  assert.equal(s.take('b', 100), undefined, 'expired at the deadline');
  s.put({ id: 'c', issuedAt: 0, expiresAt: 10, forceAuthn: false });
  s.put({ id: 'd', issuedAt: 0, expiresAt: 1000, forceAuthn: false });
  s.put({ id: 'e', issuedAt: 20, expiresAt: 1000, forceAuthn: false });
  assert.ok(s.size <= 2);
  const c = new MemoryReplayCache(2);
  assert.equal(c.seen('1', 100, 0), false);
  assert.equal(c.seen('1', 100, 50), true);
  assert.equal(c.seen('1', 1000, 100), false, 'forgotten after its deadline');
  assert.equal(c.seen('2', 1000, 100), false);
  assert.throws(() => c.seen('3', 100, 100), SamlError);
});

test('configuration is checked: https URLs, pinned certificates', () => {
  assert.throws(() => mk({ acsUrl: 'http://sp.example/acs' }), SamlError);
  assert.throws(() => mk({ idp: { entityId: IDP, ssoUrl: SSO, certificates: [] } }), SamlError);
  assert.throws(() => mk({ idp: { entityId: IDP, ssoUrl: 'ftp://x', certificates: [CERT] } }), SamlError);
  void childNamed;
});

// ===============================================================================================================
// Hostile-input and boundary tests. Keys and certificates are made at run time; the only fixed values are public
// names and URLs.
// ===============================================================================================================

/** Build a response from an assertion that may be tweaked before it is signed, so every claim below is a signed claim. */
function make(o: { a?: A; tweakA?: (s: string) => string; tweakR?: (s: string) => string; signA?: boolean; signR?: boolean; resp?: Partial<R>; sp?: Partial<SpConfig>; request?: { forceAuthn?: boolean; relayState?: string } } = {}) {
  const sp = mk(o.sp);
  const req = sp.authnRequest(o.request ?? { relayState: 'rs1' });
  const a: A = { irt: req.id, ...o.a };
  let ax = assertion(a);
  if (o.tweakA) ax = o.tweakA(ax);
  const inner = o.signA === false ? ax : sign(ax, { privateKey: KEY, id: a.id ?? '_as1', after: signIssuer });
  let xml = response({ irt: req.id, inner, ...o.resp });
  if (o.tweakR) xml = o.tweakR(xml);
  if (o.signR) xml = signResp(xml);
  return { sp, req, xml, wire: b64(xml) };
}
const ok = (o: Parameters<typeof make>[0] = {}) => {
  clock = T;
  const f = make(o);
  return f.sp.consume(f.wire);
};
const bad = (o: Parameters<typeof make>[0], code: string, re?: RegExp) => {
  clock = T;
  const f = make(o);
  fail(() => f.sp.consume(f.wire), code, re);
};
const dropEl = (name: string) => (s: string) => s.replace(new RegExp(`<saml:${name}[ >/][\\s\\S]*?</saml:${name}>`), '');

test('SamlError carries a name, a code and a plain message', () => {
  const e = new SamlError('time', 'too late');
  assert.deepEqual([e.name, e.code, e.message], ['SamlError', 'time', 'too late']);
  assert.ok(e instanceof Error);
});

test('parseTime: what it trims, what it refuses and the exact edges of every field', () => {
  assert.equal(parseTime(' \n2026-12-15T12:00:00Z \t', 't'), T, 'surrounding whitespace is ignored');
  assert.equal(parseTime('2026-12-15T23:59:59Z', 't'), Date.UTC(2026, 11, 15, 23, 59, 59), 'hour 23');
  assert.equal(parseTime('2026-12-15T00:59:59Z', 't'), Date.UTC(2026, 11, 15, 0, 59, 59), 'minute 59');
  assert.equal(parseTime('2026-12-15T12:00:60Z', 't'), Date.UTC(2026, 11, 15, 12, 1, 0), 'a leap second is read as the next minute');
  assert.equal(parseTime('2024-02-29T00:00:00Z', 't'), Date.UTC(2024, 1, 29), 'a leap day');
  assert.equal(parseTime('2026-12-15T12:00:00.5Z', 't'), T + 500);
  assert.equal(parseTime('2026-12-15T12:00:00.123456789Z', 't'), T + 123);
  for (const s of ['2026-12-15T12:00:00Zx', 'x2026-12-15T12:00:00Z', '2026-12-15T12:00:00.Z', '2026-12-15T12:00:00.1234567890Z', '2026-12-15T12:00Z', '26-12-15T12:00:00Z', '2026-12-15t12:00:00Z', '2026-12-15T12:00:00z']) {
    fail(() => parseTime(s, 'IssueInstant'), 'time', /^IssueInstant is not a UTC time$/);
  }
  for (const s of ['2026-00-15T12:00:00Z', '2026-13-15T12:00:00Z', '2026-12-00T12:00:00Z', '2026-02-29T12:00:00Z', '2026-04-31T12:00:00Z', '2026-12-32T12:00:00Z', '2026-12-15T24:00:00Z', '2026-12-15T12:60:00Z', '2026-12-15T12:00:61Z']) {
    fail(() => parseTime(s, 'AuthnInstant'), 'time', /^AuthnInstant is not a real time$/);
  }
  fail(() => parseTime(undefined, 'NotBefore'), 'time', /^NotBefore is missing$/);
  assert.equal(formatTime(T + 999), '2026-12-15T12:00:00Z', 'milliseconds are dropped');
  assert.equal(formatTime(0), '1970-01-01T00:00:00Z');
});

test('the request store: single use, expiry at the deadline, sweep counts, and a cap that sweeps before it evicts', () => {
  const put = (s: MemoryRequestStore, id: string, issuedAt: number, expiresAt: number) => s.put({ id, issuedAt, expiresAt, forceAuthn: false });
  const s = new MemoryRequestStore(2);
  put(s, 'a', 0, 10);
  put(s, 'b', 5, 1000);
  assert.equal(s.size, 2);
  put(s, 'c', 20, 1000);
  assert.equal(s.size, 2, 'the expired one was swept; nothing live was evicted');
  assert.equal(s.take('b', 30)?.id, 'b');
  assert.equal(s.take('c', 30)?.id, 'c');
  assert.equal(s.take('a', 0), undefined, 'a was swept');
  const t = new MemoryRequestStore(2);
  put(t, 'x', 0, 1000);
  put(t, 'y', 1, 1000);
  put(t, 'z', 2, 1000);
  assert.equal(t.size, 2, 'full of live requests: the oldest goes');
  assert.equal(t.take('x', 3), undefined);
  assert.equal(t.take('y', 3)?.id, 'y');
  assert.equal(t.take('z', 3)?.id, 'z');
  const big = new MemoryRequestStore(10);
  put(big, 'old', 0, 10);
  put(big, 'new', 20, 1000);
  assert.equal(big.size, 2, 'below the cap nothing is swept on put');
  assert.equal(big.sweep(9), 0, 'nothing has expired yet');
  assert.equal(big.sweep(10), 1, 'expired exactly at the deadline');
  assert.equal(big.sweep(10), 0);
  assert.equal(big.size, 1);
  assert.equal(new MemoryRequestStore().take('none', 0), undefined);
  const def = new MemoryRequestStore();
  for (let i = 0; i < 50; i++) put(def, `k${i}`, 0, 1000);
  assert.equal(def.size, 50, 'the default cap is large');
});

test('the replay cache: sweeps only when full, counts what it sweeps, and says so when it cannot', () => {
  const c = new MemoryReplayCache(2);
  assert.equal(c.seen('a', 10, 0), false);
  assert.equal(c.seen('b', 100, 0), false);
  assert.equal(c.size, 2);
  assert.equal(c.seen('c', 200, 50), false, 'a had expired, so there was room');
  assert.equal(c.size, 2);
  assert.equal(c.seen('b', 100, 60), true, 'b is still remembered');
  assert.equal(c.seen('c', 200, 60), true);
  fail(() => c.seen('d', 300, 60), 'replay-cache-full', /^the replay cache is full$/);
  const roomy = new MemoryReplayCache(10);
  roomy.seen('old', 10, 0);
  roomy.seen('new', 500, 100);
  assert.equal(roomy.size, 2, 'below the cap nothing is swept');
  assert.equal(roomy.sweep(9), 0);
  assert.equal(roomy.sweep(10), 1, 'expired exactly at the deadline');
  assert.equal(roomy.sweep(10), 0);
  assert.equal(roomy.size, 1);
  assert.equal(roomy.seen('new', 500, 499), true);
  assert.equal(roomy.seen('new', 900, 500), false, 'remembered until the deadline, not through it');
});

test('configuration: only https (or localhost for development) and at least one readable pinned certificate', () => {
  const sp = (o: Partial<SpConfig>) => new Sp(cfg(o));
  for (const u of ['http://sp.example/acs', 'ftp://sp.example/acs', 'https:/sp.example', '//sp.example/acs', 'http://localhostx/acs', 'http://localhost.evil.example/acs', 'http://evil.example/?u=https://x', 'http://evil.example/http://localhost:1/', ' https://sp.example/acs', 'HTTPS://sp.example/acs']) {
    fail(() => sp({ acsUrl: u }), 'config', new RegExp(`^${u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} must be an https URL$`));
    fail(() => sp({ idp: { entityId: IDP, ssoUrl: u, certificates: [CERT] } }), 'config', /must be an https URL/);
  }
  for (const u of ['https://sp.example/acs', 'http://localhost:3000/acs', 'http://localhost/acs']) assert.doesNotThrow(() => sp({ acsUrl: u }), u);
  fail(() => sp({ idp: { entityId: IDP, ssoUrl: SSO, certificates: [] } }), 'config', /^the IdP needs at least one pinned certificate$/);
  assert.throws(() => sp({ idp: { entityId: IDP, ssoUrl: SSO, certificates: ['not a certificate'] } }));
});

test('the AuthnRequest: ID, expiry, relay state, ForceAuthn, URL separator, signing key forms', () => {
  clock = T;
  const seen: PendingRequest[] = [];
  const spy: RequestStore = { put: (r) => void seen.push(r), take: () => undefined };
  const sp = mk({ requests: spy, nameIdFormat: NAMEID.persistent, requestTtlSeconds: 30 });
  const plain = sp.authnRequest();
  assert.match(plain.id, /^_[0-9a-f]{40}$/);
  assert.equal(plain.redirectUrl!.startsWith(`${SSO}?SAMLRequest=`), true);
  assert.ok(!plain.redirectUrl!.includes('RelayState'), 'no relay state, no RelayState parameter');
  assert.ok(!/ForceAuthn/.test(plain.xml));
  assert.match(plain.xml, new RegExp(`<samlp:NameIDPolicy Format="${NAMEID.persistent}" AllowCreate="true"/>`));
  assert.match(plain.xml, new RegExp(`IssueInstant="2026-12-15T12:00:00Z" Destination="${SSO}" ProtocolBinding="${BINDING.post}" AssertionConsumerServiceURL="${ACS}">`));
  assert.match(plain.xml, new RegExp(`<saml:Issuer>${SP}</saml:Issuer>`));
  assert.deepEqual(seen[0], { id: plain.id, issuedAt: T, expiresAt: T + 30_000, forceAuthn: false });
  assert.ok(!Object.hasOwn(seen[0]!, 'relayState'), 'no relay state, no key');
  const forced = sp.authnRequest({ forceAuthn: true, relayState: 'r&s' });
  assert.match(forced.xml, /AssertionConsumerServiceURL="[^"]*" ForceAuthn="true">/);
  assert.deepEqual(seen[1], { id: forced.id, issuedAt: T, expiresAt: T + 30_000, forceAuthn: true, relayState: 'r&s' });
  assert.notEqual(plain.id, forced.id);
  assert.equal(mk({ requests: spy }).authnRequest() && seen[2]!.expiresAt, T + 600_000, 'ten minutes by default');
  assert.match(mk().authnRequest().xml, new RegExp(`Format="${NAMEID.unspecified}"`));
  // a query already in the SSO URL
  const q = mk({ idp: { entityId: IDP, ssoUrl: `${SSO}?tenant=1`, certificates: [CERT] } }).authnRequest({ relayState: 'x' });
  assert.match(q.redirectUrl!, new RegExp(`^${SSO.replace(/\./g, '\\.')}\\?tenant=1&SAMLRequest=[^&]+&RelayState=x$`));
  // post binding: only the fields that exist
  const post = mk({ idp: { entityId: IDP, ssoUrl: SSO, ssoBinding: 'post', certificates: [CERT] } }).authnRequest();
  assert.deepEqual(Object.keys(post.post!.fields), ['SAMLRequest']);
  assert.equal(post.redirectUrl, undefined);
  assert.equal(post.xml, Buffer.from(post.post!.fields.SAMLRequest!, 'base64').toString(), 'unsigned: the XML as built');
  assert.ok(!/Signature/.test(post.xml));
  const viaRedirect = mk({ idp: { entityId: IDP, ssoUrl: SSO, ssoBinding: 'post', certificates: [CERT] } }).authnRequest({ binding: 'redirect' });
  assert.ok(viaRedirect.redirectUrl, 'the call may override the IdP default');
  assert.deepEqual(Object.keys(mk().authnRequest({ binding: 'post', relayState: 'z' }).post!.fields), ['SAMLRequest', 'RelayState']);
  // URLs with markup characters are escaped
  const odd = new Sp(cfg({ acsUrl: 'https://sp.example/acs?a=1&b=<2>' })).authnRequest();
  assert.match(odd.xml, /AssertionConsumerServiceURL="https:\/\/sp\.example\/acs\?a=1&amp;b=&lt;2&gt;"/);
});

test('signed requests: a PEM string or a KeyObject, EC or RSA, with the certificate carried in the POST form', () => {
  clock = T;
  const queryOf = (r: { redirectUrl?: string }) => r.redirectUrl!.slice(r.redirectUrl!.indexOf('?') + 1);
  const alg = (query: string) => decodeURIComponent(/SigAlg=([^&]+)/.exec(query)![1]!);
  // EC key as a PEM string (what KEY is): ECDSA over P-256, IEEE P1363 signature.
  const ecQuery = queryOf(mk({ signingKey: KEY }).authnRequest({ relayState: 'rs' }));
  assert.equal(alg(ecQuery), 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256');
  assert.equal(Buffer.from(decodeURIComponent(/Signature=([^&]+)/.exec(ecQuery)![1]!), 'base64').length, 64);
  assert.equal(verifyRedirectSignature(ecQuery, { key: KEY_PAIR.publicKey }), true);
  assert.equal(verifyRedirectSignature(ecQuery, { certificate: CERT }), true, 'a certificate works as the trusted key');
  assert.equal(verifyRedirectSignature(ecQuery, { key: KEY_PAIR.publicKey.export({ type: 'spki', format: 'pem' }) as string }), true, 'so does a PEM public key');
  // the same with a KeyObject, and without a relay state (nothing between the message and the algorithm)
  const noRelay = queryOf(mk({ signingKey: KEY_PAIR.privateKey }).authnRequest());
  assert.match(noRelay, /^SAMLRequest=[^&]+&SigAlg=[^&]+&Signature=[^&]+$/);
  assert.equal(verifyRedirectSignature(noRelay, { key: KEY_PAIR.publicKey }), true);
  // RSA
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaQuery = queryOf(mk({ signingKey: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string }).authnRequest());
  assert.equal(alg(rsaQuery), 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256');
  assert.equal(verifyRedirectSignature(rsaQuery, { key: rsa.publicKey }), true);
  // algorithm confusion: an RSA signature URI with an EC key, and the reverse, never verify
  assert.equal(verifyRedirectSignature(rsaQuery, { key: KEY_PAIR.publicKey }), false);
  assert.equal(verifyRedirectSignature(ecQuery, { key: rsa.publicKey }), false);
  assert.equal(verifyRedirectSignature(ecQuery, {}), false, 'no trusted key at all');
  // post binding: the certificate rides along when we have one
  const withCert = mk({ signingKey: KEY, signingCertificate: CERT }).authnRequest({ binding: 'post' });
  assert.match(withCert.xml, /<ds:X509Certificate>/);
  assert.doesNotThrow(() => verifyDocument(withCert.xml, { keys: [KEY_PAIR.publicKey], after: signIssuer }));
  assert.ok(!/<ds:X509Certificate>/.test(mk({ signingKey: KEY }).authnRequest({ binding: 'post' }).xml), 'no certificate given, none carried');
});

test('verifyRedirectSignature: every parameter is required, every algorithm is mapped, nothing else verifies', () => {
  const ec = KEY_PAIR;
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const URI = (s: string) => `http://www.w3.org/2001/04/xmldsig-more#${s}`;
  const signed = (param: string, relay: string | undefined, uri: string, hash: string, key: KeyObject, p1363: boolean) => {
    const signedPart = [`${param}=${encodeURIComponent('PHJlcXVlc3QvPg==')}`, relay === undefined ? undefined : `RelayState=${encodeURIComponent(relay)}`, `SigAlg=${encodeURIComponent(uri)}`].filter(Boolean).join('&');
    const s = nodeSign(hash, Buffer.from(signedPart), p1363 ? { key, dsaEncoding: 'ieee-p1363' } : key);
    return `${signedPart}&Signature=${encodeURIComponent(s.toString('base64'))}`;
  };
  for (const [h, u] of [['sha256', 'rsa-sha256'], ['sha384', 'rsa-sha384'], ['sha512', 'rsa-sha512']] as const) {
    assert.equal(verifyRedirectSignature(signed('SAMLRequest', 'r', URI(u), h, rsa.privateKey, false), { key: rsa.publicKey }), true, u);
    assert.equal(verifyRedirectSignature(signed('SAMLRequest', 'r', URI(u), h === 'sha256' ? 'sha512' : 'sha256', rsa.privateKey, false), { key: rsa.publicKey }), false, `${u} signed with another hash`);
  }
  assert.equal(verifyRedirectSignature(signed('SAMLResponse', undefined, URI('ecdsa-sha256'), 'sha256', ec.privateKey, true), { key: ec.publicKey }), true, 'a SAMLResponse parameter');
  assert.equal(verifyRedirectSignature(signed('SAMLResponse', 'rs', URI('ecdsa-sha256'), 'sha256', ec.privateKey, true), { key: ec.publicKey }), true);
  assert.equal(verifyRedirectSignature(signed('SAMLRequest', 'r', URI('ecdsa-sha256'), 'sha256', ec.privateKey, false), { key: ec.publicKey }), false, 'a DER signature where P1363 is required');
  const good = signed('SAMLRequest', 'r', URI('rsa-sha256'), 'sha256', rsa.privateKey, false);
  assert.equal(verifyRedirectSignature(good, { key: rsa.publicKey }), true);
  assert.equal(verifyRedirectSignature(good.replace(/&Signature=[^&]+/, ''), { key: rsa.publicKey }), false, 'no Signature');
  assert.equal(verifyRedirectSignature(good.replace(/&SigAlg=[^&]+/, ''), { key: rsa.publicKey }), false, 'no SigAlg');
  assert.equal(verifyRedirectSignature(good.replace(/^SAMLRequest=[^&]+&/, ''), { key: rsa.publicKey }), false, 'no message');
  assert.equal(verifyRedirectSignature(good.replace('RelayState=r', 'RelayState=s'), { key: rsa.publicKey }), false, 'the relay state is signed');
  assert.equal(verifyRedirectSignature(good.replace(URI('rsa-sha256').replace(/[:/#]/g, (c) => encodeURIComponent(c)), URI('rsa-sha1')), { key: rsa.publicKey }), false, 'an algorithm that is not in the list');
  assert.equal(verifyRedirectSignature('', { key: rsa.publicKey }), false);
  // A validly signed string that has no message in it is not a signed message.
  const noMsgPart = `RelayState=r&SigAlg=${encodeURIComponent(URI('rsa-sha256'))}`;
  const noMsg = `${noMsgPart}&Signature=${encodeURIComponent(nodeSign('sha256', Buffer.from(noMsgPart), rsa.privateKey).toString('base64'))}`;
  assert.equal(verifyRedirectSignature(noMsg, { key: rsa.publicKey }), false, 'no SAMLRequest or SAMLResponse');
  // Algorithm confusion: the URI claims one family, the key and signature are from the other.
  const part = (uri: string) => `SAMLRequest=${encodeURIComponent('PHJlcXVlc3QvPg==')}&SigAlg=${encodeURIComponent(uri)}`;
  const ecClaimsRsa = `${part(URI('rsa-sha256'))}&Signature=${encodeURIComponent(nodeSign('sha256', Buffer.from(part(URI('rsa-sha256'))), ec.privateKey).toString('base64'))}`;
  assert.equal(verifyRedirectSignature(ecClaimsRsa, { key: ec.publicKey }), false, 'an ECDSA signature under an RSA algorithm name');
  const rsaClaimsEc = `${part(URI('ecdsa-sha256'))}&Signature=${encodeURIComponent(nodeSign('sha256', Buffer.from(part(URI('ecdsa-sha256'))), rsa.privateKey).toString('base64'))}`;
  assert.equal(verifyRedirectSignature(rsaClaimsEc, { key: rsa.publicKey }), false, 'an RSA signature under an ECDSA algorithm name');
  assert.equal(verifyRedirectSignature(ecClaimsRsa, { key: rsa.publicKey }), false);
  // hostile Signature and SigAlg values answer false; they do not throw out of a function that returns a boolean
  for (const junk of ['%', '%E0%A4%A', 'not-base64!!', '', 'AAAA', encodeURIComponent(Buffer.alloc(200, 1).toString('base64'))]) {
    assert.equal(verifyRedirectSignature(good.replace(/Signature=[^&]+$/, `Signature=${junk}`), { key: rsa.publicKey }), false, JSON.stringify(junk));
    const ecq = signed('SAMLRequest', 'r', URI('ecdsa-sha256'), 'sha256', ec.privateKey, true);
    assert.equal(verifyRedirectSignature(ecq.replace(/Signature=[^&]+$/, `Signature=${junk}`), { key: ec.publicKey }), false, `ec ${JSON.stringify(junk)}`);
  }
  assert.equal(verifyRedirectSignature(good.replace(/SigAlg=[^&]+/, 'SigAlg=%E0%A4%A'), { key: rsa.publicKey }), false, 'a SigAlg that is not valid percent-encoding');
  for (const a of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) assert.equal(verifyRedirectSignature(good.replace(/SigAlg=[^&]+/, `SigAlg=${a}`), { key: rsa.publicKey }), false, `SigAlg=${a} is not an algorithm`);
});

test('the posted value: whitespace in the base64 is fine, anything that is not base64 or is empty is refused, the size cap is exact', () => {
  clock = T;
  const f = make();
  const wrapped = f.wire.replace(/(.{76})/g, '$1\r\n  ');
  assert.equal(f.sp.consume(wrapped).nameId, 'alice@example.com', 'a line-wrapped value decodes to the same message');
  const g = make();
  fail(() => g.sp.consume(`!!${g.wire}`), 'format', /^SAMLResponse is not base64$/);
  fail(() => g.sp.consume(`${g.wire}!`), 'format', /not base64/);
  fail(() => g.sp.consume('A'), 'format', /^SAMLResponse is not base64$/);
  fail(() => g.sp.consume('=='), 'format', /not base64/);
  fail(() => g.sp.consume('QUJD===='), 'format', /not base64/);
  fail(() => g.sp.consume('  \n '), 'format', /not base64/);
  const xml = '<a/>';
  fail(() => mk({ maxResponseBytes: 4 }).consume(b64(xml)), 'format', /not a samlp:Response/);
  fail(() => mk({ maxResponseBytes: 3 }).consume(b64(xml)), 'format', /^SAMLResponse is too large$/);
  fail(() => mk().consume(b64(`<samlp:Request xmlns:samlp="${NS.samlp}"/>`)), 'format', /^the document is not a samlp:Response$/);
  fail(() => mk().consume(b64('<samlp:Response xmlns:samlp="urn:other"/>')), 'format', /not a samlp:Response/);
  fail(() => mk().consume(b64('<x:Response xmlns:x="urn:other"/>')), 'format', /not a samlp:Response/);
  fail(() => mk().consume(b64('<samlp:Response')), 'xml', /^the response is not acceptable XML: /);
});

test('the size limit is the configured one, above the default as well as below it', () => {
  clock = T;
  const pad = (n: number) => `<samlp:Response xmlns:samlp="${NS.samlp}"><!--${'x'.repeat(n)}--></samlp:Response>`;
  fail(() => mk({ maxResponseBytes: 2_000_000 }).consume(b64(pad(1_500_000))), 'assertion', /exactly one/);
  fail(() => mk({ maxResponseBytes: 2_000_000 }).consume(b64(pad(2_000_001))), 'format', /too large/);
  fail(() => mk().consume(b64(pad(1_500_000))), 'format', /too large/);
});

test('a Response over the default size is refused, one at the limit is not', () => {
  clock = T;
  const pad = (n: number) => `<samlp:Response xmlns:samlp="${NS.samlp}"><!--${'x'.repeat(n)}--></samlp:Response>`;
  const base = pad(0).length;
  const at = 1_000_000 - base;
  fail(() => mk().consume(b64(pad(at))), 'assertion', /exactly one/);
  fail(() => mk().consume(b64(pad(at + 1))), 'format', /too large/);
});

test('an element that only borrows a SAML name is not that element', () => {
  // A foreign-namespace EncryptedAssertion beside the real assertion is just noise; it must not be read as the SAML one.
  const noise = ok({ tweakR: (s) => s.replace('</samlp:Response>', '<x:EncryptedAssertion xmlns:x="urn:other"/></samlp:Response>') });
  assert.equal(noise.nameId, 'alice@example.com');
  // An AudienceRestriction in another namespace does not restrict to us; it is an unknown condition.
  bad({ a: { audience: null }, tweakA: (s) => s.replace('</saml:Conditions>', `<x:AudienceRestriction xmlns:x="urn:other"><saml:Audience>${SP}</saml:Audience></x:AudienceRestriction></saml:Conditions>`) }, 'conditions', /^unknown condition <AudienceRestriction>$/);
  // OneTimeUse is understood only in the SAML namespace.
  bad({ tweakA: (s) => s.replace('</saml:Conditions>', '<x:OneTimeUse xmlns:x="urn:other"/></saml:Conditions>') }, 'conditions', /^unknown condition <OneTimeUse>$/);
  assert.equal(ok({ tweakA: (s) => s.replace('</saml:Conditions>', '<saml:OneTimeUse/></saml:Conditions>') }).nameId, 'alice@example.com');
  // A Subject, NameID or Issuer in another namespace is not ours either.
  bad({ tweakA: (s) => s.replace('<saml:Issuer>', '<x:Issuer xmlns:x="urn:other">').replace('</saml:Issuer>', '</x:Issuer>') }, 'issuer', /Assertion issuer/);
  bad({ tweakA: (s) => s.replace('<saml:NameID ', '<x:NameID xmlns:x="urn:other" ').replace('</saml:NameID>', '</x:NameID>') }, 'subject', /no NameID/);
});

test('a signed Response is held to the Response-level rules: Destination and Issuer', () => {
  bad({ signA: false, signR: true, resp: { dest: 'https://evil.example/acs' } }, 'destination', /^the Destination is not our assertion consumer URL$/);
  bad({ signA: false, signR: true, resp: { dest: null } }, 'destination', /^the Destination is not our assertion consumer URL$/);
  bad({ signA: true, signR: true, resp: { issuer: 'https://evil.example/' } }, 'issuer', /^the Response issuer is not the IdP$/);
  assert.deepEqual(ok({ signA: true, signR: true, resp: { issuer: ` ${IDP}\n` } }).signed, ['response', 'assertion'], 'whitespace around the issuer is not part of it');
  assert.deepEqual(ok({ signA: false, signR: true }).signed, ['response']);
  const noIssuer = ok({ signA: true, signR: true, tweakR: (s) => s.replace(`<saml:Issuer>${IDP}</saml:Issuer><samlp:Status>`, '<samlp:Status>') });
  assert.deepEqual(noIssuer.signed, ['response', 'assertion'], 'a Response with no Issuer element is allowed; the Assertion carries the issuer');
});

test('an unsigned Response is not trusted for anything, but a wrong Destination still stops it', () => {
  bad({ resp: { dest: 'https://evil.example/acs' } }, 'destination', /^the Destination is not our assertion consumer URL$/);
  assert.equal(ok({ resp: { dest: null } }).nameId, 'alice@example.com', 'no Destination at all is allowed when the Assertion is signed');
  assert.equal(ok({ resp: { dest: ACS } }).nameId, 'alice@example.com');
  // The Response issuer is not checked when the Response is not signed (nothing vouches for it); the Assertion issuer is.
  assert.equal(ok({ resp: { issuer: 'https://evil.example/' } }).issuer, IDP);
  // An unsigned InResponseTo on the Response is not evidence.
  assert.equal(ok({ resp: { irt: 'something-else' } }).inResponseTo !== 'something-else', true);
});

test('Status: the last segment of a failure is reported, a missing Status says so, success is exact', () => {
  bad({ signA: true, resp: { status: 'urn:oasis:names:tc:SAML:2.0:status:Requester' } }, 'status', /^the IdP did not report success: Requester$/);
  bad({ signA: true, resp: { status: `${'urn:oasis:names:tc:SAML:2.0:status:Success'}x` } }, 'status', /success: Successx/);
  bad({ signA: true, resp: { status: 'Success' } }, 'status', /success: Success$/);
  bad({ signA: true, tweakR: (s) => s.replace(/<samlp:Status>[\s\S]*<\/samlp:Status>/, '') }, 'status', /^the IdP did not report success: no status$/);
  bad({ signA: true, tweakR: (s) => s.replace(/<samlp:StatusCode[^>]*\/>/, '') }, 'status', /no status/);
});

test('exactly one Assertion, with an ID, in SAML 2.0, from the IdP, issued no later than the skew allows', () => {
  bad({ tweakR: (s) => s.replace(/<saml:Assertion[\s\S]*<\/saml:Assertion>/, ''), signA: false, signR: true }, 'assertion', /expected exactly one Assertion, found 0/);
  bad({ signA: false, signR: true, tweakR: (s) => s.replace('</samlp:Response>', `${assertion({ id: '_two' })}</samlp:Response>`) }, 'assertion', /found 2/);
  bad({ signA: false, signR: true, tweakA: (s) => s.replace(/ ID="[^"]*"/, '') }, 'assertion', /^the Assertion has no ID$/);
  bad({ signA: false, signR: true, tweakA: (s) => s.replace(/ ID="[^"]*"/, ' ID=""') }, 'assertion', /^the Assertion has no ID$/);
  bad({ a: { version: '2.1' } }, 'assertion', /^the Assertion is not SAML 2\.0$/);
  bad({ tweakA: (s) => s.replace(/ Version="[^"]*"/, '') }, 'assertion', /not SAML 2\.0/);
  bad({ a: { issuer: IDP + 'x' } }, 'issuer', /^the Assertion issuer is not the IdP$/);
  bad({ tweakA: dropEl('Issuer') }, 'issuer', /Assertion issuer/);
  assert.equal(ok({ a: { issuer: `\n  ${IDP}  ` } }).issuer, IDP, 'padding around the issuer is not part of it');
  bad({ tweakA: (s) => s.replace(/ IssueInstant="[^"]*"/, '') }, 'time', /^IssueInstant is missing$/);
  bad({ tweakA: (s) => s.replace(/IssueInstant="[^"]*"/, 'IssueInstant="soon"') }, 'time', /^IssueInstant is not a UTC time$/);
  const issuedAt = (ms: number) => (s: string) => s.replace(/IssueInstant="[^"]*"/, `IssueInstant="${iso(ms)}"`);
  assert.equal(ok({ tweakA: issuedAt(T + 120_000) }).nameId, 'alice@example.com', 'exactly the skew ahead is allowed');
  bad({ tweakA: issuedAt(T + 121_000) }, 'time', /^the Assertion was issued in the future$/);
  assert.equal(ok({ tweakA: issuedAt(T - 10 * 86_400_000) }).nameId, 'alice@example.com', 'an old IssueInstant is not itself a problem; the conditions bound it');
});

test('Subject: it must exist, carry a NameID with text, and not be encrypted', () => {
  bad({ tweakA: dropEl('Subject') }, 'subject', /^the Assertion has no Subject$/);
  bad({ tweakA: (s) => s.replace('<saml:Subject>', '<saml:Subject><saml:EncryptedID/>') }, 'unsupported', /^encrypted NameIDs are not supported$/);
  bad({ tweakA: dropEl('NameID') }, 'subject', /^the Subject has no NameID$/);
  bad({ a: { nameId: '' } }, 'subject', /^the Subject has no NameID$/);
  bad({ a: { nameId: ' \n\t ' } }, 'subject', /^the Subject has no NameID$/);
  const r = ok({ a: { nameId: '  alice@example.com\n' } });
  assert.equal(r.nameId, 'alice@example.com', 'padding is not part of the name');
  assert.equal(ok({ tweakA: (s) => s.replace(/ Format="[^"]*"/, '') }).nameIdFormat, undefined, 'no format attribute, no format');
});

test('bearer confirmation: it needs data, our Recipient, no NotBefore and a deadline; the first good one wins', () => {
  bad({ tweakA: (s) => s.replace(/<saml:SubjectConfirmationData[^>]*\/>/, '') }, 'confirmation', /^the bearer confirmation has no data$/);
  bad({ a: { recipient: 'https://evil.example/acs' } }, 'confirmation', /^the Recipient is not our assertion consumer URL$/);
  bad({ tweakA: (s) => s.replace(/<saml:SubjectConfirmation Method="[^"]*">/, '<saml:SubjectConfirmation Method="urn:other">') }, 'confirmation', /^the Subject has no bearer confirmation$/);
  bad({ a: { confNb: T - 1000 } }, 'confirmation', /^a bearer confirmation must not carry NotBefore$/);
  bad({ tweakA: (s) => s.replace(/ NotOnOrAfter="[^"]*"( Recipient| InResponseTo|\/)/, '$1').replace(/(<saml:SubjectConfirmationData[^>]*?)( NotOnOrAfter="[^"]*")/, '$1') }, 'time', /^SubjectConfirmationData NotOnOrAfter is missing$/);
  bad({ tweakA: (s) => s.replace(/(<saml:SubjectConfirmationData[^>]*?) NotOnOrAfter="[^"]*"/, '$1 NotOnOrAfter="tomorrow"') }, 'time', /^SubjectConfirmationData NotOnOrAfter is not a UTC time$/);
  bad({ a: { subjNoa: T - 120_000 } }, 'confirmation', /^the bearer confirmation has expired$/);
  assert.equal(ok({ a: { subjNoa: T - 119_000 } }).nameId, 'alice@example.com', 'one second inside the skew');
  assert.equal(ok({ a: { subjNoa: T - 60_000 } }).nameId, 'alice@example.com');
  // The first confirmation is no good, the second is: the loop moves on and the second one counts.
  const second = (s: string) => s.replace('</saml:Subject>', `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData Recipient="${ACS}" NotOnOrAfter="${iso(T + 300_000)}"/></saml:SubjectConfirmation></saml:Subject>`);
  const f = make({ a: { recipient: 'https://evil.example/acs' }, tweakA: second, resp: {}, sp: { allowIdpInitiated: true }, signR: false });
  clock = T;
  assert.equal(f.sp.consume(f.wire).inResponseTo, undefined, 'the good confirmation has no InResponseTo and the bad one is not read for it');
  // The last reason is the one reported when none is good.
  bad({ a: { recipient: 'https://evil.example/acs' }, tweakA: (s) => s.replace('</saml:Subject>', `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"/></saml:Subject>`) }, 'confirmation', /^the bearer confirmation has no data$/);
});

test('InResponseTo: the Response and the Assertion must agree when both are signed, and either one is enough', () => {
  clock = T;
  const both = make({ signA: true, signR: true });
  assert.equal(both.sp.consume(both.wire).inResponseTo, both.req.id);
  const sp = mk();
  const req = sp.authnRequest();
  const differs = b64(signResp(response({ irt: 'other-request', inner: signedAssertion({ irt: req.id }) })));
  fail(() => sp.consume(differs), 'in-response-to', /^the Response and the Assertion answer different requests$/);
  // Only the signed Response says which request it answers.
  const sp2 = mk();
  const r2 = sp2.authnRequest();
  const onlyResp = b64(signResp(response({ irt: r2.id, inner: signedAssertion({}) })));
  assert.equal(sp2.consume(onlyResp).inResponseTo, r2.id);
  // Only the Assertion says it; the unsigned Response carries a different value that nobody vouches for.
  const sp3 = mk();
  const r3 = sp3.authnRequest();
  assert.equal(sp3.consume(b64(response({ irt: 'unsigned-noise', inner: signedAssertion({ irt: r3.id }) }))).inResponseTo, r3.id);
  // Neither says it.
  fail(() => mk().consume(b64(signResp(response({ inner: signedAssertion({}) })))), 'in-response-to', /IdP-initiated login is off/);
  // An answer to a request that was never made.
  fail(() => mk().consume(b64(signResp(response({ irt: '_nope', inner: signedAssertion({ irt: '_nope' }) })))), 'in-response-to', /unknown, expired or already used/);
  // The same request answered twice: the second is refused even with a fresh assertion ID.
  const sp4 = mk();
  const r4 = sp4.authnRequest();
  assert.ok(sp4.consume(b64(response({ irt: r4.id, inner: signedAssertion({ irt: r4.id, id: '_a' }) }))));
  fail(() => sp4.consume(b64(response({ irt: r4.id, inner: signedAssertion({ irt: r4.id, id: '_b' }) }))), 'in-response-to', /already used/);
});

test('Conditions: required, with NotOnOrAfter; NotBefore and NotOnOrAfter are measured against the skew exactly', () => {
  bad({ tweakA: dropEl('Conditions') }, 'conditions', /^the Assertion has no Conditions$/);
  bad({ tweakA: (s) => s.replace(/(<saml:Conditions[^>]*?) NotOnOrAfter="[^"]*"/, '$1') }, 'conditions', /^the Conditions have no NotOnOrAfter$/);
  bad({ tweakA: (s) => s.replace(/(<saml:Conditions[^>]*?) NotOnOrAfter="[^"]*"/, '$1 NotOnOrAfter="never"') }, 'time', /^NotOnOrAfter is not a UTC time$/);
  bad({ a: { condNb: T + 121_000 } }, 'time', /^the Assertion is not valid yet$/);
  assert.equal(ok({ a: { condNb: T + 120_000 } }).nameId, 'alice@example.com', 'exactly the skew ahead');
  assert.equal(ok({ a: { condNb: T + 60_000 } }).nameId, 'alice@example.com', 'inside the skew');
  assert.equal(ok({ a: { condNb: T - 3_600_000 } }).nameId, 'alice@example.com', 'a NotBefore in the past is just fine');
  bad({ tweakA: (s) => s.replace(/(<saml:Conditions)/, '$1 NotBefore="later"') }, 'time', /^NotBefore is not a UTC time$/);
  bad({ a: { condNoa: T - 120_000 } }, 'time', /^the Assertion has expired$/);
  assert.equal(ok({ a: { condNoa: T - 119_000 } }).nameId, 'alice@example.com');
  bad({ a: { condNoa: T - 60_000 }, sp: { skewSeconds: 59 } }, 'time', /expired/);
  assert.equal(ok({ a: { condNoa: T - 60_000 }, sp: { skewSeconds: 61 } }).nameId, 'alice@example.com', 'the skew is the one configured');
});

test('Audience: every AudienceRestriction must name us, one matching Audience in each is enough, text is trimmed', () => {
  const restr = (...aud: string[]) => `<saml:AudienceRestriction>${aud.map((x) => `<saml:Audience>${x}</saml:Audience>`).join('')}</saml:AudienceRestriction>`;
  const cond = (...r: string[]) => (s: string) => s.replace(/<saml:AudienceRestriction>[\s\S]*<\/saml:AudienceRestriction>/, r.join(''));
  assert.equal(ok({ tweakA: cond(restr('https://other.example/', SP)) }).nameId, 'alice@example.com', 'one of two audiences is us');
  assert.equal(ok({ tweakA: cond(restr(`  ${SP}\n`)) }).nameId, 'alice@example.com');
  bad({ tweakA: cond(restr('https://other.example/', 'https://third.example/')) }, 'audience', /^the Assertion is meant for another audience$/);
  bad({ tweakA: cond(restr(SP), restr('https://other.example/')) }, 'audience', /another audience/);
  bad({ tweakA: cond(restr('https://other.example/'), restr(SP)) }, 'audience', /another audience/);
  assert.equal(ok({ tweakA: cond(restr(SP), restr(SP)) }).nameId, 'alice@example.com');
  bad({ tweakA: cond('<saml:AudienceRestriction/>') }, 'audience', /another audience/);
  bad({ tweakA: cond(restr(`${SP}/`)) }, 'audience', /another audience/);
  bad({ tweakA: cond(restr(SP.toUpperCase())) }, 'audience', /another audience/);
  bad({ tweakA: cond() }, 'audience', /^the Assertion has no AudienceRestriction$/);
  bad({ a: { audience: null } }, 'audience', /no AudienceRestriction/);
});

test('AuthnStatement: required, its instants are measured against the skew exactly, and the session and age limits hold', () => {
  const authnAt = (ms: number) => (s: string) => s.replace(/AuthnInstant="[^"]*"/, `AuthnInstant="${iso(ms)}"`);
  bad({ tweakA: dropEl('AuthnStatement') }, 'authn', /^the Assertion has no AuthnStatement$/);
  bad({ tweakA: (s) => s.replace(/ AuthnInstant="[^"]*"/, '') }, 'time', /^AuthnInstant is missing$/);
  assert.equal(ok({ tweakA: authnAt(T + 120_000) }).authnInstant, T + 120_000, 'exactly the skew ahead');
  bad({ tweakA: authnAt(T + 121_000) }, 'time', /^AuthnInstant is in the future$/);
  // maximum authentication age: max + skew is the longest allowed
  const age = (s: number) => ({ a: { authnInstant: T - s * 1000 }, sp: { maxAuthAgeSeconds: 600 } });
  assert.ok(ok(age(720)), 'age 720 s = 600 + 120: allowed');
  assert.ok(ok(age(650)), 'between the limit and the limit plus skew');
  assert.ok(ok(age(300)), 'well inside');
  bad(age(721), 'time', /^the user authenticated too long ago$/);
  assert.ok(ok({ a: { authnInstant: T - 100 * 86_400_000 } }), 'without a limit any age is fine');
  assert.ok(ok({ a: { authnInstant: T - 700_000 }, sp: { maxAuthAgeSeconds: 600, skewSeconds: 100 } }), 'with a 100 s skew the limit is 700 s');
  bad({ a: { authnInstant: T - 701_000 }, sp: { maxAuthAgeSeconds: 600, skewSeconds: 100 } }, 'time', /too long ago/);
  // session end
  const session = (ms: number | undefined) => ({ a: { ...(ms === undefined ? {} : { sessionNoa: ms }) } });
  bad(session(T - 120_000), 'time', /^the IdP session has already ended$/);
  assert.equal(ok(session(T - 119_000)).sessionNotOnOrAfter, T - 119_000);
  assert.equal(ok(session(T + 3_600_000)).sessionNotOnOrAfter, T + 3_600_000, 'a session that is still running is fine');
  assert.equal(ok(session(undefined)).sessionNotOnOrAfter, undefined);
  bad({ tweakA: (s) => s.replace('<saml:AuthnContext>', '').replace('</saml:AuthnContext>', '').replace(/<saml:AuthnContextClassRef>[^<]*<\/saml:AuthnContextClassRef>/, '').replace(/(<saml:AuthnStatement[^>]*?)>/, '$1 SessionNotOnOrAfter="never">') }, 'time', /^SessionNotOnOrAfter is not a UTC time$/);
  assert.equal(ok({ tweakA: dropEl('AuthnContext') }).authnContext, undefined, 'no AuthnContext, no class');
  assert.equal(ok({ tweakA: (s) => s.replace(/<saml:AuthnContextClassRef>[^<]*</, '<saml:AuthnContextClassRef>  urn:x:y \n<') }).authnContext, 'urn:x:y');
});

test('ForceAuthn: a request that demanded fresh authentication refuses an older one, to the second and within the skew', () => {
  const run = (authnAt: number) => {
    const f = make({ request: { forceAuthn: true }, a: { authnInstant: authnAt, condNoa: T + 3_600_000, subjNoa: T + 3_600_000 } });
    clock = T;
    return () => f.sp.consume(f.wire);
  };
  assert.ok(run(T)(), 'authenticated after the request');
  assert.ok(run(T - 120_000)(), 'exactly the skew before the request');
  assert.ok(run(T - 60_000)(), 'inside the skew');
  fail(run(T - 121_000), 'time', /^ForceAuthn was asked for but the authentication is older than the request$/);
  const plain = make({ a: { authnInstant: T - 3_000_000, condNoa: T + 3_600_000, subjNoa: T + 3_600_000 } });
  clock = T;
  assert.ok(plain.sp.consume(plain.wire), 'a request that did not ask for it accepts an older authentication');
});

test('replay: the cache is told when the assertion stops mattering, and only after every other check passed', () => {
  clock = T;
  const calls: [string, number, number][] = [];
  const replay: ReplayCache = { seen: (id, until, now) => (calls.push([id, until, now]), false) };
  const run = (a: A, extra: Partial<SpConfig> = {}) => {
    const f = make({ a: { id: '_rid', ...a }, sp: { replay, ...extra } });
    clock = T;
    return f.sp.consume(f.wire);
  };
  run({ subjNoa: T + 100_000, condNoa: T + 300_000 });
  run({ subjNoa: T + 300_000, condNoa: T + 100_000 });
  run({ subjNoa: T + 100_000, condNoa: T + 300_000 }, { skewSeconds: 10 });
  assert.deepEqual(calls, [['_rid', T + 100_000 + 120_000, T], ['_rid', T + 100_000 + 120_000, T], ['_rid', T + 100_000 + 10_000, T]]);
  const before = calls.length;
  fail(() => run({ audience: 'https://other.example/' }), 'audience');
  fail(() => run({ condNoa: T - 1_000_000 }), 'time');
  assert.equal(calls.length, before, 'a message that fails any check never reaches the cache');
  const shared = new MemoryReplayCache();
  const a = make({ sp: { replay: shared } });
  const b = make({ sp: { replay: shared } });
  clock = T;
  assert.ok(a.sp.consume(a.wire));
  fail(() => b.sp.consume(b.wire), 'replay', /^this assertion has already been used$/);
});

test('attributes and facts: values are trimmed, nameless attributes are dropped, encrypted ones are refused, the signed bytes are what is read', () => {
  const r = ok({
    a: { attrs: { mail: ['  a@example.com\n', 'b@example.com'], role: ['admin'] } },
    tweakA: (s) => s.replace('<saml:AttributeStatement>', '<saml:AttributeStatement><saml:Attribute><saml:AttributeValue>nameless</saml:AttributeValue></saml:Attribute><saml:Attribute Name=""><saml:AttributeValue>empty</saml:AttributeValue></saml:Attribute>').replace('</saml:AttributeStatement>', '</saml:AttributeStatement><saml:AttributeStatement><saml:Attribute Name="role"><saml:AttributeValue>auditor</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>'),
  });
  assert.deepEqual(Object.keys(r.attributes).sort(), ['mail', 'role']);
  assert.deepEqual(r.attributes.mail, ['a@example.com', 'b@example.com']);
  assert.deepEqual(r.attributes.role, ['admin', 'auditor'], 'the same attribute in two statements is merged');
  assert.equal(Object.getPrototypeOf(r.attributes), null, 'an attribute named __proto__ cannot reach Object.prototype');
  const evil = ok({ a: { attrs: Object.fromEntries([['__proto__', ['x']], ['constructor', ['y']]]) } });
  assert.deepEqual(Object.keys(evil.attributes).sort(), ['__proto__', 'constructor']);
  assert.equal(({} as Record<string, unknown>).x, undefined);
  bad({ tweakA: (s) => s.replace('</saml:Assertion>', '<saml:AttributeStatement><saml:EncryptedAttribute/></saml:AttributeStatement></saml:Assertion>') }, 'unsupported', /^encrypted attributes are not supported$/);
  assert.equal(r.issuer, IDP);
  assert.equal(r.assertionId, '_as1');
  assert.equal(r.sessionIndex, '_sess1');
  assert.deepEqual(Object.keys(ok({ a: {} }).attributes), []);
  const rs = make();
  clock = T;
  assert.equal(rs.sp.consume(rs.wire, 'from-the-form').relayState, 'rs1', 'the remembered relay state wins over what the browser sends back');
  const idp = new Sp(cfg({ allowIdpInitiated: true }));
  const unsolicited = b64(response({ inner: signedAssertion({ id: '_u2' }) }));
  assert.equal(idp.consume(unsolicited, 'from-the-form').relayState, 'from-the-form', 'with no request on file the form value is passed along');
});

test('the SP metadata method says what the configuration says', () => {
  const plain = mk().metadata();
  assert.match(plain, /AuthnRequestsSigned="false"/);
  assert.ok(!/KeyDescriptor/.test(plain));
  assert.match(plain, new RegExp(`<md:NameIDFormat>${NAMEID.unspecified}</md:NameIDFormat>`));
  const signing = mk({ signingKey: KEY, signingCertificate: CERT, nameIdFormat: NAMEID.email }).metadata({ validUntilMs: T + 1000, wantAssertionsSigned: false, organization: { name: 'Org', url: 'https://org.example' } });
  assert.match(signing, /AuthnRequestsSigned="true" WantAssertionsSigned="false"/);
  assert.ok(signing.includes(`<ds:X509Certificate>${new X509Certificate(CERT).raw.toString('base64')}</ds:X509Certificate>`));
  assert.match(signing, new RegExp(`<md:NameIDFormat>${NAMEID.email}</md:NameIDFormat>`));
  assert.match(signing, /validUntil="2026-12-15T12:00:01Z"/);
  assert.match(signing, /<md:OrganizationURL xml:lang="en">https:\/\/org\.example<\/md:OrganizationURL>/);
});

test('spMetadata writes exactly the elements it is given', () => {
  const minimal = spMetadata({ entityId: SP, acsUrl: ACS });
  assert.equal(
    minimal,
    `<md:EntityDescriptor xmlns:md="${NS.md}" entityID="${SP}"><md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="${NS.samlp}"><md:AssertionConsumerService Binding="${BINDING.post}" Location="${ACS}" index="0" isDefault="true"/></md:SPSSODescriptor></md:EntityDescriptor>`,
  );
  const full = spMetadata({ entityId: 'https://sp.example/a&b', acsUrl: ACS, signingCertificate: CERT, authnRequestsSigned: true, wantAssertionsSigned: false, nameIdFormats: [NAMEID.email, NAMEID.persistent], validUntilMs: T, organization: { name: 'A<B', url: 'https://x.example' } });
  const b64cert = new X509Certificate(CERT).raw.toString('base64');
  assert.equal(
    full,
    `<md:EntityDescriptor xmlns:md="${NS.md}" entityID="https://sp.example/a&amp;b" validUntil="2026-12-15T12:00:00Z"><md:SPSSODescriptor AuthnRequestsSigned="true" WantAssertionsSigned="false" protocolSupportEnumeration="${NS.samlp}">` +
      `<md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="${NS_DSIG}"><ds:X509Data><ds:X509Certificate>${b64cert}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` +
      `<md:NameIDFormat>${NAMEID.email}</md:NameIDFormat><md:NameIDFormat>${NAMEID.persistent}</md:NameIDFormat>` +
      `<md:AssertionConsumerService Binding="${BINDING.post}" Location="${ACS}" index="0" isDefault="true"/></md:SPSSODescriptor>` +
      `<md:Organization><md:OrganizationName xml:lang="en">A&lt;B</md:OrganizationName><md:OrganizationDisplayName xml:lang="en">A&lt;B</md:OrganizationDisplayName><md:OrganizationURL xml:lang="en">https://x.example</md:OrganizationURL></md:Organization></md:EntityDescriptor>`,
  );
  assert.doesNotThrow(() => readXml(full));
});

test('inflateRedirect: valid data comes back whole, and the failure is named', () => {
  assert.equal(inflateRedirect(deflateRawSync(Buffer.from('<x/>')).toString('base64')), '<x/>');
  assert.equal(inflateRedirect(deflateRawSync(Buffer.alloc(100, 0x61)).toString('base64'), 100), 'a'.repeat(100), 'exactly the limit');
  fail(() => inflateRedirect(deflateRawSync(Buffer.alloc(101, 0x61)).toString('base64'), 100), 'format', /^the message is not valid deflate data, or inflates beyond the limit$/);
  fail(() => inflateRedirect('AAAA'), 'format', /not valid deflate data/);
});

test('hostile signature values never escape as anything but a SamlError', () => {
  clock = T;
  const f = make();
  const xml = f.xml;
  const tamper = (re: RegExp, to: string) => b64(xml.replace(re, to));
  // A signature of the wrong length for ECDSA makes the crypto library throw; that must still be a signature failure.
  fail(() => f.sp.consume(tamper(/(<ds:SignatureValue>)[^<]*/, '$1AAAA')), 'signature');
  fail(() => f.sp.consume(tamper(/(<ds:SignatureValue>)[^<]*/, `$1${Buffer.alloc(63, 7).toString('base64')}`)), 'signature');
  fail(() => f.sp.consume(tamper(/(<ds:SignatureValue>)[^<]*/, `$1${Buffer.alloc(200, 7).toString('base64')}`)), 'signature');
  fail(() => f.sp.consume(tamper(/(<ds:SignatureValue>)[^<]*/, `$1${Buffer.alloc(64, 7).toString('base64')}`)), 'signature', /not valid for any trusted key/);
  fail(() => f.sp.consume(tamper(/(<ds:SignatureValue>)[^<]*/, '$1')), 'signature');
  fail(() => f.sp.consume(tamper(/(<ds:SignatureValue>)[^<]*/, '$1!!!!')), 'signature');
  const resp = make({ signA: false, signR: true });
  fail(() => resp.sp.consume(b64(resp.xml.replace(/(<ds:SignatureValue>)[^<]*/, '$1AAAA'))), 'signature');
});

// ---- IdP metadata -------------------------------------------------------------------------------------------------

const CERT_TEXT = CERT.replace(/-----[A-Z ]+-----|\s/g, '');
const kd = (use: string | undefined, x: string | null = CERT_TEXT) => `<md:KeyDescriptor${use ? ` use="${use}"` : ''}><ds:KeyInfo>${x === null ? '<ds:KeyValue/>' : `<ds:X509Data><ds:X509Certificate>${x}</ds:X509Certificate></ds:X509Data>`}</ds:KeyInfo></md:KeyDescriptor>`;
const ssoEl = (binding: string | undefined, location: string | undefined) => `<md:SingleSignOnService${binding ? ` Binding="${binding}"` : ''}${location ? ` Location="${location}"` : ''}/>`;
const mdXml = (o: { attrs?: string; kds?: string; ssos?: string; tag?: string; ns?: string } = {}) =>
  `<md:${o.tag ?? 'EntityDescriptor'} xmlns:md="${o.ns ?? NS.md}" xmlns:ds="${NS_DSIG}" ID="_md1" entityID="${IDP}"${o.attrs ?? ''}><md:IDPSSODescriptor protocolSupportEnumeration="${NS.samlp}">${o.kds ?? kd('signing')}${o.ssos ?? ssoEl(BINDING.redirect, SSO)}</md:IDPSSODescriptor></md:${o.tag ?? 'EntityDescriptor'}>`;
const parseMd = (xml: string, extra: Partial<Parameters<typeof parseIdpMetadata>[1]> = {}) => parseIdpMetadata(xml, { now: () => T, allowUnsigned: true, ...extra });

test('IdP metadata: the root must be an EntityDescriptor in the metadata namespace', () => {
  fail(() => parseMd(mdXml({ tag: 'EntitiesDescriptor' })), 'unsupported', /^EntitiesDescriptor federations are not supported: pass one EntityDescriptor$/);
  fail(() => parseMd(mdXml({ tag: 'EntitiesDescriptor', ns: 'urn:other' })), 'format', /^not a metadata EntityDescriptor$/);
  fail(() => parseMd(mdXml({ tag: 'Other' })), 'format', /^not a metadata EntityDescriptor$/);
  fail(() => parseMd(mdXml({ ns: 'urn:other' })), 'format', /^not a metadata EntityDescriptor$/);
  assert.equal(parseMd(mdXml()).entityId, IDP);
});

test('IdP metadata: unsigned metadata needs an explicit say-so, signed metadata must be signed by a pinned certificate', () => {
  fail(() => parseIdpMetadata(mdXml(), { now: () => T }), 'signature', /^metadata must be verified: give pinned certificates, or allowUnsigned to accept it as is$/);
  fail(() => parseIdpMetadata(mdXml(), { now: () => T, pinned: [] }), 'signature', /must be verified/);
  const signed = sign(mdXml(), { privateKey: KEY });
  const good = parseIdpMetadata(signed, { now: () => T, pinned: [CERT] });
  assert.equal(good.signed, true);
  assert.equal(parseMd(mdXml()).signed, false);
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const stranger = makeCert({ subject: 'other', publicKey: other.publicKey, issuerKey: other.privateKey });
  fail(() => parseIdpMetadata(signed, { now: () => T, pinned: [stranger] }), 'signature', /^the metadata is not signed by a pinned certificate: .+/);
  fail(() => parseIdpMetadata(mdXml(), { now: () => T, pinned: [CERT], allowUnsigned: true }), 'signature', /^the metadata is not signed by a pinned certificate: /);
  const tampered = signed.replace(IDP, 'https://evil.example/entity');
  fail(() => parseIdpMetadata(tampered, { now: () => T, pinned: [CERT] }), 'signature', /^the metadata is not signed by a pinned certificate: /);
  assert.equal(parseIdpMetadata(sign(mdXml({ attrs: '' }), { privateKey: other.privateKey }), { now: () => T, pinned: [stranger] }).entityId, IDP, 'pinning picks the key, not the name');
});

test('IdP metadata: entityID, validUntil, descriptor and endpoints', () => {
  fail(() => parseMd(mdXml().replace(` entityID="${IDP}"`, '')), 'format', /^the EntityDescriptor has no entityID$/);
  fail(() => parseMd(mdXml().replace(` entityID="${IDP}"`, ' entityID=""')), 'format', /no entityID/);
  fail(() => parseMd(mdXml({ attrs: ' validUntil="soon"' })), 'time', /^validUntil is not a UTC time$/);
  fail(() => parseMd(mdXml({ attrs: ` validUntil="${iso(T)}"` })), 'time', /^the metadata has expired \(validUntil is in the past\)$/);
  fail(() => parseMd(mdXml({ attrs: ` validUntil="${iso(T - 1000)}"` })), 'time', /expired/);
  assert.equal(parseMd(mdXml({ attrs: ` validUntil="${iso(T + 1000)}"` })).validUntil, T + 1000);
  assert.equal(parseMd(mdXml()).validUntil, undefined);
  fail(() => parseMd(mdXml().replace('IDPSSODescriptor', 'SPSSODescriptor').replace('IDPSSODescriptor', 'SPSSODescriptor')), 'format', /^no IDPSSODescriptor$/);
  const mixed = [ssoEl(BINDING.redirect, SSO), ssoEl(undefined, 'https://idp.example/nobinding'), ssoEl(BINDING.post, undefined), ssoEl(BINDING.post, 'http://insecure.example/sso'), ssoEl(BINDING.post, 'ftp://x/?https://y'), ssoEl(BINDING.post, 'https://idp.example/post')].join('');
  assert.deepEqual(parseMd(mdXml({ ssos: mixed })).sso, [{ binding: BINDING.redirect, location: SSO }, { binding: BINDING.post, location: 'https://idp.example/post' }]);
  for (const only of [ssoEl(undefined, SSO), ssoEl(BINDING.post, undefined), ssoEl(BINDING.post, 'http://insecure.example/sso'), ssoEl(BINDING.post, 'x-https://idp.example/'), '']) fail(() => parseMd(mdXml({ ssos: only })), 'format', /^no https SingleSignOnService$/);
});

test('IdP metadata: only signing keys count, key descriptors without a certificate are skipped, bad certificates are named', () => {
  const second = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const encOnly = makeCert({ subject: 'enc', publicKey: second.publicKey, issuerKey: second.privateKey }).replace(/-----[A-Z ]+-----|\s/g, '');
  const m = parseMd(mdXml({ kds: kd('encryption', encOnly) + kd(undefined, CERT_TEXT) + kd('signing', null) + kd('signing', encOnly) }));
  assert.equal(m.certificates.length, 2, 'the encryption certificate is left out; the unspecified one and the signing one are kept');
  assert.deepEqual(m.certificates.map((p) => new X509Certificate(p).raw.toString('base64')), [CERT_TEXT, encOnly]);
  fail(() => parseMd(mdXml({ kds: kd('encryption', encOnly) })), 'format', /^no signing certificate in the metadata$/);
  fail(() => parseMd(mdXml({ kds: kd('signing', null) })), 'format', /^no signing certificate in the metadata$/);
  fail(() => parseMd(mdXml({ kds: '' })), 'format', /^no signing certificate in the metadata$/);
  fail(() => parseMd(mdXml({ kds: kd('signing', 'AAAA') })), 'format', /^a certificate in the metadata cannot be read$/);
  fail(() => parseMd(mdXml({ kds: kd('signing') + kd('signing', 'AAAA') })), 'format', /cannot be read/);
});

test('IdP metadata: certificates come back as PEM with 64-character lines, whatever whitespace the XML had', () => {
  const lines = (b: string) => b.match(/.{1,64}/g)!.join('\n');
  const pem = (b: string) => `-----BEGIN CERTIFICATE-----\n${lines(b)}\n-----END CERTIFICATE-----\n`;
  const spaced = CERT_TEXT.replace(/(.{40})/g, '$1\n      ');
  assert.equal(parseMd(mdXml({ kds: kd('signing', spaced) })).certificates[0], pem(CERT_TEXT));
  assert.equal(parseMd(mdXml({ kds: kd('signing', `  ${CERT_TEXT}  `) })).certificates[0], pem(CERT_TEXT));
  assert.equal(createPublicKey(parseMd(mdXml()).certificates[0]!).asymmetricKeyType, 'ec');
  // A certificate whose base64 is an exact multiple of 64 characters has no blank line before the footer.
  let exact: string | undefined;
  for (let i = 1; i < 400 && !exact; i++) {
    const c = makeCert({ subject: 'x'.repeat(i), publicKey: KEY_PAIR.publicKey, issuerKey: KEY_PAIR.privateKey }).replace(/-----[A-Z ]+-----|\s/g, '');
    if (c.length % 64 === 0) exact = c;
  }
  assert.ok(exact, 'found a certificate whose base64 fills its last line');
  assert.equal(parseMd(mdXml({ kds: kd('signing', exact) })).certificates[0], pem(exact));
  assert.ok(!parseMd(mdXml({ kds: kd('signing', exact) })).certificates[0]!.includes('\n\n'));
});
