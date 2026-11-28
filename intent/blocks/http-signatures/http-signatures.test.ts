import assert from 'node:assert/strict';
import { createHmac, createSecretKey, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
import {
  NonceCache, SignatureError, cachedResolver, checkDigests, contentDigest, digestHeader, isPrivateAddress, keyDocumentUrl, lower, parseCavage, parseSignatureInput, signCavage, signRequest, signRfc9421, signatureBase, verify,
  type Alg, type ErrorCode, type Req, type VerificationKey,
} from './index.ts';

// Keys are made when the tests run; none are written down.
const ed = generateKeyPairSync('ed25519');
const ed2 = generateKeyPairSync('ed25519');
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const ec384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
const secret = randomBytes(32);

const T0 = Date.parse('2024-05-01T12:00:00Z');
const now = () => T0;
const KEY_ID = 'https://remote.example/users/ana#main-key';
const body = '{"type":"Create","id":"https://remote.example/a/1"}';
const post = (extra: Record<string, string> = {}): Req => ({ method: 'POST', url: 'https://local.example/inbox?x=1', headers: { 'content-type': 'application/activity+json', ...extra }, body });
const withHeaders = (r: Req, add: Record<string, string>): Req => ({ ...r, headers: { ...r.headers, ...add } });
const keys = (alg: Alg, key: KeyObject | Uint8Array, id = KEY_ID) => async (k: string): Promise<VerificationKey | undefined> => (k === id ? { key, alg, owner: 'https://remote.example/users/ana' } : undefined);
const fails = async (p: Promise<unknown>, code: ErrorCode) => assert.rejects(p, (e) => e instanceof SignatureError && e.code === code, code);
const base = { now } as const;

// ------------------------------------------------------------ digests

test('digest headers use the two spellings: SHA-256=base64 and sha-256=:base64:', () => {
  assert.equal(digestHeader(''), 'SHA-256=47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
  assert.equal(contentDigest(''), 'sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:');
  assert.match(digestHeader('hi', 'sha-512'), /^SHA-512=[A-Za-z0-9+/]{86}==$/);
  assert.equal(digestHeader('abc'), digestHeader(new TextEncoder().encode('abc')));
});

test('a digest that is present must match the body; unknown algorithms are skipped but cannot be all there is', () => {
  assert.deepEqual(checkDigests({ Digest: digestHeader(body) }, body), ['sha-256']);
  assert.deepEqual(checkDigests({ 'Content-Digest': contentDigest(body, 'sha-512') }, body), ['sha-512']);
  assert.deepEqual(checkDigests({ Digest: `MD5=zzzz, ${digestHeader(body)}` }, body), ['sha-256']);
  assert.deepEqual(checkDigests({}, body), []);
  assert.throws(() => checkDigests({ Digest: digestHeader(body) }, `${body} `), (e) => e instanceof SignatureError && e.code === 'digest');
  assert.throws(() => checkDigests({ 'content-digest': contentDigest('x') }, body), (e) => e instanceof SignatureError && e.code === 'digest');
  assert.throws(() => checkDigests({ Digest: 'MD5=abcd' }, body), (e) => e instanceof SignatureError && e.code === 'digest');
  assert.throws(() => checkDigests({ Digest: 'nonsense' }, body), (e) => e instanceof SignatureError && e.code === 'malformed');
  assert.throws(() => checkDigests({ 'content-digest': 'sha-256=abc' }, body), (e) => e instanceof SignatureError && e.code === 'malformed');
});

// ------------------------------------------------------------ draft-cavage

test('a cavage signature made with signRequest verifies, for Ed25519 and RSA, and says who signed', async () => {
  for (const [alg, pair] of [['ed25519', ed], ['rsa-v1_5-sha256', rsa]] as const) {
    const req = post();
    const added = signRequest(req, { keyId: KEY_ID, key: pair.privateKey, alg, dialect: 'cavage', now });
    assert.ok(added.date && added.digest && added.host === 'local.example');
    const v = await verify(withHeaders(req, added), { ...base, resolve: keys(alg, pair.publicKey) });
    assert.deepEqual([v.dialect, v.keyId, v.alg, v.owner], ['cavage', KEY_ID, alg, 'https://remote.example/users/ana']);
    assert.deepEqual(v.covered, ['(request-target)', 'host', 'date', 'digest']);
  }
});

test('the signing string uses the lower case method and the path with its query', async () => {
  const req = withHeaders(post(), { host: 'local.example', date: new Date(T0).toUTCString(), digest: digestHeader(body) });
  const sig = signCavage(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519' });
  assert.match(sig, /^keyId="https:\/\/remote\.example\/users\/ana#main-key",algorithm="hs2019",headers="\(request-target\) host date digest",signature="[A-Za-z0-9+/=]+"$/);
  const moved = { ...withHeaders(req, { signature: sig }), url: 'https://local.example/inbox?x=2' };
  await fails(verify(moved, { ...base, resolve: keys('ed25519', ed.publicKey) }), 'bad-signature');
  await verify(withHeaders(req, { signature: sig }), { ...base, resolve: keys('ed25519', ed.publicKey) });
});

test('changing the body, a signed header, or the path breaks the signature or the digest', async () => {
  const req = post();
  const ok = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'cavage', now }));
  const opts = { ...base, resolve: keys('ed25519', ed.publicKey) };
  await verify(ok, opts);
  await fails(verify({ ...ok, body: `${body} ` }, opts), 'digest');
  await fails(verify(withHeaders(ok, { date: new Date(T0 + 1000).toUTCString() }), opts), 'bad-signature');
  await fails(verify({ ...ok, url: 'https://local.example/other' }, opts), 'bad-signature');
  await fails(verify({ ...ok, method: 'PUT' }, opts), 'bad-signature');
  const { signature, ...rest } = ok.headers;
  void signature;
  await fails(verify({ ...ok, headers: rest }, opts), 'missing');
});

test('a signature by another key, or for a key nobody knows, is refused', async () => {
  const req = post();
  const ok = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'cavage', now }));
  await fails(verify(ok, { ...base, resolve: keys('ed25519', ed2.publicKey) }), 'bad-signature');
  await fails(verify(ok, { ...base, resolve: keys('ed25519', ed.publicKey, 'https://other.example/k') }), 'unknown-key');
});

test('the key decides the algorithm: a signature that names a different one is refused, and a legacy name must match the key', async () => {
  const req = withHeaders(post(), { host: 'local.example', date: new Date(T0).toUTCString(), digest: digestHeader(body) });
  const asRsa = signCavage(req, { keyId: KEY_ID, key: rsa.privateKey, alg: 'rsa-v1_5-sha256', algorithmName: 'rsa-sha256' });
  await verify(withHeaders(req, { signature: asRsa }), { ...base, resolve: keys('rsa-v1_5-sha256', rsa.publicKey) });
  await fails(verify(withHeaders(req, { signature: asRsa }), { ...base, resolve: keys('ed25519', ed.publicKey) }), 'alg');
  await fails(verify(withHeaders(req, { signature: asRsa.replace('rsa-sha256', 'rsa-sha1') }), { ...base, resolve: keys('rsa-v1_5-sha256', rsa.publicKey) }), 'alg');
  assert.throws(() => signCavage(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', algorithmName: 'rsa-sha256' }), (e) => e instanceof SignatureError && e.code === 'alg');
});

test('the Signature header is parsed strictly', () => {
  const p = parseCavage('keyId="k",algorithm="hs2019",created=1700000000,headers="(request-target) (created) host",signature="YWJj"');
  assert.deepEqual([p.keyId, p.created, p.headers], ['k', 1700000000, ['(request-target)', '(created)', 'host']]);
  assert.deepEqual(parseCavage('keyId="k",signature="YQ=="').headers, ['date']);
  for (const bad of ['keyId="a",keyId="b",signature="x"', 'signature="x"', 'keyId="k"', 'keyId=k,signature="x"', 'keyId="k",signature="x",headers="a a"', 'keyId="k",signature="x",created=12x', 'keyId="k,signature="x"', 'keyId="k",signature="x",headers=""']) {
    assert.throws(() => parseCavage(bad), (e) => e instanceof SignatureError && e.code === 'malformed', bad);
  }
});

test('time limits: five minutes of skew either way, a maximum age, and expires', async () => {
  const mk = (at: number, extra: Parameters<typeof signRequest>[1] extends infer _ ? Record<string, unknown> : never = {}) => {
    const r = post();
    void extra;
    return withHeaders(r, signRequest(r, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'cavage', now: () => at }));
  };
  const opts = { resolve: keys('ed25519', ed.publicKey) };
  await verify(mk(T0 - 299_000), { ...opts, now });
  await verify(mk(T0 + 299_000), { ...opts, now });
  await fails(verify(mk(T0 + 301_000), { ...opts, now }), 'skew');
  await fails(verify(mk(T0 - 3_901_000), { ...opts, now }), 'expired');
  await verify(mk(T0 - 3_000_000), { ...opts, now, maxAgeSeconds: 3600 });
  await fails(verify(mk(T0 - 100_000), { ...opts, now, maxAgeSeconds: 60, skewSeconds: 10 }), 'expired');
  await fails(verify(mk(T0 + 20_000), { ...opts, now, skewSeconds: 10 }), 'skew');
  // an explicit expiry
  const r = withHeaders(post(), { host: 'local.example', date: new Date(T0 - 1000).toUTCString(), digest: digestHeader(body) });
  const exp = signCavage(r, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', headers: ['(request-target)', 'host', 'date', 'digest', '(expires)'], created: Math.floor(T0 / 1000) - 10, expires: Math.floor(T0 / 1000) + 100 });
  await verify(withHeaders(r, { signature: exp }), { ...opts, now });
  await verify(withHeaders(r, { signature: exp }), { ...opts, now: () => T0 + 350_000 }); // past expiry, within the skew
  await fails(verify(withHeaders(r, { signature: exp }), { ...opts, now: () => T0 + 450_000 }), 'expired');
});

test('policy: the target, host, a time and the digest of a body must be signed unless the caller turns that off', async () => {
  const full = withHeaders(post(), { host: 'local.example', date: new Date(T0).toUTCString(), digest: digestHeader(body) });
  const sign = (headers: string[]) => withHeaders(full, { signature: signCavage(full, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', headers }) });
  const opts = { ...base, resolve: keys('ed25519', ed.publicKey) };
  await verify(sign(['(request-target)', 'host', 'date', 'digest']), opts);
  await fails(verify(sign(['host', 'date', 'digest']), opts), 'policy'); // no target
  await fails(verify(sign(['(request-target)', 'date', 'digest']), opts), 'policy'); // no host
  await fails(verify(sign(['(request-target)', 'host', 'digest']), opts), 'policy'); // no time
  await fails(verify(sign(['(request-target)', 'host', 'date']), opts), 'policy'); // digest not covered
  await verify(sign(['(request-target)', 'host', 'date']), { ...opts, lax: true });
  await fails(verify(sign(['(request-target)', 'host', 'date', 'digest']), { ...opts, require: ['content-type'] }), 'policy');
  await fails(verify(sign(['(request-target)', 'host', 'date', 'digest']), { ...opts, dialects: ['rfc9421'] }), 'policy');
  await fails(verify(post(), opts), 'missing');
});

// ------------------------------------------------------------ RFC 9421

test('Signature-Input is parsed into components, parameters and the serialised inner list', () => {
  const [a] = parseSignatureInput('sig1=("@method" "@authority" "@query-param";name="q" "content-digest");created=1700000000;keyid="k1";alg="ed25519";nonce="n1";tag="fed"');
  assert.deepEqual(a?.components.map((c) => c.name), ['@method', '@authority', '@query-param', 'content-digest']);
  assert.deepEqual(a?.components[2]?.params, [['name', 'q']]);
  assert.deepEqual([a?.created, a?.keyid, a?.alg, a?.nonce, a?.tag], [1700000000, 'k1', 'ed25519', 'n1', 'fed']);
  assert.equal(a?.serialised, '("@method" "@authority" "@query-param";name="q" "content-digest");created=1700000000;keyid="k1";alg="ed25519";nonce="n1";tag="fed"');
  assert.deepEqual(parseSignatureInput('a=("x");keyid="1", b=("y");keyid="2"').map((s) => s.label), ['a', 'b']);
  assert.deepEqual(parseSignatureInput('a=();created=5')[0]?.components, []);
  for (const bad of ['', 'sig1', 'sig1=("A")', 'sig1=("a" "a")', 'sig1=(a)', 'sig1=("a");created="x"', 'a=("x"), a=("y")', 'sig1=("a")junk', 'sig1=("a";created=1;created=2)', 'sig1=("a"']) {
    assert.throws(() => parseSignatureInput(bad), (e) => e instanceof SignatureError && e.code === 'malformed', bad);
  }
});

test('every algorithm signs and verifies in RFC 9421, and the result names the key', async () => {
  const cases: [Alg, KeyObject | Uint8Array, KeyObject | Uint8Array][] = [
    ['ed25519', ed.privateKey, ed.publicKey],
    ['rsa-v1_5-sha256', rsa.privateKey, rsa.publicKey],
    ['rsa-pss-sha512', rsa.privateKey, rsa.publicKey],
    ['ecdsa-p256-sha256', ec.privateKey, ec.publicKey],
    ['ecdsa-p384-sha384', ec384.privateKey, ec384.publicKey],
    ['hmac-sha256', secret, secret],
  ];
  for (const [alg, priv, pub] of cases) {
    const req = post();
    const added = signRequest(req, { keyId: KEY_ID, key: priv, alg, dialect: 'rfc9421', now });
    assert.ok(added['content-digest'] && added['signature-input']?.includes(`alg="${alg}"`) && added.signature?.startsWith('sig1=:'));
    const v = await verify(withHeaders(req, added), { ...base, resolve: keys(alg, pub) });
    assert.deepEqual([v.dialect, v.alg, v.created], ['rfc9421', alg, Math.floor(T0 / 1000)], alg);
    assert.deepEqual(v.covered, ['@method', '@authority', '@path', '@query', 'content-digest']);
  }
});

test('the signature base lists each component then the parameters, with derived values as the spec defines them', () => {
  const req: Req = { method: 'post', url: 'https://Example.COM:8443/foo/bar?param=Value&Pet=dog', headers: { 'Content-Type': ' application/json ', 'X-Multi': ['a', 'b'] } };
  const p = parseSignatureInput('s=("@method" "@target-uri" "@authority" "@scheme" "@request-target" "@path" "@query" "@query-param";name="Pet" "content-type" "x-multi");created=1')[0]!;
  assert.equal(
    signatureBase(req, p),
    ['"@method": POST', '"@target-uri": https://Example.COM:8443/foo/bar?param=Value&Pet=dog', '"@authority": example.com:8443', '"@scheme": https', '"@request-target": /foo/bar?param=Value&Pet=dog', '"@path": /foo/bar', '"@query": ?param=Value&Pet=dog', '"@query-param";name="Pet": dog', '"content-type": application/json', '"x-multi": a, b', `"@signature-params": ${p.serialised}`].join('\n'),
  );
  const empty = parseSignatureInput('s=("@query" "@path")')[0]!;
  assert.equal(signatureBase({ method: 'GET', url: 'https://a.example', headers: {} }, empty), '"@query": ?\n"@path": /\n"@signature-params": ("@query" "@path")');
  assert.throws(() => signatureBase(req, parseSignatureInput('s=("@query-param";name="nope")')[0]!), (e) => e instanceof SignatureError && e.code === 'missing');
  assert.throws(() => signatureBase(req, parseSignatureInput('s=("x-absent")')[0]!), (e) => e instanceof SignatureError && e.code === 'missing');
  assert.throws(() => signatureBase(req, parseSignatureInput('s=("@status")')[0]!), (e) => e instanceof SignatureError && e.code === 'malformed');
});

test('a relative target needs a Host header and uses it', () => {
  const p = parseSignatureInput('s=("@authority" "@target-uri")')[0]!;
  assert.equal(signatureBase({ method: 'GET', url: '/a?b=1', headers: { Host: 'x.example' } }, p), '"@authority": x.example\n"@target-uri": https://x.example/a?b=1\n"@signature-params": ("@authority" "@target-uri")');
  assert.throws(() => signatureBase({ method: 'GET', url: '/a', headers: {} }, p), (e) => e instanceof SignatureError && e.code === 'missing');
});

test('RFC 9421 verification catches a changed method, path, query, body and signed header', async () => {
  const req = post({ date: new Date(T0).toUTCString() });
  const comps = ['@method', '@authority', '@path', '@query', 'content-digest', 'content-type'];
  const withDigest = withHeaders(req, { 'content-digest': contentDigest(body) });
  const r = signRfc9421(withDigest, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', components: comps, created: Math.floor(T0 / 1000) });
  const ok = withHeaders(withDigest, { 'signature-input': r.signatureInput, signature: r.signature });
  const opts = { ...base, resolve: keys('ed25519', ed.publicKey) };
  await verify(ok, opts);
  await fails(verify({ ...ok, method: 'PUT' }, opts), 'bad-signature');
  await fails(verify({ ...ok, url: 'https://local.example/inbox?x=2' }, opts), 'bad-signature');
  await fails(verify({ ...ok, url: 'https://local.example/inbox2?x=1' }, opts), 'bad-signature');
  await fails(verify({ ...ok, url: 'https://evil.example/inbox?x=1' }, opts), 'bad-signature');
  await fails(verify(withHeaders(ok, { 'content-type': 'text/plain' }), opts), 'bad-signature');
  await fails(verify({ ...ok, body: `${body}!` }, opts), 'digest');
  await fails(verify(withHeaders(ok, { 'signature-input': r.signatureInput.replace('ed25519', 'rsa-pss-sha512') }), opts), 'alg');
  await fails(verify(withHeaders(ok, { 'signature-input': r.signatureInput.replace(`created=${Math.floor(T0 / 1000)}`, `created=${Math.floor(T0 / 1000) + 1}`) }), opts), 'bad-signature');
});

test('a body needs a covered digest; created or a signed date is needed; method and target are needed', async () => {
  const opts = { ...base, resolve: keys('ed25519', ed.publicKey) };
  const go = (components: string[], extra: Record<string, string> = {}, created: number | null = Math.floor(T0 / 1000)) => {
    const req = withHeaders(post({ date: new Date(T0).toUTCString(), 'content-digest': contentDigest(body) }), extra);
    const r = signRfc9421(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', components, ...(created !== null ? { created } : {}) });
    return verify(withHeaders(req, { 'signature-input': r.signatureInput, signature: r.signature }), opts);
  };
  await go(['@method', '@path', '@authority', 'content-digest']);
  await fails(go(['@method', '@path', '@authority']), 'policy');
  await fails(go(['@path', '@authority', 'content-digest']), 'policy');
  await fails(go(['@method', '@authority', 'content-digest']), 'policy');
  await fails(go(['@method', '@path', 'content-digest']), 'policy');
  await fails(go(['@method', '@path', '@authority', 'content-digest'], {}, null), 'policy');
  await go(['@method', '@path', '@authority', 'content-digest', 'date'], {}, null);
  await fails(go(['@method', '@path', '@authority', 'content-digest'], { 'content-digest': contentDigest('x') }), 'digest');
});

test('several signatures: one good one is enough, and the label is matched to its signature', async () => {
  const req = post();
  const a = signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'rfc9421', now });
  const withA = withHeaders(req, a);
  const proxy = signRfc9421(withA, { keyId: 'https://proxy.example/k', key: ed2.privateKey, alg: 'ed25519', label: 'proxy', components: ['@method', '@authority', '@path', 'content-digest'], created: Math.floor(T0 / 1000) });
  const both = withHeaders(withA, { 'signature-input': `${a['signature-input']}, ${proxy.signatureInput}`, signature: `${a.signature}, ${proxy.signature}` });
  const only = (id: string, k: KeyObject) => async (x: string) => (x === id ? { key: k, alg: 'ed25519' as const } : undefined);
  assert.equal((await verify(both, { ...base, resolve: only('https://proxy.example/k', ed2.publicKey) })).keyId, 'https://proxy.example/k');
  assert.equal((await verify(both, { ...base, resolve: only(KEY_ID, ed.publicKey) })).keyId, KEY_ID);
  await fails(verify(withHeaders(both, { signature: a.signature as string }), { ...base, resolve: only('https://proxy.example/k', ed2.publicKey) }), 'malformed');
  const tagged = signRfc9421(withA, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', components: ['@method', '@authority', '@path', 'content-digest'], created: Math.floor(T0 / 1000), tag: 'fed' });
  const t = withHeaders(withA, { 'signature-input': tagged.signatureInput, signature: tagged.signature });
  await verify(t, { ...base, resolve: only(KEY_ID, ed.publicKey), tag: 'fed' });
  await fails(verify(t, { ...base, resolve: only(KEY_ID, ed.publicKey), tag: 'other' }), 'policy');
});

test('replays are refused when a nonce cache is given', async () => {
  const req = post();
  const ok = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'rfc9421', now }));
  const nonces = new NonceCache({ now });
  const opts = { ...base, resolve: keys('ed25519', ed.publicKey), nonces };
  await verify(ok, opts);
  await fails(verify(ok, opts), 'replay');
  const later = new NonceCache({ now: () => T0 + 10_000_000 });
  assert.equal(later.claim('a', 1000), true);
  assert.equal(later.claim('a', 1000), false);
});

test('RFC 9421 time rules match the cavage ones', async () => {
  const opts = { resolve: keys('ed25519', ed.publicKey) };
  const at = (t: number) => {
    const req = post();
    return withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'rfc9421', now: () => t, expiresInSeconds: 60 }));
  };
  await verify(at(T0), { ...opts, now });
  await fails(verify(at(T0 + 400_000), { ...opts, now }), 'skew');
  await fails(verify(at(T0 - 400_000), { ...opts, now }), 'expired'); // expires 60 s after creation, 340 s ago, more than the skew
  await verify(at(T0 - 200_000), { ...opts, now });
});

// ------------------------------------------------------------ keys

test('a key id may only lead to a public https address, and the fragment is dropped', () => {
  assert.equal(keyDocumentUrl('https://mastodon.example/users/ana#main-key'), 'https://mastodon.example/users/ana');
  assert.equal(keyDocumentUrl('https://a.example/actor?x=1'), 'https://a.example/actor?x=1');
  assert.equal(keyDocumentUrl('https://a.example/actor', { allowHosts: ['A.example'] }), 'https://a.example/actor');
  for (const bad of ['http://a.example/k', 'ftp://a.example/k', 'https://user:pw@a.example/k', 'https://localhost/k', 'https://x.localhost/k', 'https://intranet/k', 'https://printer.local/k', 'https://127.0.0.1/k', 'https://10.0.0.5/k', 'https://192.168.1.1/k', 'https://169.254.169.254/latest', 'https://[::1]/k', 'https://[fd00::1]/k', 'https://2130706433/k', 'https://a.example:8080/k', 'not a url', 'https://[::ffff:127.0.0.1]/k']) {
    assert.throws(() => keyDocumentUrl(bad), (e) => e instanceof SignatureError && e.code === 'key-url', bad);
  }
  assert.throws(() => keyDocumentUrl('https://b.example/k', { allowHosts: ['a.example'] }), /not an allowed key host/);
  assert.equal(keyDocumentUrl('http://a.example/k', { allowHttp: true }), 'http://a.example/k');
  assert.equal(isPrivateAddress('172.15.0.1'), false);
  assert.equal(isPrivateAddress('172.16.0.1'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
});

test('the key cache fetches once, remembers misses for a shorter time, and shares one fetch among simultaneous requests', async () => {
  let t = 0;
  let fetched = 0;
  let gate: () => void = () => undefined;
  const wait = new Promise<void>((r) => (gate = r));
  const r = cachedResolver(async (id) => {
    fetched++;
    await wait;
    return id.includes('known') ? { key: ed.publicKey, alg: 'ed25519' } : undefined;
  }, { now: () => t, ttlMs: 1000, negativeTtlMs: 100 });
  const [a, b] = [r('known'), r('known')];
  gate();
  assert.deepEqual([(await a)?.alg, (await b)?.alg], ['ed25519', 'ed25519']);
  assert.equal(fetched, 1);
  await r('known');
  assert.equal(fetched, 1);
  await r('missing');
  await r('missing');
  assert.equal(fetched, 2);
  t = 150;
  await r('missing');
  assert.equal(fetched, 3);
  await r('known');
  assert.equal(fetched, 3);
  t = 1200;
  await r('known');
  assert.equal(fetched, 4);
  await r('known', { fresh: true });
  assert.equal(fetched, 5);
  assert.equal(r.size(), 2);
  r.clear();
  assert.equal(r.size(), 0);
});

test('a rotated key is picked up: a failed check retries once with a fresh key, but a forged signature is still refused', async () => {
  const req = post();
  const signed = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ed2.privateKey, alg: 'ed25519', dialect: 'cavage', now }));
  let current: KeyObject = ed.publicKey; // the cache still has the old key
  let fetches = 0;
  const r = cachedResolver(async () => ({ key: current, alg: 'ed25519' }), { now: () => 0 });
  await r(KEY_ID); // warm
  current = ed2.publicKey; // the owner rotated
  const counted: typeof r = Object.assign(async (id: string, o?: { fresh?: boolean }) => (fetches++, r(id, o)), { size: r.size, clear: r.clear });
  assert.equal((await verify(signed, { ...base, resolve: counted })).keyId, KEY_ID);
  assert.equal(fetches, 2);
  const forged = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: rsa.privateKey, alg: 'rsa-v1_5-sha256', dialect: 'cavage', now }));
  fetches = 0;
  await fails(verify(forged, { ...base, resolve: counted }), 'bad-signature');
  assert.equal(fetches, 2); // one look, one fresh look, then refused
});

test('keys are checked: weak RSA, wrong curve, wrong type, short or wrong-kind HMAC secrets', async () => {
  const weak = generateKeyPairSync('rsa', { modulusLength: 1024 });
  const req = post();
  const code = (f: () => unknown) => assert.throws(f, (e) => e instanceof SignatureError && e.code === 'key');
  code(() => signRequest(req, { keyId: KEY_ID, key: weak.privateKey, alg: 'rsa-v1_5-sha256', dialect: 'cavage', now }));
  code(() => signRequest(req, { keyId: KEY_ID, key: ec.privateKey, alg: 'ecdsa-p384-sha384', dialect: 'cavage', now }));
  code(() => signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'rsa-pss-sha512', dialect: 'rfc9421', now }));
  code(() => signRequest(req, { keyId: KEY_ID, key: rsa.privateKey, alg: 'ed25519', dialect: 'rfc9421', now }));
  code(() => signRequest(req, { keyId: KEY_ID, key: randomBytes(8), alg: 'hmac-sha256', dialect: 'cavage', now }));
  code(() => signRequest(req, { keyId: KEY_ID, key: new Uint8Array(32), alg: 'ed25519', dialect: 'cavage', now }));
  code(() => signRequest(req, { keyId: KEY_ID, key: ed.publicKey, alg: 'ed25519', dialect: 'cavage', now }));
  const ok = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ec.privateKey, alg: 'ecdsa-p256-sha256', dialect: 'cavage', now }));
  await fails(verify(ok, { ...base, resolve: keys('ecdsa-p256-sha256', weak.publicKey) }), 'key');
  await verify(ok, { ...base, resolve: keys('ecdsa-p256-sha256', ec.publicKey) });
});

test('a garbage signature value is a wrong signature, not a crash', async () => {
  const req = post();
  const ok = withHeaders(req, signRequest(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', dialect: 'cavage', now }));
  const opts = { ...base, resolve: keys('ed25519', ed.publicKey) };
  const bad = (sig: string) => withHeaders(ok, { signature: (ok.headers.signature as string).replace(/signature="[^"]*"/, `signature="${sig}"`) });
  await fails(verify(bad('AAAA'), opts), 'bad-signature');
  await fails(verify(bad(''), opts), 'malformed');
  await fails(verify(bad('not base64!'), opts), 'malformed');
});

// ------------------------------------------------------------ survivors closed by the night crew
// Each case below is a hostile or edge input with the exact outcome a receiver must give.

const errs = (f: () => unknown, code: ErrorCode, re: RegExp) => assert.throws(f, (e) => e instanceof SignatureError && e.code === code && re.test(e.message), `${code} ${re}`);
const failsWith = async (p: Promise<unknown>, code: ErrorCode, re: RegExp) => assert.rejects(p, (e) => e instanceof SignatureError && e.code === code && re.test(e.message), `${code} ${re}`);
const hkey = randomBytes(32);
const hmacOf = (text: string) => createHmac('sha256', hkey).update(text).digest('base64');
const sigParam = (header: string) => /signature="([^"]*)"/.exec(header)![1]!;
const hostReq = (extra: Record<string, string> = {}, o: Partial<Req> = {}): Req => ({ method: 'GET', url: 'https://l.example/p', headers: { host: 'l.example', date: new Date(T0).toUTCString(), ...extra }, ...o });
const sec = (n: number) => Math.floor(T0 / 1000) + n;
const edKeys = keys('ed25519', ed.publicKey);

test('lower: names fold to lower case, repeats join, lines unfold, undefined is skipped', () => {
  assert.deepEqual([...lower({ 'X-A': 'one', 'x-a': ' two ', Skip: undefined, B: ['p ', ' q'] })], [['x-a', 'one, two'], ['b', 'p, q']]);
  for (const [raw, want] of [['a \t \r\n \t b', 'a b'], ['a\nb', 'a b'], ['a\n   b', 'a b'], ['a   \n b', 'a b'], ['a\r\n\r\n b', 'a b'], ['ab', 'ab']] as const) assert.equal(lower({ h: raw }).get('h'), want, JSON.stringify(raw));
});

test('digests: an empty body has a digest, unknown names are skipped, and every present digest must match', () => {
  assert.equal(digestHeader(undefined), digestHeader(''));
  assert.equal(contentDigest(undefined), contentDigest(new Uint8Array(0)));
  assert.equal(digestHeader(new Uint8Array([104, 105])), digestHeader('hi'));
  const good = digestHeader(body);
  const modern = contentDigest(body);
  assert.deepEqual(checkDigests({ digest: `a=zzzz, ${good}` }, body), ['sha-256']);
  assert.deepEqual(checkDigests({ digest: good.replace('=', '= ') }, body), ['sha-256']);
  assert.deepEqual(checkDigests({ digest: good, 'content-digest': modern }, body), ['sha-256', 'sha-256']);
  assert.deepEqual(checkDigests({ 'content-digest': `${contentDigest(body)}, ${contentDigest(body, 'sha-512')}` }, body), ['sha-256', 'sha-512']);
  assert.deepEqual(checkDigests({ 'content-digest': `md5=:AAAA:, ${modern}` }, body), ['sha-256']);
  errs(() => checkDigests({ 'content-digest': 'md5=:AAAA:' }, body), 'digest', /only algorithms that are not supported/);
  errs(() => checkDigests({ digest: 'md5=AAAA' }, body), 'digest', /only algorithms that are not supported/);
  errs(() => checkDigests({ digest: `${digestHeader('x')}` }, body), 'digest', /the sha-256 digest does not match the body/);
  errs(() => checkDigests({ 'content-digest': contentDigest('x') }, body), 'digest', /the sha-256 content digest does not match the body/);
  // A digest header that is right for the body but sits beside a wrong one still fails.
  errs(() => checkDigests({ digest: good, 'content-digest': contentDigest('x') }, body), 'digest', /content digest does not match/);
  errs(() => checkDigests({ digest: `=abc` }, body), 'malformed', /a Digest value is "ALGORITHM=base64"/);
  errs(() => checkDigests({ digest: `nope` }, body), 'malformed', /a Digest value is "ALGORITHM=base64"/);
  for (const bad of [`junk ${modern}`, `${modern}x`, `${modern.slice(0, -1)}`, 'sha-256=:A A:', 'sha-256=:AA:=:']) errs(() => checkDigests({ 'content-digest': bad }, body), 'malformed', /a Content-Digest value is "algorithm=:base64:"/);
});

test('digest algorithm names are looked up as data: names that Object has are not algorithms', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    errs(() => checkDigests({ digest: `${name}=AAAA` }, body), 'digest', /not supported/);
  }
  errs(() => checkDigests({ 'content-digest': 'constructor=:AAAA:' }, body), 'digest', /not supported/);
  assert.deepEqual(checkDigests({ digest: `constructor=AAAA, ${digestHeader(body)}` }, body), ['sha-256']);
});

test('base64 in a Signature header is checked before it is decoded', async () => {
  const req = hostReq();
  const ok = withHeaders(req, { signature: signCavage(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', headers: ['(request-target)', 'host', 'date'] }) });
  const bad = (sig: string) => withHeaders(ok, { signature: (ok.headers.signature as string).replace(/signature="[^"]*"/, `signature="${sig}"`) });
  await failsWith(verify(bad('not base64!'), { ...base, resolve: edKeys }), 'malformed', /a base64 value has characters that do not belong/);
  await failsWith(verify(bad('AA=A'), { ...base, resolve: edKeys }), 'malformed', /do not belong/);
});

test('splitting honours quotes, escapes and parentheses, and refuses what is left open', () => {
  // A quoted keyId may hold an escaped quote and a comma, and parseCavage returns the text unescaped.
  assert.equal(parseCavage('keyId="a\\"b,c\\\\d",signature="x"').keyId, 'a"b,c\\d');
  assert.equal(signCavage(hostReq(), { keyId: 'k"\\z', key: hkey, alg: 'hmac-sha256', headers: ['host'] }).startsWith('keyId="k\\"\\\\z",'), true);
  assert.equal(parseCavage(signCavage(hostReq(), { keyId: 'k"\\z, y', key: hkey, alg: 'hmac-sha256', headers: ['host'] })).keyId, 'k"\\z, y');
  for (const bad of ['keyId="abc', 'keyId="abc\\', 'keyId="a",signature="x', 'keyId="a\\",signature="x"']) errs(() => parseCavage(bad), 'malformed', /an unclosed quote or parenthesis/);
  for (const bad of ['sig1=("a"', 'sig1=("a"))', 'sig1=(("a")', 'a=("x"), b=("y"']) errs(() => parseSignatureInput(bad), 'malformed', /an unclosed quote or parenthesis/);
  errs(() => parseSignatureInput('a=("x", "y")'), 'malformed', /a component must be a quoted name/);
  // Empty members are dropped; a colon inside a token does not glue two members together.
  assert.deepEqual(parseSignatureInput('a=("x");keyid="1",, b=("y");keyid="2",').map((x) => x.label), ['a', 'b']);
  assert.deepEqual(parseSignatureInput('a=("x");tag=ab:c, b=("y")').map((x) => [x.label, x.tag]), [['a', 'ab:c'], ['b', undefined]]);
  assert.deepEqual(checkDigests({ digest: `${digestHeader(body)},` }, body), ['sha-256']);
  assert.deepEqual(checkDigests({ digest: `,,${digestHeader(body)}` }, body), ['sha-256']);
});

test('parseCavage: exact shape, every refusal has its own reason', () => {
  assert.deepEqual(parseCavage('keyId="k",signature="s"'), { keyId: 'k', signature: 's', headers: ['date'] });
  assert.deepEqual(parseCavage('keyId="k",signature="s",algorithm="",headers="HOST  Date"'), { keyId: 'k', signature: 's', headers: ['host', 'date'] });
  assert.deepEqual(parseCavage('KeyId="k",Signature="s",created=5,expires=6,algorithm="rsa-sha256"'), { keyId: 'k', signature: 's', headers: ['date'], algorithm: 'rsa-sha256', created: 5, expires: 6 });
  assert.equal(parseCavage('keyId="k",signature="s",created="7"').created, 7);
  assert.equal(parseCavage('keyId="k",signature="s",created=0').created, 0);
  assert.equal(parseCavage('keyId="k",signature="s",expires=999999999999999').expires, 999999999999999);
  const bad = (v: string, re: RegExp) => errs(() => parseCavage(v), 'malformed', re);
  bad('junk keyId="k",signature="s"', /not a list of key="value" pairs/);
  bad('keyId="k",signature="s" junk', /not a list of key="value" pairs/);
  bad('keyId=k,signature="s"', /not a list of key="value" pairs/);
  bad('keyId="k",signature="s",x', /not a list of key="value" pairs/);
  bad('keyId="a",keyid="b",signature="s"', /repeats keyid/);
  bad('signature="s"', /no keyId/);
  bad('keyId="",signature="s"', /no keyId/);
  bad('keyId="k"', /no signature/);
  bad('keyId="k",signature=""', /no signature/);
  for (const v of ['12x', 'x12', '1234567890123456', '-1', '1.5', '']) bad(`keyId="k",signature="s",created="${v}"`, /created is not a whole number of seconds/);
  bad('keyId="k",signature="s",expires="x"', /expires is not a whole number of seconds/);
  bad('keyId="k",signature="s",headers=""', /the headers list is empty/);
  bad('keyId="k",signature="s",headers="   "', /the headers list is empty/);
  bad('keyId="k",signature="s",headers="host Host"', /the headers list names a header twice/);
});

test('the signing string is exactly what the draft says, line by line', () => {
  const req: Req = { method: 'Post', url: 'https://l.example/a/b?x=1&y', headers: { Host: 'l.example', Date: 'D', 'X-Multi': ['m1', 'm2'], Digest: 'SHA-256=zz' } };
  const sign = (r: Req, headers: string[], extra: { created?: number; expires?: number } = {}) => sigParam(signCavage(r, { keyId: 'k', key: hkey, alg: 'hmac-sha256', headers, ...extra }));
  assert.equal(sign(req, ['(request-target)', 'host', 'x-multi', 'digest']), hmacOf('(request-target): post /a/b?x=1&y\nhost: l.example\nx-multi: m1, m2\ndigest: SHA-256=zz'));
  assert.equal(sign({ ...req, url: 'https://l.example/p?' }, ['(request-target)']), hmacOf('(request-target): post /p?'));
  assert.equal(sign({ ...req, url: 'https://l.example' }, ['(request-target)']), hmacOf('(request-target): post /'));
  assert.equal(sign(req, ['(created)', '(expires)', 'date'], { created: 1700000000, expires: 1700000060 }), hmacOf('(created): 1700000000\n(expires): 1700000060\ndate: D'));
  assert.equal(sign(req, ['(created)'], { created: 0 }), hmacOf('(created): 0'));
  errs(() => sign(req, ['(created)']), 'malformed', /\(created\) is signed but the signature has no created time/);
  errs(() => sign(req, ['(expires)']), 'malformed', /\(expires\) is signed but the signature has no expiry/);
  errs(() => sign(req, ['x-absent']), 'missing', /the signed header x-absent is not in the request/);
  // created and expires are sent whether or not they are signed, and only when given.
  const sent = signCavage(req, { keyId: 'k', key: hkey, alg: 'hmac-sha256', headers: ['host'], created: 5, expires: 9 });
  assert.match(sent, /^keyId="k",algorithm="hs2019",created=5,expires=9,headers="host",signature="/);
  assert.doesNotMatch(signCavage(req, { keyId: 'k', key: hkey, alg: 'hmac-sha256', headers: ['host'] }), /created|expires=/);
  assert.match(signCavage(req, { keyId: 'k', key: hkey, alg: 'hmac-sha256', headers: ['host'], algorithmName: 'hmac-sha256' }), /algorithm="hmac-sha256"/);
  errs(() => signCavage(req, { keyId: 'k', key: hkey, alg: 'hmac-sha256', headers: ['host'], algorithmName: 'rsa-sha256' }), 'alg', /the name rsa-sha256 does not match the key algorithm hmac-sha256/);
});

test('the default cavage headers add the digest only when there is a body or a Digest header', () => {
  const headersOf = (r: Req) => /headers="([^"]*)"/.exec(signCavage(r, { keyId: 'k', key: hkey, alg: 'hmac-sha256' }))![1];
  const plain = hostReq();
  assert.equal(headersOf(plain), '(request-target) host date');
  assert.equal(headersOf({ ...plain, body: 'x', headers: { ...plain.headers, digest: digestHeader('x') } }), '(request-target) host date digest');
  assert.equal(headersOf({ ...plain, headers: { ...plain.headers, digest: digestHeader('') } }), '(request-target) host date digest');
  assert.equal(headersOf({ ...plain, body: new Uint8Array(0) }), '(request-target) host date');
  assert.equal(headersOf({ ...plain, body: new Uint8Array([1]), headers: { ...plain.headers, digest: 'x' } }), '(request-target) host date digest');
});

test('keys: each algorithm accepts only its kind of key, and says why when it refuses', async () => {
  const req = hostReq();
  const sign = (alg: Alg, key: KeyObject | Uint8Array) => () => signCavage(req, { keyId: 'k', key, alg, headers: ['host'] });
  errs(sign('hmac-sha256', randomBytes(15)), 'key', /an HMAC key must be a secret of at least 16 bytes/);
  assert.ok(sign('hmac-sha256', randomBytes(16))());
  assert.ok(sign('hmac-sha256', createSecretKey(randomBytes(16)))());
  errs(sign('hmac-sha256', createSecretKey(randomBytes(15))), 'key', /at least 16 bytes/);
  errs(sign('hmac-sha256', ed.privateKey), 'key', /an HMAC key must be a secret/);
  errs(sign('ed25519', randomBytes(32)), 'key', /ed25519 needs an asymmetric key/);
  errs(sign('rsa-v1_5-sha256', new Uint8Array(300)), 'key', /rsa-v1_5-sha256 needs an asymmetric key/);
  errs(sign('ed25519', rsa.privateKey), 'key', /the key is not an Ed25519 key/);
  errs(sign('rsa-v1_5-sha256', ed.privateKey), 'key', /the key is not an RSA key/);
  errs(sign('rsa-pss-sha512', ec.privateKey), 'key', /the key is not an RSA key/);
  errs(sign('rsa-pss-sha512', generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey), 'key', /an RSA key must be at least 2048 bits/);
  errs(sign('ecdsa-p256-sha256', ec384.privateKey), 'key', /the key is not a P-256 key/);
  errs(sign('ecdsa-p256-sha256', ed.privateKey), 'key', /the key is not a P-256 key/);
  errs(sign('ecdsa-p256-sha256', rsa.privateKey), 'key', /the key is not a P-256 key/);
  errs(sign('ecdsa-p384-sha384', ec.privateKey), 'key', /the key is not a P-384 key/);
  errs(sign('ecdsa-p384-sha384', ed.privateKey), 'key', /the key is not a P-384 key/);
  errs(sign('ed25519', ed.publicKey), 'key', /signing needs a private key/);
  errs(sign('ecdsa-p256-sha256', ec.publicKey), 'key', /signing needs a private key/);
  // An RSA-PSS typed key does for the RSA algorithms.
  const pss = generateKeyPairSync('rsa-pss', { modulusLength: 2048 });
  const r2 = withHeaders(req, { signature: signCavage(req, { keyId: KEY_ID, key: pss.privateKey, alg: 'rsa-pss-sha512', headers: ['(request-target)', 'host', 'date'] }) });
  await verify(r2, { ...base, resolve: keys('rsa-pss-sha512', pss.publicKey) });
});

test('HMAC: a wrong MAC of the right length, a short one and a long one are all refused; a private key verifies as its public half', async () => {
  const req = hostReq();
  const good = signCavage(req, { keyId: KEY_ID, key: hkey, alg: 'hmac-sha256', headers: ['(request-target)', 'host', 'date'] });
  const opts = { ...base, resolve: keys('hmac-sha256', hkey) };
  await verify(withHeaders(req, { signature: good }), opts);
  const raw = Buffer.from(sigParam(good), 'base64');
  const flip = Buffer.from(raw);
  flip[0] = (flip[0] as number) ^ 1;
  for (const tampered of [flip, raw.subarray(0, 31), Buffer.concat([raw, Buffer.from([0])]), Buffer.alloc(32)]) await fails(verify(withHeaders(req, { signature: good.replace(sigParam(good), tampered.toString('base64')) }), opts), 'bad-signature');
  await fails(verify(withHeaders(req, { signature: good }), { ...base, resolve: keys('hmac-sha256', randomBytes(32)) }), 'bad-signature');
  const edSig = withHeaders(req, { signature: signCavage(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', headers: ['(request-target)', 'host', 'date'] }) });
  assert.equal((await verify(edSig, { ...base, resolve: keys('ed25519', ed.privateKey) })).alg, 'ed25519');
  await fails(verify(edSig, { ...base, resolve: keys('ed25519', ed2.privateKey) }), 'bad-signature');
});

test('a verification key whose own limits refuse the signature makes it wrong, not a crash', async () => {
  const restricted = generateKeyPairSync('rsa-pss', { modulusLength: 2048, hashAlgorithm: 'sha256', mgf1HashAlgorithm: 'sha256', saltLength: 32 } as never) as unknown as { publicKey: KeyObject };
  const req = hostReq();
  const sig = withHeaders(req, { signature: signCavage(req, { keyId: KEY_ID, key: rsa.privateKey, alg: 'rsa-pss-sha512', headers: ['(request-target)', 'host', 'date'] }) });
  await fails(verify(sig, { ...base, resolve: keys('rsa-pss-sha512', restricted.publicKey) }), 'bad-signature');
});

test('request targets: relative and absolute forms, bad hosts, and the pieces a signature base uses', () => {
  const p = (names: string) => parseSignatureInput(`s=(${names})`)[0]!;
  errs(() => signatureBase({ method: 'GET', url: '/a', headers: {} }, p('"@path"')), 'missing', /a relative request target needs a Host header/);
  errs(() => signatureBase({ method: 'GET', url: '/a', headers: { host: '' } }, p('"@path"')), 'missing', /needs a Host header/);
  errs(() => signatureBase({ method: 'GET', url: 'https://', headers: {} }, p('"@path"')), 'malformed', /https:\/\/ is not a usable request target/);
  errs(() => signatureBase({ method: 'GET', url: '/a', headers: { host: 'exa mple' } }, p('"@path"')), 'malformed', /\/a is not a usable request target/);
  // A scheme-looking text inside a relative target does not make it absolute.
  assert.equal(signatureBase({ method: 'GET', url: '/go?u=http://evil.example/x', headers: { host: 'l.example' } }, p('"@authority" "@target-uri"')), '"@authority": l.example\n"@target-uri": https://l.example/go?u=http://evil.example/x\n"@signature-params": ("@authority" "@target-uri")');
  const at = (url: string, names: string) => signatureBase({ method: 'GET', url, headers: { host: 'l.example' } }, p(names)).split('\n').slice(0, -1);
  assert.deepEqual(at('https://a.example/p?', '"@query" "@request-target" "@path"'), ['"@query": ?', '"@request-target": /p?', '"@path": /p']);
  assert.deepEqual(at('https://a.example/p', '"@query" "@request-target"'), ['"@query": ?', '"@request-target": /p']);
  assert.deepEqual(at('foo://a.example', '"@path" "@request-target" "@scheme"'), ['"@path": /', '"@request-target": /', '"@scheme": foo']);
  assert.deepEqual(at('HTTPS://A.Example:443/x', '"@scheme" "@authority" "@target-uri"'), ['"@scheme": https', '"@authority": a.example', '"@target-uri": HTTPS://A.Example:443/x']);
});

test('@query-param: the named parameter must appear exactly once, and is re-encoded as the spec says', () => {
  const val = (url: string, name: string, extra = '') => signatureBase({ method: 'GET', url, headers: { host: 'l.example' } }, parseSignatureInput(`s=("@query-param";name="${name}"${extra})`)[0]!).split('\n')[0]!;
  assert.equal(val('https://l.example/?a=b+c', 'a'), '"@query-param";name="a": b%20c');
  assert.equal(val('https://l.example/?a=%21%27%28%29%2A%7E', 'a'), '"@query-param";name="a": %21%27%28%29%2A~');
  assert.equal(val("https://l.example/?a=!'()*", 'a'), '"@query-param";name="a": %21%27%28%29%2A');
  assert.equal(val('https://l.example/?flag&x=1', 'flag'), '"@query-param";name="flag": ');
  assert.equal(val('https://l.example/?a=1&&b=2&', 'b'), '"@query-param";name="b": 2');
  assert.equal(val('https://l.example/?%61=1', 'a'), '"@query-param";name="a": 1');
  assert.equal(val('https://l.example/?a=1', 'a', ';req'), '"@query-param";name="a";req: 1');
  const sf = parseSignatureInput('s=("@query-param";x=1;name="a")')[0]!;
  assert.equal(signatureBase({ method: 'GET', url: 'https://l.example/?a=7', headers: {} }, sf).split('\n')[0], '"@query-param";x=1;name="a": 7');
  errs(() => val('https://l.example/?a=1&a=2', 'a'), 'missing', /the query parameter a must appear exactly once/);
  errs(() => val('https://l.example/?b=1', 'a'), 'missing', /the query parameter a must appear exactly once/);
  errs(() => val('https://l.example/?a=1&&b=2', ''), 'missing', /the query parameter  must appear exactly once/);
  errs(() => val('https://l.example/', 'a'), 'missing', /exactly once/);
  const noName = (names: string) => errs(() => signatureBase({ method: 'GET', url: 'https://l.example/?a=1', headers: {} }, parseSignatureInput(`s=(${names})`)[0]!), 'malformed', /@query-param needs a name parameter/);
  noName('"@query-param"');
  noName('"@query-param";x=1');
  noName('"@query-param";name=5');
});

test('component parameters: header fields take none, and an unknown derived component is refused', () => {
  const go = (names: string) => () => signatureBase({ method: 'GET', url: 'https://l.example/', headers: { 'x-h': 'v' } }, parseSignatureInput(`s=(${names})`)[0]!);
  errs(go('"x-h";foo'), 'malformed', /the component parameter ;foo is not supported/);
  for (const k of ['sf', 'bs', 'key="a"']) errs(go(`"x-h";${k}`), 'malformed', /component parameters on header fields are not supported/);
  errs(go('"x-absent"'), 'missing', /the signed header x-absent is not in the request/);
  errs(go('"@status"'), 'malformed', /@status is not a component this supports/);
  assert.equal(go('"x-h"')(), '"x-h": v\n"@signature-params": ("x-h")');
});

test('Signature-Input: strict parsing with exact reasons', () => {
  const bad = (v: string, re: RegExp) => errs(() => parseSignatureInput(v), 'malformed', re);
  bad('', /Signature-Input is empty/);
  bad('junk a=("x")', /Signature-Input members look like label=\("component" \.\.\.\);params/);
  bad('A=("x")', /members look like/);
  bad('a=("x"), a=("y")', /the label a is repeated/);
  bad('a=(x)', /a component must be a quoted name/);
  bad('a=("X")', /component names are lower case: X/);
  bad('a=("x" "x")', /a component is listed twice/);
  bad('a=("x");created=1;created=2', /the parameter created is repeated/);
  bad('a=("x");"junk"', /a parameter name is not valid/);
  bad('a=("x";"junk")', /a parameter name is not valid/);
  bad('a=("x")junk', /unexpected text after the signature parameters/);
  bad('a=("x");tag=_x', /a parameter value is not valid/);
  bad('a=("x");tag=%x', /a parameter value is not valid/);
  bad('a=("x");tag="a\\nb"', /a bad escape in a string/);
  bad('a=("x");created=x5', /created must be a whole number/);
  bad('a=("x");created="5"', /created must be a whole number/);
  bad('a=("x");expires="5"', /expires must be a whole number/);
  for (const k of ['nonce', 'alg', 'keyid', 'tag']) bad(`a=("x");${k}=5`, new RegExp(`${k} must be a string`));
  const [m] = parseSignatureInput('a=("@method";req "@query-param";name="q";req);created=-5;alg=ed25519;tag=Fed:x/y*z%+-_.');
  assert.deepEqual(m!.components, [{ name: '@method', params: [['req', true]] }, { name: '@query-param', params: [['name', 'q'], ['req', true]] }]);
  assert.equal(m!.created, -5);
  assert.equal(m!.alg, 'ed25519');
  assert.equal(m!.tag, 'Fed:x/y*z%+-_.');
  assert.equal(m!.serialised, '("@method";req "@query-param";name="q";req);created=-5;alg="ed25519";tag="Fed:x/y*z%+-_."');
  // Escapes in a string parameter and in a component name come back unescaped, and go out escaped.
  const [e] = parseSignatureInput('a=("x\\"y" "@query-param";name="a\\"b\\\\c");nonce="n\\\\\\""');
  assert.deepEqual(e!.components.map((c) => c.name), ['x"y', '@query-param']);
  assert.deepEqual(e!.components[1]!.params, [['name', 'a"b\\c']]);
  assert.equal(e!.nonce, 'n\\"');
  assert.equal(e!.serialised, '("x\\"y" "@query-param";name="a\\"b\\\\c");nonce="n\\\\\\""');
  // Parameters that are absent are absent, not undefined.
  assert.deepEqual(parseSignatureInput('a=("x")')[0], { label: 'a', components: [{ name: 'x', params: [] }], serialised: '("x")' });
  assert.deepEqual(Object.keys(parseSignatureInput('a=("x");created=1;expires=2;nonce="n";alg="a";keyid="k";tag="t"')[0]!), ['label', 'components', 'created', 'expires', 'nonce', 'alg', 'keyid', 'tag', 'serialised']);
});

test('Signature dictionary: strict labels and base64', async () => {
  const req = hostReq();
  const r = signRfc9421(req, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', created: sec(0) });
  const run = (sig: string) => verify(withHeaders(req, { 'signature-input': r.signatureInput, signature: sig }), { ...base, resolve: edKeys });
  await verify(withHeaders(req, { 'signature-input': r.signatureInput, signature: r.signature }), { ...base, resolve: edKeys });
  await failsWith(run(`x ${r.signature}`), 'malformed', /Signature members look like label=:base64:/);
  await failsWith(run(`${r.signature}x`), 'malformed', /Signature members look like label=:base64:/);
  await failsWith(run('sig1=YQ=='), 'malformed', /Signature members look like label=:base64:/);
  await failsWith(run(`${r.signature}, ${r.signature}`), 'malformed', /the label sig1 is repeated/);
  await failsWith(run('sig1=:YQ==:, sig1=:Yg==:'), 'malformed', /the label sig1 is repeated/);
  await failsWith(run('other=:YQ==:'), 'malformed', /Signature-Input has sig1 but Signature does not/);
});

test('signRfc9421: label rules, default components, parameter order and escaping', () => {
  const req = hostReq({ 'content-digest': contentDigest('') });
  const plain = hostReq();
  const o = { keyId: 'k"1', key: hkey, alg: 'hmac-sha256' as const };
  for (const bad of ['Sig', 'a b', '1a', '-a', 'a!', '!a', 'a\n']) errs(() => signRfc9421(plain, { ...o, label: bad }), 'malformed', /a label is lower case letters, digits and _ \. \* -/);
  assert.equal(signRfc9421(plain, { ...o, label: '*a_b.c-9' }).signatureInput.startsWith('*a_b.c-9=('), true);
  assert.equal(signRfc9421(plain, o).signatureInput, 'sig1=("@method" "@authority" "@path");alg="hmac-sha256";keyid="k\\"1"');
  assert.equal(signRfc9421(req, o).signatureInput, 'sig1=("@method" "@authority" "@path" "content-digest");alg="hmac-sha256";keyid="k\\"1"');
  assert.equal(signRfc9421(plain, { ...o, created: 1, expires: 2, nonce: 'n', tag: 't' }).signatureInput, 'sig1=("@method" "@authority" "@path");created=1;expires=2;nonce="n";alg="hmac-sha256";keyid="k\\"1";tag="t"');
  const withParams = signRfc9421(hostReq({}, { url: 'https://l.example/p?a=1' }), { ...o, components: ['@method', { name: '@query-param', params: [['name', 'a']] }, { name: '@method', params: [['req', true]] }], created: 1 });
  assert.match(withParams.signatureInput, /^sig1=\("@method" "@query-param";name="a" "@method";req\);created=1/);
  const q = hostReq({}, { url: 'https://l.example/p?a=1' });
  const out = signRfc9421(q, { ...o, components: ['@method', { name: '@query-param', params: [['name', 'a']] }], created: 1 });
  assert.equal(out.signature, `sig1=:${hmacOf(`"@method": GET\n"@query-param";name="a": 1\n"@signature-params": ${out.signatureInput.slice(5)}`)}:`);
});

test('signRequest: what is added, when, and what is signed', () => {
  const key = { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519' as const, now };
  const at = (r: Req, dialect: 'cavage' | 'rfc9421', extra: Partial<Parameters<typeof signRequest>[1]> = {}) => signRequest(r, { ...key, dialect, ...extra });
  const bare = (method: string, hdrs: Record<string, string> = {}, o: Partial<Req> = {}): Req => ({ method, url: 'https://l.example/p', headers: hdrs, ...o });
  // cavage
  assert.deepEqual(Object.keys(at(bare('GET'), 'cavage')).sort(), ['date', 'host', 'signature']);
  assert.equal(at(bare('GET'), 'cavage').date, new Date(T0).toUTCString());
  assert.equal(at(bare('GET'), 'cavage').host, 'l.example');
  assert.deepEqual(Object.keys(at(bare('GET', { Host: 'h', Date: 'd' }), 'cavage')), ['signature']);
  for (const m of ['POST', 'put', 'Patch']) assert.equal(at(bare(m), 'cavage').digest, digestHeader(undefined), m);
  assert.equal(at(bare('GET', {}, { body: 'x' }), 'cavage').digest, digestHeader('x'));
  assert.equal(at(bare('DELETE'), 'cavage').digest, undefined);
  assert.equal(at(bare('POST', { digest: 'mine' }), 'cavage').digest, undefined);
  assert.match(at(bare('POST'), 'cavage').signature!, /headers="\(request-target\) host date digest"/);
  assert.match(at(bare('GET', { 'x-extra': '1' }), 'cavage', { extra: ['x-extra'] }).signature!, /headers="\(request-target\) host date x-extra"/);
  // rfc9421
  assert.deepEqual(Object.keys(at(bare('GET'), 'rfc9421')).sort(), ['host', 'signature', 'signature-input']);
  for (const m of ['POST', 'put', 'Patch']) assert.equal(at(bare(m), 'rfc9421')['content-digest'], contentDigest(undefined), m);
  assert.equal(at(bare('GET', {}, { body: 'x' }), 'rfc9421')['content-digest'], contentDigest('x'));
  assert.equal(at(bare('DELETE'), 'rfc9421')['content-digest'], undefined);
  assert.equal(at(bare('POST', { 'content-digest': 'mine' }), 'rfc9421')['content-digest'], undefined);
  const covered = (r: Req, extra: Partial<Parameters<typeof signRequest>[1]> = {}) => /^sig1=\(([^)]*)\)/.exec(at(r, 'rfc9421', extra)['signature-input']!)![1];
  assert.equal(covered(bare('GET')), '"@method" "@authority" "@path"');
  assert.equal(covered({ ...bare('GET'), url: 'https://l.example/p?a=1' }), '"@method" "@authority" "@path" "@query"');
  assert.equal(covered({ ...bare('GET'), url: 'https://l.example/p?' }), '"@method" "@authority" "@path" "@query"');
  assert.equal(covered(bare('POST')), '"@method" "@authority" "@path" "content-digest"');
  assert.equal(covered(bare('GET', { 'Content-Digest': contentDigest('') }, { body: '' })), '"@method" "@authority" "@path" "content-digest"');
  assert.equal(covered(bare('GET', { 'x-a': '1' }), { extra: ['x-a'] }), '"@method" "@authority" "@path" "x-a"');
  assert.equal(covered(bare('GET'), { extra: [] }), '"@method" "@authority" "@path"');
  const lifetime = (extra: Partial<Parameters<typeof signRequest>[1]>) => at(bare('GET'), 'rfc9421', extra)['signature-input']!;
  assert.match(lifetime({}), /;created=\d+;alg=/);
  assert.match(lifetime({ expiresInSeconds: 90 }), new RegExp(`;created=${sec(0)};expires=${sec(90)};alg=`));
  assert.match(lifetime({ expiresInSeconds: 0 }), new RegExp(`;created=${sec(0)};expires=${sec(0)};alg=`));
});

const CAV = ['(request-target)', 'host', 'date'];
const cavSigned = (r: Req, headers: string[], extra: { created?: number; expires?: number } = {}, key: { priv: KeyObject | Uint8Array; alg: Alg } = { priv: ed.privateKey, alg: 'ed25519' }) => withHeaders(r, { signature: signCavage(r, { keyId: KEY_ID, key: key.priv, alg: key.alg, headers, ...extra }) });
const dated = (ms: number) => hostReq({ date: new Date(T0 + ms).toUTCString() });

test('cavage: the headers a receiver insists on are named in the refusal', async () => {
  const opts = { ...base, resolve: edKeys };
  const r = hostReq();
  await failsWith(verify(cavSigned(r, ['host', 'date']), opts), 'policy', /^\(request-target\) must be signed$/);
  await failsWith(verify(cavSigned(r, ['(request-target)', 'date']), opts), 'policy', /^host must be signed$/);
  await failsWith(verify(cavSigned(r, ['(request-target)', 'host']), opts), 'policy', /^a time must be signed: date or \(created\)$/);
  const v = await verify(cavSigned(r, ['(request-target)', 'host', '(created)'], { created: sec(0) }), opts);
  assert.deepEqual([v.covered, v.created], [['(request-target)', 'host', '(created)'], sec(0)]);
  // Turned off, nothing is insisted on, and what is left still needs a time.
  const lax = { ...opts, lax: true };
  assert.equal((await verify(cavSigned(r, ['date']), lax)).created, sec(0));
  await failsWith(verify(cavSigned(r, ['host']), lax), 'policy', /^the signature has no time: it needs created or a signed Date$/);
  // The caller can ask for more, and the name is compared without regard to case.
  await verify(cavSigned(r, CAV), { ...opts, require: ['Host', 'DATE'] });
  await failsWith(verify(cavSigned(r, CAV), { ...opts, require: ['X-Nope'] }), 'policy', /^X-Nope must be signed$/);
  await failsWith(verify(cavSigned(r, CAV), { ...opts, require: ['host', 'x-nope'] }), 'policy', /^x-nope must be signed$/);
  await failsWith(verify(cavSigned(r, CAV), { ...opts, lax: true, require: ['x-nope'] }), 'policy', /must be signed/);
});

test('cavage: a created or expires that the signature does not cover is not believed', async () => {
  const opts = { ...base, resolve: edKeys };
  // A ten hour old signed request, with a fresh "created" written into the header afterwards, is still ten hours old.
  const old = dated(-36_000_000);
  const sig = signCavage(old, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', headers: CAV });
  const forged = sig.replace('headers=', `created=${sec(0)},headers=`);
  await failsWith(verify(withHeaders(old, { signature: sig }), opts), 'expired', /the signature is 36000 seconds old/);
  await failsWith(verify(withHeaders(old, { signature: forged }), opts), 'expired', /the signature is 36000 seconds old/);
  // The same for an expiry: one in the past that nothing signed does not stop a fresh signature, and one that is signed does.
  const fresh = hostReq();
  await verify(cavSigned(fresh, CAV, { expires: sec(-10_000) }), opts);
  await failsWith(verify(cavSigned(fresh, [...CAV, '(expires)'], { expires: sec(-10_000) }), opts), 'expired', /^the signature has expired$/);
  // A signed created or expires cannot be edited.
  const signed = cavSigned(fresh, [...CAV, '(created)', '(expires)'], { created: sec(0), expires: sec(100) });
  await verify(signed, opts);
  await fails(verify(withHeaders(signed, { signature: (signed.headers.signature as string).replace(`expires=${sec(100)}`, `expires=${sec(5000)}`) }), opts), 'bad-signature');
  await fails(verify(withHeaders(signed, { signature: (signed.headers.signature as string).replace(`created=${sec(0)}`, `created=${sec(1)}`) }), opts), 'bad-signature');
});

test('cavage: time rules are exact at their edges and say how far out the signature is', async () => {
  const opts = { ...base, resolve: edKeys };
  const at = (ms: number) => cavSigned(dated(ms), CAV);
  await verify(at(300_000), opts);
  await failsWith(verify(at(301_000), opts), 'skew', /^the signature is dated 301 seconds in the future$/);
  await verify(at(-3_900_000), opts);
  await failsWith(verify(at(-3_901_000), opts), 'expired', /^the signature is 3901 seconds old$/);
  const tight = { ...opts, maxAgeSeconds: 100, skewSeconds: 10 };
  await verify(at(-110_000), tight);
  await failsWith(verify(at(-111_000), tight), 'expired', /seconds old/);
  await verify(at(10_000), tight);
  await failsWith(verify(at(11_000), tight), 'skew', /11 seconds in the future/);
  // Expires, with the same skew allowance.
  const exp = (e: number) => cavSigned(hostReq(), [...CAV, '(expires)'], { expires: sec(e) });
  await verify(exp(-300), opts);
  await failsWith(verify(exp(-301), opts), 'expired', /the signature has expired/);
  await verify(exp(0), { ...opts, now: () => T0 + 300_000 });
  // A Date header that is not a date, or no Date at all, when it is the only time.
  const junk = cavSigned(hostReq({ date: 'not a date' }), CAV);
  await failsWith(verify(junk, opts), 'malformed', /^the Date header is not a date$/);
  // The Date header is ignored when a signed created is there: it may be junk then.
  await verify(cavSigned(hostReq({ date: 'not a date' }), [...CAV, '(created)'], { created: sec(0) }), opts);
  // A date that is not covered is not a time at all.
  await failsWith(verify(cavSigned(hostReq(), ['(request-target)', 'host']), { ...opts, lax: true }), 'policy', /no time/);
  assert.equal((await verify(at(-5000), opts)).created, sec(-5));
});

test('cavage: the algorithm name is checked against the key, whatever case it comes in, and unknown names are refused', async () => {
  const r = hostReq();
  const withAlg = (signed: Req, name: string | null) => withHeaders(signed, { signature: (signed.headers.signature as string).replace(/algorithm="[^"]*",/, name === null ? '' : `algorithm="${name}",`) });
  const cases: [string, Alg, KeyObject | Uint8Array, KeyObject | Uint8Array, string | null][] = [
    ['ed25519', 'ed25519', ed.privateKey, ed.publicKey, 'ed25519'],
    ['rsa', 'rsa-v1_5-sha256', rsa.privateKey, rsa.publicKey, 'RSA-SHA256'],
    ['ec', 'ecdsa-p256-sha256', ec.privateKey, ec.publicKey, 'ecdsa-sha256'],
    ['hmac', 'hmac-sha256', hkey, hkey, 'hmac-sha256'],
    ['hs2019', 'ed25519', ed.privateKey, ed.publicKey, 'HS2019'],
    ['none', 'ed25519', ed.privateKey, ed.publicKey, null],
  ];
  for (const [label, alg, priv, pub, name] of cases) {
    const v = await verify(withAlg(cavSigned(r, CAV, {}, { priv, alg }), name), { ...base, resolve: keys(alg, pub) });
    assert.equal(v.alg, alg, label);
  }
  const edSigned = cavSigned(r, CAV);
  await failsWith(verify(withAlg(edSigned, 'rsa-sha256'), { ...base, resolve: edKeys }), 'alg', /^the signature says rsa-v1_5-sha256 but the key is for ed25519$/);
  await failsWith(verify(withAlg(edSigned, 'hmac-sha256'), { ...base, resolve: edKeys }), 'alg', /^the signature says hmac-sha256 but the key is for ed25519$/);
  for (const name of ['rsa-sha1', 'constructor', 'toString', '__proto__', 'none']) await failsWith(verify(withAlg(edSigned, name), { ...base, resolve: edKeys }), 'alg', new RegExp(`^the algorithm ${name} is not supported$`));
});

test('key lookup: what is asked, how often, and what each refusal says', async () => {
  const r = hostReq();
  const signed = cavSigned(r, CAV);
  let calls: (boolean | undefined)[] = [];
  const spy = (f: (fresh: boolean) => VerificationKey | undefined) => async (_id: string, o?: { fresh?: boolean }) => (calls.push(o?.fresh), f(o?.fresh === true));
  const ok = { key: ed.publicKey, alg: 'ed25519' as const };
  await verify(signed, { ...base, resolve: spy(() => ok) });
  assert.deepEqual(calls, [undefined]);
  calls = [];
  await failsWith(verify(signed, { ...base, resolve: spy(() => undefined) }), 'unknown-key', new RegExp(`^no key for ${KEY_ID}$`));
  assert.deepEqual(calls, [undefined]);
  calls = [];
  await failsWith(verify(signed, { ...base, resolve: spy(() => ({ key: ed2.publicKey, alg: 'ed25519' })) }), 'bad-signature', /^the signature does not match$/);
  assert.deepEqual(calls, [undefined, true]);
  calls = [];
  // The old key is gone when a fresh look is taken.
  await failsWith(verify(signed, { ...base, resolve: spy((fresh) => (fresh ? undefined : { key: ed2.publicKey, alg: 'ed25519' })) }), 'unknown-key', new RegExp(`^no key for ${KEY_ID}$`));
  // The fresh key is for another algorithm.
  await failsWith(verify(signed, { ...base, resolve: spy((fresh) => (fresh ? { key: rsa.publicKey, alg: 'rsa-v1_5-sha256' } : { key: ed2.publicKey, alg: 'ed25519' })) }), 'bad-signature', /does not match|alg/);
  const named = withHeaders(signed, { signature: (signed.headers.signature as string).replace('hs2019', 'ed25519') });
  await failsWith(verify(named, { ...base, resolve: spy((fresh) => (fresh ? { key: rsa.publicKey, alg: 'rsa-v1_5-sha256' } : { key: ed2.publicKey, alg: 'ed25519' })) }), 'alg', /^the signature says ed25519 but the key is for rsa-v1_5-sha256$/);
});

test('verify: which dialect is used, which are allowed, and what an unsigned request gets', async () => {
  const opts = { ...base, resolve: edKeys };
  await failsWith(verify(hostReq(), opts), 'missing', /^the request is not signed$/);
  await failsWith(verify(hostReq({ 'signature-input': 'sig1=("@method")' }), opts), 'missing', /not signed/);
  const cav = cavSigned(hostReq(), CAV);
  await failsWith(verify(cav, { ...opts, dialects: ['rfc9421'] }), 'policy', /^draft-cavage signatures are not accepted here$/);
  await verify(cav, { ...opts, dialects: ['cavage'] });
  const r = hostReq();
  const r9 = signRfc9421(r, { keyId: KEY_ID, key: ed.privateKey, alg: 'ed25519', created: sec(0) });
  const nine = withHeaders(r, { 'signature-input': r9.signatureInput, signature: r9.signature });
  await failsWith(verify(nine, { ...opts, dialects: ['cavage'] }), 'policy', /^RFC 9421 signatures are not accepted here$/);
  assert.equal((await verify(nine, { ...opts, dialects: ['rfc9421'] })).dialect, 'rfc9421');
  assert.equal((await verify(nine, { ...opts, dialects: ['rfc9421', 'cavage'] })).dialect, 'rfc9421');
  await failsWith(verify(nine, { ...opts, dialects: [] }), 'policy', /not accepted/);
});

test('a request with a body must sign its digest, for any method that can carry one, and a request without one need not', async () => {
  const opts = { ...base, resolve: edKeys };
  const msg = /^a request with a body must sign its digest \(digest or content-digest\)$/;
  const mk = (method: string, b: string | undefined, headers: string[], extra: Record<string, string> = {}) => cavSigned({ ...hostReq({ digest: digestHeader(b), ...extra }), method, ...(b !== undefined ? { body: b } : {}) }, headers);
  await verify(mk('GET', undefined, CAV), opts);
  await verify(mk('DELETE', undefined, CAV), opts);
  await verify(mk('GET', '', CAV), opts);
  for (const m of ['POST', 'PUT', 'PATCH', 'post', 'patch']) await failsWith(verify(mk(m, undefined, CAV), opts), 'policy', msg);
  await failsWith(verify(mk('DELETE', 'x', CAV), opts), 'policy', msg);
  await failsWith(verify(mk('GET', 'x', CAV), opts), 'policy', msg);
  await verify(mk('DELETE', 'x', [...CAV, 'digest']), opts);
  await verify(mk('post', undefined, [...CAV, 'digest']), opts);
  // Content-Digest counts as the digest too.
  const cd = cavSigned({ ...hostReq({ 'content-digest': contentDigest('x') }), method: 'PUT', body: 'x' }, [...CAV, 'content-digest']);
  assert.deepEqual((await verify(cd, opts)).covered, [...CAV, 'content-digest']);
  // A digest header that is present is checked against the body even where nothing demands it.
  await fails(verify(cavSigned({ ...hostReq({ digest: digestHeader('x') }), method: 'GET', body: 'y' }, CAV), { ...opts, lax: true }), 'digest');
  await fails(verify(cavSigned({ ...hostReq({ digest: digestHeader('x') }), method: 'GET' }, CAV), { ...opts, lax: true }), 'digest');
  await verify(cavSigned({ ...hostReq({ digest: digestHeader('') }), method: 'GET' }, CAV), { ...opts, lax: true });
});

const nine = (r: Req, comps: string[] | undefined, extra: { created?: number | null; nonce?: string; tag?: string; expires?: number; alg?: Alg; key?: KeyObject | Uint8Array } = {}) => {
  const { created = sec(0), key = ed.privateKey, alg = 'ed25519', ...rest } = extra;
  const s = signRfc9421(r, { keyId: KEY_ID, key, alg, ...(comps ? { components: comps } : {}), ...(created !== null ? { created } : {}), ...rest });
  return withHeaders(r, { 'signature-input': s.signatureInput, signature: s.signature });
};

test('RFC 9421: each thing a receiver insists on is named, and one covered component can satisfy more than one need', async () => {
  const opts = { ...base, resolve: edKeys };
  const r = hostReq({ 'content-type': 'x/y' });
  await verify(nine(r, ['@method', '@path', '@authority']), opts);
  await failsWith(verify(nine(r, ['@path', '@authority']), opts), 'policy', /^@method must be signed$/);
  await failsWith(verify(nine(r, ['@method', '@authority']), opts), 'policy', /^the request target must be signed$/);
  await failsWith(verify(nine(r, ['@method', '@path']), opts), 'policy', /^the authority must be signed$/);
  await failsWith(verify(nine(r, ['@method', '@path', '@authority'], { created: null }), opts), 'policy', /^a time must be signed: created or date$/);
  // The request target may be any of three, the authority any of three.
  await verify(nine(r, ['@method', '@target-uri']), opts);
  await verify(nine(r, ['@method', '@request-target', '@authority']), opts);
  await verify(nine(r, ['@method', '@path', 'host']), opts);
  await verify(nine(r, ['@method', '@path', '@authority', 'date'], { created: null }), opts);
  await failsWith(verify(nine(r, ['@method', '@scheme', '@authority']), opts), 'policy', /request target/);
  await failsWith(verify(nine(r, ['@method', '@path', '@scheme', 'content-type']), opts), 'policy', /authority/);
  // Turned off, only a signature that checks is left.
  const lax = { ...opts, lax: true };
  assert.deepEqual((await verify(nine(r, ['content-type']), lax)).covered, ['content-type']);
  await verify(nine(r, ['@method', '@path', '@authority']), { ...lax, require: ['@method'] });
  await failsWith(verify(nine(r, ['@method']), { ...lax, require: ['@path'] }), 'policy', /^@path must be signed$/);
  // What the caller adds is compared without regard to case.
  await verify(nine(r, ['@method', '@path', '@authority', 'content-type']), { ...opts, require: ['Content-Type', '@PATH'] });
  await failsWith(verify(nine(r, ['@method', '@path', '@authority']), { ...opts, require: ['Content-Type'] }), 'policy', /^Content-Type must be signed$/);
});

test('RFC 9421: the digest of a body, a tag, the key id and the algorithm are all checked', async () => {
  const opts = { ...base, resolve: edKeys };
  const comps = ['@method', '@path', '@authority'];
  const msg = /^a request with a body must sign its digest \(content-digest or digest\)$/;
  const withCd = (method: string, b: string | undefined) => ({ ...hostReq({ 'content-digest': contentDigest(b) }), method, ...(b !== undefined ? { body: b } : {}) });
  await verify(nine(hostReq(), comps), opts);
  await failsWith(verify(nine(withCd('GET', 'x'), comps), opts), 'policy', msg);
  for (const m of ['POST', 'put', 'PATCH']) await failsWith(verify(nine(withCd(m, undefined), comps), opts), 'policy', msg);
  await failsWith(verify(nine(withCd('post', ''), comps), opts), 'policy', msg);
  await verify(nine(withCd('GET', 'x'), [...comps, 'content-digest']), opts);
  const legacy = { ...hostReq({ digest: digestHeader('x') }), method: 'PUT', body: 'x' };
  assert.deepEqual((await verify(nine(legacy, [...comps, 'digest']), opts)).covered, [...comps, 'digest']);
  await fails(verify(nine({ ...legacy, body: 'y' }, [...comps, 'digest']), opts), 'digest');
  // A tag the receiver did not ask for is fine; one it asked for must match.
  const tagged = nine(hostReq(), comps, { tag: 'fed' });
  await verify(tagged, opts);
  await verify(tagged, { ...opts, tag: 'fed' });
  await failsWith(verify(tagged, { ...opts, tag: 'other' }), 'policy', /^the signature is not tagged other$/);
  await failsWith(verify(nine(hostReq(), comps), { ...opts, tag: 'fed' }), 'policy', /^the signature is not tagged fed$/);
  // No key id, or an algorithm this does not know.
  const bare = (input: string) => verify(withHeaders(hostReq(), { 'signature-input': input, signature: 'sig1=:YQ==:' }), opts);
  await failsWith(bare(`sig1=("@method" "@path" "@authority");created=${sec(0)}`), 'malformed', /^the signature has no keyid$/);
  await failsWith(bare(`sig1=("@method" "@path" "@authority");created=${sec(0)};keyid=""`), 'malformed', /^the signature has no keyid$/);
  await failsWith(bare(`sig1=("@method" "@path" "@authority");created=${sec(0)};alg="rsa-sha1";keyid="${KEY_ID}"`), 'alg', /^the algorithm rsa-sha1 is not supported$/);
  // An algorithm the signer made up is refused even when the signature over it is good.
  const input = `sig1=("@method" "@path" "@authority");created=${sec(0)};alg="rsa-sha1";keyid="${KEY_ID}"`;
  const baseText = signatureBase(hostReq(), parseSignatureInput(input)[0]!);
  const good = hmacOf(baseText);
  void good;
  const { sign: nodeSign } = await import('node:crypto');
  const forged = nodeSign(null, Buffer.from(baseText), ed.privateKey).toString('base64');
  await failsWith(verify(withHeaders(hostReq(), { 'signature-input': input, signature: `sig1=:${forged}:` }), opts), 'alg', /^the algorithm rsa-sha1 is not supported$/);
  // The algorithm in the parameters must be the key's.
  const edAsRsa = nine(hostReq(), comps, { alg: 'ed25519' });
  await failsWith(verify(edAsRsa, { ...base, resolve: keys('rsa-pss-sha512', rsa.publicKey) }), 'alg', /^the signature says ed25519 but the key is for rsa-pss-sha512$/);
  const v = await verify(nine(hostReq(), comps), opts);
  assert.deepEqual([v.keyId, v.owner, v.alg, v.created], [KEY_ID, 'https://remote.example/users/ana', 'ed25519', sec(0)]);
  assert.equal('owner' in (await verify(nine(hostReq(), comps), { ...base, resolve: async () => ({ key: ed.publicKey, alg: 'ed25519' }) })), false);
});

test('RFC 9421 time: created, expires and a signed Date, at their edges', async () => {
  const opts = { ...base, resolve: edKeys };
  const comps = ['@method', '@path', '@authority'];
  const at = (e: number, extra: { expires?: number } = {}) => nine(hostReq(), comps, { created: sec(e), ...extra });
  await verify(at(300), opts);
  await failsWith(verify(at(301), opts), 'skew', /^the signature is dated 301 seconds in the future$/);
  await verify(at(-3900), opts);
  await failsWith(verify(at(-3901), opts), 'expired', /^the signature is 3901 seconds old$/);
  await verify(at(-100), { ...opts, maxAgeSeconds: 90, skewSeconds: 10 });
  await failsWith(verify(at(-101), { ...opts, maxAgeSeconds: 90, skewSeconds: 10 }), 'expired', /seconds old/);
  await verify(at(0, { expires: sec(-300) }), opts);
  await failsWith(verify(at(0, { expires: sec(-301) }), opts), 'expired', /^the signature has expired$/);
  // A Date can stand in for created, and is read only when it is covered.
  const viaDate = nine(hostReq({ date: new Date(T0 - 5000).toUTCString() }), [...comps, 'date'], { created: null });
  assert.equal((await verify(viaDate, opts)).created, sec(-5));
  await failsWith(verify(nine(hostReq({ date: 'nonsense' }), [...comps, 'date'], { created: null }), opts), 'malformed', /^the Date header is not a date$/);
  await verify(nine(hostReq({ date: 'nonsense' }), [...comps, 'date'], { created: sec(0) }), opts);
  await failsWith(verify(nine(hostReq(), comps, { created: null }), { ...opts, lax: true }), 'policy', /^the signature has no time: it needs created or a signed Date$/);
});

test('replay: a signature is remembered for as long as it could still be accepted, and a forgery does not use up a nonce', async () => {
  const comps = ['@method', '@path', '@authority'];
  const seen: [string, number][] = [];
  const spy = new NonceCache({ now });
  const claim = spy.claim.bind(spy);
  spy.claim = (k: string, ttl: number) => (seen.push([k, ttl]), claim(k, ttl));
  const opts = { ...base, resolve: edKeys, nonces: spy };
  const withNonce = nine(hostReq(), comps, { nonce: 'n-1' });
  await verify(withNonce, opts);
  assert.deepEqual(seen, [[`${KEY_ID}\0n-1`, 4_200_000]]);
  await failsWith(verify(withNonce, opts), 'replay', /^this signature was already used$/);
  // Another request with the same nonce from the same key is a replay of the nonce; another key is not.
  await failsWith(verify(nine(hostReq({ 'x-other': '1' }), comps, { nonce: 'n-1' }), opts), 'replay', /already used/);
  seen.length = 0;
  const bare = nine(hostReq(), comps);
  await verify(bare, { ...opts, skewSeconds: 10, maxAgeSeconds: 20 });
  const sigText = /^sig1=:(.*):$/.exec(bare.headers.signature as string)![1];
  assert.deepEqual(seen, [[`${KEY_ID}\0${sec(0)}\0${sigText}`, 40_000]]);
  await failsWith(verify(bare, { ...opts, skewSeconds: 10, maxAgeSeconds: 20 }), 'replay', /already used/);
  // A different signature with no nonce is not a replay of the first.
  await verify(nine(hostReq({ 'x-other': '1' }), [...comps, 'x-other']), opts);
  // A signature that does not verify does not claim anything, so the real one still gets through afterwards.
  const fresh = new NonceCache({ now });
  const o2 = { ...base, resolve: edKeys, nonces: fresh };
  const real = nine(hostReq(), comps, { nonce: 'n-2' });
  const forged = withHeaders(real, { signature: nine(hostReq(), comps, { nonce: 'n-2', key: ed2.privateKey }).headers.signature as string });
  await fails(verify(forged, o2), 'bad-signature');
  await verify(real, o2);
  // Policy failures do not claim either.
  const late = nine(hostReq(), comps, { nonce: 'n-3', created: sec(-100_000) });
  await fails(verify(late, o2), 'expired');
  assert.equal(fresh.claim(`${KEY_ID}\0n-3`, 1000), true);
});

test('RFC 9421 with several signatures: owner, errors that are not signature errors, and the last reason when none is good', async () => {
  const comps = ['@method', '@path', '@authority'];
  const r = hostReq();
  const a = signRfc9421(r, { keyId: 'https://a.example/k', key: ed.privateKey, alg: 'ed25519', label: 'a', components: comps, created: sec(0) });
  const b = signRfc9421(r, { keyId: 'https://b.example/k', key: ed2.privateKey, alg: 'ed25519', label: 'b', components: comps, created: sec(0) });
  const both = withHeaders(r, { 'signature-input': `${a.signatureInput}, ${b.signatureInput}`, signature: `${a.signature}, ${b.signature}` });
  const resolver = (m: Record<string, () => VerificationKey | undefined>) => async (id: string) => m[id]!();
  // The first one is broken by something that is not a signature problem: that is not hidden by the second being good.
  await assert.rejects(verify(both, { ...base, resolve: resolver({ 'https://a.example/k': () => { throw new Error('the key store is down'); }, 'https://b.example/k': () => ({ key: ed2.publicKey, alg: 'ed25519' }) }) }), /the key store is down/);
  // A first signature that is wrong, a second that is right.
  const v = await verify(both, { ...base, resolve: resolver({ 'https://a.example/k': () => ({ key: ed2.publicKey, alg: 'ed25519' }), 'https://b.example/k': () => ({ key: ed2.publicKey, alg: 'ed25519', owner: 'bee' }) }) });
  assert.deepEqual([v.keyId, v.owner], ['https://b.example/k', 'bee']);
  // Neither is good: the last reason is the one given.
  await failsWith(verify(both, { ...base, resolve: resolver({ 'https://a.example/k': () => ({ key: ed2.publicKey, alg: 'ed25519' }), 'https://b.example/k': () => undefined }) }), 'unknown-key', /no key for https:\/\/b\.example\/k/);
});

test('the key cache: size limit, expiry at the instant, and the default limit', async () => {
  let t = 0;
  let fetched: string[] = [];
  const k = { key: ed.publicKey, alg: 'ed25519' as const };
  const r = cachedResolver(async (id) => (fetched.push(id), k), { now: () => t, ttlMs: 100, max: 2 });
  await r('a');
  await r('b');
  await r('c');
  assert.equal(r.size(), 2);
  assert.deepEqual(fetched, ['a', 'b', 'c']);
  fetched = [];
  await r('b');
  await r('c');
  assert.deepEqual(fetched, []);
  await r('a'); // the oldest was evicted, so this fetches again and evicts b
  assert.deepEqual(fetched, ['a']);
  t = 99;
  await r('c');
  assert.deepEqual(fetched, ['a']);
  t = 100; // exactly at the end of its life
  await r('c');
  assert.deepEqual(fetched, ['a', 'c']);
  // Refreshing a key that is already there does not push another out.
  const r2 = cachedResolver(async (id) => (fetched.push(id), k), { now: () => t, ttlMs: 10, max: 2 });
  fetched = [];
  await r2('x');
  await r2('y');
  assert.equal(r2.size(), 2);
  // The defaults: an hour for a key, a minute for a miss, and no limit worth speaking of.
  let n = 0;
  const d = cachedResolver(async (id) => (n++, id === 'gone' ? undefined : k), { now: () => t });
  t = 0;
  await d('k');
  await d('gone');
  t = 59_999;
  await d('k');
  await d('gone');
  assert.equal(n, 2);
  t = 60_000;
  await d('gone');
  assert.equal(n, 3);
  t = 3_599_999;
  await d('k');
  assert.equal(n, 3);
  t = 3_600_000;
  await d('k');
  assert.equal(n, 4);
  for (let i = 0; i < 12; i++) await d(`many${i}`);
  assert.ok(d.size() >= 12);
  // A fetch that fails is not remembered, and the next caller tries again.
  let boom = true;
  const f = cachedResolver(async () => { if (boom) throw new Error('down'); return k; }, { now: () => t });
  await assert.rejects(f('z'), /down/);
  boom = false;
  assert.equal((await f('z'))?.alg, 'ed25519');
});

test('the nonce cache: expiry at the instant, eviction under the limit, defaults', () => {
  let t = 1000;
  const c = new NonceCache({ now: () => t });
  assert.equal(c.claim('a', 100), true);
  assert.equal(c.claim('a', 100), false);
  t = 1099;
  assert.equal(c.claim('a', 100), false);
  t = 1100;
  assert.equal(c.claim('a', 100), true);
  assert.equal(c.claim('a', 100), false);
  // The default clock is the real one.
  const real = new NonceCache();
  assert.equal(real.claim('x', 60_000), true);
  assert.equal(real.claim('x', 60_000), false);
  // At the limit the oldest go, no more than needed, and the newest stay.
  t = 0;
  const s = new NonceCache({ now: () => t, max: 3 });
  for (const k of ['a', 'b', 'c']) assert.equal(s.claim(k, 1000), true);
  assert.equal(s.claim('d', 1000), true);
  assert.equal(s.claim('c', 1000), false);
  assert.equal(s.claim('b', 1000), false);
  assert.equal(s.claim('a', 1000), true); // evicted, so it is new again
  // Entries that have run out go first, and living ones that fit are not touched.
  t = 0;
  const m = new NonceCache({ now: () => t, max: 2 });
  assert.equal(m.claim('old', 10), true);
  assert.equal(m.claim('live', 1000), true);
  t = 50;
  assert.equal(m.claim('new', 1000), true);
  assert.equal(m.claim('live', 1000), false);
  assert.equal(m.claim('new', 1000), false);
  // Below the limit nothing at all is dropped.
  t = 0;
  const roomy = new NonceCache({ now: () => t, max: 10 });
  roomy.claim('a', 10);
  roomy.claim('b', 1000);
  t = 5;
  roomy.claim('c', 1000);
  assert.equal(roomy.claim('b', 1000), false);
  // The default limit is large, not unlimited.
  const big = new NonceCache({ now: () => 0 });
  for (let i = 0; i < 100_000; i++) big.claim(`k${i}`, 1_000_000);
  assert.equal(big.claim('k0', 1_000_000), false);
  assert.equal(big.claim('overflow', 1_000_000), true);
  assert.equal(big.claim('k0', 1_000_000), true);
});

test('key ids: every way to reach an address that is not public is refused, with the reason', () => {
  const url = (s: string, o?: Parameters<typeof keyDocumentUrl>[1]) => () => keyDocumentUrl(s, o);
  errs(url('not a url'), 'key-url', /^the key id is not a URL$/);
  errs(url('http://a.example/k'), 'key-url', /^a key id must be an https URL$/);
  errs(url('ftp://a.example/k', { allowHttp: true }), 'key-url', /^a key id must be an https URL$/);
  errs(url('https://user@a.example/k'), 'key-url', /^a key id cannot carry credentials$/);
  errs(url('https://:pw@a.example/k'), 'key-url', /^a key id cannot carry credentials$/);
  errs(url('https://a.example:8443/k'), 'key-url', /^a key id must use the standard port$/);
  assert.equal(keyDocumentUrl('https://a.example:443/k'), 'https://a.example/k');
  assert.equal(keyDocumentUrl('https://a.example:8443/k', { allowHttp: true }), 'https://a.example:8443/k');
  for (const h of ['localhost', 'LOCALHOST', 'localhost.', 'x.localhost', 'x.localhost.', 'printer.local', 'printer.local.', 'metadata.google.internal', 'metadata.google.internal.', 'intranet', 'intranet.']) errs(url(`https://${h}/k`), 'key-url', /^a key id cannot point at a local name$/);
  for (const h of ['127.0.0.1', '127.0.0.1.', '10.1.2.3', '[::1]', '[::7f00:1]', '[::127.0.0.1]', '[fd00::1]', '[fe80::1]', '[::ffff:127.0.0.1]', '[::ffff:a00:1]', '[64:ff9b::7f00:1]', '[2002:a00:1::]', '2130706433', '0x7f.1', '169.254.169.254', '192.0.0.9', '198.19.0.1', '100.64.0.1', '224.0.0.1']) errs(url(`https://${h}/k`), 'key-url', /^a key id cannot point at a private address$/);
  assert.equal(keyDocumentUrl('https://[2606:4700::1111]/k'), 'https://[2606:4700::1111]/k');
  assert.equal(keyDocumentUrl('https://8.8.8.8/k'), 'https://8.8.8.8/k');
  assert.equal(keyDocumentUrl('https://[::ffff:808:808]/k'), 'https://[::ffff:808:808]/k');
  assert.equal(keyDocumentUrl('https://A.Example./k#frag'), 'https://a.example./k');
  errs(url('https://b.example/k', { allowHosts: ['a.example'] }), 'key-url', /^b\.example is not an allowed key host$/);
  errs(url('https://b.example./k', { allowHosts: ['a.example'] }), 'key-url', /^b\.example is not an allowed key host$/);
  assert.equal(keyDocumentUrl('https://a.example./k', { allowHosts: ['A.EXAMPLE'] }), 'https://a.example./k');
  assert.equal(keyDocumentUrl('https://a.example/k#x', { allowHosts: [] }.allowHosts ? { allowHosts: ['a.example'] } : {}), 'https://a.example/k');
  errs(url('https://a.example/k', { allowHosts: [] }), 'key-url', /not an allowed key host/);
});

test('isPrivateAddress: every range, at and just outside its edges, for IPv4 and IPv6', () => {
  const yes = ['0.0.0.0', '0.255.1.1', '10.0.0.0', '10.255.255.255', '127.0.0.1', '127.255.255.255', '169.254.0.1', '169.254.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.0', '192.168.255.255', '192.0.0.0', '192.0.0.255', '198.18.0.0', '198.19.255.255', '100.64.0.0', '100.127.255.255', '224.0.0.0', '239.255.255.255', '255.255.255.255', '240.0.0.1',
    '::', '::1', '::7f00:1', '::127.0.0.1', '::8.8.8.8', '::ffff:10.0.0.1', '::ffff:192.168.100.200', '::ffff:127.0.0.1', '::ffff:a00:1', '::ffff:7f00:1', '::ffff:c0a8:164', '::ffff:a9fe:1', '1fc00::1', '2fd00::1', '64:ff9b::a00:1', '64:ff9b::10.0.0.1', '64:ff9b:1::1', '2002:a00:1::', '2002:7f00:1::1', 'fc00::1', 'fd12:3456::1', 'fdff::', 'fe80::1', 'febf::1', 'fec0::1', 'ff02::1', 'ff00::', 'f::1', '0ff::1',
    '2130706433', '12', '0x7f000001', '0X7F', '0x7f', 'not:an:address', '1:2:3:4:5:6:7:8:9', '::1::', ':::', '1::2::3', '::ffff:999.1.1.1', '::ffff:8.999.8.8', '::ffff:8.8.999.8', '::ffff:8.8.8.8x', '::ffff:x8.8.8.8', '::1.2.3.4:5', '2001:db8::zz', 'zz2001:db8::1', '2001x:db8::1', '2606:4700:1:2:3:4:5:6::', '::g', '2606::2::3', '2606::1.2.3.4:5', '2606:4700:1111', '2606:4700:1:2:3:4:5:6:7', '1::ffff:10.0.0.1', '0:1::ffff:10.0.0.1', '::1:a00:1', '64:ff9b:0:0:0:1:808:808', '64:1::808:808', '64:ff9b:0:0:1:0:808:808'];
  for (const h of yes) assert.equal(isPrivateAddress(h), true, h);
  const no = ['1.0.0.0', '8.8.8.8', '9.255.255.255', '11.0.0.0', '126.255.255.255', '128.0.0.1', '169.253.0.1', '169.255.0.1', '8.254.0.1', '172.15.255.255', '172.32.0.0', '8.16.0.1', '8.31.0.1', '172.0.0.1', '192.167.0.1', '192.169.0.1', '191.168.0.1', '8.168.0.1', '192.0.1.1', '192.1.0.1', '193.0.0.1', '198.17.0.1', '198.20.0.1', '197.18.0.1', '8.18.0.1', '100.63.255.255', '100.128.0.0', '101.64.0.1', '8.64.0.1', '8.100.0.1', '100.1.0.1', '223.255.255.255',
    '::ffff:8.8.8.8', '::ffff:808:808', '100::1', '2606::ffff:10.0.0.1', '::ffff:208.67.222.222', '::ffff:8.8.8.255', '::ffff:192.0.2.5', '2606:4700:0:0:0:0:0:1111', '2606:4700:1:2:3:4:5::', '2606:ff9b::1', '64:ff9b::808:808', '2002:808:808::', '2001:db8::1', '2606:4700::1111', '2a00:1450::1', 'fe7f::1', 'fec::1', 'fcbarcelona.example', 'fd.example.com', 'example.com', 'a10.0.0.1', '10.0.0.1x', 'x127.0.0.1', '123abc', 'abc123', 'a0x7f000001', '0x7fzz', 'zz0x7f', 'localhost', ''];
  for (const h of no) assert.equal(isPrivateAddress(h), false, h);
});

test('small hostile corners: a body with no Digest header, a query-less URL, many trailing dots, no alg, no created', async () => {
  // Signing the default headers of a request with a body that has no Digest header is an error, not a silent omission.
  errs(() => signCavage({ ...hostReq(), body: 'x' }, { keyId: 'k', key: hkey, alg: 'hmac-sha256' }), 'missing', /^the signed header digest is not in the request$/);
  // A URL with no query has no parameters at all, whatever the name asked for.
  errs(() => signatureBase(hostReq(), parseSignatureInput('s=("@query-param";name="Stryker was here!")')[0]!), 'missing', /exactly once/);
  // Dots after the host do not change where it goes.
  errs(() => keyDocumentUrl('https://localhost../k'), 'key-url', /local name/);
  errs(() => keyDocumentUrl('https://a.local../k'), 'key-url', /local name/);
  errs(() => keyDocumentUrl('https://127.0.0.1../k'), 'key-url', /private address/);
  // A signature that names no algorithm leaves the key to decide.
  const input = `sig1=("@method" "@path" "@authority");created=${sec(0)};keyid="${KEY_ID}"`;
  const text = signatureBase(hostReq(), parseSignatureInput(input)[0]!);
  const { sign } = await import('node:crypto');
  const signature = `sig1=:${sign(null, Buffer.from(text), ed.privateKey).toString('base64')}:`;
  const v = await verify(withHeaders(hostReq(), { 'signature-input': input, signature }), { ...base, resolve: edKeys });
  assert.deepEqual([v.alg, v.keyId], ['ed25519', KEY_ID]);
  // A replay key for a signature that carries neither nonce nor created is still unique to its signature.
  const seen: string[] = [];
  const nonces = new NonceCache({ now });
  const claim = nonces.claim.bind(nonces);
  nonces.claim = (k: string, ttl: number) => (seen.push(k), claim(k, ttl));
  const viaDate = nine(hostReq(), ['@method', '@path', '@authority', 'date'], { created: null });
  await verify(viaDate, { ...base, resolve: edKeys, nonces });
  assert.deepEqual(seen, [`${KEY_ID}\0\0${/^sig1=:(.*):$/.exec(viaDate.headers.signature as string)![1]}`]);
});

test('by default an RFC 9421 signature covers the query when the request has one, so it cannot be changed unseen', () => {
  const withQuery: Req = { method: 'GET', url: 'https://api.example/items?owner=ana', headers: { host: 'api.example' } };
  const r = signRfc9421(withQuery, { keyId: 'https://api.example/k', key: ed.privateKey, alg: 'ed25519', created: 1 });
  assert.match(r.signatureInput, /"@query"/);
  const bare: Req = { method: 'GET', url: 'https://api.example/items', headers: { host: 'api.example' } };
  assert.doesNotMatch(signRfc9421(bare, { keyId: 'https://api.example/k', key: ed.privateKey, alg: 'ed25519', created: 1 }).signatureInput, /"@query"/);
});
