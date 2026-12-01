import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Consent } from '../consent/index.ts';
import { SignatureCapture, intentStatement } from '../signature-capture/index.ts';
import { createCertificate, issue, parseRequest } from '../trusted-timestamp/index.ts';
import { SealRefused, Sealer, certificateHtml, certificateLines, certificatePdf, sealIdFromLink, verifyHtml } from './index.ts';
import type { Report, SealRecord, SignerEntry } from './index.ts';

const T0 = new Date('2025-06-01T12:00:00Z');
const key = randomBytes(24).toString('hex');
const doc = Buffer.from('%PDF-1.7\nthe lease, every page\n%%EOF');
const ev = (c: string) => createHash('sha256').update(c).digest('hex');
const signers: SignerEntry[] = [
  { id: 'u2', name: 'Bo Chen', email: 'bo@example.org', method: 'typed', signedAt: '2025-06-01T11:30:00Z', evidenceSha256: ev('bo') },
  { id: 'u1', name: 'Ana Silva', method: 'drawn', signedAt: '2025-06-01T11:00:00Z', evidenceSha256: ev('ana'), ip: '203.0.113.7' },
];

const tsa = () => {
  const ca = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const k = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const nb = new Date('2025-01-01T00:00:00Z');
  const na = new Date('2035-01-01T00:00:00Z');
  const caCert = createCertificate({ subject: { commonName: 'Seal Test CA' }, publicKey: ca.publicKey, signingKey: ca.privateKey, serial: 1n, notBefore: nb, notAfter: na, kind: 'ca' });
  const cert = createCertificate({ subject: { commonName: 'Seal Test TSA' }, issuer: { commonName: 'Seal Test CA' }, publicKey: k.publicKey, signingKey: ca.privateKey, serial: 2n, notBefore: nb, notAfter: na, kind: 'tsa' });
  let n = 1n;
  return { ca: caCert, at: (when: string) => async (req: Buffer) => issue(req, { certificate: cert, privateKey: k.privateKey, policy: '1.2.3.4', now: () => new Date(when), nextSerial: () => n++ }) };
};

const make = (o: Partial<ConstructorParameters<typeof Sealer>[0]> = {}) => new Sealer({ sealKey: key, baseUrl: 'https://sign.example.com', now: () => new Date('2025-06-01T12:05:00Z'), ...o });
const input = (o: Partial<Parameters<Sealer['seal']>[0]> = {}) => ({ id: 'seal-001', title: 'Lease agreement', document: doc, signers, completedAt: T0, ...o });
const stamped = () => {
  const t = tsa();
  return { t, sealer: make({ timestamp: t.at('2025-06-01T12:00:30Z'), trustedRoots: [t.ca], nonce: () => 99n }) };
};
const names = (r: { checks: readonly { name: string; ok: boolean }[] }) => r.checks.map((c) => `${c.name}:${c.ok ? 'ok' : 'FAIL'}`).join(' ');

test('a seal records the document hash and size, signers in order of signing, and a hash over all of it', async () => {
  const r = await make().seal(input());
  assert.equal(r.manifest.documentSha256, createHash('sha256').update(doc).digest('hex'));
  assert.equal(r.manifest.documentBytes, doc.length);
  assert.deepEqual(r.manifest.signers.map((s) => s.id), ['u1', 'u2']);
  assert.equal(r.manifest.completedAt, '2025-06-01T12:00:00.000Z');
  assert.match(r.manifestSha256, /^[0-9a-f]{64}$/);
  assert.equal(r.timestamp, undefined);
  const again = await make().seal(input({ signers: [...signers].reverse() }));
  assert.equal(again.manifestSha256, r.manifestSha256, 'the order signers are listed in does not matter');
  assert.equal(again.mac, r.mac);
});

test('the verification link carries a key derived from the seal; ids alone are not enough', async () => {
  const s = make();
  const r = await s.seal(input());
  assert.match(r.link, /^https:\/\/sign\.example\.com\/verify\/seal-001\?k=[A-Za-z0-9_-]{22}$/);
  assert.equal(sealIdFromLink(r.link), 'seal-001');
  assert.equal(s.linkMatches(r.link, r), true);
  // The tamper always changes the key's first character (replacing it with 'A' was a no-op one time in 64).
  const tampered = r.link.replace(/k=(.)/, (_, c: string) => `k=${c === 'A' ? 'B' : 'A'}`);
  assert.notEqual(tampered, r.link);
  assert.equal(s.linkMatches(tampered, r), false);
  assert.equal(s.linkMatches(r.link.replace('seal-001', 'seal-002'), r), false);
  assert.throws(() => sealIdFromLink('https://sign.example.com/verify/x'), /not a verification link/);
  const other = await make({ sealKey: randomBytes(24).toString('hex') }).seal(input());
  assert.notEqual(other.link, r.link, 'another key gives another link');
});

test('an untouched document passes every check, with an independent timestamp', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  assert.equal(r.timestamp?.genTime, '2025-06-01T12:00:30.000Z');
  assert.equal(r.timestamp?.tsa, 'CN=Seal Test TSA');
  const rep = sealer.verify(doc, r);
  assert.equal(rep.ok, true);
  assert.equal(rep.dated, true);
  assert.equal(names(rep), 'document:ok manifest:ok seal:ok timestamp:ok');
  assert.match(rep.checks[3]!.detail, /timestamped 2025-06-01T12:00:30.000Z by CN=Seal Test TSA/);
});

test('a changed document is reported with where it first differs from the archived original', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const bad = Buffer.from(doc);
  bad[20] = bad[20]! ^ 1;
  const rep = sealer.verify(bad, r, { original: doc });
  assert.equal(rep.ok, false);
  assert.equal(names(rep), 'document:FAIL manifest:ok seal:ok timestamp:ok');
  assert.match(rep.checks[0]!.detail, /has changed since it was sealed/);
  assert.deepEqual(rep.tamper, { firstDifference: 20, presentedBytes: doc.length, originalBytes: doc.length });
  const longer = Buffer.concat([doc, Buffer.from('extra page')]);
  const rep2 = sealer.verify(longer, r, { original: doc });
  assert.match(rep2.checks[0]!.detail, new RegExp(`${longer.length} bytes; ${doc.length} were sealed`));
  assert.equal(rep2.tamper?.firstDifference, doc.length);
  assert.equal(sealer.verify(doc, r, { original: doc }).tamper?.firstDifference, null);
});

test('a record whose signers or title were edited fails the manifest and the seal, even if the hash is recomputed', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const edited: SealRecord = { ...r, manifest: { ...r.manifest, signers: r.manifest.signers.map((s, i) => (i ? { ...s, name: 'Eve Mallory' } : s)) } };
  assert.equal(names(sealer.verify(doc, edited)), 'document:ok manifest:FAIL seal:FAIL timestamp:ok');
  const rehash = createHash('sha256').update(JSON.stringify(edited.manifest)).digest('hex');
  const forged: SealRecord = { ...edited, manifestSha256: rehash };
  const rep = sealer.verify(doc, forged);
  assert.equal(rep.ok, false);
  assert.ok(rep.checks.find((c) => c.name === 'seal' && !c.ok), 'without the key the seal cannot be remade');
  assert.ok(rep.checks.find((c) => c.name === 'timestamp' && !c.ok), 'and the timestamp covers the old hash');
});

test('a record made under another key does not verify here', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const stranger = make({ sealKey: randomBytes(24).toString('hex'), trustedRoots: [] });
  assert.match(stranger.verify(doc, r).checks[2]!.detail, /not made by this service/);
});

test('without a timestamp the seal is intact but undated, said plainly', async () => {
  const s = make();
  const r = await s.seal(input());
  const rep = s.verify(doc, r);
  assert.equal(rep.ok, true);
  assert.equal(rep.dated, false);
  assert.equal(rep.checks[3]!.optional, true);
  assert.match(rep.checks[3]!.detail, /rests on this service alone/);
});

test('a timestamp from an authority not trusted, or dated before completion, is refused', async () => {
  const t = tsa();
  const stranger = tsa();
  await assert.rejects(make({ timestamp: t.at('2025-06-01T12:00:30Z'), trustedRoots: [stranger.ca] }).seal(input()), /does not chain to a trusted root/);
  await assert.rejects(make({ timestamp: t.at('2025-06-01T11:00:00Z'), trustedRoots: [t.ca] }).seal(input()), SealRefused);
  const good = make({ timestamp: t.at('2025-06-01T12:00:30Z'), trustedRoots: [t.ca], nonce: () => 5n });
  const r = await good.seal(input());
  const verifier = make({ trustedRoots: [stranger.ca] });
  const rep = verifier.verify(doc, r);
  assert.equal(rep.ok, false);
  assert.match(rep.checks[3]!.detail, /does not chain/);
});

test('a timestamp lifted from another seal does not fit this one', async () => {
  const { sealer } = stamped();
  const a = await sealer.seal(input());
  const b = await sealer.seal(input({ id: 'seal-002', title: 'Another' }));
  const swapped: SealRecord = { ...b, timestamp: a.timestamp! };
  assert.equal(sealer.verify(doc, swapped).checks[3]!.ok, false);
});

test('signer evidence is checked against the hashes in the seal, using the signature-capture block', async () => {
  const clock = { d: T0 };
  const consent = new Consent(() => clock.d);
  consent.publish({ doc: 'esign', version: 1, effective: '2025-01-01', requiresAgreement: true, required: true, summary: 'e-sign' });
  consent.agree('u1', 'esign', 'page');
  const cap = new SignatureCapture({ consent, consentDoc: 'esign', sealKey: key, now: () => clock.d, newId: () => 'sig1' });
  const rec = cap.capture({ signerId: 'u1', signerName: 'Ana Silva', documentSha256: createHash('sha256').update(doc).digest('hex'), documentTitle: 'Lease agreement', intentShown: intentStatement('Ana Silva', 'Lease agreement'), body: { method: 'typed', name: 'Ana Silva', style: 'script-1' }, evidence: { ip: '203.0.113.7', userAgent: 'x' } });
  const s = make();
  const r = await s.seal(input({ signers: [{ id: 'u1', name: 'Ana Silva', method: 'typed', signedAt: rec.capturedAt, evidenceSha256: rec.bundleSha256 }], completedAt: new Date('2025-06-01T12:01:00Z') }));
  const good = s.verify(doc, r, { evidence: { u1: { bundleSha256: rec.bundleSha256, ok: cap.verify(rec).ok } } });
  assert.equal(good.checks.at(-1)!.detail, "every signer's evidence record is intact");
  assert.equal(good.ok, true);
  const tampered = s.verify(doc, r, { evidence: { u1: { bundleSha256: rec.bundleSha256, ok: cap.verify({ ...rec, signerName: 'Eve' }).ok } } });
  assert.equal(tampered.ok, false);
  assert.match(tampered.checks.at(-1)!.detail, /altered for: Ana Silva/);
  assert.match(s.verify(doc, r, { evidence: {} }).checks.at(-1)!.detail, /missing or altered for: Ana Silva/);
});

test('sealing refuses what it should', async () => {
  const s = make();
  await assert.rejects(s.seal(input({ id: 'bad id!' })), /seal id/);
  await assert.rejects(s.seal(input({ title: '  ' })), /title/);
  await assert.rejects(s.seal(input({ signers: [] })), /no signers/);
  await assert.rejects(s.seal(input({ document: new Uint8Array(0) })), /empty/);
  await assert.rejects(s.seal(input({ signers: [signers[0]!, signers[0]!] })), /appears twice/);
  await assert.rejects(s.seal(input({ signers: [{ ...signers[0]!, evidenceSha256: 'zz' }] })), /no evidence hash/);
  await assert.rejects(s.seal(input({ signers: [{ ...signers[0]!, signedAt: 'yesterday' }] })), /no valid signing time/);
  await assert.rejects(s.seal(input({ signers: [{ ...signers[0]!, signedAt: '2025-06-02T00:00:00Z' }] })), /signed after the document was completed/);
});

test('the sealer is refused a short key and an insecure link base', () => {
  assert.throws(() => make({ sealKey: 'short' }), /too short/);
  assert.throws(() => make({ baseUrl: 'http://sign.example.com' }), /must be https/);
  assert.throws(() => make({ baseUrl: 'https://sign.example.com/?x=1' }), /no query/);
  assert.doesNotThrow(() => make({ baseUrl: 'http://localhost:3000' }));
});

test('the certificate shows everything and escapes anything a signer typed', async () => {
  const evil = { ...signers[0]!, name: '<script>alert(1)</script> "Bo"', email: 'bo@example.org' };
  const r = await make().seal(input({ title: 'Lease <b>&</b>', signers: [evil, signers[1]!] }));
  const html = certificateHtml(r);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<b>'));
  assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62; &#34;Bo&#34;/);
  assert.match(html, /Lease &#60;b&#62;&#38;&#60;\/b&#62;/);
  assert.match(html, new RegExp(`href="${r.link.replace(/[?]/g, '\\?')}"`));
  const lines = certificateLines(r);
  assert.equal(lines[0], 'CERTIFICATE OF COMPLETION');
  assert.ok(lines.includes(`SHA-256: ${r.manifest.documentSha256}`));
  assert.ok(lines.includes('Timestamp: none (the date rests on this service alone)'));
  assert.equal(lines.at(-1), r.link);
});

test('the verify page lists each check in plain words and escapes details', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const bad = Buffer.from(doc);
  bad[3] = bad[3]! ^ 1;
  const html = verifyHtml(sealer.verify(bad, r, { original: doc }));
  assert.match(html, /could not be verified/);
  assert.match(html, /Failed: document/);
  assert.match(html, /Passed: seal/);
  assert.match(html, /first differs from the archived original at byte 3/);
  assert.match(verifyHtml(sealer.verify(doc, r)), /This document is intact/);
});

test('the certificate PDF is well formed: header, object offsets that match the xref table, and an end marker', async () => {
  const r = await make().seal(input({ title: 'Lease (with parens) \\ and non-ASCII é' }));
  const pdf = certificatePdf(r).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4\n'));
  assert.ok(pdf.endsWith('%%EOF\n'));
  const xrefAt = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1]);
  assert.equal(pdf.slice(xrefAt, xrefAt + 4), 'xref');
  const entries = [...pdf.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.equal(entries.length, 5);
  entries.forEach((off, i) => assert.equal(pdf.slice(off, off + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.match(pdf, /\(Document: Lease \\\(with parens\\\) \\\\ and non-ASCII \?\) Tj/);
  assert.match(pdf, /\/Count 1 /);
  const len = /\/Length (\d+) >>\nstream\n/.exec(pdf)!;
  const start = pdf.indexOf('stream\n', pdf.indexOf(len[0])) + 7;
  assert.equal(pdf.slice(start + Number(len[1]), start + Number(len[1]) + 10), '\nendstream');
});

test('a certificate with many signers runs over to more pages', async () => {
  const many: SignerEntry[] = Array.from({ length: 25 }, (_, i) => ({ id: `u${i}`, name: `Signer ${i}`, method: 'typed', signedAt: '2025-06-01T11:00:00Z', evidenceSha256: ev(String(i)) }));
  const r = await make().seal(input({ signers: many }));
  const pdf = certificatePdf(r).toString('latin1');
  assert.match(pdf, /\/Count 2 /);
  assert.equal([...pdf.matchAll(/\/Type \/Page /g)].length, 2);
});

// ---------------------------------------------------------------- what the seal is made of

const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');

test('the manifest hash is over one fixed canonical form: sorted keys, no spaces, no undefined members, independent of key order', async () => {
  const s = make();
  const one: SignerEntry = { id: 'u1', name: 'Ana', method: 'drawn', signedAt: '2025-06-01T11:00:00Z', evidenceSha256: ev('ana') };
  const bo: SignerEntry = { id: 'u2', name: 'Bo', email: 'bo@example.org', method: 'typed', signedAt: '2025-06-01T11:30:00Z', evidenceSha256: ev('bo') };
  const r = await s.seal(input({ title: ' Lease ', signers: [{ ...one, email: undefined, ip: undefined } as unknown as SignerEntry, bo] }));
  const canonical = `{"completedAt":"2025-06-01T12:00:00.000Z","documentBytes":${doc.length},"documentSha256":"${sha(doc)}","id":"seal-001","signers":[{"evidenceSha256":"${ev('ana')}","id":"u1","method":"drawn","name":"Ana","signedAt":"2025-06-01T11:00:00Z"},{"email":"bo@example.org","evidenceSha256":"${ev('bo')}","id":"u2","method":"typed","name":"Bo","signedAt":"2025-06-01T11:30:00Z"}],"title":"Lease","version":1}`;
  assert.equal(r.manifestSha256, sha(canonical));
  assert.equal(r.manifest.title, 'Lease', 'the title is stored trimmed');
  assert.equal(r.manifestSha256, (await s.seal(input({ title: 'Lease', signers: [one, bo] }))).manifestSha256, 'an undefined optional member is the same as an absent one');
  // The same record read back with its keys in another order still verifies: the hash does not depend on key order.
  const m = r.manifest;
  const shuffled: SealRecord = JSON.parse(JSON.stringify({ link: r.link, mac: r.mac, manifestSha256: r.manifestSha256, manifest: { title: m.title, signers: m.signers.map((x) => Object.fromEntries(Object.entries(x).reverse())), id: m.id, version: 1, documentBytes: m.documentBytes, completedAt: m.completedAt, documentSha256: m.documentSha256 } }));
  assert.equal(s.verify(doc, shuffled).ok, true);
  // Two different manifests never share a canonical form: a changed array order or a changed value changes the hash.
  const two = await s.seal(input({ title: 'Lease', signers: [one, { ...one, id: 'u0', name: 'Bo' }] }));
  assert.notEqual(two.manifestSha256, r.manifestSha256);
});

test('the mac and the link key are made with separate, labelled uses of the seal key', async () => {
  const s = make();
  const r = await s.seal(input());
  assert.equal(r.mac, createHmac('sha256', key).update(`seal|${r.manifestSha256}`).digest('base64url'));
  const k = createHmac('sha256', key).update(`link|seal-001|${r.manifestSha256}`).digest().subarray(0, 16).toString('base64url');
  assert.equal(r.link, `https://sign.example.com/verify/seal-001?k=${k}`);
  assert.notEqual(r.mac, createHmac('sha256', key).update(r.manifestSha256).digest('base64url'));
  const slash = await make({ baseUrl: 'https://sign.example.com/app/' }).seal(input());
  assert.match(slash.link, /^https:\/\/sign\.example\.com\/app\/verify\/seal-001\?k=/, 'one slash, not two');
});

test('the sealer accepts a key of exactly 16 characters and http only for the local loopback addresses', () => {
  assert.doesNotThrow(() => make({ sealKey: 'x'.repeat(16) }));
  assert.throws(() => make({ sealKey: 'x'.repeat(15) }), /too short/);
  for (const ok of ['http://localhost', 'http://127.0.0.1:8080', 'http://[::1]:8080']) assert.doesNotThrow(() => make({ baseUrl: ok }), ok);
  for (const bad of ['http://example.com', 'http://localhost.example.com', 'ftp://localhost', 'ws://localhost']) assert.throws(() => make({ baseUrl: bad }), /must be https/, bad);
  assert.throws(() => make({ baseUrl: 'https://sign.example.com/#top' }), /no query or fragment/);
});

test('sealing checks the edges of what it accepts', async () => {
  const s = make();
  assert.equal((await s.seal(input({ id: 'a'.repeat(64) }))).manifest.id, 'a'.repeat(64));
  for (const id of ['', 'a'.repeat(65), '!abc', 'abc!', 'a b']) await assert.rejects(s.seal(input({ id })), /seal id/, id);
  assert.equal((await s.seal(input({ title: 'T'.repeat(200) }))).manifest.title.length, 200);
  await assert.rejects(s.seal(input({ title: 'T'.repeat(201) })), /title/);
  const good = ev('x');
  for (const bad of [`zz${good}`, `${good}zz`, good.toUpperCase(), good.slice(1)]) await assert.rejects(s.seal(input({ signers: [{ ...signers[0]!, evidenceSha256: bad }] })), /no evidence hash/, bad);
  const atEnd = await s.seal(input({ signers: [{ ...signers[0]!, signedAt: T0.toISOString() }] }));
  assert.equal(atEnd.manifest.signers.length, 1, 'signing at the very moment of completion is allowed');
  const a = { ...signers[0]!, id: 'a', signedAt: '2025-06-01T11:00:00Z' };
  const b = { ...signers[0]!, id: 'b', signedAt: '2025-06-01T11:00:00Z' };
  assert.deepEqual((await s.seal(input({ signers: [b, a] }))).manifest.signers.map((x) => x.id), ['a', 'b'], 'the same moment is ordered by id');
  assert.equal((await s.seal(input({ signers: [b, a] }))).manifestSha256, (await s.seal(input({ signers: [a, b] }))).manifestSha256);
});

test('the timestamp request asks for the authority certificate and carries a fresh nonce; without one it derives a fixed one', async () => {
  const t = tsa();
  let sent: Buffer | undefined;
  const spy = async (req: Buffer) => { sent = req; return t.at('2025-06-01T12:00:30Z')(req); };
  const r = await make({ timestamp: spy, trustedRoots: [t.ca], nonce: () => 99n }).seal(input());
  const req = parseRequest(sent!);
  assert.equal(req.certReq, true);
  assert.equal(req.hashAlgorithm, 'sha256');
  assert.equal(req.imprint.toString('hex'), r.manifestSha256);
  assert.equal(req.nonce, 99n);
  assert.equal(r.timestamp?.nonce, '99');
  const derived = await make({ timestamp: spy, trustedRoots: [t.ca] }).seal(input());
  const want = BigInt(`0x${sha(`seal-001|2025-06-01T12:05:00.000Z`).slice(0, 15)}`);
  assert.equal(parseRequest(sent!).nonce, want);
  assert.equal(derived.timestamp?.nonce, want.toString());
  assert.equal(make({ trustedRoots: [t.ca] }).verify(doc, derived).checks[3]!.ok, true);
});

test('a timestamp is refused with no trusted roots, and one dated exactly at completion is accepted', async () => {
  const t = tsa();
  await assert.rejects(make({ timestamp: t.at('2025-06-01T12:00:30Z') }).seal(input()), /does not chain to a trusted root/);
  await assert.rejects(make({ timestamp: t.at('2025-06-01T11:59:59Z'), trustedRoots: [t.ca] }).seal(input()), /before the document was completed/);
  const exact = make({ timestamp: t.at('2025-06-01T12:00:00Z'), trustedRoots: [t.ca], nonce: () => 7n });
  const r = await exact.seal(input());
  assert.equal(exact.verify(doc, r).ok, true);
  const rep = make().verify(doc, r);
  assert.equal(rep.ok, false, 'a verifier that trusts no authority cannot vouch for the date');
  assert.match(rep.checks[3]!.detail, /does not chain to a trusted root/);
  assert.equal(rep.timestamp, undefined);
});

test('verification reports each check in plain words, and the verified timestamp', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const rep = sealer.verify(doc, r);
  assert.deepEqual(rep.checks.map((c) => [c.name, c.ok, c.detail]), [
    ['document', true, 'the document is exactly the one that was sealed'],
    ['manifest', true, 'the list of signers and times is as sealed'],
    ['seal', true, 'the seal and link were made by this service'],
    ['timestamp', true, 'timestamped 2025-06-01T12:00:30.000Z by CN=Seal Test TSA'],
  ]);
  assert.equal(rep.timestamp?.tsa, 'CN=Seal Test TSA');
  assert.equal(rep.timestamp?.genTime.toISOString(), '2025-06-01T12:00:30.000Z');
  const edited = sealer.verify(doc, { ...r, manifest: { ...r.manifest, title: 'Other' } });
  assert.equal(edited.checks[1]!.detail, 'the signers, times or title in the record have been changed');
  assert.equal(edited.checks[2]!.detail, 'the seal does not match: the record was not made by this service, or was altered');
  const plain = make().verify(doc, await make().seal(input()));
  assert.deepEqual(plain.checks.map((c) => c.name), ['document', 'manifest', 'seal', 'timestamp']);
  assert.equal(plain.checks[3]!.name, 'timestamp');
  assert.equal(plain.timestamp, undefined);
});

test('a document whose hash matches but whose byte count was edited in the record fails the document check', async () => {
  const s = make();
  const r = await s.seal(input());
  const rep = s.verify(doc, { ...r, manifest: { ...r.manifest, documentBytes: 5 } });
  assert.equal(rep.checks[0]!.ok, false);
  assert.equal(rep.checks[0]!.detail, `the document has ${doc.length} bytes; 5 were sealed`);
});

test('a timestamp dated before the completion time in the record fails, with its reason', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const later: SealRecord = { ...r, manifest: { ...r.manifest, completedAt: '2025-06-01T12:01:00.000Z' } };
  const rep = sealer.verify(doc, later);
  const ts = rep.checks[3]!;
  assert.equal(ts.ok, false);
  assert.equal(ts.detail, 'the timestamp is dated before the document was completed');
  assert.equal(rep.dated, false);
  assert.equal(rep.ok, false);
});

test('the timestamp details shown on the certificate must be the authority\'s, and the date is not vouched for once the manifest is altered', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input());
  const t = r.timestamp!;
  const lies: [string, Partial<typeof t>][] = [['genTime', { genTime: '2025-06-01T11:00:00.000Z' }], ['tsa', { tsa: 'CN=Someone Else' }], ['serial', { serial: '77' }]];
  for (const [what, change] of lies) {
    const rep = sealer.verify(doc, { ...r, timestamp: { ...t, ...change } });
    assert.equal(rep.ok, false, what);
    assert.equal(rep.dated, false, what);
    assert.match(rep.checks[3]!.detail, /do not match the authority's response/, what);
    assert.equal(rep.timestamp, undefined, what);
  }
  for (const nonce of ['0x63', ' 99', '099', '99n', '+99', '']) {
    const rep = sealer.verify(doc, { ...r, timestamp: { ...t, nonce } });
    assert.equal(rep.checks[3]!.ok, false, JSON.stringify(nonce));
  }
  assert.equal(sealer.verify(doc, r).dated, true);
  const edited = sealer.verify(doc, { ...r, manifest: { ...r.manifest, title: 'Other' } });
  assert.equal(edited.checks[3]!.ok, true, 'the authority did stamp that hash');
  assert.equal(edited.dated, false, 'but it is not the hash of this manifest');
});

test('where the presented copy first differs: earlier than a length change wins, and a shorter copy is reported at its end', async () => {
  const s = make();
  const r = await s.seal(input());
  const longer = Buffer.concat([doc, Buffer.from('more')]);
  longer[3] = longer[3]! ^ 1;
  assert.equal(s.verify(longer, r, { original: doc }).tamper?.firstDifference, 3);
  const shorter = doc.subarray(0, 10);
  assert.deepEqual(s.verify(shorter, r, { original: doc }).tamper, { firstDifference: 10, presentedBytes: 10, originalBytes: doc.length });
  assert.deepEqual(s.verify(doc, r, { original: shorter }).tamper, { firstDifference: 10, presentedBytes: doc.length, originalBytes: 10 });
  assert.equal(s.verify(doc, r, { original: Buffer.from(doc) }).tamper?.firstDifference, null);
  assert.equal(s.verify(doc, r).tamper, undefined);
});

test('evidence: a record that says ok but has another hash fails; every signer missing is named in sealed order', async () => {
  const s = make();
  const r = await s.seal(input());
  const [first, second] = r.manifest.signers;
  const wrongHash = s.verify(doc, r, { evidence: { [first!.id]: { bundleSha256: first!.evidenceSha256, ok: true }, [second!.id]: { bundleSha256: ev('other'), ok: true } } });
  assert.equal(wrongHash.ok, false);
  assert.equal(wrongHash.checks.at(-1)!.name, 'evidence');
  assert.equal(wrongHash.checks.at(-1)!.detail, `evidence is missing or altered for: ${second!.name}`);
  const none = s.verify(doc, r, { evidence: {} });
  assert.equal(none.checks.at(-1)!.detail, `evidence is missing or altered for: ${first!.name}, ${second!.name}`);
});

test('a link must be the record\'s own link and carry the key for this seal', async () => {
  const s = make();
  const r = await s.seal(input());
  const other = await s.seal(input({ id: 'seal-002' }));
  assert.equal(s.linkMatches(other.link, r), false, 'a valid link for another seal');
  assert.equal(s.linkMatches(r.link, { ...r, link: other.link }), false, 'the record carries a link that is not the one presented');
  const forged = { ...r, link: other.link };
  assert.equal(s.linkMatches(other.link, forged), false, 'the presented link equals the record link but is not this seal\'s key');
  assert.equal(s.linkMatches(r.link, r), true);
});

test('only a link of the form /verify/<id>?k=<key> yields an id', () => {
  assert.equal(sealIdFromLink('https://h.example/app/verify/a%20b?k=1'), 'a b');
  for (const bad of ['https://h.example/verify/a/b?k=1', 'https://h.example/verify/a/?k=1', 'https://h.example/verify/?k=1', 'https://h.example/verify/a?k=', 'https://h.example/verify/a']) assert.throws(() => sealIdFromLink(bad), /not a verification link/, bad);
});

// ---------------------------------------------------------------- the certificate

const full: SignerEntry[] = [
  { id: 'u1', name: 'Ana Silva', email: 'ana@example.org', method: 'drawn', signedAt: '2025-06-01T11:00:00Z', evidenceSha256: ev('ana'), ip: '203.0.113.7' },
  { id: 'u2', name: 'Bo Chen', method: 'typed', signedAt: '2025-06-01T11:30:00Z', evidenceSha256: ev('bo') },
];

test('the certificate text lists every fact in a fixed order', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input({ signers: full }));
  const m = r.manifest;
  assert.deepEqual(certificateLines(r), [
    'CERTIFICATE OF COMPLETION', '',
    'Document: Lease agreement', 'Seal id: seal-001', 'Completed: 2025-06-01T12:00:00.000Z', `Size: ${doc.length} bytes`, `SHA-256: ${m.documentSha256}`, '',
    'Signers',
    '  Ana Silva <ana@example.org>', '    signed 2025-06-01T11:00:00Z (drawn) from 203.0.113.7', `    evidence ${ev('ana')}`,
    '  Bo Chen', '    signed 2025-06-01T11:30:00Z (typed)', `    evidence ${ev('bo')}`,
    '', `Seal: ${r.manifestSha256}`,
    'Timestamp: 2025-06-01T12:00:30.000Z by CN=Seal Test TSA, serial 1',
    '', 'Verify this document:', r.link,
  ]);
  const plain = certificateLines(await make().seal(input({ signers: full })));
  assert.ok(plain.includes('Timestamp: none (the date rests on this service alone)'));
  assert.ok(!plain.some((l) => l.startsWith('Timestamp: 2')));
});

test('the certificate HTML is exact, with every field escaped', async () => {
  const { sealer } = stamped();
  const r = await sealer.seal(input({ signers: full }));
  const m = r.manifest;
  const row = (name: string, at: string, method: string, e: string) => `<tr><td>${name}</td><td>${at}</td><td>${method}</td><td><code>${e}</code></td></tr>`;
  const html = (ts: string) => `<section class="certificate"><h1>Certificate of completion</h1><dl><dt>Document</dt><dd>Lease agreement</dd><dt>Completed</dt><dd>2025-06-01T12:00:00.000Z</dd><dt>SHA-256</dt><dd><code>${m.documentSha256}</code></dd><dt>Seal</dt><dd><code>${r.manifestSha256}</code></dd><dt>Timestamp</dt><dd>${ts}</dd></dl><table><thead><tr><th>Signer</th><th>Signed</th><th>Method</th><th>Evidence</th></tr></thead><tbody>${row('Ana Silva &lt;ana@example.org&gt;', '2025-06-01T11:00:00Z', 'drawn', ev('ana'))}${row('Bo Chen', '2025-06-01T11:30:00Z', 'typed', ev('bo'))}</tbody></table><p><a href="${r.link.replace('?k=', '?k=')}">Verify this document</a></p></section>`;
  assert.equal(certificateHtml(r), html('2025-06-01T12:00:30.000Z by CN=Seal Test TSA'));
  const plain = await make().seal(input({ signers: full }));
  assert.equal(certificateHtml(plain), html('none').replace(m.documentSha256, plain.manifest.documentSha256).replace(r.manifestSha256, plain.manifestSha256).replace(r.link, plain.link));
});

test('the verify page: the headline, the class and the label of each kind of check, and the tamper note', () => {
  const rep = (ok: boolean, tamper?: Report['tamper']): Report => ({ ok, dated: false, checks: [{ name: 'document', ok: true, detail: 'fine' }, { name: 'timestamp', ok: false, optional: true, detail: 'no <stamp>' }, { name: 'seal', ok: false, detail: 'bad & worse' }], ...(tamper ? { tamper } : {}) });
  const items = '<li class="pass"><strong>Passed: document</strong> fine</li><li class="note"><strong>Note: timestamp</strong> no &#60;stamp&#62;</li><li class="fail"><strong>Failed: seal</strong> bad &#38; worse</li>';
  assert.equal(verifyHtml(rep(true)), `<section class="verification"><h1>This document is intact</h1><ul>${items}</ul></section>`);
  assert.equal(verifyHtml(rep(false, { firstDifference: null, presentedBytes: 1, originalBytes: 1 })), `<section class="verification"><h1>This document could not be verified</h1><ul>${items}</ul><p>The presented copy is identical to the archived original.</p></section>`);
  assert.match(verifyHtml(rep(false, { firstDifference: 0, presentedBytes: 1, originalBytes: 2 })), /<p>The presented copy first differs from the archived original at byte 0\.<\/p><\/section>$/);
});

// ---------------------------------------------------------------- the PDF

const pdfLines = (pdf: string) => [...pdf.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1]!.replace(/\\(.)/g, '$1'));

test('the certificate PDF has exactly the certificate lines, long ones wrapped at 92 with an indent, and its objects in order', async () => {
  const long = 'L'.repeat(200);
  const r = await make().seal(input({ title: long }));
  const pdf = certificatePdf(r).toString('latin1');
  const lines = certificateLines(r);
  const want = lines.flatMap((l) => (l.length <= 92 ? [l] : [l.slice(0, 92), `    ${l.slice(92, 184)}`, `    ${l.slice(184)}`]));
  assert.ok(lines[2]!.length > 184, 'the title line needs three rows');
  assert.deepEqual(pdfLines(pdf), want);
  assert.equal(pdfLines(pdf)[0], 'CERTIFICATE OF COMPLETION');
  assert.ok(want.every((l) => l.length <= 96));
  assert.ok(pdf.includes('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'));
  assert.ok(pdf.includes('2 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n'));
  assert.ok(pdf.includes('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n'));
  assert.ok(pdf.includes('4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>\nendobj\n'));
  assert.match(pdf, /5 0 obj\n<< \/Length \d+ >>\nstream\nBT \/F1 10 Tf 12 TL 48 800 Td \(CERTIFICATE OF COMPLETION\) Tj T\* \(\) Tj T\* \(Document: L+\) Tj T\* /);
  assert.match(pdf, / Tj ET\nendstream\nendobj\n/);
  assert.match(pdf, /trailer\n<< \/Size 6 \/Root 1 0 R >>\nstartxref\n/);
});

test('a line of exactly 92 characters is not wrapped; one of 93 is', async () => {
  const base = 'Document: '.length;
  const at = async (n: number) => pdfLines(certificatePdf(await make().seal(input({ title: 'T'.repeat(n - base) }))).toString('latin1'));
  const r92 = await at(92);
  assert.equal(r92[2]!.length, 92);
  assert.ok(!r92[3]!.startsWith('    T'));
  const r93 = await at(93);
  assert.equal(r93[2]!.length, 92);
  assert.equal(r93[3], '    T');
  const r184 = await at(184);
  assert.deepEqual(r184.slice(2, 5).map((l) => l.length), [92, 96, 'Seal id: seal-001'.length], 'two full rows and no empty third');
});

test('a certificate over two pages has fifty-two rows on the first, the rest on the second, and the objects numbered to match', async () => {
  const many: SignerEntry[] = Array.from({ length: 25 }, (_, i) => ({ id: `u${i}`, name: `Signer ${i}`, method: 'typed', signedAt: '2025-06-01T11:00:00Z', evidenceSha256: ev(String(i)) }));
  const r = await make().seal(input({ signers: many }));
  const pdf = certificatePdf(r).toString('latin1');
  assert.ok(pdf.includes('2 0 obj\n<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>'));
  assert.ok(pdf.includes('4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>'));
  assert.ok(pdf.includes('6 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 7 0 R >>'));
  const rows = certificateLines(r);
  const streams = [...pdf.matchAll(/(\d+) 0 obj\n<< \/Length (\d+) >>\nstream\n([^]*?)\nendstream/g)];
  assert.deepEqual(streams.map((m) => m[1]), ['5', '7']);
  for (const m of streams) assert.equal(Number(m[2]), m[3]!.length);
  assert.deepEqual(pdfLines(streams[0]![3]!), rows.slice(0, 52));
  assert.deepEqual(pdfLines(streams[1]![3]!), rows.slice(52));
  assert.ok(streams[1]![3]!.startsWith('BT /F1 10 Tf 12 TL 48 800 Td (' ));
  assert.match(pdf, /trailer\n<< \/Size 8 /);
  const xrefAt = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1]);
  const entries = [...pdf.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.equal(entries.length, 7);
  entries.forEach((off, i) => assert.equal(pdf.slice(off, off + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.ok(pdf.slice(xrefAt).startsWith('xref\n0 8\n0000000000 65535 f \n'));
});
