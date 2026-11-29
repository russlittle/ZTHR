import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, randomBytes, sign as nodeSign, type KeyObject } from 'node:crypto';
import { bitString, boolean, explicit, integer, octetString, oid, oidOf, sequence, set, time, toPem, utf8String } from '../asn1-der/index.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readXml, exclusiveC14n, sign, verifyDocument, verifyElement, childNamed, childEls, textOf, NS_DSIG, ALG, XmlDsigError } from './index.ts';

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
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const SAML = 'urn:s';
const DOC = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Issuer>idp</s:Issuer><s:Assertion ID="_a1"><s:Subject>alice</s:Subject></s:Assertion></r:Response>`;
const issuer = { ns: SAML, local: 'Issuer' };
const bad = (f: () => unknown, re: RegExp) => assert.throws(f, (e: unknown) => e instanceof XmlDsigError && re.test((e as Error).message), String(re));

const hasXmllint = spawnSync('xmllint', ['--version']).status !== null;
function xmllintC14n(xml: string): string {
  const d = mkdtempSync(join(tmpdir(), 'c14n-'));
  try {
    writeFileSync(join(d, 'in.xml'), xml);
    const r = spawnSync('xmllint', ['--exc-c14n', join(d, 'in.xml')], { encoding: 'utf8' });
    return r.stdout.replace(/\n$/, '');
  } finally {
    rmSync(d, { recursive: true });
  }
}

test('exclusive c14n: hand-checked cases', () => {
  const c = (xml: string, o = {}) => exclusiveC14n(readXml(xml).root, o);
  assert.equal(c('<a:x xmlns:a="u1" xmlns:b="u2"><b:y/></a:x>'), '<a:x xmlns:a="u1"><b:y xmlns:b="u2"></b:y></a:x>');
  assert.equal(c('<a xmlns="urn:d"><b xmlns=""><c/></b></a>'), '<a xmlns="urn:d"><b xmlns=""><c></c></b></a>');
  assert.equal(c('<a z="1" b="2" xmlns:q="urn:q" q:m="3"/>'), '<a xmlns:q="urn:q" b="2" z="1" q:m="3"></a>');
  assert.equal(c('<a x=\'a"b&#9;&#10;&lt;\'>1 &amp; 2 &gt; 0 &#13;</a>'), '<a x="a&quot;b&#x9;&#xA;&lt;">1 &amp; 2 &gt; 0 &#xD;</a>');
  assert.equal(c('<a><![CDATA[<x>&]]></a>'), '<a>&lt;x&gt;&amp;</a>');
});

test('exclusive c14n of a subtree takes visible namespaces from the ancestors, and honours PrefixList', () => {
  const d = readXml('<d xmlns="urn:d" xmlns:p="urn:p" xmlns:x="urn:x"><p:y a="1"><z/></p:y></d>');
  const y = childEls(d.root)[0]!;
  assert.equal(exclusiveC14n(y), '<p:y xmlns:p="urn:p" a="1"><z xmlns="urn:d"></z></p:y>');
  assert.equal(exclusiveC14n(y, { inclusivePrefixes: ['x'] }), '<p:y xmlns:p="urn:p" xmlns:x="urn:x" a="1"><z xmlns="urn:d"></z></p:y>');
  assert.equal(exclusiveC14n(y, { inclusivePrefixes: ['#default'] }), '<p:y xmlns="urn:d" xmlns:p="urn:p" a="1"><z></z></p:y>');
});

test('exclusive c14n agrees with xmllint --exc-c14n on varied documents', { skip: !hasXmllint }, () => {
  const docs = [
    '<a xmlns:z="urn:z" xmlns:b="urn:b"><b:c b:attr="1" z:attr="2" plain="3"/>text &amp; more<d xmlns="urn:d"><e/></d></a>',
    '<?xml version="1.0"?>\n<root>\n  <x   a = "1"   b=\'2\' />\n  <y>\t\n</y>\n</root>',
    '<a xmlns="urn:one"><b xmlns="urn:two"><c xmlns=""><d/></c></b></a>',
    '<p:a xmlns:p="urn:p" xmlns:q="urn:q"><q:b q:id="1"><p:c/></q:b>tail</p:a>',
    '<a>é &#x1F600; &lt;&gt;&quot;\'</a>',
    '<a v="&#9;&#10;&#13;x"/>',
    '<s:E xmlns:s="urn:s" xmlns:u="urn:unused"><s:Body xmlns:s="urn:other"><s:x/></s:Body></s:E>',
  ];
  for (const d of docs) assert.equal(exclusiveC14n(readXml(d).root), xmllintC14n(d), d);
});

test('literal tab and newline in an attribute value normalise to a space, character references do not', () => {
  assert.equal(exclusiveC14n(readXml('<a x="1\t2\n3&#9;4"/>').root), '<a x="1 2 3&#x9;4"></a>');
});

test('the reader merges text around comments, so a comment cannot split a value', () => {
  const d = readXml('<a>user@evil.com<!-- -->.good</a>');
  assert.equal(textOf(d.root), 'user@evil.com.good');
  assert.equal(d.root.children.length, 1);
  assert.equal(exclusiveC14n(d.root), '<a>user@evil.com.good</a>');
});

test('the reader refuses what it should', () => {
  bad(() => readXml('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>'), /document type/);
  bad(() => readXml('<a>&x;</a>'), /not defined/);
  bad(() => readXml('<a>a & b</a>'), /bare &/);
  bad(() => readXml('<a>&#0;</a>'), /character/);
  bad(() => readXml('<a><?pi x?></a>'), /processing/);
  bad(() => readXml('<a ID="1"><b ID="1"/></a>'), /more than once/);
  bad(() => readXml('<a x:y="1"/>'), /undeclared prefix/);
  bad(() => readXml('<x:a/>'), /undeclared prefix/);
  bad(() => readXml('<a x="1" x="2"/>'), /twice/);
  bad(() => readXml('<a/><b/>'), /more than one root/);
  bad(() => readXml('<a><b></a>'), /unexpected/);
  bad(() => readXml('<a x="<"/>'), /"<"/);
  bad(() => readXml('<a>'.repeat(200)), /deeply/);
  bad(() => readXml('<a>' + 'x'.repeat(2_000_000) + '</a>'), /too large/);
  bad(() => readXml('<a>\u0001</a>'), /control/);
  bad(() => readXml('<a xmlns:p=""/>'), /namespace declaration/);
  bad(() => readXml('text<a/>'), /outside the root/);
  assert.equal(readXml('﻿<?xml version="1.0"?><a/>').root.local, 'a');
  assert.equal(readXml('<a ID="x" id="y"/>').ids.size, 2, 'different attribute names are different attributes');
});

test('sign and verify: RSA with a pinned key, signature after Issuer', () => {
  const signed = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  assert.match(signed, /<s:Assertion ID="_a1"><ds:Signature/);
  const doc = readXml(signed);
  const a = doc.ids.get('_a1')!;
  const v = verifyElement(doc, a, { keys: [rsa.publicKey] });
  assert.equal(v.signatureAlgorithm, ALG.rsaSha256);
  assert.equal(textOf(childNamed(v.element, SAML, 'Subject')!), 'alice');
  assert.equal(v.signed, a);
  const root = sign(DOC, { privateKey: rsa.privateKey, after: issuer });
  assert.match(root, /<s:Issuer>idp<\/s:Issuer><ds:Signature/);
  const r = verifyDocument(root, { keys: [rsa.publicKey], after: issuer });
  assert.equal(r.element.local, 'Response');
  assert.ok(!r.canonical.includes('Signature'), 'the digest is over the content without its signature');
});

test('sign and verify: ECDSA P-256 and the SHA-384 / SHA-512 RSA variants', () => {
  const e = sign(DOC, { privateKey: ec.privateKey });
  assert.equal(verifyDocument(e, { keys: [ec.publicKey] }).signatureAlgorithm, ALG.ecdsaSha256);
  const e5 = sign(DOC, { privateKey: ec.privateKey, algorithm: 'ecdsa-sha512' });
  assert.equal(verifyDocument(e5, { keys: [ec.publicKey] }).digestAlgorithm, ALG.sha512);
  for (const algorithm of ['rsa-sha384', 'rsa-sha512'] as const) assert.match(verifyDocument(sign(DOC, { privateKey: rsa.privateKey, algorithm }), { keys: [rsa.publicKey] }).signatureAlgorithm, new RegExp(algorithm));
});

test('verification fails when the content, the SignedInfo, or the key is wrong', () => {
  const signed = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  bad(() => verifyDocument(signed.replace('>alice<', '>mallory<'), { keys: [rsa.publicKey] }), /./); // root has no signature
  const doc1 = readXml(signed.replace('>alice<', '>mallory<'));
  bad(() => verifyElement(doc1, doc1.ids.get('_a1')!, { keys: [rsa.publicKey] }), /digest does not match/);
  const doc2 = readXml(signed.replace(/(<ds:DigestValue>)(.)/, (_m, a: string, c: string) => `${a}${c === 'A' ? 'B' : 'A'}`));
  bad(() => verifyElement(doc2, doc2.ids.get('_a1')!, { keys: [rsa.publicKey] }), /digest does not match/);
  const doc3 = readXml(signed);
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  bad(() => verifyElement(doc3, doc3.ids.get('_a1')!, { keys: [other.publicKey] }), /not valid for any trusted key/);
  bad(() => verifyElement(doc3, doc3.ids.get('_a1')!, {}), /no trusted key/);
});

test('algorithm and key-type confusion are refused', () => {
  const signed = sign(DOC, { privateKey: ec.privateKey, id: '_a1' });
  const doc = readXml(signed);
  const a = doc.ids.get('_a1')!;
  bad(() => verifyElement(doc, a, { keys: [rsa.publicKey] }), /no trusted key of the right type/);
  const hmac = readXml(signed.replace(ALG.ecdsaSha256, 'http://www.w3.org/2000/09/xmldsig#hmac-sha1'));
  bad(() => verifyElement(hmac, hmac.ids.get('_a1')!, { keys: [ec.publicKey] }), /signature algorithm .* not accepted/);
  const sha1 = readXml(signed.replace(ALG.ecdsaSha256, ALG.rsaSha1));
  bad(() => verifyElement(sha1, sha1.ids.get('_a1')!, { keys: [rsa.publicKey] }), /not accepted/);
  const dsha1 = readXml(signed.replace(ALG.sha256, ALG.sha1));
  bad(() => verifyElement(dsha1, dsha1.ids.get('_a1')!, { keys: [ec.publicKey] }), /digest algorithm/);
  const c14n = readXml(signed.replace(`<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315">'));
  bad(() => verifyElement(c14n, c14n.ids.get('_a1')!, { keys: [ec.publicKey] }), /only exclusive c14n/);
  const small = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const s1k = sign(DOC, { privateKey: small.privateKey, id: '_a1' });
  const d1k = readXml(s1k);
  bad(() => verifyElement(d1k, d1k.ids.get('_a1')!, { keys: [small.publicKey] }), /not valid for any trusted key/);
  assert.doesNotThrow(() => verifyElement(d1k, d1k.ids.get('_a1')!, { keys: [small.publicKey], minRsaBits: 1024 }));
});

test('wrapping: a signature that covers a different element than the one it sits in is refused', () => {
  const signed = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  // lift the signature of _a1 into a forged assertion and point everything at the forged one
  const sigXml = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(signed)![0];
  const forged = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Issuer>idp</s:Issuer><s:Assertion ID="_evil">${sigXml}<s:Subject>mallory</s:Subject></s:Assertion><s:Assertion ID="_a1"><s:Subject>alice</s:Subject></s:Assertion></r:Response>`;
  const doc = readXml(forged);
  bad(() => verifyElement(doc, doc.ids.get('_evil')!, { keys: [rsa.publicKey] }), /does not point at the element/);
  // the genuine assertion has lost its signature, so it is not accepted either
  bad(() => verifyElement(doc, doc.ids.get('_a1')!, { keys: [rsa.publicKey] }), /is not signed/);
});

test('wrapping: moving the signed assertion elsewhere leaves the checked position unsigned', () => {
  const signed = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  const asn = /<s:Assertion ID="_a1">[\s\S]*<\/s:Assertion>/.exec(signed)![0];
  const wrapped = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Issuer>idp</s:Issuer><s:Assertion ID="_new"><s:Subject>mallory</s:Subject></s:Assertion><r:Extensions>${asn}</r:Extensions></r:Response>`;
  const doc = readXml(wrapped);
  bad(() => verifyElement(doc, doc.ids.get('_new')!, { keys: [rsa.publicKey] }), /is not signed/);
  const ok = verifyElement(doc, doc.ids.get('_a1')!, { keys: [rsa.publicKey] });
  assert.equal(ok.signed.parent?.local, 'Extensions', 'verification names exactly what was signed: callers check its position');
  assert.equal(textOf(childNamed(ok.element, SAML, 'Subject')!), 'alice');
});

test('wrapping: duplicate IDs, two signatures, extra parts and bad URIs', () => {
  bad(() => readXml('<a ID="x"><b ID="x"/></a>'), /more than once/);
  const signed = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  const sigXml = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(signed)![0];
  const two = readXml(signed.replace(sigXml, sigXml + sigXml));
  bad(() => verifyElement(two, two.ids.get('_a1')!, { keys: [rsa.publicKey] }), /more than one Signature/);
  const obj = readXml(signed.replace('</ds:Signature>', '<ds:Object><x/></ds:Object></ds:Signature>'));
  bad(() => verifyElement(obj, obj.ids.get('_a1')!, { keys: [rsa.publicKey] }), /unexpected <Object>/);
  const swapped = readXml(signed.replace(/(<ds:SignedInfo>[\s\S]*<\/ds:SignedInfo>)(<ds:SignatureValue>[^<]*<\/ds:SignatureValue>)/, '$2$1'));
  bad(() => verifyElement(swapped, swapped.ids.get('_a1')!, { keys: [rsa.publicKey] }), /SignedInfo, SignatureValue/);
  for (const uri of ['http://evil.example/x', '#xpointer(/)', '#', 'file:///etc/passwd']) {
    const d = readXml(signed.replace('URI="#_a1"', `URI="${uri}"`));
    bad(() => verifyElement(d, d.ids.get('_a1')!, { keys: [rsa.publicKey] }), /URI|xpointer/);
  }
  const missing = readXml(signed.replace('URI="#_a1"', 'URI="#nope"'));
  bad(() => verifyElement(missing, missing.ids.get('_a1')!, { keys: [rsa.publicKey] }), /not in the document/);
  const noEnv = readXml(signed.replace(`<ds:Transform Algorithm="${ALG.enveloped}"/>`, ''));
  bad(() => verifyElement(noEnv, noEnv.ids.get('_a1')!, { keys: [rsa.publicKey] }), /enveloped-signature transform is missing/);
  const xslt = readXml(signed.replace(`<ds:Transform Algorithm="${ALG.enveloped}"/>`, '<ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xslt-19991116"/>'));
  bad(() => verifyElement(xslt, xslt.ids.get('_a1')!, { keys: [rsa.publicKey] }), /transform .* not accepted/);
});

test('allowTarget permits a signature over another element of the same document, on request only', () => {
  const signed = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  const sigXml = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(signed)![0];
  const moved = readXml(`<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Issuer>idp</s:Issuer>${sigXml}<s:Assertion ID="_a1"><s:Subject>alice</s:Subject></s:Assertion></r:Response>`);
  bad(() => verifyElement(moved, moved.root, { keys: [rsa.publicKey] }), /does not point/);
  const v = verifyElement(moved, moved.root, { keys: [rsa.publicKey], allowTarget: (t) => t.local === 'Assertion' });
  assert.equal(v.signed.local, 'Assertion');
});

test('position rule: the Signature must follow Issuer', () => {
  const after = sign(DOC, { privateKey: rsa.privateKey, after: issuer });
  assert.doesNotThrow(() => verifyDocument(after, { keys: [rsa.publicKey], after: issuer }));
  const first = sign(DOC, { privateKey: rsa.privateKey });
  assert.match(first, /<r:Response[^>]*><ds:Signature/);
  bad(() => verifyDocument(first, { keys: [rsa.publicKey], after: issuer }), /required position/);
  const noIssuer = sign('<r:R xmlns:r="urn:r" ID="x"><r:A/></r:R>', { privateKey: rsa.privateKey });
  assert.doesNotThrow(() => verifyDocument(noIssuer, { keys: [rsa.publicKey], after: issuer }), 'first child when there is no Issuer');
});

test('certificates: KeyInfo is trusted only when it matches a pinned certificate; validity is checked', () => {
  const signed = sign(DOC, { privateKey: KEY, certificate: CERT });
  assert.match(signed, /<ds:X509Certificate>/);
  assert.equal(verifyDocument(signed, { certificates: [CERT] }).keyFingerprint.length, 64);
  bad(() => verifyDocument(signed, {}), /no trusted key/);
  const foreign = createPublicKey(CERT);
  bad(() => verifyDocument(signed, { keys: [ec.publicKey] }), /not valid for any trusted key/);
  assert.doesNotThrow(() => verifyDocument(signed, { keys: [foreign] }));
  bad(() => verifyDocument(signed, { certificates: [CERT], now: () => Date.parse('2200-01-01') }), /no trusted key/);
  assert.doesNotThrow(() => verifyDocument(signed, { certificates: [CERT], now: () => Date.parse('2200-01-01'), checkValidity: false }));
  // a different certificate smuggled into KeyInfo is ignored: only the pinned key counts, and it does not verify
  const swapped = readXml(signed.replace(/(<ds:X509Certificate>)[^<]*/, `$1${Buffer.from('not a cert').toString('base64')}`));
  assert.doesNotThrow(() => verifyElement(swapped, swapped.root, { certificates: [CERT] }), 'falls back to the pinned certificate');
  bad(() => verifyElement(swapped, swapped.root, { keys: [ec.publicKey] }), /not valid/);
});

test('InclusiveNamespaces PrefixList round-trips through sign and verify', () => {
  const doc = '<r:R xmlns:r="urn:r" xmlns:q="urn:q" ID="x"><r:A q:t="1">v</r:A></r:R>';
  const signed = sign(doc, { privateKey: ec.privateKey, inclusivePrefixes: ['q'] });
  assert.match(signed, /PrefixList="q"/);
  assert.doesNotThrow(() => verifyDocument(signed, { keys: [ec.publicKey] }));
  const v = verifyDocument(signed, { keys: [ec.publicKey] });
  assert.match(v.canonical, /xmlns:q="urn:q"/);
});

test('whitespace and entity forms that do not change the infoset do not break the signature', () => {
  const signed = sign('<r:R xmlns:r="urn:r" ID="x"><r:A b="1" a="2">x &amp; y</r:A></r:R>', { privateKey: rsa.privateKey });
  const rewritten = signed.replace('<r:A b="1" a="2">', "<r:A   a='2'   b=\"1\" >").replace('x &amp; y', 'x <![CDATA[&]]> y').replace(/\n/g, '\r\n');
  assert.doesNotThrow(() => verifyDocument(rewritten, { keys: [rsa.publicKey] }));
});

test('sign refuses unusable targets', () => {
  bad(() => sign(DOC, { privateKey: rsa.privateKey, id: 'nope' }), /not in the document/);
  bad(() => sign(sign(DOC, { privateKey: rsa.privateKey }), { privateKey: rsa.privateKey }), /already has a Signature/);
  bad(() => sign('<a xmlns="urn:a"/>', { privateKey: rsa.privateKey }), /no ID|empty element/);
});

void NS_DSIG;

// ---------------------------------------------------------------------------------------------------------------
// Hostile and boundary cases added by the mutation crew.

import { createHash, createSign, createVerify } from 'node:crypto';
import { BadXml } from '../dav/index.ts';
import { attr, childrenNamed, descendants, isInside, NS_EXC } from './index.ts';
import type { XEl } from './index.ts';

/** Builds a document signed in whatever odd way a test needs, so the verifier can be shown bad structure with a valid signature. */
interface Forge {
  readonly doc: string; // contains @@SIG@@ where the Signature goes
  readonly id: string;
  readonly key?: KeyObject;
  readonly ecKey?: boolean;
  readonly hash?: string;
  readonly sigAlg?: string;
  readonly digestAlg?: string;
  readonly digestHash?: string;
  readonly transforms?: string;
  readonly uri?: string | null;
  readonly cmInner?: string;
  readonly keyInfo?: string;
  readonly sigExtra?: string;
  readonly siExtra?: string;
  readonly incl?: readonly string[]; // prefix list the digest is computed with
  readonly siIncl?: readonly string[]; // prefix list SignedInfo is canonicalised with
  readonly keepSignature?: boolean; // do not exclude the Signature from the digest
  readonly fmtDigest?: (d: string) => string; // how the digest text is written, before SignedInfo is signed
}
const ENV = `<ds:Transform Algorithm="${ALG.enveloped}"/>`;
const EXC = `<ds:Transform Algorithm="${ALG.excC14n}"/>`;
const TRANSFORMS = `<ds:Transforms>${ENV}${EXC}</ds:Transforms>`;
function forge(o: Forge): string {
  const key = o.key ?? rsa.privateKey;
  const sigAlg = o.sigAlg ?? (o.ecKey ? ALG.ecdsaSha256 : ALG.rsaSha256);
  const digestAlg = o.digestAlg ?? ALG.sha256;
  const uri = o.uri === undefined ? ` URI="#${o.id}"` : o.uri === null ? '' : ` URI="${o.uri}"`;
  const build = (digest: string, sv: string) =>
    `<ds:Signature xmlns:ds="${NS_DSIG}"><ds:SignedInfo><ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">${o.cmInner ?? ''}</ds:CanonicalizationMethod><ds:SignatureMethod Algorithm="${sigAlg}"/>` +
    `<ds:Reference${uri}>${o.transforms ?? TRANSFORMS}<ds:DigestMethod Algorithm="${digestAlg}"/><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference>${o.siExtra ?? ''}</ds:SignedInfo>` +
    `<ds:SignatureValue>${sv}</ds:SignatureValue>${o.keyInfo ?? ''}${o.sigExtra ?? ''}</ds:Signature>`;
  const sigOf = (d: ReturnType<typeof readXml>) => [...descendants(d.root)].find((e) => e.ns === NS_DSIG && e.local === 'Signature')!;
  const d1 = readXml(o.doc.replace('@@SIG@@', build('AAAA', 'AAAA')));
  const canon = exclusiveC14n(d1.ids.get(o.id)!, { inclusivePrefixes: o.incl ?? [], exclude: o.keepSignature ? new Set() : new Set([sigOf(d1)]) });
  const digest = createHash(o.digestHash ?? 'sha256').update(canon, 'utf8').digest('base64');
  const withDigest = o.doc.replace('@@SIG@@', build(o.fmtDigest ? o.fmtDigest(digest) : digest, 'AAAA'));
  const d2 = readXml(withDigest);
  const si = childNamed(sigOf(d2), NS_DSIG, 'SignedInfo')!;
  const s = createSign(o.hash ?? 'sha256');
  s.update(exclusiveC14n(si, { inclusivePrefixes: o.siIncl ?? [] }), 'utf8');
  const raw = o.ecKey ? s.sign({ key, dsaEncoding: 'ieee-p1363' }) : s.sign(key);
  return withDigest.replace('<ds:SignatureValue>AAAA', `<ds:SignatureValue>${raw.toString('base64')}`);
}
const FDOC = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Issuer>idp</s:Issuer>@@SIG@@<s:Assertion ID="_a1"><s:Subject>alice</s:Subject></s:Assertion></r:Response>`;
const forged = (o: Partial<Forge> = {}) => forge({ doc: FDOC, id: '_resp', ...o });
const verifiesWith = (xml: string, o: Parameters<typeof verifyDocument>[1] = { keys: [rsa.publicKey] }) => verifyDocument(xml, o);
const shortMessage = (f: () => unknown, max: number) => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof XmlDsigError, String(e));
    assert.ok((e as Error).message.length < max, `${(e as Error).message.length} characters: ${(e as Error).message}`);
    return;
  }
  assert.fail('did not throw');
};
const text = (s: string) => textOf(readXml(`<a>${s}</a>`).root);
const certInfo = (pem: string) => `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${pem.replace(/-----[A-Z ]+-----|\s/g, '')}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>`;

test('the forge helper itself produces a document the verifier accepts', () => {
  const x = forged();
  assert.equal(verifiesWith(x).signed.local, 'Response');
  assert.equal(verifyDocument(forged({ key: ec.privateKey, ecKey: true }), { keys: [ec.publicKey] }).signatureAlgorithm, ALG.ecdsaSha256);
  assert.match(x, /URI="#_resp"/);
});

test('XmlDsigError is a BadXml with its own name', () => {
  const e = new XmlDsigError('why');
  assert.equal(e.name, 'XmlDsigError');
  assert.equal(e.message, 'the request body is not acceptable XML: why');
  assert.ok(e instanceof BadXml && e instanceof Error);
  try {
    readXml('<a');
  } catch (err) {
    assert.equal((err as Error).name, 'XmlDsigError');
  }
});

test('reader: the five predefined entities and numeric references, and exactly the characters XML allows', () => {
  assert.equal(text('&quot;&apos;&lt;&gt;&amp;'), `"'<>&`);
  assert.equal(text('&#65;&#x41;&#x1F600;&#128512;'), 'AA\u{1F600}\u{1F600}');
  for (const cp of [0x9, 0xa, 0xd, 0x20, 0x7f, 0xd7ff, 0xe000, 0xfffd, 0x10000, 0x10ffff]) {
    assert.equal(text(`&#x${cp.toString(16)};`), String.fromCodePoint(cp), cp.toString(16));
    assert.equal(text(`&#${cp};`), String.fromCodePoint(cp), String(cp));
  }
  for (const cp of [0x0, 0x1, 0x8, 0xb, 0xc, 0xe, 0x1f, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xfffe, 0xffff, 0x110000, 0xffffffff]) {
    bad(() => readXml(`<a>&#x${cp.toString(16)};</a>`), /character reference names a character XML does not allow/);
    bad(() => readXml(`<a>&#${cp};</a>`), /character reference/);
  }
  bad(() => readXml('<a>&#X41;</a>'), /bare &/);
  bad(() => readXml('<a>&#;</a>'), /bare &/);
  bad(() => readXml('<a>&#x;</a>'), /bare &/);
  bad(() => readXml('<a>&amp</a>'), /bare &/);
  bad(() => readXml('<a>&;</a>'), /bare &/);
  bad(() => readXml('<a>&nbsp;</a>'), /entity &nbsp; is not defined/);
  bad(() => readXml('<a>&#xZZ;</a>'), /bare &/);
  assert.equal(readXml('<a x="&quot;&apos;&#65;"/>').root.attrs[0]!.value, `"'A`);
});

test('reader: names must be whole valid names, with no empty prefix or local part', () => {
  for (const x of ['<1a/>', '<a$/>', '<a$b/>', '<-a/>', '<.a/>', '<a!/>', '<:a/>', '<a:/>', '<:/>', '<a:b:c xmlns:a="u"/>', '<1p:a xmlns:1p="urn:x"/>', '<a$:b xmlns:a$="u"/>']) bad(() => readXml(x), /is not an element name/);
  for (const x of ['<a $x="1"/>', '<a x$="1"/>', '<a 1x="1"/>', '<a x!="1"/>', '<a :x="1"/>', '<a p:="1" xmlns:p="u"/>', '<a 1p:x="1" xmlns:1p="urn:x"/>', '<a x:1="1" xmlns:x="u"/>']) bad(() => readXml(x), /is not an attribute name/);
  assert.equal(readXml('<é.a-b_c/>').root.local, 'é.a-b_c');
  assert.equal(readXml('<_a1/>').root.local, '_a1');
  assert.equal(readXml('<p:a xmlns:p="u" p:x="1" _y="2"/>').root.attrs.length, 2);
  shortMessage(() => readXml(`<${'1'.repeat(100)}/>`), 130);
  shortMessage(() => readXml(`<a ${'1'.repeat(100)}="1"/>`), 130);
  shortMessage(() => readXml(`<a ${'x'.repeat(100)}=1/>`), 140);
  shortMessage(() => readXml(`<a></${'b'.repeat(100)}>`), 110);
});

test('reader: attributes are separated by white space, written in full, and a quoted ">" does not end the tag', () => {
  bad(() => readXml('<a x="1"y="2"/>'), /separated by white space/);
  bad(() => readXml('<a x="1""/>'), /unclosed start tag/);
  bad(() => readXml('<a !!! x="1"/>'), /not well formed/);
  bad(() => readXml('<a x/>'), /not well formed/);
  bad(() => readXml('<a x=1/>'), /not well formed/);
  bad(() => readXml('<a x="1/>'), /unclosed start tag/);
  bad(() => readXml('<a'), /unclosed start tag/);
  bad(() => readXml('<a x="1"'), /unclosed start tag/);
  bad(() => readXml('<a xmlns="u" xmlns="v"/>'), /given twice/);
  bad(() => readXml('<a xmlns:p="u" xmlns:p="v"/>'), /given twice/);
  bad(() => readXml('<a xmlns:p="u" xmlns:q="u" p:x="1" q:x="2"/>'), /given twice/);
  assert.equal(readXml('<a x = "1"/>').root.attrs[0]!.value, '1');
  assert.equal(readXml('<a x\t=\n"1"\n\ty=\'2\'/>').root.attrs.length, 2);
  assert.equal(readXml('<a\tx="1"/>').root.attrs[0]!.value, '1');
  assert.equal(readXml('<a\nx="1"/>').root.attrs[0]!.value, '1');
  assert.equal(readXml('<a x="a>b"/>').root.attrs[0]!.value, 'a>b');
  assert.equal(readXml("<a x='a>b'/>").root.attrs[0]!.value, 'a>b');
  assert.equal(readXml('<a x="it\'s>"/>').root.attrs[0]!.value, "it's>");
  assert.equal(readXml('<a x=\'say "hi>"\'/>').root.attrs[0]!.value, 'say "hi>"');
  assert.equal(readXml('<a x=""/>').root.attrs[0]!.value, '');
  assert.equal(readXml('<a x=\'\'/>').root.attrs[0]!.value, '');
  assert.equal(readXml('<a x="&#65;\tb\nc"/>').root.attrs[0]!.value, 'A b c', 'white space after a character reference is still normalised');
  assert.equal(readXml('<a x="\t&#9;\n&#10;"/>').root.attrs[0]!.value, ' \t \n');
  assert.equal(readXml('<a x="1\r\n2\r3"/>').root.attrs[0]!.value, '1 2 3');
  shortMessage(() => readXml(`<${'a'.repeat(100)} !!!/>`), 150);
});

test('reader: namespaces are tracked, the xml prefix is built in, and declarations are checked', () => {
  assert.equal(readXml('<a/>').root.ns, '');
  assert.equal(readXml('<a xmlns="urn:d"/>').root.ns, 'urn:d');
  const d = readXml('<a xmlns="urn:d"><b xmlns=""/><c/></a>');
  assert.deepEqual(childEls(d.root).map((e) => e.ns), ['', 'urn:d']);
  assert.equal(readXml('<a xml:lang="en"/>').root.attrs[0]!.ns, 'http://www.w3.org/XML/1998/namespace');
  assert.equal(readXml('<a xmlns:xml="http://www.w3.org/XML/1998/namespace" xml:lang="en"/>').root.attrs[0]!.value, 'en');
  assert.equal(readXml('<a x="1"/>').root.attrs[0]!.ns, '', 'an unprefixed attribute is in no namespace, whatever the default is');
  assert.equal(readXml('<a xmlns="urn:d" x="1"/>').root.attrs[0]!.ns, '');
  assert.deepEqual(readXml('<a/>').root.decls, []);
  assert.deepEqual(readXml('<a xmlns="u" xmlns:p="v"/>').root.decls, [['', 'u'], ['p', 'v']]);
  bad(() => readXml('<a xmlns:xml="urn:other"/>'), /invalid namespace declaration for xml/);
  bad(() => readXml('<a xmlns:p="http://www.w3.org/XML/1998/namespace"/>'), /invalid namespace declaration for p/);
  bad(() => readXml('<a xmlns:xmlns="urn:x"/>'), /invalid namespace declaration for xmlns/);
  bad(() => readXml('<a xmlns:xmlns="http://www.w3.org/2000/xmlns/"/>'), /invalid namespace declaration for xmlns/);
  bad(() => readXml('<a xmlns:p=""/>'), /invalid namespace declaration for p/);
  bad(() => readXml('<q:a/>'), /undeclared prefix q/);
  bad(() => readXml('<a q:x="1"/>'), /undeclared prefix q/);
  bad(() => readXml('<a><b xmlns:p="u"/><c p:x="1"/></a>'), /undeclared prefix p/);
});

test('reader: limits fall exactly where they are set', () => {
  assert.equal(readXml('<a/>', { maxBytes: 4 }).root.local, 'a');
  bad(() => readXml('<a/>', { maxBytes: 3 }), /too large/);
  bad(() => readXml('<a>é</a>', { maxBytes: 8 }), /too large/);
  assert.equal(readXml('<a>é</a>', { maxBytes: 9 }).root.local, 'a');
  bad(() => readXml('<a>\u{1F600}</a>', { maxBytes: 10 }), /too large/);
  assert.equal(readXml('<a><b><c/></b></a>', { maxDepth: 3 }).root.local, 'a');
  bad(() => readXml('<a><b><c/></b></a>', { maxDepth: 2 }), /nested too deeply/);
  assert.equal(readXml('<a>'.repeat(100) + '</a>'.repeat(100)).root.local, 'a', 'a hundred levels is the default limit');
  bad(() => readXml('<a>'.repeat(101) + '</a>'.repeat(101)), /nested too deeply/);
  assert.equal(readXml('<a><b/><c/></a>', { maxNodes: 3 }).root.local, 'a');
  bad(() => readXml('<a><b/><c/><d/></a>', { maxNodes: 3 }), /too many nodes/);
  assert.equal(readXml('<a>t<b/></a>', { maxNodes: 3 }).root.local, 'a', 'text counts as a node');
  bad(() => readXml('<a>t<b/><c/></a>', { maxNodes: 3 }), /too many nodes/);
  assert.equal(readXml('<a>t</a>', { maxNodes: 2 }).root.local, 'a');
  bad(() => readXml('<a>t</a>', { maxNodes: 1 }), /too many nodes/);
  assert.equal(readXml(`<a>${'<b/>'.repeat(99_999)}</a>`).root.children.length, 99_999, 'a hundred thousand nodes is the default limit');
  bad(() => readXml(`<a>${'<b/>'.repeat(100_000)}</a>`), /too many nodes/);
  bad(() => readXml(`<a>${'x<b/>'.repeat(50_000)}</a>`), /too many nodes/);
  assert.equal(readXml('<a Id="x"/>').ids.get('x')?.local, 'a');
  bad(() => readXml('<a Id="x"><b id="x"/></a>'), /more than once/);
  bad(() => readXml('<a Id="x"><b ID="x"/></a>'), /more than once/);
  bad(() => readXml(`<a ID="${'x'.repeat(100)}"><b ID="${'x'.repeat(100)}"/></a>`), /more than once/);
  shortMessage(() => readXml(`<a ID="${'x'.repeat(100)}"><b ID="${'x'.repeat(100)}"/></a>`), 130);
  assert.equal(readXml('<a Key="x"/>', { idAttributes: ['Key'] }).ids.get('x')?.local, 'a');
  assert.equal(readXml('<a ID="x"/>', { idAttributes: ['Key'] }).ids.size, 0);
});

test('reader: line endings, declarations, comments, CDATA and white space outside the root', () => {
  assert.equal(text('x\ry'), 'x\ny');
  assert.equal(text('x\r\ny'), 'x\ny');
  assert.equal(text('x\r\n\ry'), 'x\n\ny');
  assert.equal(readXml('<a>x\ry</a>').source, '<a>x\ny</a>');
  assert.equal(readXml('<?xml version="1.0"?>\n<a/>\n').root.local, 'a');
  assert.equal(readXml('<?xml\tversion="1.0"?><a/>').root.local, 'a');
  assert.equal(readXml('  \n<a/>\n  ').root.local, 'a');
  assert.equal(readXml('<abcd e="1"/>').root.local, 'abcd', '"<?xml" is not guessed from the fifth character');
  assert.equal(readXml('<!-- before --><a/><!-- after -->').root.local, 'a');
  assert.equal(readXml('<a/>   ').root.local, 'a');
  bad(() => readXml('<?xml version="1.0"'), /unclosed XML declaration/);
  bad(() => readXml('<?xml-stylesheet href="x"?><a/>'), /processing instructions/);
  bad(() => readXml('<?xmlfoo?><a/>'), /processing instructions/);
  bad(() => readXml('<a/>tail'), /outside the root/);
  bad(() => readXml('<a/>  tail'), /outside the root/);
  bad(() => readXml('tail<a/>'), /outside the root/);
  bad(() => readXml('<a/><!-- c -->x'), /outside the root/);
  bad(() => readXml('<![CDATA[x]]><a/>'), /outside the root/);
  bad(() => readXml('<![CDATA[ ]]><a/>'), /outside the root/);
  bad(() => readXml('<a/><![CDATA[x]]>'), /outside the root/);
  bad(() => readXml(''), /no root element/);
  bad(() => readXml('<!-- only a comment -->'), /no root element/);
  bad(() => readXml('   '), /no root element/);
  bad(() => readXml('<a>'), /an element is not closed/);
  bad(() => readXml('<a><b></b>'), /an element is not closed/);
  bad(() => readXml('<a></b>'), /unexpected <\/b>/);
  bad(() => readXml('<a></a'), /unclosed end tag/);
  bad(() => readXml('<a><!-- x </a>'), /unclosed comment/);
  bad(() => readXml('<a><!--></a>'), /unclosed comment/); // the "<!-->" shape is not a complete comment
  bad(() => readXml('<a><!---></a>'), /unclosed comment/);
  bad(() => readXml('<a><!-- a -- b --></a>'), /"--" inside a comment/);
  bad(() => readXml('<a><!-- a --- --></a>'), /"--" inside a comment/);
  bad(() => readXml('<a><![CDATA[x</a>'), /unclosed CDATA/);
  assert.equal(readXml('<a><!----></a>').root.children.length, 0, 'an empty comment');
  assert.equal(readXml('<a><!-- a - b --></a>').root.children.length, 0);
  assert.equal(readXml('<a></a >').root.local, 'a', 'white space is allowed before the end of an end tag');
  assert.equal(readXml('<p:a xmlns:p="u"></p:a\n>').root.local, 'a');
  assert.equal(readXml('<a><![CDATA[]]></a>').root.children.length, 0, 'an empty CDATA section makes no text node');
  assert.equal(readXml('<a>x<![CDATA[]]>y</a>').root.children.length, 1);
  assert.equal(textOf(readXml('<a>1<!-- c -->2<![CDATA[3]]>4<!-- d -->5</a>').root), '12345');
  assert.equal(readXml('<a>1<!-- c -->2<![CDATA[3]]>4</a>').root.children.length, 1);
  assert.equal(readXml('<a/>').root.span.end, 4);
  assert.equal(readXml('<a></a>').root.span.open, 3);
  assert.equal(readXml('<a></a>').root.span.end, 7);
  bad(() => readXml('<!doctype a><a/>'), /document type/);
  bad(() => readXml('<a><![CDATA[<!ENTITY x "y">]]></a>'), /document type/);
  bad(() => readXml('<a x="<!ATTLIST"/>'), /document type/);
  bad(() => readXml('<a>\u0000</a>'), /control/);
  bad(() => readXml('<a>\u000b</a>'), /control/);
  bad(() => readXml('<a>\u001f</a>'), /control/);
  assert.equal(readXml('<a>\t\n\r </a>').root.local, 'a');
});

test('reader: DOM navigation helpers', () => {
  const d = readXml('<r xmlns:p="urn:p" xmlns:q="urn:q" a="1" p:a="2"><q:x>one</q:x><p:x>two<y>three</y></p:x><p:x>four</p:x></r>');
  const r = d.root;
  assert.equal(textOf(childNamed(r, 'urn:p', 'x')!), 'twothree', 'the first child in the right namespace, text of the whole subtree');
  assert.equal(textOf(childNamed(r, 'urn:q', 'x')!), 'one');
  assert.equal(childNamed(r, 'urn:none', 'x'), undefined);
  assert.equal(childNamed(r, 'urn:p', 'nothing'), undefined);
  assert.deepEqual(childrenNamed(r, 'urn:p', 'x').map(textOf), ['twothree', 'four']);
  assert.deepEqual(childrenNamed(r, 'urn:q', 'x').map(textOf), ['one']);
  assert.deepEqual(childrenNamed(r, 'urn:p', 'y'), []);
  assert.equal(attr(r, 'a'), '1', 'the plain attribute, not the one in a namespace');
  assert.equal(attr(readXml('<r p:a="2" xmlns:p="urn:p"/>').root, 'a'), undefined);
  assert.equal(attr(readXml('<r/>').root, 'a'), undefined);
  assert.equal(attr(readXml('<r b="2"/>').root, 'a'), undefined);
  assert.equal(textOf(readXml('<r/>').root), '');
  assert.equal(textOf(readXml('<r>a<b>c</b>d</r>').root), 'acd');
  assert.deepEqual([...descendants(r)].map((e) => e.local), ['r', 'x', 'x', 'y', 'x']);
  const y = [...descendants(r)].find((e) => e.local === 'y')!;
  const px = childNamed(r, 'urn:p', 'x')!;
  const qx = childNamed(r, 'urn:q', 'x')!;
  assert.equal(isInside(y, px), true);
  assert.equal(isInside(y, r), true);
  assert.equal(isInside(y, y), true, 'an element is inside itself');
  assert.equal(isInside(px, y), false);
  assert.equal(isInside(qx, px), false, 'a sibling is not inside');
  assert.equal(isInside(r, qx), false);
  assert.equal(isInside(y, qx), false);
});

test('exclusive c14n: sorting, escaping and namespace output in the less usual cases', () => {
  const c = (xml: string, o = {}) => exclusiveC14n(readXml(xml).root, o);
  assert.equal(c('<a c="1" b="2" a="3"/>'), '<a a="3" b="2" c="1"></a>');
  assert.equal(c('<a e="1" d="2" c="3" b="4" a="5"/>'), '<a a="5" b="4" c="3" d="2" e="1"></a>');
  assert.equal(c('<e xmlns:p="urn:2" xmlns:q="urn:1" p:a="1" q:b="2"/>'), '<e xmlns:p="urn:2" xmlns:q="urn:1" q:b="2" p:a="1"></e>', 'attributes sort by namespace URI before local name');
  assert.equal(c('<e xmlns:p="urn:1" xmlns:q="urn:2" q:a="1" p:b="2" z="3"/>'), '<e xmlns:p="urn:1" xmlns:q="urn:2" z="3" p:b="2" q:a="1"></e>');
  assert.equal(c('<z:a xmlns:z="urn:1" xmlns:m="urn:3" xmlns:b="urn:2" xmlns:d="urn:4" m:q="" b:q="" d:q=""/>'), '<z:a xmlns:b="urn:2" xmlns:d="urn:4" xmlns:m="urn:3" xmlns:z="urn:1" b:q="" m:q="" d:q=""></z:a>', 'namespace declarations sort by prefix');
  assert.equal(c('<a x="a&amp;b&#13;c&lt;d&quot;e"/>'), '<a x="a&amp;b&#xD;c&lt;d&quot;e"></a>');
  assert.equal(c('<a x="&#13;"/>'), '<a x="&#xD;"></a>');
  assert.equal(c('<a>&#13;&#10;&#9;</a>'), '<a>&#xD;\n\t</a>');
  assert.equal(c('<a><b xmlns=""/></a>'), '<a><b></b></a>', 'no default namespace is rendered, so none needs undoing');
  assert.equal(c('<a xmlns="urn:d"><b xmlns=""/></a>'), '<a xmlns="urn:d"><b xmlns=""></b></a>');
  assert.equal(c('<a xmlns="urn:d"><b/></a>'), '<a xmlns="urn:d"><b></b></a>');
  assert.equal(c('<p:a xmlns:p="urn:p" xmlns="urn:d"/>'), '<p:a xmlns:p="urn:p"></p:a>', 'an unused default namespace is not rendered');
  assert.equal(c('<a xml:lang="en" xmlns:u="urn:u"/>'), '<a xml:lang="en"></a>', 'xml: attributes keep their prefix and need no declaration');
  assert.equal(c('<a xmlns:xml="http://www.w3.org/XML/1998/namespace" xml:lang="en"/>'), '<a xml:lang="en"></a>');
  assert.equal(c('<a/>', { inclusivePrefixes: ['xml'] }), '<a></a>', 'the xml prefix is never declared');
  assert.equal(c('<a xmlns:q="urn:q"/>', { inclusivePrefixes: ['q', 'missing'] }), '<a xmlns:q="urn:q"></a>');
  assert.equal(c('<a xmlns:q="urn:q"/>', { inclusivePrefixes: ['missing'] }), '<a></a>');
  assert.equal(c('<a xmlns:q="urn:q" xmlns:r="urn:r"/>', { inclusivePrefixes: ['r', 'q'] }), '<a xmlns:q="urn:q" xmlns:r="urn:r"></a>');
  assert.equal(c('<a xmlns="urn:d" xmlns:q="urn:q"><b/></a>', { inclusivePrefixes: ['#default', 'q'] }), '<a xmlns="urn:d" xmlns:q="urn:q"><b></b></a>');
  assert.equal(c('<p:a xmlns:p="urn:p" xmlns="urn:d"><b/></p:a>', { inclusivePrefixes: ['#default'] }), '<p:a xmlns="urn:d" xmlns:p="urn:p"><b></b></p:a>');
  assert.equal(c('<a><b xmlns:q="urn:q"/></a>', { inclusivePrefixes: ['q'] }), '<a><b xmlns:q="urn:q"></b></a>');
  assert.equal(c('<a xmlns:q="urn:q"><b/></a>', { inclusivePrefixes: ['q'] }), '<a xmlns:q="urn:q"><b></b></a>', 'rendered once, not again on the child');
  assert.equal(c('<a xmlns:q="urn:q"><b xmlns:q="urn:other"/></a>', { inclusivePrefixes: ['q'] }), '<a xmlns:q="urn:q"><b xmlns:q="urn:other"></b></a>');
  const d = readXml('<a><b/><c/></a>');
  assert.equal(exclusiveC14n(d.root, { exclude: new Set([childEls(d.root)[0]!]) }), '<a><c></c></a>');
  assert.equal(exclusiveC14n(d.root, { exclude: new Set([d.root]) }), '');
});

test('algorithm tables: every accepted algorithm is accepted, SHA-1 only on request', () => {
  const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const cases: [string, string, string, KeyObject, KeyObject, boolean][] = [
    [ALG.rsaSha256, 'sha256', ALG.sha256, rsa.privateKey, rsa.publicKey, false],
    [ALG.rsaSha384, 'sha384', ALG.sha384, rsa.privateKey, rsa.publicKey, false],
    [ALG.rsaSha512, 'sha512', ALG.sha512, rsa.privateKey, rsa.publicKey, false],
    [ALG.ecdsaSha256, 'sha256', ALG.sha256, ec.privateKey, ec.publicKey, true],
    [ALG.ecdsaSha384, 'sha384', ALG.sha384, p384.privateKey, p384.publicKey, true],
    [ALG.ecdsaSha512, 'sha512', ALG.sha512, p384.privateKey, p384.publicKey, true],
  ];
  for (const [sigAlg, hash, digestAlg, priv, pub, isEc] of cases) {
    const v = verifyDocument(forged({ sigAlg, hash, digestAlg, digestHash: hash, key: priv, ecKey: isEc }), { keys: [pub] });
    assert.deepEqual([v.signatureAlgorithm, v.digestAlgorithm], [sigAlg, digestAlg]);
  }
  const sha1doc = forged({ sigAlg: ALG.rsaSha1, hash: 'sha1', digestAlg: ALG.sha1, digestHash: 'sha1' });
  const v = verifyDocument(sha1doc, { keys: [rsa.publicKey], allowSha1: true });
  assert.deepEqual([v.signatureAlgorithm, v.digestAlgorithm], [ALG.rsaSha1, ALG.sha1]);
  bad(() => verifyDocument(sha1doc, { keys: [rsa.publicKey] }), /signature algorithm .* not accepted/);
  bad(() => verifyDocument(sha1doc, { keys: [rsa.publicKey], allowSha1: false }), /not accepted/);
  const sha1digest = forged({ digestAlg: ALG.sha1, digestHash: 'sha1' });
  bad(() => verifyDocument(sha1digest, { keys: [rsa.publicKey] }), /digest algorithm .* not accepted/);
  assert.equal(verifyDocument(sha1digest, { keys: [rsa.publicKey], allowSha1: true }).digestAlgorithm, ALG.sha1);
  const sha1sig = forged({ sigAlg: ALG.rsaSha1, hash: 'sha1' });
  bad(() => verifyDocument(sha1sig, { keys: [rsa.publicKey] }), /signature algorithm/);
  assert.equal(verifyDocument(sha1sig, { keys: [rsa.publicKey], allowSha1: true }).signatureAlgorithm, ALG.rsaSha1);
  // the hash of the signature is the one the algorithm names, not whatever the digest used
  const mixed = forged({ sigAlg: ALG.rsaSha512, hash: 'sha512', digestAlg: ALG.sha256, digestHash: 'sha256' });
  assert.equal(verifyDocument(mixed, { keys: [rsa.publicKey] }).signatureAlgorithm, ALG.rsaSha512);
  const wrongHash = forged({ sigAlg: ALG.rsaSha512, hash: 'sha256' });
  bad(() => verifyDocument(wrongHash, { keys: [rsa.publicKey] }), /not valid for any trusted key/);
});

test('an ECDSA signature will not verify against an RSA key, nor an RSA signature against an EC key, whichever key is offered', () => {
  const e = forged({ key: ec.privateKey, ecKey: true });
  bad(() => verifyDocument(e, { keys: [rsa.publicKey] }), /no trusted key of the right type/);
  bad(() => verifyDocument(e, { keys: [rsa.publicKey, rsa.privateKey] }), /no trusted key of the right type/);
  const r = forged();
  bad(() => verifyDocument(r, { keys: [ec.publicKey] }), /no trusted key of the right type/);
  assert.equal(verifyDocument(r, { keys: [ec.publicKey, rsa.publicKey] }).signatureAlgorithm, ALG.rsaSha256);
  assert.equal(verifyDocument(e, { keys: [rsa.publicKey, ec.publicKey] }).signatureAlgorithm, ALG.ecdsaSha256);
  bad(() => verifyDocument(r, { keys: [generateKeyPairSync('ed25519').publicKey] }), /no trusted key of the right type/);
});

test('keys may be given as public keys, private keys or PEM text; the fingerprint is the SHA-256 of what was trusted', () => {
  const x = forged();
  const spki = rsa.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const fp = createHash('sha256').update(spki).digest('hex');
  assert.equal(verifyDocument(x, { keys: [rsa.publicKey] }).keyFingerprint, fp);
  assert.equal(verifyDocument(x, { keys: [rsa.privateKey] }).keyFingerprint, fp, 'a private key stands for its public key');
  assert.equal(verifyDocument(x, { keys: [rsa.publicKey.export({ type: 'spki', format: 'pem' }) as string] }).keyFingerprint, fp);
  assert.equal(verifyDocument(x, { keys: [rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string] }).keyFingerprint, fp);
  assert.equal(verifyDocument(x, { keys: [ec.publicKey, rsa.publicKey] }).keyFingerprint, fp, 'the first key that verifies wins, wrong ones are passed over');
  assert.equal(verifyDocument(x, { keys: [generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey, rsa.publicKey] }).keyFingerprint, fp);
  const e = forged({ key: ec.privateKey, ecKey: true });
  assert.equal(verifyDocument(e, { keys: [ec.privateKey] }).keyFingerprint.length, 64);
});

test('pinned certificates: KeyInfo selects among them, an unpinned or foreign certificate selects nothing, and validity bounds are inclusive', () => {
  const pairB = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const certB = makeCert({ subject: 'other.example.org', publicKey: pairB.publicKey, issuerKey: pairB.privateKey });
  const opts = { certificates: [CERT, certB] };
  const signedBy = (key: KeyObject, keyInfo?: string) => forged({ key, ecKey: true, ...(keyInfo ? { keyInfo } : {}) });
  assert.doesNotThrow(() => verifyDocument(signedBy(KEY_PAIR.privateKey, certInfo(CERT)), opts));
  assert.doesNotThrow(() => verifyDocument(signedBy(pairB.privateKey, certInfo(certB)), opts));
  // KeyInfo names certificate A but the signature is B's: only the certificate named is tried
  bad(() => verifyDocument(signedBy(pairB.privateKey, certInfo(CERT)), opts), /not valid for any trusted key/);
  bad(() => verifyDocument(signedBy(KEY_PAIR.privateKey, certInfo(certB)), opts), /not valid for any trusted key/);
  // with no KeyInfo every pinned certificate is a candidate
  assert.doesNotThrow(() => verifyDocument(signedBy(pairB.privateKey), opts));
  assert.doesNotThrow(() => verifyDocument(signedBy(KEY_PAIR.privateKey), opts));
  // an element called X509Certificate in another namespace names nothing
  const foreign = `<ds:KeyInfo><x:X509Certificate xmlns:x="urn:x">${certInfo(CERT).replace(/<[^>]+>/g, '')}</x:X509Certificate></ds:KeyInfo>`;
  assert.doesNotThrow(() => verifyDocument(signedBy(pairB.privateKey, foreign), opts), 'the foreign element is ignored, so every pinned certificate is tried');
  // elements that are not X509Certificate do not count, and other children of KeyInfo do not disturb the certificate
  const withName = `<ds:KeyInfo><ds:KeyName>some key</ds:KeyName>${certInfo(certB).replace('<ds:KeyInfo>', '').replace('</ds:KeyInfo>', '')}</ds:KeyInfo>`;
  assert.doesNotThrow(() => verifyDocument(signedBy(pairB.privateKey, withName), opts));
  bad(() => verifyDocument(signedBy(KEY_PAIR.privateKey, withName), opts), /not valid for any trusted key/);
  const skiOnly = `<ds:KeyInfo><ds:X509Data><ds:X509SKI>${certInfo(CERT).replace(/<[^>]+>/g, '')}</ds:X509SKI></ds:X509Data></ds:KeyInfo>`;
  assert.doesNotThrow(() => verifyDocument(signedBy(pairB.privateKey, skiOnly), opts), 'a certificate-looking value in another element names nothing');
  // a certificate that is not pinned is never trusted for its own key
  const unpinned = signedBy(pairB.privateKey, certInfo(certB));
  bad(() => verifyDocument(unpinned, { certificates: [CERT] }), /not valid for any trusted key/);
  bad(() => verifyDocument(unpinned, {}), /no trusted key/);
  assert.equal(verifyDocument(unpinned, { certificates: [CERT, certB] }).keyFingerprint, createHash('sha256').update(Buffer.from(certB.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64')).digest('hex'));
  // validity: notBefore 2020-01-01 and notAfter 2120-01-01, both inclusive
  const ok = signedBy(KEY_PAIR.privateKey, certInfo(CERT));
  const at = (iso: string) => ({ certificates: [CERT], now: () => Date.parse(iso) });
  assert.doesNotThrow(() => verifyDocument(ok, at('2020-01-01T00:00:00Z')));
  bad(() => verifyDocument(ok, at('2019-12-31T23:59:59.999Z')), /no trusted key/);
  assert.doesNotThrow(() => verifyDocument(ok, at('2120-01-01T00:00:00Z')));
  bad(() => verifyDocument(ok, at('2120-01-01T00:00:00.001Z')), /no trusted key/);
  assert.doesNotThrow(() => verifyDocument(ok, { certificates: [CERT], now: () => Date.parse('2019-01-01'), checkValidity: false }));
  assert.doesNotThrow(() => verifyDocument(ok, { certificates: [CERT], checkValidity: true }));
  bad(() => verifyDocument(ok, { certificates: [CERT], now: () => Date.parse('1999-01-01'), checkValidity: true }), /no trusted key/);
  // the key given directly is not subject to the certificate's dates
  assert.doesNotThrow(() => verifyDocument(ok, { keys: [KEY_PAIR.publicKey], now: () => Date.parse('2300-01-01') }));
  // KeyInfo with bad base64 is an error, not something to skip
  bad(() => verifyDocument(signedBy(KEY_PAIR.privateKey, '<ds:KeyInfo><ds:X509Data><ds:X509Certificate>@@@@</ds:X509Certificate></ds:X509Data></ds:KeyInfo>'), opts), /X509Certificate is not valid base64/);
  bad(() => verifyDocument(signedBy(KEY_PAIR.privateKey, '<ds:KeyInfo><ds:X509Data><ds:X509Certificate/></ds:X509Data></ds:KeyInfo>'), opts), /X509Certificate is not valid base64/);
});

test('base64 values: white space is allowed, anything else out of place is refused, and each message names the value', () => {
  const x = forged();
  const sv = /<ds:SignatureValue>([^<]*)</.exec(x)![1]!;
  const wrapped = sv.replace(/(.{64})/g, '$1\n  ');
  assert.doesNotThrow(() => verifiesWith(x.replace(sv, wrapped)), 'line-wrapped base64 is normal');
  assert.doesNotThrow(() => verifiesWith(x.replace(sv, ` \t${sv}\r\n`)));
  assert.doesNotThrow(() => verifiesWith(forged({ fmtDigest: (d) => `\n  ${d.slice(0, 10)}\r\n${d.slice(10)}\t` })), 'a digest written over several lines');
  const dv = /<ds:DigestValue>([^<]*)</.exec(x)![1]!;
  for (const [what, old] of [['SignatureValue', sv], ['DigestValue', dv]] as const) {
    const re = new RegExp(`: ${what} is not valid base64$`);
    for (const wrong of ['', ' ', '!!!!AAAA', 'AAAA!!!!', 'AA!A', 'AAAAA', 'AAA', 'A', '====', 'AA==AA==', 'AAAA=', 'A===', '=AAA', '\u00e9AAA']) {
      const doc = readXml(x.replace(`>${old}<`, `>${wrong}<`));
      assert.throws(() => verifyElement(doc, doc.root, { keys: [rsa.publicKey] }), (e: unknown) => e instanceof XmlDsigError && re.test((e as Error).message), `${what} ${JSON.stringify(wrong)}`);
    }
  }
  // a digest of the wrong length is a mismatch, not a crash
  const short = readXml(x.replace(`>${dv}<`, '>AAAA<'));
  bad(() => verifyElement(short, short.root, { keys: [rsa.publicKey] }), /digest does not match/);
  const long = readXml(x.replace(`>${dv}<`, `>${Buffer.concat([Buffer.from(dv, 'base64'), Buffer.alloc(3)]).toString('base64')}<`));
  bad(() => verifyElement(long, long.root, { keys: [rsa.publicKey] }), /digest does not match/);
  // a digest with one bit different, and the right length
  const flipped = Buffer.from(dv, 'base64');
  flipped[0]! ^= 1;
  const bit = readXml(x.replace(`>${dv}<`, `>${flipped.toString('base64')}<`));
  bad(() => verifyElement(bit, bit.root, { keys: [rsa.publicKey] }), /digest does not match/);
  // a signature of the wrong length or with a bit flipped is just not valid
  const sig = Buffer.from(sv, 'base64');
  const sflip = Buffer.from(sig);
  sflip[sflip.length - 1]! ^= 1;
  for (const v of [sflip, sig.subarray(0, sig.length - 1), Buffer.concat([sig, Buffer.from([0])]), Buffer.alloc(sig.length)]) {
    const doc = readXml(x.replace(`>${sv}<`, `>${v.toString('base64')}<`));
    bad(() => verifyElement(doc, doc.root, { keys: [rsa.publicKey] }), /signature value is not valid for any trusted key/);
  }
});

test('text from the signature that is split by comments or CDATA is joined before it is read', () => {
  const x = forged();
  const dv = /<ds:DigestValue>([^<]*)</.exec(x)![1]!;
  const split = x.replace(`>${dv}<`, `>${dv.slice(0, 8)}<!-- note -->${dv.slice(8, 20)}<![CDATA[${dv.slice(20)}]]><`);
  // SignedInfo is signed over its canonical form, which has the text joined, so the signature still holds
  assert.doesNotThrow(() => verifiesWith(split));
});

test('structure of Signature: SignedInfo, SignatureValue, then at most one KeyInfo, all in the signature namespace, nothing else', () => {
  const x = forged({ keyInfo: '<ds:KeyInfo/>' });
  assert.doesNotThrow(() => verifiesWith(x));
  const si = /<ds:SignedInfo>[\s\S]*<\/ds:SignedInfo>/.exec(x)![0];
  const sv = /<ds:SignatureValue>[^<]*<\/ds:SignatureValue>/.exec(x)![0];
  const err = (xml: string, re: RegExp) => {
    const d = readXml(xml);
    bad(() => verifyElement(d, d.root, { keys: [rsa.publicKey] }), re);
  };
  const order = /the Signature is not SignedInfo, SignatureValue, then optional KeyInfo/;
  err(x.replace(si, si + si), order);
  err(x.replace(sv, sv + sv), order);
  err(x.replace(si, ''), order);
  err(x.replace(sv, ''), order);
  err(x.replace('<ds:KeyInfo/>', '<ds:KeyInfo/><ds:KeyInfo/>'), order);
  err(x.replace(`${si}${sv}<ds:KeyInfo/>`, `${si}<ds:KeyInfo/>${sv}`), order);
  err(x.replace(`${si}${sv}`, `${sv}${si}`), order);
  err(x.replace('<ds:KeyInfo/>', '<x:KeyInfo xmlns:x="urn:x"/>'), /unexpected <KeyInfo> in the Signature/);
  err(x.replace(sv, '<x:SignatureValue xmlns:x="urn:x">AAAA</x:SignatureValue>'), /unexpected <SignatureValue>/);
  err(x.replace('<ds:KeyInfo/>', '<ds:Object/>'), /unexpected <Object> in the Signature/);
  err(x.replace('<ds:KeyInfo/>', '<ds:KeyInfo/><ds:Manifest/>'), /unexpected <Manifest>/);
});

const verifyErr = (xml: string, re: RegExp, o: Parameters<typeof verifyDocument>[1] = { keys: [rsa.publicKey] }) => bad(() => verifyDocument(xml, o), re);
const swap = (xml: string, from: string | RegExp, to: string) => {
  const out = xml.replace(from, to);
  assert.notEqual(out, xml, `nothing replaced: ${String(from)}`);
  return out;
};

test('SignedInfo: exactly a canonicalization method, a signature method and one Reference', () => {
  const x = forged();
  const cm = /<ds:CanonicalizationMethod[\s\S]*?<\/ds:CanonicalizationMethod>/.exec(x)![0];
  const sm = /<ds:SignatureMethod[^>]*\/>/.exec(x)![0];
  verifyErr(swap(x, cm, ''), /SignedInfo is malformed/);
  verifyErr(swap(x, sm, ''), /SignedInfo is malformed/);
  verifyErr(swap(x, '</ds:Reference>', '</ds:Reference><ds:Extra/>'), /SignedInfo is malformed/);
  verifyErr(swap(x, '</ds:Reference>', '</ds:Reference><x:Reference xmlns:x="urn:x"/>'), /SignedInfo is malformed/);
  verifyErr(swap(x, cm, cm + cm), /SignedInfo is malformed/);
  verifyErr(swap(x, sm, sm + sm), /SignedInfo is malformed/);
  verifyErr(swap(x, cm, `<x:CanonicalizationMethod xmlns:x="urn:x" Algorithm="${ALG.excC14n}"/>`), /SignedInfo is malformed/);
  verifyErr(swap(x, /<ds:Reference[\s\S]*<\/ds:Reference>/, ''), /exactly one Reference is required/);
  const ref = /<ds:Reference[\s\S]*<\/ds:Reference>/.exec(x)![0];
  verifyErr(swap(x, ref, ref + ref), /exactly one Reference is required/);
});

test('canonicalization and signature algorithm attributes: missing, foreign or long values are refused with a short message', () => {
  const x = forged();
  verifyErr(swap(x, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, '<ds:CanonicalizationMethod>'), /canonicalization undefined is not accepted; only exclusive c14n is/);
  verifyErr(swap(x, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315">'), /canonicalization "http:\/\/www\.w3\.org\/TR\/2001\/REC-xml-c14n-20010315" is not accepted/);
  verifyErr(swap(x, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}#WithComments">`), /not accepted/);
  verifyErr(swap(x, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n} ">`), /not accepted/);
  verifyErr(swap(x, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n.toUpperCase()}">`), /not accepted/);
  shortMessage(() => verifyDocument(swap(x, `<ds:CanonicalizationMethod Algorithm="${ALG.excC14n}">`, `<ds:CanonicalizationMethod Algorithm="urn:${'c'.repeat(300)}">`), { keys: [rsa.publicKey] }), 220);
  verifyErr(swap(x, `<ds:SignatureMethod Algorithm="${ALG.rsaSha256}"/>`, '<ds:SignatureMethod/>'), /signature algorithm "" is not accepted/);
  verifyErr(swap(x, ALG.rsaSha256, 'http://www.w3.org/2000/09/xmldsig#hmac-sha1'), /signature algorithm "http:\/\/www\.w3\.org\/2000\/09\/xmldsig#hmac-sha1" is not accepted/);
  verifyErr(swap(x, ALG.rsaSha256, 'http://www.w3.org/2001/04/xmldsig-more#hmac-sha256'), /not accepted/);
  verifyErr(swap(x, ALG.rsaSha256, 'http://www.w3.org/2000/09/xmldsig#dsa-sha1'), /not accepted/);
  verifyErr(swap(x, ALG.rsaSha256, 'none'), /not accepted/);
  shortMessage(() => verifyDocument(forged({ sigAlg: `urn:${'s'.repeat(300)}` }), { keys: [rsa.publicKey] }), 220);
  for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) verifyErr(swap(x, ALG.rsaSha256, key), /signature algorithm .* is not accepted/);
});

test('Reference: only "" or "#id" in this document, never a URL, a fragment of another resource or an xpointer', () => {
  const x = forged();
  verifyErr(swap(x, ' URI="#_resp"', ''), /the Reference URI must be "" or "#id"/);
  for (const uri of ['http://evil.example/x', 'file:///etc/passwd', '#', 'x', '_resp', 'cid:x', ' #_resp']) verifyErr(swap(x, 'URI="#_resp"', `URI="${uri}"`), /the Reference URI must be "" or "#id"/);
  for (const uri of ['##_resp', '#_RESP', '#_resp ']) verifyErr(swap(x, 'URI="#_resp"', `URI="${uri}"`), /which is not in the document/);
  for (const uri of ['#xpointer(id("_resp"))', '#xpointer(/)', '#xpointerx', '#xpointer']) verifyErr(swap(x, 'URI="#_resp"', `URI="${uri.replace(/"/g, '&quot;')}"`), /xpointer references are not accepted/);
  verifyErr(swap(x, 'URI="#_resp"', 'URI="#nope"'), /the Reference points at "#nope", which is not in the document/);
  verifyErr(swap(x, 'URI="#_resp"', 'URI="#_a1"'), /does not point at the element the Signature sits in/);
  // URI="" means the document element, which here is the element the Signature sits in
  assert.equal(verifyDocument(forged({ uri: '' }), { keys: [rsa.publicKey] }).signed.local, 'Response');
  // but not when the Signature sits in a child
  const child = forge({ doc: `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Assertion ID="_a1">@@SIG@@<s:Subject>alice</s:Subject></s:Assertion></r:Response>`, id: '_resp', uri: '' });
  const d = readXml(child);
  bad(() => verifyElement(d, d.ids.get('_a1')!, { keys: [rsa.publicKey] }), /does not point at the element the Signature sits in/);
});

test('Transforms: only enveloped-signature and exclusive c14n, each at most once, never more than two', () => {
  const t = (inner: string) => `<ds:Transforms>${inner}</ds:Transforms>`;
  const alg = (a: string | undefined) => (a === undefined ? '<ds:Transform/>' : `<ds:Transform Algorithm="${a}"/>`);
  const ok = (transforms: string) => verifyDocument(forged({ transforms }), { keys: [rsa.publicKey] });
  assert.doesNotThrow(() => ok(t(ENV)));
  assert.doesNotThrow(() => ok(t(ENV + EXC)));
  assert.doesNotThrow(() => ok(t(EXC + ENV)));
  bad(() => ok(t(EXC)), /enveloped-signature transform is missing/);
  bad(() => ok(''), /enveloped-signature transform is missing/);
  bad(() => ok(t('')), /enveloped-signature transform is missing/);
  bad(() => ok(t(ENV + ENV)), /enveloped-signature given twice/);
  bad(() => ok(t(ENV + EXC + EXC)), /too many transforms/);
  bad(() => ok(t(ENV + EXC + ENV)), /too many transforms/);
  bad(() => ok(t(ENV + ENV + ENV)), /too many transforms/);
  bad(() => ok(t(EXC + EXC)), /canonicalization given twice/);
  bad(() => ok(t(ENV + '<ds:Foo/>')), /Transforms holds something other than Transform/);
  bad(() => ok(t(ENV + '<x:Transform xmlns:x="urn:x"/>')), /Transforms holds something other than Transform/);
  bad(() => ok(t(ENV + alg('http://www.w3.org/TR/1999/REC-xslt-19991116'))), /transform "http:\/\/www\.w3\.org\/TR\/1999\/REC-xslt-19991116" is not accepted/);
  bad(() => ok(t(ENV + alg('http://www.w3.org/2000/09/xmldsig#base64'))), /not accepted/);
  bad(() => ok(t(ENV + alg('http://www.w3.org/TR/1999/REC-xpath-19991116'))), /not accepted/);
  bad(() => ok(t(ENV + alg(`${ALG.excC14n}#WithComments`))), /not accepted/);
  bad(() => ok(t(ENV + alg(undefined))), /transform undefined is not accepted/);
  shortMessage(() => ok(t(ENV + alg(`urn:${'t'.repeat(300)}`))), 200);
});

test('Transforms hold the PrefixList for the digest; stray children and wrong namespaces are not guessed at', () => {
  const doc = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" xmlns:q="urn:q" xmlns="urn:d" ID="_resp"><s:Issuer>idp</s:Issuer>@@SIG@@<s:Assertion ID="_a1">x</s:Assertion></r:Response>`;
  const f = (o: Partial<Forge>) => forge({ doc, id: '_resp', ...o });
  const withIncl = (list: string, body = '') => `<ds:Transforms>${ENV}<ds:Transform Algorithm="${ALG.excC14n}"><ec:InclusiveNamespaces xmlns:ec="${NS_EXC}" PrefixList="${list}"/>${body}</ds:Transform></ds:Transforms>`;
  const v = (x: string) => verifyDocument(x, { keys: [rsa.publicKey] });
  assert.match(v(f({ transforms: withIncl('q'), incl: ['q'] })).canonical, /xmlns:q="urn:q"/);
  assert.doesNotMatch(v(f({})).canonical, /xmlns:q/);
  assert.match(v(f({ transforms: withIncl('#default'), incl: ['#default'] })).canonical, /xmlns="urn:d"/);
  assert.doesNotMatch(v(f({})).canonical, /xmlns="urn:d"/);
  assert.match(v(f({ transforms: withIncl('  q   #default '), incl: ['q', '#default'] })).canonical, /xmlns="urn:d" xmlns:q="urn:q"/, 'extra white space is not an extra prefix');
  // with a leading space the list is still ["q"]; an empty entry would mean the default namespace as well
  const leading = v(f({ transforms: withIncl(' q'), incl: ['q'] }));
  assert.doesNotMatch(leading.canonical, /xmlns="urn:d"/);
  assert.match(leading.canonical, /xmlns:q="urn:q"/);
  const noList = `<ds:Transforms>${ENV}<ds:Transform Algorithm="${ALG.excC14n}"><ec:InclusiveNamespaces xmlns:ec="${NS_EXC}"/></ds:Transform></ds:Transforms>`;
  assert.doesNotMatch(v(f({ transforms: noList })).canonical, /xmlns:q|xmlns="urn:d"/, 'an InclusiveNamespaces with no PrefixList names nothing');
  // the list the digest was made with must be the list in the document
  bad(() => v(f({ transforms: withIncl('q'), incl: [] })), /digest does not match/);
  bad(() => v(f({ transforms: withIncl(''), incl: ['q'] })), /digest does not match/);
  // other children of a Transform are not InclusiveNamespaces and are not read as such
  assert.doesNotThrow(() => v(f({ transforms: `<ds:Transforms>${ENV}<ds:Transform Algorithm="${ALG.excC14n}"><x:Other xmlns:x="urn:x"/></ds:Transform></ds:Transforms>` })));
  const other = `<ds:Transforms>${ENV}<ds:Transform Algorithm="${ALG.excC14n}"><x:Other xmlns:x="urn:x"/><ec:InclusiveNamespaces xmlns:ec="${NS_EXC}" PrefixList="q"/></ds:Transform></ds:Transforms>`;
  assert.match(v(f({ transforms: other, incl: ['q'] })).canonical, /xmlns:q="urn:q"/, 'the InclusiveNamespaces is found among other children');
  const two = `<ds:Transforms>${ENV}<ds:Transform Algorithm="${ALG.excC14n}"><ec:InclusiveNamespaces xmlns:ec="${NS_EXC}" PrefixList="q"/><ec:InclusiveNamespaces xmlns:ec="${NS_EXC}" PrefixList="q"/></ds:Transform></ds:Transforms>`;
  bad(() => v(f({ transforms: two, incl: ['q'] })), /more than one InclusiveNamespaces/);
  const wrongNs = `<ds:Transforms>${ENV}<ds:Transform Algorithm="${ALG.excC14n}"><ec:InclusiveNamespaces xmlns:ec="urn:wrong" PrefixList="q"/></ds:Transform></ds:Transforms>`;
  bad(() => v(f({ transforms: wrongNs })), /InclusiveNamespaces is in the wrong namespace/);
  // the same rules apply to the CanonicalizationMethod that governs SignedInfo
  const cmIncl = (l: string) => `<ec:InclusiveNamespaces xmlns:ec="${NS_EXC}" PrefixList="${l}"/>`;
  assert.doesNotThrow(() => v(f({ cmInner: cmIncl('q'), siIncl: ['q'] })));
  assert.doesNotThrow(() => v(f({ cmInner: cmIncl(' q  #default'), siIncl: ['q', '#default'] })));
  bad(() => v(f({ cmInner: cmIncl('q'), siIncl: [] })), /signature value is not valid/);
  bad(() => v(f({ cmInner: cmIncl('q') + cmIncl('q'), siIncl: ['q'] })), /more than one InclusiveNamespaces/);
  bad(() => v(f({ cmInner: `<ec:InclusiveNamespaces xmlns:ec="urn:wrong" PrefixList="q"/>`, siIncl: ['q'] })), /wrong namespace/);
});

test('Reference: digest method and value are required, SHA-1 and unknown digests are refused, the message says which', () => {
  const x = forged();
  const dm = /<ds:DigestMethod[^>]*\/>/.exec(x)![0];
  const dv = /<ds:DigestValue>[^<]*<\/ds:DigestValue>/.exec(x)![0];
  verifyErr(swap(x, dm, ''), /digest algorithm "" is not accepted/);
  verifyErr(swap(x, dv, ''), /digest algorithm .* is not accepted/);
  verifyErr(swap(x, dm, '<ds:DigestMethod/>'), /digest algorithm "" is not accepted/);
  verifyErr(swap(x, dm, '<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#md5"/>'), /digest algorithm "http:\/\/www\.w3\.org\/2001\/04\/xmldsig-more#md5" is not accepted/);
  verifyErr(swap(x, dm, '<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#sha224"/>'), /not accepted/);
  for (const key of ['__proto__', 'constructor', 'toString']) verifyErr(swap(x, dm, `<ds:DigestMethod Algorithm="${key}"/>`), /not accepted/);
  shortMessage(() => verifyDocument(swap(x, dm, `<ds:DigestMethod Algorithm="urn:${'d'.repeat(300)}"/>`), { keys: [rsa.publicKey] }), 220);
  // the digest algorithm is the one named: SHA-384 and SHA-512 digests work and a SHA-256 digest labelled SHA-512 does not
  assert.doesNotThrow(() => verifiesWith(forged({ digestAlg: ALG.sha384, digestHash: 'sha384' })));
  assert.doesNotThrow(() => verifiesWith(forged({ digestAlg: ALG.sha512, digestHash: 'sha512' })));
  verifyErr(forged({ digestAlg: ALG.sha512, digestHash: 'sha256' }), /digest does not match/);
  verifyErr(forged({ digestAlg: ALG.sha256, digestHash: 'sha512' }), /digest does not match/);
});

test('the signed element must say it is enveloped if it holds the Signature', () => {
  const noEnv = `<ds:Transforms>${EXC}</ds:Transforms>`;
  verifyErr(forged({ transforms: noEnv, keepSignature: true }), /enveloped-signature transform is missing/);
  verifyErr(forged({ transforms: '', keepSignature: true }), /enveloped-signature transform is missing/);
  // a signature that does not sit inside what it signs needs no enveloped transform
  const doc = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Issuer>idp</s:Issuer>@@SIG@@<s:Assertion ID="_a1"><s:Subject>alice</s:Subject></s:Assertion></r:Response>`;
  const sep = forge({ doc, id: '_a1', transforms: noEnv, keepSignature: true });
  const d = readXml(sep);
  const allow = { keys: [rsa.publicKey], allowTarget: (t: XEl) => t.local === 'Assertion' };
  assert.equal(verifyElement(d, d.root, allow).signed.local, 'Assertion');
  const bare = forge({ doc, id: '_a1', transforms: '', keepSignature: true });
  const d2 = readXml(bare);
  assert.equal(verifyElement(d2, d2.root, allow).signed.local, 'Assertion', 'a Reference with no Transforms at all');
  const noTransforms = forge({ doc, id: '_a1', transforms: `<ds:Transforms>${EXC}</ds:Transforms>`, keepSignature: true });
  const d3 = readXml(noTransforms);
  assert.equal(verifyElement(d3, d3.root, allow).element.local, 'Assertion');
  // allowTarget sees the target and the signature, and is asked only when the target is not the element the Signature sits in
  let seen: [string, string] | undefined;
  verifyElement(d, d.root, { keys: [rsa.publicKey], allowTarget: (t, s) => ((seen = [t.local, s.local]), true) });
  assert.deepEqual(seen, ['Assertion', 'Signature']);
  seen = undefined;
  verifyDocument(forged(), { keys: [rsa.publicKey], allowTarget: (t, s) => ((seen = [t.local, s.local]), false) });
  assert.equal(seen, undefined);
  assert.throws(() => verifyElement(d, d.root, { keys: [rsa.publicKey], allowTarget: () => false }), XmlDsigError);
});

test('position of the Signature is checked against the element it must follow, by namespace and name', () => {
  const issuerAfter = { ns: 'urn:s', local: 'Issuer' };
  const at = (children: string) => forge({ doc: `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" xmlns:o="urn:o" ID="_resp">${children}</r:Response>`, id: '_resp' });
  const v = (x: string) => verifyDocument(x, { keys: [rsa.publicKey], after: issuerAfter });
  const wrong = /the Signature is not in its required position \(after Issuer\)/;
  assert.doesNotThrow(() => v(at('<s:Issuer>i</s:Issuer>@@SIG@@<s:Other/>')));
  bad(() => v(at('@@SIG@@<s:Issuer>i</s:Issuer>')), wrong);
  bad(() => v(at('<s:Issuer>i</s:Issuer><s:Other/>@@SIG@@')), wrong);
  assert.doesNotThrow(() => v(at('<s:Other/><s:Issuer>i</s:Issuer>@@SIG@@')));
  // no Issuer at all: the Signature must be first
  assert.doesNotThrow(() => v(at('@@SIG@@<s:Other/>')));
  assert.doesNotThrow(() => v(at('@@SIG@@')));
  bad(() => v(at('<s:Other/>@@SIG@@')), wrong);
  bad(() => v(at('<s:Other/>@@SIG@@<s:Other/>')), wrong);
  // an Issuer in another namespace is not the Issuer: the Signature is first, or wrong
  assert.doesNotThrow(() => v(at('@@SIG@@<o:Issuer>i</o:Issuer>')), 'no urn:s Issuer, signature first, and a decoy Issuer after it');
  bad(() => v(at('<o:Issuer>i</o:Issuer>@@SIG@@')), wrong);
  // an element in the right namespace with another name is not the Issuer either
  assert.doesNotThrow(() => v(at('@@SIG@@<s:Subject/>')));
  bad(() => v(at('<s:Subject/>@@SIG@@')), wrong);
  // the Issuer exists, so the Signature may not be first and may not follow an impostor
  bad(() => v(at('<s:Issuer>i</s:Issuer><o:Issuer>i</o:Issuer>@@SIG@@')), wrong);
  bad(() => v(at('<s:Issuer>i</s:Issuer><s:Subject/>@@SIG@@')), wrong);
  bad(() => v(at('<s:Issuer>i</s:Issuer><o:Issuer/>@@SIG@@')), wrong);
  assert.doesNotThrow(() => v(at('<o:Issuer/><s:Issuer>i</s:Issuer>@@SIG@@')));
  assert.doesNotThrow(() => verifyDocument(at('<s:Other/>@@SIG@@'), { keys: [rsa.publicKey] }), 'with no position rule, anywhere goes');
});

test('verification result: the signed element is read again from what was digested, never from the original', () => {
  const x = forged();
  const d = readXml(x);
  const v = verifyElement(d, d.root, { keys: [rsa.publicKey] });
  assert.equal(v.signed, d.root);
  assert.notEqual(v.element, v.signed);
  assert.equal(v.element.local, 'Response');
  assert.equal(v.canonical, exclusiveC14n(v.signed, { exclude: new Set(childrenNamed(v.signed, NS_DSIG, 'Signature')) }));
  assert.ok(!v.canonical.includes('Signature'));
  assert.equal(v.signatureAlgorithm, ALG.rsaSha256);
  assert.equal(v.digestAlgorithm, ALG.sha256);
  assert.equal(v.keyFingerprint, createHash('sha256').update(rsa.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).digest('hex'));
  bad(() => verifyElement(d, childEls(d.root)[0]!, { keys: [rsa.publicKey] }), /<Issuer> is not signed/);
});

test('RSA keys below the minimum size are refused, and the minimum can be set', () => {
  const small = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const x = forged({ key: small.privateKey });
  bad(() => verifyDocument(x, { keys: [small.publicKey] }), /not valid for any trusted key/);
  bad(() => verifyDocument(x, { keys: [small.publicKey], minRsaBits: 1025 }), /not valid for any trusted key/);
  assert.doesNotThrow(() => verifyDocument(x, { keys: [small.publicKey], minRsaBits: 1024 }));
  assert.doesNotThrow(() => verifyDocument(x, { keys: [small.publicKey], minRsaBits: 512 }));
  assert.doesNotThrow(() => verifyDocument(forged(), { keys: [rsa.publicKey], minRsaBits: 2048 }));
  bad(() => verifyDocument(forged(), { keys: [rsa.publicKey], minRsaBits: 2049 }), /not valid for any trusted key/);
  bad(() => verifyDocument(x, { keys: [small.publicKey, rsa.publicKey] }), /not valid for any trusted key/);
  assert.equal(verifyDocument(forged(), { keys: [small.publicKey, rsa.publicKey] }).signatureAlgorithm, ALG.rsaSha256, 'a small key is skipped, not fatal, when another key is given');
  assert.doesNotThrow(() => verifyDocument(forged({ key: ec.privateKey, ecKey: true }), { keys: [ec.publicKey], minRsaBits: 100_000 }), 'the RSA minimum does not apply to EC keys');
});

test('signing: where the Signature goes, what the Reference says, and what is left out when it is not asked for', () => {
  const plain = sign(DOC, { privateKey: rsa.privateKey });
  assert.match(plain, /<ds:CanonicalizationMethod Algorithm="http:\/\/www\.w3\.org\/2001\/10\/xml-exc-c14n#"><\/ds:CanonicalizationMethod>/, 'no InclusiveNamespaces unless asked for');
  assert.doesNotMatch(plain, /InclusiveNamespaces|PrefixList/);
  assert.match(plain, /<\/ds:SignatureValue><\/ds:Signature>/, 'no KeyInfo unless a certificate is given');
  assert.match(plain, /<ds:Reference URI="">/, 'the root, signed without naming its ID, is referenced as "the document"');
  assert.doesNotMatch(plain, /KeyInfo/);
  const noId = sign('<r:R xmlns:r="urn:r">x</r:R>', { privateKey: rsa.privateKey });
  assert.match(noId, /<ds:Reference URI="">/, 'a root with no ID is signed by URI=""');
  assert.doesNotThrow(() => verifyDocument(noId, { keys: [rsa.publicKey] }));
  const idGiven = sign('<r:R xmlns:r="urn:r" ID="top">x</r:R>', { privateKey: rsa.privateKey, id: 'top' });
  assert.match(idGiven, /URI="#top"/, 'an ID asked for by name is used even for the root');
  const idRoot = sign('<r:R xmlns:r="urn:r" ID="top">x</r:R>', { privateKey: rsa.privateKey });
  assert.match(idRoot, /URI=""/, 'a root signed without naming its ID is signed by URI=""');
  assert.match(sign(DOC, { privateKey: rsa.privateKey, id: '_a1' }), /<ds:Reference URI="#_a1">/);
  for (const attrName of ['Id', 'id']) {
    const s = sign(`<r:R xmlns:r="urn:r" xmlns:s="urn:s"><s:A ${attrName}="k1">x</s:A></r:R>`, { privateKey: rsa.privateKey, id: 'k1' });
    assert.match(s, /URI="#k1"/, attrName);
    const d = readXml(s);
    assert.doesNotThrow(() => verifyElement(d, d.ids.get('k1')!, { keys: [rsa.publicKey] }), attrName);
  }
  bad(() => sign('<r:R xmlns:r="urn:r" ID="">x</r:R>', { privateKey: rsa.privateKey, id: '' }), /the element to sign has no ID/);
  bad(() => sign('<a ID="x"/>', { privateKey: rsa.privateKey, id: 'x' }), /cannot sign an empty element written as <x\/>/);
  bad(() => sign('<a ID="x"/>', { privateKey: rsa.privateKey }), /cannot sign an empty element/);
  bad(() => sign('<a ID="x"><b ID="y"/></a>', { privateKey: rsa.privateKey, id: 'y' }), /cannot sign an empty element/);
  assert.doesNotThrow(() => sign('<a ID="x"></a>', { privateKey: rsa.privateKey, id: 'x' }));
  const emptyPair = sign('<a ID="x"></a>', { privateKey: rsa.privateKey, id: 'x' });
  assert.equal(verifyDocument(emptyPair, { keys: [rsa.publicKey] }).element.local, 'a');
  const withChild = sign('<a ID="x"><b/></a>', { privateKey: rsa.privateKey });
  assert.equal(verifyDocument(withChild, { keys: [rsa.publicKey] }).element.local, 'a');
  // the Signature goes right after the named child, and first when that child is absent or in another namespace
  const w = '<r:Response xmlns:r="urn:r" xmlns:s="urn:s" xmlns:o="urn:o" ID="_resp"><o:Issuer>decoy</o:Issuer><s:Other/><s:Issuer>idp</s:Issuer><s:Tail/></r:Response>';
  const after = sign(w, { privateKey: rsa.privateKey, after: issuer });
  assert.match(after, /<s:Issuer>idp<\/s:Issuer><ds:Signature[^>]*><ds:SignedInfo>[\s\S]*<\/ds:Signature><s:Tail\/>/, 'after the Issuer in the right namespace, not after the decoy');
  assert.doesNotThrow(() => verifyDocument(after, { keys: [rsa.publicKey], after: issuer }));
  const wrongNs = sign('<r:Response xmlns:r="urn:r" xmlns:o="urn:o" ID="_resp"><o:Issuer>decoy</o:Issuer></r:Response>', { privateKey: rsa.privateKey, after: issuer });
  assert.match(wrongNs, /ID="_resp"><ds:Signature/, 'no urn:s Issuer: first child');
  const otherLocal = sign('<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Other/></r:Response>', { privateKey: rsa.privateKey, after: issuer });
  assert.match(otherLocal, /ID="_resp"><ds:Signature/, 'a sibling in the right namespace with another name is not the Issuer');
  const absent = sign('<r:Response xmlns:r="urn:r" ID="_resp"><r:Other/></r:Response>', { privateKey: rsa.privateKey, after: issuer });
  assert.match(absent, /ID="_resp"><ds:Signature/, 'no Issuer at all');
  assert.doesNotThrow(() => verifyDocument(absent, { keys: [rsa.publicKey], after: issuer }));
});

test('signing: prefix lists are written with spaces and survive a round trip; input is read as UTF-8', () => {
  const doc = '<r:R xmlns:r="urn:r" xmlns:q="urn:q" xmlns:u="urn:u" ID="x"><r:A q:t="1" u:v="2">v</r:A></r:R>';
  const s = sign(doc, { privateKey: ec.privateKey, inclusivePrefixes: ['q', 'u'] });
  assert.match(s, /PrefixList="q u"/);
  const v = verifyDocument(s, { keys: [ec.publicKey] });
  assert.match(v.canonical, /xmlns:q="urn:q"[^>]*xmlns:u="urn:u"/);
  const uni = '<r:R xmlns:r="urn:r" ID="é1">héllo \u{1F600} 中文</r:R>';
  const su = sign(uni, { privateKey: rsa.privateKey, id: 'é1' });
  const vu = verifyDocument(su, { keys: [rsa.publicKey] });
  assert.equal(textOf(vu.element), 'héllo \u{1F600} 中文');
  assert.equal(createHash('sha256').update(vu.canonical, 'utf8').digest('base64'), /<ds:DigestValue>([^<]*)</.exec(su)![1]);
  // the digest and the signature are over UTF-8 bytes, which an independent check confirms
  const sig = /<ds:SignatureValue>([^<]*)</.exec(su)![1]!;
  const si = exclusiveC14n(childNamed(childNamed(readXml(su).root, NS_DSIG, 'Signature')!, NS_DSIG, 'SignedInfo')!);
  const check = createVerify('sha256');
  check.update(Buffer.from(si, 'utf8'));
  assert.equal(check.verify(rsa.publicKey, Buffer.from(sig, 'base64')), true);
  // a signature made by sign with each algorithm is the one named
  for (const [algorithm, uri] of [['rsa-sha256', ALG.rsaSha256], ['rsa-sha384', ALG.rsaSha384], ['rsa-sha512', ALG.rsaSha512]] as const) assert.match(sign(DOC, { privateKey: rsa.privateKey, algorithm }), new RegExp(`SignatureMethod Algorithm="${uri}"`));
  for (const [algorithm, uri, digest] of [['ecdsa-sha256', ALG.ecdsaSha256, ALG.sha256], ['ecdsa-sha384', ALG.ecdsaSha384, ALG.sha384], ['ecdsa-sha512', ALG.ecdsaSha512, ALG.sha512]] as const) {
    const e = sign(DOC, { privateKey: ec.privateKey, algorithm });
    assert.match(e, new RegExp(`SignatureMethod Algorithm="${uri}"`));
    assert.match(e, new RegExp(`DigestMethod Algorithm="${digest}"`));
    assert.equal(verifyDocument(e, { keys: [ec.publicKey] }).signatureAlgorithm, uri);
  }
  const ecDefault = sign(DOC, { privateKey: ec.privateKey });
  assert.equal(verifyDocument(ecDefault, { keys: [ec.publicKey] }).signatureAlgorithm, ALG.ecdsaSha256);
  // an EC key signing as RSA, or an RSA key signing as ECDSA, is an error of the caller, not a quiet fallback
  bad(() => sign(DOC, { privateKey: ec.privateKey, algorithm: 'rsa-sha256' }), /a ec private key cannot make a rsa-sha256 signature/);
  bad(() => sign(DOC, { privateKey: rsa.privateKey, algorithm: 'ecdsa-sha256' }), /a rsa private key cannot make a ecdsa-sha256 signature/);
  bad(() => sign(DOC, { privateKey: generateKeyPairSync('ed25519').privateKey }), /a ed25519 private key cannot make a rsa-sha256 signature/);
  bad(() => sign(DOC, { privateKey: rsa.publicKey as never }), /public key cannot make/);
});

test('wrapping: every variation on moving, copying or re-pointing the signed element is refused', () => {
  const real = sign(DOC, { privateKey: rsa.privateKey, id: '_a1' });
  const sigXml = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(real)![0];
  const keys = { keys: [rsa.publicKey] };
  const verifyId = (xml: string, id: string, o: Parameters<typeof verifyElement>[2] = keys) => {
    const d = readXml(xml);
    return verifyElement(d, d.ids.get(id)!, o);
  };
  // a copy of the signed assertion left in the document under the same ID is refused when the document is read
  const dup = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Assertion ID="_a1"><s:Subject>mallory</s:Subject></s:Assertion>${/<s:Assertion ID="_a1">[\s\S]*<\/s:Assertion>/.exec(real)![0]}</r:Response>`;
  bad(() => readXml(dup), /the ID "_a1" appears more than once/);
  // the same ID spelled with another attribute name is the same ID
  bad(() => readXml(dup.replace('<s:Assertion ID="_a1"><s:Subject>mallory', '<s:Assertion Id="_a1"><s:Subject>mallory')), /more than once/);
  bad(() => readXml(dup.replace('<s:Assertion ID="_a1"><s:Subject>mallory', '<s:Assertion id="_a1"><s:Subject>mallory')), /more than once/);
  // the signed assertion is wrapped inside a bogus one: only the inner one verifies, and the caller sees where it is
  const wrapped = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Assertion ID="_evil"><s:Subject>mallory</s:Subject><r:Extensions>${/<s:Assertion ID="_a1">[\s\S]*<\/s:Assertion>/.exec(real)![0]}</r:Extensions></s:Assertion></r:Response>`;
  bad(() => verifyId(wrapped, '_evil'), /is not signed/);
  const inner = verifyId(wrapped, '_a1');
  assert.equal(textOf(childNamed(inner.element, SAML, 'Subject')!), 'alice');
  assert.equal(inner.signed.parent?.local, 'Extensions');
  // the signature moved from the signed element into a sibling that points at it
  const sibling = `<r:Response xmlns:r="urn:r" xmlns:s="urn:s" ID="_resp"><s:Assertion ID="_a1"><s:Subject>alice</s:Subject></s:Assertion><s:Evil ID="_evil">${sigXml}</s:Evil></r:Response>`;
  bad(() => verifyId(sibling, '_evil'), /does not point at the element the Signature sits in/);
  bad(() => verifyId(sibling, '_a1'), /is not signed/);
  // the content was changed after signing: the digest no longer matches
  bad(() => verifyId(real.replace('>alice<', '>mallory<'), '_a1'), /digest does not match/);
  bad(() => verifyId(real.replace('ID="_a1"', 'ID="_a1" extra="1"'), '_a1'), /digest does not match/);
  bad(() => verifyId(real.replace('<s:Subject>', '<s:Subject>x'), '_a1'), /digest does not match/);
  bad(() => verifyId(real.replace('</s:Subject>', '</s:Subject><s:Extra/>'), '_a1'), /digest does not match/);
  // a comment placed inside a value cannot change what it means: text is joined and digested as joined
  const commented = real.replace('>alice<', '>ali<!-- x -->ce<');
  assert.equal(textOf(childNamed(verifyId(commented, '_a1').element, SAML, 'Subject')!), 'alice');
  // changing SignedInfo, even harmlessly, breaks the signature but not the digest
  bad(() => verifyId(real.replace(`<ds:Reference URI="#_a1">`, `<ds:Reference URI="#_a1" Id="r1">`), '_a1'), /signature value is not valid/);
  // pointing at another element while keeping the signed bytes: the digest is checked against the pointed-at element
  const repointed = readXml(real.replace('URI="#_a1"', 'URI="#_resp"'));
  bad(() => verifyElement(repointed, repointed.ids.get('_a1')!, keys), /does not point at the element the Signature sits in/);
  assert.throws(() => verifyElement(repointed, repointed.ids.get('_a1')!, { ...keys, allowTarget: () => true }), XmlDsigError);
  // an ID that differs only by case or by surrounding space is another ID
  bad(() => verifyId(real.replace('URI="#_a1"', 'URI="#_A1"'), '_a1'), /not in the document/);
  bad(() => verifyId(real.replace('URI="#_a1"', 'URI="# _a1"'), '_a1'), /not in the document/);
});

test('algorithm swaps and unpinned keys: the document cannot choose what it is trusted with', () => {
  const real = forged();
  // RSA to HMAC with the public key as the secret, the classic confusion
  const pub = rsa.publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const hmacDoc = real.replace(ALG.rsaSha256, 'http://www.w3.org/2000/09/xmldsig#hmac-sha1');
  verifyErr(hmacDoc, /not accepted/);
  // an unpinned key inside KeyInfo is not a key
  verifyErr(forged({ keyInfo: `<ds:KeyInfo><ds:KeyValue><ds:RSAKeyValue><ds:Modulus>AQAB</ds:Modulus><ds:Exponent>AQAB</ds:Exponent></ds:RSAKeyValue></ds:KeyValue></ds:KeyInfo>` }), /no trusted key/, {});
  verifyErr(real, /no trusted key/, {});
  verifyErr(real, /no trusted key/, { keys: [] });
  verifyErr(real, /no trusted key/, { certificates: [] });
  verifyErr(real, /no trusted key/, { keys: [], certificates: [] });
  // a certificate in KeyInfo for the attacker's own key, signed by the attacker, with a different certificate pinned
  const attacker = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const attackerCert = makeCert({ subject: 'attacker.example', publicKey: attacker.publicKey, issuerKey: attacker.privateKey });
  const forgedByAttacker = forged({ key: attacker.privateKey, ecKey: true, keyInfo: certInfo(attackerCert) });
  verifyErr(forgedByAttacker, /not valid for any trusted key/, { certificates: [CERT] });
  verifyErr(forgedByAttacker, /not valid for any trusted key/, { keys: [KEY_PAIR.publicKey] });
  verifyErr(forgedByAttacker, /no trusted key/, {});
  // a certificate "pinned" by its PEM is matched by its exact bytes, not by subject or serial
  const lookalike = makeCert({ subject: 'example.org', publicKey: attacker.publicKey, issuerKey: attacker.privateKey });
  verifyErr(forged({ key: attacker.privateKey, ecKey: true, keyInfo: certInfo(lookalike) }), /not valid for any trusted key/, { certificates: [CERT] });
  void pub;
});
