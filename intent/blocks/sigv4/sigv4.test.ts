import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ChunkSigner, SigV4Error, awsEncode, canonicalPath, canonicalQuery, chunkedLength, decodeChunked, encodeChunked, hashPayload, presign, sign, signingKey, verify } from './index.ts';

// Keys are generated for each run. The published AWS signatures depend on AWS's documentation secret, so they are
// not asserted here; what the documentation publishes without a secret (canonical requests, their hashes, strings
// to sign) is asserted, and signatures are checked against a reference HMAC chain written out below from the AWS text.
const S3 = { accessKeyId: 'TESTKEYS3', secretAccessKey: randomBytes(30).toString('base64') };
const GENERAL = { accessKeyId: 'TESTKEYGEN', secretAccessKey: randomBytes(30).toString('base64') };
const hmac = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest();
const refKey = (secret: string, day: string, region: string, service: string) => hmac(hmac(hmac(hmac('AWS4' + secret, day), region), service), 'aws4_request');
const refSig = (secret: string, day: string, region: string, service: string, sts: string) => createHmac('sha256', refKey(secret, day, region, service)).update(sts).digest('hex');
const sha = (d: string | Uint8Array) => createHash('sha256').update(d).digest('hex');
const D = new Date('2013-05-24T00:00:00Z');
const s3scope = { region: 'us-east-1', service: 's3' };
const lookup = (id: string) => (id === S3.accessKeyId ? S3.secretAccessKey : id === GENERAL.accessKeyId ? GENERAL.secretAccessKey : undefined);

test('AWS get-vanilla test-suite vector (service "service"): published canonical request and string to sign', () => {
  const s = sign({ method: 'GET', url: 'https://example.amazonaws.com/', headers: {} }, GENERAL, { now: new Date('2015-08-30T12:36:00Z'), region: 'us-east-1', service: 'service' });
  assert.equal(s.canonicalRequest, 'GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(s.stringToSign, 'AWS4-HMAC-SHA256\n20150830T123600Z\n20150830/us-east-1/service/aws4_request\nbb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63');
  assert.equal(s.signature, refSig(GENERAL.secretAccessKey, '20150830', 'us-east-1', 'service', s.stringToSign));
  assert.equal(s.authorization, `AWS4-HMAC-SHA256 Credential=TESTKEYGEN/20150830/us-east-1/service/aws4_request,SignedHeaders=host;x-amz-date,Signature=${s.signature}`);
});

test('AWS S3 example: GET Object with a Range header (published canonical-request hash)', () => {
  const s = sign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { Range: 'bytes=0-9' } }, S3, { now: D, ...s3scope });
  assert.equal(s.signedHeaders, 'host;range;x-amz-content-sha256;x-amz-date');
  assert.equal(s.stringToSign.split('\n')[3], '7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972');
  assert.equal(s.signature, refSig(S3.secretAccessKey, '20130524', 'us-east-1', 's3', s.stringToSign));
});

test('AWS S3 example: PUT Object with an encoded key and a storage class', () => {
  const body = 'Welcome to Amazon S3.';
  assert.equal(hashPayload(body), '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
  const s = sign({ method: 'PUT', url: 'https://examplebucket.s3.amazonaws.com/test$file.text', headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }, body }, S3, { now: D, ...s3scope });
  assert.equal(s.signedHeaders, 'date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class');
  assert.match(s.canonicalRequest, /^PUT\n\/test%24file.text\n/);
  assert.equal(s.stringToSign.split('\n')[3], '9e0e90d9c76de8fa5b200d8c849cd5b8dc7a3be3951ddb7f6a76b4158342019d', 'the published canonical-request hash');
  assert.equal(s.signature, refSig(S3.secretAccessKey, '20130524', 'us-east-1', 's3', s.stringToSign));
});

test('AWS S3 example: presigned GET URL (published canonical request), and it verifies', () => {
  const url = presign({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt' }, S3, { now: D, expiresSec: 86400, ...s3scope });
  const q = new URL(url).searchParams;
  assert.equal(q.get('X-Amz-Credential'), 'TESTKEYS3/20130524/us-east-1/s3/aws4_request');
  assert.equal(q.get('X-Amz-SignedHeaders'), 'host');
  const canonical = ['GET', '/test.txt', 'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=TESTKEYS3%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host', 'host:examplebucket.s3.amazonaws.com', '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = `AWS4-HMAC-SHA256\n20130524T000000Z\n20130524/us-east-1/s3/aws4_request\n${sha(canonical)}`;
  assert.equal(q.get('X-Amz-Signature'), refSig(S3.secretAccessKey, '20130524', 'us-east-1', 's3', sts), 'the canonical request is the one the AWS documentation shows');
  const who = verify({ method: 'GET', url, headers: {} }, { now: new Date('2013-05-24T10:00:00Z'), secretFor: lookup });
  assert.equal(who.presigned, true);
  assert.equal(who.accessKeyId, S3.accessKeyId);
});

test('AWS S3 example: chunked upload signature chain (seed, two chunks, final) against the documented formula', () => {
  const body = new Uint8Array(66_560).fill(97);
  const s = sign(
    { method: 'PUT', url: 'https://s3.amazonaws.com/examplebucket/chunkObject.txt', headers: { 'x-amz-storage-class': 'REDUCED_REDUNDANCY', 'Content-Encoding': 'aws-chunked', 'x-amz-decoded-content-length': '66560', 'Content-Length': '66824' }, body },
    S3,
    { now: D, ...s3scope, payloadHash: 'STREAMING-AWS4-HMAC-SHA256-PAYLOAD' },
  );
  const chain = (prev: string, chunk: Uint8Array) => refSig(S3.secretAccessKey, '20130524', 'us-east-1', 's3', ['AWS4-HMAC-SHA256-PAYLOAD', '20130524T000000Z', '20130524/us-east-1/s3/aws4_request', prev, sha(''), sha(chunk)].join('\n'));
  const c = new ChunkSigner(s.signature, S3.secretAccessKey, '20130524T000000Z', s3scope);
  const s1 = c.next(body.subarray(0, 65_536));
  const s2 = c.next(body.subarray(65_536));
  const s3 = c.next(new Uint8Array(0));
  assert.equal(s1, chain(s.signature, body.subarray(0, 65_536)));
  assert.equal(s2, chain(s1, body.subarray(65_536)));
  assert.equal(s3, chain(s2, new Uint8Array(0)));
  assert.equal(chunkedLength(66_560), 66_824, 'the example Content-Length');
  const framed = encodeChunked(body, s.signature, S3.secretAccessKey, '20130524T000000Z', s3scope);
  assert.equal(framed.length, 66_824);
  assert.deepEqual(decodeChunked(framed, s.signature, S3.secretAccessKey, '20130524T000000Z', s3scope, { decodedLength: 66_560 }), Buffer.from(body));
});

test('signing key derivation follows the documented HMAC chain', () => {
  const secret = randomBytes(30).toString('base64');
  assert.equal(signingKey(secret, '20150830', { region: 'us-east-1', service: 'iam' }).toString('hex'), refKey(secret, '20150830', 'us-east-1', 'iam').toString('hex'));
  assert.notEqual(signingKey(secret, '20150831', { region: 'us-east-1', service: 'iam' }).toString('hex'), refKey(secret, '20150830', 'us-east-1', 'iam').toString('hex'));
});

test('encoding rules: unreserved kept, everything else upper-case percent of UTF-8 bytes', () => {
  assert.equal(awsEncode('a b/c~d_e-f.g'), 'a%20b%2Fc~d_e-f.g');
  assert.equal(awsEncode('é€'), '%C3%A9%E2%82%AC');
  assert.equal(awsEncode('a/b', true), 'a/b');
  assert.equal(canonicalQuery('?b=2&a=1&a=0&c'), 'a=0&a=1&b=2&c=');
  assert.equal(canonicalQuery('?q=a+b%20c&X-Amz-Signature=zz', ['X-Amz-Signature']), 'q=a%20b%20c');
  assert.equal(canonicalPath('/a//b/./c/../d/', 'service'), '/a/b/d/');
  assert.equal(canonicalPath('/a b/%C3%A9', 's3'), '/a%20b/%C3%A9');
  assert.equal(canonicalPath('/a%20b', 'service'), '/a%2520b', 'non-s3 services encode twice');
  assert.equal(canonicalPath('/a//b', 's3'), '/a//b', 's3 does not normalise');
});

test('a signed request verifies, and each tampering is refused with the right code', () => {
  const now = new Date('2013-05-24T00:03:00Z');
  const req = { method: 'PUT', url: 'https://examplebucket.s3.amazonaws.com/a/b.txt?versionId=3&x=1', headers: { 'content-type': 'text/plain' }, body: 'hello' };
  const s = sign(req, S3, { now: D, ...s3scope });
  const ok = verify({ ...req, headers: s.headers }, { now, secretFor: lookup, body: 'hello' });
  assert.equal(ok.accessKeyId, S3.accessKeyId);
  assert.equal(ok.region, 'us-east-1');
  assert.equal(ok.presigned, false);
  const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as SigV4Error).code; } return 'none'; };
  assert.equal(code(() => verify({ ...req, url: req.url.replace('b.txt', 'c.txt'), headers: s.headers }, { now, secretFor: lookup })), 'SignatureDoesNotMatch');
  assert.equal(code(() => verify({ ...req, url: `${req.url}&extra=1`, headers: s.headers }, { now, secretFor: lookup })), 'SignatureDoesNotMatch');
  assert.equal(code(() => verify({ ...req, method: 'DELETE', headers: s.headers }, { now, secretFor: lookup })), 'SignatureDoesNotMatch');
  assert.equal(code(() => verify({ ...req, headers: { ...s.headers, 'content-type': 'text/html' } }, { now, secretFor: lookup })), 'SignatureDoesNotMatch');
  assert.equal(code(() => verify({ ...req, headers: s.headers }, { now, secretFor: lookup, body: 'hellO' })), 'XAmzContentSHA256Mismatch');
  assert.equal(code(() => verify({ ...req, headers: s.headers }, { now, secretFor: () => randomBytes(30).toString('base64') })), 'SignatureDoesNotMatch');
  assert.equal(code(() => verify({ ...req, headers: s.headers }, { now, secretFor: () => undefined })), 'InvalidAccessKeyId');
  assert.equal(code(() => verify({ ...req, headers: {} }, { now, secretFor: lookup })), 'AccessDenied');
});

test('clock skew: 15 minutes either way, in the past or the future', () => {
  const s = sign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, S3, { now: D, ...s3scope });
  const at = (sec: number) => ({ now: new Date(D.getTime() + sec * 1000), secretFor: lookup });
  assert.equal(verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: s.headers }, at(900)).accessKeyId, S3.accessKeyId);
  assert.equal(verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: s.headers }, at(-900)).accessKeyId, S3.accessKeyId);
  assert.throws(() => verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: s.headers }, at(901)), (e: SigV4Error) => e.code === 'RequestTimeTooSkewed' && e.status === 403);
  assert.throws(() => verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: s.headers }, at(-901)), /RequestTimeTooSkewed|more than 900/);
});

test('credential scoping: region and service must be served here, and the date must match', () => {
  const s = sign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, S3, { now: D, region: 'eu-west-1', service: 's3' });
  const req = { method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: s.headers };
  assert.equal(verify(req, { now: D, secretFor: lookup, scopes: [{ region: 'eu-west-1', service: 's3' }] }).region, 'eu-west-1');
  assert.throws(() => verify(req, { now: D, secretFor: lookup, scopes: [{ region: 'us-east-1', service: 's3' }] }), /scope eu-west-1\/s3 is not served/);
  const forged = { ...s.headers, Authorization: s.authorization.replace('/20130524/', '/20130523/') };
  assert.throws(() => verify({ ...req, headers: forged }, { now: D, secretFor: lookup }), /credential date does not match/);
});

test('algorithm confusion and malformed headers are refused', () => {
  const s = sign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, S3, { now: D, ...s3scope });
  const mk = (a: string) => ({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: { ...s.headers, Authorization: a } });
  const o = { now: D, secretFor: lookup };
  assert.throws(() => verify(mk(s.authorization.replace('AWS4-HMAC-SHA256', 'AWS4-ECDSA-P256-SHA256')), o), /only AWS4-HMAC-SHA256/);
  assert.throws(() => verify(mk('AWS4-HMAC-SHA256 Credential=a/b'), o), /Credential, SignedHeaders and Signature|credential must be/);
  assert.throws(() => verify(mk('nonsense'), o), /not in the expected form|only AWS4/);
  assert.throws(() => verify(mk(s.authorization.replace(/SignedHeaders=[^,]*/, 'SignedHeaders=x-amz-date')), o), /host must be a signed header/);
  assert.throws(() => verify(mk(s.authorization.replace(/Signature=.*/, 'Signature=00')), o), /does not match/);
});

test('presigned URLs: expiry, future dating, bad lifetimes and a body-less method are enforced', () => {
  assert.throws(() => presign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, S3, { now: D, expiresSec: 604_801, ...s3scope }), /between 1 and 604800/);
  assert.throws(() => presign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, S3, { now: D, expiresSec: 0, ...s3scope }), /between 1 and 604800/);
  const url = presign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k?response-content-type=text%2Fplain' }, S3, { now: D, expiresSec: 60, ...s3scope });
  const req = { method: 'GET', url, headers: {} };
  assert.equal(verify(req, { now: new Date(D.getTime() + 60_000), secretFor: lookup }).presigned, true);
  assert.throws(() => verify(req, { now: new Date(D.getTime() + 61_000), secretFor: lookup }), (e: SigV4Error) => e.code === 'AccessDenied' && /expired/.test(e.message));
  assert.throws(() => verify(req, { now: new Date(D.getTime() - 901_000), secretFor: lookup }), /future/);
  assert.throws(() => verify({ ...req, method: 'PUT' }, { now: D, secretFor: lookup }), /does not match/);
  assert.throws(() => verify({ ...req, url: url.replace('X-Amz-Expires=60', 'X-Amz-Expires=99999') }, { now: D, secretFor: lookup }), /does not match/);
  assert.throws(() => verify({ ...req, url: url.replace('X-Amz-Expires=60', 'X-Amz-Expires=9999999') }, { now: D, secretFor: lookup }), /between 1 and 604800/);
  assert.throws(() => verify({ ...req, headers: { Authorization: 'x' } }, { now: D, secretFor: lookup }), /header or by query, not both/);
});

test('a session token is sent, signed and reported', () => {
  const creds = { ...S3, sessionToken: 'session-token-value' };
  const s = sign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, creds, { now: D, ...s3scope });
  assert.equal(s.headers['x-amz-security-token'], 'session-token-value');
  assert.match(s.signedHeaders, /x-amz-security-token/);
  const v = verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: s.headers }, { now: D, secretFor: lookup });
  assert.equal(v.sessionToken, 'session-token-value');
});

test('chunked bodies: a changed byte, a reordered chunk, a missing end and trailing data are all refused', () => {
  const seed = 'a'.repeat(64);
  const payload = Buffer.from('x'.repeat(100));
  const framed = encodeChunked(payload, seed, S3.secretAccessKey, '20130524T000000Z', s3scope, 40);
  assert.deepEqual(decodeChunked(framed, seed, S3.secretAccessKey, '20130524T000000Z', s3scope), payload);
  const bad = Buffer.from(framed);
  bad[bad.indexOf('\r\n') + 3] = bad[bad.indexOf('\r\n') + 3]! ^ 1;
  assert.throws(() => decodeChunked(bad, seed, S3.secretAccessKey, '20130524T000000Z', s3scope), /chunk signature does not match/);
  assert.throws(() => decodeChunked(framed.subarray(0, framed.length - 10), seed, S3.secretAccessKey, '20130524T000000Z', s3scope), SigV4Error);
  assert.throws(() => decodeChunked(Buffer.concat([framed, Buffer.from('zz')]), seed, S3.secretAccessKey, '20130524T000000Z', s3scope), /after the final chunk/);
  assert.throws(() => decodeChunked(framed, seed, S3.secretAccessKey, '20130524T000000Z', s3scope, { decodedLength: 99 }), /declared x-amz-decoded-content-length/);
  assert.throws(() => decodeChunked(framed, 'b'.repeat(64), S3.secretAccessKey, '20130524T000000Z', s3scope), /chunk signature/);
  assert.throws(() => decodeChunked(Buffer.from('ffffffff;chunk-signature=' + 'a'.repeat(64) + '\r\n'), seed, S3.secretAccessKey, '20130524T000000Z', s3scope, { maxChunk: 100 }), /too large/);
});

test('an s3 request without a content hash is refused, and a malformed hash too', () => {
  const s = sign({ method: 'GET', url: 'https://b.s3.amazonaws.com/k' }, S3, { now: D, ...s3scope });
  const { 'x-amz-content-sha256': _drop, ...rest } = s.headers;
  assert.throws(() => verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: rest }, { now: D, secretFor: lookup }), /x-amz-content-sha256 is required/);
  assert.throws(() => verify({ method: 'GET', url: 'https://b.s3.amazonaws.com/k', headers: { ...s.headers, 'x-amz-content-sha256': 'nonsense' } }, { now: D, secretFor: lookup }), /must be a SHA-256/);
});

// ---------------------------------------------------------------------------------------------------------------
// Hostile and boundary cases: every check, comparison, bound and canonicalisation step has a test that fails if it
// is removed or shifted by one.
// ---------------------------------------------------------------------------------------------------------------
import { STREAMING_PAYLOAD, UNSIGNED_PAYLOAD, canonicalRequest, stringToSign } from './index.ts';

const fail = (f: () => unknown): SigV4Error => {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof SigV4Error, `expected a SigV4Error, got ${String(e)}`);
    return e;
  }
  assert.fail('expected a SigV4Error, nothing was thrown');
};
const HOSTS3 = 'https://b.s3.amazonaws.com/k';
const AMZ = '20130524T000000Z';
const mkS3 = (extra: Record<string, string> = {}, now = D) => sign({ method: 'GET', url: HOSTS3, headers: extra }, S3, { now, ...s3scope });
const getReq = (headers: Record<string, string>) => ({ method: 'GET', url: HOSTS3, headers });
const base = { now: D, secretFor: lookup };

/** Signs by hand (no sign()), so a test can choose which headers carry the date and which are signed. */
function manual(url: string, headers: Record<string, string>, signed: string[], amzDate: string, scope = { region: 'us-east-1', service: 'service' }, payload = EMPTY_HASH) {
  const req = { method: 'GET', url, headers };
  const cr = canonicalRequest(req, signed, payload, scope.service);
  const sts = stringToSign(amzDate, scope, cr);
  const sig = refSig(GENERAL.secretAccessKey, amzDate.slice(0, 8), scope.region, scope.service, sts);
  const auth = `AWS4-HMAC-SHA256 Credential=${GENERAL.accessKeyId}/${amzDate.slice(0, 8)}/${scope.region}/${scope.service}/aws4_request,SignedHeaders=${signed.join(';')},Signature=${sig}`;
  return { req: { ...req, headers: { ...headers, Authorization: auth } }, auth, sig };
}
const EMPTY_HASH = sha('');

test('constants: the streaming marker and unsigned marker are the documented strings', () => {
  assert.equal(STREAMING_PAYLOAD, 'STREAMING-AWS4-HMAC-SHA256-PAYLOAD');
  assert.equal(UNSIGNED_PAYLOAD, 'UNSIGNED-PAYLOAD');
});

test('awsEncode: slash handling, zero padding, and multi-byte input', () => {
  assert.equal(awsEncode('a b/c', true), 'a%20b/c', 'only the slash is kept, not every character');
  assert.equal(awsEncode('a/b', false), 'a%2Fb');
  assert.equal(awsEncode('\n\t\x01'), '%0A%09%01', 'bytes under 16 are padded to two digits');
  assert.equal(awsEncode('*!()\'"%+'), '%2A%21%28%29%27%22%25%2B');
  assert.equal(awsEncode('\u{1F600}'), '%F0%9F%98%80');
});

test('canonicalPath: invalid escapes are refused with InvalidURI; empty path is "/" for s3', () => {
  for (const svc of ['s3', 'iam']) {
    const e = fail(() => canonicalPath('/ok/%E0%A4%A', svc));
    assert.equal(e.code, 'InvalidURI');
    assert.equal(e.status, 400);
    assert.equal(e.message, 'the path or query is not valid percent-encoding');
  }
  assert.equal(canonicalPath('', 's3'), '/');
  assert.equal(canonicalPath('', 'iam'), '/');
  assert.equal(canonicalPath('/', 's3'), '/');
  assert.equal(canonicalPath('/a/../../b', 'iam'), '/b', '.. cannot climb above the root');
  assert.equal(canonicalPath('/a/b/..', 'iam'), '/a');
  assert.equal(canonicalPath('/a/%2e%2e/b', 'iam'), '/b', 'an encoded .. is normalised too');
  assert.equal(canonicalPath('/a/%2e%2e/b', 's3'), '/a/../b'.replace('..', '..'), 's3 keeps it as given');
});

test('canonicalQuery: bad escapes, leading ? optional, empty parts dropped, "=" edge cases', () => {
  const e = fail(() => canonicalQuery('?a=%zz'));
  assert.equal(e.code, 'InvalidURI');
  assert.equal(e.message, 'the path or query is not valid percent-encoding');
  assert.equal(canonicalQuery('a=1&b=2'), 'a=1&b=2', 'a query given without the ? loses nothing');
  assert.equal(canonicalQuery('?a=1&&b=2&'), 'a=1&b=2', 'empty parts are skipped');
  assert.equal(canonicalQuery('?=v'), '=v', 'an empty name with a value');
  assert.equal(canonicalQuery('?k='), 'k=');
  assert.equal(canonicalQuery('?a=b=c'), 'a=b%3Dc', 'only the first = splits');
  assert.equal(canonicalQuery('?a+b=c+d'), 'a%20b=c%20d', '+ is a space in names and values');
  assert.equal(canonicalQuery(''), '');
  assert.equal(canonicalQuery('?'), '');
});

test('canonicalQuery: sorted by encoded name, then value, byte-wise', () => {
  assert.equal(canonicalQuery('?a=2&a=1'), 'a=1&a=2');
  assert.equal(canonicalQuery('?a=1&a=2'), 'a=1&a=2');
  assert.equal(canonicalQuery('?a=3&a=1&a=2&a=10'), 'a=1&a=10&a=2&a=3');
  assert.equal(canonicalQuery('?b=1&a=1'), 'a=1&b=1');
  assert.equal(canonicalQuery('?a=1&b=1'), 'a=1&b=1');
  assert.equal(canonicalQuery('?b=1&B=1&a=1'), 'B=1&a=1&b=1', 'upper case sorts before lower case');
  assert.equal(canonicalQuery('?ab=1&a=2'), 'a=2&ab=1', 'a prefix sorts before the longer name');
  assert.equal(canonicalQuery('?a=1&a=1'), 'a=1&a=1', 'duplicates are kept');
  assert.equal(canonicalQuery('?z=1&y=2&x=3&w=4&v=5&u=6'), 'u=6&v=5&w=4&x=3&y=2&z=1');
});

test('canonicalQuery and canonicalRequest drop only the names they are told to', () => {
  assert.equal(canonicalQuery('?X-Amz-Signature=1&Stryker%20was%20here=2'), 'Stryker%20was%20here=2&X-Amz-Signature=1');
  assert.equal(canonicalQuery('?X-Amz-Signature=1&b=2', ['X-Amz-Signature']), 'b=2');
  const cr = canonicalRequest({ method: 'get', url: 'https://h.example/?Stryker%20was%20here=2&x=1' }, ['host'], EMPTY_HASH, 'iam');
  assert.equal(cr.split('\n')[2], 'Stryker%20was%20here=2&x=1');
});

test('canonicalRequest: header values are trimmed, inner whitespace collapsed, repeated headers joined', () => {
  const r = canonicalRequest({ method: 'GET', url: 'https://h.example/', headers: { 'X-A': '  one   two\t three  ', 'x-b': 'p', 'X-B': 'q' } }, ['x-a', 'x-b', 'host'], EMPTY_HASH, 'iam');
  assert.equal(r, `GET\n/\n\nhost:h.example\nx-a:one two three\nx-b:p,q\n\nhost;x-a;x-b\n${EMPTY_HASH}`);
});

test('canonicalRequest: a supplied Host header wins over the URL, and the signed list is sorted and lower-cased', () => {
  const r = canonicalRequest({ method: 'GET', url: 'https://h.example/', headers: { Host: 'proxy.internal:8443', 'X-Z': '1', 'X-A': '2' } }, ['X-Z', 'HOST', 'x-a'], EMPTY_HASH, 'iam');
  assert.equal(r, `GET\n/\n\nhost:proxy.internal:8443\nx-a:2\nx-z:1\n\nhost;x-a;x-z\n${EMPTY_HASH}`);
  const sorted = canonicalRequest({ method: 'GET', url: 'https://h.example/', headers: { b: '1', a: '2' } }, ['b', 'host', 'a'], EMPTY_HASH, 'iam');
  assert.equal(sorted.split('\n').at(-2), 'a;b;host');
});

test('canonicalRequest: a signed header that is not in the request is refused by name', () => {
  const e = fail(() => canonicalRequest({ method: 'GET', url: 'https://h.example/' }, ['host', 'x-missing'], EMPTY_HASH, 'iam'));
  assert.equal(e.code, 'AuthorizationHeaderMalformed');
  assert.equal(e.status, 400);
  assert.equal(e.message, 'signed header x-missing is not in the request');
});

test('sign: header names are matched case-insensitively, so nothing is added twice', () => {
  const s = sign({ method: 'GET', url: 'https://h.example/', headers: { Host: 'h.example', 'X-Amz-Date': AMZ } }, GENERAL, { now: D, region: 'us-east-1', service: 'iam' });
  const keys = Object.keys(s.headers).map((k) => k.toLowerCase());
  assert.equal(new Set(keys).size, keys.length, 'no header appears under two spellings');
  assert.equal(s.signedHeaders, 'host;x-amz-date');
  const bare = sign({ method: 'GET', url: 'https://h.example:8443/' }, GENERAL, { now: D, region: 'us-east-1', service: 'iam' });
  assert.equal(bare.headers['host'], 'h.example:8443', 'the Host header is sent, with its port');
  assert.match(s.canonicalRequest, /\nhost:h\.example\nx-amz-date:20130524T000000Z\n\n/);
});

test('sign: a caller-supplied x-amz-content-sha256 is the payload hash; UNSIGNED-PAYLOAD is carried through', () => {
  const s = sign({ method: 'PUT', url: HOSTS3, headers: { 'X-Amz-Content-Sha256': UNSIGNED_PAYLOAD }, body: 'ignored' }, S3, { now: D, ...s3scope });
  assert.equal(s.payloadHash, UNSIGNED_PAYLOAD);
  assert.equal(s.canonicalRequest.split('\n').at(-1), UNSIGNED_PAYLOAD);
  const t = sign({ method: 'PUT', url: HOSTS3, body: 'abc' }, S3, { now: D, ...s3scope });
  assert.equal(t.payloadHash, sha('abc'));
  assert.equal(t.headers['x-amz-content-sha256'], sha('abc'));
  const u = sign({ method: 'PUT', url: 'https://h.example/', body: 'abc' }, GENERAL, { now: D, region: 'us-east-1', service: 'iam' });
  assert.equal('x-amz-content-sha256' in u.headers, false, 'not sent for other services unless asked');
  const v = sign({ method: 'PUT', url: 'https://h.example/', body: 'abc' }, GENERAL, { now: D, region: 'us-east-1', service: 'iam', contentSha256Header: true });
  assert.equal(v.headers['x-amz-content-sha256'], sha('abc'));
});

test('sign: host and x-amz-date are always signed, whatever signHeaders says', () => {
  const s = sign({ method: 'GET', url: 'https://h.example/', headers: { 'content-type': 'a/b', 'x-extra': '1' } }, GENERAL, { now: D, region: 'us-east-1', service: 'iam', signHeaders: ['Content-Type'] });
  assert.equal(s.signedHeaders, 'content-type;host;x-amz-date');
  assert.match(s.authorization, /SignedHeaders=content-type;host;x-amz-date,/);
});

test('presign: lifetime bounds are inclusive, with the right code', () => {
  const mk = (n: number) => presign({ method: 'GET', url: HOSTS3 }, S3, { now: D, expiresSec: n, ...s3scope });
  assert.equal(new URL(mk(1)).searchParams.get('X-Amz-Expires'), '1');
  assert.equal(new URL(mk(604_800)).searchParams.get('X-Amz-Expires'), '604800');
  for (const bad of [0, -1, 604_801, 1.5, NaN]) {
    const e = fail(() => mk(bad));
    assert.equal(e.code, 'AuthorizationQueryParametersError');
    assert.equal(e.status, 400);
  }
  assert.equal(verify({ method: 'GET', url: mk(1), headers: {} }, { now: new Date(D.getTime() + 1000), secretFor: lookup }).presigned, true);
  assert.equal(verify({ method: 'GET', url: mk(604_800), headers: {} }, { now: new Date(D.getTime() + 604_800_000), secretFor: lookup }).presigned, true);
});

test('presign: extra signed headers are listed sorted with ";", signed, and must be sent back unchanged', () => {
  const url = presign({ method: 'GET', url: HOSTS3 }, S3, { now: D, expiresSec: 60, ...s3scope, signHeaders: { 'X-Z-Meta': 'z', 'x-a-meta': 'a' } });
  assert.equal(new URL(url).searchParams.get('X-Amz-SignedHeaders'), 'host;x-a-meta;x-z-meta');
  assert.equal(verify({ method: 'GET', url, headers: { 'x-a-meta': 'a', 'x-z-meta': 'z' } }, base).presigned, true);
  assert.equal(fail(() => verify({ method: 'GET', url, headers: { 'x-a-meta': 'a', 'x-z-meta': 'CHANGED' } }, base)).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => verify({ method: 'GET', url, headers: { 'x-a-meta': 'a' } }, base)).code, 'AuthorizationHeaderMalformed', 'a signed header that was not sent');
});

test('presign: query values with spaces are %20, a session token is signed and reported, other services use the empty payload hash', () => {
  const creds = { ...S3, sessionToken: 'tok-' + randomBytes(9).toString('hex') };
  const url = presign({ method: 'GET', url: `${HOSTS3}?prefix=a b&x=1` }, creds, { now: D, expiresSec: 60, ...s3scope });
  assert.ok(url.includes('prefix=a%20b'), url);
  assert.ok(!url.includes('+'), 'no + survives in the URL');
  assert.equal(new URL(url).searchParams.get('X-Amz-Security-Token'), creds.sessionToken);
  const v = verify({ method: 'GET', url, headers: {} }, base);
  assert.equal(v.sessionToken, creds.sessionToken);
  assert.equal(v.payloadHash, UNSIGNED_PAYLOAD);
  const plain = presign({ method: 'GET', url: HOSTS3 }, S3, { now: D, expiresSec: 60, ...s3scope });
  assert.equal(new URL(plain).searchParams.has('X-Amz-Security-Token'), false);
  assert.equal(verify({ method: 'GET', url: plain, headers: {} }, base).sessionToken, undefined);
  const g = presign({ method: 'GET', url: 'https://api.example.com/items?x=1' }, GENERAL, { now: D, expiresSec: 60, region: 'eu-west-1', service: 'execute-api' });
  const w = verify({ method: 'GET', url: g, headers: {} }, base);
  assert.equal(w.payloadHash, EMPTY_HASH);
  assert.equal(w.service, 'execute-api');
  assert.equal(w.signedHeaders.join(), 'host');
});

test('presigned s3: a conflicting x-amz-content-sha256 header changes the payload hash and breaks the signature', () => {
  const url = presign({ method: 'PUT', url: HOSTS3 }, S3, { now: D, expiresSec: 60, ...s3scope });
  assert.equal(verify({ method: 'PUT', url, headers: { 'x-amz-content-sha256': UNSIGNED_PAYLOAD } }, base).payloadHash, UNSIGNED_PAYLOAD);
  assert.equal(fail(() => verify({ method: 'PUT', url, headers: { 'x-amz-content-sha256': sha('evil') } }, base)).code, 'SignatureDoesNotMatch');
});

test('presigned: a supplied body is not compared with the empty-payload hash', () => {
  const url = presign({ method: 'POST', url: 'https://api.example.com/x' }, GENERAL, { now: D, expiresSec: 60, region: 'us-east-1', service: 'execute-api' });
  assert.equal(verify({ method: 'POST', url, headers: {} }, { ...base, body: 'a body that is not empty' }).presigned, true);
});

test('presigned: each required query parameter is required, the algorithm is pinned, expiry must be plain digits', () => {
  const url = presign({ method: 'GET', url: HOSTS3 }, S3, { now: D, expiresSec: 60, ...s3scope });
  const without = (name: string) => { const u = new URL(url); u.searchParams.delete(name); return u.toString(); };
  for (const n of ['X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders']) {
    const e = fail(() => verify({ method: 'GET', url: without(n), headers: {} }, base));
    assert.equal(e.code, 'AuthorizationQueryParametersError', n);
    assert.equal(e.status, 400);
    assert.equal(e.message, 'X-Amz-Credential, X-Amz-Date, X-Amz-Expires and X-Amz-SignedHeaders are all required', n);
  }
  const setp = (n: string, v: string) => { const u = new URL(url); u.searchParams.set(n, v); return u.toString(); };
  const a = fail(() => verify({ method: 'GET', url: setp('X-Amz-Algorithm', 'AWS4-ECDSA-P256-SHA256'), headers: {} }, base));
  assert.equal(a.code, 'AuthorizationQueryParametersError');
  assert.equal(a.message, 'only AWS4-HMAC-SHA256 is accepted');
  assert.equal(fail(() => verify({ method: 'GET', url: without('X-Amz-Algorithm'), headers: {} }, base)).message, 'only AWS4-HMAC-SHA256 is accepted');
  for (const bad of ['0', '604801', '60x', 'x60', '-5', '1e3', '+60', '6 0']) {
    const e = fail(() => verify({ method: 'GET', url: setp('X-Amz-Expires', bad), headers: {} }, base));
    assert.equal(e.code, 'AuthorizationQueryParametersError', bad);
    assert.equal(e.message, 'X-Amz-Expires must be between 1 and 604800 seconds', bad);
  }
});

test('presigned: dating. Exactly 15 minutes ahead is accepted, one millisecond more is RequestTimeTooSkewed; a custom skew applies', () => {
  const url = presign({ method: 'GET', url: HOSTS3 }, S3, { now: D, expiresSec: 3600, ...s3scope });
  const req = { method: 'GET', url, headers: {} };
  assert.equal(verify(req, { ...base, now: new Date(D.getTime() - 900_000) }).presigned, true);
  const e = fail(() => verify(req, { ...base, now: new Date(D.getTime() - 900_001) }));
  assert.equal(e.code, 'RequestTimeTooSkewed');
  assert.equal(e.status, 403);
  assert.equal(fail(() => verify(req, { ...base, now: new Date(D.getTime() - 61_000), maxSkewSec: 60 })).code, 'RequestTimeTooSkewed');
  assert.equal(verify(req, { ...base, now: new Date(D.getTime() - 60_000), maxSkewSec: 60 }).presigned, true);
  const old = fail(() => verify(req, { ...base, now: new Date(D.getTime() + 3_600_001) }));
  assert.equal(old.code, 'AccessDenied');
  assert.equal(old.status, 403);
  assert.equal(verify(req, { ...base, now: new Date(D.getTime() + 3_600_000) }).presigned, true, 'valid up to and including the last second');
});

test('header-signed: error codes, statuses and messages for an unsigned request, missing date and unsigned date', () => {
  const none = fail(() => verify(getReq({}), base));
  assert.deepEqual([none.code, none.status, none.message], ['AccessDenied', 403, 'the request is not signed']);
  const s = mkS3();
  const noDate = Object.fromEntries(Object.entries(s.headers).filter(([k]) => k !== 'x-amz-date'));
  const e = fail(() => verify(getReq(noDate), base));
  assert.deepEqual([e.code, e.status, e.message], ['AccessDenied', 403, 'the request has no date']);
  const sansX = s.authorization.replace('host;x-amz-content-sha256;x-amz-date', 'host;x-amz-content-sha256');
  const u = fail(() => verify(getReq({ ...s.headers, Authorization: sansX }), base));
  assert.deepEqual([u.code, u.status, u.message], ['AccessDenied', 403, 'the date header must be signed']);
});

test('header-signed: the Date header can carry the time when x-amz-date is absent, but only if it is signed', () => {
  const date = 'Fri, 24 May 2013 00:00:00 GMT';
  const m = manual('https://svc.example.com/', { Host: 'svc.example.com', Date: date }, ['date', 'host'], AMZ);
  assert.equal(verify(m.req, base).accessKeyId, GENERAL.accessKeyId);
  const noSign = manual('https://svc.example.com/', { Host: 'svc.example.com', Date: date }, ['host'], AMZ);
  assert.equal(fail(() => verify(noSign.req, base)).message, 'the date header must be signed');
  const both = manual('https://svc.example.com/', { Host: 'svc.example.com', Date: date, 'x-amz-date': AMZ }, ['date', 'host'], AMZ);
  assert.equal(fail(() => verify(both.req, base)).message, 'the date header must be signed', 'when x-amz-date is present it is the one that must be signed');
  const onlyX = manual('https://svc.example.com/', { Host: 'svc.example.com', 'x-amz-date': AMZ }, ['host', 'x-amz-date'], AMZ);
  assert.equal(verify(onlyX.req, base).accessKeyId, GENERAL.accessKeyId);
});

test('header-signed: an unparseable Date header is a SigV4Error, not a crash', () => {
  const m = manual('https://svc.example.com/', { Host: 'svc.example.com', Date: 'not a date at all' }, ['date', 'host'], AMZ);
  const e = fail(() => verify(m.req, base));
  assert.deepEqual([e.code, e.status, e.message], ['AccessDenied', 403, 'the request has no date']);
});

test('header-signed: an x-amz-date that is not YYYYMMDDTHHMMSSZ is refused, wherever the junk is', () => {
  const s = mkS3();
  for (const bad of ['X' + AMZ, AMZ + 'X', '2013-05-24T00:00:00Z', '20130524T0000Z', ' ', '20130524T000000z']) {
    const e = fail(() => verify(getReq({ ...s.headers, 'x-amz-date': bad }), base));
    assert.equal(e.code, bad.trim() === '' ? 'AccessDenied' : 'AuthorizationHeaderMalformed', JSON.stringify(bad));
    if (bad.trim() !== '') assert.equal(e.message, 'the date must be in the form YYYYMMDDTHHMMSSZ');
  }
  const impossible = fail(() => verify(getReq({ ...s.headers, 'x-amz-date': '20131399T256199Z' }), base));
  assert.equal(impossible.code, 'AuthorizationHeaderMalformed', 'month 13, hour 25 and the rest do not roll over into a real time');
});

test('header-signed: minutes and seconds count toward the skew (the clock is read, not truncated)', () => {
  const at = new Date('2013-05-24T10:17:42Z');
  const s = mkS3({}, at);
  assert.equal(verify(getReq(s.headers), { ...base, now: at }).amzDate, '20130524T101742Z');
  assert.equal(verify(getReq(s.headers), { ...base, now: new Date(at.getTime() + 900_000) }).presigned, false);
  const late = fail(() => verify(getReq(s.headers), { ...base, now: new Date(at.getTime() + 900_001) }));
  assert.equal(late.message, "the request time is more than 900 seconds from the server's");
  assert.equal(fail(() => verify(getReq(s.headers), { ...base, now: new Date(at.getTime() - 900_001) })).code, 'RequestTimeTooSkewed');
  const tight = fail(() => verify(getReq(s.headers), { ...base, now: new Date(at.getTime() + 61_000), maxSkewSec: 60 }));
  assert.equal(tight.message, "the request time is more than 60 seconds from the server's");
});

test('header-signed: Authorization header parsing is strict', () => {
  const s = mkS3();
  const parts = (a: string) => verify(getReq({ ...s.headers, Authorization: a }), base);
  const code = (a: string) => fail(() => parts(a));
  const cred = `Credential=${S3.accessKeyId}/20130524/us-east-1/s3/aws4_request`;
  const sh = 'SignedHeaders=host;x-amz-content-sha256;x-amz-date';
  const sg = `Signature=${s.signature}`;
  assert.equal(parts(`AWS4-HMAC-SHA256 ${cred}, ${sh}, ${sg}`).accessKeyId, S3.accessKeyId, 'the spaces AWS puts after the commas are fine');
  assert.equal(parts(`AWS4-HMAC-SHA256 ${cred},${sh},${sg}`).accessKeyId, S3.accessKeyId);
  assert.equal(parts(`AWS4-HMAC-SHA256 ${cred},${sh},Signature = ${s.signature}`).accessKeyId, S3.accessKeyId, 'blanks around = are ignored');
  for (const bad of [`AWS4-HMAC-SHA256 ${sh},${sg}`, `AWS4-HMAC-SHA256 ${cred},${sg}`, `AWS4-HMAC-SHA256 ${cred},${sh}`]) {
    const e = code(bad);
    assert.deepEqual([e.code, e.status, e.message], ['AuthorizationHeaderMalformed', 400, 'Credential, SignedHeaders and Signature are all required']);
  }
  const junk = code(`AWS4-HMAC-SHA256 ${cred},${sh},${sg},stray`);
  assert.deepEqual([junk.code, junk.status, junk.message], ['AuthorizationHeaderMalformed', 400, 'the Authorization header is not in the expected form']);
  assert.equal(code(`AWS4-HMAC-SHA256 ${cred},${sh},${sg},=x`).code, 'AuthorizationHeaderMalformed', 'a part with no name');
  assert.equal(code(`AWS4-HMAC-SHA256 ${cred},${sh},${sg}, =x`).code, 'AuthorizationHeaderMalformed', 'a part whose name is only blanks');
  assert.equal(code(`AWS4-HMAC-SHA256 ${cred},${sh},${sg},Signature=${'0'.repeat(64)}`).code, 'AuthorizationHeaderMalformed', 'a repeated Signature is not "last one wins"');
  assert.equal(code(`AWS4-HMAC-SHA256 ${cred},${sh},${sg},Credential=${S3.accessKeyId}/20130524/us-east-1/s3/aws4_request`).code, 'AuthorizationHeaderMalformed');
  const shape = code('AWS4-HMAC-SHA256');
  assert.deepEqual([shape.code, shape.status, shape.message], ['AuthorizationHeaderMalformed', 400, 'the Authorization header is not in the expected form']);
  const alg = code(`AWS4-HMAC-SHA512 ${cred},${sh},${sg}`);
  assert.deepEqual([alg.code, alg.status, alg.message], ['AuthorizationHeaderMalformed', 400, 'only AWS4-HMAC-SHA256 is accepted']);
  assert.equal(code(`aws4-hmac-sha256 ${cred},${sh},${sg}`).message, 'only AWS4-HMAC-SHA256 is accepted', 'the algorithm name is case-sensitive');
});

test('header-signed: the credential must be KEY/YYYYMMDD/region/service/aws4_request, exactly', () => {
  const s = mkS3();
  const withCred = (c: string) => fail(() => verify(getReq({ ...s.headers, Authorization: s.authorization.replace(/Credential=[^,]*/, `Credential=${c}`) }), base));
  const k = S3.accessKeyId;
  for (const bad of [`${k}/20130524/us-east-1/s3`, `${k}/20130524/us-east-1/s3/aws4_request/extra`, `${k}/20130524/us-east-1/s3/aws4_requesT`, `/20130524/us-east-1/s3/aws4_request`, `${k}/2013052/us-east-1/s3/aws4_request`, `${k}/201305245/us-east-1/s3/aws4_request`, `${k}/x20130524/us-east-1/s3/aws4_request`, `${k}/20130524x/us-east-1/s3/aws4_request`, `${k}/20130524//s3/aws4_request`, `${k}/20130524/us-east-1//aws4_request`, `${k}/2013052a/us-east-1/s3/aws4_request`]) {
    const e = withCred(bad);
    assert.deepEqual([e.code, e.status, e.message], ['AuthorizationHeaderMalformed', 400, 'the credential must be KEY/YYYYMMDD/region/service/aws4_request'], bad);
  }
});

test('header-signed: day mismatch and host-not-signed carry their codes; a scope list needs both parts to match one entry', () => {
  const s = mkS3();
  const day = fail(() => verify(getReq({ ...s.headers, Authorization: s.authorization.replace('/20130524/', '/20130523/') }), base));
  assert.deepEqual([day.code, day.status], ['AuthorizationHeaderMalformed', 400]);
  const nohost = fail(() => verify(getReq({ ...s.headers, Authorization: s.authorization.replace('SignedHeaders=host;', 'SignedHeaders=') }), base));
  assert.deepEqual([nohost.code, nohost.status, nohost.message], ['AccessDenied', 403, 'host must be a signed header']);
  assert.equal(verify(getReq({ ...s.headers, Authorization: s.authorization.replace('SignedHeaders=host;', 'SignedHeaders=HOST;') }), base).accessKeyId, S3.accessKeyId, 'signed header names are case-folded before the host check');
  const r = getReq(s.headers);
  const ok = { ...base, scopes: [{ region: 'eu-west-1', service: 's3' }, { region: 'us-east-1', service: 's3' }] };
  assert.equal(verify(r, ok).region, 'us-east-1', 'one matching entry among several is enough');
  for (const scopes of [[{ region: 'us-east-1', service: 'iam' }], [{ region: 'eu-west-1', service: 's3' }], [{ region: 'eu-west-1', service: 's3' }, { region: 'us-east-1', service: 'iam' }], []]) {
    const e = fail(() => verify(r, { ...base, scopes }));
    assert.deepEqual([e.code, e.status, e.message], ['AuthorizationHeaderMalformed', 400, 'the credential scope us-east-1/s3 is not served here']);
  }
  const unk = fail(() => verify(r, { ...base, secretFor: () => undefined }));
  assert.deepEqual([unk.code, unk.status, unk.message], ['InvalidAccessKeyId', 403, 'the access key is not known']);
});

test('header-signed: the region and service in the scope are bound into the signature', () => {
  const s = sign({ method: 'GET', url: HOSTS3 }, S3, { now: D, region: 'eu-west-1', service: 's3' });
  const swap = s.authorization.replace('/eu-west-1/', '/us-east-1/');
  assert.equal(fail(() => verify(getReq({ ...s.headers, Authorization: swap }), base)).code, 'SignatureDoesNotMatch');
  const svc = s.authorization.replace('/s3/aws4_request', '/iam/aws4_request');
  assert.notEqual(fail(() => verify(getReq({ ...s.headers, Authorization: svc }), base)).code, undefined);
  const upper = s.authorization.replace(/Signature=([0-9a-f]+)/, (_m, g: string) => `Signature=${g.toUpperCase()}`);
  assert.equal(verify(getReq({ ...s.headers, Authorization: upper }), { ...base }).region, 'eu-west-1', 'hex case does not matter');
  const short = s.authorization.replace(/Signature=([0-9a-f]+)/, (_m, g: string) => `Signature=${g.slice(0, 63)}`);
  assert.equal(fail(() => verify(getReq({ ...s.headers, Authorization: short }), base)).code, 'SignatureDoesNotMatch');
});

test('header-signed, other services: the body is hashed when x-amz-content-sha256 is absent', () => {
  const req = { method: 'POST', url: 'https://svc.example.com/x?a=1', body: 'payload-' + randomBytes(4).toString('hex') };
  const s = sign(req, GENERAL, { now: D, region: 'us-east-1', service: 'service' });
  assert.equal('x-amz-content-sha256' in s.headers, false);
  const ok = verify({ ...req, headers: s.headers }, { ...base, body: req.body });
  assert.equal(ok.payloadHash, sha(req.body));
  assert.equal(ok.streaming, false);
  assert.equal(fail(() => verify({ ...req, headers: s.headers }, { ...base, body: req.body + '!' })).code, 'SignatureDoesNotMatch', 'a different body gives a different payload hash');
  assert.equal(fail(() => verify({ ...req, headers: s.headers }, base)).code, 'SignatureDoesNotMatch', 'no body given is an empty body');
  const empty = sign({ method: 'GET', url: 'https://svc.example.com/x' }, GENERAL, { now: D, region: 'us-east-1', service: 'service' });
  const e = verify({ method: 'GET', url: 'https://svc.example.com/x', headers: empty.headers }, base);
  assert.equal(e.payloadHash, EMPTY_HASH);
});

test('header-signed, s3: x-amz-content-sha256 is required (InvalidRequest) and checked against the body (XAmzContentSHA256Mismatch)', () => {
  const s = mkS3();
  const { 'x-amz-content-sha256': _d, ...rest } = s.headers;
  const miss = fail(() => verify(getReq(rest), base));
  assert.deepEqual([miss.code, miss.status, miss.message], ['InvalidRequest', 400, 'x-amz-content-sha256 is required']);
  const body = 'hello';
  const p = sign({ method: 'PUT', url: HOSTS3, body }, S3, { now: D, ...s3scope });
  const bad = fail(() => verify({ method: 'PUT', url: HOSTS3, headers: p.headers }, { ...base, body: 'jello' }));
  assert.deepEqual([bad.code, bad.status, bad.message], ['XAmzContentSHA256Mismatch', 400, 'the body does not match x-amz-content-sha256']);
  assert.equal(verify({ method: 'PUT', url: HOSTS3, headers: p.headers }, { ...base, body }).payloadHash, sha(body));
  assert.equal(verify({ method: 'PUT', url: HOSTS3, headers: p.headers }, base).payloadHash, sha(body), 'no body to compare: the declared hash stands');
  assert.equal(verify({ method: 'PUT', url: HOSTS3, headers: p.headers }, { ...base, body: new TextEncoder().encode(body) }).payloadHash, sha(body), 'bytes work as well as text');
});

test('header-signed, s3: UNSIGNED-PAYLOAD and the streaming marker are accepted; other non-hash values are InvalidArgument', () => {
  const us = sign({ method: 'PUT', url: HOSTS3, headers: { 'x-amz-content-sha256': UNSIGNED_PAYLOAD } }, S3, { now: D, ...s3scope });
  const v = verify({ method: 'PUT', url: HOSTS3, headers: us.headers }, { ...base, body: 'any body at all' });
  assert.equal(v.payloadHash, UNSIGNED_PAYLOAD);
  assert.equal(v.streaming, false);
  const st = sign({ method: 'PUT', url: HOSTS3, headers: { 'x-amz-content-sha256': STREAMING_PAYLOAD } }, S3, { now: D, ...s3scope });
  const w = verify({ method: 'PUT', url: HOSTS3, headers: st.headers }, { ...base, body: 'framed bytes' });
  assert.equal(w.streaming, true);
  assert.equal(w.payloadHash, STREAMING_PAYLOAD);
  assert.equal(w.signature, st.signature, 'the seed signature is returned for decodeChunked');
  const hex = sha('x');
  for (const bad of ['nonsense', 'g' + hex, hex + 'g', hex.slice(1), hex.toUpperCase(), '', 'unsigned-payload', STREAMING_PAYLOAD + 'X']) {
    const e = fail(() => verify({ method: 'PUT', url: HOSTS3, headers: { ...us.headers, 'x-amz-content-sha256': bad } }, { ...base, body: 'x' }));
    assert.deepEqual([e.code, e.status], ['InvalidArgument', 400], JSON.stringify(bad));
    assert.equal(e.message, 'x-amz-content-sha256 must be a SHA-256 hex digest, UNSIGNED-PAYLOAD or the streaming marker');
  }
});

test('header-signed: the signed query is part of the signature even when it is named like a presign parameter', () => {
  const url = `${HOSTS3}?X-Amz-Expires=1&a=1`;
  const s = sign({ method: 'GET', url }, S3, { now: D, ...s3scope });
  assert.equal(verify({ method: 'GET', url, headers: s.headers }, base).presigned, false);
  assert.equal(fail(() => verify({ method: 'GET', url: `${HOSTS3}?a=1`, headers: s.headers }, base)).code, 'SignatureDoesNotMatch');
  const odd = `${HOSTS3}?Stryker%20was%20here=1`;
  const o = sign({ method: 'GET', url: odd }, S3, { now: D, ...s3scope });
  assert.equal(verify({ method: 'GET', url: odd, headers: o.headers }, base).presigned, false);
  assert.equal(fail(() => verify({ method: 'GET', url: HOSTS3, headers: o.headers }, base)).code, 'SignatureDoesNotMatch');
});

test('a request cannot be signed both ways, and a presigned URL does not fall back to header auth', () => {
  const url = presign({ method: 'GET', url: HOSTS3 }, S3, { now: D, expiresSec: 60, ...s3scope });
  const e = fail(() => verify({ method: 'GET', url, headers: { Authorization: 'AWS4-HMAC-SHA256 x' } }, base));
  assert.deepEqual([e.code, e.status], ['InvalidArgument', 400]);
});

test('a tampered presigned URL fails on every signed element', () => {
  const url = presign({ method: 'GET', url: `${HOSTS3}?a=1` }, S3, { now: D, expiresSec: 600, ...s3scope });
  const ok = (u: string) => verify({ method: 'GET', url: u, headers: {} }, base);
  assert.equal(ok(url).presigned, true);
  assert.equal(fail(() => ok(url.replace('a=1', 'a=2'))).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => ok(url.replace('/k?', '/other?'))).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => ok(url.replace('b.s3.', 'c.s3.'))).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => ok(url.replace('X-Amz-Date=20130524T000000Z', 'X-Amz-Date=20130524T000001Z'))).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => ok(url.replace('%2Fus-east-1%2F', '%2Feu-west-1%2F'))).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => ok(url.replace('20130524%2F', '20130523%2F'))).code, 'AuthorizationHeaderMalformed', 'credential day must equal the date');
  assert.equal(fail(() => ok(url.replace(/X-Amz-Signature=[0-9a-f]{4}/, 'X-Amz-Signature=0000'))).code, 'SignatureDoesNotMatch');
});

test('chunked: framing of an empty and an exact-multiple payload, and the length formula', () => {
  const seed = 'c'.repeat(64);
  const empty = encodeChunked(new Uint8Array(0), seed, S3.secretAccessKey, AMZ, s3scope);
  assert.equal(empty.toString('latin1').split('\r\n').length, 3, 'one final chunk only');
  assert.match(empty.toString('latin1'), /^0;chunk-signature=[0-9a-f]{64}\r\n\r\n$/);
  assert.equal(empty.length, chunkedLength(0));
  assert.equal(decodeChunked(empty, seed, S3.secretAccessKey, AMZ, s3scope).length, 0);
  const eighty = Buffer.alloc(80, 7);
  const f = encodeChunked(eighty, seed, S3.secretAccessKey, AMZ, s3scope, 40);
  assert.equal(f.toString('latin1').match(/chunk-signature/g)!.length, 3, 'two data chunks and the end');
  assert.equal(f.length, chunkedLength(80, 40));
  assert.deepEqual(decodeChunked(f, seed, S3.secretAccessKey, AMZ, s3scope), eighty);
  assert.equal(chunkedLength(100, 40), encodeChunked(Buffer.alloc(100), seed, S3.secretAccessKey, AMZ, s3scope, 40).length);
  assert.equal(chunkedLength(65_536 * 3 + 1), encodeChunked(Buffer.alloc(65_536 * 3 + 1), seed, S3.secretAccessKey, AMZ, s3scope).length);
  assert.equal(chunkedLength(0), '0;chunk-signature='.length + 64 + 4);
});

test('chunked: the chain depends on the seed, the date, the scope and the key', () => {
  const seed = 'd'.repeat(64);
  const payload = Buffer.from('hello world hello world');
  const good = encodeChunked(payload, seed, S3.secretAccessKey, AMZ, s3scope, 10);
  const dec = (b: Buffer, o: { seed?: string; secret?: string; date?: string; scope?: typeof s3scope } = {}) => decodeChunked(b, o.seed ?? seed, o.secret ?? S3.secretAccessKey, o.date ?? AMZ, o.scope ?? s3scope);
  assert.deepEqual(dec(good), payload);
  assert.equal(fail(() => dec(good, { seed: 'e'.repeat(64) })).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => dec(good, { secret: randomBytes(24).toString('base64') })).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => dec(good, { date: '20130524T000001Z' })).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => dec(good, { scope: { region: 'eu-west-1', service: 's3' } })).code, 'SignatureDoesNotMatch');
  assert.equal(fail(() => dec(good, { date: '20130525T000000Z' })).code, 'SignatureDoesNotMatch', 'a different day derives a different key');
  const e = fail(() => dec(good, { seed: 'e'.repeat(64) }));
  assert.equal(e.status, 403);
  assert.equal(e.message, 'a chunk signature does not match');
});

test('chunked: reordering, duplicating or dropping chunks breaks the chain', () => {
  const seed = 'f'.repeat(64);
  const framed = encodeChunked(Buffer.from('aaaaabbbbbccccc'), seed, S3.secretAccessKey, AMZ, s3scope, 5).toString('latin1');
  const lines = framed.split('\r\n');
  const chunk = (i: number) => `${lines[2 * i]}\r\n${lines[2 * i + 1]}\r\n`;
  const fin = `${lines[6]}\r\n\r\n`;
  const dec = (s: string) => decodeChunked(Buffer.from(s, 'latin1'), seed, S3.secretAccessKey, AMZ, s3scope);
  assert.equal(dec(chunk(0) + chunk(1) + chunk(2) + fin).toString(), 'aaaaabbbbbccccc');
  assert.equal(fail(() => dec(chunk(1) + chunk(0) + chunk(2) + fin)).code, 'SignatureDoesNotMatch', 'reordered');
  assert.equal(fail(() => dec(chunk(0) + chunk(0) + chunk(1) + chunk(2) + fin)).code, 'SignatureDoesNotMatch', 'replayed');
  assert.equal(fail(() => dec(chunk(0) + chunk(2) + fin)).code, 'SignatureDoesNotMatch', 'dropped from the middle');
  assert.equal(fail(() => dec(chunk(0) + chunk(1) + chunk(2))).code, 'IncompleteBody', 'no final chunk');
});

test('chunked: header framing is checked (missing, over-long, malformed, junk around it)', () => {
  const seed = 'a'.repeat(64);
  const sig = '0'.repeat(64);
  const dec = (s: string | Buffer, o: { maxChunk?: number } = {}) => decodeChunked(Buffer.from(s as string, 'latin1'), seed, S3.secretAccessKey, AMZ, s3scope, o);
  const none = fail(() => dec('no line ending here'));
  assert.deepEqual([none.code, none.status, none.message], ['IncompleteBody', 400, 'a chunk header is missing or too long']);
  assert.equal(fail(() => dec('')).code, 'IncompleteBody');
  const crlfFirst = fail(() => dec(`\r\n5;chunk-signature=${sig}\r\n`));
  assert.deepEqual([crlfFirst.code, crlfFirst.status, crlfFirst.message], ['InvalidRequest', 400, 'a chunk header is malformed']);
  const long = fail(() => dec('a'.repeat(300) + '\r\n'));
  assert.deepEqual([long.code, long.message], ['IncompleteBody', 'a chunk header is missing or too long']);
  assert.equal(fail(() => dec('a'.repeat(200) + '\r\n')).code, 'InvalidRequest', 'a 200 character line is within the length bound but is not a header');
  assert.equal(fail(() => dec('a'.repeat(201) + '\r\n')).code, 'IncompleteBody', 'one more is over the bound');
  for (const bad of [`zz5;chunk-signature=${sig}`, `5;chunk-signature=${sig}zz`, `5;chunk-signature=${sig.slice(1)}`, `5;chunk-signature=${sig.toUpperCase().replace(/0/g, 'A')}`, `5;chunk-signature=${sig}0`, `g;chunk-signature=${sig}`, `;chunk-signature=${sig}`, `123456789;chunk-signature=${sig}`, `5 ;chunk-signature=${sig}`, `5;chunk-signature=${sig};x=1`, `-5;chunk-signature=${sig}`]) {
    const e = fail(() => dec(`${bad}\r\nabcde\r\n`));
    assert.deepEqual([e.code, e.status, e.message], ['InvalidRequest', 400, 'a chunk header is malformed'], bad);
  }
});

test('chunked: chunk size limits (default 16 MiB, custom, and "exactly at the limit")', () => {
  const seed = 'a'.repeat(64);
  const sig = '0'.repeat(64);
  const big = fail(() => decodeChunked(Buffer.from(`1000001;chunk-signature=${sig}\r\n`), seed, S3.secretAccessKey, AMZ, s3scope));
  assert.deepEqual([big.code, big.status, big.message], ['EntityTooLarge', 400, 'a chunk is too large']);
  const atLimit = fail(() => decodeChunked(Buffer.from(`1000000;chunk-signature=${sig}\r\n`), seed, S3.secretAccessKey, AMZ, s3scope));
  assert.equal(atLimit.code, 'IncompleteBody', 'a chunk of exactly 16 MiB is allowed by the limit (this body just stops early)');
  const payload = Buffer.alloc(40, 1);
  const framed = encodeChunked(payload, seed, S3.secretAccessKey, AMZ, s3scope, 40);
  assert.deepEqual(decodeChunked(framed, seed, S3.secretAccessKey, AMZ, s3scope, { maxChunk: 40 }), payload);
  assert.equal(fail(() => decodeChunked(framed, seed, S3.secretAccessKey, AMZ, s3scope, { maxChunk: 39 })).code, 'EntityTooLarge');
});

test('chunked: truncated bodies and chunk terminators', () => {
  const seed = 'a'.repeat(64);
  const framed = encodeChunked(Buffer.from('abcdefghij'), seed, S3.secretAccessKey, AMZ, s3scope, 10);
  const dec = (b: Buffer) => decodeChunked(b, seed, S3.secretAccessKey, AMZ, s3scope);
  const hdrEnd = framed.indexOf('\r\n') + 2;
  const short = fail(() => dec(framed.subarray(0, hdrEnd + 4)));
  assert.deepEqual([short.code, short.status, short.message], ['IncompleteBody', 400, 'the body ends inside a chunk']);
  const noCrlf = fail(() => dec(framed.subarray(0, hdrEnd + 10)));
  assert.deepEqual([noCrlf.code, noCrlf.message], ['IncompleteBody', 'the body ends inside a chunk'], 'data present but no room for the CRLF after it');
  const oneByte = fail(() => dec(framed.subarray(0, hdrEnd + 11)));
  assert.equal(oneByte.code, 'IncompleteBody', 'one byte of the two-byte terminator');
  const lie = Buffer.from(framed.toString('latin1').replace(/^a;/, '64;'), 'latin1');
  assert.equal(fail(() => dec(lie)).message, 'the body ends inside a chunk', 'a size that runs past the end of the body');
  for (const [name, term] of [['both wrong', 'XX'], ['first wrong', 'X\n'], ['second wrong', '\rX'], ['swapped', '\n\r'], ['LF only', '\n ']] as const) {
    const b = Buffer.from(framed);
    b.write(term, hdrEnd + 10, 'latin1');
    const e = fail(() => dec(b));
    assert.deepEqual([e.code, e.status, e.message], ['InvalidRequest', 400, 'a chunk is not followed by CRLF'], name);
  }
});

test('chunked: data after the final chunk and a wrong declared length are refused with their codes', () => {
  const seed = 'a'.repeat(64);
  const framed = encodeChunked(Buffer.from('abc'), seed, S3.secretAccessKey, AMZ, s3scope);
  const after = fail(() => decodeChunked(Buffer.concat([framed, Buffer.from('x')]), seed, S3.secretAccessKey, AMZ, s3scope));
  assert.deepEqual([after.code, after.status, after.message], ['InvalidRequest', 400, 'there is data after the final chunk']);
  const len = fail(() => decodeChunked(framed, seed, S3.secretAccessKey, AMZ, s3scope, { decodedLength: 4 }));
  assert.deepEqual([len.code, len.status, len.message], ['IncompleteBody', 400, 'the body is not the declared x-amz-decoded-content-length']);
  assert.equal(decodeChunked(framed, seed, S3.secretAccessKey, AMZ, s3scope, { decodedLength: 3 }).toString(), 'abc');
  assert.equal(decodeChunked(encodeChunked(Buffer.alloc(0), seed, S3.secretAccessKey, AMZ, s3scope), seed, S3.secretAccessKey, AMZ, s3scope, { decodedLength: 0 }).length, 0, 'a declared length of 0 is still checked');
});

test('chunked end to end: the seed signature from verify() opens the body that sign() prepared', () => {
  const payload = Buffer.from('z'.repeat(150));
  const s = sign({ method: 'PUT', url: HOSTS3, headers: { 'content-encoding': 'aws-chunked', 'x-amz-decoded-content-length': '150' } }, S3, { now: D, ...s3scope, payloadHash: STREAMING_PAYLOAD });
  const body = encodeChunked(payload, s.signature, S3.secretAccessKey, s.amzDate, s3scope, 64);
  const v = verify({ method: 'PUT', url: HOSTS3, headers: s.headers }, { ...base, body });
  assert.equal(v.streaming, true);
  assert.deepEqual(decodeChunked(body, v.signature, S3.secretAccessKey, v.amzDate, { region: v.region, service: v.service }, { decodedLength: 150 }), payload);
});
