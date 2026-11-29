import assert from 'node:assert/strict';
import { X509Certificate, createHash, generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { pdf } from '../pdf/index.ts';
import {
  PdfSignError, ctx, embedSignature, issueCertificate, integer, utcTime, keySigner, name, cmsParts, oid, oidOf, octets, parseDer, parseDerPadded, prepareSignature, readDoc, pageRefs, seq, serialize, setOf, signPdf, signedBytes, textOf, textString, tlv, utf8, verifyPdf,
} from './index.ts';
import type { Der, Signer, SignOptions } from './index.ts';

type HashName = 'sha256' | 'sha384' | 'sha512';
import { test } from 'node:test';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const NOW = new Date('2026-06-15T12:00:00Z');
const SIGNED_AT = new Date('2026-06-15T11:30:00Z');
const YEAR = 365 * 86_400_000;

// Keys are made once, at run time; nothing secret is written in this file.
const rsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ecKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const ec384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
const caKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

const cert = (cn: string, k: { publicKey: KeyObject; privateKey: KeyObject }, over: { from?: Date; to?: Date; serial?: number } = {}) =>
  issueCertificate({ commonName: cn, publicKey: k.publicKey, privateKey: k.privateKey, serial: over.serial ?? 1001, notBefore: over.from ?? new Date(NOW.getTime() - YEAR), notAfter: over.to ?? new Date(NOW.getTime() + YEAR) });

const rsaCert = cert('Ana Rivera', rsaKeys);
const ecCert = cert('Bo Chen', ecKeys, { serial: 2002 });
const rsaSigner: Signer = keySigner(rsaKeys.privateKey, rsaCert);
const ecSigner: Signer = keySigner(ecKeys.privateKey, ecCert);

const base = () => pdf([{ h: 'Agreement' }, { p: 'The parties agree to the terms below.' }, { p: 'Payment is due in thirty days.' }], { title: 'Agreement', size: 'Letter' });
const opts = (over: Partial<SignOptions> = {}): SignOptions => ({ signer: rsaSigner, signingTime: SIGNED_AT, reason: 'I approve', ...over });
const verify = (b: Uint8Array, anchors: Uint8Array[] = []) => verifyPdf(b, { now: NOW, trustAnchors: anchors });
const only = (b: Uint8Array, anchors: Uint8Array[] = []) => {
  const r = verify(b, anchors);
  assert.equal(r.signatures.length, 1);
  return r.signatures[0]!;
};

/** Rewrites a DER tree, swapping every element equal to `from` for `to`, and fixing the lengths above it. */
function swapDer(node: Der, from: Uint8Array, to: Uint8Array): Uint8Array {
  if (hex(node.raw) === hex(from)) return to;
  if (!node.children.length) return node.raw;
  return tlv(node.tag, ...node.children.map((c) => swapDer(c, from, to)));
}

/** Replaces the signature value of a signed PDF with `cms`, keeping the document the same. */
function withContents(file: Uint8Array, cms: Uint8Array): Uint8Array {
  const sig = only(file);
  const [, b, c] = sig.byteRange as [number, number, number];
  const out = Buffer.from(file);
  assert.ok(cms.length * 2 <= c - b - 2, 'the replacement fits');
  out.write(Buffer.from(cms).toString('hex').toUpperCase().padEnd(c - b - 2, '0'), b + 1, 'latin1');
  return out;
}

const cmsOf = (file: Uint8Array): Der => {
  const sig = only(file);
  const [, b, c] = sig.byteRange as [number, number, number];
  return parseDerPadded(Buffer.from(Buffer.from(file).toString('latin1').slice(b + 1, c - 1), 'hex'));
};

// ---------------------------------------------------------------- DER

test('DER: the encodings are the standard ones', () => {
  assert.equal(hex(oid('1.2.840.113549.1.1.11')), '06092a864886f70d01010b');
  assert.equal(hex(oid('2.5.4.3')), '0603550403');
  assert.equal(hex(oid('2.16.840.1.101.3.4.2.1')), '0609608648016503040201');
  assert.equal(hex(integer(0)), '020100');
  assert.equal(hex(integer(127)), '02017f');
  assert.equal(hex(integer(128)), '02020080');
  assert.equal(hex(integer(65537)), '0203010001');
  assert.equal(hex(integer(Uint8Array.of(0, 0, 0xff))), '020200ff', 'leading zeros are trimmed, a high bit gets one back');
  assert.equal(hex(octets(new Uint8Array(200)).subarray(0, 3)), '0481c8');
  assert.equal(hex(octets(new Uint8Array(300)).subarray(0, 4)), '0482012c');
  assert.equal(oidOf(parseDer(oid('1.2.840.113549.1.9.16.2.47')).node), '1.2.840.113549.1.9.16.2.47');
  assert.equal(oidOf(parseDer(oid('2.999.3')).node), '2.999.3', 'a first arc of 2 can carry a large second');
  assert.throws(() => oid('3.1'), PdfSignError);
  assert.throws(() => oid('1.40'), PdfSignError);
});

test('DER: SET OF is sorted by encoding, as DER requires', () => {
  const s = setOf(integer(5), integer(1), octets(Uint8Array.of(1)));
  assert.deepEqual(parseDer(s).node.children.map((c) => hex(c.raw)), ['020101', '020105', '040101']);
});

test('DER: what is not DER is refused', () => {
  assert.throws(() => parseDer(Uint8Array.of(0x30, 0x80, 0x00, 0x00)), /indefinite/);
  assert.throws(() => parseDer(Uint8Array.of(0x04, 0x81, 0x05, 1, 2, 3, 4, 5)), /not minimal/);
  assert.throws(() => parseDer(Uint8Array.of(0x04, 0x82, 0x00, 0x05, 1, 2, 3, 4, 5)), /not minimal/);
  assert.throws(() => parseDer(Uint8Array.of(0x1f, 0x01, 0x00)), /tags above 30/);
  assert.throws(() => parseDer(Uint8Array.of(0x04, 0x05, 1, 2)), /cut short/);
  assert.throws(() => parseDer(Uint8Array.of(0x30, 0x03, 0x04, 0x05, 1)), /cut short/);
  assert.throws(() => parseDer(Uint8Array.of(0x04, 0x85, 1, 0, 0, 0, 0, 0)), /not usable/);
  let deep: Uint8Array = Uint8Array.of(0x05, 0x00);
  for (let i = 0; i < 40; i++) deep = seq(deep);
  assert.throws(() => parseDer(deep), /nested too deeply/);
  assert.throws(() => parseDerPadded(Uint8Array.of(0x05, 0x00, 0x00, 0x01)), /bytes after the end/);
  assert.equal(parseDerPadded(Uint8Array.of(0x05, 0x00, 0x00, 0x00)).tag, 0x05);
});

// ---------------------------------------------------------------- PDF objects and structure

test('PDF objects read and write back: names, strings, references, nesting', () => {
  const d = readDoc(base());
  assert.equal(d.usesXrefStream, false);
  const root = d.get((d.trailer.entries.get('Root') as { num: number }).num);
  assert.equal(serialize(root), '<</Type /Catalog /Pages 2 0 R /Lang (en)>>');
  assert.equal(serialize(name('A B#')), '/A#20B#23');
  assert.equal(serialize(textString('plain (text) \\ ok')), '(plain \\(text\\) \\\\ ok)');
  assert.equal(serialize(textString('é✓')), '<FEFF00E92713>');
  assert.equal(textOf(textString('Revisión ✓')), 'Revisión ✓');
  assert.equal(textOf(textString('abc')), 'abc');
  assert.equal(serialize([1, 2.5, true, null, [name('x')]]), '[1 2.5 true null [/x]]');
  assert.throws(() => serialize(NaN), /finite/);
});

test('the page tree and cross-reference are read from a real document', () => {
  const d = readDoc(base());
  assert.equal(pageRefs(d).length, 1);
  const many = readDoc(pdf(Array.from({ length: 80 }, (_, i) => ({ p: `Line ${i}` })), { title: 'Long' }));
  assert.ok(pageRefs(many).length >= 2);
});

test('things that are not usable PDFs are refused with a reason', () => {
  assert.throws(() => readDoc(Buffer.from('hello world, this is not a pdf at all')), /not a PDF/);
  assert.throws(() => readDoc(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n')), /no startxref/);
  const good = Buffer.from(base());
  const loop = Buffer.from(good.toString('latin1').replace(/trailer\n<< /, 'trailer\n<< /Prev ' + good.toString('latin1').match(/startxref\n(\d+)/)![1] + ' '), 'latin1'); // after the xref, so no offset moves
  assert.throws(() => readDoc(loop), /loop/);
  const enc = Buffer.from(good.toString('latin1').replace(/trailer\n<< /, 'trailer\n<< /Encrypt 9 0 R '), 'latin1');
  assert.throws(() => signPdf(enc, opts()), /encrypted/);
  const badOff = Buffer.from(good.toString('latin1').replace(/\d{10} 00000 n \n/, '0000099999 00000 n \n'), 'latin1');
  assert.throws(() => readDoc(badOff).get(1), /outside the file|no object/);
});

// ---------------------------------------------------------------- certificates

test('the certificates made here are real X.509 as node reads them', () => {
  const c = new X509Certificate(Buffer.from(rsaCert));
  assert.equal(c.subject, 'CN=Ana Rivera');
  assert.equal(c.issuer, 'CN=Ana Rivera');
  assert.equal(c.serialNumber.toUpperCase(), '03E9');
  assert.equal(c.ca, false);
  assert.equal(c.verify(rsaKeys.publicKey), true, 'self-signed: signed by its own key');
  assert.equal(c.verify(ecKeys.publicKey), false);
  assert.equal(c.keyUsage, undefined, 'node lists only extended key usage here');
  const ca = new X509Certificate(Buffer.from(issueCertificate({ commonName: 'Test Root', publicKey: caKeys.publicKey, privateKey: caKeys.privateKey, serial: 1, notBefore: new Date(0), notAfter: new Date(4e12), ca: true })));
  assert.equal(ca.ca, true);
  assert.equal(new Date(ca.validTo).getUTCFullYear() > 2049, true, 'dates after 2049 are written as generalized time');
  assert.throws(() => issueCertificate({ commonName: 'x', publicKey: rsaKeys.publicKey, serial: 1, notBefore: new Date(), notAfter: new Date() }), /private key/);
});

// ---------------------------------------------------------------- sign and verify

test('an RSA signature verifies, and the report says who, when and what was proved', () => {
  const signed = signPdf(base(), opts({ name: 'Ana Rivera', location: 'Dayton' }));
  const s = only(signed);
  assert.equal(s.valid, true, s.problems.join('; '));
  assert.equal(s.integrity, true);
  assert.equal(s.field, 'Signature1');
  assert.equal(s.profile, 'PAdES-B-B');
  assert.equal(s.coversWholeDocument, true);
  assert.equal(s.bytesAfter, 0);
  assert.equal(s.signingTime, '2026-06-15T11:30:00.000Z');
  assert.equal(s.reason, 'I approve');
  assert.equal(s.location, 'Dayton');
  assert.equal(s.signer!.subject, 'CN=Ana Rivera');
  assert.equal(s.signer!.fingerprint, new X509Certificate(Buffer.from(rsaCert)).fingerprint256);
  assert.equal(s.trust, 'self-signed');
  assert.deepEqual(s.problems, []);
});

test('the signature is an incremental update: the original bytes are untouched', () => {
  const orig = Buffer.from(base());
  const signed = Buffer.from(signPdf(orig, opts()));
  assert.ok(signed.length > orig.length + 12_000);
  assert.equal(Buffer.compare(signed.subarray(0, orig.length), orig), 0);
  const text = signed.toString('latin1');
  assert.match(text, /\/SubFilter \/ETSI\.CAdES\.detached/);
  assert.match(text, /\/SigFlags 3/);
  assert.match(text, /\/M \(D:20260615113000Z\)/);
});

test('the byte range is exact: it surrounds the signature value and nothing else', () => {
  const p = prepareSignature(base(), opts());
  const [a, b, c, d] = p.byteRange;
  assert.equal(a, 0);
  assert.equal(String.fromCharCode(p.pdf[b]!), '<');
  assert.equal(String.fromCharCode(p.pdf[c - 1]!), '>');
  assert.equal(c + d, p.pdf.length);
  assert.equal(b, p.contentsStart);
  assert.equal(c - b, 12_288 * 2 + 2);
  assert.equal(signedBytes(p).length, p.pdf.length - (c - b));
  assert.match(Buffer.from(p.pdf).toString('latin1'), new RegExp(`/ByteRange \\[0 ${String(b).padStart(10, '0')} ${String(c).padStart(10, '0')} ${String(d).padStart(10, '0')}\\]`));
});

test('ECDSA with SHA-256, and P-384 with SHA-384, verify', () => {
  const a = only(signPdf(base(), opts({ signer: ecSigner })));
  assert.equal(a.valid, true, a.problems.join('; '));
  const e384 = keySigner(ec384.privateKey, cert('Cy Dunn', ec384, { serial: 3 }));
  const b = only(signPdf(base(), opts({ signer: e384, hash: 'sha384' })));
  assert.equal(b.valid, true, b.problems.join('; '));
  const c = only(signPdf(base(), opts({ hash: 'sha512' })));
  assert.equal(c.valid, true, c.problems.join('; '));
  assert.throws(() => keySigner(generateKeyPairSync('ed25519').privateKey, rsaCert), /only RSA and ECDSA/);
});

test('RSA signatures are the same every time for the same input; ECDSA ones are not', () => {
  const x = signPdf(base(), opts());
  const y = signPdf(base(), opts());
  assert.equal(Buffer.compare(Buffer.from(x), Buffer.from(y)), 0);
  assert.notEqual(hex(signPdf(base(), opts({ signer: ecSigner }))), hex(signPdf(base(), opts({ signer: ecSigner }))));
});

test('changing any signed byte is caught', () => {
  const signed = Buffer.from(signPdf(base(), opts()));
  const at = signed.indexOf('thirty days');
  assert.ok(at > 0 && at < signed.length - 20_000 + 12_000);
  const evil = Buffer.from(signed);
  evil.write('FORTY', at, 'latin1');
  const s = only(evil);
  assert.equal(s.valid, false);
  assert.equal(s.integrity, false);
  assert.ok(s.problems.some((p) => p.includes('changed after it was signed')), s.problems.join('; '));
});

test('damage inside the signature value is caught', () => {
  const signed = Buffer.from(signPdf(base(), opts()));
  const sig = only(signed);
  const evil = Buffer.from(signed);
  const i = (sig.byteRange[1] as number) + 3000;
  evil[i] = evil[i] === 0x41 ? 0x42 : 0x41;
  const s = only(evil);
  assert.equal(s.valid, false);
  assert.equal(s.integrity, false);
});

test('a byte range widened to hide content in the gap is caught', () => {
  const signed = Buffer.from(signPdf(base(), opts()));
  const t = signed.toString('latin1');
  const m = /\/ByteRange \[0 (\d{10}) (\d{10}) (\d{10})\]/.exec(t)!;
  const widened = t.replace(m[0]!, `/ByteRange [0 ${m[1]} ${String(Number(m[2]) + 10).padStart(10, '0')} ${String(Number(m[3]) - 10).padStart(10, '0')}]`);
  const s = only(Buffer.from(widened, 'latin1'));
  assert.equal(s.valid, false);
  assert.ok(s.problems.some((p) => p.includes('more than the signature value')), s.problems.join('; '));
});

test('bad byte ranges are reported, never thrown or trusted', () => {
  const signed = Buffer.from(signPdf(base(), opts()));
  const t = signed.toString('latin1');
  const m = /\/ByteRange \[0 (\d{10}) (\d{10}) (\d{10})\]/.exec(t)!;
  // Same length as the original, so nothing after it moves.
  const swap = (inner: string) => only(Buffer.from(t.replace(m[0]!, `/ByteRange [${inner}`.padEnd(m[0]!.length - 1) + ']'), 'latin1'));
  assert.ok(swap(`5 ${m[1]} ${m[2]} ${m[3]}`).problems.some((p) => p.includes('does not start')));
  assert.ok(swap(`0 ${m[2]} ${m[1]} ${m[3]}`).problems.some((p) => p.includes('overlaps')));
  assert.ok(swap(`0 ${m[1]} ${m[2]} 9999999999`).problems.length > 0);
  assert.ok(swap('0 1 2').problems.some((p) => p.includes('four whole numbers')));
  assert.ok(swap('0 1.5 2 3').problems.some((p) => p.includes('four whole numbers')));
  assert.ok(swap('0 -1 2 3').problems.some((p) => p.includes('four whole numbers')));
});

test('bytes appended after signing leave the signature valid but say the document grew', () => {
  const signed = signPdf(base(), opts());
  const grown = Buffer.concat([signed, Buffer.from('\n% a note added later\n')]);
  const s = only(grown);
  assert.equal(s.integrity, true);
  assert.equal(s.valid, true);
  assert.equal(s.coversWholeDocument, false);
  assert.equal(s.bytesAfter, 22);
});

test('two people sign in turn: both verify, the first no longer covers the whole file', () => {
  const first = signPdf(base(), opts({ reason: 'Author' }));
  const second = signPdf(first, opts({ signer: ecSigner, reason: 'Reviewer', signingTime: new Date('2026-06-15T11:45:00Z') }));
  const r = verify(second);
  assert.deepEqual(r.signatures.map((s) => s.field).sort(), ['Signature1', 'Signature2']);
  const [one, two] = ['Signature1', 'Signature2'].map((f) => r.signatures.find((s) => s.field === f)!) as [typeof r.signatures[0], typeof r.signatures[0]];
  assert.equal(one!.valid, true, one!.problems.join('; '));
  assert.equal(two!.valid, true, two!.problems.join('; '));
  assert.equal(one!.coversWholeDocument, false);
  assert.equal(two!.coversWholeDocument, true);
  assert.ok(one!.bytesAfter > 12_000);
  assert.equal(one!.signer!.subject, 'CN=Ana Rivera');
  assert.equal(two!.signer!.subject, 'CN=Bo Chen');
});

test('a visible signature has a place on the page and a drawn appearance, with the name escaped', () => {
  const k = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const who = keySigner(k.privateKey, cert('Ana (Ops) \\ Rivera', k));
  const signed = signPdf(base(), opts({ signer: who, appearance: { rect: [72, 100, 300, 160] } }));
  const s = only(signed);
  assert.equal(s.valid, true, s.problems.join('; '));
  const t = Buffer.from(signed).toString('latin1');
  assert.match(t, /\/Rect \[72 100 300 160\]/);
  assert.match(t, /\/AP <<\/N \d+ 0 R>>/);
  assert.match(t, /\(Digitally signed by Ana \\\(Ops\\\) \\\\ Rivera\) Tj/);
  assert.match(t, /\(Date: 2026-06-15 11:30:00 UTC\) Tj/);
  assert.match(t, /\(Reason: I approve\) Tj/);
  assert.match(t, /\/BBox \[0 0 228 60\]/);
  const d = readDoc(signed);
  const page = d.get(pageRefs(d)[0]!.num) as { entries: Map<string, unknown> };
  assert.equal((page.entries.get('Annots') as unknown[]).length, 1);
});

test('an invisible signature has a zero-size widget and no appearance', () => {
  const t = Buffer.from(signPdf(base(), opts())).toString('latin1');
  assert.match(t, /\/Rect \[0 0 0 0\]/);
  assert.ok(!t.includes('/AP <<'));
});

test('custom lines, a second-page placement, and a page that does not exist', () => {
  const long = pdf(Array.from({ length: 80 }, (_, i) => ({ p: `Line ${i}` })), { title: 'Long' });
  const signed = signPdf(long, opts({ appearance: { page: 1, rect: [50, 50, 250, 90], lines: ['Approved', 'for release'] } }));
  const d = readDoc(signed);
  const pages = pageRefs(d);
  const p0 = d.get(pages[0]!.num) as { entries: Map<string, unknown> };
  const p1 = d.get(pages[1]!.num) as { entries: Map<string, unknown> };
  assert.equal(p0.entries.has('Annots'), false);
  assert.equal((p1.entries.get('Annots') as unknown[]).length, 1);
  assert.match(Buffer.from(signed).toString('latin1'), /\(Approved\) Tj/);
  assert.throws(() => signPdf(base(), opts({ appearance: { page: 5, rect: [0, 0, 1, 1] } })), /there is no page 6/);
});

test('field names: unique by default, never a duplicate when asked for one', () => {
  const one = signPdf(base(), opts({ fieldName: 'Buyer' }));
  assert.equal(only(one).field, 'Buyer');
  assert.throws(() => signPdf(one, opts({ fieldName: 'Buyer' })), /already exists/);
  assert.throws(() => signPdf(base(), opts({ fieldName: 'a.b' })), /no dots/);
  assert.throws(() => signPdf(base(), opts({ fieldName: '' })), /no dots/);
});

test('non-ASCII reasons and names survive', () => {
  const s = only(signPdf(base(), opts({ reason: 'Revisión ✓', location: 'Zürich' })));
  assert.equal(s.reason, 'Revisión ✓');
  assert.equal(s.location, 'Zürich');
});

test('signing in two steps, the way a remote signer would, gives a verifying document', () => {
  const o = opts();
  const p = prepareSignature(base(), o);
  const digest = createHash('sha256').update(signedBytes(p)).digest();
  const parts = cmsParts(o.signer, digest, 'sha256', o.signingTime);
  const signature = rsaSigner.sign(parts.signedAttributes, 'sha256');
  const done = embedSignature(p, parts.finish(signature));
  assert.equal(hex(done), hex(signPdf(base(), o)));
  assert.equal(only(done).valid, true);
});

test('a signature that does not fit its reserve is refused, and a reserve can be chosen', () => {
  const p = prepareSignature(base(), opts({ reserve: 600 }));
  const parts = cmsParts(rsaSigner, createHash('sha256').update(signedBytes(p)).digest(), 'sha256', SIGNED_AT);
  assert.throws(() => embedSignature(p, parts.finish(rsaSigner.sign(parts.signedAttributes, 'sha256'))), /reserved; prepare again/);
  assert.throws(() => prepareSignature(base(), opts({ reserve: 100 })), /512 to 1000000/);
  const roomy = signPdf(base(), opts({ reserve: 20_000 }));
  assert.equal(only(roomy).valid, true);
});

test('a chain of certificates can be embedded, and trust follows it to a root the caller names', () => {
  const caCert = issueCertificate({ commonName: 'Test Root', publicKey: caKeys.publicKey, privateKey: caKeys.privateKey, serial: 1, notBefore: new Date(NOW.getTime() - 5 * YEAR), notAfter: new Date(NOW.getTime() + 5 * YEAR), ca: true });
  const leafKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leaf = issueCertificate({ commonName: 'Dee Ellis', publicKey: leafKeys.publicKey, issuer: { commonName: 'Test Root', privateKey: caKeys.privateKey }, serial: 77, notBefore: new Date(NOW.getTime() - YEAR), notAfter: new Date(NOW.getTime() + YEAR) });
  const signer = keySigner(leafKeys.privateKey, leaf, [caCert]);
  const signed = signPdf(base(), opts({ signer }));
  assert.equal(only(signed, [caCert]).trust, 'trusted');
  assert.equal(only(signed).trust, 'untrusted', 'no anchors given: nothing is trusted');
  assert.equal(only(signed, [rsaCert]).trust, 'untrusted', 'a different root does not vouch');
  assert.equal(only(signed, [leaf]).trust, 'trusted', 'pinning the signer\'s own certificate');
  const expiredRoot = issueCertificate({ commonName: 'Test Root', publicKey: caKeys.publicKey, privateKey: caKeys.privateKey, serial: 1, notBefore: new Date(NOW.getTime() - 9 * YEAR), notAfter: new Date(NOW.getTime() - 8 * YEAR), ca: true });
  assert.equal(only(signPdf(base(), opts({ signer: keySigner(leafKeys.privateKey, leaf, [expiredRoot]) })), [expiredRoot]).trust, 'untrusted');
  const notCa = cert('Not A CA', ecKeys, { serial: 5 });
  const sneaky = issueCertificate({ commonName: 'Fi Gray', publicKey: leafKeys.publicKey, issuer: { commonName: 'Not A CA', privateKey: ecKeys.privateKey }, serial: 8, notBefore: new Date(NOW.getTime() - YEAR), notAfter: new Date(NOW.getTime() + YEAR) });
  assert.equal(only(signPdf(base(), opts({ signer: keySigner(leafKeys.privateKey, sneaky, [notCa]) })), [notCa]).trust, 'untrusted', 'an end-entity certificate cannot issue others');
});

test('the signer\'s certificate must have been valid when the document was signed', () => {
  const old = cert('Old Cert', ecKeys, { from: new Date('2020-01-01T00:00:00Z'), to: new Date('2021-01-01T00:00:00Z') });
  const s1 = only(signPdf(base(), opts({ signer: keySigner(ecKeys.privateKey, old) })));
  assert.equal(s1.valid, false);
  assert.ok(s1.problems.includes('the certificate had expired when the document was signed'));
  assert.equal(s1.integrity, true, 'the bytes and signature are fine; the certificate is the problem');
  const s2 = only(signPdf(base(), opts({ signer: keySigner(ecKeys.privateKey, cert('Future', ecKeys, { from: new Date('2027-01-01T00:00:00Z'), to: new Date('2028-01-01T00:00:00Z') })) })));
  assert.ok(s2.problems.includes('the certificate was not yet valid when the document was signed'));
  const s3 = only(signPdf(base(), opts({ signingTime: new Date('2026-06-16T12:00:00Z') })));
  assert.ok(s3.problems.includes('the signing time is in the future'));
});

test('a signature with a weak digest is refused outright', () => {
  const signed = signPdf(base(), opts());
  const sha256 = seq(oid('2.16.840.1.101.3.4.2.1'), Uint8Array.of(5, 0));
  const sha1 = seq(oid('1.3.14.3.2.26'), Uint8Array.of(5, 0));
  const forged = withContents(signed, swapDer(cmsOf(signed), sha256, sha1).slice());
  const s = only(forged);
  assert.equal(s.valid, false);
  assert.ok(s.problems.includes('SHA1 is not accepted as a signature digest'), s.problems.join('; '));
  const md5 = seq(oid('1.2.840.113549.2.5'), Uint8Array.of(5, 0));
  assert.ok(only(withContents(signed, swapDer(cmsOf(signed), sha256, md5))).problems.includes('MD5 is not accepted as a signature digest'));
  const odd = seq(oid('2.16.840.1.101.3.4.2.6'), Uint8Array.of(5, 0));
  assert.ok(only(withContents(signed, swapDer(cmsOf(signed), sha256, odd))).problems.some((p) => p.includes('is not known')));
});

test('algorithm confusion: a signature algorithm that does not fit the key is refused', () => {
  const rsaSigned = signPdf(base(), opts());
  const rsaOid = seq(oid('1.2.840.113549.1.1.11'), Uint8Array.of(5, 0));
  const ecOid = seq(oid('1.2.840.10045.4.3.2'));
  const s = only(withContents(rsaSigned, swapDer(cmsOf(rsaSigned), rsaOid, ecOid)));
  assert.equal(s.valid, false);
  assert.ok(s.problems.some((p) => p.includes('does not fit an RSA key')), s.problems.join('; '));
  const ecSigned = signPdf(base(), opts({ signer: ecSigner }));
  const t = only(withContents(ecSigned, swapDer(cmsOf(ecSigned), ecOid, rsaOid)));
  assert.ok(t.problems.some((p) => p.includes('does not fit an ECDSA key')), t.problems.join('; '));
});

test('small RSA keys are refused', () => {
  const small = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const s = only(signPdf(base(), opts({ signer: keySigner(small.privateKey, cert('Small Key', small, { serial: 9 })) })));
  assert.equal(s.valid, false);
  assert.ok(s.problems.includes('the RSA key is 1024 bits; 2048 is the least accepted'));
});

test('the signing-certificate attribute must name the certificate that signed', () => {
  const signed = signPdf(base(), opts());
  const real = octets(createHash('sha256').update(new X509Certificate(Buffer.from(rsaCert)).raw).digest());
  const s = only(withContents(signed, swapDer(cmsOf(signed), real, octets(new Uint8Array(32)))));
  assert.equal(s.valid, false);
  assert.ok(s.problems.includes('the signing-certificate attribute names a different certificate'), s.problems.join('; '));
});

test('a signature made with a different key than the certificate it names does not verify', () => {
  const liar: Signer = { ...rsaSigner, sign: (data, h) => keySigner(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, rsaCert).sign(data, h) };
  const s = only(signPdf(base(), opts({ signer: liar })));
  assert.equal(s.valid, false);
  assert.equal(s.integrity, false);
  assert.ok(s.problems.some((p) => p.includes('does not verify under')), s.problems.join('; '));
});

test('a CMS that carries its own content, or two signers, or none, is not accepted', () => {
  const signed = signPdf(base(), opts());
  const cms = cmsOf(signed);
  const sd = cms.children[1]!.children[0]!;
  const withContent = tlv(0x30, ...sd.children.map((k, i) => (i === 2 ? seq(oid('1.2.840.113549.1.7.1'), ctx0(octets(Uint8Array.of(1)))) : k.raw)));
  const wrap = (inner: Uint8Array) => seq(oid('1.2.840.113549.1.7.2'), tlv(0xa0, inner));
  assert.ok(only(withContents(signed, wrap(withContent))).problems.some((p) => p.includes('detached')));
  const noSigner = tlv(0x30, ...sd.children.map((k, i, a) => (i === a.length - 1 ? tlv(0x31) : k.raw)));
  assert.ok(only(withContents(signed, wrap(noSigner))).problems.some((p) => p.includes('no signer')));
  const two = tlv(0x30, ...sd.children.map((k, i, a) => (i === a.length - 1 ? tlv(0x31, k.children[0]!.raw, k.children[0]!.raw) : k.raw)));
  assert.ok(only(withContents(signed, wrap(two))).problems.some((p) => p.includes('more than one signer')));
  assert.ok(only(withContents(signed, seq(oid('1.2.840.113549.1.7.1')))).problems.some((p) => p.includes('not CMS SignedData')));
  assert.ok(only(withContents(signed, Uint8Array.of(0x30, 0x80, 0, 0))).problems.some((p) => p.includes('not readable')));
});

function ctx0(...c: Uint8Array[]): Uint8Array {
  return tlv(0xa0, ...c);
}

test('an unsigned form field is reported as unsigned, and a document with no fields has no signatures', () => {
  assert.deepEqual(verify(base()), { signatures: [], unsignedFields: [] });
});

// ---------------------------------------------------------------- other PDF layouts

/** A small PDF with an AcroForm that already has a text field, written as an xref table. */
function formPdf(): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] /DA (/Helv 0 Tf 0 g) >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R] /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (Name) /Rect [50 700 250 720] /P 3 0 R >>',
  ];
  let out = '%PDF-1.7\n';
  const offs = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test('an existing form is kept: its fields and widgets stay, the signature is added to them', () => {
  const signed = signPdf(formPdf(), opts({ appearance: { rect: [50, 600, 250, 650] } }));
  const d = readDoc(signed);
  const root = d.get(1) as { entries: Map<string, any> };
  const acro = root.entries.get('AcroForm');
  assert.equal(acro.entries.get('Fields').length, 2);
  assert.equal(acro.entries.get('Fields')[0].num, 5);
  assert.equal(serialize(acro.entries.get('DA')), '(/Helv 0 Tf 0 g)');
  const page = d.get(3) as { entries: Map<string, any> };
  assert.equal(page.entries.get('Annots').length, 2);
  assert.equal(only(signed).valid, true);
  assert.throws(() => signPdf(formPdf(), opts({ fieldName: 'Name' })), /already exists/);
});

/** The same document with the catalog, pages and page packed into an object stream and a Flate-compressed xref stream with a PNG predictor. */
function streamPdf(): Buffer {
  const inner = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'];
  let body = '';
  const header: string[] = [];
  for (const [i, o] of inner.entries()) {
    header.push(`${i + 1} ${body.length}`);
    body += `${o}\n`;
  }
  const head = `${header.join(' ')}\n`;
  const objstm = deflateSync(Buffer.from(head + body, 'latin1'));
  let out = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1');
  const off: Record<number, number> = {};
  const add = (n: number, text: string, bin?: Buffer) => {
    off[n] = out.length;
    out = Buffer.concat([out, Buffer.from(`${n} 0 obj\n${text}`, 'latin1'), ...(bin ? [Buffer.from('\nstream\n'), bin, Buffer.from('\nendstream')] : []), Buffer.from('\nendobj\n')]);
  };
  add(4, '<< /Length 0 >>\nstream\n\nendstream');
  add(5, `<< /Type /ObjStm /N 3 /First ${head.length} /Filter /FlateDecode /Length ${objstm.length} >>`, objstm);
  const xoff = out.length;
  // Rows of [type, field2 (3 bytes), field3 (1 byte)], PNG "Up" filtered.
  const rows = [[0, 0, 0, 0, 255], [2, 0, 0, 5, 0], [2, 0, 0, 5, 1], [2, 0, 0, 5, 2], [1, 0, off[4]! >> 8, off[4]! & 255, 0], [1, 0, off[5]! >> 8, off[5]! & 255, 0], [1, 0, xoff >> 8, xoff & 255, 0]];
  const raw: number[] = [];
  rows.forEach((r, i) => {
    raw.push(2);
    r.forEach((v, j) => raw.push((v - (i ? rows[i - 1]![j]! : 0) + 256) & 255));
  });
  const z = deflateSync(Buffer.from(raw));
  off[6] = xoff;
  out = Buffer.concat([out, Buffer.from(`6 0 obj\n<< /Type /XRef /Size 7 /W [1 3 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 5 >> /Length ${z.length} >>\nstream\n`, 'latin1'), z, Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`)]);
  return out;
}

test('xref streams, object streams and PNG predictors are read, and the update is written the same way', () => {
  const src = streamPdf();
  const d = readDoc(src);
  assert.equal(d.usesXrefStream, true);
  assert.equal(pageRefs(d).length, 1);
  assert.equal(serialize(d.get(1)), '<</Type /Catalog /Pages 2 0 R>>');
  const signed = signPdf(src, opts({ appearance: { rect: [10, 10, 200, 60] } }));
  const t = Buffer.from(signed).toString('latin1');
  assert.match(t.slice(src.length), /\/Type \/XRef/);
  assert.ok(!t.slice(src.length).includes('\ntrailer\n'), 'no classic table after a stream');
  const s = only(signed);
  assert.equal(s.valid, true, s.problems.join('; '));
  const again = signPdf(signed, opts({ signer: ecSigner, signingTime: new Date('2026-06-15T11:50:00Z') }));
  assert.deepEqual(verify(again).signatures.map((x) => x.valid), [true, true]);
});

test('a damaged compressed stream, or an unsupported filter, is refused without hanging', () => {
  const src = streamPdf();
  const bad = Buffer.from(src);
  const at = bad.indexOf('/ObjStm');
  assert.ok(at > 0);
  const cut = Buffer.from(bad.toString('latin1').replace(/(\/ObjStm[^]*?\/Length \d+ >>\nstream\n)[^]{8}/, '$1XXXXXXXX'), 'latin1');
  assert.throws(() => readDoc(cut).get(1), PdfSignError);
  const lzw = Buffer.from(src.toString('latin1').replace('/Filter /FlateDecode /Length', '/Filter /LZWDecode   /Length'), 'latin1');
  assert.throws(() => readDoc(lzw).get(1), /Flate/);
});

test('signing time and field text use the document\'s own conventions', () => {
  const t = Buffer.from(signPdf(base(), opts({ name: 'A (B)' }))).toString('latin1');
  assert.match(t, /\/Name \(A \\\(B\\\)\)/);
  assert.match(t, /\/Filter \/Adobe\.PPKLite/);
});

// ---------------------------------------------------------------- hardening: defects found by the surviving mutants

import { sign as cryptoSign } from 'node:crypto';

test('elliptic curves other than P-256, P-384 and P-521 are refused when signing and when verifying', () => {
  for (const namedCurve of ['prime192v1', 'secp224r1', 'secp256k1']) {
    const k = generateKeyPairSync('ec', { namedCurve });
    assert.throws(() => keySigner(k.privateKey, cert('Weak Curve', k)), (e: Error) => e instanceof PdfSignError && e.message === `the elliptic curve ${namedCurve} is not supported; P-256, P-384 and P-521 are`, namedCurve);
    // A signer that skips that check still gets a signature the verifier refuses.
    const rogue: Signer = { certificate: cert('Weak Curve', k), algorithm: 'ecdsa', sign: (data, hash) => cryptoSign(hash, data, k.privateKey) };
    const s = only(signPdf(base(), opts({ signer: rogue })));
    assert.equal(s.valid, false, namedCurve);
    assert.equal(s.integrity, false, 'the signature is not even checked under a curve that is not accepted');
    assert.ok(s.problems.includes(`the elliptic curve ${namedCurve} is not supported; P-256, P-384 and P-521 are`), s.problems.join('; '));
  }
  const p521 = generateKeyPairSync('ec', { namedCurve: 'secp521r1' });
  const s = only(signPdf(base(), opts({ hash: 'sha512', signer: keySigner(p521.privateKey, cert('P521', p521)) })));
  assert.equal(s.valid, true, s.problems.join('; '));
  assert.throws(() => keySigner(generateKeyPairSync('ed25519').privateKey, cert('Ed', ecKeys)), /only RSA and ECDSA/);
});

test('a PDF whose trailer has no /Size, or that has more objects than fit in a function call, can still be signed', () => {
  const t = Buffer.from(base()).toString('latin1');
  const noSize = Buffer.from(t.replace('/Size 8 ', ''), 'latin1');
  assert.ok(!noSize.toString('latin1').includes('/Size'));
  const signed = signPdf(noSize, opts());
  assert.ok(!/NaN/.test(Buffer.from(signed).toString('latin1')));
  assert.equal(only(signed).valid, true);
  const objNums = [...Buffer.from(signed).toString('latin1').matchAll(/\n(\d+) 0 obj\n<<\/Type \/(Sig|Annot)/g)].map((m) => Number(m[1]));
  assert.deepEqual(objNums, [8, 9], 'new objects are numbered after the highest in the file');

  const n = 135_000;
  const first = t.indexOf('xref\n');
  const extra = `xref\n9 ${n}\n${'0000000000 00000 f \n'.repeat(n)}trailer\n<< /Size ${n + 9} /Root 1 0 R /Prev ${first} >>\nstartxref\n${t.length}\n%%EOF\n`;
  const big = Buffer.from(t + extra, 'latin1');
  assert.equal(readDoc(big).entries.size, n + 8);
  const bigSigned = signPdf(big, opts());
  assert.equal(only(bigSigned).valid, true);
  assert.ok(Buffer.from(bigSigned).toString('latin1').includes(`\n${n + 10} 0 obj\n<</Type /Sig`), 'the new objects are numbered above the declared size');
});

// ---------------------------------------------------------------- hardening: DER, the PDF reader, cross-references

/** A classic PDF with exactly the objects given, numbered from 1; the catalog must be object 1. */
function build(objs: string[], trailerExtra = ''): Buffer {
  let out = '%PDF-1.7\n';
  const off: number[] = [];
  objs.forEach((o, i) => {
    off.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
/** A small classic PDF: catalog, pages, one page, then the objects given (from number 4). */
const mini = (extra: string[] = [], trailerExtra = ''): Buffer => build(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>', ...extra], trailerExtra);
const obj4 = (text: string) => serialize(readDoc(mini([text])).get(4));
const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof PdfSignError, String(e));
    return e.message;
  }
  return 'NO ERROR';
};

test('DER: object identifiers and integers at their edges', () => {
  assert.equal(hex(oid('0.0')), '060100');
  assert.equal(hex(oid('1.39')), '06014f');
  assert.equal(hex(oid('2.0')), '060150');
  assert.equal(hex(oid('1.3.6.1.4.1.311.21.7')), '06092b0601040182371507');
  assert.equal(hex(oid('2.5.29.19')), '0603551d13');
  assert.equal(hex(oid('1.2.0.128.16384')), '06072a008100818000');
  assert.equal(oidOf(parseDer(oid('1.2.0.128.16384')).node), '1.2.0.128.16384');
  assert.equal(oidOf(parseDer(oid('1.2.0.127.128.16383')).node), '1.2.0.127.128.16383');
  assert.equal(hex(oid('1.2.127')), '06022a7f');
  assert.equal(hex(oid('1.2.128')), '06032a8100');
  for (const bad of ['1', '', '3.0', '1.40', '0.40', '1.-1', '1.a', '1.2.-3', '1.2.x']) {
    assert.equal(refusal(() => oid(bad)), `${bad} is not an object identifier`, bad);
  }
  assert.equal(refusal(() => oidOf(parseDer(integer(5)).node)), 'expected an object identifier');
  assert.equal(refusal(() => oidOf(parseDer(Uint8Array.of(0x06, 0x00)).node)), 'expected an object identifier');
  assert.equal(refusal(() => oidOf(parseDer(Uint8Array.of(0x06, 0x02, 0x2a, 0x86)).node)), 'object identifier is cut short');
  assert.equal(oidOf(parseDer(Uint8Array.of(0x06, 0x03, 0x2a, 0x86, 0x48)).node), '1.2.840', 'a last byte without the high bit ends it');
  assert.equal(oidOf(parseDer(Uint8Array.of(0x06, 0x01, 0x4f)).node), '1.39');
  assert.equal(oidOf(parseDer(Uint8Array.of(0x06, 0x01, 0x50)).node), '2.0');
  assert.equal(oidOf(parseDer(Uint8Array.of(0x06, 0x01, 0x27)).node), '0.39');
  assert.equal(oidOf(parseDer(Uint8Array.of(0x06, 0x01, 0x28)).node), '1.0');
  assert.equal(hex(integer(255)), '020200ff');
  assert.equal(hex(integer(256)), '02020100');
  assert.equal(hex(integer(2n ** 64n)), '0209010000000000000000');
  assert.equal(hex(integer(Uint8Array.of(0x7f))), '02017f');
  assert.equal(hex(integer(Uint8Array.of(0x80))), '02020080');
  assert.equal(hex(integer(Uint8Array.of(0, 0, 0))), '020100', 'all zeros is one zero');
  assert.equal(hex(integer(Uint8Array.of(0, 1))), '020101');
  assert.equal(hex(integer(Uint8Array.of(0))), '020100');
  assert.equal(refusal(() => integer(-1)), 'only non-negative integers are written');
  assert.equal(refusal(() => integer(-1n)), 'only non-negative integers are written');
  assert.equal(hex(integer(0n)), '020100');
});

test('DER: lengths, sorting, times and nesting at their edges', () => {
  assert.equal(hex(tlv(4, new Uint8Array(127))).slice(0, 4), '047f');
  assert.equal(hex(tlv(4, new Uint8Array(128))).slice(0, 6), '048180');
  assert.equal(hex(tlv(4, new Uint8Array(255))).slice(0, 6), '0481ff');
  assert.equal(hex(tlv(4, new Uint8Array(256))).slice(0, 8), '04820100');
  assert.equal(hex(tlv(4, new Uint8Array(65_535))).slice(0, 8), '0482ffff');
  assert.equal(hex(tlv(4, new Uint8Array(65_536))).slice(0, 10), '0483010000');
  for (const n of [0, 1, 127, 128, 255, 256, 65_535, 65_536, 70_000]) {
    const parsed = parseDer(octets(new Uint8Array(n)));
    assert.deepEqual([parsed.node.content.length, parsed.used], [n, parsed.node.raw.length], String(n));
  }
  assert.throws(() => parseDer(Uint8Array.of(0x04)), /DER is cut short/);
  assert.throws(() => parseDer(Uint8Array.of()), /DER is cut short/);
  assert.equal(parseDer(Uint8Array.of(0x05, 0x00)).used, 2);
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x81, 0x7f, ...new Array(127).fill(0)))), 'DER length is not minimal', '0x81 for a length under 128');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x82, 0x00, 0x80, ...new Array(128).fill(0)))), 'DER length is not minimal', 'a leading zero length byte');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x84, 0x00, 0x00, 0x00, 0x05, 1, 2, 3, 4, 5))), 'DER length is not minimal');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x81))), 'DER length is not usable', 'a length that is itself cut short');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x82, 0x01))), 'DER length is not usable');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x85, 0, 0, 0, 0, 5))), 'DER length is not usable', 'five length bytes');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x84, 0xff, 0xff, 0xff, 0xff, 1))), 'DER is cut short', 'four length bytes are read, and a huge length is cut short');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x84, 0x01, 0x00, 0x00, 0x00))), 'DER is cut short');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x04, 0x80))), 'indefinite lengths are not DER');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x1e, 0x00))), 'NO ERROR', 'tag 30 is fine');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x3f, 0x00))), 'DER tags above 30 are not used here');
  assert.equal(refusal(() => parseDer(Uint8Array.of(0x9f, 0x00))), 'DER tags above 30 are not used here');
  const nest = (n: number) => { let d: Uint8Array = Uint8Array.of(0x05, 0x00); for (let i = 0; i < n; i++) d = seq(d); return d; };
  assert.equal(refusal(() => parseDer(nest(24))), 'NO ERROR', 'the limit is 24 levels of children');
  assert.equal(refusal(() => parseDer(nest(25))), 'DER is nested too deeply');
  assert.equal(parseDer(seq(Uint8Array.of(5, 0), Uint8Array.of(5, 0))).node.children.length, 2);
  assert.equal(parseDer(Uint8Array.of(0x04, 0x01, 0x30)).node.children.length, 0, 'only constructed tags have children');
  assert.equal(parseDer(Uint8Array.of(0xa0, 0x00)).node.children.length, 0);
  assert.equal(hex(parseDer(Uint8Array.of(0x30, 0x02, 5, 0, 9, 9)).node.raw), '30020500', 'raw is the element only');
  assert.equal(parseDer(Uint8Array.of(0x30, 0x02, 5, 0, 9, 9)).used, 4);
  assert.throws(() => parseDer(seq(Uint8Array.of(0x04, 0x05, 1))), /cut short/, 'a child that runs past its parent');
  // sorting by the whole encoding, shorter first when one is a prefix
  const s = setOf(octets(Uint8Array.of(1, 2)), octets(Uint8Array.of(1)), octets(Uint8Array.of(0, 9)), integer(300));
  assert.deepEqual(parseDer(s).node.children.map((c) => hex(c.raw)), ['0202012c', '040101', '04020009', '04020102'], 'by tag, then length, then content');
  assert.equal(hex(setOf(octets(Uint8Array.of(1, 0)), octets(Uint8Array.of(1)))), '310704010104020100', 'a prefix sorts first');
  // times
  assert.equal(Buffer.from(parseDer(utcTime(new Date('2026-06-15T11:30:05Z'))).node.content).toString(), '260615113005Z');
  assert.equal(parseDer(utcTime(new Date('2026-06-15T11:30:05Z'))).node.tag, 0x17);
  assert.equal(parseDer(utcTime(new Date('1950-01-01T00:00:00Z'))).node.tag, 0x17, '1950 is still a UTCTime');
  assert.equal(Buffer.from(parseDer(utcTime(new Date('1950-01-01T00:00:00Z'))).node.content).toString(), '500101000000Z');
  assert.equal(parseDer(utcTime(new Date('2049-12-31T23:59:59Z'))).node.tag, 0x17, '2049 is still a UTCTime');
  assert.equal(parseDer(utcTime(new Date('1949-12-31T23:59:59Z'))).node.tag, 0x18, 'before 1950: GeneralizedTime');
  assert.equal(Buffer.from(parseDer(utcTime(new Date('1949-12-31T23:59:59Z'))).node.content).toString(), '19491231235959Z');
  assert.equal(parseDer(utcTime(new Date('2050-01-01T00:00:00Z'))).node.tag, 0x18, 'from 2050: GeneralizedTime');
  assert.equal(Buffer.from(parseDer(utcTime(new Date('2050-01-01T00:00:00Z'))).node.content).toString(), '20500101000000Z');
  assert.equal(hex(utf8('é')), '0c02c3a9');
  assert.equal(hex(ctx(0, Uint8Array.of(5, 0))), 'a0020500');
  assert.equal(hex(ctx(3, Uint8Array.of(5, 0))), 'a3020500');
});

test('PDF lexer: names, numbers, references, comments and nesting', () => {
  assert.equal(obj4('/A#42C#20D'), '/ABC#20D', 'names are decoded and written back escaped');
  assert.equal(obj4('/'), '/');
  assert.equal(obj4('/Name/Other'), '/Name', 'a name ends at the next delimiter');
  assert.equal(obj4('[/a/b /c]'), '[/a /b /c]');
  assert.equal(obj4('/A#4'), '/A#234', 'a short escape is not one');
  assert.equal(obj4('/A#ZZ'), '/A#23ZZ');
  assert.equal(obj4('/A#4a'), '/AJ', 'hex digits in either case');
  assert.equal(obj4('/#41#42'), '/AB');
  assert.equal(obj4('/A#4G'), '/A#234G', 'both digits must be hex');
  assert.equal(obj4('[-5 +3 .5 4. 1.5 007 -.25 0]'), '[-5 3 0.5 4 1.5 7 -0.25 0]');
  assert.equal(obj4('[1 2]'), '[1 2]', 'two numbers are not a reference without R');
  assert.equal(obj4('[1 0 R 2 0 R]'), '[1 0 R 2 0 R]');
  assert.equal(obj4('[1 0 R]'), '[1 0 R]');
  assert.equal(refusal(() => readDoc(mini(['[1 0 X 5]'])).get(4)), '"X" is not a PDF object');
  assert.equal(refusal(() => readDoc(mini(['[1 0 X 5]'])).get(4)), '"X" is not a PDF object');
  assert.equal(obj4('[12 7 R]'), '[12 7 R]');
  assert.equal(refusal(() => readDoc(mini(['[1.5 0 R]'])).get(4)), '"R" is not a PDF object');
  assert.equal(refusal(() => readDoc(mini(['[1.5 0 R]'])).get(4)), '"R" is not a PDF object');
  assert.equal(obj4('[-1 0 R]'.replace('R', 'null')), '[-1 0 null]');
  assert.equal(obj4('[true false null]'), '[true false null]');
  assert.equal(obj4('[truex]'.replace('truex', 'true')), '[true]');
  assert.equal(refusal(() => readDoc(mini(['[truex]'])).get(4)), '"truex" is not a PDF object');
  assert.equal(refusal(() => readDoc(mini(['[nul]'])).get(4)), '"nul" is not a PDF object');
  assert.equal(refusal(() => readDoc(mini(['[12abc]'])).get(4)), '"12abc" is not a PDF object');
  assert.equal(refusal(() => readDoc(mini(['[abcdefghijklmnopqrstuvwxyz]'])).get(4)), '"abcdefghijklmnopqrst" is not a PDF object', 'twenty characters at most');
  assert.equal(refusal(() => readDoc(mini(['[1 ) 2]'])).get(4)), 'unexpected ")" in a PDF object');
  assert.equal(refusal(() => readDoc(mini(['<< /A 1 >> >>'])).get(4)), 'NO ERROR', 'text after an object is ignored');
  assert.equal(obj4('<< /A 1 /B [2 3] /C << /D (x) >> >>'), '<</A 1 /B [2 3] /C <</D (x)>>>>');
  assert.equal(obj4('<</A 1/B/C>>'), '<</A 1 /B /C>>');
  assert.equal(obj4('<< /A 1 % a comment\n /B 2 >>'), '<</A 1 /B 2>>');
  assert.equal(obj4('<< /A 1 % a comment\r /B 2 >>'), '<</A 1 /B 2>>', 'a comment ends at a carriage return');
  assert.equal(obj4('<< % a > comment\n/A 1 >>'), '<</A 1>>');
  assert.equal(obj4('[1 %c\n2]'), '[1 2]');
  assert.equal(obj4('[1\t2\f3\r4\n5\0 6 ]'), '[1 2 3 4 5 6]', 'every PDF white-space byte');
  assert.equal(obj4('<</A(x)>>'), '<</A (x)>>');
  assert.equal(obj4('<</A<78>>>'), '<</A (x)>>');
  assert.equal(obj4('<</A[1]>>'), '<</A [1]>>');
  assert.equal(obj4('<</A/B>>'), '<</A /B>>');
  assert.equal(obj4('<</A 5>>'), '<</A 5>>');
  assert.equal(obj4('<</A 5/B 6>>'), '<</A 5 /B 6>>');
  assert.equal(refusal(() => readDoc(mini(['<< 1 2 >>'])).get(4)), 'a PDF dictionary key is not a name');
  assert.equal(refusal(() => readDoc(mini(['<< (k) 2 >>'])).get(4)), 'a PDF dictionary key is not a name');
  assert.equal(readDoc(mini(['<< /A 1 /A 2 >>'])).get(4) !== null, true);
  assert.equal(obj4('<< /A 1 /A 2 >>'), '<</A 2>>', 'a repeated key: the last one');
  const arrays = (n: number) => `${'['.repeat(n)}1${']'.repeat(n)}`;
  assert.equal(refusal(() => readDoc(mini([arrays(32)])).get(4)), 'NO ERROR');
  assert.equal(refusal(() => readDoc(mini([arrays(33)])).get(4)), 'PDF objects are nested too deeply');
  const dicts = (n: number) => `${'<< /A '.repeat(n)}1${' >>'.repeat(n)}`;
  assert.equal(refusal(() => readDoc(mini([dicts(16)])).get(4)), 'NO ERROR');
  assert.equal(refusal(() => readDoc(mini([dicts(33)])).get(4)), 'PDF objects are nested too deeply');
  assert.equal(refusal(() => readDoc(mini([' '])).get(4)), '"endobj" is not a PDF object', 'an empty object body runs into endobj');
});

test('PDF lexer: literal strings with every escape, nesting and line continuation', () => {
  const str = (src: string) => {
    const o = readDoc(mini([src])).get(4) as { bytes: Uint8Array };
    return hex(o.bytes);
  };
  assert.equal(str('(abc)'), '616263');
  assert.equal(str('()'), '');
  assert.equal(str('(a(b)c)'), '6128622963', 'balanced parentheses stay');
  assert.equal(str('(a(b(c))d)'), '6128622863292964');
  assert.equal(str('(a\\(b)'), '612862');
  assert.equal(str('(a\\)b)'), '612962');
  assert.equal(str('(\\\\)'), '5c');
  assert.equal(str('(\\n\\r\\t\\b\\f)'), '0a0d09080c');
  assert.equal(str('(\\101\\102)'), '4142');
  assert.equal(str('(\\7)'), '07');
  assert.equal(str('(\\0)'), '00');
  assert.equal(str('(\\53)'), '2b');
  assert.equal(str('(\\0053)'), '0533', 'at most three octal digits');
  assert.equal(str('(\\18)'), '0138', 'an 8 ends the octal');
  assert.equal(str('(\\1a)'), '0161');
  assert.equal(str('(\\8)'), '38', '8 is not an octal digit');
  assert.equal(str('(\\9)'), '39');
  assert.equal(str('(\\/)'), '2f', '/ is just /');
  assert.equal(str('(\\400)'), '00', 'wraps to a byte');
  assert.equal(str('(\\377)'), 'ff');
  assert.equal(str('(\\q)'), '71', 'an unknown escape is the character');
  assert.equal(str('(a\\\nb)'), '6162', 'a backslash before a line feed continues the line');
  assert.equal(str('(a\\\r\nb)'), '6162', 'before CR LF');
  assert.equal(str('(a\\\rb)'), '6162', 'before a lone CR');
  assert.equal(str('(a\\\r\n\nb)'), '610a62');
  assert.equal(str('(a\nb)'), '610a62', 'a raw line break stays');
  assert.equal(str('(é)'), 'e9');
  assert.equal(refusal(() => readDoc(mini(['(abc'])).get(4)), 'a string is not closed');
  assert.equal(refusal(() => readDoc(mini(['(a(b)'])).get(4)), 'a string is not closed');
  assert.equal(refusal(() => readDoc(mini(['(a\\'])).get(4)), 'a string is not closed');
  const hexs = (src: string) => hex((readDoc(mini([src])).get(4) as { bytes: Uint8Array }).bytes);
  assert.equal(hexs('<48656C6C6F>'), '48656c6c6f');
  assert.equal(hexs('<48 65\n6C\t6C 6F>'), '48656c6c6f');
  assert.equal(hexs('<4>'), '40', 'an odd digit is followed by 0');
  assert.equal(hexs('<414>'), '4140');
  assert.equal(hexs('<>'), '');
  assert.equal(hexs('<aBcD>'), 'abcd');
  assert.equal(refusal(() => readDoc(mini(['<4G>'])).get(4)), 'a hex string has other characters in it');
  assert.equal(refusal(() => readDoc(mini(['<41%>'])).get(4)), 'a hex string has other characters in it');
  assert.equal(refusal(() => readDoc(mini(['<41 >'])).get(4)), 'NO ERROR');
  assert.equal(refusal(() => readDoc(mini(['<414'])).get(4)), 'a hex string has other characters in it', 'the next > is far away and not hex');
  assert.equal(readDoc(mini(['<</A 1>>'])).get(4) !== null, true, '<< is a dictionary, not a hex string');
});

test('PDF serialization: names, strings, numbers and nesting', () => {
  assert.equal(serialize(name('A b/c(d)e<f>g[h]i{j}k%l#m')), '/A#20b#2fc#28d#29e#3cf#3eg#5bh#5di#7bj#7dk#25l#23m');
  assert.equal(serialize(name('é')), '/#e9');
  assert.equal(serialize(name('~')), '/~');
  assert.equal(serialize(name('!')), '/!');
  assert.equal(serialize(name('\x7f')), '/#7f');
  assert.equal(serialize(name('\x1f')), '/#1f');
  assert.equal(serialize(name('')), '/');
  assert.equal(serialize({ kind: 'string', bytes: Uint8Array.of(0x1f) }), '<1F>');
  assert.equal(serialize({ kind: 'string', bytes: Uint8Array.of(0x20) }), '( )');
  assert.equal(serialize({ kind: 'string', bytes: Uint8Array.of(0x7e) }), '(~)');
  assert.equal(serialize({ kind: 'string', bytes: Uint8Array.of(0x7f) }), '<7F>');
  assert.equal(serialize({ kind: 'string', bytes: Uint8Array.of(0x80, 0x41) }), '<8041>');
  assert.equal(serialize({ kind: 'string', bytes: Uint8Array.of() }), '()');
  assert.equal(serialize({ kind: 'string', bytes: Buffer.from('a\\b(c)d') }), '(a\\\\b\\(c\\)d)');
  assert.equal(serialize({ kind: 'string', bytes: Buffer.from('a\rb') }), '<610D62>');
  assert.equal(serialize(1e21), '1e+21');
  assert.equal(serialize(0.5), '0.5');
  assert.equal(serialize(-0.00004), '0');
  assert.equal(serialize(1.23456), '1.2346');
  assert.equal(serialize(100), '100');
  assert.equal(serialize(-7), '-7');
  assert.equal(serialize(true), 'true');
  assert.equal(serialize(false), 'false');
  assert.equal(serialize(null), 'null');
  assert.equal(serialize([]), '[]');
  assert.equal(serialize({ kind: 'dict', entries: new Map() }), '<<>>');
  assert.equal(serialize({ kind: 'ref', num: 3, gen: 2 }), '3 2 R');
  assert.equal(serialize({ kind: 'ref', num: 3, gen: 0 }), '3 0 R');
  assert.equal(serialize([[1], [[2]], { kind: 'dict', entries: new Map([['A', [1]]]) }]), '[[1] [[2]] <</A [1]>>]');
  assert.throws(() => serialize(Infinity), /finite/);
  assert.throws(() => serialize([NaN]), /finite/);
  assert.equal(hex(textString('').bytes), '');
  assert.equal(hex(textString('~ ').bytes), '7e20');
  assert.equal(hex(textString('\x1f').bytes), 'feff001f', 'a control character makes it UTF-16');
  assert.equal(hex(textString('\x7f').bytes), 'feff007f');
  assert.equal(hex(textString('€').bytes), 'feff20ac');
  assert.equal(hex(textString('😀').bytes), 'feffd83dde00');
  assert.equal(textOf(textString('😀')), '😀');
  assert.equal(textOf(null), null);
  assert.equal(textOf(5), null);
  assert.equal(textOf(name('x')), null);
  assert.equal(textOf({ kind: 'string', bytes: Uint8Array.of(0xfe) }), 'þ', 'a lone 0xFE is Latin-1');
  assert.equal(textOf({ kind: 'string', bytes: Uint8Array.of(0xff, 0xfe, 0x41) }), 'ÿþA', 'only FE FF is a byte order mark');
  assert.equal(textOf({ kind: 'string', bytes: Uint8Array.of(0xfe, 0xfe, 0x41) }), 'þþA');
  assert.equal(textOf({ kind: 'string', bytes: Uint8Array.of(0xe9) }), 'é');
  assert.equal(textOf({ kind: 'string', bytes: Uint8Array.of(0xfe, 0xff, 0x00, 0x41) }), 'A');
  assert.equal(textOf({ kind: 'string', bytes: Uint8Array.of(0xfe, 0xff) }), '');
  assert.equal(textOf(undefined), null);
});

/** Appends an incremental update that writes the given objects (number → body) and nothing else. */
function appendUpdate(file: Uint8Array, objects: Record<number, string>): Buffer {
  const d = readDoc(file);
  let out = Buffer.from(file).toString('latin1');
  if (!out.endsWith('\n')) out += '\n';
  const at: Record<number, number> = {};
  for (const [n, body] of Object.entries(objects)) {
    at[Number(n)] = out.length;
    out += `${n} 0 obj\n${body}\nendobj\n`;
  }
  const x = out.length;
  const nums = Object.keys(at).map(Number).sort((a, b) => a - b);
  out += `xref\n${nums.map((n) => `${n} 1\n${String(at[n]).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${Number(d.trailer.entries.get('Size'))} /Root ${(d.trailer.entries.get('Root') as { num: number }).num} 0 R /Prev ${d.lastXref} >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
/** The text of an indirect object as written in the file (after its "N 0 obj" line, before "endobj"). */
function objectText(file: Uint8Array, num: number): string {
  const t = Buffer.from(file).toString('latin1');
  const i = t.lastIndexOf(`\n${num} 0 obj\n`);
  const start = i + `\n${num} 0 obj\n`.length;
  return t.slice(start, t.indexOf('\nendobj', start));
}
const sigNumOf = (file: Uint8Array) => Number(/\n(\d+) 0 obj\n<<\/Type \/Sig/.exec(Buffer.from(file).toString('latin1'))![1]);

test('shadow attacks: rewriting the signature dictionary in an update cannot change what the report says, and cannot keep it valid', () => {
  const signed = signPdf(base(), opts({ reason: 'I approve', location: 'Dayton' }));
  const num = sigNumOf(signed);
  const dictText = objectText(signed, num);
  assert.ok(dictText.includes('/Reason (I approve)'));
  const honest = only(signed);
  assert.deepEqual([honest.reason, honest.location, honest.profile, honest.valid], ['I approve', 'Dayton', 'PAdES-B-B', true]);
  for (const [from, to] of [['/Reason (I approve)', '/Reason (Fine print waived)'], ['/Location (Dayton)', '/Location (Moscow)'], ['/SubFilter /ETSI.CAdES.detached', '/SubFilter /adbe.pkcs7.detached'], ['/M (D:20260615113000Z)', '/M (D:20190101000000Z)']] as const) {
    assert.ok(dictText.includes(from), from);
    const tampered = appendUpdate(signed, { [num]: dictText.replace(from, to) });
    const s = only(tampered);
    assert.equal(s.valid, false, to);
    assert.equal(s.integrity, false, to);
    assert.deepEqual(s.problems, ['the signature dictionary was written or changed after the document was signed'], to);
    assert.equal(s.reason, null, 'a rewritten dictionary is not quoted');
    assert.equal(s.signer, null);
  }
  // An update that does not touch the signature leaves it valid, with its own reason, and says the file grew.
  const grown = appendUpdate(signed, { 3000: '<< /Note (added later) >>' });
  const g = only(grown);
  assert.deepEqual([g.valid, g.integrity, g.coversWholeDocument, g.reason, g.location], [true, true, false, 'I approve', 'Dayton']);
  assert.ok(g.bytesAfter > 0);
});

test('shadow attacks: a signature whose dictionary is only a direct object, or an object freed or moved, is not accepted', () => {
  const signed = signPdf(base(), opts());
  const num = sigNumOf(signed);
  const freed = appendUpdate(signed, { [num]: 'null' });
  assert.equal(verify(freed).signatures.length, 0, 'a freed signature object leaves no signature to report');
  assert.deepEqual(verify(freed).unsignedFields, ['Signature1']);
  const moved = appendUpdate(signed, { [num]: objectText(signed, num) });
  const m = only(moved);
  assert.equal(m.valid, false, 'the same dictionary, written again after the signature, is a new object');
  assert.ok(m.problems.includes('the signature dictionary was written or changed after the document was signed'));
});

// ---------------------------------------------------------------- hardening: the CMS reader and the verdict

const AO = { data: '1.2.840.113549.1.7.1', signedData: '1.2.840.113549.1.7.2', contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4', signingTime: '1.2.840.113549.1.9.5', essV1: '1.2.840.113549.1.9.16.2.12', essV2: '1.2.840.113549.1.9.16.2.47', sha256: '2.16.840.1.101.3.4.2.1', sha384: '2.16.840.1.101.3.4.2.2', sha512: '2.16.840.1.101.3.4.2.3', sha1: '1.3.14.3.2.26', rsaSha256: '1.2.840.113549.1.1.11', rsaEnc: '1.2.840.113549.1.1.1', ecSha256: '1.2.840.10045.4.3.2' };
const attrOf = (o: string, ...v: Uint8Array[]) => seq(oid(o), setOf(...v));
const sha = (alg: string, ...b: Uint8Array[]) => { const h = createHash(alg); for (const x of b) h.update(x); return new Uint8Array(h.digest()); };

interface Parts {
  readonly digest: Uint8Array; readonly cert: Uint8Array; readonly issuer: Uint8Array; readonly serial: Uint8Array; readonly signer: Signer;
}
interface Forge {
  readonly signer?: Signer;
  readonly time?: Uint8Array | null;
  readonly attrs?: (p: Parts) => Uint8Array[];
  readonly digestAlg?: Uint8Array;
  readonly sigAlg?: Uint8Array;
  readonly sid?: (p: Parts) => Uint8Array;
  readonly attrsTag?: number;
  readonly sigNode?: (sig: Uint8Array) => Uint8Array;
  readonly signerInfo?: (children: Uint8Array[]) => Uint8Array[];
  readonly signedData?: (children: Uint8Array[], p: Parts) => Uint8Array[];
  readonly wrap?: (inner: Uint8Array) => Uint8Array;
  readonly digestOf?: (covered: Uint8Array) => Uint8Array;
}
/** A signed PDF whose CMS is built here, so that single fields can be wrong while the signature over them is right. */
function forged(f: Forge = {}, on: Uint8Array = base()): Uint8Array {
  const signer = f.signer ?? rsaSigner;
  const prepared = prepareSignature(on, opts({ signer }));
  const covered = signedBytes(prepared);
  const digest = (f.digestOf ?? ((c) => sha('sha256', c)))(covered);
  const tbs = parseDer(signer.certificate).node.children[0]!;
  const t = tbs.children[0]!.tag === 0xa0 ? 1 : 0;
  const parts: Parts = { digest, cert: signer.certificate, issuer: tbs.children[t + 2]!.raw, serial: tbs.children[t]!.raw, signer };
  const certId = seq(seq(seq(octets(sha('sha256', parts.cert)))));
  const time = f.time === undefined ? utcTime(SIGNED_AT) : f.time;
  const attrs = (f.attrs ?? ((p) => [attrOf(AO.contentType, oid(AO.data)), ...(time ? [attrOf(AO.signingTime, time)] : []), attrOf(AO.messageDigest, octets(p.digest)), attrOf(AO.essV2, certId)]))(parts);
  const set = setOf(...attrs);
  const sig = signer.sign(set, 'sha256');
  const alg = (o: string, nulls: boolean) => (nulls ? seq(oid(o), Uint8Array.of(5, 0)) : seq(oid(o)));
  const signerInfo = f.signerInfo ?? ((c) => c);
  const si = seq(...signerInfo([
    integer(1),
    (f.sid ?? ((p) => seq(p.issuer, p.serial)))(parts),
    f.digestAlg ?? alg(AO.sha256, true),
    Uint8Array.of(f.attrsTag ?? 0xa0, ...set.subarray(1)),
    f.sigAlg ?? (signer.algorithm === 'rsa' ? alg(AO.rsaSha256, true) : alg(AO.ecSha256, false)),
    (f.sigNode ?? octets)(sig),
  ]));
  const sdKids = (f.signedData ?? ((c) => c))([integer(1), setOf(alg(AO.sha256, true)), seq(oid(AO.data)), ctx(0, parts.cert), setOf(si)], parts);
  const cms = (f.wrap ?? ((x) => x))(seq(oid(AO.signedData), ctx(0, seq(...sdKids))));
  return embedSignature(prepared, cms);
}
const probs = (f: Forge = {}, anchors: Uint8Array[] = []) => only(forged(f), anchors).problems;

test('the forging helper itself makes a valid, PAdES-B-B signature (so the failures below are each one fault)', () => {
  const s = only(forged());
  assert.deepEqual([s.valid, s.integrity, s.profile, s.problems], [true, true, 'PAdES-B-B', []]);
  const e = only(forged({ signer: ecSigner, sigAlg: seq(oid(AO.ecSha256)) }));
  assert.deepEqual([e.valid, e.profile], [true, 'PAdES-B-B']);
});

test('the verdict lists the whole story for a good signature, and a plain failure for a bad byte range', () => {
  const file = signPdf(base(), opts({ reason: 'I approve', location: 'Dayton' }));
  const s = only(file);
  const c = new X509Certificate(Buffer.from(rsaCert));
  assert.deepEqual({ ...s, byteRange: undefined }, {
    field: 'Signature1', valid: true, integrity: true, coversWholeDocument: true, bytesAfter: 0,
    signer: { subject: 'CN=Ana Rivera', issuer: 'CN=Ana Rivera', serial: c.serialNumber, fingerprint: c.fingerprint256 },
    signingTime: '2026-06-15T11:30:00.000Z', reason: 'I approve', location: 'Dayton', profile: 'PAdES-B-B', trust: 'self-signed', byteRange: undefined, problems: [],
  });
  assert.equal(s.byteRange.length, 4);
  assert.equal(s.byteRange[0], 0);
  assert.equal(s.byteRange[3]! + s.byteRange[2]!, file.length);
  const t = Buffer.from(signPdf(base(), opts())).toString('latin1');
  const m = /\/ByteRange \[0 (\d{10}) (\d{10}) (\d{10})\]/.exec(t)!;
  const swap = (inner: string) => only(Buffer.from(t.replace(m[0]!, `/ByteRange [${inner}`.padEnd(m[0]!.length - 1) + ']'), 'latin1'));
  const bad = swap(`5 ${m[1]} ${m[2]} ${m[3]}`);
  assert.deepEqual(bad, { field: 'Signature1', valid: false, integrity: false, coversWholeDocument: false, bytesAfter: 0, signer: null, signingTime: null, reason: null, location: null, profile: null, trust: 'unknown', byteRange: [5, Number(m[1]), Number(m[2]), Number(m[3])], problems: ['the byte range does not start at the start of the file'] });
  assert.deepEqual(swap(`0 ${m[2]} ${m[1]} ${m[3]}`).problems, ['the byte range overlaps itself or runs past the file']);
  assert.deepEqual(swap(`0 ${m[1]} ${Number(m[1]) + 1} ${m[3]}`).problems, ['the byte range overlaps itself or runs past the file'], 'the gap must hold at least <>');
  assert.equal(swap(`0 ${m[1]} ${Number(m[1]) + 2} ${m[3]}`).problems[0], 'the part left out of the signed bytes is more than the signature value', 'a gap of two bytes is not the hex string');
  assert.deepEqual(swap(`0 ${m[1]} ${m[2]} ${Number(m[3]) + 1}`).problems, ['the byte range overlaps itself or runs past the file'], 'one byte past the end of the file');
  assert.deepEqual(swap(`0 ${m[1]} ${m[2]} 9999999999`).problems, ['the byte range is missing or not four whole numbers inside the file']);
  assert.deepEqual(swap(`0 ${m[1]} ${m[2]} ${Number(m[3]) - 1}`).bytesAfter, 1, 'a range that stops one byte short leaves one byte after');
  assert.deepEqual(swap(`0 ${m[1]} 9999999999 ${m[3]}`).problems, ['the byte range is missing or not four whole numbers inside the file']);
  assert.deepEqual(swap(`0 ${m[1]} ${m[2]}`).problems, ['the byte range is missing or not four whole numbers inside the file']);
  assert.deepEqual(swap(`0 ${m[1]} ${m[2]} ${m[3]}`).problems, []);
});

test('the signing time: boundaries of "not yet valid", "expired" and "in the future", and how times are read', () => {
  const from = new Date('2026-06-15T09:00:00Z');
  const to = new Date('2026-06-15T11:50:00Z');
  const k = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sgn = keySigner(k.privateKey, cert('Windowed', k, { from, to, serial: 7 }));
  const at = (d: Date) => only(signPdf(base(), opts({ signer: sgn, signingTime: d }))).problems;
  assert.deepEqual(at(from), [], 'the first second of validity');
  assert.deepEqual(at(new Date(+from - 1000)), ['the certificate was not yet valid when the document was signed']);
  assert.deepEqual(at(new Date('2026-06-15T10:30:00Z')), []);
  assert.deepEqual(at(to), [], 'the last second of validity');
  assert.deepEqual(at(new Date(+to + 1000)), ['the certificate had expired when the document was signed']);
  const edge = (offsetMs: number) => only(signPdf(base(), opts({ signingTime: new Date(+NOW + offsetMs) }))).problems;
  assert.deepEqual(edge(0), []);
  assert.deepEqual(edge(5 * 60_000), [], 'five minutes of clock difference are allowed');
  assert.deepEqual(edge(5 * 60_000 + 1000), ['the signing time is in the future']);
  assert.deepEqual(edge(-86_400_000), []);
  // reading the time attribute
  const t = (time: Uint8Array | null) => only(forged({ time }));
  assert.equal(t(utcTime(new Date('2026-06-15T11:30:05Z'))).signingTime, '2026-06-15T11:30:05.000Z');
  assert.equal(t(tlv(0x18, Buffer.from('20260615113005Z'))).signingTime, '2026-06-15T11:30:05.000Z', 'GeneralizedTime');
  assert.equal(t(tlv(0x17, Buffer.from('260101000000Z'))).signingTime, '2026-01-01T00:00:00.000Z', 'UTCTime 26 is 2026');
  assert.equal(t(tlv(0x17, Buffer.from('491231235959Z'))).signingTime, '2049-12-31T23:59:59.000Z', '49 is 2049');
  assert.equal(t(tlv(0x17, Buffer.from('500101000000Z'))).signingTime, '1950-01-01T00:00:00.000Z', '50 is 1950');
  assert.equal(t(tlv(0x17, Buffer.from('991231235959Z'))).signingTime, '1999-12-31T23:59:59.000Z');
  assert.equal(t(tlv(0x17, Buffer.from('000101000000Z'))).signingTime, '2000-01-01T00:00:00.000Z');
  assert.ok(t(tlv(0x17, Buffer.from('500101000000Z'))).problems.includes('the certificate was not yet valid when the document was signed'));
  for (const bad of [tlv(0x17, Buffer.from('2606151130Z')), tlv(0x17, Buffer.from('20260615113005Z')), tlv(0x18, Buffer.from('260615113005Z')), tlv(0x17, Buffer.from('260615113005')), tlv(0x17, Buffer.from('26061511300 5Z')), tlv(0x18, Buffer.from('20260615113005+0100')), tlv(0x04, Buffer.from('260615113005Z')), tlv(0x17, Buffer.from('x60615113005Z')), tlv(0x17, Buffer.from('260615113005Zx'))]) {
    assert.deepEqual(probs({ time: bad }), ['the signature is not usable: the signing time is not a time']);
  }
  const none = t(null);
  assert.deepEqual([none.valid, none.signingTime, none.profile, none.problems], [false, null, null, ['there is no signing time']]);
});

test('the signed attributes: each missing or doubled one is named', () => {
  const good = (p: Parts) => ({ ct: attrOf(AO.contentType, oid(AO.data)), st: attrOf(AO.signingTime, utcTime(SIGNED_AT)), md: attrOf(AO.messageDigest, octets(p.digest)), ess: attrOf(AO.essV2, seq(seq(seq(octets(sha('sha256', p.cert)))))) });
  const pre = 'the signature is not usable: ';
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [g.st, g.md, g.ess]; } }), [`${pre}the content type attribute is missing or is not data`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [attrOf(AO.contentType, oid(AO.signedData)), g.st, g.md, g.ess]; } }), [`${pre}the content type attribute is missing or is not data`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [attrOf(AO.contentType, octets(Uint8Array.of(1))), g.st, g.md, g.ess]; } }), [`${pre}expected an object identifier`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [g.ct, g.st, g.ess]; } }), [`${pre}the message digest attribute is missing`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [g.ct, g.st, attrOf(AO.messageDigest, integer(5)), g.ess]; } }), [`${pre}the message digest attribute is missing`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [g.ct, g.st, g.md, g.md, g.ess]; } }), [`${pre}attribute ${AO.messageDigest} appears twice`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [g.ct, g.ct, g.st, g.md, g.ess]; } }), [`${pre}attribute ${AO.contentType} appears twice`]);
  assert.deepEqual(probs({ attrs: (p) => { const g = good(p); return [g.ct, g.st, g.md]; } }), ['the signed attributes do not bind the signing certificate (signing-certificate-v2 is missing)']);
  const noEss = only(forged({ attrs: (p) => { const g = good(p); return [g.ct, g.st, g.md]; } }));
  assert.deepEqual([noEss.valid, noEss.integrity, noEss.profile], [false, true, null], 'the bytes are right, the binding is missing');
  // a wrong digest of the document
  const wrongDigest = only(forged({ digestOf: () => new Uint8Array(32) }));
  assert.deepEqual([wrongDigest.valid, wrongDigest.integrity, wrongDigest.problems], [false, false, ['the document was changed after it was signed: the digest does not match']]);
  assert.deepEqual(only(forged({ digestOf: (c) => sha('sha256', c).subarray(0, 31) })).problems, ['the document was changed after it was signed: the digest does not match'], 'a short digest is not a match');
  assert.deepEqual(only(forged({ digestOf: (c) => Uint8Array.from([...sha('sha256', c), 0]) })).problems, ['the document was changed after it was signed: the digest does not match'], 'nor a long one');
});

test('the signing-certificate attribute: v2 with named digests, v1 with SHA-1, and what each makes of the profile', () => {
  const withEss = (kind: 'v1' | 'v2', alg: string | null, hashOfCert?: Uint8Array) => (p: Parts) => {
    const h = (a: string) => hashOfCert ?? sha(a, p.cert);
    const algNode = (a: string) => seq(oid(a), Uint8Array.of(5, 0));
    const certId = kind === 'v1' ? seq(seq(seq(octets(h('sha1'))))) : alg ? seq(seq(seq(algNode(alg), octets(h(alg === AO.sha384 ? 'sha384' : alg === AO.sha512 ? 'sha512' : alg === AO.sha1 ? 'sha1' : 'sha256'))))) : seq(seq(seq(octets(h('sha256')))));
    return [attrOf(AO.contentType, oid(AO.data)), attrOf(AO.signingTime, utcTime(SIGNED_AT)), attrOf(AO.messageDigest, octets(p.digest)), attrOf(kind === 'v1' ? AO.essV1 : AO.essV2, certId)];
  };
  for (const alg of [null, AO.sha256, AO.sha384, AO.sha512]) {
    const s = only(forged({ attrs: withEss('v2', alg) }));
    assert.deepEqual([s.valid, s.profile, s.problems], [true, 'PAdES-B-B', []], String(alg));
  }
  const sha1v2 = only(forged({ attrs: withEss('v2', AO.sha1) }));
  assert.deepEqual([sha1v2.valid, sha1v2.problems], [false, ['the signature is not usable: the signing-certificate attribute uses a digest that is not accepted']]);
  const v1 = only(forged({ attrs: withEss('v1', null) }));
  assert.deepEqual([v1.valid, v1.profile, v1.problems], [true, 'CMS', []], 'the old signing-certificate attribute binds the certificate, but it is not PAdES');
  const v1bad = only(forged({ attrs: withEss('v1', null, new Uint8Array(20)) }));
  assert.deepEqual([v1bad.valid, v1bad.problems], [false, ['the signing-certificate attribute names a different certificate']]);
  const v2bad = only(forged({ attrs: withEss('v2', AO.sha384, new Uint8Array(48)) }));
  assert.deepEqual(v2bad.problems, ['the signing-certificate attribute names a different certificate']);
  const empty = only(forged({ attrs: (p) => [attrOf(AO.contentType, oid(AO.data)), attrOf(AO.signingTime, utcTime(SIGNED_AT)), attrOf(AO.messageDigest, octets(p.digest)), attrOf(AO.essV2, seq())] }));
  assert.deepEqual(empty.problems, ['the signed attributes do not bind the signing certificate (signing-certificate-v2 is missing)'], 'an attribute with nothing in it binds nothing');
  const other = only(forged({ attrs: (p) => withEss('v2', null)(p) }), [rsaCert]);
  assert.equal(other.valid, true);
  const wrongSub = Buffer.from(forged({ attrs: withEss('v2', null) })).toString('latin1').replace('/SubFilter /ETSI.CAdES.detached', '/SubFilter /adbe.pkcs7.detached');
  assert.equal(wrongSub.includes('adbe.pkcs7.detached'), true);
});

test('the CMS structure: each malformed part is refused with its own reason', () => {
  const pre = 'the signature is not usable: ';
  const bad = (f: Forge) => probs(f);
  assert.deepEqual(bad({ sid: () => tlv(0x80, Uint8Array.of(1, 2)) }), [`${pre}the signer is identified in a way that is not supported (issuer and serial number only)`]);
  assert.deepEqual(bad({ sid: (p) => seq(p.issuer) }), [`${pre}the signer is identified in a way that is not supported (issuer and serial number only)`]);
  assert.deepEqual(bad({ sid: (p) => seq(p.issuer, p.serial, p.serial) }), [`${pre}the signer is identified in a way that is not supported (issuer and serial number only)`]);
  assert.deepEqual(bad({ sid: (p) => tlv(0x31, p.issuer, p.serial) }), [`${pre}the signer is identified in a way that is not supported (issuer and serial number only)`]);
  assert.deepEqual(bad({ sid: (p) => seq(p.issuer, integer(999)) }), [`${pre}the signer's certificate is not in the signature`]);
  assert.deepEqual(bad({ sid: (p) => seq(seq(), p.serial) }), [`${pre}the signer's certificate is not in the signature`]);
  assert.deepEqual(bad({ sid: (p) => seq(p.serial, p.issuer) }), [`${pre}the signer's certificate is not in the signature`]);
  assert.deepEqual(bad({ attrsTag: 0x31 }), [`${pre}the signature has no signed attributes`]);
  assert.deepEqual(bad({ sigNode: (s) => tlv(0x03, s) }), [`${pre}the signature value is malformed`]);
  assert.deepEqual(bad({ signerInfo: (c) => c.slice(0, 5) }), [`${pre}the signer information is malformed`]);
  assert.deepEqual(bad({ signerInfo: (c) => [...c, octets(Uint8Array.of(1))] }), [], 'unsigned attributes after the signature are ignored');
  assert.deepEqual(bad({ signedData: (c) => c.slice(0, 3) }), [`${pre}the SignedData is malformed`]);
  assert.deepEqual(bad({ signedData: (c) => [c[0]!, c[1]!, c[2]!, c[4]!] }), [`${pre}the signature carries no certificates`]);
  assert.deepEqual(bad({ signedData: (c) => [c[0]!, c[1]!, tlv(0x04, Uint8Array.of(1)), c[3]!, c[4]!] }), [`${pre}the signature carries its own content; PDF signatures are detached`]);
  assert.deepEqual(bad({ signedData: (c) => [c[0]!, c[1]!, seq(), c[3]!, c[4]!] }), [`${pre}the signature carries its own content; PDF signatures are detached`], 'an empty encapsulated content info is not even one element');
  assert.deepEqual(bad({ signedData: (c) => [c[0]!, c[1]!, c[2]!, c[3]!, tlv(0x31)] }), [`${pre}there is no signer`]);
  assert.deepEqual(bad({ signedData: (c) => [c[0]!, c[1]!, c[2]!, c[3]!, tlv(0x30, ...parseDer(c[4]!).node.children.map((x) => x.raw))] }), [`${pre}there is no signer`], 'the signers are a SET');
  assert.deepEqual(bad({ signedData: (c) => [...c.slice(0, 3), ctx(1, Uint8Array.of(5, 0)), c[3]!, c[4]!] }), [], 'a CRL list between the certificates and the signers is skipped over');
  assert.deepEqual(bad({ wrap: (x) => tlv(0x31, ...parseDer(x).node.children.map((c) => c.raw)) }), [`${pre}the signature is not CMS SignedData`]);
  assert.deepEqual(bad({ wrap: (x) => seq(parseDer(x).node.children[0]!.raw) }), [`${pre}the signature is not CMS SignedData`]);
  assert.deepEqual(bad({ wrap: (x) => seq(oid(AO.data), parseDer(x).node.children[1]!.raw) }), [`${pre}the signature is not CMS SignedData`]);
  assert.deepEqual(bad({ wrap: (x) => seq(...parseDer(x).node.children.map((c, i) => (i === 1 ? tlv(0xa1, ...c.children.map((k) => k.raw)) : c.raw))) }), [`${pre}the SignedData wrapper is malformed`]);
  assert.deepEqual(bad({ wrap: (x) => seq(...parseDer(x).node.children.map((c, i) => (i === 1 ? tlv(0xa0, c.children[0]!.raw, c.children[0]!.raw) : c.raw))) }), [`${pre}the SignedData wrapper is malformed`]);
  assert.deepEqual(bad({ wrap: (x) => seq(...parseDer(x).node.children.map((c, i) => (i === 1 ? tlv(0xa0, tlv(0x31, ...c.children[0]!.children.map((k) => k.raw))) : c.raw))) }), [`${pre}the SignedData is malformed`], 'SignedData must be a SEQUENCE');
  assert.deepEqual(bad({ digestAlg: seq(oid(AO.sha1), Uint8Array.of(5, 0)) }), ['SHA1 is not accepted as a signature digest', 'signature algorithm 1.2.840.113549.1.1.11 does not fit an RSA key and sha1']);
  assert.deepEqual(bad({ digestAlg: seq(oid('1.2.3.4')) }), ['digest algorithm 1.2.3.4 is not known', 'signature algorithm 1.2.840.113549.1.1.11 does not fit an RSA key and this digest']);
  assert.deepEqual(bad({ sigAlg: seq(oid('1.2.3.4')) }), ['signature algorithm 1.2.3.4 does not fit an RSA key and sha256']);
  assert.deepEqual(bad({ sigAlg: seq(oid(AO.rsaEnc), Uint8Array.of(5, 0)) }), [], 'rsaEncryption names the key, the digest comes from the digest algorithm');
  assert.deepEqual(bad({ sigAlg: seq(oid('1.2.840.113549.1.1.12'), Uint8Array.of(5, 0)) }), ['signature algorithm 1.2.840.113549.1.1.12 does not fit an RSA key and sha256'], 'RSA with SHA-384 named against a SHA-256 digest');
  assert.deepEqual(bad({ signer: ecSigner, sigAlg: seq(oid(AO.rsaSha256), Uint8Array.of(5, 0)) }), ['signature algorithm 1.2.840.113549.1.1.11 does not fit an ECDSA key and sha256']);
  assert.deepEqual(bad({ signer: ecSigner, sigAlg: seq(oid(AO.ecSha256)), digestAlg: seq(oid(AO.sha1), Uint8Array.of(5, 0)) }), ['SHA1 is not accepted as a signature digest', 'signature algorithm 1.2.840.10045.4.3.2 does not fit an ECDSA key and sha1']);
  assert.deepEqual(bad({ digestAlg: seq(oid(AO.sha1), Uint8Array.of(5, 0)), sigAlg: seq(oid(AO.rsaEnc), Uint8Array.of(5, 0)) }), ['SHA1 is not accepted as a signature digest']);
  assert.deepEqual(bad({ digestAlg: seq(oid('1.2.3.4'), Uint8Array.of(5, 0)), sigAlg: seq(oid(AO.rsaEnc), Uint8Array.of(5, 0)) }), ['digest algorithm 1.2.3.4 is not known']);
  assert.deepEqual(bad({ digestAlg: seq(oid(AO.sha1), Uint8Array.of(5, 0)), sigAlg: seq(oid('1.2.3.4')) }), ['SHA1 is not accepted as a signature digest', 'signature algorithm 1.2.3.4 does not fit an RSA key and sha1']);
  // a signature by another key under a certificate that is present
  const rogue = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const liar: Signer = { ...rsaSigner, sign: (d, h) => keySigner(rogue.privateKey, rsaCert).sign(d, h) };
  const l = only(forged({ signer: liar }));
  assert.deepEqual([l.valid, l.integrity, l.problems], [false, false, ["the signature does not verify under the signer's certificate"]]);
  const garbage: Signer = { ...rsaSigner, sign: () => Uint8Array.of(1, 2, 3) };
  assert.deepEqual(only(forged({ signer: garbage })).problems, ["the signature does not verify under the signer's certificate"]);
  const ecGarbage: Signer = { ...ecSigner, sign: () => Uint8Array.of(1, 2, 3) };
  assert.deepEqual(only(forged({ signer: ecGarbage, sigAlg: seq(oid(AO.ecSha256)) })).problems.length, 1);
});

// ---------------------------------------------------------------- hardening: what signing writes

const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

test('prepareSignature: the update it appends, object by object', () => {
  const input = base();
  const p = prepareSignature(input, opts({ reason: 'R (1)', location: 'Zürich', contactInfo: 'a@b.example', name: 'Ana' }));
  const t = text(p.pdf);
  assert.equal(text(p.pdf.subarray(0, input.length)), text(input), 'earlier bytes are untouched');
  assert.deepEqual([p.reserve, p.fieldName], [12_288, 'Signature1']);
  assert.equal(p.pdf[p.contentsStart], 0x3c);
  assert.equal(p.pdf[p.contentsEnd - 1], 0x3e);
  assert.equal(p.contentsEnd - p.contentsStart, 12_288 * 2 + 2);
  assert.deepEqual(p.byteRange, [0, p.contentsStart, p.contentsEnd, p.pdf.length - p.contentsEnd]);
  assert.equal(signedBytes(p).length, p.pdf.length - (p.contentsEnd - p.contentsStart));
  assert.match(t.slice(input.length), /^\n?9 0 obj\n<<\/Type \/Sig \/Filter \/Adobe\.PPKLite \/SubFilter \/ETSI\.CAdES\.detached \/ByteRange \[0 \d{10} \d{10} \d{10}\] \/Contents <0{24576}> \/M \(D:20260615113000Z\) \/Name \(Ana\) \/Reason \(R \\\(1\\\)\) \/Location <FEFF005A00FC0072006900630068> \/ContactInfo \(a@b\.example\)>>\nendobj\n/);
  assert.match(t, /\n10 0 obj\n<<\/Type \/Annot \/Subtype \/Widget \/FT \/Sig \/T \(Signature1\) \/V 9 0 R \/F 132 \/P 6 0 R \/Rect \[0 0 0 0\]>>\nendobj\n/);
  assert.match(t, /\n6 0 obj\n<<[^\n]*\/Annots \[10 0 R\][^\n]*>>\nendobj\n/);
  assert.match(t, /\n1 0 obj\n<<[^\n]*\/AcroForm <<\/Fields \[10 0 R\] \/SigFlags 3>>[^\n]*>>\nendobj\n/);
  assert.match(t, /\nxref\n1 1\n\d{10} 00000 n \n6 1\n\d{10} 00000 n \n9 2\n\d{10} 00000 n \n\d{10} 00000 n \ntrailer\n<<\/Size 11 \/Prev \d+ \/Root 1 0 R \/Info 7 0 R>>\nstartxref\n\d+\n%%EOF\n$/);
  const xrefAt = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(t)![1]);
  assert.equal(t.slice(xrefAt, xrefAt + 5), 'xref\n');
  assert.equal(Number(/\/Prev (\d+)/.exec(t.slice(input.length))![1]), readDoc(input).lastXref);
  for (const m of t.slice(xrefAt).matchAll(/(\d{10}) 00000 n /g)) assert.match(t.slice(Number(m[1])), /^\d+ 0 obj\n/, 'each offset points at its object');
  const noMeta = text(prepareSignature(input, opts({ reason: undefined as never })).pdf).slice(input.length);
  for (const k of ['/Name', '/Reason', '/Location', '/ContactInfo']) assert.ok(!noMeta.includes(k), k);
  const empty = text(prepareSignature(input, { signer: rsaSigner, signingTime: SIGNED_AT, reason: '', location: '', name: '', contactInfo: '' }).pdf).slice(input.length);
  for (const k of ['/Name', '/Reason', '/Location', '/ContactInfo']) assert.ok(!empty.includes(k), `empty ${k}`);
  const nl = Buffer.concat([Buffer.from(input), Buffer.from('\n')]);
  assert.ok(!text(prepareSignature(nl, opts()).pdf).slice(nl.length).startsWith('\n'), 'no extra newline after one');
  assert.ok(text(prepareSignature(input, opts()).pdf).slice(input.length).startsWith('9 0 obj') === (input[input.length - 1] === 10 || input[input.length - 1] === 13));
  const cr = Buffer.concat([Buffer.from(input.subarray(0, input.length - 1)), Buffer.from('\r')]);
  assert.ok(text(prepareSignature(cr, opts()).pdf).slice(cr.length).startsWith('9 0 obj'));
  const bare = Buffer.concat([Buffer.from(input), Buffer.from(' ')]);
  assert.ok(text(prepareSignature(bare, opts()).pdf).slice(bare.length).startsWith('\n9 0 obj'), 'a missing line break is added');
});

test('prepareSignature: reserve, field name and page are checked, each with its message', () => {
  const input = base();
  for (const reserve of [511, 0, -5, 1_000_001, 1.5, NaN]) assert.equal(refusal(() => prepareSignature(input, opts({ reserve }))), 'reserve is from 512 to 1000000 bytes', String(reserve));
  assert.equal(prepareSignature(input, opts({ reserve: 512 })).reserve, 512);
  assert.equal(prepareSignature(input, opts({ reserve: 600 })).contentsEnd - prepareSignature(input, opts({ reserve: 600 })).contentsStart, 1202);
  assert.equal(refusal(() => prepareSignature(input, opts({ fieldName: '' }))), 'a field name is not empty and has no dots');
  assert.equal(refusal(() => prepareSignature(input, opts({ fieldName: 'a.b' }))), 'a field name is not empty and has no dots');
  assert.equal(refusal(() => prepareSignature(input, opts({ fieldName: 'a\0b' }))), 'a field name is not empty and has no dots');
  const one = signPdf(input, opts({ fieldName: 'Buyer' }));
  assert.equal(refusal(() => prepareSignature(one, opts({ fieldName: 'Buyer' }))), 'a field named Buyer already exists');
  assert.equal(prepareSignature(one, opts()).fieldName, 'Signature1');
  const named1 = signPdf(input, opts({ fieldName: 'Signature1' }));
  assert.equal(prepareSignature(named1, opts()).fieldName, 'Signature2');
  const named2 = signPdf(input, opts({ fieldName: 'Signature2' }));
  assert.equal(prepareSignature(named2, opts()).fieldName, 'Signature1', 'the first free number');
  assert.equal(refusal(() => prepareSignature(input, opts({ appearance: { rect: [0, 0, 10, 10], page: 1 } }))), 'the document has 1 page(s); there is no page 2');
  assert.equal(refusal(() => prepareSignature(input, opts({ appearance: { rect: [0, 0, 10, 10], page: -1 } }))), 'the document has 1 page(s); there is no page 0');
  assert.equal(refusal(() => prepareSignature(input, opts({ appearance: { rect: [0, 0, 10, 10], page: 0.5 } }))), 'the document has 1 page(s); there is no page 1.5');
  assert.equal(prepareSignature(input, opts({ appearance: { rect: [0, 0, 10, 10], page: 0 } })).fieldName, 'Signature1');
  const many = pdf(Array.from({ length: 80 }, (_, i) => ({ p: `Line ${i}` })), { title: 'Long' });
  const pages = pageRefs(readDoc(many));
  assert.ok(pages.length >= 2);
  const second = text(prepareSignature(many, opts({ appearance: { rect: [0, 0, 10, 10], page: 1 } })).pdf);
  assert.match(second, new RegExp(`/P ${pages[1]!.num} 0 R`));
  assert.match(text(prepareSignature(many, opts()).pdf), new RegExp(`/P ${pages[0]!.num} 0 R`), 'the first page by default');
  const enc = Buffer.from(text(input).replace('/Root', '/Encrypt 9 0 R /Root'), 'latin1');
  assert.equal(refusal(() => prepareSignature(enc, opts())), 'encrypted PDFs are not supported');
});

test('a visible signature: the appearance stream, its size rules, and escaping of the lines', () => {
  const t = (o: Partial<SignOptions>) => text(prepareSignature(base(), opts(o)).pdf);
  const vis = t({ appearance: { rect: [10, 20, 210, 80], lines: ['one', 'two'] } });
  assert.match(vis, /\/Rect \[10 20 210 80\]/);
  assert.match(vis, /\/AP <<\/N 11 0 R>>/);
  assert.match(vis, /\n11 0 obj\n<<\/Type \/XObject \/Subtype \/Form \/BBox \[0 0 200 60\] \/Resources <<\/Font <<\/F1 <<\/Type \/Font \/Subtype \/Type1 \/BaseFont \/Helvetica \/Encoding \/WinAnsiEncoding>>>>>> \/Length \d+>>\nstream\n/);
  assert.match(vis, /q 0\.96 0\.97 1 rg 0 0 200 60 re f Q\nq 0\.2 0\.3 0\.6 RG 0\.75 w 0\.375 0\.375 199\.25 59\.25 re S Q\nBT \/F1 10\.00 Tf 0\.1 0\.1 0\.3 rg 4 44\.00 Td \(one\) Tj ET\nBT \/F1 10\.00 Tf 0\.1 0\.1 0\.3 rg 4 32\.00 Td \(two\) Tj ET\nendstream/);
  const body = /\n11 0 obj[\s\S]*?stream\n([\s\S]*?)\nendstream/.exec(vis)![1]!;
  assert.match(vis, new RegExp(`/Length ${Buffer.byteLength(body, 'latin1')}>>`));
  assert.match(vis, /\/Size 12/, 'three new objects when visible');
  assert.match(t({ appearance: { rect: [0, 0, 100, 100], lines: ['a'] } }), /\/F1 10\.00 Tf/, 'font size is at most 10');
  assert.match(t({ appearance: { rect: [0, 0, 100, 20], lines: ['a', 'b', 'c', 'd'] } }), /\/F1 5\.00 Tf/, 'and at least 5');
  assert.match(t({ appearance: { rect: [0, 0, 100, 40], lines: ['a', 'b'] } }), /\/F1 10\.00 Tf/);
  assert.match(t({ appearance: { rect: [0, 0, 100, 36], lines: ['a', 'b'] } }), /\/F1 10\.00 Tf/, '(36 - 6) / 2 / 1.25 = 12 is capped');
  assert.match(t({ appearance: { rect: [0, 0, 100, 27], lines: ['a', 'b'] } }), /\/F1 8\.40 Tf/, '(27 - 6) / 2 / 1.25');
  assert.doesNotThrow(() => t({ appearance: { rect: [0, 0, 100, 30], lines: [] } }), 'no lines is an empty box');
  assert.match(t({ appearance: { rect: [0, 0, 100, 30], lines: ['Zoë ✓ (x) \\ y\r'] } }), /\(Zo\? \? \\\(x\\\) \\\\ y\?\) Tj/, 'non-ASCII becomes ?, specials are escaped');
  assert.match(t({ appearance: { rect: [0, 0, 100, 30], lines: ['Zoe\u0308'] } }), /\(Zo\?\) Tj/, 'NFC first (a letter and its combining mark are one), then anything outside ASCII is a ?');
  const dflt = t({ appearance: { rect: [0, 0, 300, 60] }, reason: 'I approve' });
  assert.match(dflt, /\(Digitally signed by Ana Rivera\) Tj/);
  assert.match(dflt, /\(Date: 2026-06-15 11:30:00 UTC\) Tj/);
  assert.match(dflt, /\(Reason: I approve\) Tj/);
  assert.ok(!t({ appearance: { rect: [0, 0, 300, 60] }, reason: '' }).includes('Reason:'));
  const eu = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const named = (cn: string) => text(prepareSignature(base(), opts({ signer: keySigner(eu.privateKey, cert(cn, eu, { serial: 4 })), appearance: { rect: [0, 0, 300, 60] } })).pdf);
  assert.match(named('Zoë Ünal'), /\(Digitally signed by Zo\? \?nal\) Tj/);
  assert.match(named('Ana, Ops'), /\(Digitally signed by Ana, Ops\) Tj/);
  // the widget's rectangle is a copy of the given one
  const rect: [number, number, number, number] = [1.5, 2, 3.25, 4];
  assert.match(t({ appearance: { rect } }), /\/Rect \[1\.5 2 3\.25 4\]/);
});

test('signing: SHA-384 and SHA-512, the algorithm identifiers written, and the DER of the whole CMS', () => {
  const rsaTable: [HashName, string][] = [['sha256', '1.2.840.113549.1.1.11'], ['sha384', '1.2.840.113549.1.1.12'], ['sha512', '1.2.840.113549.1.1.13']];
  for (const [hash, sigOid] of rsaTable) {
    const signed = signPdf(base(), opts({ hash }));
    const s = only(signed);
    assert.deepEqual([s.valid, s.profile], [true, 'PAdES-B-B'], hash);
    const cms = cmsOf(signed);
    const si = cms.children[1]!.children[0]!.children.at(-1)!.children[0]!.children;
    assert.equal(oidOf(si[2]!.children[0]!), { sha256: AO.sha256, sha384: AO.sha384, sha512: AO.sha512 }[hash]);
    assert.equal(oidOf(si[4]!.children[0]!), sigOid);
    assert.deepEqual([si[2]!.children.length, si[4]!.children.length], [2, 2], 'RSA algorithm identifiers carry NULL parameters');
  }
  const ecTable: [HashName, string][] = [['sha256', '1.2.840.10045.4.3.2'], ['sha384', '1.2.840.10045.4.3.3'], ['sha512', '1.2.840.10045.4.3.4']];
  for (const [hash, sigOid] of ecTable) {
    const signed = signPdf(base(), opts({ hash, signer: ecSigner }));
    assert.equal(only(signed).valid, true, hash);
    const si = cmsOf(signed).children[1]!.children[0]!.children.at(-1)!.children[0]!.children;
    assert.equal(oidOf(si[4]!.children[0]!), sigOid);
    assert.equal(si[4]!.children.length, 1, 'ECDSA algorithm identifiers have no parameters');
  }
  const cms = cmsOf(signPdf(base(), opts()));
  assert.deepEqual([cms.tag, cms.children.length, oidOf(cms.children[0]!), cms.children[1]!.tag], [0x30, 2, AO.signedData, 0xa0]);
  const sd = cms.children[1]!.children[0]!;
  assert.deepEqual(sd.children.map((c) => c.tag), [0x02, 0x31, 0x30, 0xa0, 0x31]);
  assert.equal(hex(sd.children[0]!.raw), '020101');
  assert.equal(sd.children[3]!.children.length, 1, 'just the signer\'s certificate when there is no chain');
  const si = sd.children[4]!.children[0]!;
  assert.deepEqual(si.children.map((c) => c.tag), [0x02, 0x30, 0x30, 0xa0, 0x30, 0x04]);
  assert.equal(hex(si.children[0]!.raw), '020101');
  const raws = si.children[3]!.children.map((a) => hex(a.raw));
  assert.deepEqual(raws, [...raws].sort(), 'signed attributes are in DER set order');
  assert.deepEqual(si.children[3]!.children.map((a) => oidOf(a.children[0]!)).sort(), [AO.contentType, AO.signingTime, AO.messageDigest, AO.essV2].sort());
  assert.equal(si.children[3]!.children.find((a) => oidOf(a.children[0]!) === AO.messageDigest)!.children[1]!.children[0]!.content.length, 32);
  const chain = [issueCertificate({ commonName: 'Mid', publicKey: caKeys.publicKey, privateKey: caKeys.privateKey, serial: 3, notBefore: new Date(+NOW - YEAR), notAfter: new Date(+NOW + YEAR), ca: true })];
  const withChain = cmsOf(signPdf(base(), opts({ signer: keySigner(rsaKeys.privateKey, rsaCert, chain) })));
  assert.equal(withChain.children[1]!.children[0]!.children[3]!.children.length, 2);
  assert.deepEqual(cmsParts(rsaSigner, new Uint8Array(32), 'sha256', SIGNED_AT).signedAttributes.subarray(0, 1), Uint8Array.of(0x31), 'what is signed is tagged as a SET');
  assert.equal(parseDer(cmsParts(rsaSigner, new Uint8Array(32), 'sha256', SIGNED_AT).finish(new Uint8Array(256))).node.children.length, 2);
  assert.equal(cmsParts({ certificate: rsaCert, algorithm: 'rsa' }, new Uint8Array(32), 'sha256', SIGNED_AT).finish(new Uint8Array(1)).length > 100, true, 'a signer without a chain is fine');
});

// ---------------------------------------------------------------- hardening: trust chains and certificates

test('trust: how long a chain may be, and which links break it', () => {
  const win = { from: new Date(+NOW - 3 * YEAR), to: new Date(+NOW + 3 * YEAR) };
  const mk = (cn: string, issuerCn: string | null, keys: { publicKey: KeyObject; privateKey: KeyObject }, signerKey: KeyObject, serial: number, ca: boolean, w = win) =>
    issueCertificate({ commonName: cn, publicKey: keys.publicKey, ...(issuerCn ? { issuer: { commonName: issuerCn, privateKey: signerKey } } : { privateKey: signerKey }), serial, notBefore: w.from, notAfter: w.to, ca });
  const chainOf = (n: number) => {
    const rootKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const root = mk('Root', null, rootKeys, rootKeys.privateKey, 1, true);
    const mids: { cert: Uint8Array; keys: { publicKey: KeyObject; privateKey: KeyObject } }[] = [];
    let parentKey = rootKeys.privateKey;
    let parentName = 'Root';
    for (let i = 0; i < n; i++) {
      const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      mids.push({ cert: mk(`Mid ${i}`, parentName, keys, parentKey, 10 + i, true), keys });
      parentKey = keys.privateKey;
      parentName = `Mid ${i}`;
    }
    const leafKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const leaf = mk('Leaf', parentName, leafKeys, parentKey, 99, false);
    return { root, mids, leaf, leafKeys, embedded: mids.map((m) => m.cert).reverse() };
  };
  const trustOf = (c: ReturnType<typeof chainOf>, anchors: Uint8Array[], embed = c.embedded) => only(signPdf(base(), opts({ signer: keySigner(c.leafKeys.privateKey, c.leaf, embed) })), anchors).trust;
  const c0 = chainOf(0);
  assert.equal(trustOf(c0, [c0.root]), 'trusted', 'leaf signed by the root');
  const c4 = chainOf(4);
  assert.equal(trustOf(c4, [c4.root]), 'trusted', 'a leaf under four intermediates');
  const c5 = chainOf(5);
  assert.equal(trustOf(c5, [c5.root]), 'untrusted', 'a chain that long is not followed');
  assert.equal(trustOf(c4, [c4.root], []), 'untrusted', 'intermediates that are not embedded are not found');
  assert.equal(trustOf(c4, [c4.mids[0]!.cert]), 'trusted', 'an intermediate may be the anchor');
  assert.equal(trustOf(c4, [c4.mids[3]!.cert]), 'trusted');
  assert.equal(trustOf(c4, []), 'untrusted', 'no anchors');
  const other = chainOf(0);
  assert.equal(trustOf(c4, [other.root]), 'untrusted', 'another root');
  // the issuer name is right but the key is not
  const forgeKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const fakeRoot = mk('Root', null, forgeKeys, forgeKeys.privateKey, 1, true);
  assert.equal(trustOf(c0, [fakeRoot]), 'untrusted', 'a certificate with the root\'s name and another key does not vouch');
  // an expired link in the middle
  const expiredMid = chainOf(1);
  const oldMid = mk('Mid 0', 'Root', expiredMid.mids[0]!.keys, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey, 10, true, { from: new Date(+NOW - 5 * YEAR), to: new Date(+NOW - 4 * YEAR) });
  assert.equal(trustOf(expiredMid, [expiredMid.root], [oldMid]), 'untrusted');
  const youngMid = mk('Mid 0', 'Root', expiredMid.mids[0]!.keys, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey, 10, true, { from: new Date(+NOW + 4 * YEAR), to: new Date(+NOW + 5 * YEAR) });
  assert.equal(trustOf(expiredMid, [expiredMid.root], [youngMid]), 'untrusted', 'not yet valid either');
  // a root that is valid at the signing time but not now still vouches; one that was not valid then does not
  const lateRoot = mk('Root', null, expiredMid.mids[0]!.keys, expiredMid.mids[0]!.keys.privateKey, 1, true, { from: new Date(+SIGNED_AT + 1000), to: new Date(+NOW + YEAR) });
  assert.equal(trustOf(c0, [lateRoot]), 'untrusted');
  // self-signed
  assert.equal(only(signPdf(base(), opts())).trust, 'self-signed');
  assert.equal(only(signPdf(base(), opts()), [rsaCert]).trust, 'trusted', 'the pinned certificate itself');
  assert.equal(only(signPdf(base(), opts()), [ecCert]).trust, 'self-signed', 'a different pinned certificate changes nothing');
  assert.equal(only(signPdf(base(), opts({ signer: ecSigner }))).trust, 'self-signed');
  // a leaf that names an issuer that is not present
  assert.equal(only(signPdf(base(), opts({ signer: keySigner(c0.leafKeys.privateKey, c0.leaf) }))).trust, 'untrusted', 'issued by someone not given');
  // a CA certificate pinned that has expired at signing time
  const expiredPin = mk('Pinned', null, ecKeys, ecKeys.privateKey, 5, false, { from: new Date(+NOW - 5 * YEAR), to: new Date(+NOW - 4 * YEAR) });
  assert.equal(only(signPdf(base(), opts({ signer: keySigner(ecKeys.privateKey, expiredPin) })), [expiredPin]).trust, 'untrusted');
  assert.throws(() => verifyPdf(signPdf(base(), opts()), { now: NOW, trustAnchors: [Uint8Array.of(1, 2, 3)] }));
});

test('issueCertificate: what the certificates it writes say', () => {
  const k = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const big = issueCertificate({ commonName: 'Big Serial', publicKey: k.publicKey, privateKey: k.privateKey, serial: 2n ** 70n + 5n, notBefore: new Date('2020-01-01T00:00:00Z'), notAfter: new Date('2030-01-01T00:00:00Z') });
  const c = new X509Certificate(Buffer.from(big));
  assert.equal(c.serialNumber, (2n ** 70n + 5n).toString(16).toUpperCase().padStart(c.serialNumber.length, '0'));
  assert.deepEqual([c.subject, c.issuer, c.validFrom, c.validTo, c.ca], ['CN=Big Serial', 'CN=Big Serial', 'Jan  1 00:00:00 2020 GMT', 'Jan  1 00:00:00 2030 GMT', false]);
  assert.equal(c.verify(k.publicKey), true);
  const ca = new X509Certificate(Buffer.from(issueCertificate({ commonName: 'A CA', publicKey: k.publicKey, privateKey: k.privateKey, serial: 1, notBefore: new Date('2020-01-01T00:00:00Z'), notAfter: new Date('2030-01-01T00:00:00Z'), ca: true })));
  assert.equal(ca.ca, true);
  const under = new X509Certificate(Buffer.from(issueCertificate({ commonName: 'Leaf', publicKey: ecKeys.publicKey, issuer: { commonName: 'A CA', privateKey: k.privateKey }, serial: 2, notBefore: new Date('2020-01-01T00:00:00Z'), notAfter: new Date('2030-01-01T00:00:00Z') })));
  assert.deepEqual([under.subject, under.issuer, under.ca], ['CN=Leaf', 'CN=A CA', false]);
  assert.equal(under.checkIssued(ca), true);
  assert.equal(under.verify(k.publicKey), true);
  const rsaSigned = new X509Certificate(Buffer.from(issueCertificate({ commonName: 'RSA Signed', publicKey: ecKeys.publicKey, privateKey: rsaKeys.privateKey, serial: 3, notBefore: new Date('2020-01-01T00:00:00Z'), notAfter: new Date('2030-01-01T00:00:00Z') })));
  assert.equal(rsaSigned.verify(rsaKeys.publicKey), true);
  assert.throws(() => issueCertificate({ commonName: 'x', publicKey: k.publicKey, serial: 1, notBefore: new Date(), notAfter: new Date() }), (e: Error) => e instanceof PdfSignError && e.message === 'a certificate needs a private key to sign it');
  const ext = new Map(parseDer(big).node.children[0]!.children.at(-1)!.children[0]!.children.map((e) => [oidOf(e.children[0]!), e]));
  assert.equal(ext.get('2.5.29.19')!.children.length, 3, 'basic constraints are critical');
  assert.equal(ext.get('2.5.29.15')!.children.length, 3, 'so is key usage');
  assert.equal(hex(ext.get('2.5.29.15')!.children[2]!.content), '030206c0', 'digitalSignature and nonRepudiation');
  const caExt = new Map(parseDer(issueCertificate({ commonName: 'CA', publicKey: k.publicKey, privateKey: k.privateKey, serial: 1, notBefore: new Date(), notAfter: new Date(Date.now() + 1000), ca: true })).node.children[0]!.children.at(-1)!.children[0]!.children.map((e) => [oidOf(e.children[0]!), e]));
  assert.equal(hex(caExt.get('2.5.29.15')!.children[2]!.content), '03020106', 'keyCertSign and cRLSign');
  assert.equal(hex(caExt.get('2.5.29.19')!.children[2]!.content), '30030101ff', 'cA true');
  assert.equal(hex(ext.get('2.5.29.19')!.children[2]!.content), '3000', 'cA absent');
});

// ---------------------------------------------------------------- hardening: cross-reference streams, predictors, page tree, form fields

/** A PDF whose cross-reference is a Flate stream with PNG predictors chosen row by row (independent of the reader's code). */
function predicted(o: { filters: number[]; W: [number, number, number]; columns: number; bpc?: number; colors?: number; dictExtra?: string; filterEntry?: string; parmsEntry?: string; keepEnd?: boolean; size?: number; badLength?: boolean; wText?: string }): Buffer {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'];
  let body = '%PDF-1.7\n';
  const off: number[] = [0];
  objs.forEach((x, i) => {
    off.push(body.length);
    body += `${i + 1} 0 obj\n${x}\nendobj\n`;
  });
  off.push(body.length);
  const bytes = (v: number, n: number) => Array.from({ length: n }, (_, i) => (v >> (8 * (n - 1 - i))) & 255);
  const rows = off.map((x, i) => (i === 0 ? [...bytes(0, o.W[0]), ...bytes(0, o.W[1]), ...bytes(255, o.W[2])] : [...bytes(1, o.W[0]), ...bytes(x, o.W[1]), ...bytes(0, o.W[2])]));
  const bpp = Math.max(1, Math.ceil(((o.colors ?? 1) * (o.bpc ?? 8)) / 8));
  const raw: number[] = [];
  rows.forEach((row, r) => {
    const f = o.filters[r % o.filters.length]!;
    raw.push(f);
    row.forEach((v, i) => {
      const a = i >= bpp ? row[i - bpp]! : 0;
      const b = r > 0 ? rows[r - 1]![i]! : 0;
      const c = r > 0 && i >= bpp ? rows[r - 1]![i - bpp]! : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw.push((v - pred + 256) & 255);
    });
  });
  const z = deflateSync(Buffer.from(raw));
  const parms = o.parmsEntry ?? `<< /Predictor 12 /Columns ${o.columns}${o.bpc ? ` /BitsPerComponent ${o.bpc}` : ''}${o.colors ? ` /Colors ${o.colors}` : ''} >>`;
  const d = `<< /Type /XRef /Size ${o.size ?? off.length} /W [${o.wText ?? o.W.join(' ')}] /Root 1 0 R ${o.dictExtra ?? ''} /Filter ${o.filterEntry ?? '/FlateDecode'} /DecodeParms ${parms} /Length ${o.badLength ? 3 : z.length} >>`;
  const tail = `\nendstream\nendobj\nstartxref\n${off.at(-1)}\n%%EOF\n`;
  return Buffer.concat([Buffer.from(body, 'latin1'), Buffer.from(`${off.length} 0 obj\n${d}\nstream\n`, 'latin1'), z, Buffer.from(o.keepEnd === false ? tail.replace('endstream', 'endstrXam') : tail, 'latin1')]);
}
const entriesOf = (b: Buffer) => [...readDoc(b).entries].map(([n, e]) => `${n}:${e.type}:${e.a}:${e.b}`).join(' ');

test('cross-reference streams: every PNG predictor, with one and two bytes per pixel, in any mix', () => {
  const want = (b: Buffer) => {
    const t = b.toString('latin1');
    const o = [1, 2, 3].map((n) => t.indexOf(`\n${n} 0 obj`) + 1);
    const x = t.lastIndexOf('startxref\n') + 10;
    return `0:1:-1:255 1:1:${o[0]}:0 2:1:${o[1]}:0 3:1:${o[2]}:0 4:1:${Number(t.slice(x, t.indexOf('\n', x)))}:0`;
  };
  for (const f of [[0], [1], [2], [3], [4], [0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 2, 1, 4, 3]]) {
    const one = predicted({ filters: f, W: [1, 3, 1], columns: 5 });
    assert.equal(entriesOf(one), want(one), `one byte per pixel, filters ${f}`);
    assert.equal(readDoc(one).usesXrefStream, true);
    assert.equal(serialize(readDoc(one).get(1)), '<</Type /Catalog /Pages 2 0 R>>');
    const two = predicted({ filters: f, W: [1, 3, 2], columns: 3, bpc: 16 });
    assert.equal(entriesOf(two), want(two), `two bytes per pixel, filters ${f}`);
    const three = predicted({ filters: f, W: [1, 3, 2], columns: 2, bpc: 8, colors: 3 });
    assert.equal(entriesOf(three), want(three), `three bytes per pixel, filters ${f}`);
  }
  const abbreviated = predicted({ filters: [1], W: [1, 3, 1], columns: 5, filterEntry: '/Fl' });
  assert.equal(entriesOf(abbreviated), want(abbreviated), 'the short name of the filter');
  const arrays = predicted({ filters: [2], W: [1, 3, 1], columns: 5, filterEntry: '[/FlateDecode]', parmsEntry: '[<< /Predictor 15 /Columns 5 >>]' });
  assert.equal(entriesOf(arrays), want(arrays), 'one filter in an array; predictors 10 to 15 are the same');
  const wrongLength = predicted({ filters: [2], W: [1, 3, 1], columns: 5, badLength: true });
  assert.equal(entriesOf(wrongLength), want(wrongLength), 'a wrong /Length falls back to looking for endstream');
  const w0 = predicted({ filters: [0], W: [0, 3, 1], columns: 4 });
  assert.match(entriesOf(w0), /^0:1:\d+:255 1:1:/, 'without a type field every entry is in use');
  const e = (f: Parameters<typeof predicted>[0]) => refusal(() => readDoc(predicted(f)));
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, parmsEntry: '<< /Predictor 2 >>' }), 'this stream uses a predictor that is not supported');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, parmsEntry: '<< /Predictor 9 >>' }), 'this stream uses a predictor that is not supported');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, parmsEntry: '<< /Predictor 10 /Columns 5 >>' }), 'NO ERROR', '10 is the first PNG predictor');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, parmsEntry: '<< /Predictor 12 /Columns 0 >>' }), 'a stream predictor has impossible parameters');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, parmsEntry: '<< /Predictor 12 /Columns /x >>' }), 'a stream predictor has impossible parameters');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, parmsEntry: '<< /Predictor 12 /Columns 5 /BitsPerComponent 0 >>' }), 'a stream predictor has impossible parameters');
  assert.equal(e({ filters: [5], W: [1, 3, 1], columns: 5 }), 'a stream row has an unknown predictor');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, filterEntry: '/LZWDecode' }), 'only Flate-compressed streams are read');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, filterEntry: '(Flate)' }), 'only Flate-compressed streams are read');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, filterEntry: '[/ASCIIHexDecode /FlateDecode]' }), 'stacked stream filters are not supported');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, keepEnd: false, badLength: true }), 'a stream has no end');
  for (const wText of ['1 3', '1 9 1', '1 3 1 1', '-1 3 1', '1 /x 1', '']) assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, wText }), 'a cross-reference stream has bad field widths', wText);
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, wText: '1 3 1' }), 'NO ERROR');
  assert.equal(e({ filters: [2], W: [1, 3, 1], columns: 5, size: 9 }), 'a cross-reference stream is cut short');
  const damaged = predicted({ filters: [2], W: [1, 3, 1], columns: 5 });
  const at = damaged.indexOf('stream\n', damaged.indexOf('/Type /XRef')) + 7;
  damaged[at + 3] = damaged[at + 3]! ^ 0xff;
  assert.equal(refusal(() => readDoc(damaged)), 'a compressed stream is damaged or too large');
});

test('the cross-reference: tables, sections, updates, hybrids and every way they can be wrong', () => {
  const m = mini(['<< /A 1 >>']).toString('latin1');
  const bad = (f: (t: string) => string) => refusal(() => readDoc(Buffer.from(f(m), 'latin1')));
  assert.equal(bad((t) => t.replace('xref\n0 5', 'xref\nx 5')), 'a cross-reference subsection is not valid');
  assert.equal(bad((t) => t.replace('xref\n0 5', 'xref\n0 y')), 'a cross-reference subsection is not valid');
  assert.equal(bad((t) => t.replace('xref\n0 5', 'xref\n0 -1')), 'a cross-reference subsection is not valid');
  assert.equal(bad((t) => t.replace('xref\n0 5', 'xref\n0 10000001')), 'a cross-reference subsection is not valid');
  assert.equal(bad((t) => t.replace('xref\n0 5', 'xref\n0.5 5')), 'a cross-reference subsection is not valid');
  assert.equal(bad((t) => t.replace('xref\n0 5', 'xref\n0 5.5')), 'a cross-reference subsection is not valid');
  assert.equal(bad((t) => t.replace(/(\d{10}) 00000 n /, '$1 0000 n ')), 'a cross-reference entry is not valid');
  assert.equal(bad((t) => t.replace(/(\d{10}) 00000 n /, '$1 000000 n ')), 'a cross-reference entry is not valid');
  assert.equal(bad((t) => t.replace(/(\d{10}) 00000 n /, '$1 00000 x ')), 'a cross-reference entry is not valid');
  assert.equal(bad((t) => t.replace(/(\d{10}) 00000 n /, '000000001 00000 n ')), 'a cross-reference entry is not valid');
  assert.equal(bad((t) => t.replace(/(\d{10}) 00000 n /, '00000000001 00000 n ')), 'a cross-reference entry is not valid');
  assert.equal(bad((t) => t.replace(/(\d{10}) 00000 n /, 'abcdefghij 00000 n ')), 'a cross-reference entry is not valid');
  assert.equal(bad((t) => t.replace(/trailer\n<<[^\n]*>>/, 'trailer\n5')), 'the trailer is not a dictionary');
  assert.equal(bad((t) => t.replace(/\/Root 1 0 R /, '')), 'the PDF has no document catalog');
  assert.equal(bad((t) => t.replace(/\/Root 1 0 R /, '/Root 1 ')), 'the PDF has no document catalog');
  assert.equal(bad((t) => t.replace(/startxref\n\d+/, 'startxref\n3')), 'no object where the cross-reference says at 3');
  assert.equal(bad((t) => t.replace(/startxref\n\d+/, 'startxref\n99999999')), 'an offset points outside the file');
  assert.equal(bad((t) => t.replace(/startxref\n\d+/, `startxref\n${t.indexOf('1 0 obj')}`)), 'the cross-reference is neither a table nor a stream');
  assert.equal(bad((t) => t.replace('startxref', 'startxrefx')), 'the PDF has no startxref');
  assert.equal(bad((t) => t.replace(/startxref\n\d+/, 'startxref\nabc')), 'the PDF has no startxref');
  assert.equal(bad((t) => t.replace(/startxref\n\d+/, 'startxref\n1234567890123')), 'an offset points outside the file', 'twelve digits are read, and that is far outside');
  assert.equal(bad((t) => `${t}${'x'.repeat(3000)}`), 'the PDF has no startxref', 'startxref is looked for in the last 2048 bytes');
  assert.equal(bad((t) => `${t}${'\n'.repeat(1000)}`), 'NO ERROR', 'but trailing newlines are fine');
  assert.equal(bad(() => 'short'), 'that is not a PDF');
  assert.equal(bad((t) => t.replace('%PDF-', '%PDG-')), 'that is not a PDF');
  assert.equal(refusal(() => readDoc(Buffer.from('%PDF-1.7\n'.padEnd(19, ' ')))), 'that is not a PDF', 'under 20 bytes');
  assert.equal(refusal(() => readDoc(Buffer.from('%PDF-1.7\n'.padEnd(20, ' ')))), 'the PDF has no startxref');
  // objects: found where the table says, free ones are null, a wrong number is refused
  const d = readDoc(mini(['<< /A 1 >>']));
  assert.equal(serialize(d.get(4)), '<</A 1>>');
  assert.equal(d.get(99), null, 'an object that is not in the table');
  assert.equal(d.get(0), null, 'object 0 is free');
  assert.equal(d.resolve(undefined), null);
  assert.equal(d.resolve(5), 5);
  assert.equal(serialize(d.resolve({ kind: 'ref', num: 4, gen: 0 })), '<</A 1>>');
  const swapped = m.replace(/(\d{10}) 00000 n \n(\d{10}) 00000 n /, '$2 00000 n \n$1 00000 n ');
  assert.equal(refusal(() => readDoc(Buffer.from(swapped, 'latin1')).get(1)), 'object 1 is not where the cross-reference says');
  const chain = (n: number) => build(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', ...Array.from({ length: n }, (_, i) => (i === n - 1 ? '(end)' : `${i + 4} 0 R`))]);
  assert.equal(textOf(readDoc(chain(16)).resolve({ kind: 'ref', num: 3, gen: 0 })), 'end', 'sixteen hops are followed');
  assert.deepEqual(readDoc(chain(18)).resolve({ kind: 'ref', num: 3, gen: 0 }), { kind: 'ref', num: 19, gen: 0 }, 'a longer chain is given up on (the loop guard), with the reference it stopped at');
  assert.deepEqual(readDoc(build(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] >>', '3 0 R'])).resolve({ kind: 'ref', num: 3, gen: 0 }), { kind: 'ref', num: 3, gen: 0 }, 'a reference to itself ends too');
  // an update: the newest entry wins, a freed object is null, an older table is still used for the rest
  const base1 = mini(['<< /A 1 >>', '<< /B 2 >>']);
  const upd = appendUpdate(base1, { 4: '<< /A 99 >>' });
  assert.equal(serialize(readDoc(upd).get(4)), '<</A 99>>');
  assert.equal(serialize(readDoc(upd).get(5)), '<</B 2>>', 'objects the update does not mention come from the older table');
  assert.equal(serialize(readDoc(upd).get(1)), '<</Type /Catalog /Pages 2 0 R>>');
  const t = Buffer.from(base1).toString('latin1');
  const freed = Buffer.from(`${t}xref\n4 1\n0000000000 00001 f \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${readDoc(base1).lastXref} >>\nstartxref\n${t.length}\n%%EOF\n`, 'latin1');
  assert.equal(readDoc(freed).get(4), null, 'a freed object is gone even though the older table lists it');
  assert.equal(serialize(readDoc(freed).get(5)), '<</B 2>>');
  assert.equal(readDoc(upd).lastXref, Buffer.from(upd).toString('latin1').lastIndexOf('\nxref\n') + 1, 'lastXref is where the newest section starts');
  const hybridMain = `${t}`;
  const hy = Buffer.from(`${hybridMain}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${readDoc(base1).lastXref} /XRefStm 99999999 >>\nstartxref\n${t.length}\n%%EOF\n`, 'latin1');
  assert.equal(refusal(() => readDoc(hy)), 'an offset points outside the file', 'the XRefStm is followed');
  const selfRef = Buffer.from(`${hybridMain}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 6 /Root 1 0 R /XRefStm ${t.length} >>\nstartxref\n${t.length}\n%%EOF\n`, 'latin1');
  assert.equal(refusal(() => readDoc(selfRef)), 'NO ERROR', 'an XRefStm that names the section itself is not followed again');
  const prevLoop = Buffer.from(`${hybridMain}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${t.length} >>\nstartxref\n${t.length}\n%%EOF\n`, 'latin1');
  assert.equal(refusal(() => readDoc(prevLoop)), 'the cross-reference sections loop');
});

test('the page tree: order, nesting, loops, and a catalog that is not a dictionary', () => {
  const cat = '<< /Type /Catalog /Pages 2 0 R >>';
  const nested = build([cat, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 3 >>', '<< /Type /Pages /Kids [5 0 R 6 0 R] /Parent 2 0 R >>', '<< /Type /Page >>', '<< /Type /Page /N 1 >>', '<< /Type /Page /N 2 >>']);
  assert.deepEqual(pageRefs(readDoc(nested)).map((r) => r.num), [5, 6, 4]);
  assert.deepEqual(pageRefs(readDoc(build([cat, '<< /Type /Pages /Kids 3 0 R >>', '[4 0 R 5 0 R]', '<< /Type /Page >>', '<< /Type /Page >>']))).map((r) => r.num), [4, 5], 'Kids as an indirect array');
  assert.deepEqual(pageRefs(readDoc(build([cat, '<< /Type /Pages /Kids [2 0 R 3 0 R 2 0 R] >>', '<< /Type /Page >>']))).map((r) => r.num), [3], 'a loop is not followed, and a page is listed once');
  assert.deepEqual(pageRefs(readDoc(build([cat, '<< /Type /Pages /Kids [3 0 R 3 0 R] >>', '<< /Type /Page >>']))).map((r) => r.num), [3]);
  assert.deepEqual(pageRefs(readDoc(build([cat, '<< /Type /Pages /Kids [9 0 R 5 (x) 3 0 R] >>', '<< /Type /Page >>']))).map((r) => r.num), [3], 'missing and non-reference kids are skipped');
  assert.deepEqual(pageRefs(readDoc(build([cat, '<< /Type /Pages /Kids [3 0 R] >>', '(not a dict)']))).map((r) => r.num), [], 'a kid that is not a dictionary is no page');
  assert.deepEqual(pageRefs(readDoc(build([cat, '(nothing)']))).map((r) => r.num), [], 'a Pages entry that is not a dictionary');
  assert.deepEqual(pageRefs(readDoc(build(['<< /Type /Catalog >>']))).map((r) => r.num), [], 'no Pages');
  const chain = (levels: number) => build([cat, ...Array.from({ length: levels }, (_, i) => `<< /Type /Pages /Kids [${i + 3} 0 R] >>`), '<< /Type /Page >>']);
  assert.deepEqual(pageRefs(readDoc(chain(32))).map((r) => r.num), [34], 'a page 32 levels down is found');
  assert.deepEqual(pageRefs(readDoc(chain(33))).map((r) => r.num), [], 'one level more is not');
  const wide = build([cat, `<< /Type /Pages /Kids [${Array.from({ length: 3 }, () => '3 0 R').join(' ')}] >>`, '<< /Type /Page >>']);
  assert.equal(pageRefs(readDoc(wide)).length, 1);
  assert.equal(refusal(() => pageRefs(readDoc(build(['[1 2]'])))), 'the document catalog is not a dictionary');
  assert.equal(refusal(() => signPdf(build(['[1 2]']), opts())), 'the document catalog is not a dictionary');
  assert.equal(refusal(() => signPdf(build([cat, '<< /Type /Pages /Kids [] >>']), opts())), 'the document has 0 page(s); there is no page 1');
});

test('form fields: full names, inherited types, unsigned fields reported once, loops and depth', () => {
  const pg = '<< /Type /Page /Parent 2 0 R >>';
  const form = (fields: string[], acro = '/Fields [4 0 R]') => build([`<< /Type /Catalog /Pages 2 0 R /AcroForm << ${acro} >> >>`, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', pg, ...fields]);
  const un = (b: Buffer) => verifyPdf(b, { now: NOW }).unsignedFields;
  assert.deepEqual(un(form(['<< /FT /Sig /T (Sign) >>'])), ['Sign']);
  assert.deepEqual(un(form(['<< /T (Group) /Kids [5 0 R 6 0 R] /FT /Sig >>', '<< /T (First) >>', '<< /T (Second) /FT /Tx >>'])), ['Group.First'], 'the type is inherited; a field of another type is not a signature');
  assert.deepEqual(un(form(['<< /T (A) /Kids [5 0 R] >>', '<< /T (B) /Kids [6 0 R] >>', '<< /T (C) /FT /Sig >>'])), ['A.B.C']);
  assert.deepEqual(un(form(['<< /T (Group) /FT /Sig /Kids [5 0 R 6 0 R] >>', '<< /Subtype /Widget >>', '<< /Subtype /Widget >>'])), ['Group', 'Group'].slice(0, 1), 'widgets without a name belong to their parent field');
  assert.deepEqual(un(form(['<< /FT /Sig /T (X) >>', '<< /FT /Sig /T (X) >>'], '/Fields [4 0 R 5 0 R]')), ['X'], 'the same name twice is reported once');
  assert.deepEqual(un(form(['<< /FT /Sig /T (X) >>'], '/Fields [4 0 R 4 0 R]')), ['X'], 'the same field twice is read once');
  assert.deepEqual(un(form(['<< /FT /Sig /T (X) >>'], '/Fields [4 0 R 9 0 R (x) 7]')), ['X'], 'broken entries are skipped');
  assert.deepEqual(un(form(['<< /FT /Sig /T (X) /V null >>'])), ['X']);
  assert.deepEqual(un(form(['<< /FT /Sig /T (X) /V 12 >>'])), ['X'], 'a value that is not a dictionary is no signature');
  assert.deepEqual(un(form(['<< /FT /Sig /T (X) /V 9 0 R >>'])), ['X'], 'nor one that is missing');
  assert.deepEqual(un(form(['<< /FT /Sig /T (Caf\\351) >>'])), ['Café']);
  assert.deepEqual(un(form(['<< /FT /Sig /T <FEFF00E9> >>'])), ['é']);
  assert.deepEqual(un(form(['<< /FT /Sig /T (A) /Kids [] >>'])), ['A'], 'an empty Kids list leaves the field itself');
  assert.deepEqual(un(form(['<< /FT /Sig /T (A) /Kids 7 >>'])), ['A']);
  assert.deepEqual(un(form(['<< /FT /Sig /T (A) /Kids [4 0 R] >>'])), [], 'a field that is its own kid is not followed (and has no terminal field)');
  assert.deepEqual(un(build(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] >>', pg])), []);
  assert.deepEqual(un(build(['<< /Type /Catalog /Pages 2 0 R /AcroForm 7 >>', '<< /Type /Pages /Kids [3 0 R] >>', pg])), [], 'an AcroForm that is not a dictionary');
  assert.deepEqual(un(build(['<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields 3 >> >>', '<< /Type /Pages /Kids [3 0 R] >>', pg])), [], 'Fields that is not a list');
  assert.deepEqual(un(build(['(not a dict)'])), []);
  const deep = (n: number) => form(Array.from({ length: n }, (_, i) => (i === n - 1 ? '<< /T (leaf) /FT /Sig >>' : `<< /T (n${i}) /Kids [${i + 5} 0 R] >>`)));
  assert.deepEqual(un(deep(17)).length, 1, 'seventeen levels (depth 16) are read');
  assert.deepEqual(un(deep(18)), [], 'one more is not');
  const many = form(['<< /FT /Sig /T (Only) >>']);
  assert.equal(verifyPdf(many, { now: NOW }).signatures.length, 0);
  const typed = verifyPdf(form(['<< /FT /Sig /T (Sig1) >>', '<< /FT /Tx /T (Text) >>', '<< /T (NoType) >>'], '/Fields [4 0 R 5 0 R 6 0 R]'), { now: NOW });
  assert.deepEqual([typed.signatures, typed.unsignedFields], [[], ['Sig1']]);
});
