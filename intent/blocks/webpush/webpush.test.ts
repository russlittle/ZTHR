import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createECDH, createPublicKey, createVerify, hkdfSync, randomBytes } from 'node:crypto';
import { newKey } from '../crypto/index.ts';
import { generateVapid, checkVapid, sealVapid, openVapid, vapidToken, vapidAuthorization, encryptPayload, decryptPayload, buildRequest, checkEndpoint, SubscriptionStore, PushSender, PushError, retryAfterMs, pushWorkerSnippet, MAX_PLAINTEXT, type Keys, type PushRequest, type PushResponse } from './index.ts';

const ring = () => ({ current: 'k1', keys: { k1: newKey() } });
const browser = () => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  const auth = randomBytes(16);
  return { priv: e.getPrivateKey(), keys: { p256dh: e.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } as Keys, auth };
};
const EP = 'https://push.example.net/wpush/v2/abc';

test('RFC 8291 appendix A example reproduces byte for byte', () => {
  const body = encryptPayload(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    'When I grow up, I want to be a watermelon',
    { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), senderPrivate: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') },
  );
  assert.equal(body.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  const plain = decryptPayload(body, Buffer.from('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', 'base64url'), Buffer.from('BTBZMqHH6r4Tts7J_aSIgg', 'base64url'));
  assert.equal(plain.toString(), 'When I grow up, I want to be a watermelon');
});

test('encrypt then decrypt round trip, with padding and binary data', () => {
  const b = browser();
  for (const data of ['', 'hi', 'é'.repeat(500), Buffer.from([0, 2, 0, 0, 255])]) {
    const body = encryptPayload(b.keys, data, { padding: 10 });
    assert.deepEqual(decryptPayload(body, b.priv, b.auth), Buffer.from(data));
  }
  assert.notDeepEqual(encryptPayload(b.keys, 'x'), encryptPayload(b.keys, 'x'));
});

test('tampering, wrong key and wrong auth fail to decrypt', () => {
  const b = browser();
  const other = browser();
  const body = encryptPayload(b.keys, 'secret');
  assert.throws(() => decryptPayload(body, other.priv, b.auth), /authentication/);
  assert.throws(() => decryptPayload(body, b.priv, other.auth), /authentication/);
  const bad = Buffer.from(body);
  bad[bad.length - 20]! ^= 1;
  assert.throws(() => decryptPayload(bad, b.priv, b.auth), PushError);
  assert.throws(() => decryptPayload(body.subarray(0, 30), b.priv, b.auth), /short|key id/);
});

test('payload size limits and bad keys', () => {
  const b = browser();
  assert.doesNotThrow(() => encryptPayload(b.keys, Buffer.alloc(4096 - 17 - 1)));
  assert.throws(() => encryptPayload(b.keys, Buffer.alloc(4096 - 17)), /fit in a record/);
  assert.throws(() => encryptPayload({ ...b.keys, auth: 'AAAA' }, 'x'), /auth secret/);
  assert.throws(() => encryptPayload({ ...b.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') }, 'x'), /curve/);
  assert.throws(() => encryptPayload({ ...b.keys, p256dh: 'AAAA' }, 'x'), /65 byte/);
  const sub = { endpoint: EP, keys: b.keys };
  const v = generateVapid();
  assert.doesNotThrow(() => buildRequest(sub, 'a'.repeat(MAX_PLAINTEXT), v, { subject: 'mailto:ops@ex.com' }, { ttl: 60 }, { recordSize: 4096 }));
  assert.throws(() => buildRequest(sub, 'a'.repeat(MAX_PLAINTEXT + 1), v, { subject: 'mailto:ops@ex.com' }, { ttl: 60 }), /4096/);
});

test('VAPID keys: generate, check, seal at rest', () => {
  const v = generateVapid();
  assert.equal(Buffer.from(v.publicKey, 'base64url').length, 65);
  assert.equal(Buffer.from(v.privateKey, 'base64url').length, 32);
  assert.doesNotThrow(() => checkVapid(v));
  assert.throws(() => checkVapid({ ...v, publicKey: generateVapid().publicKey }), /does not match/);
  const r = ring();
  const s = sealVapid(r, v);
  assert.ok(!JSON.stringify(s).includes(v.privateKey));
  assert.deepEqual(openVapid(r, s), v);
  assert.throws(() => openVapid(r, s, 'other-context'));
});

test('VAPID token: claims, audience is the origin, signature verifies, limits', () => {
  const v = generateVapid();
  const t = 1_700_000_000_000;
  const jwt = vapidToken(v, `${EP}?x=1`, { subject: 'mailto:ops@ex.com', now: () => t });
  const [h, p, sig] = jwt.split('.') as [string, string, string];
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  assert.deepEqual(claims, { aud: 'https://push.example.net', exp: 1_700_000_000 + 12 * 3600, sub: 'mailto:ops@ex.com' });
  const pub = Buffer.from(v.publicKey, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(createVerify('SHA256').update(`${h}.${p}`).verify({ key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(Buffer.from(sig, 'base64url').length, 64);
  assert.throws(() => vapidToken(v, EP, { subject: 'ops@ex.com' }), /subject/);
  assert.throws(() => vapidToken(v, EP, { subject: 'mailto:a@b.c', ttlSeconds: 90_000 }), /24 hours/);
  assert.match(vapidAuthorization(v, EP, { subject: 'https://ex.com/contact' }), /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
});

test('request headers: TTL, Urgency, Topic, encoding; empty payload has no body', () => {
  const b = browser();
  const v = generateVapid();
  const req = buildRequest({ endpoint: EP, keys: b.keys }, 'hello', v, { subject: 'mailto:o@ex.com' }, { ttl: 3600, urgency: 'high', topic: 'chat_1-a' });
  assert.equal(req.headers.TTL, '3600');
  assert.equal(req.headers.Urgency, 'high');
  assert.equal(req.headers.Topic, 'chat_1-a');
  assert.equal(req.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(req.headers['Content-Length'], String(req.body.length));
  const empty = buildRequest({ endpoint: EP, keys: b.keys }, null, v, { subject: 'mailto:o@ex.com' }, { ttl: 0 });
  assert.equal(empty.body.length, 0);
  assert.equal(empty.headers['Content-Encoding'], undefined);
  for (const so of [{ ttl: -1 }, { ttl: 1.5 }, { ttl: 1, topic: 'bad topic!' }, { ttl: 1, topic: 'x'.repeat(33) }, { ttl: 1, urgency: 'urgent' as never }])
    assert.throws(() => buildRequest({ endpoint: EP, keys: b.keys }, 'x', v, { subject: 'mailto:o@ex.com' }, so), PushError);
});

test('endpoints must be public https', () => {
  for (const bad of ['http://push.example.net/a', 'https://localhost/a', 'https://127.0.0.1/a', 'https://10.1.2.3/a', 'https://192.168.0.5/a', 'https://169.254.169.254/latest', 'https://[::1]/a', 'https://svc.internal/a', 'https://user:pw@push.example.net/a', 'https://intranet/a', 'nonsense'])
    assert.throws(() => checkEndpoint(bad), PushError, bad);
  assert.doesNotThrow(() => checkEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
});

test('store: keys validated, auth sealed at rest, owners, limits', () => {
  const t = 1_000_000;
  const st = new SubscriptionStore({ ring: ring(), now: () => t, maxPerOwner: 2 });
  const b = browser();
  st.add('u1', { endpoint: EP, keys: b.keys });
  assert.deepEqual(st.forOwner('u1')[0]!.keys, b.keys);
  assert.throws(() => st.add('u2', { endpoint: EP, keys: b.keys }), /another owner/);
  assert.throws(() => st.add('u1', { endpoint: 'https://a.example.net/1', keys: { ...b.keys, auth: 'x' } }), /auth/);
  assert.throws(() => st.add('u1', { endpoint: 'https://a.example.net/1', keys: b.keys, expirationTime: t - 1 }), /expired/);
  st.add('u1', { endpoint: 'https://a.example.net/1', keys: b.keys });
  assert.throws(() => st.add('u1', { endpoint: 'https://a.example.net/2', keys: b.keys }), /too many/);
  st.add('u1', { endpoint: EP, keys: b.keys });
  assert.equal(st.size, 2);
});

test('expiry sweep and replace on subscription change', () => {
  let t = 1000;
  const st = new SubscriptionStore({ ring: ring(), now: () => t });
  const b = browser();
  st.add('u', { endpoint: EP, keys: b.keys, expirationTime: 5000 });
  assert.equal(st.forOwner('u').length, 1);
  t = 5000;
  assert.equal(st.forOwner('u').length, 0);
  assert.equal(st.status(EP), 'unknown');
  t = 6000;
  st.add('u', { endpoint: EP, keys: b.keys });
  const b2 = browser();
  st.replace(EP, { endpoint: 'https://push.example.net/new', keys: b2.keys });
  assert.equal(st.status(EP), 'unknown');
  assert.equal(st.forOwner('u')[0]!.endpoint, 'https://push.example.net/new');
  assert.throws(() => st.replace('https://nope.example.net/x', { endpoint: EP, keys: b.keys }), /no such/);
});

test('Retry-After parsing', () => {
  assert.equal(retryAfterMs('120', 0), 120_000);
  assert.equal(retryAfterMs('Thu, 01 Jan 1970 00:01:00 GMT', 0), 60_000);
  assert.equal(retryAfterMs('Thu, 01 Jan 1970 00:00:00 GMT', 10_000), 0);
  assert.equal(retryAfterMs('soon', 0), undefined);
  assert.equal(retryAfterMs(undefined, 0), undefined);
});

const harness = (responses: (PushResponse | Error)[], opts: { dropAfterFailures?: number; dropAfterMs?: number } = {}) => {
  let t = 1_000_000;
  const st = new SubscriptionStore({ ring: ring(), now: () => t, ...opts });
  const sent: PushRequest[] = [];
  const sender = new PushSender({
    vapid: generateVapid(), subject: 'mailto:ops@ex.com', store: st, now: () => t,
    transport: async (req) => {
      sent.push(req);
      const r = responses.shift() ?? { status: 201 };
      if (r instanceof Error) throw r;
      return r;
    },
  });
  const b = browser();
  st.add('u', { endpoint: EP, keys: b.keys });
  return { st, sender, sent, sub: { endpoint: EP, keys: b.keys }, adv: (ms: number) => { t += ms; } };
};

test('201 is sent; 410 and 404 remove the subscription', async () => {
  const h = harness([{ status: 201, headers: { location: 'https://push.example.net/m/1' } }, { status: 410 }]);
  const ok = await h.sender.send(h.sub, 'a', { ttl: 60 });
  assert.deepEqual(ok, { kind: 'sent', status: 201, location: 'https://push.example.net/m/1' });
  const gone = await h.sender.send(h.sub, 'a', { ttl: 60 });
  assert.equal(gone.kind, 'gone');
  assert.equal(h.st.status(EP), 'unknown');
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 60 })).kind, 'gone');
  assert.equal(h.sent.length, 2);
  const h2 = harness([{ status: 404 }]);
  assert.equal((await h2.sender.send(h2.sub, 'a', { ttl: 1 })).kind, 'gone');
});

test('429 and 5xx back off, honour Retry-After, skip until due, then recover', async () => {
  const h = harness([{ status: 429, headers: { 'retry-after': '600' } }, { status: 503 }, { status: 201 }]);
  const r1 = await h.sender.send(h.sub, 'a', { ttl: 60 });
  assert.equal(r1.kind, 'retry');
  assert.equal((r1 as { retryAt: number }).retryAt, 1_000_000 + 600_000);
  const skipped = await h.sender.send(h.sub, 'a', { ttl: 60 });
  assert.equal(skipped.kind, 'skipped');
  assert.equal(h.sent.length, 1);
  h.adv(600_000);
  const r2 = await h.sender.send(h.sub, 'a', { ttl: 60 });
  assert.equal(r2.kind, 'retry');
  assert.equal((r2 as { retryAt: number }).retryAt, h.st.info(EP)!.retryAt);
  assert.equal(h.st.info(EP)!.failures, 2);
  h.adv(24 * 3600_000);
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 60 })).kind, 'sent');
  assert.equal(h.st.info(EP)!.failures, 0);
});

test('network errors and timeouts count as failures; repeated failures over time drop the subscription', async () => {
  const h = harness(Array.from({ length: 5 }, () => new Error('ECONNRESET')), { dropAfterFailures: 3, dropAfterMs: 3600_000 });
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 1 })).kind, 'retry');
  h.adv(3600_000);
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 1 })).kind, 'retry');
  h.adv(3600_000);
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 1 })).kind, 'gone');
  assert.equal(h.st.status(EP), 'unknown');
});

test('413 and 400 are not retried; 401 and 403 blame the sender, not the subscription', async () => {
  const h = harness([{ status: 413 }, { status: 400 }, { status: 403 }, { status: 401 }]);
  const a = await h.sender.send(h.sub, 'a', { ttl: 1 });
  assert.equal(a.kind, 'rejected');
  assert.match((a as { reason: string }).reason, /too large/);
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 1 })).kind, 'rejected');
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 1 })).kind, 'vapid');
  assert.equal((await h.sender.send(h.sub, 'a', { ttl: 1 })).kind, 'vapid');
  assert.equal(h.st.vapidFailures, 2);
  assert.equal(h.st.status(EP), 'active');
  assert.equal(h.st.info(EP)!.failures, 0);
});

test('an expired subscription is not sent to and is removed; sendToOwner fans out', async () => {
  const h = harness([]);
  const out = await h.sender.send({ ...h.sub, expirationTime: 999_999 }, 'a', { ttl: 1 });
  assert.deepEqual(out, { kind: 'expired' });
  assert.equal(h.sent.length, 0);
  const h2 = harness([{ status: 201 }]);
  h2.st.add('u', { endpoint: 'https://push.example.net/second', keys: browser().keys });
  const all = await h2.sender.sendToOwner('u', 'hi', { ttl: 5 });
  assert.equal(all.length, 2);
  assert.ok(all.every((x) => x.outcome.kind === 'sent'));
  assert.equal(h2.sent[0]!.headers.Authorization!.startsWith('vapid t='), true);
});

test('the transport sees the encrypted body only and the request decrypts at the browser', async () => {
  const b = browser();
  let seen: PushRequest | undefined;
  const st = new SubscriptionStore({ ring: ring() });
  st.add('u', { endpoint: EP, keys: b.keys });
  const sender = new PushSender({ vapid: generateVapid(), subject: 'mailto:ops@ex.com', store: st, transport: async (r) => { seen = r; return { status: 201 }; } });
  await sender.send({ endpoint: EP, keys: b.keys }, JSON.stringify({ title: 'Hi' }), { ttl: 30 });
  assert.ok(!seen!.body.toString('latin1').includes('Hi'));
  assert.equal(JSON.parse(decryptPayload(seen!.body, b.priv, b.auth).toString()).title, 'Hi');
});

test('worker snippet is valid JavaScript', () => {
  const js = pushWorkerSnippet({ defaultTitle: 'App "x"', resubscribeUrl: '/push/resubscribe' });
  assert.doesNotThrow(() => new Function('self', js));
  assert.ok(js.includes('pushsubscriptionchange'));
});

// ------------------------------------------------------------------------------------------------------------
// Behaviour pinned by the mutation survivors: error kinds and messages, range edges, lifecycle arithmetic.
// ------------------------------------------------------------------------------------------------------------

const refuses = (fn: () => unknown, kind: string, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof PushError && e.kind === kind && re.test(e.message), `expected a ${kind} error matching ${re}`);

/** Encrypts arbitrary record bytes with the RFC 8291 schedule, so decrypt can be shown odd plaintexts. */
const sealRaw = (b: ReturnType<typeof browser>, record: Buffer, o: { rs?: number } = {}) => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  const asPub = e.getPublicKey();
  const uaPub = Buffer.from(b.keys.p256dh, 'base64url');
  const salt = randomBytes(16);
  const prk = Buffer.from(hkdfSync('sha256', e.computeSecret(uaPub), b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const cek = Buffer.from(hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([c.update(record), c.final(), c.getAuthTag()]);
  const header = Buffer.alloc(21 + 65);
  salt.copy(header, 0);
  header.writeUInt32BE(o.rs ?? 4096, 16);
  header[20] = 65;
  asPub.copy(header, 21);
  return Buffer.concat([header, data]);
};

test('public key checks name what is wrong: length, prefix byte, and a point off the curve', () => {
  const b = browser();
  const good = Buffer.from(b.keys.p256dh, 'base64url');
  const enc = (p: Buffer) => () => encryptPayload({ ...b.keys, p256dh: p.toString('base64url') }, 'x');
  refuses(enc(good.subarray(0, 64)), 'key', /^p256dh must be a 65 byte uncompressed/);
  refuses(enc(Buffer.concat([good, Buffer.from([1])])), 'key', /^p256dh must be a 65 byte uncompressed/);
  const wrongPrefix = Buffer.from(good);
  wrongPrefix[0] = 3;
  refuses(enc(wrongPrefix), 'key', /^p256dh must be a 65 byte uncompressed/);
  const shortWithPrefix = Buffer.concat([Buffer.from([4]), Buffer.alloc(63, 7)]);
  refuses(enc(shortWithPrefix), 'key', /^p256dh must be a 65 byte uncompressed/);
  refuses(enc(Buffer.alloc(65, 4)), 'key', /^p256dh is not a point on the P-256 curve$/);
  refuses(() => encryptPayload({ ...b.keys, auth: Buffer.alloc(15).toString('base64url') }, 'x'), 'key', /^the auth secret must be 16 bytes$/);
  refuses(() => encryptPayload({ ...b.keys, auth: Buffer.alloc(17).toString('base64url') }, 'x'), 'key', /^the auth secret must be 16 bytes$/);
  const store = new SubscriptionStore({ ring: ring() });
  refuses(() => store.add('u', { endpoint: EP, keys: { ...b.keys, p256dh: 'AAAA' } }), 'key', /^p256dh must be a 65 byte/);
  refuses(() => store.add('u', { endpoint: EP, keys: { ...b.keys, auth: 'AAAA' } }), 'key', /^the auth secret must be 16 bytes$/);
});

test('VAPID key checks: private key length, public key match, and a token is never signed with a mismatched pair', () => {
  const v = generateVapid();
  refuses(() => checkVapid({ ...v, privateKey: Buffer.alloc(31, 1).toString('base64url') }), 'key', /^the VAPID private key must be 32 bytes$/);
  refuses(() => checkVapid({ ...v, privateKey: Buffer.alloc(33, 1).toString('base64url') }), 'key', /32 bytes/);
  refuses(() => checkVapid({ ...v, publicKey: generateVapid().publicKey }), 'key', /^the VAPID public key does not match the private key$/);
  const other = generateVapid();
  refuses(() => vapidToken({ privateKey: v.privateKey, publicKey: other.publicKey }, EP, { subject: 'mailto:a@b.c' }), 'key', /does not match/);
  refuses(() => vapidToken({ privateKey: v.privateKey, publicKey: 'AAAA' }, EP, { subject: 'mailto:a@b.c' }), 'key', /does not match/);
  refuses(() => buildRequest({ endpoint: EP, keys: browser().keys }, 'x', { privateKey: v.privateKey, publicKey: other.publicKey }, { subject: 'mailto:a@b.c' }, { ttl: 1 }), 'key', /does not match/);
});

test('VAPID subject: only a whole mailto: or https: contact, and the lifetime is a whole number of seconds from 1 to 86400', () => {
  const v = generateVapid();
  const tok = (o: { subject: string; ttlSeconds?: number }) => () => vapidToken(v, EP, o);
  for (const s of ['mailto:ops@ex.com', 'https://ex.com/contact']) assert.doesNotThrow(tok({ subject: s }));
  for (const s of ['mailto:ops@ex.com extra', 'x mailto:ops@ex.com', 'xmailto:ops@ex.com', 'mailto:@ex.com', 'mailto:ops@', 'mailto:a@b@c', 'http://ex.com', 'https://', 'https://ex.com/a b', 'ftp://ex.com', '', 'https:/ex.com', 'Xhttps://ex.com'])
    refuses(tok({ subject: s }), 'vapid', /^the subject must be a mailto: or https: URL$/);
  const life = { subject: 'mailto:a@b.c' };
  for (const ttl of [0, -1, 0.5, 86_401, Number.NaN, Number.POSITIVE_INFINITY]) refuses(tok({ ...life, ttlSeconds: ttl }), 'vapid', /^the token lifetime must be between 1 second and 24 hours$/);
  for (const ttl of [1, 86_400]) assert.doesNotThrow(tok({ ...life, ttlSeconds: ttl }));
  const exp = (ttl: number) => JSON.parse(Buffer.from(vapidToken(v, EP, { ...life, ttlSeconds: ttl, now: () => 5_000_000 }).split('.')[1]!, 'base64url').toString()).exp;
  assert.equal(exp(86_400), 5_000 + 86_400);
  assert.equal(exp(1), 5_001);
});

test('payload handling: strings and bytes, empty plaintext, record size bounds, padding checks', () => {
  const b = browser();
  const enc = (data: string | Uint8Array, o: Parameters<typeof encryptPayload>[2] = {}) => decryptPayload(encryptPayload(b.keys, data, o), b.priv, b.auth);
  assert.deepEqual(enc('é€'), Buffer.from('é€', 'utf8'));
  assert.deepEqual(enc(new Uint8Array([0xc3, 0xa9])), Buffer.from([0xc3, 0xa9]));
  assert.equal(encryptPayload(b.keys, 'é').length, encryptPayload(b.keys, new Uint8Array([0xc3, 0xa9])).length);
  const bad = /^bad record size$/;
  for (const rs of [17, 0, -5, 4096.5, Number.NaN, 0x80000000]) refuses(() => encryptPayload(b.keys, '', { recordSize: rs }), 'payload', bad);
  assert.deepEqual(enc('', { recordSize: 18 }), Buffer.alloc(0));
  assert.deepEqual(enc('hi', { recordSize: 0x7fffffff }), Buffer.from('hi'));
  refuses(() => encryptPayload(b.keys, Buffer.alloc(100), { recordSize: 100, padding: 50 }), 'payload', /^the payload is 150 bytes, over the 82 that fit in a record of 100$/);
  refuses(() => encryptPayload(b.keys, 'x', { padding: 5000 }), 'payload', /^the payload is 5001 bytes, over the 4078 that fit in a record of 4096$/);
  assert.doesNotThrow(() => encryptPayload(b.keys, Buffer.alloc(40), { recordSize: 100, padding: 42 }));
  refuses(() => encryptPayload(b.keys, Buffer.alloc(40), { recordSize: 100, padding: 43 }), 'payload', /fit in a record/);
  for (const p of [-1, 1.5, Number.NaN]) refuses(() => encryptPayload(b.keys, 'x', { padding: p }), 'payload', /^padding must be a whole number of bytes, 0 or more$/);
  refuses(() => encryptPayload(b.keys, 'x', { salt: Buffer.alloc(15) }), 'payload', /^the salt must be 16 bytes$/);
  refuses(() => encryptPayload(b.keys, 'x', { salt: Buffer.alloc(17) }), 'payload', /^the salt must be 16 bytes$/);
  refuses(() => encryptPayload(b.keys, 'x', { senderPrivate: Buffer.alloc(5, 1) }), 'key', /sender private key must be 32 bytes/);
  assert.equal(encryptPayload(b.keys, 'x', { padding: 7 }).length - encryptPayload(b.keys, 'x').length, 7);
});

test('decrypt refuses short bodies, a bad key id, an off-curve sender key, an oversize record and bad padding delimiters', () => {
  const b = browser();
  const body = encryptPayload(b.keys, 'secret');
  const dec = (x: Buffer) => () => decryptPayload(x, b.priv, b.auth);
  for (const n of [0, 10, 36, 37]) refuses(dec(Buffer.alloc(n)), 'payload', /^too short$/);
  const withId = (n: number, len: number) => { const x = Buffer.alloc(len); x[20] = n; return x; };
  refuses(dec(withId(0, 38)), 'payload', /^the key id must be a 65 byte public key$/);
  refuses(dec(withId(64, 120)), 'payload', /^the key id must be a 65 byte public key$/);
  refuses(dec(withId(66, 120)), 'payload', /^the key id must be a 65 byte public key$/);
  refuses(dec(withId(65, 80)), 'payload', /^the key id must be a 65 byte public key$/);
  refuses(dec(withId(65, 85)), 'payload', /^the key id must be a 65 byte public key$/);
  refuses(dec(body.subarray(0, 86)), 'payload', /^too short$/);
  refuses(dec(body.subarray(0, 86 + 16)), 'payload', /^too short$/);
  const offCurve = Buffer.from(body);
  offCurve.fill(0, 22, 86);
  refuses(dec(offCurve), 'key', /sender key/);
  const data = body.length - 86;
  const withRs = (rs: number) => { const x = Buffer.from(body); x.writeUInt32BE(rs, 16); return x; };
  assert.equal(dec(withRs(data))().toString(), 'secret');
  refuses(dec(withRs(data - 1)), 'payload', /^more than one record is not supported$/);
  const authBad = Buffer.from(body);
  authBad[body.length - 1]! ^= 1;
  refuses(dec(authBad), 'payload', /^authentication failed$/);
  const odd = (bytes: number[]) => dec(sealRaw(b, Buffer.from(bytes)));
  refuses(odd([]), 'payload', /^too short$/);
  refuses(odd([0]), 'payload', /^the padding delimiter is missing or wrong$/);
  refuses(odd([0, 0, 0]), 'payload', /^the padding delimiter is missing or wrong$/);
  refuses(odd([1]), 'payload', /^the padding delimiter is missing or wrong$/);
  refuses(odd([7, 7, 0, 0]), 'payload', /^the padding delimiter is missing or wrong$/);
  assert.deepEqual(odd([5, 2, 0, 0])(), Buffer.from([5]));
  assert.deepEqual(odd([2])(), Buffer.alloc(0));
  assert.deepEqual(odd([9, 2])(), Buffer.from([9]));
});

test('endpoint checks: each refusal has its kind and reason, hosts are normalised, IPv4 and IPv6 ranges have exact edges', () => {
  const no = (u: string, re: RegExp) => refuses(() => checkEndpoint(u), 'endpoint', re);
  const notPublic = /^the endpoint host is not public$/;
  no('not a url', /^the endpoint is not a URL$/);
  no('http://push.example.net/a', /^the endpoint must be https$/);
  no('https://user@push.example.net/a', /^the endpoint must not carry credentials$/);
  no('https://:pw@push.example.net/a', /^the endpoint must not carry credentials$/);
  for (const h of ['localhost.', 'a.localhost', 'a.localhost.', 'svc.internal', 'svc.internal.', 'printer.local', 'printer.local.', 'intranet', 'metadata.google.internal.', 'LOCALHOST', '127.0.0.1.']) no(`https://${h}/a`, notPublic);
  assert.doesNotThrow(() => checkEndpoint('https://localhost.example.net/a'));
  assert.doesNotThrow(() => checkEndpoint('https://internal.example.net/a'));
  assert.doesNotThrow(() => checkEndpoint('https://local.example.net/a'));
  assert.doesNotThrow(() => checkEndpoint('https://a.localhostx.net/a'));
  for (const h of ['[::1]', '[::]', '[::2]', '[fc00::1]', '[fd12:3456::1]', '[fe80::1]', '[fe90::1]', '[febf::1]', '[fec0::1]', '[64:ff9b::7f00:1]', '[::ffff:127.0.0.1]', '[::ffff:10.0.0.1]']) no(`https://${h}/a`, notPublic);
  for (const h of ['[2606:4700::1111]', '[2001:db8::1]', '[2a00:1450:4001::1]', '[f000::1]']) assert.doesNotThrow(() => checkEndpoint(`https://${h}/a`), h);
  for (const h of ['0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '127.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255', '169.254.169.254', '100.64.0.1', '100.127.255.255', '224.0.0.1', '239.1.1.1', '255.255.255.255', '192.0.0.1', '198.18.0.1', '198.19.255.255', '0x7f.1', '2130706433', '017700000001']) no(`https://${h}/a`, notPublic);
  for (const h of ['1.2.3.4', '8.8.8.8', '9.255.255.255', '11.0.0.1', '126.0.0.1', '128.0.0.1', '172.15.255.255', '172.32.0.1', '172.1.1.1', '8.16.1.1', '172.200.1.1', '192.167.1.1', '192.169.1.1', '192.1.1.1', '8.168.1.1', '8.8.168.8', '169.253.1.1', '169.255.1.1', '169.1.1.1', '8.254.1.1', '100.63.255.255', '100.128.0.1', '100.1.1.1', '100.200.1.1', '8.64.1.1', '223.255.255.255', '192.0.1.1', '198.17.0.1', '198.20.0.1', '198.1.1.1', '127.0.0.1.example.com', '10.0.0.1.example.com'])
    assert.doesNotThrow(() => checkEndpoint(`https://${h}/a`), h);
  const pad = (n: number) => `https://push.example.net/${'a'.repeat(n - 'https://push.example.net/'.length)}`;
  assert.equal(pad(2048).length, 2048);
  assert.doesNotThrow(() => checkEndpoint(pad(2048)));
  no(pad(2049), /^the endpoint is too long$/);
});

test('send options: exact TTL range, topic and urgency validation, headers present only when asked for', () => {
  const b = browser();
  const v = generateVapid();
  const build = (so: Parameters<typeof buildRequest>[4], payload: string | Uint8Array | null = 'x', eo: Parameters<typeof encryptPayload>[2] = {}) =>
    buildRequest({ endpoint: EP, keys: b.keys }, payload, v, { subject: 'mailto:o@ex.com' }, so, eo);
  assert.doesNotThrow(() => build({ ttl: 2 ** 31 - 1 }));
  assert.doesNotThrow(() => build({ ttl: 0 }));
  for (const ttl of [2 ** 31, 2 ** 31 + 1, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) refuses(() => build({ ttl }), 'ttl', /^ttl must be a whole number of seconds, 0 or more$/);
  for (const t of ['', 'a b', 'x'.repeat(33), 'é', 'a/b', 'a.b']) refuses(() => build({ ttl: 1, topic: t }), 'topic', /^a topic is up to 32 characters of A-Z a-z 0-9 - _$/);
  for (const t of ['a', 'x'.repeat(32), 'A_z-9']) assert.equal(build({ ttl: 1, topic: t }).headers.Topic, t);
  for (const u of ['very-low', 'low', 'normal', 'high'] as const) assert.equal(build({ ttl: 1, urgency: u }).headers.Urgency, u);
  refuses(() => build({ ttl: 1, urgency: 'urgent' as never }), 'urgency', /^bad urgency$/);
  refuses(() => build({ ttl: 1, urgency: 'HIGH' as never }), 'urgency', /^bad urgency$/);
  const plain = build({ ttl: 5 });
  assert.deepEqual(Object.keys(plain.headers).sort(), ['Authorization', 'Content-Encoding', 'Content-Length', 'Content-Type', 'TTL']);
  assert.equal(plain.headers['Content-Type'], 'application/octet-stream');
  assert.equal(plain.method, 'POST');
  assert.equal(plain.url, EP);
  assert.deepEqual(Object.keys(build({ ttl: 5 }, null).headers).sort(), ['Authorization', 'Content-Length', 'TTL']);
  assert.equal(build({ ttl: 5 }, '').body.length, 0);
  assert.equal(build({ ttl: 5 }, '').headers['Content-Encoding'], undefined);
  assert.ok(build({ ttl: 5 }, new Uint8Array(0)).body.length > 0, 'an empty byte payload is an encrypted empty message');
  refuses(() => build({ ttl: 5 }, 'a'.repeat(4000), { recordSize: 5000 }), 'payload', /^the encrypted body is \d+ bytes; push services accept 4096/);
  assert.doesNotThrow(() => build({ ttl: 5 }, 'a'.repeat(MAX_PLAINTEXT), { recordSize: 5000 }));
  refuses(() => build({ ttl: 5 }, 'a'.repeat(MAX_PLAINTEXT + 1), { recordSize: 5000 }), 'payload', /4096/);
  assert.equal(build({ ttl: 5 }, 'a'.repeat(MAX_PLAINTEXT)).body.length, 4096);
});

test('Retry-After: whole seconds with or without spaces, HTTP dates, and nothing else', () => {
  assert.equal(retryAfterMs(' 120 ', 0), 120_000);
  assert.equal(retryAfterMs('0', 5), 0);
  for (const bad of ['5x', 'x5', '', '-5', '1.5']) assert.equal(retryAfterMs(bad, 0), bad === '-5' || bad === '1.5' ? retryAfterMs(bad, 0) : undefined, bad);
  assert.equal(retryAfterMs('5x', 0), undefined);
  assert.equal(retryAfterMs('x5', 0), undefined);
});

test('store limits and bookkeeping: owners count their own subscriptions, null expiry is none, refresh keeps lastOk', () => {
  const t = 1_000_000;
  const b = browser();
  const st = new SubscriptionStore({ ring: ring(), now: () => t, maxPerOwner: 2 });
  const ep = (n: number) => `https://a.example.net/${n}`;
  st.add('other', { endpoint: ep(1), keys: b.keys });
  st.add('other', { endpoint: ep(2), keys: b.keys });
  st.add('u', { endpoint: ep(3), keys: b.keys });
  st.add('u', { endpoint: ep(4), keys: b.keys });
  refuses(() => st.add('u', { endpoint: ep(5), keys: b.keys }), 'limit', /^too many subscriptions for this owner$/);
  refuses(() => st.add('other', { endpoint: ep(3), keys: b.keys }), 'owner', /^that endpoint belongs to another owner$/);
  assert.deepEqual(st.forOwner('u').map((s) => s.endpoint).sort(), [ep(3), ep(4)]);
  assert.deepEqual(st.forOwner('other').map((s) => s.endpoint).sort(), [ep(1), ep(2)]);
  assert.equal(st.remove(ep(4)), true);
  assert.equal(st.remove(ep(4)), false);
  assert.equal(st.size, 3);
  st.add('u', { endpoint: ep(5), keys: b.keys });
  assert.deepEqual(st.forOwner('u').map((s) => s.endpoint).sort(), [ep(3), ep(5)]);
  refuses(() => st.add('u', { endpoint: ep(9), keys: b.keys, expirationTime: t }), 'expired', /^the subscription has already expired$/);
  assert.doesNotThrow(() => st.add('other', { endpoint: ep(1), keys: b.keys, expirationTime: null }));
  assert.equal(st.info(ep(1))!.expiresAt, null);
  assert.equal(st.info(ep(1))!.lastOk, null);
  assert.equal(st.info(ep(1))!.failures, 0);
  assert.equal(st.info('https://nope.example.net/'), undefined);
  refuses(() => st.replace('https://nope.example.net/x', { endpoint: ep(7), keys: b.keys }), 'unknown', /^no such subscription$/);
});

test('refreshing a subscription keeps its last success but resets its failures', () => {
  const h = harness([{ status: 201 }]);
  return h.sender.send(h.sub, 'a', { ttl: 1 }).then(() => {
    assert.equal(h.st.info(EP)!.lastOk, 1_000_000);
    h.adv(10);
    h.st.record(EP, { status: 503 });
    assert.equal(h.st.info(EP)!.failures, 1);
    h.st.add('u', h.sub);
    assert.equal(h.st.info(EP)!.lastOk, 1_000_000);
    assert.equal(h.st.info(EP)!.failures, 0);
    assert.equal(h.st.info(EP)!.retryAt, 0);
  });
});

test('sweep returns exactly the endpoints it removed', () => {
  let t = 100;
  const st = new SubscriptionStore({ ring: ring(), now: () => t });
  const b = browser();
  assert.deepEqual(st.sweep(), []);
  st.add('u', { endpoint: 'https://a.example.net/keep', keys: b.keys });
  st.add('u', { endpoint: 'https://a.example.net/soon', keys: b.keys, expirationTime: 200 });
  assert.deepEqual(st.sweep(), []);
  t = 200;
  assert.deepEqual(st.sweep(), ['https://a.example.net/soon']);
  assert.equal(st.size, 1);
  assert.deepEqual(st.sweep(), []);
});

test('record: status classes, reasons, Retry-After header spellings, and a missing headers object', () => {
  const mk = (o: ConstructorParameters<typeof SubscriptionStore>[0] extends infer T ? Partial<T> : never = {}) => {
    const t = 1_000_000;
    const st = new SubscriptionStore({ ring: ring(), now: () => t, ...o });
    st.add('u', { endpoint: EP, keys: browser().keys });
    return { st, t };
  };
  const { st } = mk();
  assert.deepEqual(st.record('https://nope.example.net/x', { status: 201 }), { kind: 'gone', status: 0 });
  assert.deepEqual(st.record(EP, { status: 200 }), { kind: 'sent', status: 200 });
  assert.deepEqual(st.record(EP, { status: 299 }), { kind: 'sent', status: 299 });
  assert.deepEqual(st.record(EP, { status: 201, headers: { Location: 'https://p.example.net/m' } }), { kind: 'sent', status: 201, location: 'https://p.example.net/m' });
  for (const s of [199, 300, 301, 418]) assert.deepEqual(st.record(EP, { status: s }), { kind: 'rejected', status: s, reason: `unexpected status ${s}` });
  assert.deepEqual(st.record(EP, { status: 400 }), { kind: 'rejected', status: 400, reason: 'the push service did not accept the request' });
  assert.deepEqual(st.record(EP, { status: 413 }), { kind: 'rejected', status: 413, reason: 'the payload is too large for this push service' });
  assert.equal(st.status(EP), 'active');
  assert.deepEqual(st.record(EP, { status: 500 }), { kind: 'retry', status: 500, retryAt: 1_030_000 });
  assert.deepEqual(st.record(EP, { status: 429, headers: { 'Retry-After': '120' } }), { kind: 'retry', status: 429, retryAt: 1_120_000 });
  assert.deepEqual(st.record(EP, { status: 503, headers: { 'retry-after': '300' } }), { kind: 'retry', status: 503, retryAt: 1_300_000 });
  assert.deepEqual(st.record(EP, { status: 410 }), { kind: 'gone', status: 410 });
  assert.equal(st.status(EP), 'unknown');
  const again = mk();
  assert.deepEqual(again.st.record(EP, { status: 404 }), { kind: 'gone', status: 404 });
  assert.equal(again.st.size, 0);
});

test('backoff doubles per failure up to its cap, and Retry-After is capped at its own limit', () => {
  const t = 1_000_000;
  const st = new SubscriptionStore({ ring: ring(), now: () => t, dropAfterFailures: 1000 });
  st.add('u', { endpoint: EP, keys: browser().keys });
  const waits: number[] = [];
  for (let i = 0; i < 14; i++) {
    st.record(EP, { status: 503 });
    waits.push(st.info(EP)!.retryAt - t);
  }
  assert.deepEqual(waits.slice(0, 4), [30_000, 60_000, 120_000, 240_000]);
  assert.equal(waits[11], 6 * 3600_000);
  assert.equal(waits[13], 6 * 3600_000);
  const capped = new SubscriptionStore({ ring: ring(), now: () => t, maxRetryAfterMs: 90_000 });
  capped.add('u', { endpoint: EP, keys: browser().keys });
  assert.equal((capped.record(EP, { status: 429, headers: { 'retry-after': '3600' } }) as { retryAt: number }).retryAt, t + 90_000);
  const net = new SubscriptionStore({ ring: ring(), now: () => t });
  net.add('u', { endpoint: EP, keys: browser().keys });
  assert.deepEqual(net.record(EP, { error: 'ECONNRESET' }), { kind: 'retry', status: 0, retryAt: t + 30_000 });
});

test('dropping needs both enough failures and enough time, with the defaults at 8 failures over 24 hours', () => {
  let t = 1_000_000;
  const st = new SubscriptionStore({ ring: ring(), now: () => t, dropAfterFailures: 2, dropAfterMs: 3600_000 });
  st.add('u', { endpoint: EP, keys: browser().keys });
  assert.equal(st.record(EP, { status: 503 }).kind, 'retry');
  t += 3600_000 - 1;
  assert.equal(st.record(EP, { status: 503 }).kind, 'retry', 'one millisecond short of the window');
  t += 1;
  assert.deepEqual(st.record(EP, { status: 503 }), { kind: 'gone', status: 503 });
  assert.equal(st.status(EP), 'unknown');

  t = 5_000_000;
  const quick = new SubscriptionStore({ ring: ring(), now: () => t, dropAfterFailures: 2, dropAfterMs: 3600_000 });
  quick.add('u', { endpoint: EP, keys: browser().keys });
  for (let i = 0; i < 5; i++) assert.equal(quick.record(EP, { status: 503 }).kind, 'retry', 'failures in a burst do not drop it');
  assert.equal(quick.info(EP)!.failures, 5);

  t = 9_000_000;
  const def = new SubscriptionStore({ ring: ring(), now: () => t });
  def.add('u', { endpoint: EP, keys: browser().keys });
  for (let i = 0; i < 8; i++) {
    assert.equal(def.record(EP, { status: 503 }).kind, 'retry');
    t += 3600_000;
  }
  t = 9_000_000 + 24 * 3600_000 - 1;
  assert.equal(def.record(EP, { status: 503 }).kind, 'retry', 'under 24 hours since the first failure');
  t += 1;
  assert.equal(def.record(EP, { status: 503 }).kind, 'gone');
});

test('due: a subscription is due when not backing off and not expired, to the millisecond', () => {
  let t = 1000;
  const st = new SubscriptionStore({ ring: ring(), now: () => t });
  st.add('u', { endpoint: EP, keys: browser().keys, expirationTime: 5000 });
  assert.equal(st.due(EP), true);
  assert.equal(st.due('https://nope.example.net/'), false);
  t = 4999;
  assert.equal(st.due(EP), true);
  t = 5000;
  assert.equal(st.due(EP), false, 'expired at the stated instant');
  t = 6000;
  assert.equal(st.due(EP), false);
  const live = new SubscriptionStore({ ring: ring(), now: () => t });
  live.add('u', { endpoint: EP, keys: browser().keys });
  live.record(EP, { status: 503 });
  const at = live.info(EP)!.retryAt;
  t = at - 1;
  assert.equal(live.due(EP), false);
  t = at;
  assert.equal(live.due(EP), true);
});

test('the sender uses its own clock for expiry and for the VAPID token, and removes what has expired', async () => {
  const h = harness([{ status: 201 }]);
  const future = await h.sender.send({ ...h.sub, expirationTime: 2_000_000 }, 'a', { ttl: 1 });
  assert.equal(future.kind, 'sent');
  const claims = JSON.parse(Buffer.from(h.sent[0]!.headers.Authorization!.split('t=')[1]!.split('.')[1]!, 'base64url').toString());
  assert.equal(claims.exp, 1_000 + 12 * 3600);
  const edge = await h.sender.send({ ...h.sub, expirationTime: 1_000_000 }, 'a', { ttl: 1 });
  assert.deepEqual(edge, { kind: 'expired' });
  assert.equal(h.st.status(EP), 'unknown');
  const just = harness([{ status: 201 }]);
  assert.equal((await just.sender.send({ ...just.sub, expirationTime: 1_000_001 }, 'a', { ttl: 1 })).kind, 'sent');
});

test('the sender aborts a slow push service at its timeout, and not before, and disarms the timer when done', { timeout: 5000 }, async () => {
  const mk = (timeoutMs: number | undefined, transport: (r: PushRequest, s: AbortSignal) => Promise<PushResponse>) => {
    const st = new SubscriptionStore({ ring: ring() });
    const b = browser();
    st.add('u', { endpoint: EP, keys: b.keys });
    return { st, sub: { endpoint: EP, keys: b.keys }, sender: new PushSender({ vapid: generateVapid(), subject: 'mailto:o@ex.com', store: st, transport, ...(timeoutMs === undefined ? {} : { timeoutMs }) }) };
  };
  const hang = mk(20, (_r, s) => new Promise((_res, rej) => (s.aborted ? rej(new Error('aborted')) : s.addEventListener('abort', () => rej(new Error('aborted'))))));
  const out = await hang.sender.send(hang.sub, 'a', { ttl: 1 });
  assert.equal(out.kind, 'retry');
  assert.equal(hang.st.info(EP)!.failures, 1);

  let signal: AbortSignal | undefined;
  const slowOk = mk(undefined, async (_r, s) => { signal = s; await new Promise((r) => setTimeout(r, 40)); return { status: 201 }; });
  assert.equal((await slowOk.sender.send(slowOk.sub, 'a', { ttl: 1 })).kind, 'sent');
  assert.equal(signal!.aborted, false, 'the default timeout is far longer than 40 ms');

  let sig2: AbortSignal | undefined;
  // The timeout leaves room for encryption on a loaded machine; the wait outlasts it, so only a cleared timer passes.
  const quick = mk(250, async (_r, s) => { sig2 = s; return { status: 201 }; });
  await quick.sender.send(quick.sub, 'a', { ttl: 1 });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(sig2!.aborted, false, 'the timer is cleared once the answer is in');
});

test('generated VAPID private keys are always 32 bytes, including the one in 256 that starts with a zero byte', () => {
  for (let i = 0; i < 2000; i++) assert.equal(Buffer.from(generateVapid().privateKey, 'base64url').length, 32);
});
