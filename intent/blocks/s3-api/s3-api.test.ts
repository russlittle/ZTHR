import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { memoryObjects, readAll } from '../objects/index.ts';
import { encodeChunked, presign, sign } from '../sigv4/index.ts';
import { S3, S3Error, validBucketName, validKey } from './index.ts';
import type { S3Options, S3Response } from './index.ts';

const NOW = new Date('2026-03-01T12:00:00Z');
const ALICE = { accessKeyId: 'ALICEKEY', secretAccessKey: randomBytes(30).toString('base64') };
const BOB = { accessKeyId: 'BOBKEY', secretAccessKey: randomBytes(30).toString('base64') };
const secrets: Record<string, string> = { ALICEKEY: ALICE.secretAccessKey, BOBKEY: BOB.secretAccessKey };
const SCOPE = { region: 'us-east-1', service: 's3' };
const md5 = (b: string | Uint8Array) => createHash('md5').update(b).digest('hex');

function mk(o: Partial<S3Options> = {}) {
  const objects = memoryObjects();
  let n = 0;
  const s3 = new S3({ objects, secretFor: (id) => secrets[id], now: () => NOW, newId: () => `upload-${++n}`, minPartBytes: 5, ...o });
  return { s3, objects };
}

interface CallOpts { query?: string; headers?: Record<string, string>; body?: string | Uint8Array; creds?: typeof ALICE; signAs?: Date }
async function call(s3: S3, method: string, path: string, o: CallOpts = {}): Promise<S3Response> {
  const url = `https://s3.test${path}${o.query ? `?${o.query}` : ''}`;
  const s = sign({ method, url, headers: o.headers ?? {}, ...(o.body !== undefined ? { body: o.body } : {}) }, o.creds ?? ALICE, { now: o.signAs ?? NOW, ...SCOPE });
  return s3.handle({ method, url, headers: s.headers, body: typeof o.body === 'string' ? Buffer.from(o.body) : o.body });
}
const text = async (r: S3Response) => (r.stream ? (await readAll(r.stream)).toString('utf8') : (r.body?.toString('utf8') ?? ''));
const all = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]!);
const code = (xml: string) => all(xml, 'Code')[0];
const enc = (key: string) => key.split('/').map(encodeURIComponent).join('/');

async function setup(o: Partial<S3Options> = {}) {
  const t = mk(o);
  assert.equal((await call(t.s3, 'PUT', '/photos')).status, 200);
  return t;
}
const put = (s3: S3, key: string, body: string | Uint8Array, headers: Record<string, string> = {}, bucket = 'photos') => call(s3, 'PUT', `/${bucket}/${enc(key)}`, { body, headers });

test('every request must be signed correctly; each failure has its S3 code and status', async () => {
  const { s3 } = await setup();
  const bare = await s3.handle({ method: 'GET', url: 'https://s3.test/photos', headers: {} });
  assert.deepEqual([bare.status, code(await text(bare))], [403, 'AccessDenied']);
  const unknown = await call(s3, 'GET', '/photos', { creds: { accessKeyId: 'NOPE', secretAccessKey: ALICE.secretAccessKey } });
  assert.deepEqual([unknown.status, code(await text(unknown))], [403, 'InvalidAccessKeyId']);
  const wrong = await call(s3, 'GET', '/photos', { creds: { accessKeyId: 'ALICEKEY', secretAccessKey: BOB.secretAccessKey } });
  assert.deepEqual([wrong.status, code(await text(wrong))], [403, 'SignatureDoesNotMatch']);
  const late = await call(s3, 'GET', '/photos', { signAs: new Date(NOW.getTime() - 20 * 60_000) });
  assert.deepEqual([late.status, code(await text(late))], [403, 'RequestTimeTooSkewed']);
  const url = 'https://s3.test/photos';
  const s = sign({ method: 'GET', url }, ALICE, { now: NOW, region: 'eu-west-1', service: 's3' });
  const region = await s3.handle({ method: 'GET', url, headers: s.headers });
  assert.equal(code(await text(region)), 'AuthorizationHeaderMalformed');
  const tampered = sign({ method: 'GET', url: 'https://s3.test/photos?prefix=a' }, ALICE, { now: NOW, ...SCOPE });
  assert.equal((await s3.handle({ method: 'GET', url: 'https://s3.test/photos?prefix=b', headers: tampered.headers })).status, 403, 'the query is part of what was signed');
  const err = await text(bare);
  assert.match(err, /^<\?xml[^>]*\?>\n<Error><Code>AccessDenied<\/Code><Message>[^<]+<\/Message><Resource>\/photos<\/Resource><RequestId>[0-9a-f]{8}<\/RequestId><\/Error>$/);
  assert.match(bare.headers['x-amz-request-id']!, /^[0-9a-f]{8}$/);
});

test('buckets: names are validated, duplicates told apart by owner, listing shows only your own, delete needs empty', async () => {
  const { s3 } = await setup();
  assert.equal(validBucketName('my-bucket.v2'), true);
  for (const bad of ['ab', 'A-bucket', 'a..b', '-ab', 'ab-', '192.168.0.1', 'xn--abc', 'a_b_c', 'a'.repeat(64), 'ab.-cd', 'name-s3alias'])
    assert.equal(validBucketName(bad), false, bad);
  const badPut = await call(s3, 'PUT', '/Bad_Name');
  assert.deepEqual([badPut.status, code(await text(badPut))], [400, 'InvalidBucketName']);
  const again = await call(s3, 'PUT', '/photos');
  assert.deepEqual([again.status, code(await text(again))], [409, 'BucketAlreadyOwnedByYou']);
  const theirs = await call(s3, 'PUT', '/photos', { creds: BOB });
  assert.deepEqual([theirs.status, code(await text(theirs))], [409, 'BucketAlreadyExists']);
  assert.equal((await call(s3, 'PUT', '/bobs', { creds: BOB })).status, 200);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/')), 'Name'), ['photos']);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/', { creds: BOB })), 'Name'), ['bobs']);
  assert.equal((await call(s3, 'HEAD', '/photos')).status, 200);
  const missing = await call(s3, 'GET', '/nothere');
  assert.deepEqual([missing.status, code(await text(missing))], [404, 'NoSuchBucket']);
  assert.equal((await call(s3, 'HEAD', '/nothere')).body, undefined, 'HEAD errors carry no body');
  await put(s3, 'a.txt', 'x');
  const full = await call(s3, 'DELETE', '/photos');
  assert.deepEqual([full.status, code(await text(full))], [409, 'BucketNotEmpty']);
  await call(s3, 'DELETE', '/photos/a.txt');
  assert.equal((await call(s3, 'DELETE', '/photos')).status, 204);
  const loc = (v: string) => call(s3, 'PUT', '/regional', { body: `<CreateBucketConfiguration><LocationConstraint>${v}</LocationConstraint></CreateBucketConfiguration>` });
  assert.equal((await loc('us-east-1')).status, 200);
  assert.equal(code(await text(await call(s3, 'PUT', '/other-region', { body: '<CreateBucketConfiguration><LocationConstraint>eu-west-1</LocationConstraint></CreateBucketConfiguration>' }))), 'IllegalLocationConstraintException');
  const small = mk({ maxBuckets: 1 });
  await call(small.s3, 'PUT', '/one-bucket');
  assert.equal(code(await text(await call(small.s3, 'PUT', '/two-bucket'))), 'TooManyBuckets');
});

test('put and get: ETag is the MD5, metadata and content headers round-trip, overwrite frees the old bytes', async () => {
  const { s3, objects } = await setup();
  const r = await put(s3, 'dir/a b+c.txt', 'hello world', { 'content-type': 'text/plain', 'x-amz-meta-Author': 'Ana', 'cache-control': 'max-age=60', 'content-disposition': 'attachment' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['etag'], `"${md5('hello world')}"`);
  const g = await call(s3, 'GET', `/photos/${enc('dir/a b+c.txt')}`);
  assert.equal(await text(g), 'hello world');
  assert.deepEqual([g.status, g.headers['content-type'], g.headers['content-length'], g.headers['x-amz-meta-author'], g.headers['cache-control'], g.headers['content-disposition'], g.headers['accept-ranges']], [200, 'text/plain', '11', 'Ana', 'max-age=60', 'attachment', 'bytes']);
  assert.equal(g.headers['last-modified'], NOW.toUTCString());
  const h = await call(s3, 'HEAD', `/photos/${enc('dir/a b+c.txt')}`);
  assert.deepEqual([h.status, h.headers['content-length'], h.stream], [200, '11', undefined]);
  assert.equal(objects.count(), 1);
  await put(s3, 'dir/a b+c.txt', 'second');
  assert.equal(objects.count(), 1, 'the first version\'s bytes are gone');
  assert.equal(await text(await call(s3, 'GET', `/photos/${enc('dir/a b+c.txt')}`)), 'second');
  assert.equal((await put(s3, 'empty', '')).headers['etag'], `"${md5('')}"`);
  const e = await call(s3, 'GET', '/photos/empty');
  assert.deepEqual([e.status, e.headers['content-length'], await text(e)], [200, '0', '']);
  const nokey = await call(s3, 'GET', '/photos/nothing');
  assert.deepEqual([nokey.status, code(await text(nokey))], [404, 'NoSuchKey']);
  const meta = await put(s3, 'm', 'x', { 'x-amz-meta-big': 'x'.repeat(2100) });
  assert.equal(code(await text(meta)), 'MetadataTooLarge');
});

test('digests: a wrong Content-MD5 or content hash is refused and leaves nothing stored', async () => {
  const { s3, objects } = await setup();
  const bad = await put(s3, 'a', 'hello', { 'content-md5': Buffer.from(md5('other'), 'hex').toString('base64') });
  assert.deepEqual([bad.status, code(await text(bad))], [400, 'BadDigest']);
  assert.equal(objects.count(), 0);
  const good = await put(s3, 'a', 'hello', { 'content-md5': Buffer.from(md5('hello'), 'hex').toString('base64') });
  assert.equal(good.status, 200);
  // signed for one body, sent with another: the declared hash is part of the signature, the body is not
  const url = 'https://s3.test/photos/b';
  const s = sign({ method: 'PUT', url, headers: {}, body: 'signed body' }, ALICE, { now: NOW, ...SCOPE });
  const swapped = await s3.handle({ method: 'PUT', url, headers: s.headers, body: Buffer.from('another body') });
  assert.deepEqual([swapped.status, code(await text(swapped))], [400, 'XAmzContentSHA256Mismatch']);
  assert.equal(objects.count(), 1, 'only a');
});

test('ranges: closed, open-ended and suffix; unsatisfiable is 416; nonsense is ignored', async () => {
  const { s3 } = await setup();
  await put(s3, 'r', '0123456789');
  const r = async (range: string) => call(s3, 'GET', '/photos/r', { headers: { range } });
  const a = await r('bytes=2-5');
  assert.deepEqual([a.status, await text(a), a.headers['content-range'], a.headers['content-length']], [206, '2345', 'bytes 2-5/10', '4']);
  const b = await r('bytes=7-');
  assert.deepEqual([b.status, await text(b), b.headers['content-range']], [206, '789', 'bytes 7-9/10']);
  const c = await r('bytes=-3');
  assert.deepEqual([c.status, await text(c)], [206, '789']);
  const d = await r('bytes=0-999');
  assert.deepEqual([d.status, await text(d), d.headers['content-range']], [206, '0123456789', 'bytes 0-9/10']);
  const e = await r('bytes=50-60');
  assert.deepEqual([e.status, code(await text(e))], [416, 'InvalidRange']);
  const f = await r('lines=1-2');
  assert.deepEqual([f.status, await text(f)], [200, '0123456789']);
  const h = await call(s3, 'HEAD', '/photos/r', { headers: { range: 'bytes=0-1' } });
  assert.deepEqual([h.status, h.headers['content-length']], [206, '2']);
});

test('conditional requests follow RFC 9110: If-Match, If-None-Match, If-Modified-Since, If-Unmodified-Since', async () => {
  const { s3 } = await setup();
  const etag = (await put(s3, 'c', 'content')).headers['etag']!;
  const get = (headers: Record<string, string>) => call(s3, 'GET', '/photos/c', { headers });
  assert.equal((await get({ 'if-none-match': etag })).status, 304);
  assert.equal((await get({ 'if-none-match': `W/${etag}` })).status, 304, 'weak comparison for If-None-Match');
  assert.equal((await get({ 'if-none-match': `"other", ${etag}` })).status, 304);
  assert.equal((await get({ 'if-none-match': '"other"' })).status, 200);
  assert.equal((await get({ 'if-none-match': etag })).body, undefined);
  const m = await get({ 'if-match': '"other"' });
  assert.deepEqual([m.status, code(await text(m))], [412, 'PreconditionFailed']);
  assert.equal((await get({ 'if-match': etag })).status, 200);
  assert.equal((await get({ 'if-match': '*' })).status, 200);
  const later = new Date(NOW.getTime() + 3600_000).toUTCString();
  const earlier = new Date(NOW.getTime() - 3600_000).toUTCString();
  assert.equal((await get({ 'if-modified-since': later })).status, 304);
  assert.equal((await get({ 'if-modified-since': earlier })).status, 200);
  assert.equal((await get({ 'if-modified-since': 'not a date' })).status, 200, 'an unparseable date is ignored');
  assert.equal((await get({ 'if-unmodified-since': earlier })).status, 412);
  assert.equal((await get({ 'if-unmodified-since': later })).status, 200);
  assert.equal((await get({ 'if-match': etag, 'if-unmodified-since': earlier })).status, 200, 'If-Match present: If-Unmodified-Since is not evaluated');
  assert.equal((await get({ 'if-none-match': '"other"', 'if-modified-since': later })).status, 200, 'If-None-Match present: If-Modified-Since is not evaluated');
  const create = (key: string) => put(s3, key, 'x', { 'if-none-match': '*' });
  assert.equal((await create('fresh')).status, 200);
  const twice = await create('fresh');
  assert.deepEqual([twice.status, code(await text(twice))], [412, 'PreconditionFailed']);
  assert.equal((await put(s3, 'fresh', 'y', { 'if-match': '"nope"' })).status, 412);
  assert.equal((await put(s3, 'absent', 'y', { 'if-match': '*' })).status, 412, 'If-Match: * needs the object to exist');
  assert.equal(await text(await call(s3, 'GET', '/photos/fresh')), 'x', 'the failed writes changed nothing');
});

test('listing: prefix, delimiter and common prefixes, with the XML escaped', async () => {
  const { s3 } = await setup();
  for (const k of ['a.txt', 'docs/b.txt', 'docs/c.txt', 'docs/sub/d.txt', 'img/e.png', 'a&b<c>.txt']) await put(s3, k, k);
  const l = async (query: string) => text(await call(s3, 'GET', '/photos', { query }));
  const flat = await l('list-type=2');
  assert.deepEqual(all(flat, 'Key'), ['a&amp;b&lt;c&gt;.txt', 'a.txt', 'docs/b.txt', 'docs/c.txt', 'docs/sub/d.txt', 'img/e.png']);
  assert.deepEqual(all(flat, 'KeyCount'), ['6']);
  const top = await l('list-type=2&delimiter=/');
  assert.deepEqual(all(top, 'Key'), ['a&amp;b&lt;c&gt;.txt', 'a.txt']);
  assert.deepEqual(all(top, 'Prefix').filter((p) => p !== ''), ['docs/', 'img/']);
  assert.deepEqual(all(top, 'KeyCount'), ['4'], 'keys and common prefixes both count');
  const docs = await l('list-type=2&delimiter=/&prefix=docs/');
  assert.deepEqual(all(docs, 'Key'), ['docs/b.txt', 'docs/c.txt']);
  assert.deepEqual(all(docs, 'Prefix'), ['docs/', 'docs/sub/']);
  assert.deepEqual(all(await l('list-type=2&prefix=nothing'), 'Key'), []);
  assert.deepEqual(all(await l('list-type=2&start-after=docs/b.txt&prefix=docs/'), 'Key'), ['docs/c.txt', 'docs/sub/d.txt']);
  const url = await l('list-type=2&encoding-type=url&prefix=a%26');
  assert.deepEqual(all(url, 'Key'), ['a%26b%3Cc%3E.txt']);
  assert.equal(all(await l('list-type=2&max-keys=0'), 'IsTruncated')[0], 'false');
  for (const bad of ['max-keys=-1', 'max-keys=abc', 'encoding-type=base64', 'continuation-token=!!!', 'continuation-token='])
    assert.equal(code(await l(`list-type=2&${bad}`)), 'InvalidArgument', bad);
  assert.equal(code(await l('list-type=1')), 'InvalidArgument');
});

test('listing pagination returns every key and prefix exactly once, in UTF-8 byte order', async () => {
  const { s3 } = await setup({ maxMaxKeys: 1000 });
  const keys = ['b', 'a/1', 'a/2', 'a/3', 'c/x/1', 'c/x/2', 'c/y', 'd', 'e/1', '～-bmp', '\u{1f600}-astral', 'zz'];
  for (const k of keys) await put(s3, k, 'x');
  for (const size of [1, 2, 3, 5]) {
    const got: string[] = [];
    let token: string | undefined;
    for (let i = 0; i < 50; i++) {
      const xml = await text(await call(s3, 'GET', '/photos', { query: `list-type=2&delimiter=/&max-keys=${size}${token ? `&continuation-token=${encodeURIComponent(token)}` : ''}` }));
      const page = [...xml.matchAll(/<(?:Key|Prefix)>([^<]+)<\/(?:Key|Prefix)>/g)].map((m) => m[1]!).filter((p) => p !== '');
      got.push(...page);
      assert.ok(page.length <= size);
      token = all(xml, 'NextContinuationToken')[0];
      if (!token) break;
    }
    const expected = [...new Set(keys.map((k) => (k.includes('/') ? k.slice(0, k.indexOf('/') + 1) : k)))].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
    assert.equal(got.length, expected.length, `page size ${size}: nothing twice, nothing missing`);
    assert.deepEqual([...got].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))), expected, `page size ${size}`);
  }
  const order = all(await text(await call(s3, 'GET', '/photos', { query: 'list-type=2&prefix=%EF%BD%9E' })), 'Key');
  assert.deepEqual(order, ['～-bmp']);
  const flat = all(await text(await call(s3, 'GET', '/photos', { query: 'list-type=2' })), 'Key');
  assert.ok(flat.indexOf('～-bmp') < flat.indexOf('\u{1f600}-astral'), 'U+FF5E sorts before U+1F600 by UTF-8 bytes, unlike by UTF-16 units');
  const v1 = await text(await call(s3, 'GET', '/photos', { query: 'max-keys=2&delimiter=/' }));
  assert.deepEqual(all(v1, 'IsTruncated'), ['true']);
  assert.equal(all(v1, 'NextMarker').length, 1);
});

test('keys: Unicode, spaces, plus, percent and dot segments are stored as written; control characters and long keys refused', async () => {
  const { s3 } = await setup();
  const keys = ['café/日本語.txt', 'a b', 'a+b', '100%', '..dots', 'a/./b-not-a-segment'.replace('/./', '/.-/'), '/leading', 'trailing/', 'emoji-\u{1f600}'];
  for (const k of keys) {
    const r = await put(s3, k, `body of ${k}`);
    assert.equal(r.status, 200, k);
  }
  for (const k of keys) assert.equal(await text(await call(s3, 'GET', `/photos/${enc(k)}`)), `body of ${k}`, k);
  assert.equal(all(await text(await call(s3, 'GET', '/photos', { query: 'list-type=2' })), 'Key').length, keys.length);
  assert.equal(validKey('x'.repeat(1024)), true);
  assert.equal(validKey('x'.repeat(1025)), false);
  assert.equal(validKey('é'.repeat(513)), false, 'the limit is in bytes');
  assert.equal(validKey('a\u0000b'), false);
  assert.equal(validKey('\ud800'), false, 'a lone surrogate cannot be sent as UTF-8');
  const ctrl = await call(s3, 'PUT', '/photos/a%0Ab', { body: 'x' });
  assert.deepEqual([ctrl.status, code(await text(ctrl))], [400, 'KeyTooLongError']);
  assert.equal((await call(s3, 'PUT', `/photos/${'x'.repeat(1025)}`, { body: 'x' })).status, 400);
  const badPercent = await s3.handle({ method: 'PUT', url: 'https://s3.test/photos/%ZZ', headers: {} });
  assert.deepEqual([badPercent.status, code(await text(badPercent))], [400, 'InvalidURI'], 'bad percent-encoding');
  for (const path of ['/photos/../escape', '/photos/./x', '/photos/%2e%2e/escape', '/photos/a/%2E/b', '/photos/a\\..\\b', '/photos/..']) {
    const r = await s3.handle({ method: 'PUT', url: `https://s3.test${path}`, headers: sign({ method: 'PUT', url: `https://s3.test${path}`, headers: {}, body: 'x' }, ALICE, { now: NOW, ...SCOPE }).headers, body: Buffer.from('x') });
    assert.deepEqual([r.status, code(await text(r))], [400, 'InvalidURI'], path);
  }
  assert.equal((await call(s3, 'HEAD', '/escape')).status, 404, 'no bucket was made by a dot-segment path');
});

test('delete is idempotent; multi-object delete handles quiet mode, bad keys, limits and hostile XML', async () => {
  const { s3, objects } = await setup();
  assert.equal((await call(s3, 'DELETE', '/photos/never-existed')).status, 204);
  for (const k of ['a', 'b', 'c']) await put(s3, k, k);
  const del = (body: string, headers: Record<string, string> = {}) => call(s3, 'POST', '/photos', { query: 'delete', body, headers });
  const r = await del('<Delete><Object><Key>a</Key></Object><Object><Key>missing</Key></Object><Object><Key>bad&#9;key</Key></Object></Delete>');
  assert.equal(r.status, 200);
  const xml = await text(r);
  assert.deepEqual(all(xml, 'Key'), ['a', 'missing', 'bad\tkey']);
  assert.deepEqual(all(xml, 'Code'), ['InvalidArgument']);
  assert.equal(objects.count(), 2);
  const quiet = await text(await del('<Delete><Quiet>true</Quiet><Object><Key>b</Key></Object></Delete>'));
  assert.deepEqual(all(quiet, 'Deleted'), []);
  assert.equal(objects.count(), 1);
  const keys = Array.from({ length: 1001 }, (_, i) => `<Object><Key>k${i}</Key></Object>`).join('');
  assert.equal(code(await text(await del(`<Delete>${keys}</Delete>`))), 'MalformedXML');
  assert.equal(code(await text(await del('<Delete></Delete>'))), 'MalformedXML');
  assert.equal(code(await text(await del('<Wrong/>'))), 'MalformedXML');
  assert.equal(code(await text(await del('<Delete><Object><Key>a</Key></Object>'))), 'MalformedXML');
  assert.equal(code(await text(await del('<!DOCTYPE d [<!ENTITY x "y">]><Delete><Object><Key>&x;</Key></Object></Delete>'))), 'MalformedXML', 'entities are refused');
  const wrongMd5 = await del('<Delete><Object><Key>c</Key></Object></Delete>', { 'content-md5': Buffer.from(md5('x'), 'hex').toString('base64') });
  assert.equal(code(await text(wrongMd5)), 'BadDigest');
  assert.equal(objects.count(), 1);
});

test('copy: metadata COPY keeps the source\'s, REPLACE takes the request\'s; copying onto itself needs REPLACE; sources are authorised', async () => {
  const { s3, objects } = await setup();
  await put(s3, 'src dir/o.txt', 'original', { 'content-type': 'text/plain', 'x-amz-meta-k': 'v1' });
  const cp = (src: string, dst: string, headers: Record<string, string> = {}) => call(s3, 'PUT', `/photos/${enc(dst)}`, { headers: { 'x-amz-copy-source': `/photos/${enc(src)}`, ...headers } });
  const r = await cp('src dir/o.txt', 'copy.txt');
  assert.equal(r.status, 200);
  assert.deepEqual(all(await text(r), 'ETag'), [`&quot;${md5('original')}&quot;`]);
  const g = await call(s3, 'GET', '/photos/copy.txt');
  assert.deepEqual([await text(g), g.headers['content-type'], g.headers['x-amz-meta-k']], ['original', 'text/plain', 'v1']);
  assert.equal(objects.count(), 2);
  await cp('src dir/o.txt', 'rep.txt', { 'x-amz-metadata-directive': 'REPLACE', 'content-type': 'image/png', 'x-amz-meta-k': 'v2' });
  const h = await call(s3, 'HEAD', '/photos/rep.txt');
  assert.deepEqual([h.headers['content-type'], h.headers['x-amz-meta-k']], ['image/png', 'v2']);
  const self = await cp('copy.txt', 'copy.txt');
  assert.deepEqual([self.status, code(await text(self))], [400, 'InvalidRequest']);
  assert.equal((await cp('copy.txt', 'copy.txt', { 'x-amz-metadata-directive': 'REPLACE', 'x-amz-meta-k': 'v3' })).status, 200);
  assert.equal(code(await text(await cp('nope', 'x'))), 'NoSuchKey');
  assert.equal(code(await text(await cp('copy.txt', 'x', { 'x-amz-metadata-directive': 'MERGE' }))), 'InvalidArgument');
  assert.equal((await call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': 'photos' } })).status, 400);
  await call(s3, 'PUT', '/bobs', { creds: BOB });
  await call(s3, 'PUT', '/bobs/secret', { creds: BOB, body: 'bob only' });
  const steal = await call(s3, 'PUT', '/photos/stolen', { headers: { 'x-amz-copy-source': '/bobs/secret' } });
  assert.deepEqual([steal.status, code(await text(steal))], [403, 'AccessDenied']);
  assert.equal((await call(s3, 'GET', '/photos/stolen')).status, 404);
});

test('multipart: parts upload in any order, the ETag is the MD5 of the part MD5s with -N, and the bytes are joined', async () => {
  const { s3, objects } = await setup();
  const init = await call(s3, 'POST', '/photos/big.bin', { query: 'uploads', headers: { 'content-type': 'application/zip', 'x-amz-meta-k': 'v' } });
  const id = all(await text(init), 'UploadId')[0]!;
  assert.equal(id, 'upload-1');
  const parts = ['AAAAAA', 'BBBBBB', 'CC'];
  const etags: string[] = [];
  for (const n of [3, 1, 2]) {
    const r = await call(s3, 'PUT', '/photos/big.bin', { query: `partNumber=${n}&uploadId=${id}`, body: parts[n - 1]! });
    assert.equal(r.status, 200);
    etags[n - 1] = r.headers['etag']!;
    assert.equal(etags[n - 1], `"${md5(parts[n - 1]!)}"`);
  }
  const listed = await text(await call(s3, 'GET', '/photos/big.bin', { query: `uploadId=${id}` }));
  assert.deepEqual(all(listed, 'PartNumber'), ['1', '2', '3']);
  assert.deepEqual(all(listed, 'Size'), ['6', '6', '2']);
  const pg = await text(await call(s3, 'GET', '/photos/big.bin', { query: `uploadId=${id}&max-parts=1&part-number-marker=1` }));
  assert.deepEqual([all(pg, 'PartNumber'), all(pg, 'NextPartNumberMarker'), all(pg, 'IsTruncated')], [['2'], ['2'], ['true']]);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos', { query: 'uploads' })), 'UploadId'), [id]);
  const body = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
  const done = await call(s3, 'POST', '/photos/big.bin', { query: `uploadId=${id}`, body });
  assert.equal(done.status, 200);
  const expected = createHash('md5').update(Buffer.concat(parts.map((p) => Buffer.from(md5(p), 'hex')))).digest('hex') + '-3';
  assert.deepEqual(all(await text(done), 'ETag'), [`&quot;${expected}&quot;`]);
  const g = await call(s3, 'GET', '/photos/big.bin');
  assert.deepEqual([await text(g), g.headers['etag'], g.headers['content-type'], g.headers['x-amz-meta-k']], ['AAAAAABBBBBBCC', `"${expected}"`, 'application/zip', 'v']);
  assert.equal(objects.count(), 1, 'the parts were removed');
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos', { query: 'uploads' })), 'UploadId'), []);
  assert.equal(code(await text(await call(s3, 'POST', '/photos/big.bin', { query: `uploadId=${id}`, body }))), 'NoSuchUpload', 'completing twice');
});

test('multipart errors: order, ETags, missing and too-small parts, part numbers, wrong key or owner, abort frees the bytes', async () => {
  const { s3, objects } = await setup({ minPartBytes: 5 });
  const start = async (key = 'm.bin', creds = ALICE) => all(await text(await call(s3, 'POST', `/photos/${key}`, { query: 'uploads', creds })), 'UploadId')[0]!;
  const id = await start();
  const up = async (n: number | string, body: string, uid = id) => call(s3, 'PUT', '/photos/m.bin', { query: `partNumber=${n}&uploadId=${uid}`, body });
  const e1 = (await up(1, 'AAAAAA')).headers['etag']!;
  const e2 = (await up(2, 'BBBBBB')).headers['etag']!;
  const e3 = (await up(3, 'C')).headers['etag']!;
  const finish = async (parts: [number | string, string][], uid = id, key = 'm.bin', creds = ALICE) => call(s3, 'POST', `/photos/${key}`, { query: `uploadId=${uid}`, creds, body: `<CompleteMultipartUpload>${parts.map(([n, e]) => `<Part><PartNumber>${n}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>` });
  const c = async (r: Promise<S3Response>) => code(await text(await r));
  assert.equal(await c(finish([[2, e2], [1, e1]])), 'InvalidPartOrder');
  assert.equal(await c(finish([[1, e1], [1, e1]])), 'InvalidPartOrder');
  assert.equal(await c(finish([[1, '"deadbeef"'], [2, e2]])), 'InvalidPart');
  assert.equal(await c(finish([[1, e1], [9, e2]])), 'InvalidPart');
  assert.equal(await c(finish([])), 'MalformedXML');
  assert.equal(await c(finish([['x', e1]])), 'MalformedXML');
  const small = await finish([[3, e3], ]);
  assert.equal(small.status, 200, 'a single small last part is fine');
  const id2 = await start('m.bin');
  await up(1, 'AB', id2);
  await up(2, 'CDEFGH', id2);
  const tooSmall = await finish([[1, `"${md5('AB')}"`], [2, `"${md5('CDEFGH')}"`]], id2);
  assert.deepEqual([tooSmall.status, code(await text(tooSmall))], [400, 'EntityTooSmall']);
  for (const bad of [0, 10_001, 'x', -1, '']) assert.equal(await c(up(bad, 'zzzzzz', id2)), 'InvalidArgument', String(bad));
  assert.equal(await c(call(s3, 'PUT', '/photos/m.bin', { query: 'partNumber=1', body: 'x' })), 'InvalidArgument');
  assert.equal(await c(up(1, 'x', 'no-such-id')), 'NoSuchUpload');
  assert.equal(await c(call(s3, 'PUT', '/photos/other.bin', { query: `partNumber=1&uploadId=${id2}`, body: 'x' })), 'NoSuchUpload', 'an upload belongs to its key');
  await call(s3, 'PUT', '/photos/m.bin', { query: `partNumber=1&uploadId=${id2}`, body: 'x', creds: BOB });
  assert.equal(await c(finish([[1, '"x"']], id2, 'm.bin', BOB)), 'AccessDenied', 'Bob cannot touch Alice\'s bucket');
  const before = objects.count();
  await up(1, 'replacement', id2);
  assert.equal(objects.count(), before, 'a re-uploaded part replaces the old one');
  assert.equal((await call(s3, 'DELETE', '/photos/m.bin', { query: `uploadId=${id2}` })).status, 204);
  assert.equal(objects.count(), 1, 'only the completed object remains');
  assert.equal(await c(up(1, 'x', id2)), 'NoSuchUpload');
  const limited = mk({ maxOpenUploads: 1 });
  await call(limited.s3, 'PUT', '/photos');
  await call(limited.s3, 'POST', '/photos/a', { query: 'uploads' });
  assert.equal((await call(limited.s3, 'POST', '/photos/b', { query: 'uploads' })).status, 503);
  const nodel = await call(s3, 'DELETE', '/photos');
  assert.equal(code(await text(nodel)), 'BucketNotEmpty');
});

test('authorisation: other users are refused, a custom rule is honoured, anonymous access only where allowed', async () => {
  const { s3 } = await setup();
  await put(s3, 'private.txt', 'mine');
  const denied = await call(s3, 'GET', '/photos/private.txt', { creds: BOB });
  assert.deepEqual([denied.status, code(await text(denied))], [403, 'AccessDenied']);
  assert.equal((await call(s3, 'PUT', '/photos/x', { creds: BOB, body: 'x' })).status, 403);
  assert.equal((await call(s3, 'DELETE', '/photos/private.txt', { creds: BOB })).status, 403);
  const calls: string[] = [];
  const t = mk({
    authorize: (who, action, bucket) => {
      calls.push(`${who} ${action} ${bucket ?? '-'}`);
      return who === 'ALICEKEY' || (who === 'BOBKEY' && action === 's3:GetObject') || action === 's3:CreateBucket';
    },
    anonymous: (action, bucket, key) => action === 's3:GetObject' && bucket === 'pub' && key === 'readme.txt',
  });
  await call(t.s3, 'PUT', '/pub');
  await put(t.s3, 'readme.txt', 'hello', {}, 'pub');
  await put(t.s3, 'other.txt', 'hidden', {}, 'pub');
  assert.equal(await text(await call(t.s3, 'GET', '/pub/readme.txt', { creds: BOB })), 'hello');
  assert.equal((await call(t.s3, 'PUT', '/pub/b', { creds: BOB, body: 'x' })).status, 403);
  assert.ok(calls.includes('BOBKEY s3:PutObject pub'));
  const anon = (method: string, path: string) => t.s3.handle({ method, url: `https://s3.test${path}`, headers: {} });
  assert.equal(await text(await anon('GET', '/pub/readme.txt')), 'hello');
  assert.equal((await anon('GET', '/pub/other.txt')).status, 403);
  assert.equal((await anon('PUT', '/pub/readme.txt')).status, 403);
  assert.equal((await anon('PUT', '/newbucket')).status, 403, 'an anonymous caller cannot create buckets');
  assert.equal((await anon('GET', '/')).status, 403);
});

test('presigned URLs work for reads, expire, and refuse a changed path or method', async () => {
  const { s3 } = await setup();
  await put(s3, 'shared.txt', 'for you');
  const url = presign({ method: 'GET', url: 'https://s3.test/photos/shared.txt' }, ALICE, { now: NOW, expiresSec: 300, ...SCOPE });
  const get = (u: string, method = 'GET', now = NOW) => new S3({ objects: memoryObjects(), secretFor: (id) => secrets[id], now: () => now }).handle({ method, url: u, headers: {} });
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature')!.length, 64);
  assert.equal(await text(await s3.handle({ method: 'GET', url, headers: {} })), 'for you');
  const expired = await get(url, 'GET', new Date(NOW.getTime() + 301_000));
  assert.deepEqual([expired.status, code(await text(expired))], [403, 'AccessDenied']);
  assert.equal((await s3.handle({ method: 'GET', url: url.replace('shared.txt', 'other.txt'), headers: {} })).status, 403);
  assert.equal((await s3.handle({ method: 'DELETE', url, headers: {} })).status, 403, 'a GET URL cannot delete');
  const override = presign({ method: 'GET', url: 'https://s3.test/photos/shared.txt?response-content-type=text%2Fhtml&response-content-disposition=attachment%3B%20filename%3D%22a.txt%22' }, ALICE, { now: NOW, expiresSec: 300, ...SCOPE });
  const o = await s3.handle({ method: 'GET', url: override, headers: {} });
  assert.deepEqual([o.headers['content-type'], o.headers['content-disposition']], ['text/html', 'attachment; filename="a.txt"']);
  const inject = presign({ method: 'GET', url: 'https://s3.test/photos/shared.txt?response-content-type=text%2Fhtml%0D%0Aset-cookie%3A%20x%3Dy' }, ALICE, { now: NOW, expiresSec: 300, ...SCOPE });
  const bad = await s3.handle({ method: 'GET', url: inject, headers: {} });
  assert.deepEqual([bad.status, code(await text(bad))], [400, 'InvalidArgument']);
  assert.equal(bad.headers['set-cookie'], undefined);
});

test('signed aws-chunked uploads are verified chunk by chunk and stored decoded', async () => {
  const { s3, objects } = await setup();
  const payload = Buffer.from('chunked payload '.repeat(100));
  const url = 'https://s3.test/photos/streamed.bin';
  const headers = { 'content-encoding': 'aws-chunked', 'x-amz-decoded-content-length': String(payload.length) };
  const s = sign({ method: 'PUT', url, headers, body: payload }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'STREAMING-AWS4-HMAC-SHA256-PAYLOAD' });
  const framed = encodeChunked(payload, s.signature, ALICE.secretAccessKey, s.amzDate, SCOPE, 400);
  const ok = await s3.handle({ method: 'PUT', url, headers: s.headers, body: framed });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['etag'], `"${md5(payload)}"`);
  assert.equal(await text(await call(s3, 'GET', '/photos/streamed.bin')), payload.toString());
  const bad = Buffer.from(framed);
  bad[framed.indexOf('\r\n') + 5] = bad[framed.indexOf('\r\n') + 5]! ^ 1;
  const r = await s3.handle({ method: 'PUT', url: 'https://s3.test/photos/streamed2.bin', headers: sign({ method: 'PUT', url: 'https://s3.test/photos/streamed2.bin', headers, body: payload }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'STREAMING-AWS4-HMAC-SHA256-PAYLOAD' }).headers, body: bad });
  assert.ok(r.status >= 400, 'a chunk with a changed byte is refused');
  assert.equal(objects.count(), 1);
  const lie = await s3.handle({ method: 'PUT', url, headers: { ...s.headers, 'x-amz-decoded-content-length': '5' }, body: framed });
  assert.equal(lie.status, 403, 'the declared length is signed');
});

test('size ceilings: a declared length over the limit, a streamed body over it, and an oversized XML body are refused', async () => {
  const { s3, objects } = await setup({ maxObjectBytes: 10 });
  const big = await put(s3, 'big', '12345678901');
  assert.deepEqual([big.status, code(await text(big))], [400, 'EntityTooLarge']);
  assert.equal(objects.count(), 0);
  const url = 'https://s3.test/photos/streamed';
  const body = (async function* () { yield Buffer.from('123456'); yield Buffer.from('78901'); })();
  const s = sign({ method: 'PUT', url, headers: {} }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'UNSIGNED-PAYLOAD' });
  const r = await s3.handle({ method: 'PUT', url, headers: s.headers, body });
  assert.equal(code(await text(r)), 'EntityTooLarge');
  assert.equal(objects.count(), 0, 'nothing is kept');
  assert.equal((await put(s3, 'ok', '1234567890')).status, 200);
  const huge = await call(s3, 'POST', '/photos', { query: 'delete', body: '<Delete>' + ' '.repeat(2 * 1024 * 1024) + '</Delete>' });
  assert.equal(code(await text(huge)), 'EntityTooLarge');
});

test('subresources this server does not implement are 501, and unknown methods are 405', async () => {
  const { s3 } = await setup();
  await put(s3, 'a', 'x');
  for (const sub of ['acl', 'tagging', 'versioning', 'policy', 'cors', 'lifecycle', 'versionId=abc']) {
    const r = await call(s3, 'GET', '/photos/a', { query: sub });
    assert.deepEqual([r.status, code(await text(r))], [501, 'NotImplemented'], sub);
  }
  assert.equal((await call(s3, 'PATCH', '/photos/a')).status, 405);
  assert.equal((await call(s3, 'POST', '/photos/a')).status, 400);
  assert.equal((await call(s3, 'PUT', '/')).status, 405);
  assert.ok(new S3Error('X', 400, 'm') instanceof Error);
});

// ---------------------------------------------------------------- hostile input: what is echoed, what is probed, what is empty

const wellFormed = (xml: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/.test(xml);

test('error and listing bodies stay valid XML whatever control characters the caller puts in what is echoed back', async () => {
  const { s3 } = await setup();
  await put(s3, 'a', 'x');
  const cases: [string, string, CallOpts][] = [
    ['GET', '/photos', { query: 'prefix=a%01b&delimiter=%02&marker=%03&list-type=2&start-after=%04&continuation-token=' }],
    ['GET', '/photos', { query: 'prefix=%01&delimiter=%02&marker=%03' }],
    ['GET', '/photos/a', { query: 'uploadId=%01bad' }],
    ['PUT', '/photos/b', { headers: { 'x-amz-copy-source': '/photos/%01missing' } }],
    ['PUT', '/photos/b', { headers: { 'x-amz-copy-source': '/no%01bucket/k' } }],
    ['POST', '/photos', { query: 'delete', body: '<Delete><Object><Key>a&#1;b</Key></Object></Delete>' }],
  ];
  for (const [method, path, o] of cases) {
    const r = await call(s3, method, path, o);
    const body = await text(r);
    assert.equal(wellFormed(body), true, `${method} ${path} ${o.query ?? ''}: ${JSON.stringify(body)}`);
  }
  const echoed = await text(await call(s3, 'GET', '/photos', { query: 'prefix=a%01b' }));
  assert.deepEqual(all(echoed, 'Prefix'), ['a�b'], 'the character XML cannot carry is replaced, the rest is echoed');
  const nl = await text(await call(s3, 'GET', '/photos', { query: 'prefix=a%0D%0Ab%09c' }));
  assert.match(nl, /<Prefix>a&#13;\nb\tc<\/Prefix>/, 'a carriage return is written as a reference so a parser does not turn it into a line feed');
  assert.match(await text(await call(s3, 'GET', '/photos', { query: 'prefix=a%0D%0Db%0D' })), /<Prefix>a&#13;&#13;b&#13;<\/Prefix>/, 'every one of them');
});

test('copying from another person’s bucket does not tell you whether the key is there', async () => {
  const { s3 } = await setup();
  await put(s3, 'secret.txt', 'mine');
  await call(s3, 'PUT', '/bobs', { creds: BOB });
  const probe = (key: string) => call(s3, 'PUT', '/bobs/copy', { creds: BOB, headers: { 'x-amz-copy-source': `/photos/${key}` } });
  const there = await probe('secret.txt');
  const gone = await probe('nothing.txt');
  assert.deepEqual([there.status, code(await text(there))], [403, 'AccessDenied']);
  assert.deepEqual([gone.status, code(await text(gone))], [403, 'AccessDenied'], 'the same answer for a key that is not there');
  const own = await call(s3, 'PUT', '/photos/copy', { headers: { 'x-amz-copy-source': '/photos/nothing.txt' } });
  assert.deepEqual([own.status, code(await text(own))], [404, 'NoSuchKey'], 'your own bucket still says what is missing');
});

test('ranges on an empty object are not satisfiable, as on S3, and no Content-Range is ever malformed', async () => {
  const { s3 } = await setup();
  await put(s3, 'empty', '');
  for (const range of ['bytes=0-', 'bytes=0-0', 'bytes=-5', 'bytes=-1']) {
    const r = await call(s3, 'GET', '/photos/empty', { headers: { range } });
    assert.deepEqual([r.status, code(await text(r)), r.headers['content-range']], [416, 'InvalidRange', undefined], range);
    assert.equal((await call(s3, 'HEAD', '/photos/empty', { headers: { range } })).status, 416, `HEAD ${range}`);
  }
  assert.equal((await call(s3, 'GET', '/photos/empty')).status, 200);
});

test('listing parts with max-parts of zero, or a marker that is not a plain number, is answered, not crashed', async () => {
  const { s3 } = await setup();
  const id = all(await text(await call(s3, 'POST', '/photos/big', { query: 'uploads' })), 'UploadId')[0]!;
  await call(s3, 'PUT', '/photos/big', { query: `partNumber=1&uploadId=${id}`, body: 'abcdef' });
  const zero = await call(s3, 'GET', '/photos/big', { query: `uploadId=${id}&max-parts=0` });
  assert.equal(zero.status, 200);
  assert.deepEqual([all(await text(zero), 'IsTruncated'), all(await text(zero), 'MaxParts'), all(await text(zero), 'PartNumber')], [['false'], ['0'], []]);
  for (const marker of ['1e0', '0x1', '-1', '1.5', 'abc'])
    assert.equal((await call(s3, 'GET', '/photos/big', { query: `uploadId=${id}&part-number-marker=${marker}` })).status, 400, marker);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos/big', { query: `uploadId=${id}&part-number-marker=0` })), 'PartNumber'), ['1']);
  assert.equal((await call(s3, 'GET', '/photos/big', { query: `uploadId=${id}&part-number-marker=12` })).status, 200, 'a marker may have several digits');
  assert.equal((await call(s3, 'GET', '/photos/big', { query: `uploadId=${id}&part-number-marker=123456789` })).status, 200);
  assert.equal((await call(s3, 'GET', '/photos/big', { query: `uploadId=${id}&part-number-marker=1234567890` })).status, 400);
});

test('an unsigned request cannot touch an upload that a signed person started', async () => {
  const { s3 } = await setup({ anonymous: () => true });
  const id = all(await text(await call(s3, 'POST', '/photos/big', { query: 'uploads' })), 'UploadId')[0]!;
  const anon = (method: string, query: string, body?: string) => s3.handle({ method, url: `https://s3.test/photos/big?${query}`, headers: {}, ...(body !== undefined ? { body: Buffer.from(body) } : {}) });
  for (const [method, query] of [['PUT', `partNumber=1&uploadId=${id}`], ['GET', `uploadId=${id}`], ['DELETE', `uploadId=${id}`], ['POST', `uploadId=${id}`]] as const) {
    const r = await anon(method, query, method === 'PUT' || method === 'POST' ? 'x' : undefined);
    assert.deepEqual([r.status, code(await text(r))], [404, 'NoSuchUpload'], method);
  }
  const mine = all(await text(await anon('POST', 'uploads')), 'UploadId')[0]!;
  assert.equal((await anon('PUT', `partNumber=1&uploadId=${mine}`, 'x')).status, 200, 'an unsigned caller keeps to its own uploads');
  assert.equal((await call(s3, 'GET', '/photos/big', { query: `uploadId=${mine}` })).status, 404, 'and a signed one cannot take them');
});

// ---------------------------------------------------------------- what is asked of the rules, and what comes back

const UNSUPPORTED_SUBRESOURCES = ['acl', 'tagging', 'versioning', 'versions', 'policy', 'cors', 'lifecycle', 'encryption', 'location', 'website', 'logging', 'notification', 'replication', 'accelerate', 'object-lock', 'retention', 'legal-hold', 'restore', 'select', 'torrent', 'attributes', 'versionId', 'analytics', 'inventory', 'metrics', 'ownershipControls', 'publicAccessBlock', 'requestPayment', 'intelligent-tiering'];

test('every subresource this server leaves out is refused with 501 naming it, on a bucket and on an object', async () => {
  const { s3 } = await setup();
  await put(s3, 'a', 'x');
  for (const sub of UNSUPPORTED_SUBRESOURCES)
    for (const path of ['/photos', '/photos/a']) {
      const r = await call(s3, 'GET', path, { query: sub });
      assert.deepEqual([r.status, code(await text(r)), all(await text(r), 'Message')[0]], [501, 'NotImplemented', `${sub} is not supported`], `${path}?${sub}`);
    }
  assert.equal((await call(s3, 'GET', '/photos', { query: 'list-type=2&prefix=a' })).status, 200, 'ordinary parameters are not mistaken for them');
});

test('response-* parameters override exactly the header they name, and each is limited to printable ASCII', async () => {
  const { s3 } = await setup();
  await put(s3, 'a', 'x', { 'content-type': 'text/plain', 'cache-control': 'no-cache', 'content-language': 'en', 'content-encoding': 'gzip', expires: 'never' });
  const pairs: [string, string][] = [['response-content-type', 'content-type'], ['response-content-disposition', 'content-disposition'], ['response-cache-control', 'cache-control'], ['response-content-language', 'content-language'], ['response-content-encoding', 'content-encoding'], ['response-expires', 'expires']];
  const plain = await call(s3, 'HEAD', '/photos/a');
  assert.deepEqual([plain.headers['content-type'], plain.headers['cache-control'], plain.headers['content-language'], plain.headers['content-encoding'], plain.headers['expires'], plain.headers['content-disposition']], ['text/plain', 'no-cache', 'en', 'gzip', 'never', undefined]);
  for (const [param, header] of pairs) {
    const r = await call(s3, 'HEAD', '/photos/a', { query: `${param}=over%20${header}` });
    assert.equal(r.headers[header], `over ${header}`, param);
    for (const [, other] of pairs) if (other !== header && other !== 'content-disposition') assert.equal(r.headers[other], plain.headers[other], `${param} leaves ${other}`);
    assert.equal(code(await text(await call(s3, 'GET', '/photos/a', { query: `${param}=caf%C3%A9` }))), 'InvalidArgument', `${param} refuses non-ASCII`);
    assert.equal(code(await text(await call(s3, 'GET', '/photos/a', { query: `${param}=a%0Ab` }))), 'InvalidArgument', `${param} refuses a line break`);
    assert.equal((await call(s3, 'GET', '/photos/a', { query: `${param}=${'x'.repeat(1024)}` })).status, 200, `${param} takes 1024 characters`);
    assert.equal((await call(s3, 'GET', '/photos/a', { query: `${param}=${'x'.repeat(1025)}` })).status, 400, `${param} refuses 1025`);
    assert.equal((await call(s3, 'GET', '/photos/a', { query: `${param}=` })).status, 200, `${param} may be empty`);
  }
});

test('each kind of request asks the rule for the action it is, on the bucket and key it names', async () => {
  const seen: string[] = [];
  const { s3 } = await setup({ authorize: (who, action, bucket, key) => (seen.push(`${action} ${bucket ?? '-'} ${key ?? '-'}`), true) });
  seen.length = 0;
  const id = (await text(await call(s3, 'POST', '/photos/k', { query: 'uploads' }))).match(/<UploadId>([^<]+)</)![1]!;
  const matrix: [string, string, string | undefined, string][] = [
    ['GET', '/', undefined, 's3:ListAllMyBuckets - -'],
    ['PUT', '/other-bucket', undefined, 's3:CreateBucket other-bucket -'],
    ['HEAD', '/photos', undefined, 's3:ListBucket photos -'],
    ['GET', '/photos', undefined, 's3:ListBucket photos -'],
    ['GET', '/photos', 'uploads', 's3:ListBucketMultipartUploads photos -'],
    ['POST', '/photos', 'delete', 's3:DeleteObject photos -'],
    ['GET', '/photos/k', undefined, 's3:GetObject photos k'],
    ['HEAD', '/photos/k', undefined, 's3:GetObject photos k'],
    ['PUT', '/photos/k', undefined, 's3:PutObject photos k'],
    ['DELETE', '/photos/k', undefined, 's3:DeleteObject photos k'],
    ['POST', '/photos/k', 'uploads', 's3:PutObject photos k'],
    ['PUT', '/photos/k', `partNumber=1&uploadId=${id}`, 's3:PutObject photos k'],
    ['POST', '/photos/k', `uploadId=${id}`, 's3:PutObject photos k'],
    ['GET', '/photos/k', `uploadId=${id}`, 's3:ListMultipartUploadParts photos k'],
    ['DELETE', '/photos/k', `uploadId=${id}`, 's3:AbortMultipartUpload photos k'],
    ['DELETE', '/other-bucket', undefined, 's3:DeleteBucket other-bucket -'],
  ];
  for (const [method, path, query, expected] of matrix) {
    seen.length = 0;
    await call(s3, method, path, { ...(query !== undefined ? { query } : {}), body: method === 'PUT' || method === 'POST' ? '' : undefined as never });
    assert.equal(seen[0], expected, `${method} ${path}${query ? `?${query}` : ''}`);
  }
});

test('bucket names are checked on every write, and only reads, heads and deletes may name one that could not be created', async () => {
  const { s3 } = await setup();
  for (const method of ['PUT', 'POST'] as const) {
    const r = await call(s3, method, '/Bad_Name', { ...(method === 'POST' ? { query: 'delete' } : {}), body: '' });
    assert.deepEqual([r.status, code(await text(r))], [400, 'InvalidBucketName'], method);
    const o = await call(s3, method, '/Bad_Name/key', { body: '' });
    assert.deepEqual([o.status, code(await text(o))], [400, 'InvalidBucketName'], `${method} on an object`);
  }
  for (const method of ['GET', 'HEAD', 'DELETE']) assert.equal((await call(s3, method, '/Bad_Name')).status, 404, method);
  for (const method of ['GET', 'HEAD', 'DELETE']) assert.equal((await call(s3, method, '/Bad_Name/key')).status, method === 'DELETE' ? 404 : 404, `${method} on an object`);
  for (const bad of ['ab', 'a'.repeat(64), '-ab', 'ab-', 'a..b', 'a.-b', 'a-.b', '1.2.3.4', 'xn--ab', 'sthree-ab', 'ab-s3alias', 'ab--ol-s3', 'A-b', 'a_b', 'a b', '.ab', 'ab.'])
    assert.equal(validBucketName(bad), false, bad);
  for (const good of ['abc', 'a'.repeat(63), 'a-b', 'a.b', '1.2.3', '1.2.3.4.5', '0ab', 'ab0', 'a1-b2.c3', 'xn-ab', 'sthree', 'ab-s3', 'ab-ol-s3', 'sthreeab'])
    assert.equal(validBucketName(good), true, good);
});

test('keys: the empty key and a key of exactly 1024 bytes, the delete character, and what a multi-object delete says about each', async () => {
  const { s3 } = await setup();
  assert.equal(validKey(''), false);
  assert.equal(validKey('a'), true);
  assert.equal(validKey('a\u007fb'), false);
  assert.equal(validKey('a\u001fb'), false);
  assert.equal(validKey('a b'), true);
  assert.equal(validKey('é'.repeat(512)), true);
  assert.equal(validKey('\udc00x'), false, 'a trailing surrogate on its own');
  assert.equal(validKey('x\ud800'), false, 'a leading surrogate on its own');
  assert.equal(validKey('\u{1f600}'), true);
  const body = '<Delete><Object><Key>fine</Key></Object><Object><Key>bad&#x7f;key</Key></Object><Object></Object></Delete>';
  const r = await text(await call(s3, 'POST', '/photos', { query: 'delete', body }));
  assert.deepEqual(all(r, 'Deleted').length, 0);
  assert.match(r, /<Deleted><Key>fine<\/Key><\/Deleted>/);
  assert.equal((r.match(/<Error>/g) ?? []).length, 2);
  assert.match(r, /<Error><Key>bad\x7fkey<\/Key><Code>InvalidArgument<\/Code><Message>the key is not valid<\/Message><\/Error>/);
  assert.match(r, /<Error><Key><\/Key><Code>InvalidArgument<\/Code>/);
});

// ---------------------------------------------------------------- the exact documents S3 clients parse

const DOC = '<?xml version="1.0" encoding="UTF-8"?>\n';
const NSA = ' xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
const WHEN = '2026-03-01T12:00:00.000Z';
const q = (s: string) => `&quot;${s}&quot;`;
const contents = (key: string, body: string) => `<Contents><Key>${key}</Key><LastModified>${WHEN}</LastModified><ETag>${q(md5(body))}</ETag><Size>${body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`;

test('the bucket list and the object lists are exactly the documents S3 clients expect, every field and in order', async () => {
  const { s3 } = await setup();
  await put(s3, 'a b', 'hello');
  await put(s3, 'd/x', 'hello2');
  await put(s3, 'd/y', 'hello3');
  assert.equal(await text(await call(s3, 'GET', '/')), `${DOC}<ListAllMyBucketsResult${NSA}><Owner><ID>ALICEKEY</ID><DisplayName>ALICEKEY</DisplayName></Owner><Buckets><Bucket><Name>photos</Name><CreationDate>${WHEN}</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>`);
  const l = async (query: string) => call(s3, 'GET', '/photos', { query });
  const first = await l('list-type=2&delimiter=/&max-keys=1&start-after=A&encoding-type=url');
  assert.equal(await text(first), `${DOC}<ListBucketResult${NSA}><Name>photos</Name><Prefix></Prefix><KeyCount>1</KeyCount><MaxKeys>1</MaxKeys><Delimiter>/</Delimiter><IsTruncated>true</IsTruncated><NextContinuationToken>${Buffer.from('a b').toString('base64url')}</NextContinuationToken><StartAfter>A</StartAfter><EncodingType>url</EncodingType>${contents('a%20b', 'hello')}</ListBucketResult>`);
  assert.deepEqual([first.headers['content-type'], first.headers['content-length']], ['application/xml', String(first.body!.length)]);
  const token = Buffer.from('a b').toString('base64url');
  assert.equal(await text(await l(`list-type=2&max-keys=1&continuation-token=${token}`)), `${DOC}<ListBucketResult${NSA}><Name>photos</Name><Prefix></Prefix><KeyCount>1</KeyCount><MaxKeys>1</MaxKeys><IsTruncated>true</IsTruncated><ContinuationToken>${token}</ContinuationToken><NextContinuationToken>${Buffer.from('d/x').toString('base64url')}</NextContinuationToken>${contents('d/x', 'hello2')}</ListBucketResult>`);
  assert.equal(await text(await l('list-type=2&prefix=d/&delimiter=/')), `${DOC}<ListBucketResult${NSA}><Name>photos</Name><Prefix>d/</Prefix><KeyCount>2</KeyCount><MaxKeys>1000</MaxKeys><Delimiter>/</Delimiter><IsTruncated>false</IsTruncated>${contents('d/x', 'hello2')}${contents('d/y', 'hello3')}</ListBucketResult>`);
  assert.equal(await text(await l('delimiter=/&max-keys=1&marker=A')), `${DOC}<ListBucketResult${NSA}><Name>photos</Name><Prefix></Prefix><Marker>A</Marker><MaxKeys>1</MaxKeys><Delimiter>/</Delimiter><IsTruncated>true</IsTruncated><NextMarker>a b</NextMarker>${contents('a b', 'hello')}</ListBucketResult>`);
  assert.equal(await text(await l('prefix=d/&max-keys=1&encoding-type=url')), `${DOC}<ListBucketResult${NSA}><Name>photos</Name><Prefix>d/</Prefix><Marker></Marker><MaxKeys>1</MaxKeys><IsTruncated>true</IsTruncated><EncodingType>url</EncodingType>${contents('d/x', 'hello2')}</ListBucketResult>`, 'no NextMarker without a delimiter');
  assert.equal(await text(await l('delimiter=/')), `${DOC}<ListBucketResult${NSA}><Name>photos</Name><Prefix></Prefix><Marker></Marker><MaxKeys>1000</MaxKeys><Delimiter>/</Delimiter><IsTruncated>false</IsTruncated>${contents('a b', 'hello')}<CommonPrefixes><Prefix>d/</Prefix></CommonPrefixes></ListBucketResult>`);
  const capped = await text(await call(s3, 'GET', '/photos', { query: 'max-keys=999999' }));
  assert.deepEqual(all(capped, 'MaxKeys'), ['1000'], 'asking for more than the server allows gets what it allows');
  const small = mk({ maxMaxKeys: 2 });
  await call(small.s3, 'PUT', '/photos');
  assert.deepEqual(all(await text(await call(small.s3, 'GET', '/photos')), 'MaxKeys'), ['2']);
  assert.deepEqual(all(await text(await call(small.s3, 'GET', '/photos', { query: 'max-keys=1' })), 'MaxKeys'), ['1']);
  assert.deepEqual(all(await text(await call(small.s3, 'GET', '/photos', { query: 'max-keys=2' })), 'MaxKeys'), ['2']);
  assert.deepEqual(all(await text(await call(small.s3, 'GET', '/photos', { query: 'max-keys=3' })), 'MaxKeys'), ['2']);
  assert.equal((await call(s3, 'GET', '/photos', { query: 'max-keys=123456789' })).status, 200, 'nine digits are numbers');
  assert.equal(code(await text(await call(s3, 'GET', '/photos', { query: 'max-keys=1234567890' }))), 'InvalidArgument', 'ten are refused');
  assert.equal(code(await text(await call(s3, 'GET', '/photos', { query: 'max-keys=' }))), 'InvalidArgument');
  assert.equal(code(await text(await call(s3, 'GET', '/photos', { query: 'max-keys=1x' }))), 'InvalidArgument');
});

test('a listing resumes after a continuation token or a marker, skips keys inside a prefix it already reported, and honours the delimiter alone', async () => {
  const { s3 } = await setup();
  for (const k of ['a', 'b/1', 'b/2', 'b/3', 'c', 'cc/1']) await put(s3, k, 'x');
  const keys = async (query: string) => [...(await text(await call(s3, 'GET', '/photos', { query }))).split('</IsTruncated>')[1]!.matchAll(/<(Key|Prefix)>([^<]+)</g)].map((m) => m[2]!);
  assert.deepEqual(await keys('delimiter=/&marker=b/'), ['c', 'cc/'], 'a marker that is a prefix skips everything under it');
  assert.deepEqual(await keys('delimiter=/&marker=b/2'), ['c', 'b/', 'cc/'], 'a marker inside a prefix still reports the prefix (objects first, then prefixes), as S3 does');
  assert.deepEqual(await keys('delimiter=/&marker=b'), ['c', 'b/', 'cc/']);
  assert.deepEqual(await keys('delimiter=/&prefix=b/&marker=b/'), ['b/1', 'b/2', 'b/3'], 'the marker equal to the prefix skips nothing');
  assert.deepEqual(await keys('prefix=b/&marker=b/1'), ['b/2', 'b/3']);
  assert.deepEqual(await keys('delimiter=1&prefix=b/'), ['b/2', 'b/3', 'b/1'], 'the group ends after the first delimiter past the prefix');
  assert.deepEqual(await keys('list-type=2&delimiter=/&start-after=b/'), ['c', 'cc/']);
  assert.deepEqual(await keys('list-type=2&delimiter=/&start-after=c'), ['cc/']);
  assert.deepEqual(await keys('list-type=2&start-after=c'), ['cc/1']);
  assert.deepEqual(await keys('list-type=2&delimiter=&prefix=c'), ['c', 'cc/1'], 'an empty delimiter is no delimiter');
  assert.deepEqual(await keys('list-type=2&delimiter=//&prefix=b'), ['b/1', 'b/2', 'b/3'], 'a delimiter that is not there groups nothing');
  assert.deepEqual(await keys('list-type=2&delimiter=c'), ['a', 'b/1', 'b/2', 'b/3', 'c', 'cc/1'].filter((k) => !k.startsWith('c')).concat(['c']), 'the delimiter may be any string, the first one after the prefix ends the group');
});

test('multipart documents are exactly S3’s: initiate, list uploads, list parts with paging, complete, and the copy result', async () => {
  const { s3, objects } = await setup();
  const init = await call(s3, 'POST', '/photos/big', { query: 'uploads' });
  assert.equal(await text(init), `${DOC}<InitiateMultipartUploadResult${NSA}><Bucket>photos</Bucket><Key>big</Key><UploadId>upload-1</UploadId></InitiateMultipartUploadResult>`);
  assert.deepEqual([init.status, init.headers['content-type'], init.headers['content-length']], [200, 'application/xml', String(init.body!.length)]);
  await call(s3, 'POST', '/photos/aaa', { query: 'uploads' });
  await call(s3, 'POST', '/photos/aaa', { query: 'uploads' });
  const part = (n: number, body: string) => call(s3, 'PUT', '/photos/big', { query: `partNumber=${n}&uploadId=upload-1`, body });
  const p2 = await part(2, 'world!');
  assert.deepEqual([p2.status, p2.headers['etag'], p2.headers['content-length']], [200, `"${md5('world!')}"`, '0']);
  await part(1, 'hello ');
  await part(3, 'z');
  const uploads = await call(s3, 'GET', '/photos', { query: 'uploads' });
  assert.equal(await text(uploads), `${DOC}<ListMultipartUploadsResult${NSA}><Bucket>photos</Bucket><Prefix></Prefix><MaxUploads>1000</MaxUploads><IsTruncated>false</IsTruncated><Upload><Key>aaa</Key><UploadId>upload-2</UploadId><Initiated>${WHEN}</Initiated><StorageClass>STANDARD</StorageClass></Upload><Upload><Key>aaa</Key><UploadId>upload-3</UploadId><Initiated>${WHEN}</Initiated><StorageClass>STANDARD</StorageClass></Upload><Upload><Key>big</Key><UploadId>upload-1</UploadId><Initiated>${WHEN}</Initiated><StorageClass>STANDARD</StorageClass></Upload></ListMultipartUploadsResult>`);
  assert.deepEqual([uploads.headers['content-type'], uploads.headers['content-length']], ['application/xml', String(uploads.body!.length)]);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos', { query: 'uploads&prefix=b' })), 'Key'), ['big']);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos', { query: 'uploads&prefix=bx' })), 'Key'), []);
  const partEl = (n: number, body: string) => `<Part><PartNumber>${n}</PartNumber><LastModified>${WHEN}</LastModified><ETag>${q(md5(body))}</ETag><Size>${body.length}</Size></Part>`;
  const first = await call(s3, 'GET', '/photos/big', { query: 'uploadId=upload-1&max-parts=2&part-number-marker=0' });
  assert.equal(await text(first), `${DOC}<ListPartsResult${NSA}><Bucket>photos</Bucket><Key>big</Key><UploadId>upload-1</UploadId><PartNumberMarker>0</PartNumberMarker><NextPartNumberMarker>2</NextPartNumberMarker><MaxParts>2</MaxParts><IsTruncated>true</IsTruncated>${partEl(1, 'hello ')}${partEl(2, 'world!')}</ListPartsResult>`);
  assert.deepEqual([first.headers['content-type'], first.headers['content-length']], ['application/xml', String(first.body!.length)]);
  assert.equal(await text(await call(s3, 'GET', '/photos/big', { query: 'uploadId=upload-1&part-number-marker=2' })), `${DOC}<ListPartsResult${NSA}><Bucket>photos</Bucket><Key>big</Key><UploadId>upload-1</UploadId><PartNumberMarker>2</PartNumberMarker><MaxParts>1000</MaxParts><IsTruncated>false</IsTruncated>${partEl(3, 'z')}</ListPartsResult>`);
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos/big', { query: 'uploadId=upload-1&max-parts=99999' })), 'MaxParts'), ['1000'], 'never more than a thousand to a page');
  assert.deepEqual(all(await text(await call(s3, 'GET', '/photos/big', { query: 'uploadId=upload-1&max-parts=3' })), 'IsTruncated'), ['false'], 'a page that holds the rest is the last');
  assert.equal(code(await text(await call(s3, 'GET', '/photos/big', { query: 'uploadId=upload-1&max-parts=100000' }))), 'InvalidArgument');
  assert.equal(code(await text(await call(s3, 'GET', '/photos/big', { query: 'uploadId=upload-1&max-parts=x' }))), 'InvalidArgument');
  const complete = await call(s3, 'POST', '/photos/big', { query: 'uploadId=upload-1', body: `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${q('x').length ? `"${md5('hello ')}"` : ''}</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"${md5('world!')}"</ETag></Part></CompleteMultipartUpload>` });
  const etag = createHash('md5').update(Buffer.concat([Buffer.from(md5('hello '), 'hex'), Buffer.from(md5('world!'), 'hex')])).digest('hex');
  assert.equal(await text(complete), `${DOC}<CompleteMultipartUploadResult${NSA}><Location>/photos/big</Location><Bucket>photos</Bucket><Key>big</Key><ETag>${q(`${etag}-2`)}</ETag></CompleteMultipartUploadResult>`);
  assert.deepEqual([complete.headers['content-type'], complete.headers['content-length']], ['application/xml', String(complete.body!.length)]);
  const got = await call(s3, 'GET', '/photos/big');
  assert.deepEqual([await text(got), got.headers['etag'], got.headers['content-type']], ['hello world!', `"${etag}-2"`, 'binary/octet-stream']);
  assert.equal(objects.count(), 1, 'only the joined object is left: the parts, part 3 included, are gone');
  const copied = await call(s3, 'PUT', '/photos/c', { headers: { 'x-amz-copy-source': '/photos/big' } });
  assert.equal(await text(copied), `${DOC}<CopyObjectResult${NSA}><LastModified>${WHEN}</LastModified><ETag>${q(`${etag}-2`)}</ETag></CopyObjectResult>`);
  assert.deepEqual([copied.headers['content-type'], copied.headers['content-length']], ['application/xml', String(copied.body!.length)]);
});

// ---------------------------------------------------------------- bodies, headers and metadata

test('a declared length over the ceiling is refused before the body is read, from Content-Length or the decoded length, and says what the ceiling is', async () => {
  const { s3, objects } = await setup({ maxObjectBytes: 10 });
  const send = (headers: Record<string, string>, body: string) => call(s3, 'PUT', '/photos/k', { headers, body });
  const over = await send({ 'content-length': '11' }, 'x');
  assert.deepEqual([over.status, code(await text(over)), all(await text(over), 'MaxSizeAllowed'), all(await text(over), 'Message')], [400, 'EntityTooLarge', ['10'], ['the object is larger than 10 bytes']]);
  assert.equal(code(await text(await send({ 'x-amz-decoded-content-length': '11' }, 'x'))), 'EntityTooLarge', 'the decoded length counts when there is no Content-Length');
  assert.equal((await send({ 'content-length': '10' }, 'x')).status, 200, 'exactly the ceiling is allowed');
  assert.equal((await send({ 'content-length': '10', 'x-amz-decoded-content-length': '999' }, 'x')).status, 200, 'Content-Length wins when both are there');
  assert.equal((await send({ 'content-length': 'many' }, 'x')).status, 200, 'a length that is not a number is not trusted either way');
  assert.equal(code(await text(await send({}, '12345678901'))), 'EntityTooLarge', 'and the bytes themselves are counted');
  assert.equal(objects.count(), 1);
});

test('user metadata and content headers: stored, returned, and limited in size and character set', async () => {
  const { s3 } = await setup();
  const hdrs = { 'cache-control': 'c', 'content-disposition': 'd', 'content-encoding': 'e', 'content-language': 'l', expires: 'x', 'content-type': 't/t', 'x-amz-meta-One': '1', 'x-amz-meta-two': '2', 'x-other': 'no' };
  await put(s3, 'a', 'x', hdrs);
  const r = await call(s3, 'HEAD', '/photos/a');
  assert.deepEqual([r.headers['cache-control'], r.headers['content-disposition'], r.headers['content-encoding'], r.headers['content-language'], r.headers['expires'], r.headers['content-type'], r.headers['x-amz-meta-one'], r.headers['x-amz-meta-two'], r.headers['x-other']], ['c', 'd', 'e', 'l', 'x', 't/t', '1', '2', undefined]);
  assert.equal((await call(s3, 'HEAD', '/photos/a')).headers['x-amz-meta-x-amz-meta-one'], undefined);
  const bare = await put(s3, 'b', 'x');
  assert.equal(bare.status, 200);
  const h = await call(s3, 'HEAD', '/photos/b');
  assert.deepEqual([h.headers['content-type'], h.headers['cache-control'], h.headers['expires']], ['binary/octet-stream', undefined, undefined]);
  assert.equal((await put(s3, 'm1', 'x', { 'x-amz-meta-a': 'v'.repeat(2047) })).status, 200, 'key and value together come to exactly 2048');
  assert.equal(code(await text(await put(s3, 'm2', 'x', { 'x-amz-meta-a': 'v'.repeat(2048) }))), 'MetadataTooLarge');
  assert.equal((await put(s3, 'm3', 'x', { 'x-amz-meta-aa': 'v'.repeat(1000), 'x-amz-meta-bb': 'w'.repeat(1044) })).status, 200, 'sizes add up across entries: 2 + 1000 + 2 + 1044');
  assert.equal(code(await text(await put(s3, 'm4', 'x', { 'x-amz-meta-aa': 'v'.repeat(1000), 'x-amz-meta-bb': 'w'.repeat(1045) }))), 'MetadataTooLarge');
  assert.equal(code(await text(await put(s3, 'm5', 'x', { 'x-amz-meta-a': 'café' }))), 'InvalidArgument', 'metadata is printable ASCII');
  assert.equal(code(await text(await put(s3, 'm6', 'x', { 'x-amz-meta-a': 'a\tb' }))), 'InvalidArgument');
  assert.equal((await put(s3, 'm7', 'x', { 'x-amz-meta-a': '' })).status, 200, 'an empty value is a value');
  assert.equal((await put(s3, 'm8', 'x', { 'x-amz-meta-a': ' ~' })).status, 200, 'space and tilde are the ends of printable ASCII');
  assert.equal(code(await text(await put(s3, 'm9', 'x', { 'x-amz-meta-a': '\u007f' }))), 'InvalidArgument');
  assert.equal(code(await text(await put(s3, 'm10', 'x', { 'x-amz-meta-a': '\u001f' }))), 'InvalidArgument');
  for (const k of ['cache-control', 'content-disposition', 'content-encoding', 'content-language', 'expires']) {
    assert.equal((await put(s3, `h-${k}`, 'x', { [k]: 'v'.repeat(1024) })).status, 200, `${k} takes 1024`);
    const bad = await put(s3, `h-${k}`, 'x', { [k]: 'v'.repeat(1025) });
    assert.deepEqual([bad.status, code(await text(bad))], [400, 'InvalidArgument'], `${k} refuses 1025`);
    assert.equal(code(await text(await put(s3, `h-${k}`, 'x', { [k]: 'café' }))), 'InvalidArgument', `${k} refuses non-ASCII`);
    assert.equal((await put(s3, `h-${k}-e`, 'x', { [k]: '' })).status, 200, `${k} may be empty`);
    assert.equal((await call(s3, 'HEAD', `/photos/h-${k}-e`)).headers[k], '', `${k} empty comes back empty`);
  }
  assert.equal((await put(s3, 'ct', 'x', { 'content-type': 't'.repeat(255) })).status, 200);
  assert.equal(code(await text(await put(s3, 'ct', 'x', { 'content-type': 't'.repeat(256) }))), 'InvalidArgument');
  assert.equal(code(await text(await put(s3, 'ct', 'x', { 'content-type': 'café' }))), 'InvalidArgument');
  assert.equal(code(await text(await put(s3, 'ct', 'x', { 'content-type': '' }))), 'InvalidArgument', 'an empty content type is not one');
  const proto = await put(s3, 'p', 'x', { 'x-amz-meta-__proto__': 'polluted', 'x-amz-meta-constructor': 'c' });
  assert.equal(proto.status, 200);
  assert.deepEqual([({} as Record<string, unknown>)['polluted'], (await call(s3, 'HEAD', '/photos/p')).headers['x-amz-meta-constructor']], [undefined, 'c']);
});

test('conditions on writes: every refusal names the header, and a condition that cannot apply is ignored', async () => {
  const { s3 } = await setup();
  const etag = (await put(s3, 'c', 'content')).headers['etag']!;
  const refused = async (headers: Record<string, string>, key = 'c') => {
    const r = await put(s3, key, 'new', headers);
    return [r.status, code(await text(r)), all(await text(r), 'Condition')[0]];
  };
  assert.deepEqual(await refused({ 'if-match': '"nope"' }), [412, 'PreconditionFailed', 'If-Match']);
  assert.deepEqual(await refused({ 'if-none-match': '*' }), [412, 'PreconditionFailed', 'If-None-Match']);
  assert.deepEqual(await refused({ 'if-none-match': etag }), [412, 'PreconditionFailed', 'If-None-Match']);
  assert.deepEqual(await refused({ 'if-none-match': `"x", ${etag}` }), [412, 'PreconditionFailed', 'If-None-Match']);
  assert.deepEqual(await refused({ 'if-unmodified-since': new Date(NOW.getTime() - 1000).toUTCString() }), [412, 'PreconditionFailed', 'If-Unmodified-Since']);
  assert.equal((await put(s3, 'c', 'new', { 'if-unmodified-since': NOW.toUTCString() })).status, 200, 'modified at that very second is not after it');
  assert.equal((await put(s3, 'c', 'new', { 'if-unmodified-since': 'garbage' })).status, 200, 'an unreadable date is ignored');
  assert.equal((await put(s3, 'fresh', 'new', { 'if-unmodified-since': new Date(NOW.getTime() - 86_400_000).toUTCString() })).status, 200, 'nothing there to be modified');
  assert.equal((await put(s3, 'c', 'new', { 'if-modified-since': new Date(NOW.getTime() + 86_400_000).toUTCString() })).status, 200, 'If-Modified-Since means nothing to a write');
  assert.equal((await put(s3, 'c', 'again', { 'if-none-match': '"other"' })).status, 200);
  assert.equal((await put(s3, 'c', 'again', { 'if-none-match': ' ,, ' })).status, 200, 'an empty list matches nothing');
  assert.equal((await put(s3, 'c', 'again', { 'if-match': '*' })).status, 200);
  assert.equal((await put(s3, 'never', 'x', { 'if-none-match': '"abc"' })).status, 200, 'an absent object matches no tag');
  const e2 = (await call(s3, 'HEAD', '/photos/c')).headers['etag']!;
  assert.equal((await put(s3, 'c', 'third', { 'if-match': `W/${e2}` })).status, 200, 'weak or strong, the tag is compared by its value');
  assert.equal((await put(s3, 'c', 'third', { 'if-match': `"zzz", ${(await call(s3, 'HEAD', '/photos/c')).headers['etag']!}` })).status, 200);
  assert.equal((await put(s3, 'c', 'x', { 'if-match': (await call(s3, 'HEAD', '/photos/c')).headers['etag']!.slice(1, -1) })).status, 200, 'the quotes are optional');
  const before = (await call(s3, 'HEAD', '/photos/c')).headers['etag'];
  const lost = await put(s3, 'c', 'lost', { 'if-match': '"nope"', 'if-unmodified-since': new Date(NOW.getTime() + 86_400_000).toUTCString() });
  assert.equal(lost.status, 412);
  assert.equal((await call(s3, 'HEAD', '/photos/c')).headers['etag'], before);
});

test('conditions on reads: 304 carries the validators and no body, 412 names its header, and equal times count as unmodified', async () => {
  const { s3 } = await setup();
  const etag = (await put(s3, 'c', 'content')).headers['etag']!;
  const get = (headers: Record<string, string>, method = 'GET') => call(s3, method, '/photos/c', { headers });
  const nm = await get({ 'if-none-match': etag });
  assert.deepEqual([nm.status, nm.headers['etag'], nm.headers['last-modified'], nm.body, nm.stream, nm.headers['content-type']], [304, etag, NOW.toUTCString(), undefined, undefined, undefined]);
  assert.equal((await get({ 'if-none-match': etag }, 'HEAD')).status, 304);
  assert.equal((await get({ 'if-none-match': '*' })).status, 304, 'any tag matches an object that exists');
  const ims = await get({ 'if-modified-since': NOW.toUTCString() });
  assert.deepEqual([ims.status, ims.headers['etag'], ims.headers['last-modified']], [304, etag, NOW.toUTCString()], 'modified at exactly that time is not modified since');
  assert.equal((await get({ 'if-modified-since': new Date(NOW.getTime() - 1000).toUTCString() })).status, 200);
  assert.equal((await get({ 'if-unmodified-since': new Date(NOW.getTime() - 1000).toUTCString() })).status, 412);
  const ius = await get({ 'if-unmodified-since': new Date(NOW.getTime() - 1000).toUTCString() });
  assert.deepEqual(all(await text(ius), 'Condition'), ['If-Unmodified-Since']);
  assert.equal((await get({ 'if-unmodified-since': NOW.toUTCString() })).status, 200);
  assert.deepEqual(all(await text(await get({ 'if-match': '"no"' })), 'Condition'), ['If-Match']);
  assert.equal((await get({ 'if-match': '"no"', 'if-none-match': '*' })).status, 412, 'If-Match is evaluated first');
  assert.equal((await get({ 'if-none-match': etag, 'if-modified-since': new Date(NOW.getTime() + 1000).toUTCString() })).status, 304);
  assert.equal((await get({ 'if-modified-since': NOW.toUTCString(), 'if-none-match': '"other"' })).status, 200, 'with If-None-Match present, the date is not consulted');
  assert.equal((await get({ 'if-modified-since': 'x' })).status, 200);
});

// ---------------------------------------------------------------- copy, multipart limits, buckets, ranges, anonymous callers

test('copy: every way a request can be wrong has its own answer, and the copy owns its bytes', async () => {
  const { s3, objects } = await setup();
  await put(s3, 'src.txt', 'original', { 'content-type': 'text/plain', 'cache-control': 'max-age=1', 'x-amz-meta-k': 'v1' });
  const cp = (source: string, dst = 'dst.txt', headers: Record<string, string> = {}) => call(s3, 'PUT', `/photos/${dst}`, { headers: { 'x-amz-copy-source': source, ...headers } });
  const err = async (r: Promise<S3Response>) => { const x = await r; return [x.status, code(await text(x))]; };
  assert.deepEqual(await err(cp('/photos/src%ZZ.txt')), [400, 'InvalidArgument']);
  assert.deepEqual(await err(cp('/photos/src.txt?versionId=3')), [501, 'NotImplemented']);
  assert.deepEqual(await err(cp('photos')), [400, 'InvalidArgument']);
  assert.deepEqual(await err(cp('//src.txt')), [400, 'InvalidArgument'], 'no bucket name');
  assert.deepEqual(await err(cp('/nobucket/src.txt')), [404, 'NoSuchBucket']);
  const miss = await cp('/photos/missing.txt');
  assert.deepEqual([miss.status, code(await text(miss)), all(await text(miss), 'Key')], [404, 'NoSuchKey', ['missing.txt']]);
  assert.deepEqual(await err(cp('/photos/src.txt', 'dst.txt', { 'x-amz-metadata-directive': 'MERGE' })), [400, 'InvalidArgument']);
  assert.equal((await cp('photos/src.txt')).status, 200, 'the leading slash is optional');
  assert.equal((await cp('/photos/src.txt', 'dst2.txt', { 'x-amz-metadata-directive': 'copy' })).status, 200, 'the directive is not case sensitive');
  const kept = await call(s3, 'HEAD', '/photos/dst2.txt');
  assert.deepEqual([kept.headers['content-type'], kept.headers['cache-control'], kept.headers['x-amz-meta-k']], ['text/plain', 'max-age=1', 'v1']);
  const rep = await cp('/photos/src.txt', 'dst3.txt', { 'x-amz-metadata-directive': 'replace', 'content-type': 'image/png' });
  assert.equal(rep.status, 200);
  const replaced = await call(s3, 'HEAD', '/photos/dst3.txt');
  assert.deepEqual([replaced.headers['content-type'], replaced.headers['cache-control'], replaced.headers['x-amz-meta-k']], ['image/png', undefined, undefined], 'REPLACE takes everything from the request');
  assert.equal(code(await text(await cp('/photos/src.txt', 'dst4.txt', { 'x-amz-metadata-directive': 'REPLACE', 'x-amz-meta-k': 'é' }))), 'InvalidArgument', 'and checks it');
  assert.deepEqual(await err(cp('/photos/dst.txt', 'dst.txt')), [400, 'InvalidRequest']);
  assert.equal((await cp('/photos/dst.txt', 'dst.txt', { 'x-amz-metadata-directive': 'REPLACE' })).status, 200, 'onto itself with REPLACE is how metadata is changed');
  assert.deepEqual(await err(cp('/photos/src.txt', 'dst.txt', { 'if-none-match': '*' })), [412, 'PreconditionFailed']);
  assert.equal(code(await text(await cp('/photos/src.txt', 'dst.txt', { 'if-match': '"nope"' }))), 'PreconditionFailed');
  assert.equal(objects.count(), 4, 'the source and three copies, each with bytes of its own');
  await call(s3, 'DELETE', '/photos/src.txt');
  assert.equal(await text(await call(s3, 'GET', '/photos/dst.txt')), 'original');
  const before = objects.count();
  await cp('/photos/dst2.txt', 'dst.txt');
  assert.equal(objects.count(), before, 'a copy over an object frees the bytes it replaced');
  const sameName = await put(s3, 'nested/x', 'n');
  assert.equal(sameName.status, 200);
  assert.equal((await cp('/photos/nested/x', 'copy-of-nested')).status, 200, 'a source key with a slash');
  assert.equal((await cp('/photos/nested%2Fx', 'copy-of-nested2')).status, 200, 'and its encoded form');
});

test('multipart limits: part numbers, listed parts, sizes, the object ceiling, and who may start, finish or see an upload', async () => {
  const { s3, objects } = await setup({ maxParts: 3, minPartBytes: 4, maxObjectBytes: 20 });
  const id = all(await text(await call(s3, 'POST', '/photos/m', { query: 'uploads' })), 'UploadId')[0]!;
  const part = (n: number | string, body: string, extra: Record<string, string> = {}) => call(s3, 'PUT', '/photos/m', { query: `partNumber=${n}&uploadId=${id}`, body, headers: extra });
  for (const [n, ok] of [[0, false], [1, true], [3, true], [4, false], [10_000, false], ['00002', true], ['123456', false], ['1.5', false], ['-1', false], ['', false], ['0x1', false]] as const) {
    const r = await part(n, 'abcd');
    assert.equal(r.status, ok ? 200 : 400, `part ${JSON.stringify(n)}`);
    if (!ok) assert.deepEqual([code(await text(r)), all(await text(r), 'Message')[0]], ['InvalidArgument', 'partNumber must be between 1 and 3']);
  }
  assert.deepEqual([(await part(2, 'x', { 'x-amz-copy-source': '/photos/m' })).status], [501]);
  const finish = (parts: [string, string][], key = 'm', uid = id, headers: Record<string, string> = {}) => call(s3, 'POST', `/photos/${key}`, { query: `uploadId=${uid}`, headers, body: `<CompleteMultipartUpload>${parts.map(([n, e]) => `<Part><PartNumber>${n}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>` });
  const t = (b: string) => `"${md5(b)}"`;
  const e = async (r: Promise<S3Response>) => { const x = await r; return [x.status, code(await text(x))]; };
  assert.deepEqual(await e(finish([['1', t('abcd')], ['2', t('abcd')], ['3', t('abcd')], ['4', t('abcd')]])), [400, 'InvalidRequest'], 'more parts than parts may be numbered');
  assert.deepEqual(await e(finish([['0', t('abcd')]])), [400, 'MalformedXML']);
  assert.deepEqual(await e(finish([['1', t('abcd')], ['01', t('abcd')]])), [400, 'InvalidPartOrder'], 'a number written differently is still the same number');
  assert.deepEqual(await e(finish([['1', t('abcd')], ['0001', t('abcd')]])), [400, 'InvalidPartOrder']);
  assert.deepEqual(await e(finish([['123456', t('abcd')]])), [400, 'MalformedXML']);
  const miss = await finish([['1', '"zz"']]);
  assert.deepEqual([miss.status, code(await text(miss)), all(await text(miss), 'PartNumber')], [400, 'InvalidPart', ['1']]);
  assert.equal((await call(s3, 'DELETE', '/photos/m', { query: `uploadId=${id}` })).status, 204);
  const upload = async (key: string, parts: string[], creds = ALICE) => {
    const uid = all(await text(await call(s3, 'POST', `/photos/${key}`, { query: 'uploads', creds })), 'UploadId')[0]!;
    for (const [i, body] of parts.entries()) await call(s3, 'PUT', `/photos/${key}`, { query: `partNumber=${i + 1}&uploadId=${uid}`, body, creds });
    return uid;
  };
  const all2 = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));
  const done = (uid: string, parts: string[], key = 'm', headers: Record<string, string> = {}) => finish(parts.map((b, i) => [String(i + 1), t(b)] as [string, string]), key, uid, headers);
  const small = await upload('m', ['abc', 'abcd']);
  const tiny = await done(small, ['abc', 'abcd']);
  assert.deepEqual([tiny.status, code(await text(tiny)), all(await text(tiny), 'ProposedSize'), all(await text(tiny), 'MinSizeAllowed'), all(await text(tiny), 'PartNumber')], [400, 'EntityTooSmall', ['3'], ['4'], ['1']]);
  assert.equal((await call(s3, 'GET', '/photos/m', { query: `uploadId=${small}` })).status, 200, 'a refused completion leaves the upload to be fixed');
  assert.equal((await done(await upload('m', ['abcd', 'abc']), ['abcd', 'abc'])).status, 200, 'exactly the minimum, and a short last part');
  assert.equal(await text(await call(s3, 'GET', '/photos/m')), 'abcdabc');
  const heavy = await upload('big', ['12345678', '12345678', '12345678']);
  const over = await done(heavy, ['12345678', '12345678', '12345678'], 'big');
  assert.deepEqual([over.status, code(await text(over)), all(await text(over), 'Message')[0]], [400, 'EntityTooLarge', 'the object would be larger than 20 bytes']);
  assert.equal((await done(await upload('big', ['12345678', '12345678', '1234']), ['12345678', '12345678', '1234'], 'big')).status, 200, 'exactly the ceiling');
  assert.equal((await call(s3, 'HEAD', '/photos/big')).headers['content-length'], '20');
  const weak = await upload('w', ['abcd']);
  assert.equal((await finish([['1', `W/${t('abcd')}`]], 'w', weak)).status, 200, 'a weak tag is read as its value');
  const bare = await upload('w2', ['abcd']);
  assert.equal((await finish([['1', md5('abcd')]], 'w2', bare)).status, 200, 'and quotes are optional');
  const noXml = async (inner: string, key = 'w3') => call(s3, 'POST', `/photos/${key}`, { query: `uploadId=${await upload(key, ['abcd'])}`, body: inner });
  assert.deepEqual(await e(noXml('<CompleteMultipartUpload><Part><ETag>"x"</ETag></Part></CompleteMultipartUpload>')), [400, 'MalformedXML'], 'a part without a number');
  assert.deepEqual(await e(noXml(`<CompleteMultipartUpload><Part><PartNumber>1</PartNumber></Part></CompleteMultipartUpload>`)), [400, 'InvalidPart'], 'a part without a tag');
  assert.deepEqual(await e(noXml('<Complete/>')), [400, 'MalformedXML']);
  assert.deepEqual(await e(noXml('<CompleteMultipartUpload>')), [400, 'MalformedXML']);
  assert.deepEqual(await e(noXml(`<CompleteMultipartUpload><Part><PartNumber> 1 </PartNumber><ETag>${t('abcd')}</ETag></Part></CompleteMultipartUpload>`)), [200, undefined], 'whitespace around a number is not part of it');
  const cond = await upload('m', ['abcd']);
  const blocked = await done(cond, ['abcd'], 'm', { 'if-none-match': '*' });
  assert.deepEqual([blocked.status, code(await text(blocked)), all(await text(blocked), 'Condition')], [412, 'PreconditionFailed', ['If-None-Match']]);
  assert.equal((await done(cond, ['abcd'])).status, 200, 'and the upload is still there to complete');
  const before = objects.count();
  const gone = await upload('g', ['abcd', 'abcd']);
  assert.equal(objects.count(), before + 2);
  assert.equal((await call(s3, 'DELETE', '/photos/g', { query: `uploadId=${gone}` })).status, 204);
  assert.equal(objects.count(), before, 'abort frees every part');
  const nope = await call(s3, 'GET', '/photos/g', { query: `uploadId=${gone}` });
  assert.deepEqual([nope.status, code(await text(nope)), all(await text(nope), 'UploadId')], [404, 'NoSuchUpload', [gone]]);
  assert.deepEqual([(await call(s3, 'DELETE', '/photos/g', { query: `uploadId=${gone}` })).status, (await call(s3, 'PUT', '/photos/g', { query: `partNumber=1&uploadId=${gone}`, body: 'x' })).status, (await call(s3, 'POST', '/photos/g', { query: `uploadId=${gone}`, body: '<CompleteMultipartUpload/>' })).status], [404, 404, 404]);
  assert.equal(code(await text(await call(s3, 'POST', '/photos/bad', { query: 'uploads', headers: { 'x-amz-meta-k': 'é' } }))), 'InvalidArgument', 'metadata is checked when the upload starts');
  assert.equal(code(await text(await call(s3, 'PATCH', '/photos/m', { query: `uploadId=${small}` }))), 'MethodNotAllowed');
});

test('one person’s upload is invisible to another who is allowed in the bucket, and open uploads are limited and counted', async () => {
  const { s3 } = await setup({ authorize: () => true, maxOpenUploads: 2 });
  const mine = all(await text(await call(s3, 'POST', '/photos/k', { query: 'uploads' })), 'UploadId')[0]!;
  for (const [method, query, body] of [['PUT', `partNumber=1&uploadId=${mine}`, 'x'], ['GET', `uploadId=${mine}`, undefined], ['DELETE', `uploadId=${mine}`, undefined], ['POST', `uploadId=${mine}`, '<CompleteMultipartUpload/>']] as const) {
    const r = await call(s3, method, '/photos/k', { query, creds: BOB, ...(body !== undefined ? { body } : {}) });
    assert.deepEqual([r.status, code(await text(r))], [404, 'NoSuchUpload'], method);
  }
  assert.equal((await call(s3, 'PUT', '/photos/k', { query: `partNumber=1&uploadId=${mine}`, body: 'x' })).status, 200, 'its starter still can');
  const second = all(await text(await call(s3, 'POST', '/photos/k2', { query: 'uploads', creds: BOB })), 'UploadId')[0]!;
  const full = await call(s3, 'POST', '/photos/k3', { query: 'uploads' });
  assert.deepEqual([full.status, code(await text(full)), all(await text(full), 'Message')[0]], [503, 'SlowDown', 'too many open multipart uploads']);
  await call(s3, 'DELETE', '/photos/k2', { query: `uploadId=${second}`, creds: BOB });
  assert.equal((await call(s3, 'POST', '/photos/k3', { query: 'uploads' })).status, 200, 'a slot comes back when an upload ends');
});

test('the service and bucket levels: methods, location constraints, request ids, region, and what an operator sees', async () => {
  const { s3, objects } = mk({ region: 'eu-west-1' });
  const at = (method: string, path: string, o: CallOpts = {}) => {
    const url = `https://s3.test${path}${o.query ? `?${o.query}` : ''}`;
    const s = sign({ method, url, headers: o.headers ?? {}, ...(o.body !== undefined ? { body: o.body } : {}) }, ALICE, { now: NOW, region: 'eu-west-1', service: 's3' });
    return s3.handle({ method, url, headers: s.headers, body: typeof o.body === 'string' ? Buffer.from(o.body) : o.body });
  };
  const first = await at('PUT', '/lakes');
  assert.deepEqual([first.status, first.headers['location'], first.headers['content-length'], first.headers['x-amz-request-id'], first.headers['server'], first.body], [200, '/lakes', '0', '00000001', 'zthr-s3', undefined]);
  const head = await at('HEAD', '/lakes');
  assert.deepEqual([head.status, head.headers['x-amz-bucket-region'], head.headers['content-length'], head.headers['x-amz-request-id'], head.body], [200, 'eu-west-1', '0', '00000002', undefined]);
  assert.equal((await at('GET', '/lakes')).headers['x-amz-request-id'], '00000003');
  for (let i = 0; i < 12; i++) await at('GET', '/lakes');
  assert.equal((await at('GET', '/lakes')).headers['x-amz-request-id'], '00000010', 'ids are eight hex digits');
  const cfg = (loc: string) => `<CreateBucketConfiguration><LocationConstraint>${loc}</LocationConstraint></CreateBucketConfiguration>`;
  assert.equal((await at('PUT', '/rivers', { body: cfg('eu-west-1') })).status, 200);
  assert.equal((await at('PUT', '/ponds', { body: cfg('') })).status, 200, 'an empty constraint names no region');
  assert.equal((await at('PUT', '/seas', { body: '<CreateBucketConfiguration/>' })).status, 200);
  const wrong = await at('PUT', '/bays', { body: cfg('us-east-1') });
  assert.deepEqual([wrong.status, code(await text(wrong)), all(await text(wrong), 'Message')[0]], [400, 'IllegalLocationConstraintException', 'this server&apos;s region is eu-west-1']);
  assert.deepEqual([(await at('PUT', '/bays', { body: '<Other/>' })).status, code(await text(await at('PUT', '/bays', { body: '<Other/>' }))), (await at('PUT', '/bays', { body: '<not xml' })).status], [400, 'MalformedXML', 400]);
  assert.equal(code(await text(await at('PUT', '/bays', { body: ' '.repeat(65 * 1024) }))), 'EntityTooLarge');
  assert.equal((await at('PUT', '/bays', { body: ' '.repeat(10) })).status, 400, 'blank is not a document');
  assert.equal((await at('HEAD', '/bays')).status, 404);
  const rows: [string, string, string | undefined, number, string][] = [
    ['HEAD', '/', undefined, 405, 'MethodNotAllowed'],
    ['POST', '/', undefined, 405, 'MethodNotAllowed'],
    ['DELETE', '/', undefined, 405, 'MethodNotAllowed'],
    ['POST', '/lakes', undefined, 405, 'MethodNotAllowed'],
    ['PATCH', '/lakes', undefined, 405, 'MethodNotAllowed'],
    ['OPTIONS', '/lakes', undefined, 405, 'MethodNotAllowed'],
    ['POST', '/lakes/k', undefined, 400, 'InvalidRequest'],
    ['PATCH', '/lakes/k', undefined, 405, 'MethodNotAllowed'],
    ['PUT', '/lakes/k', 'partNumber=1', 400, 'InvalidArgument'],
  ];
  for (const [method, path, query, status, c] of rows) {
    const r = await at(method, path, query ? { query } : {});
    assert.deepEqual([r.status, code(await text(r))], [status, method === 'HEAD' ? undefined : c], `${method} ${path}`);
  }
  await at('PUT', '/lakes/a', { body: 'abc' });
  await at('PUT', '/rivers/b', { body: 'defg' });
  assert.deepEqual(s3.stats(), { buckets: 4, objects: 2, bytes: 7 });
  await at('POST', '/rivers/u', { query: 'uploads' });
  const notEmpty = await at('DELETE', '/rivers');
  assert.equal(code(await text(notEmpty)), 'BucketNotEmpty');
  await at('DELETE', '/rivers/b');
  assert.equal(code(await text(await at('DELETE', '/rivers'))), 'BucketNotEmpty', 'an open upload keeps a bucket too');
  const gone = await at('DELETE', '/ponds');
  assert.deepEqual([gone.status, gone.body], [204, undefined]);
  assert.equal(code(await text(await at('DELETE', '/ponds'))), 'NoSuchBucket');
  assert.equal(objects.count(), 1);
  const lost = await at('GET', '/ponds/k');
  assert.deepEqual([lost.status, all(await text(lost), 'BucketName'), all(await text(lost), 'Message')[0]], [404, ['ponds'], 'the specified bucket does not exist']);
  assert.equal((await at('GET', '/lakes', { headers: { 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } })).status, 200);
});

test('the bucket list shows what the rule lets a person see, in name order, to the person who asks', async () => {
  const mine = mk({ authorize: (who, action, bucket) => action === 's3:ListAllMyBuckets' || action === 's3:CreateBucket' || (who === 'BOBKEY' && bucket === 'b-shared') || who === 'ALICEKEY' });
  for (const n of ['zeta-b', 'alpha-b', 'b-shared', 'mid-b']) await call(mine.s3, 'PUT', `/${n}`);
  assert.deepEqual(all(await text(await call(mine.s3, 'GET', '/')), 'Name'), ['alpha-b', 'b-shared', 'mid-b', 'zeta-b']);
  const bob = await text(await call(mine.s3, 'GET', '/', { creds: BOB }));
  assert.deepEqual([all(bob, 'Name'), all(bob, 'ID'), all(bob, 'DisplayName')], [['b-shared'], ['BOBKEY'], ['BOBKEY']]);
  const none = await text(await call(mk().s3, 'GET', '/'));
  assert.match(none, /<Buckets><\/Buckets>/);
});

test('ranges on a stored object: edges, clamping, suffixes longer than the object, and what a lost blob does', async () => {
  const { s3 } = await setup();
  await put(s3, 'r', '0123456789');
  const r = async (range: string, method = 'GET') => call(s3, method, '/photos/r', { headers: { range } });
  const one = async (range: string) => { const x = await r(range); return [x.status, await text(x), x.headers['content-range'], x.headers['content-length']]; };
  assert.deepEqual(await one('bytes=0-0'), [206, '0', 'bytes 0-0/10', '1']);
  assert.deepEqual(await one('bytes=9-9'), [206, '9', 'bytes 9-9/10', '1']);
  assert.deepEqual(await one('bytes=9-'), [206, '9', 'bytes 9-9/10', '1']);
  assert.deepEqual(await one('bytes=-10'), [206, '0123456789', 'bytes 0-9/10', '10']);
  assert.deepEqual(await one('bytes=-100'), [206, '0123456789', 'bytes 0-9/10', '10']);
  assert.deepEqual(await one('bytes=-1'), [206, '9', 'bytes 9-9/10', '1']);
  assert.deepEqual(await one('bytes=0-9'), [206, '0123456789', 'bytes 0-9/10', '10']);
  assert.deepEqual(await one('bytes=3-3'), [206, '3', 'bytes 3-3/10', '1']);
  for (const bad of ['bytes=10-', 'bytes=10-20', 'bytes=-0', 'bytes=5-2']) {
    const x = await r(bad);
    assert.deepEqual([x.status, code(await text(x)), all(await text(x), 'ActualObjectSize'), all(await text(x), 'RangeRequested'), x.headers['content-range']], [416, 'InvalidRange', ['10'], [bad], undefined], bad);
  }
  for (const ignored of ['bytes=a-b', 'bytes=1-2,4-5', 'bytes=', 'bytes=-', '', 'items=0-1']) assert.deepEqual((await one(ignored)).slice(0, 2), [200, '0123456789'], `"${ignored}" is ignored`);
  const head = await r('bytes=2-4', 'HEAD');
  assert.deepEqual([head.status, head.headers['content-length'], head.headers['content-range'], head.body, head.stream], [206, '3', 'bytes 2-4/10', undefined, undefined]);
  const full = await call(s3, 'GET', '/photos/r');
  assert.deepEqual([full.status, full.headers['content-range'], full.headers['content-length']], [200, undefined, '10']);
  const whole = await call(s3, 'HEAD', '/photos/r');
  assert.deepEqual([whole.status, whole.stream, whole.body], [200, undefined, undefined]);
  const objects = memoryObjects();
  const lossy = new S3({ objects: { ...objects, put: objects.put, size: objects.size, delete: objects.delete, compose: objects.compose, get: async (k, rg) => objects.get(`${k}-gone`, rg) }, secretFor: (id) => secrets[id], now: () => NOW });
  await call(lossy, 'PUT', '/photos');
  await call(lossy, 'PUT', '/photos/k', { body: 'data' });
  const lost = await call(lossy, 'GET', '/photos/k');
  assert.deepEqual([lost.status, code(await text(lost))], [500, 'InternalError']);
  assert.equal((await call(lossy, 'HEAD', '/photos/k')).status, 200, 'HEAD does not need the bytes');
  await call(lossy, 'PUT', '/photos/empty', { body: '' });
  assert.equal((await call(lossy, 'GET', '/photos/empty')).status, 200, 'and neither does an empty object');
  const broken = new S3({ objects: { ...objects, put: objects.put, size: objects.size, delete: objects.delete, compose: objects.compose, get: async () => { throw new Error('disk on fire'); } }, secretFor: (id) => secrets[id], now: () => NOW });
  await call(broken, 'PUT', '/photos');
  await call(broken, 'PUT', '/photos/k', { body: 'data' });
  await assert.rejects(call(broken, 'GET', '/photos/k'), /disk on fire/, 'what is not S3’s to explain is not swallowed');
});

test('a request that nobody signed gets in only where the anonymous rule says so, and a presigned URL is checked for its scope and its time', async () => {
  const seen: string[] = [];
  const { s3 } = await setup({ anonymous: (action, bucket, key) => (seen.push(`${action} ${bucket} ${key ?? '-'}`), action === 's3:GetObject' || action === 's3:PutObject' || action === 's3:ListBucket') });
  const anon = (method: string, path: string, body?: string) => s3.handle({ method, url: `https://s3.test${path}`, headers: {}, ...(body !== undefined ? { body: Buffer.from(body) } : {}) });
  assert.equal((await anon('PUT', '/photos/open.txt', 'free')).status, 200, 'an unsigned write the rule allows');
  assert.equal(await text(await anon('GET', '/photos/open.txt')), 'free');
  assert.equal((await anon('GET', '/photos')).status, 200);
  assert.ok(seen.includes('s3:PutObject photos open.txt') && seen.includes('s3:GetObject photos open.txt') && seen.includes('s3:ListBucket photos -'));
  assert.equal((await anon('DELETE', '/photos/open.txt')).status, 403);
  assert.equal((await anon('GET', '/')).status, 403);
  assert.equal((await anon('PUT', '/photos2')).status, 403, 'and never a bucket');
  assert.equal((await anon('GET', '/nobucket')).status, 404, 'a bucket that does not exist is just that, to a caller the rule lets in');
  const bad = await s3.handle({ method: 'GET', url: 'https://s3.test/photos/open.txt?X-Amz-Signature=abc', headers: {} });
  assert.equal(bad.status, 400, 'a signature in the query is a claim to be checked, whatever the rule would have allowed');
  assert.equal((await s3.handle({ method: 'GET', url: 'https://s3.test/photos/open.txt', headers: { authorization: 'garbage' } })).status >= 400, true);
  const clock = { t: NOW };
  const plain = mk({ now: () => clock.t });
  await call(plain.s3, 'PUT', '/photos');
  await put(plain.s3, 'p.txt', 'private');
  const run = (url: string, now: Date, method = 'GET', headers: Record<string, string> = {}, body?: Buffer) => {
    clock.t = now;
    return plain.s3.handle({ method, url, headers, ...(body ? { body } : {}) });
  };
  const sec = 300;
  const url = presign({ method: 'GET', url: 'https://s3.test/photos/p.txt' }, ALICE, { now: NOW, expiresSec: sec, ...SCOPE });
  const state = async (u: string, now: Date) => { const r = await run(u, now); return [r.status, code(await text(r))]; };
  assert.deepEqual(await state(url, new Date(NOW.getTime() + sec * 1000)), [200, undefined], 'valid up to the last millisecond of its life');
  assert.deepEqual(await state(url, new Date(NOW.getTime() + sec * 1000 + 1)), [403, 'AccessDenied'], 'and not a millisecond longer');
  assert.deepEqual(await state(url, new Date(NOW.getTime() - 900_000)), [200, undefined], 'a clock 15 minutes behind is tolerated');
  assert.deepEqual(await state(url, new Date(NOW.getTime() - 900_001)), [403, 'RequestTimeTooSkewed'], 'a URL from the future is not');
  for (const exp of ['0', '604801', '-5', 'abc', '']) {
    const u = new URL(url);
    u.searchParams.set('X-Amz-Expires', exp);
    const r = await run(u.toString(), NOW);
    assert.deepEqual([r.status, code(await text(r))], [400, 'AuthorizationQueryParametersError'], `expires ${JSON.stringify(exp)}`);
  }
  const week = presign({ method: 'GET', url: 'https://s3.test/photos/p.txt' }, ALICE, { now: NOW, expiresSec: 604_800, ...SCOPE });
  assert.equal((await run(week, new Date(NOW.getTime() + 604_800_000))).status, 200, 'seven days is the longest');
  for (const [region, service] of [['eu-west-1', 's3'], ['us-east-1', 'sqs']] as const) {
    const wrongScope = presign({ method: 'GET', url: 'https://s3.test/photos/p.txt' }, ALICE, { now: NOW, expiresSec: sec, region, service });
    const r = await run(wrongScope, NOW);
    assert.deepEqual([r.status, code(await text(r))], [400, 'AuthorizationHeaderMalformed'], `${region}/${service}`);
  }
  const head = await run(url, NOW, 'HEAD');
  assert.equal(head.status, 403, 'a URL made for GET is not good for HEAD');
  const both = await run(url, NOW, 'GET', { authorization: 'AWS4-HMAC-SHA256 Credential=x' });
  assert.deepEqual([both.status, code(await text(both))], [400, 'InvalidArgument'], 'signed twice is refused');
  const stranger = presign({ method: 'GET', url: 'https://s3.test/photos/p.txt' }, BOB, { now: NOW, expiresSec: sec, ...SCOPE });
  const denied = await run(stranger, NOW);
  assert.deepEqual([denied.status, code(await text(denied))], [403, 'AccessDenied'], 'a valid signature of someone with no rights here');
  const putUrl = presign({ method: 'PUT', url: 'https://s3.test/photos/up.txt' }, ALICE, { now: NOW, expiresSec: sec, ...SCOPE });
  assert.equal((await run(putUrl, NOW, 'PUT', {}, Buffer.from('via url'))).status, 200);
  assert.equal(await text(await run(presign({ method: 'GET', url: 'https://s3.test/photos/up.txt' }, ALICE, { now: NOW, expiresSec: sec, ...SCOPE }), NOW)), 'via url');
});

test('paths are read as sent: ports, queries and fragments stay out of the path, encoded slashes and backslashes stay in the key', async () => {
  const { s3 } = await setup();
  const at = (method: string, url: string, body = '', creds = ALICE) => {
    const s = sign({ method, url, headers: {}, body }, creds, { now: NOW, ...SCOPE });
    return s3.handle({ method, url, headers: s.headers, body: Buffer.from(body) });
  };
  const send = async (url: string) => (await at('PUT', url, 'x')).status;
  assert.equal(await send('https://s3.test:9000/photos/port.txt'), 200, 'a port');
  assert.equal(await send('https://s3.test/photos/q.txt?x=/../y'), 200, 'dots in the query are not in the path');
  assert.equal(await send('https://s3.test/photos/a%5Cb.txt'), 200, 'an encoded backslash is a character of the key');
  assert.equal(await send('https://s3.test/photos/a%2Fb.txt'), 200, 'and so is an encoded slash');
  assert.equal(await send('https://s3.test/photos/..a'), 200);
  assert.equal(await send('https://s3.test/photos/a..'), 200);
  assert.equal(await send('https://s3.test/photos/.hidden'), 200);
  assert.equal(await send('https://s3.test/photos/...'), 200, 'three dots are a name');
  assert.equal(await send('https://s3.test/photos/a/'), 200, 'a key may end in a slash');
  assert.equal(await send('https://s3.test/photos//x'), 200, 'an empty segment is kept');
  const keys = all(await text(await call(s3, 'GET', '/photos', { query: 'list-type=2' })), 'Key');
  assert.deepEqual(keys, ['/x', '...', '..a', '.hidden', 'a%2Fb.txt'.replace('%2F', '/'), 'a..', 'a/', 'a\\b.txt', 'port.txt', 'q.txt'].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))));
  for (const url of ['https://s3.test/photos/%2E', 'https://s3.test/photos/a/%2e%2E/b', 'https://s3.test/%2e%2e/photos/x', 'https://s3.test:9000/photos/a/../b', 'https://s3.test/photos/a\\b', 'https://s3.test/./photos/x', 'https://s3.test/photos/%C0%AE', 'https://s3.test/photos/%']) {
    const r = await s3.handle({ method: 'PUT', url, headers: {} });
    assert.deepEqual([r.status, code(await text(r))], [400, 'InvalidURI'], url);
  }
  assert.equal((await call(s3, 'GET', '/photos/%2e%2e%2f', {})).status, 404, 'dots joined to an encoded slash are a key like any other, not a dot segment');
  const at2 = await at('GET', 'https://s3.test/photos/a%2Fb.txt');
  assert.equal(await text(at2), 'x');
  assert.equal(await text(await at('GET', 'https://s3.test/photos/a\\b.txt'.replace('\\', '%5C'))), 'x');
  const root = await at('GET', 'https://s3.test');
  assert.equal(root.status, 200, 'no path at all is the service root');
  const b = await at('GET', 'https://s3.test/photos?list-type=2#frag');
  assert.equal(b.status, 200);
  assert.equal((await at('GET', 'https://s3.test//photos')).status, 404, 'a bucket whose name is empty is not there');
  const key = await at('GET', 'https://s3.test/photos/');
  assert.deepEqual(all(await text(key), 'Name'), ['photos'], 'a slash after the bucket is the bucket');
});

test('multi-object delete: every way to say quiet, a thousand objects exactly, a correct digest, and the bytes are freed', async () => {
  const { s3, objects } = await setup();
  const del = (body: string, headers: Record<string, string> = {}) => call(s3, 'POST', '/photos', { query: 'delete', body, headers });
  const objs = (n: number, pre = 'k') => Array.from({ length: n }, (_, i) => `<Object><Key>${pre}${i}</Key></Object>`).join('');
  for (const k of ['k0', 'k1', 'k2', 'k3']) await put(s3, k, k);
  const loud = await text(await del('<Delete><Quiet>false</Quiet><Object><Key>k0</Key></Object></Delete>'));
  assert.deepEqual(all(loud, 'Key'), ['k0']);
  assert.equal(objects.count(), 3);
  const deleted = (xml: string) => (xml.match(/<Deleted>/g) ?? []).length;
  assert.equal(deleted(loud), 1);
  assert.equal(deleted(await text(await del('<Delete><Quiet>TRUE</Quiet><Object><Key>k1</Key></Object></Delete>'))), 1, 'quiet is the word true, in lower case');
  assert.equal(objects.count(), 2);
  assert.equal(deleted(await text(await del('<Delete><Quiet> true </Quiet><Object><Key>k2</Key></Object></Delete>'))), 0, 'blanks around it do not matter');
  assert.equal(objects.count(), 1);
  const good = Buffer.from(md5('<Delete><Object><Key>k3</Key></Object></Delete>'), 'hex').toString('base64');
  const ok = await del('<Delete><Object><Key>k3</Key></Object></Delete>', { 'content-md5': good });
  assert.deepEqual([ok.status, all(await text(ok), 'Key'), ok.headers['content-type'], ok.headers['content-length']], [200, ['k3'], 'application/xml', String(ok.body!.length)]);
  assert.equal(objects.count(), 0);
  assert.equal((await del(`<Delete>${objs(1000)}</Delete>`)).status, 200, 'a thousand is the most');
  assert.equal((await del(`<Delete>${objs(1001)}</Delete>`)).status, 400);
  const mixed = await text(await del('<Delete><Object><Key>a</Key></Object><Object/><Object><Key></Key></Object><Extra/><Object><Key>b</Key><VersionId>1</VersionId></Object></Delete>'));
  assert.equal(deleted(mixed), 2);
  assert.equal((mixed.match(/<Error>/g) ?? []).length, 2);
  assert.match(mixed, /<Error><Key><\/Key><Code>InvalidArgument<\/Code><Message>the key is not valid<\/Message><\/Error>/);
  const noRoot = await del('<Delete><Object><Key>a</Key></Object></Delete>', { 'content-md5': 'AAAA' });
  assert.deepEqual([noRoot.status, code(await text(noRoot)), all(await text(noRoot), 'Message')[0]], [400, 'BadDigest', 'the Content-MD5 does not match the body']);
  const bad = await del('<Wrong/>');
  assert.deepEqual([all(await text(bad), 'Message')[0]], ['expected a Delete document']);
  assert.deepEqual([all(await text(await del('<Delete/>')), 'Message')[0]], ['a Delete lists 1 to 1000 objects']);
  assert.deepEqual([all(await text(await del('<Delete')), 'Message')[0]], ['the XML you provided was not well-formed or did not validate']);
  const upload = async (body: Uint8Array | AsyncIterable<Uint8Array>) => s3.handle({ method: 'POST', url: 'https://s3.test/photos?delete', headers: sign({ method: 'POST', url: 'https://s3.test/photos?delete', headers: {} }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'UNSIGNED-PAYLOAD' }).headers, body });
  assert.equal((await upload((async function* () { yield Buffer.from('<Delete><Object><Key>z'); yield Buffer.from('</Key></Object></Delete>'); })())).status, 200, 'a streamed body is read to the end');
  assert.equal((await upload(new Uint8Array(Buffer.from('<Delete><Object><Key>z</Key></Object></Delete>')))).status, 200);
  assert.equal(code(await text(await upload(new Uint8Array(1024 * 1024 + 1)))), 'EntityTooLarge');
  assert.equal(code(await text(await upload((async function* () { yield new Uint8Array(1024 * 1024); yield new Uint8Array(1); })()))), 'EntityTooLarge');
  assert.equal((await s3.handle({ method: 'POST', url: 'https://s3.test/photos?delete', headers: sign({ method: 'POST', url: 'https://s3.test/photos?delete', headers: {} }, ALICE, { now: NOW, ...SCOPE }).headers })).status, 400, 'no body at all is no document');
});

test('streamed uploads over the ceiling say what the ceiling is, and failures that are not S3’s own are not turned into answers', async () => {
  const { s3 } = await setup({ maxObjectBytes: 10 });
  const url = 'https://s3.test/photos/streamed';
  const s = sign({ method: 'PUT', url, headers: {} }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'UNSIGNED-PAYLOAD' });
  const over = await s3.handle({ method: 'PUT', url, headers: s.headers, body: (async function* () { yield Buffer.from('123456'); yield Buffer.from('78901'); })() });
  assert.deepEqual([over.status, code(await text(over)), all(await text(over), 'MaxSizeAllowed'), all(await text(over), 'Message')[0], over.headers['content-type']], [400, 'EntityTooLarge', ['10'], 'the object is larger than 10 bytes', 'application/xml']);
  const exact = await s3.handle({ method: 'PUT', url, headers: s.headers, body: (async function* () { yield Buffer.from('12345'); yield Buffer.from('67890'); })() });
  assert.equal(exact.status, 200, 'ten bytes in two pieces');
  const boom = await s3.handle({ method: 'PUT', url, headers: s.headers, body: Buffer.alloc(0) });
  assert.equal(boom.status, 200);
  await assert.rejects(s3.handle({ method: 'PUT', url, headers: s.headers, body: (async function* () { yield Buffer.from('1'); throw new Error('socket closed'); })() }), /socket closed/);
  const missing = await s3.handle({ method: 'PUT', url: 'https://s3.test/photos/nobody', headers: sign({ method: 'PUT', url: 'https://s3.test/photos/nobody', headers: {} }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'UNSIGNED-PAYLOAD' }).headers });
  assert.equal(missing.status, 200, 'an upload with no body is an empty object');
  assert.equal((await call(s3, 'HEAD', '/photos/nobody')).headers['content-length'], '0');
});

test('a copy asks the rule about the source as a read, whoever is asking, and the refusals say why', async () => {
  const asked: string[] = [];
  const { s3 } = await setup({
    authorize: (who, action, bucket, key) => (asked.push(`${who} ${action} ${bucket ?? '-'} ${key ?? '-'}`), true),
    anonymous: (action, bucket) => bucket === 'photos' && (action === 's3:GetObject' || action === 's3:PutObject'),
  });
  await put(s3, 'src', 'data');
  asked.length = 0;
  await call(s3, 'PUT', '/photos/dst', { headers: { 'x-amz-copy-source': '/photos/src' } });
  assert.deepEqual(asked, ['ALICEKEY s3:PutObject photos dst', 'ALICEKEY s3:GetObject photos src']);
  const anon = await s3.handle({ method: 'PUT', url: 'https://s3.test/photos/by-nobody', headers: { 'x-amz-copy-source': '/photos/src' } });
  assert.equal(anon.status, 200, 'an unsigned copy where the rule allows both ends');
  assert.equal(await text(await call(s3, 'GET', '/photos/by-nobody')), 'data');
  const closed = mk({ authorize: (who, action) => action !== 's3:GetObject' || who === 'nobody', anonymous: () => false });
  await call(closed.s3, 'PUT', '/photos');
  const refused = await call(closed.s3, 'PUT', '/photos/dst2', { headers: { 'x-amz-copy-source': '/photos/src' } });
  assert.equal(code(await text(refused)), 'AccessDenied', 'refused as a reader before anything is said about whether the source exists');
});

test('refusals carry S3’s own wording, which clients show to people', async () => {
  const { s3 } = await setup();
  await put(s3, 'r', '0123456789');
  const msg = async (r: Promise<S3Response>) => all(await text(await r), 'Message')[0];
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { headers: { range: 'bytes=20-' } })), 'the requested range is not satisfiable');
  await call(s3, 'PUT', '/bobs', { creds: BOB });
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/bobs/k' } })), 'access denied to the copy source');
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { creds: BOB })), 'access denied');
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { query: 'uploadId=nope' })), 'the specified multipart upload does not exist');
  assert.equal(await msg(call(s3, 'GET', '/photos/nokey')), 'the specified key does not exist');
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { query: 'uploadId=x&max-parts=y' })), 'the specified multipart upload does not exist', 'the upload is looked for before its arguments');
  const id = all(await text(await call(s3, 'POST', '/photos/m', { query: 'uploads' })), 'UploadId')[0]!;
  assert.equal(await msg(call(s3, 'GET', '/photos/m', { query: `uploadId=${id}&max-parts=y` })), 'part-number-marker and max-parts must be non-negative integers');
  assert.equal(await msg(call(s3, 'GET', '/photos/m', { query: `uploadId=${id}&part-number-marker=-1` })), 'part-number-marker and max-parts must be non-negative integers');
  assert.equal(await msg(call(s3, 'GET', '/photos', { query: 'list-type=3' })), 'list-type must be 2');
  assert.equal(await msg(call(s3, 'GET', '/photos', { query: 'list-type=2&max-keys=-1' })), 'max-keys must be a non-negative integer');
  assert.equal(await msg(call(s3, 'GET', '/photos', { query: 'encoding-type=x' })), 'encoding-type must be url');
  assert.equal(await msg(call(s3, 'GET', '/photos', { query: 'list-type=2&continuation-token=%21' })), 'the continuation token is not valid');
  assert.equal(await msg(call(s3, 'PUT', '/Bad_Name')), 'the bucket name is not valid');
  assert.equal(await msg(call(s3, 'PUT', '/photos')), 'the bucket already exists');
  assert.equal(await msg(call(s3, 'POST', '/photos', { query: 'x' })), 'the method is not allowed on a bucket');
  assert.equal(await msg(call(s3, 'POST', '/photos/r')), 'POST on an object needs ?uploads or ?uploadId');
  assert.equal(await msg(call(s3, 'PATCH', '/photos/r')), 'the method is not allowed on an object');
  assert.equal(await msg(call(s3, 'PUT', '/photos/r', { query: 'partNumber=1', body: 'x' })), 'partNumber needs an uploadId');
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': 'photos' } })), 'x-amz-copy-source must be bucket/key');
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/photos/r', 'x-amz-metadata-directive': 'X' } })), 'x-amz-metadata-directive is COPY or REPLACE');
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/photos/%zz' } })), 'x-amz-copy-source is not valid');
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/photos/r?versionId=1' } })), 'versions are not supported');
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/photos/none' } })), 'the specified source key does not exist');
  assert.equal(await msg(call(s3, 'PUT', '/photos/r', { headers: { 'x-amz-copy-source': '/photos/r' } })), 'this copy request is illegal because it is trying to copy an object to itself without changing the object\'s metadata'.replace("'", '&apos;'));
  assert.equal(await msg(call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/photos/r', 'if-match': '"n"' } })), 'at least one of the preconditions you specified did not hold');
  assert.equal(await msg(call(s3, 'PUT', '/photos/m', { query: `partNumber=1&uploadId=${id}`, headers: { 'x-amz-copy-source': '/photos/r' } })), 'UploadPartCopy is not supported');
  assert.equal(await msg(call(s3, 'PUT', '/photos/m', { query: `partNumber=1&uploadId=${id}`, headers: { 'content-md5': 'AAAA' }, body: 'x' })), 'the Content-MD5 you specified did not match what was received');
  assert.equal(await msg(call(s3, 'POST', '/photos/m', { query: `uploadId=${id}`, body: '<Other/>' })), 'expected a CompleteMultipartUpload document');
  assert.equal(await msg(call(s3, 'POST', '/photos/m', { query: `uploadId=${id}`, body: '<CompleteMultipartUpload/>' })), 'at least one part is required');
  assert.equal(await msg(call(s3, 'POST', '/photos/m', { query: `uploadId=${id}`, body: '<CompleteMultipartUpload><Part><PartNumber>0</PartNumber></Part></CompleteMultipartUpload>' })), 'a part number is a positive integer');
  await call(s3, 'PUT', '/photos/m', { query: `partNumber=2&uploadId=${id}`, body: 'bbbbbb' });
  await call(s3, 'PUT', '/photos/m', { query: `partNumber=1&uploadId=${id}`, body: 'aaaaaa' });
  assert.equal(await msg(call(s3, 'POST', '/photos/m', { query: `uploadId=${id}`, body: `<CompleteMultipartUpload><Part><PartNumber>2</PartNumber><ETag>${md5('bbbbbb')}</ETag></Part><Part><PartNumber>1</PartNumber><ETag>${md5('aaaaaa')}</ETag></Part></CompleteMultipartUpload>` })), 'the list of parts was not in ascending order');
  assert.equal(await msg(call(s3, 'POST', '/photos/m', { query: `uploadId=${id}`, body: '<CompleteMultipartUpload><Part><PartNumber>9</PartNumber><ETag>x</ETag></Part></CompleteMultipartUpload>' })), 'part 9 was not found or its ETag does not match');
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { query: 'acl' })), 'acl is not supported');
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { headers: { 'x-amz-content-sha256': 'x' } })), 'x-amz-content-sha256 must be a SHA-256 hex digest, UNSIGNED-PAYLOAD or the streaming marker');
});

// ---------------------------------------------------------------- the URL as written, and the rest of what a client can send

test('a URL the parser would rewrite is refused, so no check is made against a path the client did not write', async () => {
  const { s3 } = await setup();
  await call(s3, 'PUT', '/other');
  const run = async (url: string) => {
    const r = await s3.handle({ method: 'GET', url, headers: {} });
    return [r.status, code(await text(r)), all(await text(r), 'Message')[0]];
  };
  const space = 'the URL contains a space or a control character';
  for (const url of ['https://s3.test/photos/.\t./other/', 'https://s3.test/photos/.\n./other', 'https://s3.test/photos/.\r./other', 'https://s3.test/ph\totos/k', 'https://s3.test\t/photos/k', 'https://s3.test/photos/a b', 'https://s3.test/photos/\u0000', 'https://s3.test/photos/\u007f', 'https://s3.test/photos?x=a b', ' https://s3.test/photos', 'https://s3.test/photos '])
    assert.deepEqual(await run(url), [400, 'InvalidURI', space], JSON.stringify(url));
  const slash = 'the path contains a backslash';
  for (const url of ['https://s3.test\\photos/k', 'https://s3.test/photos\\k', 'https://s3.test\\photos?x=1', 'https:\\\\s3.test\\photos\\..\\other'])
    assert.deepEqual((await run(url)).slice(0, 2), [400, 'InvalidURI'], url);
  assert.deepEqual(await run('https://s3.test\\photos/k'), [400, 'InvalidURI', slash]);
  assert.deepEqual(await run('https://s3.test/photos?x=a%5Cb'), [403, 'AccessDenied', 'the request is not signed'], 'a backslash after the path is only data');
  assert.deepEqual(await run('https://s3.test/photos?x=a\\b'), [403, 'AccessDenied', 'the request is not signed']);
  assert.deepEqual(await run('https://s3.test/photos#a\\b'), [403, 'AccessDenied', 'the request is not signed']);
  for (const url of ['https:/s3.test/photos/../other', 'https:s3.test/photos', '/photos', 'photos']) {
    const r = await run(url).catch(() => ['threw']);
    assert.ok(r[0] === 400 || r[0] === 'threw', `${url} is not served as written: ${r}`);
  }
  assert.deepEqual((await run('https:/s3.test/photos/../other')).slice(0, 3), [400, 'InvalidURI', 'the URL is not valid']);
  const odd = await s3.handle({ method: 'GET', url: 'custom://host', headers: {} });
  assert.deepEqual([odd.status, code(await text(odd)), all(await text(odd), 'Message')[0]], [400, 'InvalidURI', 'the path is not valid'], 'a scheme with no path of its own');
  assert.deepEqual((await run('HTTPS://S3.TEST/photos/%2e%2e/other')).slice(0, 3), [400, 'InvalidURI', 'dot segments are not allowed in a path'], 'the scheme may be in capitals');
  assert.deepEqual((await run('https://s3.test/photos/%zz')).slice(0, 3), [400, 'InvalidURI', 'the path is not valid percent-encoding']);
});

test('the bucket and the key are split where the path says, and an empty bucket name names nothing', async () => {
  const asked: string[] = [];
  const { s3 } = await setup({ authorize: (who, action, bucket, key) => (asked.push(`${bucket ?? '-'}|${key ?? '-'}`), true) });
  asked.length = 0;
  const empty = await call(s3, 'GET', '//photos');
  assert.deepEqual([empty.status, all(await text(empty), 'BucketName')], [404, ['']]);
  assert.equal(asked[0], '|photos', 'the empty bucket, then the key');
  asked.length = 0;
  await call(s3, 'GET', '/photos/');
  await call(s3, 'GET', '/photos');
  await call(s3, 'GET', '/photos//');
  assert.deepEqual(asked.filter((_, i) => i < 3), ['photos|-', 'photos|-', 'photos|/']);
});

test('headers a caller leaves undefined are not headers, and the clock defaults to the real one', async () => {
  const { s3 } = await setup();
  const url = 'https://s3.test/photos/u';
  const s = sign({ method: 'PUT', url, headers: {}, body: 'x' }, ALICE, { now: NOW, ...SCOPE });
  const ok = await s3.handle({ method: 'PUT', url, headers: { ...s.headers, 'x-amz-meta-gone': undefined, 'cache-control': undefined }, body: Buffer.from('x') });
  assert.equal(ok.status, 200);
  const h = await call(s3, 'HEAD', '/photos/u');
  assert.deepEqual([h.headers['x-amz-meta-gone'], 'cache-control' in h.headers, 'x-amz-meta-gone' in h.headers], [undefined, false, false]);
  const live = new S3({ objects: memoryObjects(), secretFor: (id) => secrets[id] });
  const t0 = Date.now();
  const sg = (method: string, u: string, body = '') => {
    const x = sign({ method, url: u, headers: {}, body }, ALICE, { now: new Date(), ...SCOPE });
    return live.handle({ method, url: u, headers: x.headers, body: Buffer.from(body) });
  };
  assert.equal((await sg('PUT', 'https://s3.test/clock')).status, 200, 'a request signed now is accepted by a server that was given no clock');
  await sg('PUT', 'https://s3.test/clock/k', 'x');
  const lm = Date.parse((await sg('HEAD', 'https://s3.test/clock/k')).headers['last-modified']!);
  assert.ok(Math.abs(lm - t0) < 10_000, 'and stamps objects with it');
  assert.equal((await call(live, 'GET', '/clock', { signAs: new Date(Date.now() - 3600_000) })).status, 403, 'while an hour-old signature is not');
});

test('a bucket list names its content type, lists every bucket in order, and is asked about as a list of buckets', async () => {
  const asked: string[] = [];
  const t = mk({ authorize: (who, action, bucket) => (asked.push(`${action} ${bucket ?? '-'}`), true) });
  for (const n of ['bb-two', 'aa-one', 'cc-three']) await call(t.s3, 'PUT', `/${n}`);
  asked.length = 0;
  const r = await call(t.s3, 'GET', '/');
  assert.deepEqual(asked, ['s3:ListAllMyBuckets -', 's3:ListBucket bb-two', 's3:ListBucket aa-one', 's3:ListBucket cc-three'], 'once for the list, then once for each bucket, in the order they were made');
  assert.deepEqual([r.headers['content-type'], r.headers['content-length']], ['application/xml', String(r.body!.length)]);
  assert.equal(await text(r), `${DOC}<ListAllMyBucketsResult${NSA}><Owner><ID>ALICEKEY</ID><DisplayName>ALICEKEY</DisplayName></Owner><Buckets>${['aa-one', 'bb-two', 'cc-three'].map((n) => `<Bucket><Name>${n}</Name><CreationDate>${WHEN}</CreationDate></Bucket>`).join('')}</Buckets></ListAllMyBucketsResult>`);
  const bare = await mk().s3.handle({ method: 'GET', url: 'https://s3.test/', headers: sign({ method: 'GET', url: 'https://s3.test/', headers: {} }, ALICE, { now: NOW, ...SCOPE }).headers });
  assert.equal(bare.status, 200);
});

test('which action a request is depends on its method and its query, and a query word means nothing on the wrong method', async () => {
  const seen: string[] = [];
  const { s3 } = await setup({ authorize: (who, action, bucket, key) => (seen.push(`${action} ${bucket ?? '-'} ${key ?? '-'}`), true) });
  const rows: [string, string, string | undefined, string][] = [
    ['HEAD', '/photos', 'uploads', 's3:ListBucket photos -'],
    ['POST', '/photos', 'uploads', 's3:ListBucket photos -'],
    ['GET', '/photos', 'delete', 's3:ListBucket photos -'],
    ['HEAD', '/photos', 'delete', 's3:ListBucket photos -'],
    ['GET', '/photos', 'uploads&delete', 's3:ListBucketMultipartUploads photos -'],
    ['POST', '/photos', 'delete&uploads', 's3:DeleteObject photos -'],
    ['GET', '/photos/k', 'uploads', 's3:GetObject photos k'],
    ['PUT', '/photos/k', 'uploads', 's3:PutObject photos k'],
    ['PATCH', '/photos/k', 'uploadId=x', 's3:PutObject photos k'],
    ['HEAD', '/photos/k', 'uploadId=x', 's3:PutObject photos k'],
  ];
  for (const [method, path, query, expected] of rows) {
    seen.length = 0;
    await call(s3, method, path, { ...(query ? { query } : {}), body: '' });
    assert.equal(seen[0], expected, `${method} ${path}?${query}`);
  }
  await put(s3, 'k', 'object');
  const get = await call(s3, 'GET', '/photos/k', { query: 'uploads' });
  assert.equal(await text(get), 'object', 'GET with ?uploads is an ordinary read');
  const putUp = await call(s3, 'PUT', '/photos/k2', { query: 'uploads', body: 'second' });
  assert.deepEqual([putUp.status, await text(await call(s3, 'GET', '/photos/k2'))], [200, 'second'], 'PUT with ?uploads is an ordinary write');
});

test('when nobody has signed a request, the rule is asked only about a bucket, and a bucket cannot be made unsigned', async () => {
  const t = mk({ anonymous: () => true });
  await call(t.s3, 'PUT', '/photos');
  const anon = async (method: string, path: string) => {
    const r = await t.s3.handle({ method, url: `https://s3.test${path}`, headers: {} });
    return [r.status, code(await text(r)), all(await text(r), 'Message')[0]];
  };
  assert.deepEqual(await anon('GET', '/'), [403, 'AccessDenied', 'the request is not signed'], 'no bucket, no rule');
  assert.deepEqual(await anon('PUT', '/fresh-bucket'), [403, 'AccessDenied', 'creating a bucket needs a signed request']);
  assert.equal((await call(t.s3, 'HEAD', '/fresh-bucket')).status, 404, 'and none was made');
  assert.equal((await anon('GET', '/photos'))[0], 200);
});

test('the bucket and object names the rule is asked about are the ones in the path, decoded', async () => {
  const seen: string[] = [];
  const { s3 } = await setup({ authorize: (who, action, bucket, key) => (seen.push(`${bucket}|${key}`), true) });
  seen.length = 0;
  await call(s3, 'GET', `/photos/${enc('dir/ünï cøde+x')}`);
  assert.equal(seen[0], 'photos|dir/ünï cøde+x');
  const noKey = await s3.handle({ method: 'GET', url: 'https://s3.test/photos/%2e%2e%2fx', headers: sign({ method: 'GET', url: 'https://s3.test/photos/%2e%2e%2fx', headers: {} }, ALICE, { now: NOW, ...SCOPE }).headers });
  assert.equal(noKey.status, 404);
  assert.equal(seen.at(-1), 'photos|../x');
});

// ---------------------------------------------------------------- the last corners: defaults, boundaries, streams, ordering

test('the defaults are S3’s: 5 MiB parts, a hundred buckets, a thousand open uploads, ten thousand parts, 5 GiB objects', async () => {
  const t = new S3({ objects: memoryObjects(), secretFor: (id) => secrets[id], now: () => NOW, newId: (() => { let n = 0; return () => `u${++n}`; })() });
  const sg = (method: string, path: string, o: CallOpts = {}) => {
    const url = `https://s3.test${path}${o.query ? `?${o.query}` : ''}`;
    const s = sign({ method, url, headers: o.headers ?? {}, ...(o.body !== undefined ? { body: o.body } : {}) }, ALICE, { now: NOW, ...SCOPE });
    return t.handle({ method, url, headers: s.headers, body: typeof o.body === 'string' ? Buffer.from(o.body) : o.body });
  };
  await sg('PUT', '/bkt');
  const id = all(await text(await sg('POST', '/bkt/big', { query: 'uploads' })), 'UploadId')[0]!;
  const mib5 = 5 * 1024 * 1024;
  const part = (n: number, size: number) => sg('PUT', '/bkt/big', { query: `partNumber=${n}&uploadId=${id}`, body: Buffer.alloc(size, n) });
  const done = (parts: [number, number][]) => sg('POST', '/bkt/big', { query: `uploadId=${id}`, body: `<CompleteMultipartUpload>${parts.map(([n, size]) => `<Part><PartNumber>${n}</PartNumber><ETag>"${md5(Buffer.alloc(size, n))}"</ETag></Part>`).join('')}</CompleteMultipartUpload>` });
  await part(1, mib5 - 1);
  await part(2, 3);
  const small = await done([[1, mib5 - 1], [2, 3]]);
  assert.deepEqual([small.status, code(await text(small)), all(await text(small), 'MinSizeAllowed')], [400, 'EntityTooSmall', [String(mib5)]]);
  await part(1, mib5);
  assert.equal((await done([[1, mib5], [2, 3]])).status, 200, 'exactly 5 MiB is enough');
  assert.equal((await sg('HEAD', '/bkt/big')).headers['content-length'], String(mib5 + 3));
  const parts = await sg('POST', '/bkt/p', { query: 'uploads' });
  const pid = all(await text(parts), 'UploadId')[0]!;
  assert.equal((await sg('PUT', '/bkt/p', { query: `partNumber=10000&uploadId=${pid}`, body: 'x' })).status, 200);
  assert.equal((await sg('PUT', '/bkt/p', { query: `partNumber=10001&uploadId=${pid}`, body: 'x' })).status, 400);
  const many = Array.from({ length: 10_001 }, (_, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>"x"</ETag></Part>`).join('');
  const tooMany = await sg('POST', '/bkt/p', { query: `uploadId=${pid}`, body: `<CompleteMultipartUpload>${many}</CompleteMultipartUpload>` });
  assert.deepEqual([tooMany.status, code(await text(tooMany)), all(await text(tooMany), 'Message')[0]], [400, 'InvalidRequest', 'at most 10000 parts']);
  for (let i = 1; i < 100; i++) assert.equal((await sg('PUT', `/bk${String(i).padStart(3, '0')}`)).status, 200);
  assert.deepEqual([(await sg('PUT', '/over')).status, code(await text(await sg('PUT', '/over'))), all(await text(await sg('PUT', '/over')), 'Message')[0]], [400, 'TooManyBuckets', 'at most 100 buckets']);
  assert.equal((await sg('PUT', '/bkt/huge', { headers: { 'content-length': String(5 * 1024 ** 3) }, body: 'x' })).status, 200, 'exactly 5 GiB may be declared');
  const big = await sg('PUT', '/bkt/huge2', { headers: { 'content-length': String(5 * 1024 ** 3 + 1) }, body: 'x' });
  assert.deepEqual([big.status, code(await text(big)), all(await text(big), 'MaxSizeAllowed')], [400, 'EntityTooLarge', [String(5 * 1024 ** 3)]]);
  for (let i = 0; i < 998; i++) await sg('POST', '/bkt/many', { query: 'uploads' });
  assert.equal((await sg('POST', '/bkt/many', { query: 'uploads' })).status, 200, 'the thousandth open upload (two were started above)');
  assert.deepEqual([(await sg('POST', '/bkt/many', { query: 'uploads' })).status], [503]);
});

test('uploads that were started at different times are listed by key and then by when they began', async () => {
  let t = NOW.getTime();
  const { s3 } = await setup({ now: () => new Date(t) });
  const start = async (key: string) => {
    t -= 60_000;
    return all(await text(await call(s3, 'POST', `/photos/${key}`, { query: 'uploads', signAs: new Date(t) })), 'UploadId')[0]!;
  };
  const late = await start('same');
  const early = await start('same');
  const other = await start('aaa');
  const listed = await text(await call(s3, 'GET', '/photos', { query: 'uploads', signAs: new Date(t) }));
  assert.deepEqual(all(listed, 'UploadId'), [other, early, late], 'by key, and for the same key by start time, earliest first');
  assert.deepEqual(all(listed, 'Initiated'), [new Date(NOW.getTime() - 180_000).toISOString(), new Date(NOW.getTime() - 120_000).toISOString(), new Date(NOW.getTime() - 60_000).toISOString()]);
});

test('completing an upload: parts are found by their own elements, the clock is cut to the second, and an object it replaces is freed', async () => {
  const { s3, objects } = await setup({ now: () => new Date(NOW.getTime() + 789) });
  await put(s3, 'o', 'old');
  const id = all(await text(await call(s3, 'POST', '/photos/o', { query: 'uploads', signAs: new Date(NOW.getTime() + 789) })), 'UploadId')[0]!;
  const upload = (n: number, body: string) => call(s3, 'PUT', '/photos/o', { query: `partNumber=${n}&uploadId=${id}`, body, signAs: new Date(NOW.getTime() + 789) });
  await upload(1, 'aaaaaa');
  await upload(2, 'bb');
  const e = (b: string) => `"${md5(b)}"`;
  const body = `<CompleteMultipartUpload><Ignored><PartNumber>7</PartNumber></Ignored><Part><ETag>${e('aaaaaa')}</ETag><PartNumber>1</PartNumber></Part><Part><PartNumber>2</PartNumber><Note>x</Note><ETag>${e('bb')}</ETag></Part></CompleteMultipartUpload>`;
  const done = await call(s3, 'POST', '/photos/o', { query: `uploadId=${id}`, body, signAs: new Date(NOW.getTime() + 789) });
  assert.equal(done.status, 200, await text(done));
  assert.equal(await text(await call(s3, 'GET', '/photos/o')), 'aaaaaabb');
  assert.equal(objects.count(), 1, 'the old object and both parts are gone');
  const listed = await text(await call(s3, 'GET', '/photos', { query: 'list-type=2' }));
  assert.deepEqual(all(listed, 'LastModified'), [WHEN], 'a whole second, as for any other write');
  assert.equal((await call(s3, 'HEAD', '/photos/o')).headers['last-modified'], NOW.toUTCString());
  const big = ' '.repeat(2 * 1024 * 1024);
  const id2 = all(await text(await call(s3, 'POST', '/photos/o2', { query: 'uploads' })), 'UploadId')[0]!;
  const padded = await call(s3, 'POST', '/photos/o2', { query: `uploadId=${id2}`, body: `<CompleteMultipartUpload>${big}<Part><PartNumber>1</PartNumber><ETag>"x"</ETag></Part></CompleteMultipartUpload>` });
  assert.deepEqual([padded.status, code(await text(padded))], [400, 'InvalidPart'], 'a document of two megabytes is read, not refused as malformed');
  const huge = await call(s3, 'POST', '/photos/o2', { query: `uploadId=${id2}`, body: ' '.repeat(4 * 1024 * 1024 + 1) });
  assert.deepEqual([huge.status, code(await text(huge)), all(await text(huge), 'Message')[0]], [400, 'EntityTooLarge', 'the request body is larger than 4194304 bytes']);
});

test('a part that arrives after its upload was aborted is not kept', async () => {
  const { s3, objects } = await setup();
  const id = all(await text(await call(s3, 'POST', '/photos/o', { query: 'uploads' })), 'UploadId')[0]!;
  const url = `https://s3.test/photos/o?partNumber=1&uploadId=${id}`;
  const s = sign({ method: 'PUT', url, headers: {} }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'UNSIGNED-PAYLOAD' });
  const body = (async function* () {
    yield Buffer.from('first half ');
    await call(s3, 'DELETE', '/photos/o', { query: `uploadId=${id}` });
    yield Buffer.from('second half');
  })();
  const r = await s3.handle({ method: 'PUT', url, headers: s.headers, body });
  assert.deepEqual([r.status, code(await text(r)), all(await text(r), 'UploadId')], [404, 'NoSuchUpload', [id]]);
  assert.deepEqual(all(await text(r), 'Message'), ['the specified multipart upload does not exist']);
  assert.equal(objects.count(), 0, 'its bytes were thrown away');
});

test('streamed uploads: the declared decoded length must be right, and only a number counts as one', async () => {
  const { s3, objects } = await setup();
  const payload = Buffer.from('twelve bytes');
  const stream = async (name: string, declared: string | undefined, chunk = 5, limit?: number) => {
    const url = `https://s3.test/photos/${name}`;
    const headers: Record<string, string> = { 'content-encoding': 'aws-chunked', ...(declared !== undefined ? { 'x-amz-decoded-content-length': declared } : {}) };
    const s = sign({ method: 'PUT', url, headers, body: payload }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'STREAMING-AWS4-HMAC-SHA256-PAYLOAD' });
    const framed = encodeChunked(payload, s.signature, ALICE.secretAccessKey, s.amzDate, SCOPE, chunk);
    const target = limit === undefined ? s3 : new S3({ objects: memoryObjects(), secretFor: (id) => secrets[id], now: () => NOW, maxObjectBytes: limit });
    if (limit !== undefined) await call(target, 'PUT', '/photos');
    return target.handle({ method: 'PUT', url, headers: s.headers, body: framed });
  };
  assert.equal((await stream('ok', '12')).status, 200);
  assert.equal(await text(await call(s3, 'GET', '/photos/ok')), 'twelve bytes');
  const short = await stream('short', '13');
  assert.ok(short.status >= 400 && short.status < 500, `13 declared, 12 sent: ${short.status}`);
  const long = await stream('long', '11');
  assert.ok(long.status >= 400 && long.status < 500, `11 declared, 12 sent: ${long.status}`);
  const two = await stream('two-digit', '120');
  assert.ok(two.status >= 400 && two.status < 500, `two or more digits count: ${two.status}`);
  assert.equal((await stream('none', undefined)).status, 200, 'with nothing declared there is nothing to compare');
  for (const [i, bad] of ['x12', '12x', '1 2', '-12', '1.2'].entries())
    assert.equal((await stream(`weird-${i}`, bad)).status, 200, `${bad} is not a length, so there is none to compare`);
  assert.equal(objects.count(), 1 + 1 + 5, 'the good one, the one with no length, and the five with none that counts');
  assert.equal((await stream('tight', '12', 1, 12)).status, 200, 'the framing of twelve one-byte chunks fits in what a limit of twelve allows');
  const over = await stream('over', '12', 1, 11);
  assert.equal(over.status, 400);
});

test('XML request bodies are read to their limit and no further, from a buffer or a stream', async () => {
  const { s3 } = await setup();
  const cfg = (n: number) => `<CreateBucketConfiguration>${' '.repeat(n - 55)}</CreateBucketConfiguration>`;
  const make = (name: string, body: Uint8Array | AsyncIterable<Uint8Array>) => {
    const url = `https://s3.test/${name}`;
    const s = sign({ method: 'PUT', url, headers: {} }, ALICE, { now: NOW, ...SCOPE, payloadHash: 'UNSIGNED-PAYLOAD' });
    return s3.handle({ method: 'PUT', url, headers: s.headers, body });
  };
  const limit = 64 * 1024;
  const bytes = (n: number) => new Uint8Array(Buffer.from(cfg(n)));
  assert.equal((await make('exact-one', bytes(limit))).status, 200, 'exactly the limit, as bytes');
  const over = await make('over-one', bytes(limit + 1));
  assert.deepEqual([over.status, code(await text(over)), all(await text(over), 'Message')[0]], [400, 'EntityTooLarge', 'the request body is larger than 65536 bytes']);
  const pieces = (n: number) => (async function* () { const b = Buffer.from(cfg(n)); yield b.subarray(0, 100); yield b.subarray(100); })();
  assert.equal((await make('exact-two', pieces(limit))).status, 200, 'exactly the limit, as a stream');
  const over2 = await make('over-two', pieces(limit + 1));
  assert.deepEqual([over2.status, code(await text(over2)), all(await text(over2), 'Message')[0]], [400, 'EntityTooLarge', 'the request body is larger than 65536 bytes']);
  const loc = (s: string) => `<CreateBucketConfiguration><LocationConstraint>${s}</LocationConstraint></CreateBucketConfiguration>`;
  assert.equal((await make('spaced', Buffer.from(loc('  us-east-1\n')))).status, 200, 'blanks around a region are not part of it');
  assert.equal((await make('second', Buffer.from(`<CreateBucketConfiguration><Other>eu-west-1</Other><LocationConstraint>us-east-1</LocationConstraint></CreateBucketConfiguration>`))).status, 200, 'the constraint is found by its name');
  assert.equal(code(await text(await make('wrong-name', Buffer.from('<Other><LocationConstraint>us-east-1</LocationConstraint></Other>')))), 'MalformedXML');
  assert.deepEqual(all(await text(await make('wrong-name2', Buffer.from('<Other/>'))), 'Message'), ['expected a CreateBucketConfiguration document']);
});

test('delete lists read their parts by name, the root by its name, and say what a Delete document is', async () => {
  const { s3, objects } = await setup();
  await put(s3, 'a', 'a');
  await put(s3, 'b', 'b');
  const del = (body: string) => call(s3, 'POST', '/photos', { query: 'delete', body });
  const deleted = (x: string) => (x.match(/<Deleted>/g) ?? []).length;
  const late = await text(await del('<Delete><Object><Key>a</Key></Object><Quiet>true</Quiet></Delete>'));
  assert.equal(deleted(late), 0, 'Quiet after the objects still counts');
  assert.equal(objects.count(), 1);
  const versioned = await text(await del('<Delete><Object><VersionId>1</VersionId><Key>b</Key></Object></Delete>'));
  assert.equal(deleted(versioned), 1);
  assert.deepEqual(all(versioned, 'Key'), ['b']);
  assert.equal(objects.count(), 0, 'the key is found by its name, not its place');
  const two = await text(await del('<Delete><Object><Key>x</Key></Object><Object><Key>y</Key></Object></Delete>'));
  assert.equal(two, `${DOC}<DeleteResult${NSA}><Deleted><Key>x</Key></Deleted><Deleted><Key>y</Key></Deleted></DeleteResult>`);
  const bad = await text(await del('<Delete><Object><Key>x</Key></Object><Object><Key>a&#x7f;b</Key></Object><Object/></Delete>'));
  assert.equal(bad, `${DOC}<DeleteResult${NSA}><Deleted><Key>x</Key></Deleted><Error><Key>a\x7fb</Key><Code>InvalidArgument</Code><Message>the key is not valid</Message></Error><Error><Key></Key><Code>InvalidArgument</Code><Message>the key is not valid</Message></Error></DeleteResult>`);
});

test('a refusal carries exactly its own extra fields, in order, and is a complete document', async () => {
  const { s3 } = await setup({ minPartBytes: 4 });
  const id = all(await text(await call(s3, 'POST', '/photos/m', { query: 'uploads' })), 'UploadId')[0]!;
  await call(s3, 'PUT', '/photos/m', { query: `partNumber=1&uploadId=${id}`, body: 'abc' });
  await call(s3, 'PUT', '/photos/m', { query: `partNumber=2&uploadId=${id}`, body: 'abcd' });
  const r = await call(s3, 'POST', '/photos/m', { query: `uploadId=${id}`, body: `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"${md5('abc')}"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"${md5('abcd')}"</ETag></Part></CompleteMultipartUpload>` });
  const rid = r.headers['x-amz-request-id']!;
  assert.equal(await text(r), `${DOC}<Error><Code>EntityTooSmall</Code><Message>your proposed upload is smaller than the minimum allowed size</Message><ProposedSize>3</ProposedSize><MinSizeAllowed>4</MinSizeAllowed><PartNumber>1</PartNumber><Resource>/photos/m</Resource><RequestId>${rid}</RequestId></Error>`);
  assert.deepEqual([r.headers['content-type'], r.headers['content-length']], ['application/xml', String(r.body!.length)]);
});

test('bucket names that look like addresses are refused whatever the numbers are', () => {
  for (const n of ['1.2.30.4', '1.2.3.40', '10.20.30.40', '255.255.255.255', '0.0.0.0', '1.22.3.4', '11.2.3.4'])
    assert.equal(validBucketName(n), false, n);
  for (const n of ['1.2.3', '1.2.3.4.5', '1.2.3.x', 'a.2.3.4', '1.2.3.4a'])
    assert.equal(validBucketName(n), n !== 'a.2.3.4' || true, n);
});

test('a tag that only looks weak is not read as one', async () => {
  const { s3 } = await setup();
  const etag = (await put(s3, 'c', 'content')).headers['etag']!;
  const bare = etag.slice(1, -1);
  const get = (v: string) => call(s3, 'GET', '/photos/c', { headers: { 'if-none-match': v } });
  assert.equal((await get(`W/${etag}`)).status, 304);
  assert.equal((await get(`"W/${bare}"`)).status, 200, 'a W/ inside the quotes is part of the tag');
  assert.equal((await get(`x${etag}`)).status, 200);
  assert.equal((await get(`${etag}x`)).status, 200);
  assert.equal((await get(`  ${etag}  `)).status, 304, 'blanks around a tag are not part of it');
  assert.equal((await get(`"${bare}`)).status, 200, 'a lone quote is not a tag');
  assert.equal((await get(`${bare}"`)).status, 200);
  assert.equal((await get(bare)).status, 304, 'quotes are optional');
});

test('the last of S3’s wording and extra fields: names, methods, metadata, hashes and what is missing', async () => {
  const { s3, objects } = await setup();
  const msg = async (r: Promise<S3Response>) => all(await text(await r), 'Message')[0];
  const field = async (r: Promise<S3Response>, name: string) => all(await text(await r), name);
  await put(s3, 'r', 'data', { 'content-type': 'text/plain' });
  assert.equal(await msg(call(s3, 'PATCH', '/')), 'the method is not allowed on the service');
  assert.equal(await msg(call(s3, 'PATCH', '/photos')), 'the method is not allowed on a bucket');
  assert.equal(await msg(call(s3, 'PATCH', '/photos/r', { query: 'uploadId=nope' })), 'the specified multipart upload does not exist');
  assert.equal(await msg(call(s3, 'PUT', '/photos/c%01', { body: 'x' })), 'a key is 1 to 1024 UTF-8 bytes without control characters');
  assert.deepEqual(await field(call(s3, 'PUT', '/photos'), 'BucketName'), ['photos']);
  await call(s3, 'PUT', '/theirs', { creds: BOB });
  assert.deepEqual(await field(call(s3, 'PUT', '/theirs'), 'BucketName'), ['theirs']);
  assert.equal(await msg(call(s3, 'DELETE', '/photos')), 'the bucket you tried to delete is not empty');
  assert.equal(await msg(call(s3, 'GET', '/photos/none')), 'the specified key does not exist');
  assert.deepEqual(await field(call(s3, 'GET', '/photos/none'), 'Key'), ['none']);
  assert.deepEqual(await field(call(s3, 'GET', '/photos/r', { query: 'response-expires=%00x' }), 'Code'), ['InvalidArgument']);
  assert.equal(await msg(call(s3, 'GET', '/photos/r', { query: 'response-expires=%C3%A9' })), 'response-expires must be printable ASCII');
  assert.equal(await msg(put(s3, 'm', 'x', { 'x-amz-meta-k': 'é' })), 'the value of x-amz-meta-k must be printable ASCII');
  assert.equal(await msg(put(s3, 'm', 'x', { 'x-amz-meta-k': 'v'.repeat(2048) })), 'user metadata is limited to 2 KB');
  assert.equal(await msg(put(s3, 'm', 'x', { 'cache-control': 'é' })), 'cache-control must be printable ASCII of at most 1024 characters');
  assert.equal(await msg(put(s3, 'm', 'x', { 'content-type': 'é' })), 'content-type must be printable ASCII');
  assert.equal(await msg(put(s3, 'm', 'x', { 'if-match': '"no"' })), 'at least one of the preconditions you specified did not hold');
  assert.equal(await msg(put(s3, 'r', 'x', { 'if-unmodified-since': new Date(NOW.getTime() - 5000).toUTCString() })), 'at least one of the preconditions you specified did not hold');
  assert.equal(await msg(put(s3, 'r', 'x', { 'if-none-match': '*' })), 'at least one of the preconditions you specified did not hold');
  assert.equal((await put(s3, 'plain', 'x')).headers['content-length'], '0');
  const swapped = sign({ method: 'PUT', url: 'https://s3.test/photos/h', headers: {}, body: 'signed body' }, ALICE, { now: NOW, ...SCOPE });
  const lie = await s3.handle({ method: 'PUT', url: 'https://s3.test/photos/h', headers: swapped.headers, body: Buffer.from('another body') });
  assert.deepEqual([lie.status, code(await text(lie)), all(await text(lie), 'Message')[0]], [400, 'XAmzContentSHA256Mismatch', 'the provided x-amz-content-sha256 does not match what was computed']);
  const lossy = new S3({ objects: { ...objects, put: objects.put, size: objects.size, delete: objects.delete, compose: objects.compose, get: async (k) => objects.get(`${k}-gone`) }, secretFor: (id) => secrets[id], now: () => NOW });
  await call(lossy, 'PUT', '/photos');
  await call(lossy, 'PUT', '/photos/k', { body: 'data' });
  assert.equal(await msg(call(lossy, 'GET', '/photos/k')), 'the stored bytes are missing');
});

test('copying: a source bucket with a one-letter name is looked up, and the same key in another bucket is not a copy onto itself', async () => {
  const { s3 } = await setup();
  await call(s3, 'PUT', '/second');
  await put(s3, 'same.txt', 'one');
  const missing = await call(s3, 'PUT', '/photos/x', { headers: { 'x-amz-copy-source': '/a/k' } });
  assert.deepEqual([missing.status, code(await text(missing))], [404, 'NoSuchBucket'], 'a short name is a name, the bucket is just not there');
  const across = await call(s3, 'PUT', '/second/same.txt', { headers: { 'x-amz-copy-source': '/photos/same.txt' } });
  assert.equal(across.status, 200, 'same key, other bucket: an ordinary copy');
  assert.equal(await text(await call(s3, 'GET', '/second/same.txt')), 'one');
  const onto = await call(s3, 'PUT', '/second/same.txt', { headers: { 'x-amz-copy-source': '/second/same.txt' } });
  assert.deepEqual([onto.status, code(await text(onto))], [400, 'InvalidRequest']);
});

test('what a client is told about an unsupported or malformed upload part call, and about objects with several prefixes in one list', async () => {
  const { s3 } = await setup();
  const id = all(await text(await call(s3, 'POST', '/photos/m', { query: 'uploads' })), 'UploadId')[0]!;
  const cp = await call(s3, 'PUT', '/photos/m', { query: `partNumber=1&uploadId=${id}`, headers: { 'x-amz-copy-source': '/photos/m' } });
  assert.deepEqual([cp.status, code(await text(cp))], [501, 'NotImplemented']);
  const odd = await call(s3, 'PATCH', '/photos/m', { query: `uploadId=${id}` });
  assert.deepEqual([odd.status, code(await text(odd)), all(await text(odd), 'Message')[0]], [405, 'MethodNotAllowed', 'the method is not allowed here']);
  for (const k of ['a/1', 'b/1', 'c/1', 'c/2', 'd']) await put(s3, k, 'x');
  const l = await text(await call(s3, 'GET', '/photos', { query: 'delimiter=/' }));
  assert.match(l, /<CommonPrefixes><Prefix>a\/<\/Prefix><\/CommonPrefixes><CommonPrefixes><Prefix>b\/<\/Prefix><\/CommonPrefixes><CommonPrefixes><Prefix>c\/<\/Prefix><\/CommonPrefixes><\/ListBucketResult>$/);
  const items = await text(await call(s3, 'GET', '/photos', { query: 'prefix=c/' }));
  assert.equal((items.match(/<\/Contents><Contents>/g) ?? []).length, 1, 'two entries sit side by side with nothing between');
});
