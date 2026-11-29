import assert from 'node:assert/strict';
import { X509Certificate, createHash, createPublicKey, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { Audit, memoryAudit } from '../audit/index.ts';
import type { HashName, Request } from './index.ts';
import { AnchorPlan, TimestampError, anchorAuditHead, checkDocumentProof, createCertificate, der, issue, makeRequest, merkleProof, merkleRoot, parseDer, parseRequest, readOid, rootFromProof, sha, verifyDocumentTimestamp, verifyResponse } from './index.ts';

// Made by OpenSSL 3.0 ("openssl ts -reply"), an independent implementation. Public data only: a CA certificate,
// the request, and the response (which carries the time-stamping certificate). The private keys were thrown away.
const OPENSSL_CA = 'MIIBeTCCAR6gAwIBAgIUN4NxbbaHuBCiVH0AeFNKx157wEQwCgYIKoZIzj0EAwIwGjEYMBYGA1UEAwwPRml4dHVyZSBUZXN0IENBMB4XDTI2MTEyODA3NDUyMloXDTQ2MTEyMzA3NDUyMlowGjEYMBYGA1UEAwwPRml4dHVyZSBUZXN0IENBMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQ8ynZL/NboYCx7mMPSGI5RdE9310dHzOn7fO+64040E/r/taUS5FKwelKK1Bre937xWVI9Avxonf2Zx1Xd9Qq6NCMEAwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwHQYDVR0OBBYEFLke7tEVSo4hyBaXk86UXj7mCpreMAoGCCqGSM49BAMCA0kAMEYCIQCEgs2EvNmnl4vD15Ipd8kD7BRe9fWEh4PosOMJ/PiK+QIhAILZ+euhi/hMl3ns+BNEb+uTrvB8pOIycwv8qlx9ctQG';
const OPENSSL_REQUEST = 'MEQCAQEwMTANBglghkgBZQMEAgEFAAQg9TCn651coLfZDpX6Vtc6iInx6+OQp1UV1ljcJvRP4DICCQCH3FxlKrsIyQEB/w==';
const OPENSSL_RESPONSE = 'MIIG0TADAgEAMIIGyAYJKoZIhvcNAQcCoIIGuTCCBrUCAQMxDzANBglghkgBZQMEAgEFADCBmgYLKoZIhvcNAQkQAQSggYoEgYcwgYQCAQEGBCoDBAEwMTANBglghkgBZQMEAgEFAAQg9TCn651coLfZDpX6Vtc6iInx6+OQp1UV1ljcJvRP4DICAQIYDzIwMjYxMTI4MDc0NTI1WjADAgEBAQH/AgkAh9xcZSq7CMmgH6QdMBsxGTAXBgNVBAMMEEZpeHR1cmUgVGVzdCBUU0GgggP4MIICdzCCAh2gAwIBAgIUQikptqRT9cs5K4CiDzXYydLl2hEwCgYIKoZIzj0EAwIwGjEYMBYGA1UEAwwPRml4dHVyZSBUZXN0IENBMB4XDTI2MTEyODA3NDUyMloXDTQ2MDEyNzA3NDUyMlowGzEZMBcGA1UEAwwQRml4dHVyZSBUZXN0IFRTQTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBALcw22w8d56nH2wnma0LM7NT+3Ys7lbHhjsny0DzRBIpNw6q2xhdxAN/7q/hTIbSBMEw5C+tP+/W+9JORuolTJgC2nEGgnFCHHfEBsJ4YZhB0MkOj3qCV8yGwcv6pTbXwCi7K+GUxY7fWVWt0InXU0lKPsJlczK4lVcTtBE9ZqrJT8MmSpIdqxjBzCMQJUdDPvArDZSnYzerRmXF+O5iyId2Eg6kgfgCLg3t2eYsIGJEZnaqCIIiTydPkIru/Z9oTeth4nst223Y7FwvLR8tIHjqAAwE53v9N+xSsUugv+P+wInpbyhR3KGQNDBr0Ks/2oXRa2r8fTvD11VrXTYBrXsCAwEAAaN1MHMwCQYDVR0TBAIwADAOBgNVHQ8BAf8EBAMCB4AwFgYDVR0lAQH/BAwwCgYIKwYBBQUHAwgwHQYDVR0OBBYEFAAVAR4hktl9K+qSFH5tmjjzlS12MB8GA1UdIwQYMBaAFLke7tEVSo4hyBaXk86UXj7mCpreMAoGCCqGSM49BAMCA0gAMEUCIE5bb+29ogFUP/sfBETIVbGtFixXXuYhlUO5/AING59DAiEA7SYLGF+Z2wPYuXf0xAobj/Mpk6XOVv8KlaQOyCGlSyUwggF5MIIBHqADAgECAhQ3g3Fttoe4EKJUfQB4U0rHXnvARDAKBggqhkjOPQQDAjAaMRgwFgYDVQQDDA9GaXh0dXJlIFRlc3QgQ0EwHhcNMjYxMTI4MDc0NTIyWhcNNDYxMTIzMDc0NTIyWjAaMRgwFgYDVQQDDA9GaXh0dXJlIFRlc3QgQ0EwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARDzKdkv81uhgLHuYw9IYjlF0T3fXR0fM6ft877rjTjQT+v+1pRLkUrB6UorUGt73fvFZUj0C/Gid/ZnHVd31Cro0IwQDAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQUuR7u0RVKjiHIFpeTzpRePuYKmt4wCgYIKoZIzj0EAwIDSQAwRgIhAISCzYS82aeXi8PXkil3yQPsFF719YSHg+iw4wn8+Ir5AiEAgtn566GL+EyXeez4E0Rv65Ou8Hyk4jJzC/yqXH1y1AYxggIEMIICAAIBATAyMBoxGDAWBgNVBAMMD0ZpeHR1cmUgVGVzdCBDQQIUQikptqRT9cs5K4CiDzXYydLl2hEwDQYJYIZIAWUDBAIBBQCggaQwGgYJKoZIhvcNAQkDMQ0GCyqGSIb3DQEJEAEEMBwGCSqGSIb3DQEJBTEPFw0yNjExMjgwNzQ1MjVaMC8GCSqGSIb3DQEJBDEiBCDZ72l51f7Onufjwegb0wlRcrs3W2IF0oCMieGJmg3uJjA3BgsqhkiG9w0BCRACLzEoMCYwJDAiBCAVWMIjwE849MqF+IUV6AnsJuECJRVFFnL8rZ9H5KXLrzANBgkqhkiG9w0BAQEFAASCAQBm5pUoLWB0DadhRFmi6M1W7upYon3D0TcntF4dlLUaa6CduRi5PNGZim5cx79+Ft21bONKajkNV1I2x2BbyUdZLqKLzYZCCUtO2/m3P7PfRwkgTXMW8zq6/AV2rSfEhIs1Lu3im6iQ+NMWgRMe0iucL1A7MXQD8kyM5HHtSpvucTqzhridjRnHZE5K5C86jvPy3o6jQlwh1Y+CC9yb5MUaUsr6Im7o2TC5IIDyf4ZI/1gZDpxE5dfewP91Wdj1l98YC61n5z3k65th0RcZ0Jd/BVDVTls2qpyNIihpVwr/aHiyWaOmNABg81+wVAdp+AzPl+0mOewmpsATVmCH+wSy';
const OPENSSL_DOC_SHA256 = 'f530a7eb9d5ca0b7d90e95fa56d73a8889f1ebe390a75515d658dc26f44fe032';
const AFTER = new Date('2026-11-28T07:46:00Z');

const b64 = (s: string) => Buffer.from(s, 'base64');
const hex = (s: string) => Buffer.from(s, 'hex');

interface World {
  ca: Buffer;
  tsaCert: Buffer;
  tsaKey: ReturnType<typeof generateKeyPairSync>['privateKey'];
  answer: (req: Buffer, at?: string) => Buffer;
}
const NB = new Date('2025-01-01T00:00:00Z');
const NA = new Date('2035-01-01T00:00:00Z');
function world(kind: 'rsa' | 'ec' = 'rsa'): World {
  const ca = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const tsa = kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const caCert = createCertificate({ subject: { commonName: 'Test CA' }, publicKey: ca.publicKey, signingKey: ca.privateKey, serial: 1n, notBefore: NB, notAfter: NA, kind: 'ca' });
  const tsaCert = createCertificate({ subject: { commonName: 'Test TSA' }, issuer: { commonName: 'Test CA' }, publicKey: tsa.publicKey, signingKey: ca.privateKey, serial: 0x80n, notBefore: NB, notAfter: NA, kind: 'tsa' });
  let serial = 100n;
  return { ca: caCert, tsaCert, tsaKey: tsa.privateKey, answer: (req, at = '2025-06-01T12:00:00Z') => issue(req, { certificate: tsaCert, privateKey: tsa.privateKey, policy: '1.2.3.4.5', now: () => new Date(at), nextSerial: () => serial++ }) };
}
const DOC = sha('sha256', Buffer.from('the signed lease'));
const NOW = new Date('2025-06-01T12:00:10Z');

test('DER: object identifiers, integers and long lengths encode as the standard says', () => {
  assert.equal(der.oid('2.16.840.1.101.3.4.2.1').toString('hex'), '0609608648016503040201');
  assert.equal(der.oid('1.2.840.113549.1.7.2').toString('hex'), '06092a864886f70d010702');
  assert.equal(readOid(parseDer(der.oid('1.3.6.1.5.5.7.3.8'))), '1.3.6.1.5.5.7.3.8');
  assert.equal(der.int(127).toString('hex'), '02017f');
  assert.equal(der.int(128).toString('hex'), '02020080');
  assert.equal(der.int(0).toString('hex'), '020100');
  assert.equal(der.int(0x87dc5c652abb08c9n).toString('hex'), '020900' + '87dc5c652abb08c9');
  const long = der.octets(Buffer.alloc(300, 1));
  assert.equal(long.subarray(0, 4).toString('hex'), '0482012c');
  assert.equal(parseDer(long).value.length, 300);
  assert.equal(der.genTime(new Date('2025-06-01T12:00:00Z')).toString('latin1').slice(2), '20250601120000Z');
  assert.throws(() => der.oid('1'), TimestampError);
});

test('DER reading is strict: no indefinite or padded lengths, no truncation, no leftovers, bounded depth and size', () => {
  assert.throws(() => parseDer(hex('3080020101' + '0000')), /indefinite/);
  assert.throws(() => parseDer(hex('3081050201010101'.slice(0, 6) + '0201010101')), /shortest form/);
  assert.throws(() => parseDer(hex('0481020000')), /shortest form/);
  assert.throws(() => parseDer(hex('3003020101ff')), /bytes after the end/);
  assert.throws(() => parseDer(hex('300502010100')), /longer than the data|ends inside/);
  assert.throws(() => parseDer(hex('30')), /ends inside/);
  assert.throws(() => parseDer(hex('1f8100')), /above 30/);
  let nested = Buffer.from([0x05, 0x00]);
  for (let i = 0; i < 30; i++) nested = der.seq(nested);
  assert.throws(() => parseDer(nested), /nested too deeply/);
  assert.throws(() => parseDer(Buffer.alloc(4_000_001)), /larger than 4 MB/);
});

test('a request is written exactly as OpenSSL writes it for the same hash and nonce', () => {
  const req = makeRequest({ imprint: hex(OPENSSL_DOC_SHA256), nonce: 0x87dc5c652abb08c9n, certReq: true });
  assert.equal(req.toString('base64'), OPENSSL_REQUEST);
  const p = parseRequest(b64(OPENSSL_REQUEST));
  assert.deepEqual([p.hashAlgorithm, p.imprint.toString('hex'), p.nonce, p.certReq, p.policy], ['sha256', OPENSSL_DOC_SHA256, 0x87dc5c652abb08c9n, true, undefined]);
});

test('requests: other hashes, a policy, no certificate request, and wrong sizes or algorithms refused', () => {
  for (const [alg, n] of [['sha384', 48], ['sha512', 64]] as const) assert.equal(parseRequest(makeRequest({ hashAlgorithm: alg, imprint: Buffer.alloc(n, 1) })).hashAlgorithm, alg);
  const r = parseRequest(makeRequest({ imprint: DOC, policy: '1.2.3.4', certReq: false }));
  assert.deepEqual([r.policy, r.certReq, r.nonce], ['1.2.3.4', false, undefined]);
  assert.throws(() => makeRequest({ imprint: Buffer.alloc(31) }), /32 bytes/);
  assert.throws(() => makeRequest({ imprint: DOC, nonce: 1n << 64n }), /64 bits/);
  const sha1 = der.seq(der.int(1), der.seq(der.seq(der.oid('1.3.14.3.2.26'), der.null()), der.octets(Buffer.alloc(20))));
  assert.throws(() => parseRequest(sha1), /not SHA-256, SHA-384 or SHA-512/);
  assert.throws(() => parseRequest(der.seq(der.int(2), der.seq(der.seq(der.oid('2.16.840.1.101.3.4.2.1')), der.octets(DOC)))), /only version 1/);
  assert.throws(() => parseRequest(hex('0500')), /sequence/);
});

test('a response made by OpenSSL verifies: hash, nonce, signature, certificate, chain to a trusted root', () => {
  const v = verifyResponse(b64(OPENSSL_RESPONSE), { request: b64(OPENSSL_REQUEST), trustedRoots: [b64(OPENSSL_CA)], now: AFTER });
  assert.equal(v.genTime.toISOString(), '2026-11-28T07:45:25.000Z');
  assert.equal(v.serial, '2');
  assert.equal(v.policy, '1.2.3.4.1');
  assert.equal(v.imprint, OPENSSL_DOC_SHA256);
  assert.equal(v.hashAlgorithm, 'sha256');
  assert.equal(v.tsa, 'CN=Fixture Test TSA');
  assert.equal(v.nonceChecked, true);
  assert.equal(v.status, 'granted');
});

test('the OpenSSL response is refused for another document, another nonce, another root, or a later check of a time before it', () => {
  const ok = { request: b64(OPENSSL_REQUEST), trustedRoots: [b64(OPENSSL_CA)], now: AFTER };
  const other = makeRequest({ imprint: DOC, nonce: 0x87dc5c652abb08c9n });
  assert.throws(() => verifyResponse(b64(OPENSSL_RESPONSE), { ...ok, request: other }), /different document hash/);
  const nonce = makeRequest({ imprint: hex(OPENSSL_DOC_SHA256), nonce: 5n });
  assert.throws(() => verifyResponse(b64(OPENSSL_RESPONSE), { ...ok, request: nonce }), /nonce does not match/);
  const noNonce = makeRequest({ imprint: hex(OPENSSL_DOC_SHA256) });
  assert.equal(verifyResponse(b64(OPENSSL_RESPONSE), { ...ok, request: noNonce }).nonceChecked, false);
  const strangerCa = world().ca;
  assert.throws(() => verifyResponse(b64(OPENSSL_RESPONSE), { ...ok, trustedRoots: [strangerCa] }), /does not chain to a trusted root/);
  assert.throws(() => verifyResponse(b64(OPENSSL_RESPONSE), { ...ok, now: new Date('2026-11-28T07:00:00Z') }), /dated in the future/);
  assert.throws(() => verifyResponse(b64(OPENSSL_RESPONSE), { ...ok, request: makeRequest({ imprint: hex(OPENSSL_DOC_SHA256), nonce: 0x87dc5c652abb08c9n, policy: '1.9.9.9' }) }), /policy is not the one requested/);
});

test('any change to the OpenSSL response is caught: flip each part and it no longer verifies', () => {
  const good = b64(OPENSSL_RESPONSE);
  const opts = { request: b64(OPENSSL_REQUEST), trustedRoots: [b64(OPENSSL_CA)], now: AFTER };
  const at = (needle: Buffer, shift = 0) => good.indexOf(needle) + shift;
  const flip = (pos: number) => Buffer.concat([good.subarray(0, pos), Buffer.from([good[pos]! ^ 1]), good.subarray(pos + 1)]);
  assert.throws(() => verifyResponse(flip(at(hex(OPENSSL_DOC_SHA256), 3)), opts), TimestampError, 'the hash inside');
  assert.throws(() => verifyResponse(flip(at(Buffer.from('20261128074525Z'), 13)), opts), /message digest does not match/, 'the time inside');
  assert.throws(() => verifyResponse(flip(good.length - 5), opts), /signature is not valid/, 'the signature');
  assert.throws(() => verifyResponse(good.subarray(0, good.length - 1), opts), TimestampError, 'truncated');
  assert.throws(() => verifyResponse(Buffer.concat([good, Buffer.from([0])]), opts), /after the end/, 'extra bytes');
});

test('an authority made here issues tokens that verify, for RSA and ECDSA signing keys', () => {
  for (const kind of ['rsa', 'ec'] as const) {
    const w = world(kind);
    const req = makeRequest({ imprint: DOC, nonce: 424242n, policy: '1.2.3.4.5' });
    const v = verifyResponse(w.answer(req), { request: req, trustedRoots: [w.ca], now: NOW });
    assert.equal(v.genTime.toISOString(), '2025-06-01T12:00:00.000Z', kind);
    assert.equal(v.serial, '64', 'serial 100 in hex');
    assert.equal(v.tsa, 'CN=Test TSA');
    assert.equal(v.imprint, DOC.toString('hex'));
  }
});

test('a response for one request cannot be replayed for another (nonce) or another document (hash)', () => {
  const w = world();
  const req = makeRequest({ imprint: DOC, nonce: 1n });
  const resp = w.answer(req);
  const o = { trustedRoots: [w.ca], now: NOW };
  assert.throws(() => verifyResponse(resp, { ...o, request: makeRequest({ imprint: DOC, nonce: 2n }) }), /nonce does not match/);
  assert.throws(() => verifyResponse(resp, { ...o, request: makeRequest({ imprint: sha('sha256', Buffer.from('other')), nonce: 1n }) }), /different document hash/);
  assert.equal(verifyResponse(resp, { ...o, request: req }).nonceChecked, true);
});

test('a token signed by a stranger, by an untrusted authority, or by a certificate not meant for time stamping is refused', () => {
  const w = world();
  const req = makeRequest({ imprint: DOC, nonce: 9n });
  assert.throws(() => verifyResponse(w.answer(req), { request: req, trustedRoots: [world().ca], now: NOW }), /does not chain to a trusted root/);
  const ca = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const notTsa = createCertificate({ subject: { commonName: 'Plain CA' }, publicKey: ca.publicKey, signingKey: ca.privateKey, serial: 5n, notBefore: NB, notAfter: NA, kind: 'ca' });
  const resp = issue(req, { certificate: notTsa, privateKey: ca.privateKey, policy: '1.2.3.4.5', now: () => new Date('2025-06-01T12:00:00Z'), nextSerial: () => 1n });
  assert.throws(() => verifyResponse(resp, { request: req, trustedRoots: [notTsa], now: NOW }), /not marked for time stamping/);
});

test('certificate validity is judged at the time stamped, not today', () => {
  const w = world();
  const req = makeRequest({ imprint: DOC, nonce: 3n });
  const before = w.answer(req, '2024-06-01T00:00:00Z');
  assert.throws(() => verifyResponse(before, { request: req, trustedRoots: [w.ca], now: NOW }), /not valid at the time stamped/);
  const inside = w.answer(req, '2034-06-01T00:00:00Z');
  assert.equal(verifyResponse(inside, { request: req, trustedRoots: [w.ca], now: new Date('2040-01-01T00:00:00Z') }).genTime.getUTCFullYear(), 2034, 'a token stays good after the certificate later expires');
});

test('a refused request gives a rejection that says why; a garbled request gets badDataFormat', () => {
  const w = world();
  const resp = w.answer(Buffer.from('not a request'));
  assert.throws(() => verifyResponse(resp, { request: makeRequest({ imprint: DOC }), trustedRoots: [w.ca], now: NOW }), /refused \(status rejection: badDataFormat\)/);
  assert.throws(() => verifyResponse(der.seq(der.seq(der.int(0))), { request: makeRequest({ imprint: DOC }), trustedRoots: [], now: NOW }), /granted but has no token/);
  assert.throws(() => verifyResponse(der.seq(der.seq(der.int(2), der.bits(Buffer.from([0x80]), 7))), { request: makeRequest({ imprint: DOC }), trustedRoots: [], now: NOW }), /badAlg/);
});

// --- Merkle batches

const leavesOf = (n: number) => Array.from({ length: n }, (_, i) => Buffer.from(sha('sha256', Buffer.from(String(i)))));

test('RFC 6962 Merkle hashing: the empty tree and one empty leaf have the well-known roots', () => {
  assert.equal(merkleRoot([]).toString('hex'), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(merkleRoot([Buffer.alloc(0)]).toString('hex'), '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d');
  const two = createHash('sha256').update(Buffer.concat([Buffer.from([1]), hex('6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d'), hex('6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d')])).digest('hex');
  assert.equal(merkleRoot([Buffer.alloc(0), Buffer.alloc(0)]).toString('hex'), two);
});

test('the Certificate Transparency test tree roots (RFC 6962 reference data)', () => {
  const inputs = ['', '00', '10', '2021', '3031', '40414243', '5051525354555657', '606162636465666768696a6b6c6d6e6f'].map(hex);
  const roots = ['6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d', 'fac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125', 'aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77', 'd37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7', '4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4', '76e67dadbcdf1e10e1b74ddc608abd2f98dfb16fbce75277b5232a127f2087ef', 'ddb89be403809e325750d3d263cd78929c2942b7942a34b77e122c9594a74c8c', '5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328'];
  roots.forEach((r, i) => assert.equal(merkleRoot(inputs.slice(0, i + 1)).toString('hex'), r, `${i + 1} leaves`));
});

test('inclusion proofs verify for every leaf of trees of every size up to 33, and for nothing else', () => {
  for (let n = 1; n <= 33; n++) {
    const leaves = leavesOf(n);
    const root = merkleRoot(leaves);
    for (let i = 0; i < n; i++) {
      const p = merkleProof(leaves, i);
      assert.equal(rootFromProof(leaves[i]!, i, n, p).toString('hex'), root.toString('hex'), `size ${n} leaf ${i}`);
    }
  }
  const leaves = leavesOf(9);
  const root = merkleRoot(leaves).toString('hex');
  const p = merkleProof(leaves, 4);
  assert.notEqual(rootFromProof(leaves[5]!, 4, 9, p).toString('hex'), root, 'wrong leaf');
  assert.notEqual(rootFromProof(leaves[4]!, 5, 9, p).toString('hex'), root, 'wrong index');
  assert.throws(() => rootFromProof(leaves[4]!, 4, 9, p.slice(1)), /shorter than the tree/);
  assert.throws(() => rootFromProof(leaves[4]!, 4, 9, [...p, p[0]!]), /longer than the tree/);
  assert.throws(() => merkleProof(leaves, 9), /not in the batch/);
});

test('the plan batches documents: due by count or by waiting, sealed into a root, and every document gets a proof', () => {
  const t = { now: 0 };
  const plan = new AnchorPlan({ maxLeaves: 4, maxWaitMs: 60_000, now: () => t.now });
  assert.deepEqual(plan.due(), { due: false, why: 'nothing is waiting' });
  const docs = ['a', 'b', 'c', 'd', 'e'].map((x) => sha('sha256', Buffer.from(x)).toString('hex'));
  plan.add(docs[0]!);
  plan.add(docs[0]!);
  assert.equal(plan.waiting, 1, 'the same hash is not added twice');
  assert.match(plan.due().why, /1 waiting, the oldest for 0 seconds/);
  t.now = 61_000;
  assert.deepEqual(plan.due(), { due: true, why: 'the oldest has waited 61 seconds' });
  for (const d of docs.slice(1)) plan.add(d);
  assert.deepEqual(plan.due(), { due: true, why: '5 documents are waiting' });
  const b = plan.seal();
  assert.equal(b.leaves.length, 4);
  assert.equal(plan.waiting, 1, 'the fifth waits for the next batch');
  for (const d of b.leaves) assert.equal(checkDocumentProof(d, plan.proofFor(b.id, d)), true);
  assert.equal(checkDocumentProof(docs[4]!, plan.proofFor(b.id, docs[0]!)), false);
  assert.throws(() => plan.proofFor(b.id, docs[4]!), /not in the batch/);
  assert.throws(() => plan.proofFor(99, docs[0]!), /no batch 99/);
  assert.throws(() => plan.add('xyz'), /64 lower-case hex/);
});

test('a document timestamped through a batch verifies from its proof and the one timestamp over the root', () => {
  const w = world();
  const plan = new AnchorPlan({ maxLeaves: 8, maxWaitMs: 0, now: () => 0 });
  const docs = ['lease', 'invoice', 'nda', 'receipt', 'memo'].map((x) => sha('sha256', Buffer.from(x)).toString('hex'));
  docs.forEach((d) => plan.add(d));
  const batch = plan.seal();
  const req = makeRequest({ imprint: hex(batch.root), nonce: 77n });
  const resp = w.answer(req);
  const proof = plan.proofFor(batch.id, docs[2]!);
  const o = { trustedRoots: [w.ca], now: NOW };
  const v = verifyDocumentTimestamp(docs[2]!, proof, resp, o);
  assert.equal(v.genTime.toISOString(), '2025-06-01T12:00:00.000Z');
  assert.equal(v.nonceChecked, false, 'the document check does not know the nonce the batch used');
  const plain = w.answer(makeRequest({ imprint: hex(batch.root) }));
  assert.equal(verifyDocumentTimestamp(docs[2]!, proof, plain, o).imprint, batch.root);
  assert.throws(() => verifyDocumentTimestamp(sha('sha256', Buffer.from('forged')).toString('hex'), proof, plain, o), /does not connect the document/);
});

test('the head of the audit log is timestamped and the anchor is written into the log itself', async () => {
  const w = world('ec');
  const audit = new Audit(memoryAudit(), { now: () => new Date('2025-06-01T12:00:00Z') });
  await audit.record({ actor: 'ana', action: 'sign', target: 'doc:1' });
  await audit.record({ actor: 'bo', action: 'sign', target: 'doc:2' });
  const seen: Buffer[] = [];
  const r = await anchorAuditHead(audit, async (req) => { seen.push(req); return w.answer(req); }, { trustedRoots: [w.ca], now: () => NOW, nonce: 31337n });
  assert.equal(r.head.n, 2);
  assert.equal(parseRequest(seen[0]!).imprint.toString('hex'), r.head.hash, 'the request carries the chain head, nothing else');
  assert.equal(r.verified.imprint, r.head.hash);
  const entries = await audit.about({ target: 'audit:2' });
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.action, 'timestamp.anchored');
  assert.equal(entries[0]!.detail?.['genTime'], '2025-06-01T12:00:00.000Z');
  assert.equal(await audit.verify(), null, 'the log still verifies with the anchor in it');
  await assert.rejects(anchorAuditHead(audit, async (req) => w.answer(makeRequest({ imprint: DOC, nonce: 1n })), { trustedRoots: [w.ca], now: () => NOW, nonce: 5n }), /different document hash|nonce/);
});

// ================================================================ hostile tokens
// Everything below builds tokens and certificates by hand, so that each rule of verification can be broken on
// its own and the refusal checked to name that rule.

const OID_ = { signedData: '1.2.840.113549.1.7.2', tstInfo: '1.2.840.113549.1.9.16.1.4', contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4', signingCertV2: '1.2.840.113549.1.9.16.2.47', rsaSha256: '1.2.840.113549.1.1.11', rsaSha384: '1.2.840.113549.1.1.12', rsaSha512: '1.2.840.113549.1.1.13', rsa: '1.2.840.113549.1.1.1', sha1WithRsa: '1.2.840.113549.1.1.5', ecdsaSha256: '1.2.840.10045.4.3.2', ecdsaSha384: '1.2.840.10045.4.3.3', ecdsaSha512: '1.2.840.10045.4.3.4', timeStamping: '1.3.6.1.5.5.7.3.8', serverAuth: '1.3.6.1.5.5.7.3.1', eku: '2.5.29.37', basic: '2.5.29.19', keyUsage: '2.5.29.15', sha1: '1.3.14.3.2.26' };
const HASH_OID_: Record<HashName, string> = { sha256: '2.16.840.1.101.3.4.2.1', sha384: '2.16.840.1.101.3.4.2.2', sha512: '2.16.840.1.101.3.4.2.3' };
const retag = (b: Buffer, id: number) => Buffer.concat([Buffer.from([id]), b.subarray(1)]);
const alg = (oid: string, params = false) => der.seq(der.oid(oid), ...(params ? [der.null()] : []));
const cn = (name: string) => der.seq(der.set(der.seq(der.oid('2.5.4.3'), der.utf8(name))));
const spkiOf = (k: KeyObject) => Buffer.from((k.type === 'private' ? createPublicKey(k) : k).export({ type: 'spki', format: 'der' }));
const sigAlgOf = (k: KeyObject) => (k.asymmetricKeyType === 'rsa' ? alg(OID_.rsaSha256, true) : alg(OID_.ecdsaSha256));
const tbsParts = (cert: Buffer) => {
  const tbs = parseDer(cert).children[0]!;
  return tbs.children.slice(tbs.children[0]!.cls === 2 ? 1 : 0);
};

interface CertSpec {
  subject: string;
  issuer?: string;
  publicKey: KeyObject;
  serial?: bigint | Buffer;
  notBefore?: Date;
  notAfter?: Date;
  exts?: Buffer[];
  before?: Buffer[];
  signer: KeyObject;
  v1?: boolean;
  subjectRaw?: Buffer;
}
function cert(c: CertSpec): Buffer {
  const sa = sigAlgOf(c.signer);
  const tbs = der.seq(...(c.v1 ? [] : [der.ctx(0, der.int(2))]), der.int(c.serial ?? 1n), sa, cn(c.issuer ?? c.subject), der.seq(der.utcTime(c.notBefore ?? NB), der.utcTime(c.notAfter ?? NA)), c.subjectRaw ?? cn(c.subject), spkiOf(c.publicKey), ...(c.before ?? []), ...(c.exts ? [der.ctx(3, der.seq(...c.exts))] : []));
  return der.seq(tbs, sa, der.bits(nodeSign('sha256', tbs, c.signer)));
}
const extension = (oid: string, critical: boolean | undefined, value: Buffer) => der.seq(der.oid(oid), ...(critical === undefined ? [] : [der.bool(critical)]), der.octets(value));
const ekuExt = (critical: boolean | undefined, ...usages: string[]) => extension(OID_.eku, critical, der.seq(...usages.map((u) => der.oid(u))));
const caExt = () => extension(OID_.basic, true, der.seq(der.bool(true)));
const tsaExts = () => [ekuExt(true, OID_.timeStamping)];
const extsOf = (c: Buffer) => {
  const e = tbsParts(c).find((n) => n.cls === 2 && n.tag === 3)!;
  return e.children[0]!.children.map((x) => ({ oid: readOid(x.children[0]!), critical: x.children.length === 3 && x.children[1]!.value[0] === 0xff }));
};

// RSA keys are slow to make, so the tests share them (nothing here depends on a key being fresh).
const rsaKeys = new Map<number, ReturnType<typeof generateKeyPairSync>>();
const key = (kind: 'rsa' | 'ec' = 'ec', bits = 2048) => {
  if (kind === 'ec') return generateKeyPairSync('ec', { namedCurve: 'P-256' });
  if (!rsaKeys.has(bits)) rsaKeys.set(bits, generateKeyPairSync('rsa', { modulusLength: bits }));
  return rsaKeys.get(bits)!;
};

/** A CA and a time-stamping authority under it, with the pieces needed to forge tokens by hand. */
function rig(kind: 'rsa' | 'ec' = 'ec') {
  const ca = key('ec');
  const tsa = key(kind);
  const caCert = cert({ subject: 'Rig CA', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const tsaCert = cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: tsa.publicKey, signer: ca.privateKey, serial: 0x42n, exts: tsaExts() });
  return { ca, tsa, caCert, tsaCert };
}
type Rig = ReturnType<typeof rig>;

const GEN = new Date('2025-06-01T12:00:00Z');
const REQ: Request = parseRequest(makeRequest({ imprint: DOC, nonce: 77n }));

interface Forge {
  status?: Buffer;
  ciOid?: string;
  sdVersion?: Buffer;
  eci?: Buffer;
  eciOid?: string;
  tst?: Buffer;
  tstVersion?: Buffer;
  imprintAlg?: string;
  imprint?: Buffer;
  genTime?: Buffer;
  nonce?: bigint | null;
  mid?: Buffer[];
  tail?: Buffer[];
  noContentType?: boolean;
  contentTypeOid?: string;
  md?: Buffer;
  digest?: HashName;
  digestOid?: string;
  ess?: Buffer | null;
  attrsNode?: Buffer;
  sid?: Buffer;
  signerVersion?: Buffer;
  sigAlg?: Buffer;
  sigHash?: string;
  signature?: Buffer;
  certs?: Buffer[] | null;
  signers?: number;
  signerCert?: Buffer;
}
function forge(r: Rig, o: Forge = {}, req: Request = REQ): Buffer {
  const signerCert = o.signerCert ?? r.tsaCert;
  const tp = tbsParts(signerCert);
  const serial = tp[0]!.value[0] === 0 && tp[0]!.value.length > 1 ? tp[0]!.value.subarray(1) : tp[0]!.value;
  const nonce = o.nonce === undefined ? req.nonce : o.nonce === null ? undefined : o.nonce;
  const tst = o.tst ?? der.seq(o.tstVersion ?? der.int(1), der.oid('1.2.3.4.5'), der.seq(alg(o.imprintAlg ?? HASH_OID_[req.hashAlgorithm], true), der.octets(o.imprint ?? req.imprint)), der.int(7), o.genTime ?? der.genTime(GEN), ...(o.mid ?? []), ...(nonce !== undefined ? [der.int(nonce)] : []), ...(o.tail ?? []));
  const digest = o.digest ?? 'sha256';
  const certHash = sha('sha256', signerCert);
  const ess = o.ess === undefined ? der.seq(der.seq(der.seq(der.octets(certHash), der.seq(der.seq(der.ctx(4, tp[2]!.raw)), der.int(serial))))) : o.ess;
  const attrs = [
    ...(o.noContentType ? [] : [der.seq(der.oid(OID_.contentType), der.set(der.oid(o.contentTypeOid ?? OID_.tstInfo)))]),
    der.seq(der.oid(OID_.messageDigest), der.set(der.octets(o.md ?? sha(digest, tst)))),
    ...(ess ? [der.seq(der.oid(OID_.signingCertV2), der.set(ess))] : []),
  ].sort(Buffer.compare);
  const setOfAttrs = der.set(...attrs);
  const sa = o.sigAlg ?? sigAlgOf(r.tsa.privateKey);
  const signature = o.signature ?? nodeSign(o.sigHash ?? 'sha256', setOfAttrs, r.tsa.privateKey);
  const sid = o.sid ?? der.seq(tp[2]!.raw, der.int(serial));
  const signerInfo = der.seq(o.signerVersion ?? der.int(1), sid, alg(o.digestOid ?? HASH_OID_[digest]), o.attrsNode ?? retag(setOfAttrs, 0xa0), sa, der.octets(signature));
  const certs = o.certs === undefined ? [signerCert] : o.certs;
  const sd = der.seq(o.sdVersion ?? der.int(3), der.set(alg(HASH_OID_[digest])), o.eci ?? der.seq(der.oid(o.eciOid ?? OID_.tstInfo), der.ctx(0, der.octets(tst))), ...(certs ? [der.ctx(0, ...certs)] : []), der.set(...Array.from({ length: o.signers ?? 1 }, () => signerInfo)));
  return der.seq(o.status ?? der.seq(der.int(0)), der.seq(der.oid(o.ciOid ?? OID_.signedData), der.ctx(0, sd)));
}

const accepts = (r: Rig, resp: Buffer, o: { request?: Request | Uint8Array; now?: Date; trusted?: Buffer[]; maxFutureMs?: number } = {}) =>
  verifyResponse(resp, { request: o.request ?? REQ, trustedRoots: o.trusted ?? [r.caCert], now: o.now ?? NOW, ...(o.maxFutureMs !== undefined ? { maxFutureMs: o.maxFutureMs } : {}) });
const refuses = (r: Rig, resp: Buffer, re: RegExp, o: { request?: Request | Uint8Array; now?: Date; trusted?: Buffer[]; maxFutureMs?: number } = {}) => {
  let err: unknown;
  try {
    accepts(r, resp, o);
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof TimestampError, `expected a TimestampError matching ${re}, but ${err === undefined ? 'the token was accepted' : `got ${String(err)}`}`);
  assert.match(err.message, re);
};

test('the hand-made token is sound; everything below breaks one rule of it', () => {
  for (const kind of ['ec', 'rsa'] as const) {
    const r = rig(kind);
    const v = accepts(r, forge(r));
    assert.equal(v.status, 'granted');
    assert.equal(v.serial, '7');
    assert.equal(v.tsa, 'CN=Rig TSA');
    assert.equal(v.genTime.getTime(), GEN.getTime());
  }
});

// ---------------------------------------------------------------- DER

test('DER writing: lengths at every boundary round-trip, integers and identifiers are minimal', () => {
  for (const n of [0, 1, 127, 128, 255, 256, 65535, 65536, 70000]) {
    const e = der.octets(Buffer.alloc(n, 7));
    const back = parseDer(e);
    assert.equal(back.value.length, n, `length ${n}`);
    assert.equal(e.length, 1 + (n < 128 ? 1 : n < 256 ? 2 : n < 65536 ? 3 : 4) + n, `header of ${n}`);
  }
  assert.equal(der.octets(Buffer.alloc(127)).subarray(0, 2).toString('hex'), '047f');
  assert.equal(der.octets(Buffer.alloc(128)).subarray(0, 3).toString('hex'), '048180');
  assert.equal(der.octets(Buffer.alloc(255)).subarray(0, 3).toString('hex'), '0481ff');
  assert.equal(der.octets(Buffer.alloc(256)).subarray(0, 4).toString('hex'), '04820100');
  assert.equal(der.octets(Buffer.alloc(65535)).subarray(0, 4).toString('hex'), '0482ffff');
  assert.equal(der.octets(Buffer.alloc(65536)).subarray(0, 5).toString('hex'), '0483010000');
  assert.equal(der.octets(Buffer.alloc(70000)).subarray(0, 5).toString('hex'), '0483011170');
  assert.equal(der.int(Buffer.from([0x80])).toString('hex'), '02020080');
  assert.equal(der.int(Buffer.from([0x7f])).toString('hex'), '02017f');
  assert.throws(() => der.int(-1), /negative integers/);
  assert.throws(() => der.int(-1n), /negative integers/);
  assert.equal(der.utf8('é').toString('hex'), '0c02c3a9');
  assert.equal(der.printable('Ab 1').toString('hex'), '130441622031');
  assert.equal(der.printable('é').toString('hex'), '1301e9', 'printable strings are one byte a character');
  assert.equal(der.implicit(1, Buffer.from([1, 2])).toString('hex'), '81020102');
  assert.equal(der.ctx(2, Buffer.from([5, 0])).toString('hex'), 'a2020500');
  assert.equal(der.bits(Buffer.from([0x80]), 7).toString('hex'), '03020780');
  assert.equal(der.bool(true).toString('hex'), '0101ff');
  assert.equal(der.bool(false).toString('hex'), '010100');
  assert.equal(der.null().toString('hex'), '0500');
  assert.equal(der.set(der.null()).toString('hex'), '31020500');
});

test('DER time encodings drop the milliseconds and use the right year width', () => {
  const t = new Date('2025-06-01T12:00:00.123Z');
  assert.equal(der.genTime(t).toString('latin1'), '\x18\x0f20250601120000Z');
  assert.equal(der.utcTime(t).toString('latin1'), '\x17\x0d250601120000Z');
});

test('object identifiers: any arc, and anything else is refused with the text named', () => {
  assert.equal(readOid(parseDer(der.oid('1.2'))), '1.2');
  assert.equal(readOid(parseDer(der.oid('2.5.4.0'))), '2.5.4.0');
  assert.equal(readOid(parseDer(der.oid('0.39.1'))), '0.39.1');
  assert.equal(readOid(parseDer(der.oid('1.39'))), '1.39');
  assert.equal(readOid(parseDer(der.oid('2.47.1'))), '2.47.1');
  assert.equal(readOid(parseDer(der.oid('1.2.840.113549.1.1.11'))), '1.2.840.113549.1.1.11');
  assert.equal(readOid(parseDer(der.oid('2.16.16383.16384'))), '2.16.16383.16384');
  for (const bad of ['1', '', 'x', '1.x', '1.2.x', 'x.1.2', '1.2.-3', '1.-2', '1.2.5.', '.1.2', '1..2', '1.2.1.5e1', '1.2. 3', '3.1', '1.40', '0.40.1', '1.2.3.4.1.5.0.5.5.5.5.5.1.2.5.4.5.1.1.2.3.'])
    assert.throws(() => der.oid(bad), (e: Error) => e instanceof TimestampError && e.message === `${bad} is not an object identifier`, bad);
});

test('DER reading: every malformed length is refused for its own reason', () => {
  assert.throws(() => parseDer(hex('0481')), /a DER length is out of range/);
  assert.throws(() => parseDer(hex('048200')), /a DER length is out of range/);
  assert.throws(() => parseDer(hex('0485' + '0000000001' + '00')), /a DER length is out of range/, 'five length bytes');
  assert.throws(() => parseDer(hex('0484' + '00000001' + '00')), /shortest form/, 'four bytes, and padded');
  assert.throws(() => parseDer(hex('0484' + '01000000' + '00')), /longer than the data/, 'four length bytes are allowed, this one is just too long');
  assert.throws(() => parseDer(hex('0481' + '7f' + '00'.repeat(127))), /shortest form/);
  assert.equal(parseDer(hex('0481' + '80' + '00'.repeat(128))).value.length, 128, '128 is the first long length');
  assert.throws(() => parseDer(hex('0482' + '00ff' + '00'.repeat(255))), /shortest form/, 'a padded length');
  assert.equal(parseDer(hex('0482' + '0100' + '00'.repeat(256))).value.length, 256);
  assert.throws(() => parseDer(hex('0403' + '0000')), /longer than the data/);
  assert.throws(() => parseDer(hex('0402' + '00')), /longer than the data/);
  assert.equal(parseDer(hex('0402' + '0000')).value.length, 2);
});

test('DER reading: depth and size limits are exact', () => {
  const nest = (levels: number) => {
    let n = Buffer.from([0x05, 0x00]);
    for (let i = 0; i < levels; i++) n = der.seq(n);
    return n;
  };
  assert.doesNotThrow(() => parseDer(nest(24)), '24 levels inside the outermost is the deepest allowed');
  assert.throws(() => parseDer(nest(25)), /nested too deeply/);
  assert.throws(() => parseDer(Buffer.alloc(4_000_000)), /after the end/, 'the size limit is above 4,000,000 bytes, not at it');
  assert.throws(() => parseDer(Buffer.alloc(4_000_001)), /larger than 4 MB/);
});

test('reading object identifiers and integers: only the right kind of element', () => {
  const asReq = (first: Buffer) => () => parseRequest(der.seq(first, der.seq(alg(HASH_OID_.sha256, true), der.octets(DOC))));
  assert.throws(asReq(hex('040101')), /expected an integer/, 'an octet string is not an integer');
  assert.throws(asReq(hex('820101')), /expected an integer/, 'a context tag 2 is not an integer');
  assert.throws(asReq(hex('0200')), /expected an integer/, 'an empty integer');
  assert.throws(asReq(hex('020180')), /negative integers/);
  assert.throws(asReq(hex('0201ff')), /negative integers/);
  assert.equal(parseRequest(der.seq(hex('02020001'), der.seq(alg(HASH_OID_.sha256, true), der.octets(DOC)))).hashAlgorithm, 'sha256');
  const withAlg = (a: Buffer) => () => parseRequest(der.seq(der.int(1), der.seq(a, der.octets(DOC))));
  assert.throws(withAlg(der.seq(hex('0500'))), /expected an object identifier/, 'a null where the identifier goes');
  assert.throws(withAlg(der.seq(hex('8603' + '608648'))), /expected an object identifier/, 'the right tag number in the wrong class');
  assert.throws(withAlg(der.seq(hex('0600'))), /expected an object identifier/, 'an empty identifier');
});

// ---------------------------------------------------------------- requests

test('requests: nonce limits, the default for certReq, and exactly what comes back', () => {
  const imprint = DOC;
  assert.equal(parseRequest(makeRequest({ imprint, nonce: 0n })).nonce, 0n);
  assert.equal(parseRequest(makeRequest({ imprint, nonce: (1n << 64n) - 1n })).nonce, (1n << 64n) - 1n);
  assert.throws(() => makeRequest({ imprint, nonce: -1n }), /a nonce is a number up to 64 bits/);
  assert.throws(() => makeRequest({ imprint, nonce: 1n << 64n }), /a nonce is a number up to 64 bits/);
  assert.equal(parseRequest(makeRequest({ imprint })).certReq, true, 'a certificate is asked for unless said otherwise');
  assert.equal(parseRequest(makeRequest({ imprint, certReq: false })).certReq, false);
  assert.equal(parseRequest(makeRequest({ imprint, certReq: true })).certReq, true);
  assert.deepEqual(parseRequest(makeRequest({ imprint })), { hashAlgorithm: 'sha256', imprint, certReq: true });
  assert.deepEqual(parseRequest(makeRequest({ imprint, nonce: 5n, policy: '1.2.3' })), { hashAlgorithm: 'sha256', imprint, nonce: 5n, policy: '1.2.3', certReq: true });
  const body = (...more: Buffer[]) => parseRequest(der.seq(der.int(1), der.seq(alg(HASH_OID_.sha256, true), der.octets(DOC)), ...more));
  assert.equal(body(der.bool(false)).certReq, false);
  assert.equal(body(der.bool(true)).certReq, true);
  assert.equal(body(hex('010101')).certReq, true, 'any non-zero byte is true');
  assert.equal(body(der.ctx(0, der.seq())).certReq, false, 'an extension is not the certificate request');
  assert.equal(body(der.ctx(0, hex('0101ff'))).certReq, false);
  assert.equal(body(der.int(9)).nonce, 9n);
  assert.equal(body(der.oid('1.2.3')).policy, '1.2.3');
  assert.equal(body().nonce, undefined);
  assert.equal(Object.hasOwn(body(), 'nonce'), false);
  assert.equal(Object.hasOwn(body(), 'policy'), false);
});

test('a malformed request says what is wrong with it', () => {
  const imp = (a: Buffer, h?: Buffer) => der.seq(der.int(1), der.seq(a, ...(h ? [h] : [])));
  assert.throws(() => parseRequest(der.seq(der.int(1))), /a timestamp request is a sequence/);
  assert.throws(() => parseRequest(der.seq()), /a timestamp request is a sequence/);
  assert.throws(() => parseRequest(hex('0402' + '0101')), /a timestamp request is a sequence/);
  assert.throws(() => parseRequest(der.seq(der.int(1), der.octets(DOC))), /expected an object identifier/, 'a message imprint with nothing inside');
  assert.throws(() => parseRequest(imp(alg(HASH_OID_.sha256, true))), /the hash is not 32 bytes/, 'no hash at all');
  assert.throws(() => parseRequest(imp(alg(HASH_OID_.sha256, true), der.int(5))), /the hash is not 32 bytes/, 'a number where the hash goes');
  assert.throws(() => parseRequest(imp(alg(HASH_OID_.sha256, true), der.octets(DOC.subarray(1)))), /the hash is not 32 bytes/);
  assert.throws(() => parseRequest(imp(alg(HASH_OID_.sha384, true), der.octets(DOC))), /the hash is not 48 bytes/);
  assert.throws(() => parseRequest(imp(alg(HASH_OID_.sha512, true), der.octets(DOC))), /the hash is not 64 bytes/);
});

// ---------------------------------------------------------------- certificates made here

test('certificates made here: critical extensions, RSA and EC signatures, and PEM or key-object keys', () => {
  const ca = key('ec');
  const rsa = key('rsa');
  const ed = generateKeyPairSync('ed25519');
  const spec = (kind: 'ca' | 'tsa', signingKey: KeyObject | string, publicKey: KeyObject = ca.publicKey) => createCertificate({ subject: { commonName: 'X' }, publicKey, signingKey, serial: 5n, notBefore: NB, notAfter: NA, kind });
  assert.deepEqual(extsOf(spec('ca', ca.privateKey)), [{ oid: '2.5.29.19', critical: true }, { oid: '2.5.29.15', critical: true }]);
  assert.deepEqual(extsOf(spec('tsa', ca.privateKey)), [{ oid: '2.5.29.37', critical: true }, { oid: '2.5.29.15', critical: true }]);
  const bySigner = (c: Buffer) => parseDer(c).children[1]!.children;
  assert.equal(bySigner(spec('ca', ca.privateKey)).length, 1, 'ECDSA has no parameters');
  assert.equal(bySigner(spec('ca', rsa.privateKey)).length, 2, 'RSA carries a NULL');
  assert.equal(readOid(bySigner(spec('ca', rsa.privateKey))[0]!), '1.2.840.113549.1.1.11');
  assert.equal(readOid(bySigner(spec('ca', ca.privateKey))[0]!), '1.2.840.10045.4.3.2');
  assert.throws(() => spec('ca', ed.privateKey), /only RSA and ECDSA \(P-256\) keys/);
  const pem = ca.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const viaPem = spec('ca', pem);
  assert.ok(new X509Certificate(viaPem).verify(ca.publicKey));
  assert.ok(new X509Certificate(spec('ca', rsa.privateKey, rsa.publicKey)).verify(rsa.publicKey), 'an RSA authority signs its own certificate');
  const fromPrivate = spec('tsa', ca.privateKey, ca.privateKey);
  assert.equal(new X509Certificate(fromPrivate).publicKey.export({ type: 'spki', format: 'der' }).toString('hex'), ca.publicKey.export({ type: 'spki', format: 'der' }).toString('hex'), 'a private key as the subject key gives its public half');
  assert.equal(new X509Certificate(spec('ca', ca.privateKey)).ca, true);
  assert.equal(new X509Certificate(spec('tsa', ca.privateKey)).ca, false);
});

test('an authority takes its private key as a key or as PEM, and keeps the standard shapes', () => {
  const r = rig('rsa');
  const pem = r.tsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const req = makeRequest({ imprint: DOC, nonce: 3n });
  const resp = issue(req, { certificate: r.tsaCert, privateKey: pem, policy: '1.2.3.4.5', now: () => GEN, nextSerial: () => 9n });
  assert.equal(verifyResponse(resp, { request: req, trustedRoots: [r.caCert], now: NOW }).serial, '9');
  const out = parseDer(resp);
  const sd = out.children[1]!.children[1]!.children[0]!.children;
  const tst = parseDer(sd[2]!.children[1]!.children[0]!.value);
  assert.equal(tst.children[2]!.children[0]!.children.length, 2, 'the hash algorithm of the imprint carries a NULL');
  assert.equal(sd[1]!.children[0]!.children.length, 1, 'digest algorithms in the signed data have no parameters');
  const si = sd[4]!.children[0]!.children;
  assert.equal(si[2]!.children.length, 1, 'nor in the signer');
  assert.equal(Buffer.compare(si[3]!.children[0]!.raw, si[3]!.children[1]!.raw) < 0, true, 'signed attributes are in DER set order');
  assert.equal(Buffer.compare(si[3]!.children[1]!.raw, si[3]!.children[2]!.raw) < 0, true);
});

test('an authority with a one-byte serial and a version 1 certificate names itself correctly', () => {
  const ca = key('ec');
  const tsa = key('ec');
  for (const [serial, v1] of [[5n, false], [0n, false], [0x80n, false], [5n, true]] as const) {
    const c = cert({ subject: 'T', issuer: 'C', publicKey: tsa.publicKey, signer: ca.privateKey, serial, exts: tsaExts(), v1 });
    const req = makeRequest({ imprint: DOC });
    const resp = issue(req, { certificate: c, privateKey: tsa.privateKey, policy: '1.2.3', now: () => GEN, nextSerial: () => 1n });
    const si = parseDer(resp).children[1]!.children[1]!.children[0]!.children[4]!.children[0]!.children;
    assert.equal(BigInt(`0x${si[1]!.children[1]!.value.toString('hex')}`), serial, `serial ${serial} v1=${v1}`);
    assert.equal(si[1]!.children[0]!.raw.equals(tbsParts(c)[2]!.raw), true, 'the issuer name');
  }
  assert.throws(() => issue(makeRequest({ imprint: DOC }), { certificate: der.seq(), privateKey: tsa.privateKey, policy: '1.2.3', now: () => GEN, nextSerial: () => 1n }), (e: Error) => e instanceof TimestampError && /not a certificate/.test(e.message));
});

test('a token from a one-byte-serial authority verifies', () => {
  const ca = key('ec');
  const tsa = key('ec');
  const caCert = cert({ subject: 'C', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  for (const serial of [0n, 5n, 127n, 128n, 255n, 256n]) {
    const c = cert({ subject: 'T', issuer: 'C', publicKey: tsa.publicKey, signer: ca.privateKey, serial, exts: tsaExts() });
    const req = makeRequest({ imprint: DOC });
    const resp = issue(req, { certificate: c, privateKey: tsa.privateKey, policy: '1.2.3', now: () => GEN, nextSerial: () => 1n });
    assert.equal(verifyResponse(resp, { request: req, trustedRoots: [caCert], now: NOW }).tsa, 'CN=T', `serial ${serial}`);
  }
});

// ---------------------------------------------------------------- the response and the token

test('refusals by the authority list the reasons, in order, and name the status', () => {
  const r = rig();
  const names = ['badAlg', 'unknown(1)', 'unknown(2)', 'badRequest', 'unknown(4)', 'unknown(5)', 'badDataFormat', 'unknown(7)', 'unknown(8)', 'timeNotAvailable', 'unacceptedPolicy', 'unacceptedExtension', 'addInfoNotAvailable', 'unknown(13)', 'unknown(14)', 'systemFailure'];
  const refusal = (status: number, fail?: Buffer) => der.seq(der.seq(der.int(status), ...(fail ? [fail] : [])));
  for (let bit = 0; bit < 16; bit++) {
    const bytes = Buffer.alloc(2);
    bytes[bit >> 3] = 0x80 >> (bit & 7);
    refuses(r, refusal(2, der.bits(bytes)), new RegExp(`^the authority refused \\(status rejection: ${names[bit]!.replace(/[()]/g, '\\$&')}\\)$`));
  }
  refuses(r, refusal(2, der.bits(Buffer.from([0x90, 0x01]))), /^the authority refused \(status rejection: badAlg, badRequest, systemFailure\)$/);
  refuses(r, refusal(2, der.bits(Buffer.from([0x80, 0x00, 0x80]))), /^the authority refused \(status rejection: badAlg, unknown\)$/, 'a bit beyond the table');
  refuses(r, refusal(2, hex('030100')), /^the authority refused \(status rejection\)$/, 'a failure field with no bits');
  refuses(r, refusal(2), /^the authority refused \(status rejection\)$/);
  refuses(r, refusal(2, der.utf8('some words')), /^the authority refused \(status rejection\)$/, 'a text is not the failure bits');
  refuses(r, refusal(3), /\(status waiting\)/);
  refuses(r, refusal(4), /\(status revocationWarning\)/);
  refuses(r, refusal(5), /\(status revocationNotification\)/);
  refuses(r, refusal(9), /\(status 9\)/);
  refuses(r, der.seq(der.seq(der.int(2), der.utf8('words'), der.bits(Buffer.from([0x20, 0x00]), 0))), /status rejection: unknown\(2\)/, 'the failure bits are found among the other fields');
  refuses(r, der.seq(der.int(0)), /granted but has no token/);
  refuses(r, hex('3000'), /a timestamp response is a sequence/);
  refuses(r, hex('0500'), /a timestamp response is a sequence/);
  refuses(r, der.seq(der.seq(der.int(0))), /granted but has no token/);
});

test('status 0 is granted and status 1 is granted with modifications; both carry a token', () => {
  const r = rig();
  assert.equal(accepts(r, forge(r, { status: der.seq(der.int(0)) })).status, 'granted');
  assert.equal(accepts(r, forge(r, { status: der.seq(der.int(1)) })).status, 'grantedWithMods');
  assert.equal(accepts(r, forge(r, { status: der.seq(der.int(1), der.utf8('changed')) })).status, 'grantedWithMods');
});

test('a token that is not CMS signed data is refused at the first part that is wrong', () => {
  const r = rig();
  const wrap = (token: Buffer) => der.seq(der.seq(der.int(0)), token);
  refuses(r, wrap(der.int(5)), /the token is not CMS signed data/);
  refuses(r, wrap(der.seq(der.oid('1.2.840.113549.1.7.1'), der.ctx(0, der.seq()))), /the token is not CMS signed data/);
  refuses(r, wrap(der.seq(der.oid(OID_.signedData))), /the token has no signed data/);
  refuses(r, wrap(der.seq(der.oid(OID_.signedData), der.ctx(0))), /the token has no signed data/);
  refuses(r, wrap(der.seq(der.oid(OID_.signedData), der.ctx(0, der.int(3)))), /the token has no signed data/);
  refuses(r, wrap(der.seq()), /the token is malformed/, 'a token with nothing in it is still a TimestampError');
  refuses(r, forge(r, { sdVersion: der.int(0) }), /the signed data version is not valid/);
  assert.equal(accepts(r, forge(r, { sdVersion: der.int(1) })).serial, '7', 'version 1 is valid');
  refuses(r, forge(r, { eciOid: '1.2.840.113549.1.7.1' }), /does not carry timestamp information/);
  refuses(r, forge(r, { eci: der.seq(der.oid(OID_.tstInfo)) }), /the token has no timestamp information/);
  refuses(r, forge(r, { eci: der.seq(der.oid(OID_.tstInfo), der.ctx(0)) }), /the token has no timestamp information/);
  refuses(r, forge(r, { eci: der.seq(der.oid(OID_.tstInfo), der.ctx(0, der.octets(Buffer.alloc(0)))) }), /ends inside an element/);
});

test('a token has certificates, and exactly one signer', () => {
  const r = rig();
  refuses(r, forge(r, { certs: null }), /the signing certificate is not in the token/);
  refuses(r, forge(r, { certs: [] }), /the signing certificate is not in the token/);
  refuses(r, forge(r, { signers: 2 }), /a timestamp token has exactly one signer/);
  refuses(r, forge(r, { signers: 0 }), /a timestamp token has exactly one signer/);
  const noSigners = forge(r);
  const sd = parseDer(noSigners).children[1]!.children[1]!.children[0]!;
  const parts = sd.children;
  const rebuilt = der.seq(der.seq(der.int(0)), der.seq(der.oid(OID_.signedData), der.ctx(0, der.seq(parts[0]!.raw, parts[1]!.raw, parts[2]!.raw, parts[3]!.raw, retag(parts[4]!.raw, 0x30)))));
  refuses(r, rebuilt, /a timestamp token has exactly one signer/, 'a signer list that is not a set');
  const reordered = der.seq(der.seq(der.int(0)), der.seq(der.oid(OID_.signedData), der.ctx(0, der.seq(parts[0]!.raw, parts[1]!.raw, parts[2]!.raw))));
  refuses(r, reordered, /a timestamp token has exactly one signer/, 'no signers at all');
  const certsAsSet = der.seq(der.seq(der.int(0)), der.seq(der.oid(OID_.signedData), der.ctx(0, der.seq(parts[0]!.raw, parts[1]!.raw, parts[2]!.raw, retag(parts[3]!.raw, 0xa1), parts[4]!.raw))));
  refuses(r, certsAsSet, /the signing certificate is not in the token|exactly one signer/, 'a context tag 1 is not the certificate set');
});

test('the timestamp information: version, algorithm, imprint, nonce, policy and time', () => {
  const r = rig();
  refuses(r, forge(r, { tstVersion: der.int(2) }), /the timestamp information version is not 1/);
  refuses(r, forge(r, { tstVersion: der.int(0) }), /the timestamp information version is not 1/);
  refuses(r, forge(r, { imprintAlg: OID_.sha1 }), /the timestamped hash algorithm is not supported/);
  refuses(r, forge(r, { imprint: sha('sha256', Buffer.from('other')) }), /different document hash/);
  const imp48 = Buffer.alloc(48, 9);
  const req384: Request = { hashAlgorithm: 'sha384', imprint: imp48, certReq: true };
  assert.equal(accepts(r, forge(r, {}, req384), { request: req384 }).hashAlgorithm, 'sha384');
  refuses(r, forge(r, { imprintAlg: HASH_OID_.sha512 }, req384), /different document hash/, { request: req384 });
  refuses(r, forge(r, { imprintAlg: HASH_OID_.sha256 }, req384), /different document hash/, { request: req384 });
});

test('the nonce must come back exactly; an unexpected one is only noted', () => {
  const r = rig();
  refuses(r, forge(r, { nonce: 78n }), /the nonce does not match the request/);
  refuses(r, forge(r, { nonce: null }), /the nonce does not match the request/, {});
  assert.equal(accepts(r, forge(r)).nonceChecked, true);
  const noNonce: Request = { hashAlgorithm: 'sha256', imprint: DOC, certReq: true };
  const v = accepts(r, forge(r, { nonce: 5n }, noNonce), { request: noNonce });
  assert.equal(v.nonceChecked, false, 'a nonce nobody asked for is not checked');
  assert.equal(accepts(r, forge(r, { nonce: null }, noNonce), { request: noNonce }).nonceChecked, false);
  const zero: Request = { hashAlgorithm: 'sha256', imprint: DOC, nonce: 0n, certReq: true };
  assert.equal(accepts(r, forge(r, {}, zero), { request: zero }).nonceChecked, true, 'a nonce of zero is still a nonce');
  refuses(r, forge(r, { nonce: null }, zero), /nonce does not match/, { request: zero });
  const seven: Request = { hashAlgorithm: 'sha256', imprint: DOC, nonce: 7n, certReq: true };
  refuses(r, forge(r, { nonce: null }, seven), /nonce does not match/, { request: seven });
  refuses(r, forge(r, { nonce: null }, { ...seven, nonce: 1n }), /nonce does not match/, { request: { ...seven, nonce: 1n } });
  const accuracy = der.seq(der.implicit(0, Buffer.from([1])));
  assert.equal(accepts(r, forge(r, { mid: [accuracy, der.bool(false)] })).nonceChecked, true, 'accuracy and ordering come before the nonce');
  refuses(r, forge(r, { nonce: null, tail: [der.implicit(2, Buffer.from([5]))] }), /nonce does not match/, {});
  assert.equal(accepts(r, forge(r, { tail: [der.implicit(2, Buffer.from([5])), der.ctx(0, der.seq()), der.ctx(1, der.seq())] })).nonceChecked, true, 'tagged elements after the nonce are not a nonce');
  refuses(r, forge(r, { nonce: null }), /nonce does not match/);
});

test('the policy, when one was asked for', () => {
  const r = rig();
  const asked: Request = { ...REQ, policy: '1.2.3.4.5' };
  assert.equal(accepts(r, forge(r, {}, asked), { request: asked }).policy, '1.2.3.4.5');
  const other: Request = { ...REQ, policy: '1.9.9' };
  refuses(r, forge(r, {}, other), /the policy is not the one requested/, { request: other });
  assert.equal(accepts(r, forge(r, {}, REQ)).policy, '1.2.3.4.5', 'any policy is fine when none was asked for');
});

test('the time stamped may not be in the future, to the millisecond', () => {
  const r = rig();
  const now = new Date(GEN.getTime() - 300_000);
  assert.equal(accepts(r, forge(r), { now }).genTime.getTime(), GEN.getTime(), 'exactly five minutes ahead is accepted');
  refuses(r, forge(r), /dated in the future/, { now: new Date(now.getTime() - 1000) });
  refuses(r, forge(r, { genTime: der.genTime(new Date(GEN.getTime() + 1000)) }), /dated in the future/, { now: new Date(GEN.getTime() - 299_000 - 1) });
  assert.equal(accepts(r, forge(r), { now: new Date(GEN.getTime() - 60_000), maxFutureMs: 60_000 }).serial, '7');
  refuses(r, forge(r), /dated in the future/, { now: new Date(GEN.getTime() - 60_001), maxFutureMs: 60_000 });
  refuses(r, forge(r), /dated in the future/, { now: new Date(GEN.getTime() - 1), maxFutureMs: 0 }) as unknown;
  assert.equal(accepts(r, forge(r), { now: GEN, maxFutureMs: 0 }).serial, '7', 'a limit of zero is a limit of zero');
});

test('the time is a real UTC GeneralizedTime, fractions allowed, nothing rolled over', () => {
  const r = rig();
  const gt = (s: string, tag = 0x18) => retag(der.octets(Buffer.from(s, 'latin1')), tag);
  const at = (s: string) => accepts(r, forge(r, { genTime: gt(s) }), { now: new Date('2030-01-01T00:00:00Z') }).genTime.toISOString();
  assert.equal(at('20250601120000Z'), '2025-06-01T12:00:00.000Z');
  assert.equal(at('20250601120000.5Z'), '2025-06-01T12:00:00.500Z');
  assert.equal(at('20250601120000.123Z'), '2025-06-01T12:00:00.123Z');
  assert.equal(at('20250601120000.123456Z'), '2025-06-01T12:00:00.123Z');
  assert.equal(at('20250601120000.05Z'), '2025-06-01T12:00:00.050Z');
  assert.equal(at('20280229235959Z'), '2028-02-29T23:59:59.000Z');
  const bad = (s: string, why: RegExp, tag?: number) => refuses(r, forge(r, { genTime: gt(s, tag) }), why, { now: new Date('2030-01-01T00:00:00Z') });
  bad('20250601120000Z', /not a GeneralizedTime in UTC/, 0x17);
  bad('250601120000Z', /not a GeneralizedTime in UTC/);
  bad('20250601120000', /not a GeneralizedTime in UTC/);
  bad('20250601120000+0100', /not a GeneralizedTime in UTC/);
  bad('20250601120000.Z', /not a GeneralizedTime in UTC/);
  bad('20250601120000.1234567Z', /not a GeneralizedTime in UTC/);
  bad('x20250601120000Z', /not a GeneralizedTime in UTC/);
  bad('20250601120000Zx', /not a GeneralizedTime in UTC/);
  bad('2025060112000Z', /not a GeneralizedTime in UTC/);
  for (const impossible of ['20250230120000Z', '20250631120000Z', '20230229120000Z', '20251301120000Z', '20250001120000Z', '20250100120000Z', '20250601240000Z', '20250601126000Z', '20250601120060Z', '20250601250000Z'])
    bad(impossible, /the time is not a real date/);
});

test('the signer: version, how it is named, and its digest algorithm', () => {
  const r = rig();
  refuses(r, forge(r, { signerVersion: der.int(3) }), /the signer version is not 1/);
  refuses(r, forge(r, { signerVersion: der.int(0) }), /the signer version is not 1/);
  refuses(r, forge(r, { sid: der.implicit(0, Buffer.alloc(20, 1)) }), /the signer is not named by issuer and serial number/);
  refuses(r, forge(r, { digestOid: OID_.sha1 }), /the signer digest algorithm is not supported \(SHA-1 is refused\)/);
  refuses(r, forge(r, { digestOid: '1.2.3.4' }), /SHA-1 is refused/);
  for (const d of ['sha384', 'sha512'] as const) assert.equal(accepts(r, forge(r, { digest: d })).serial, '7', `${d} message digest`);
});

test('the signed attributes: present, a context set, and saying the right things', () => {
  const r = rig();
  const good = parseDer(forge(r)).children[1]!.children[1]!.children[0]!.children[4]!.children[0]!.children[3]!;
  refuses(r, forge(r, { attrsNode: retag(good.raw, 0x31) }), /the token has no signed attributes/);
  refuses(r, forge(r, { attrsNode: retag(good.raw, 0xa1) }), /the token has no signed attributes/, {});
  refuses(r, forge(r, { attrsNode: retag(good.raw, 0x60) }), /the token has no signed attributes/);
  refuses(r, forge(r, { attrsNode: retag(good.raw, 0xe0) }), /the token has no signed attributes/);
  refuses(r, forge(r, { noContentType: true }), /the signed attributes have no content type/);
  refuses(r, forge(r, { contentTypeOid: '1.2.840.113549.1.7.1' }), /the signed content type is not timestamp information/);
  refuses(r, forge(r, { md: sha('sha256', Buffer.from('not the token')) }), /the message digest does not match the timestamp information/);
  refuses(r, forge(r, { md: Buffer.alloc(0) }), /the message digest does not match/);
});

test('the signing certificate is the one named by issuer AND serial, not merely the first with that issuer', () => {
  const r = rig();
  assert.equal(accepts(r, forge(r, { certs: [r.caCert, r.tsaCert] })).tsa, 'CN=Rig TSA', 'the authority certificate comes first in the token and is skipped');
  assert.equal(accepts(r, forge(r, { certs: [r.tsaCert, r.caCert] })).tsa, 'CN=Rig TSA');
  const sameIssuerOtherSerial = cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: r.tsa.publicKey, signer: r.ca.privateKey, serial: 0x43n, exts: tsaExts() });
  assert.equal(accepts(r, forge(r, { certs: [sameIssuerOtherSerial, r.tsaCert] })).tsa, 'CN=Rig TSA');
  refuses(r, forge(r, { certs: [sameIssuerOtherSerial] }), /the signing certificate is not in the token/);
  refuses(r, forge(r, { certs: [r.caCert] }), /the signing certificate is not in the token/);
  const sameSerialOtherIssuer = cert({ subject: 'Rig TSA', issuer: 'Other CA', publicKey: r.tsa.publicKey, signer: r.ca.privateKey, serial: 0x42n, exts: tsaExts() });
  refuses(r, forge(r, { certs: [sameSerialOtherIssuer] }), /the signing certificate is not in the token/);
});

test('the signing-certificate attribute must name the certificate that signed', () => {
  const r = rig();
  const tp = tbsParts(r.tsaCert);
  const issuerSerial = der.seq(der.seq(der.ctx(4, tp[2]!.raw)), der.int(0x42));
  const v2 = (hashAlgorithm: Buffer | undefined, hash: Buffer) => der.seq(der.seq(der.seq(...(hashAlgorithm ? [hashAlgorithm] : []), der.octets(hash), issuerSerial)));
  assert.equal(accepts(r, forge(r, { ess: v2(undefined, sha('sha256', r.tsaCert)) })).serial, '7', 'sha-256 by default');
  assert.equal(accepts(r, forge(r, { ess: v2(alg(HASH_OID_.sha256), sha('sha256', r.tsaCert)) })).serial, '7');
  assert.equal(accepts(r, forge(r, { ess: v2(alg(HASH_OID_.sha384), sha('sha384', r.tsaCert)) })).serial, '7', 'another hash, named');
  assert.equal(accepts(r, forge(r, { ess: v2(alg(HASH_OID_.sha512), sha('sha512', r.tsaCert)) })).serial, '7');
  const different = /the signing-certificate attribute names a different certificate/;
  refuses(r, forge(r, { ess: v2(undefined, sha('sha256', r.caCert)) }), different);
  refuses(r, forge(r, { ess: v2(alg(HASH_OID_.sha384), sha('sha384', r.caCert)) }), different);
  refuses(r, forge(r, { ess: v2(alg(HASH_OID_.sha512), sha('sha256', r.tsaCert)) }), different, {});
  refuses(r, forge(r, { ess: v2(undefined, Buffer.alloc(32)) }), different);
  refuses(r, forge(r, { ess: v2(alg(OID_.sha1), sha('sha256', r.tsaCert)) }), different, {});
  refuses(r, forge(r, { ess: der.seq(der.seq(der.seq(alg(HASH_OID_.sha256), issuerSerial))) }), different, {});
  refuses(r, forge(r, { ess: der.seq(der.seq(der.seq(der.null(), issuerSerial))) }), /the token is malformed|different certificate/, {});
  refuses(r, forge(r, { ess: der.seq(der.seq()) }), /the token is malformed/, {});
  refuses(r, forge(r, { ess: der.seq() }), /the token is malformed|different certificate/);
});

test('signature algorithms: each pairing of key and hash verifies, and nothing else is let through', () => {
  const ec = rig('ec');
  const rsa = rig('rsa');
  const withSig = (r: Rig, sa: Buffer, hash: string, extra: Forge = {}) => forge(r, { sigAlg: sa, sigHash: hash, ...extra });
  assert.equal(accepts(ec, withSig(ec, alg(OID_.ecdsaSha384), 'sha384')).serial, '7');
  assert.equal(accepts(ec, withSig(ec, alg(OID_.ecdsaSha512), 'sha512')).serial, '7');
  assert.equal(accepts(ec, withSig(ec, alg(OID_.ecdsaSha256), 'sha256')).serial, '7');
  assert.equal(accepts(rsa, withSig(rsa, alg(OID_.rsaSha384, true), 'sha384')).serial, '7');
  assert.equal(accepts(rsa, withSig(rsa, alg(OID_.rsaSha512, true), 'sha512')).serial, '7');
  assert.equal(accepts(rsa, withSig(rsa, alg(OID_.rsaSha256, true), 'sha256')).serial, '7');
  for (const d of ['sha256', 'sha384', 'sha512'] as const) assert.equal(accepts(rsa, withSig(rsa, alg(OID_.rsa, true), d, { digest: d })).serial, '7', `plain rsaEncryption uses the signer's digest ${d}`);
  refuses(ec, withSig(ec, alg(OID_.ecdsaSha384), 'sha256'), /the signature is not valid/, {});
  refuses(ec, withSig(ec, alg(OID_.ecdsaSha512), 'sha256'), /the signature is not valid/, {});
  refuses(ec, withSig(ec, alg(OID_.ecdsaSha256), 'sha384'), /the signature is not valid/, {});
  refuses(rsa, withSig(rsa, alg(OID_.rsaSha384, true), 'sha256'), /the signature is not valid/, {});
  refuses(rsa, withSig(rsa, alg(OID_.rsaSha256, true), 'sha512'), /the signature is not valid/, {});
  refuses(rsa, withSig(rsa, alg(OID_.rsaSha512, true), 'sha384'), /the signature is not valid/, {});
  refuses(rsa, withSig(rsa, alg(OID_.sha1WithRsa, true), 'sha1'), /the signature algorithm is not supported/);
  refuses(ec, withSig(ec, alg('1.2.840.10045.4.1'), 'sha1'), /the signature algorithm is not supported/);
  refuses(rsa, withSig(rsa, alg('1.2.3.13', true), 'sha512'), /the signature algorithm is not supported/, {});
  refuses(rsa, withSig(rsa, alg('1.2.840.113549.1.1.113', true), 'sha512'), /the signature algorithm is not supported/, {});
  refuses(rsa, withSig(rsa, alg('2.16.840.1.101.3.4.3.13', true), 'sha512'), /the signature algorithm is not supported/, {});
  refuses(ec, withSig(ec, alg(OID_.ecdsaSha256), 'sha256', { signature: Buffer.alloc(70, 1) }), /the signature is not valid/);
});

test('a signing key under 2048 bits is refused, whatever the signature says', () => {
  const ca = key('ec');
  const small = key('rsa', 1024);
  const caCert = cert({ subject: 'Rig CA', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const tsaCert = cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: small.publicKey, signer: ca.privateKey, serial: 1n, exts: tsaExts() });
  const r = { ca, tsa: small, caCert, tsaCert } as Rig;
  refuses(r, forge(r), /the signing key is an RSA key under 2048 bits/);
  const big = key('rsa', 2048);
  const ok = { ca, tsa: big, caCert, tsaCert: cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: big.publicKey, signer: ca.privateKey, serial: 1n, exts: tsaExts() }) } as Rig;
  assert.equal(accepts(ok, forge(ok)).serial, '7');
});

// ---------------------------------------------------------------- the signing certificate

test('the certificate must be valid at the time stamped, from the first second to the last', () => {
  const ca = key('ec');
  const tsa = key('ec');
  const caCert = cert({ subject: 'Rig CA', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const nb = new Date('2025-03-01T00:00:00Z');
  const na = new Date('2025-09-01T00:00:00Z');
  const tsaCert = cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: tsa.publicKey, signer: ca.privateKey, serial: 1n, notBefore: nb, notAfter: na, exts: tsaExts() });
  const r = { ca, tsa, caCert, tsaCert } as Rig;
  const at = (d: Date) => forge(r, { genTime: der.genTime(d) });
  const o = { now: new Date('2026-01-01T00:00:00Z') };
  assert.equal(accepts(r, at(nb), o).genTime.getTime(), nb.getTime(), 'the first second');
  assert.equal(accepts(r, at(na), o).genTime.getTime(), na.getTime(), 'the last second');
  assert.equal(accepts(r, at(new Date('2025-06-01T00:00:00Z')), o).serial, '7');
  refuses(r, at(new Date(nb.getTime() - 1000)), /the signing certificate was not valid at the time stamped/, o);
  refuses(r, at(new Date(na.getTime() + 1000)), /the signing certificate was not valid at the time stamped/, o);
  refuses(r, at(new Date('2020-01-01T00:00:00Z')), /not valid at the time stamped/, o);
  refuses(r, at(new Date('2025-12-01T00:00:00Z')), /not valid at the time stamped/, o);
});

test('the signing certificate must be for time stamping alone, and say so critically', () => {
  const ca = key('ec');
  const tsa = key('ec');
  const caCert = cert({ subject: 'Rig CA', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const make = (exts: Buffer[] | undefined, before?: Buffer[]) => {
    const tsaCert = cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: tsa.publicKey, signer: ca.privateKey, serial: 1n, ...(exts ? { exts } : {}), ...(before ? { before } : {}) });
    const r = { ca, tsa, caCert, tsaCert } as Rig;
    return { r, resp: forge(r) };
  };
  const run = (exts: Buffer[] | undefined, re: RegExp | null, before?: Buffer[]) => {
    const { r, resp } = make(exts, before);
    if (re) refuses(r, resp, re);
    else assert.equal(accepts(r, resp).serial, '7');
  };
  run(tsaExts(), null);
  run([ekuExt(true, OID_.timeStamping), extension(OID_.keyUsage, true, der.bits(Buffer.from([0x80]), 7))], null);
  run([extension(OID_.keyUsage, true, der.bits(Buffer.from([0x80]), 7)), ekuExt(true, OID_.timeStamping)], null);
  run(undefined, /not marked for time stamping/);
  run([], /not marked for time stamping/);
  run([caExt()], /not marked for time stamping/);
  run([ekuExt(true, OID_.timeStamping, OID_.serverAuth)], /for time stamping only/);
  run([ekuExt(true, OID_.serverAuth, OID_.timeStamping)], /for time stamping only/);
  run([ekuExt(true, OID_.serverAuth)], /for time stamping only/);
  run([ekuExt(true)], /for time stamping only/);
  run([ekuExt(false, OID_.timeStamping)], /must be marked critical/);
  run([ekuExt(undefined, OID_.timeStamping)], /must be marked critical/);
  run([extension(OID_.eku, true, der.seq(der.oid(OID_.timeStamping))).subarray(0)], null);
  run([der.seq(der.oid(OID_.eku), der.octets(Buffer.from([1])), der.octets(der.seq(der.oid(OID_.timeStamping))))], /the token is malformed/);
  run([der.seq(der.oid(OID_.eku), der.bool(false), der.octets(der.seq(der.oid(OID_.timeStamping))))], /must be marked critical/);
  run([der.seq(der.oid(OID_.eku), hex('0101 01'.replace(' ', '')), der.octets(der.seq(der.oid(OID_.timeStamping))))], null);
  run([der.seq(der.oid(OID_.eku), hex('0201ff'), der.octets(der.seq(der.oid(OID_.timeStamping))))], /the token is malformed/);
  const uids = [der.implicit(1, Buffer.from([0, 1])), der.implicit(2, Buffer.from([0, 2]))];
  run(tsaExts(), null, uids);
  run(tsaExts(), null, [uids[1]!]);
});

test('a certificate with no version field is read from its first element', () => {
  const ca = key('ec');
  const tsa = key('ec');
  const caCert = cert({ subject: 'Rig CA', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const v1 = cert({ subject: 'Rig TSA', issuer: 'Rig CA', publicKey: tsa.publicKey, signer: ca.privateKey, serial: 9n, v1: true });
  assert.equal(tbsParts(v1)[0]!.value.toString('hex'), '09');
  const r = { ca, tsa, caCert, tsaCert: v1 } as Rig;
  refuses(r, forge(r), /not marked for time stamping/, {});
});

// ---------------------------------------------------------------- the chain

test('the chain: up to five authorities between the root and the signer, and no more', () => {
  const root = key('ec');
  const rootCert = cert({ subject: 'CA 0', publicKey: root.publicKey, signer: root.privateKey, exts: [caExt()] });
  const build = (n: number) => {
    let issuerKey = root.privateKey;
    let issuerName = 'CA 0';
    const pool: Buffer[] = [];
    for (let i = 1; i <= n; i++) {
      const k = key('ec');
      pool.push(cert({ subject: `CA ${i}`, issuer: issuerName, publicKey: k.publicKey, signer: issuerKey, serial: BigInt(i + 10), exts: [caExt()] }));
      issuerKey = k.privateKey;
      issuerName = `CA ${i}`;
    }
    const tsa = key('ec');
    const tsaCert = cert({ subject: 'Rig TSA', issuer: issuerName, publicKey: tsa.publicKey, signer: issuerKey, serial: 1n, exts: tsaExts() });
    const r = { ca: root, tsa, caCert: rootCert, tsaCert } as Rig;
    return { r, resp: forge(r, { certs: [tsaCert, ...pool.reverse()] }) };
  };
  for (const n of [0, 1, 3, 5]) {
    const { r, resp } = build(n);
    assert.equal(accepts(r, resp).serial, '7', `${n} authorities between`);
  }
  const six = build(6);
  refuses(six.r, six.resp, /the certificate chain is too long/);
  const seven = build(7);
  refuses(seven.r, seven.resp, /the certificate chain is too long/);
});

test('the chain: every certificate must be valid at the time stamped, and the trusted issuer must be an authority', () => {
  const root = key('ec');
  const mid = key('ec');
  const tsa = key('ec');
  const nb = new Date('2025-03-01T00:00:00Z');
  const na = new Date('2025-09-01T00:00:00Z');
  const when = (d: Date) => ({ genTime: der.genTime(d) });
  const o = { now: new Date('2026-01-01T00:00:00Z') };
  const make = (rootWin: [Date, Date], midWin: [Date, Date]) => {
    const rootCert = cert({ subject: 'Root', publicKey: root.publicKey, signer: root.privateKey, notBefore: rootWin[0], notAfter: rootWin[1], exts: [caExt()] });
    const midCert = cert({ subject: 'Mid', issuer: 'Root', publicKey: mid.publicKey, signer: root.privateKey, serial: 2n, notBefore: midWin[0], notAfter: midWin[1], exts: [caExt()] });
    const tsaCert = cert({ subject: 'Rig TSA', issuer: 'Mid', publicKey: tsa.publicKey, signer: mid.privateKey, serial: 3n, exts: tsaExts() });
    const r = { ca: root, tsa, caCert: rootCert, tsaCert } as Rig;
    return { r, certs: [tsaCert, midCert] };
  };
  const all: [Date, Date] = [nb, na];
  const ok = make(all, all);
  const T = (d: string) => new Date(d);
  assert.equal(accepts(ok.r, forge(ok.r, { certs: ok.certs, ...when(T('2025-06-01T00:00:00Z')) }), o).serial, '7');
  assert.equal(accepts(ok.r, forge(ok.r, { certs: ok.certs, ...when(nb) }), o).serial, '7', 'first second of every certificate');
  assert.equal(accepts(ok.r, forge(ok.r, { certs: ok.certs, ...when(na) }), o).serial, '7', 'last second of every certificate');
  const chainBad = /a certificate in the chain was not valid at the time stamped/;
  for (const [label, t] of [['before', new Date(nb.getTime() - 1000)], ['after', new Date(na.getTime() + 1000)]] as const) {
    const narrowRoot = make([T('2025-04-01T00:00:00Z'), T('2025-08-01T00:00:00Z')], all);
    refuses(narrowRoot.r, forge(narrowRoot.r, { certs: narrowRoot.certs, ...when(T(label === 'before' ? '2025-03-15T00:00:00Z' : '2025-08-15T00:00:00Z')) }), chainBad, o);
    const narrowMid = make(all, [T('2025-04-01T00:00:00Z'), T('2025-08-01T00:00:00Z')]);
    refuses(narrowMid.r, forge(narrowMid.r, { certs: narrowMid.certs, ...when(T(label === 'before' ? '2025-03-15T00:00:00Z' : '2025-08-15T00:00:00Z')) }), chainBad, o);
    void t;
  }
  const edgeRoot = make([T('2025-04-01T00:00:00Z'), T('2025-08-01T00:00:00Z')], all);
  assert.equal(accepts(edgeRoot.r, forge(edgeRoot.r, { certs: edgeRoot.certs, ...when(T('2025-04-01T00:00:00Z')) }), o).serial, '7', 'the root, on its first second');
  assert.equal(accepts(edgeRoot.r, forge(edgeRoot.r, { certs: edgeRoot.certs, ...when(T('2025-08-01T00:00:00Z')) }), o).serial, '7', 'the root, on its last');
  refuses(edgeRoot.r, forge(edgeRoot.r, { certs: edgeRoot.certs, ...when(T('2025-03-31T23:59:59Z')) }), chainBad, o);
  refuses(edgeRoot.r, forge(edgeRoot.r, { certs: edgeRoot.certs, ...when(T('2025-08-01T00:00:01Z')) }), chainBad, o);
  const edgeMid = make(all, [T('2025-04-01T00:00:00Z'), T('2025-08-01T00:00:00Z')]);
  assert.equal(accepts(edgeMid.r, forge(edgeMid.r, { certs: edgeMid.certs, ...when(T('2025-04-01T00:00:00Z')) }), o).serial, '7', 'an intermediate, on its first second');
  assert.equal(accepts(edgeMid.r, forge(edgeMid.r, { certs: edgeMid.certs, ...when(T('2025-08-01T00:00:00Z')) }), o).serial, '7', 'and its last');
  refuses(edgeMid.r, forge(edgeMid.r, { certs: edgeMid.certs, ...when(T('2025-03-31T23:59:59Z')) }), chainBad, o);
  refuses(edgeMid.r, forge(edgeMid.r, { certs: edgeMid.certs, ...when(T('2025-08-01T00:00:01Z')) }), chainBad, o);
});

test('the chain: only certificate authorities may issue, and only a trusted root or the signer itself may be trusted without being one', () => {
  const ca = key('ec');
  const tsa = key('ec');
  const mid = key('ec');
  // An intermediate that is not an authority.
  const caCert = cert({ subject: 'Root', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const plainMid = cert({ subject: 'Mid', issuer: 'Root', publicKey: mid.publicKey, signer: ca.privateKey, serial: 2n, exts: tsaExts() });
  const underPlain = cert({ subject: 'Rig TSA', issuer: 'Mid', publicKey: tsa.publicKey, signer: mid.privateKey, serial: 3n, exts: tsaExts() });
  const r1 = { ca, tsa, caCert, tsaCert: underPlain } as Rig;
  refuses(r1, forge(r1, { certs: [underPlain, plainMid] }), /does not chain to a trusted root/);
  // The same, with the intermediate marked as an authority.
  const goodMid = cert({ subject: 'Mid', issuer: 'Root', publicKey: mid.publicKey, signer: ca.privateKey, serial: 2n, exts: [caExt()] });
  assert.equal(accepts(r1, forge(r1, { certs: [underPlain, goodMid] })).serial, '7');
  refuses(r1, forge(r1, { certs: [underPlain] }), /does not chain to a trusted root/, {});
  // A trusted issuer that is not an authority.
  const notCa = cert({ subject: 'Root', publicKey: ca.publicKey, signer: ca.privateKey, exts: tsaExts() });
  const leaf = cert({ subject: 'Rig TSA', issuer: 'Root', publicKey: tsa.publicKey, signer: ca.privateKey, serial: 3n, exts: tsaExts() });
  const r2 = { ca, tsa, caCert: notCa, tsaCert: leaf } as Rig;
  refuses(r2, forge(r2), /the trusted issuer is not a certificate authority/);
  // The signer trusted directly, with nothing above it.
  const self = cert({ subject: 'Rig TSA', publicKey: tsa.publicKey, signer: tsa.privateKey, serial: 4n, exts: tsaExts() });
  const r3 = { ca: tsa, tsa, caCert: self, tsaCert: self } as Rig;
  assert.equal(accepts(r3, forge(r3)).tsa, 'CN=Rig TSA', 'a self-signed signer that is itself the trusted root');
  refuses(r3, forge(r3), /does not chain to a trusted root/, { trusted: [caCert] });
  refuses(r3, forge(r3), /does not chain to a trusted root/, { trusted: [] });
  // A self-signed signer that is also an authority, but is not trusted, does not vouch for itself.
  const selfCa = cert({ subject: 'Rig TSA', publicKey: tsa.publicKey, signer: tsa.privateKey, serial: 5n, exts: [caExt(), ...tsaExts()] });
  const r4 = { ca: tsa, tsa, caCert: selfCa, tsaCert: selfCa } as Rig;
  refuses(r4, forge(r4), /does not chain to a trusted root/, { trusted: [caCert] });
  assert.equal(accepts(r4, forge(r4)).serial, '7');
  // A signer certificate that merely resembles the trusted root (same name) but is not signed by it.
  const forged = cert({ subject: 'Rig TSA', issuer: 'Root', publicKey: tsa.publicKey, signer: mid.privateKey, serial: 3n, exts: tsaExts() });
  const r5 = { ca, tsa, caCert, tsaCert: forged } as Rig;
  refuses(r5, forge(r5), /does not chain to a trusted root/);
});

// ---------------------------------------------------------------- batches

test('Merkle proofs: only whole, in-range leaf numbers', () => {
  const leaves = leavesOf(5);
  const refused = (f: () => unknown, re: RegExp) => assert.throws(f, (e: Error) => e instanceof TimestampError && re.test(e.message));
  for (const bad of [-1, 5, 6, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) refused(() => merkleProof(leaves, bad), /^that leaf is not in the batch$/);
  assert.equal(merkleProof(leaves, 0).length > 0, true);
  assert.equal(merkleProof(leaves, 4).length > 0, true);
  const p = merkleProof(leaves, 2);
  for (const bad of [-1, 5, 6]) refused(() => rootFromProof(leaves[2]!, bad, 5, p), /^that leaf is not in the batch$/);
  refused(() => rootFromProof(leaves[0]!, 0, 0, []), /^that leaf is not in the batch$/);
  refused(() => rootFromProof(leaves[0]!, 1, 1, []), /^that leaf is not in the batch$/);
  assert.equal(rootFromProof(leaves[0]!, 0, 1, []).toString('hex'), merkleRoot([leaves[0]!]).toString('hex'));
  refused(() => rootFromProof(leaves[0]!, 0, 1, [leaves[1]!]), /longer than the tree/);
});

test('a document proof says false, and nothing else, when it does not hold', () => {
  const leaves = ['a', 'b', 'c'].map((x) => sha('sha256', Buffer.from(x)));
  const hexes = leaves.map((l) => l.toString('hex'));
  const plan = new AnchorPlan({ maxLeaves: 8, maxWaitMs: 0, now: () => 0 });
  hexes.forEach((h) => plan.add(h));
  const b = plan.seal();
  const proof = plan.proofFor(b.id, hexes[1]!);
  assert.equal(checkDocumentProof(hexes[1]!, proof), true);
  assert.equal(checkDocumentProof(hexes[1]!, { ...proof, index: 9 }), false, 'a leaf number outside the batch');
  assert.equal(checkDocumentProof(hexes[1]!, { ...proof, index: -1 }), false);
  assert.equal(checkDocumentProof(hexes[1]!, { ...proof, size: 1 }), false);
  assert.equal(checkDocumentProof(hexes[1]!, { ...proof, path: [...proof.path, proof.path[0]!] }), false, 'a proof longer than the tree');
  assert.equal(checkDocumentProof(hexes[1]!, { ...proof, path: proof.path.slice(1) }), false, 'a proof shorter than the tree');
  assert.equal(checkDocumentProof(hexes[1]!, { ...proof, root: hexes[0]! }), false);
  assert.equal(checkDocumentProof(hexes[0]!, proof), false);
  assert.equal(checkDocumentProof('zz', proof), false);
});

test('a plan: its limits, its hashes, when it is due, and how its batches are numbered', () => {
  const refused = (f: () => unknown, re: RegExp) => assert.throws(f, (e: Error) => e instanceof TimestampError && re.test(e.message));
  const mk = (maxLeaves: number, maxWaitMs: number, now = () => 0) => new AnchorPlan({ maxLeaves, maxWaitMs, now });
  refused(() => mk(0, 10), /^a batch holds at least one document$/);
  refused(() => mk(-1, 10), /^a batch holds at least one document$/);
  refused(() => mk(Number.NaN, 10), /^a batch holds at least one document$/);
  refused(() => mk(1, -1), /^a batch holds at least one document$/);
  refused(() => mk(1, Number.NaN), /^a batch holds at least one document$/);
  assert.doesNotThrow(() => mk(1, 0));
  const h = (c: string) => c.repeat(64);
  const plan = mk(1, 10);
  for (const bad of [h('a') + 'a', h('a').slice(1), 'x' + h('a').slice(1), h('a').slice(1) + 'x', h('A'), ' ' + h('a'), h('a') + '\n', '']) refused(() => plan.add(bad), /^a document hash is 64 lower-case hex characters$/);
  assert.equal(plan.waiting, 0);
  refused(() => plan.seal(), /^nothing is waiting$/);

  const t = { now: 1000 };
  const p = mk(3, 5000, () => t.now);
  p.add(h('a'));
  p.add(h('b'));
  assert.deepEqual(p.due(), { due: false, why: '2 waiting, the oldest for 0 seconds' });
  t.now = 3600;
  assert.deepEqual(p.due(), { due: false, why: '2 waiting, the oldest for 3 seconds' }, 'rounded to the second');
  t.now = 5999;
  assert.equal(p.due().due, false, 'one millisecond short');
  t.now = 6000;
  assert.deepEqual(p.due(), { due: true, why: 'the oldest has waited 5 seconds' }, 'exactly the wait');
  p.add(h('c'));
  assert.deepEqual(p.due(), { due: true, why: '3 documents are waiting' }, 'exactly the count');

  const b1 = p.seal();
  assert.equal(b1.id, 1);
  assert.equal(b1.sealedAt, 6000);
  assert.deepEqual(b1.leaves, [h('a'), h('b'), h('c')]);
  assert.equal(p.waiting, 0);
  assert.deepEqual(p.due(), { due: false, why: 'nothing is waiting' });
  p.add(h('d'));
  const b2 = p.seal();
  assert.equal(b2.id, 2, 'batches are numbered upward');
  assert.equal(p.proofFor(1, h('a')).batch, 1);
  assert.equal(p.proofFor(2, h('d')).batch, 2);
  assert.equal(p.proofFor(2, h('d')).size, 1);
  refused(() => p.proofFor(1, h('d')), /^that document is not in the batch$/);
  refused(() => p.proofFor(3, h('d')), /^no batch 3$/);
  refused(() => p.proofFor(0, h('d')), /^no batch 0$/);
  const wait0 = mk(5, 0, () => 7);
  wait0.add(h('a'));
  assert.equal(wait0.due().due, true, 'a wait of zero is due at once');
});

test('anchoring the audit head asks for the certificate, and names who anchored it', async () => {
  const w = world('ec');
  const audit = new Audit(memoryAudit(), { now: () => new Date('2025-06-01T12:00:00Z') });
  await audit.record({ actor: 'ana', action: 'sign', target: 'doc:1' });
  const seen: Buffer[] = [];
  const answer = async (req: Buffer) => {
    seen.push(req);
    return w.answer(req);
  };
  await anchorAuditHead(audit, answer, { trustedRoots: [w.ca], now: () => NOW, nonce: 1n });
  await anchorAuditHead(audit, answer, { trustedRoots: [w.ca], now: () => NOW, nonce: 2n, actor: 'clerk' });
  assert.equal(parseRequest(seen[0]!).certReq, true, 'the authority is asked to send its certificate');
  const first = (await audit.about({ target: 'audit:1' }))[0]!;
  assert.equal(first.actor, 'system', 'the default actor');
  const second = (await audit.about({ target: 'audit:2' }))[0]!;
  assert.equal(second.actor, 'clerk');
  assert.equal(parseRequest(seen[1]!).nonce, 2n);
});

test('a document batch is checked against the root the token covers, as sha-256, and nothing else', () => {
  const w = world();
  const plan = new AnchorPlan({ maxLeaves: 4, maxWaitMs: 0, now: () => 0 });
  const docs = ['a', 'b'].map((x) => sha('sha256', Buffer.from(x)).toString('hex'));
  docs.forEach((d) => plan.add(d));
  const batch = plan.seal();
  const proof = plan.proofFor(batch.id, docs[0]!);
  const resp = w.answer(makeRequest({ imprint: hex(batch.root) }));
  const o = { trustedRoots: [w.ca], now: NOW };
  assert.equal(verifyDocumentTimestamp(docs[0]!, proof, resp, o).hashAlgorithm, 'sha256');
  const other = w.answer(makeRequest({ imprint: sha('sha256', Buffer.from('another root')) }));
  assert.throws(() => verifyDocumentTimestamp(docs[0]!, proof, other, o), /different document hash/);
  const sha384 = w.answer(makeRequest({ hashAlgorithm: 'sha384', imprint: Buffer.alloc(48, 1) }));
  assert.throws(() => verifyDocumentTimestamp(docs[0]!, proof, sha384, o), /different document hash/);
});

test('the authority is named by its whole subject, one part after another', () => {
  const ca = key('ec');
  const tsa = key('ec');
  const caCert = cert({ subject: 'Rig CA', publicKey: ca.publicKey, signer: ca.privateKey, exts: [caExt()] });
  const subject = der.seq(der.set(der.seq(der.oid('2.5.4.10'), der.utf8('Acme Time'))), der.set(der.seq(der.oid('2.5.4.3'), der.utf8('Rig TSA'))), der.set(der.seq(der.oid('2.5.4.6'), der.printable('US'))));
  const tsaCert = cert({ subject: 'Rig TSA', subjectRaw: subject, issuer: 'Rig CA', publicKey: tsa.publicKey, signer: ca.privateKey, serial: 0x42n, exts: tsaExts() });
  const r = { ca, tsa, caCert, tsaCert } as Rig;
  assert.equal(accepts(r, forge(r)).tsa, 'O=Acme Time, CN=Rig TSA, C=US');
});

test('a token with no signing-certificate attribute is judged by issuer, serial, signature and chain alone', () => {
  const r = rig();
  const v = accepts(r, forge(r, { ess: null }));
  assert.equal(v.serial, '7');
});

test('a request or response that is a set, or a hash that is not an octet string, is refused', () => {
  const good = makeRequest({ imprint: DOC });
  assert.throws(() => parseRequest(retag(good, 0x31)), /a timestamp request is a sequence/);
  const imp = (h: Buffer) => der.seq(der.int(1), der.seq(alg(HASH_OID_.sha256, true), h));
  assert.throws(() => parseRequest(imp(retag(der.octets(DOC), 0x05))), /the hash is not 32 bytes/);
  assert.equal(parseRequest(imp(der.octets(DOC))).imprint.equals(DOC), true);
  const r = rig();
  refuses(r, retag(forge(r), 0x31), /a timestamp response is a sequence/);
  assert.throws(() => parseDer(hex('048180')), /an element is longer than the data/);
});
