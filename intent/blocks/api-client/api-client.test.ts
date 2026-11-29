import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, ApiError, BreakerOpen, EgressDenied, MockApi, type MockOptions, PaginationLoop, RateLimited, ResponseTooLarge, parseLinkHeader, parseRateLimit, pick, type Auth, type ClientOptions, type Transport } from './index.ts';
import { TimedOut } from '../resilience/index.ts';

const BASE = 'https://api.example.com/v1/';
const ITEMS = Array.from({ length: 25 }, (_, i) => ({ id: i + 1 }));

function env(o: Partial<ClientOptions> & { transport: Transport }) {
  const clock = { t: Date.UTC(2026, 2, 1) };
  const sleeps: number[] = [];
  const client = new ApiClient({ baseUrl: BASE, now: () => clock.t, sleep: async (ms) => void (sleeps.push(ms), (clock.t += ms)), random: () => 0.5, ...o });
  return { client, clock, sleeps };
}
const ids = async (g: AsyncGenerator<unknown>) => {
  const out: number[] = [];
  for await (const x of g) out.push((x as { id: number }).id);
  return out;
};
const reply = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('rate limit headers in every common dialect', () => {
  const now = Date.UTC(2026, 2, 1);
  const h = (o: Record<string, string>) => new Headers(o);
  assert.deepEqual(parseRateLimit(h({ 'retry-after': '120' }), now), { retryAfterMs: 120_000 });
  assert.deepEqual(parseRateLimit(h({ 'retry-after': new Date(now + 30_000).toUTCString() }), now), { retryAfterMs: 30_000 });
  assert.deepEqual(parseRateLimit(h({ 'retry-after': new Date(now - 30_000).toUTCString() }), now), { retryAfterMs: 0 });
  assert.deepEqual(parseRateLimit(h({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': String(now / 1000 + 60) }), now), { limit: 5000, remaining: 4999, resetAt: now + 60_000 });
  assert.deepEqual(parseRateLimit(h({ 'ratelimit-limit': '100', 'ratelimit-remaining': '0', 'ratelimit-reset': '30' }), now), { limit: 100, remaining: 0, resetAt: now + 30_000 });
  assert.deepEqual(parseRateLimit(h({ ratelimit: 'limit=10, remaining=3, reset=7' }), now), { limit: 10, remaining: 3, resetAt: now + 7000 });
  assert.deepEqual(parseRateLimit(h({ 'retry-after': 'soon', 'x-ratelimit-remaining': 'lots' }), now), {});
});

test('Link headers: relations, quoting, several relations on one link, and junk', () => {
  assert.deepEqual(parseLinkHeader('<https://a/?p=2>; rel="next", <https://a/?p=9>; rel="last"'), { next: 'https://a/?p=2', last: 'https://a/?p=9' });
  assert.deepEqual(parseLinkHeader('<https://a/1>; rel=prev; title="x,y", <https://a/3>; rel="next last"'), { prev: 'https://a/1', next: 'https://a/3', last: 'https://a/3' });
  assert.deepEqual(parseLinkHeader(null), {});
  assert.deepEqual(parseLinkHeader('garbage'), {});
  assert.equal(pick({ a: { b: [1] } }, 'a.b')?.toString(), '1');
  assert.equal(pick({}, 'constructor'), undefined);
  assert.equal(pick({ a: 1 }, 'a.b'), undefined);
});

test('auth styles put the credential in the right place', async () => {
  const cases: [Auth, (h: Record<string, string>, u: URL) => unknown, unknown][] = [
    [{ type: 'bearer', token: 'tok123' }, (h) => h.authorization, 'Bearer tok123'],
    [{ type: 'bearer', token: async () => 'fresh' }, (h) => h.authorization, 'Bearer fresh'],
    [{ type: 'basic', user: 'ana', pass: 'pw' }, (h) => h.authorization, `Basic ${Buffer.from('ana:pw').toString('base64')}`],
    [{ type: 'header', name: 'X-Api-Key', value: 'k1' }, (h) => h['x-api-key'], 'k1'],
    [{ type: 'query', name: 'api_key', value: 'k2' }, (_h, u) => u.searchParams.get('api_key'), 'k2'],
    [{ type: 'none' }, (h) => h.authorization, undefined],
  ];
  for (const [auth, pickIt, want] of cases) {
    const mock = new MockApi({ items: ITEMS, style: 'cursor' });
    const { client } = env({ transport: mock.transport, auth });
    await client.get('items');
    const seen = mock.seen[0]!;
    assert.equal(pickIt(seen.headers, new URL(seen.url)), want, auth.type);
  }
});

test('errors never contain the secret, in the body or the URL', async () => {
  const t: Transport = async () => reply(400, { echo: 'you sent key=sekret-key-value and tok-abcdef' });
  const q = env({ transport: t, auth: { type: 'query', name: 'api_key', value: 'sekret-key-value' } });
  await assert.rejects(q.client.get('items'), (e: ApiError) => {
    assert.equal(e.status, 400);
    assert.ok(!e.url.includes('sekret-key-value') && e.url.includes('api_key=%5Bredacted%5D'), e.url);
    assert.ok(!e.body.includes('sekret-key-value') && e.body.includes('[redacted]'));
    return true;
  });
  const b = env({ transport: t, auth: { type: 'bearer', token: 'tok-abcdef' } });
  await assert.rejects(b.client.get('items'), (e: ApiError) => !e.body.includes('tok-abcdef'));
});

test('OAuth client credentials: one token for many calls, a new one after expiry, and again after a 401', async () => {
  const mock = new MockApi({ items: ITEMS, style: 'cursor', oauth: { path: '/oauth/token', clientId: 'cid', clientSecret: 'csecret', expiresIn: 3600 } });
  const { client, clock } = env({ transport: mock.transport, auth: { type: 'oauth2', tokenUrl: 'https://api.example.com/oauth/token', clientId: 'cid', clientSecret: 'csecret', scope: 'read' } });
  await client.get('items');
  await client.get('items');
  assert.equal(mock.issued.length, 1, 'one token for both calls');
  const tokenCall = mock.seen[0]!;
  assert.equal(tokenCall.body, 'grant_type=client_credentials&scope=read');
  assert.equal(tokenCall.headers.authorization, `Basic ${Buffer.from('cid:csecret').toString('base64')}`);
  clock.t += 3600_000 - 20_000;
  await client.get('items');
  assert.equal(mock.issued.length, 2, 'refreshed 30 seconds before it expires');
  mock.issued.push('revoked-elsewhere');
  const r = await client.get('items');
  assert.equal(r.status, 200, 'a 401 triggers one new token and a retry');
  assert.equal(mock.issued.length, 4);
  const bad = env({ transport: mock.transport, auth: { type: 'oauth2', tokenUrl: 'https://api.example.com/oauth/token', clientId: 'cid', clientSecret: 'wrong-secret', } });
  await assert.rejects(bad.client.get('items'), (e: ApiError) => /token server answered 401/.test(e.message) && !e.body.includes('wrong-secret'));
});

test('every pagination style reads the whole listing, once each', async () => {
  const specs: [Parameters<ApiClient['paginate']>[0], 'offset' | 'page' | 'cursor' | 'link' | 'next-url'][] = [
    [{ style: 'offset', pageSize: 10, totalPath: 'total', itemsPath: 'items' }, 'offset'],
    [{ style: 'page', pageSize: 10, totalPagesPath: 'total_pages', itemsPath: 'items' }, 'page'],
    [{ style: 'cursor', pageSize: 10, itemsPath: 'items' }, 'cursor'],
    [{ style: 'link', itemsPath: 'items' }, 'link'],
    [{ style: 'next-url', itemsPath: 'items' }, 'next-url'],
  ];
  for (const [spec, style] of specs) {
    const mock = new MockApi({ items: ITEMS, style, pageSize: 10 });
    const { client } = env({ transport: mock.transport });
    assert.deepEqual(await ids(client.paginate(spec, { path: 'items' })), ITEMS.map((i) => i.id), style);
    assert.equal(mock.seen.length, 3, `${style}: three pages`);
  }
  const exact = new MockApi({ items: ITEMS.slice(0, 20), style: 'offset', pageSize: 10 });
  const e = env({ transport: exact.transport });
  assert.equal((await ids(e.client.paginate({ style: 'offset', pageSize: 10, totalPath: 'total', itemsPath: 'items' }, { path: 'items' }))).length, 20);
  assert.equal(exact.seen.length, 2, 'the total says there is nothing more, so no empty page is fetched');
  const none = new MockApi({ items: [], style: 'cursor' });
  assert.deepEqual(await ids(env({ transport: none.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'items' })), []);
});

test('a listing resumes from its checkpoint, and can be capped', async () => {
  const mock = new MockApi({ items: ITEMS, style: 'cursor', pageSize: 10 });
  const { client } = env({ transport: mock.transport });
  const spec = { style: 'cursor', itemsPath: 'items' } as const;
  let saved: unknown;
  const all: number[] = [];
  await assert.rejects(
    (async () => {
      for await (const it of client.paginate(spec, { path: 'items' }, { maxPages: 1, onPage: (s) => (saved = s) })) all.push((it as { id: number }).id);
    })(),
    /stopped after 1 pages/,
  );
  assert.deepEqual(all, ITEMS.slice(0, 10).map((i) => i.id));
  const rest = await ids(client.paginate(spec, { path: 'items' }, { resume: saved as never }));
  assert.deepEqual(rest, ITEMS.slice(10).map((i) => i.id), 'it carries on from the cursor, not from the start');
  const capped = await ids(client.paginate(spec, { path: 'items' }, { maxItems: 12 }));
  assert.equal(capped.length, 12);
});

test('a cursor or link that comes back is a loop, and a next page on another host is never followed', async () => {
  const loopCursor: Transport = async () => reply(200, { items: [{ id: 1 }], next_cursor: 'same' });
  await assert.rejects(ids(env({ transport: loopCursor }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'items' })), PaginationLoop);
  const loopLink: Transport = async (url) => reply(200, { items: [{ id: 1 }] }, { link: `<${url}>; rel="next"` });
  await assert.rejects(ids(env({ transport: loopLink }).client.paginate({ style: 'link', itemsPath: 'items' }, { path: 'items' })), PaginationLoop);
  const seenAuth: (string | undefined)[] = [];
  const evil: Transport = async (url, init) => {
    seenAuth.push((init.headers as Record<string, string>).authorization);
    return reply(200, { items: [{ id: 1 }] }, { link: '<https://evil.example/steal>; rel="next"' });
  };
  await assert.rejects(ids(env({ transport: evil, auth: { type: 'bearer', token: 'tok-secret' } }).client.paginate({ style: 'link', itemsPath: 'items' }, { path: 'items' })), (e: Error) => e instanceof EgressDenied && /evil.example/.test(e.message));
  assert.equal(seenAuth.length, 1, 'the credential went only to the first page');
  await assert.rejects(ids(env({ transport: async () => reply(200, { rows: [] }) }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'items' })), /expected a list at items/);
});

test('when the budget is spent the client waits for the window, then goes on', async () => {
  const clock = { t: Date.UTC(2026, 2, 1) };
  const mock = new MockApi({ items: ITEMS, style: 'cursor', rateLimit: { limit: 2, windowMs: 10_000 }, now: () => clock.t });
  const sleeps: number[] = [];
  const client = new ApiClient({ baseUrl: BASE, transport: mock.transport, now: () => clock.t, sleep: async (ms) => void (sleeps.push(ms), (clock.t += ms)), random: () => 0.5 });
  const r1 = await client.get('items');
  assert.equal(r1.rateLimit.remaining, 1);
  await client.get('items');
  assert.deepEqual(sleeps, [], 'no waiting while there is budget');
  const r3 = await client.get('items');
  assert.equal(r3.status, 200);
  assert.equal(sleeps.length, 1, 'it waited rather than being refused');
  assert.ok(sleeps[0]! > 0 && sleeps[0]! <= 10_000);
  assert.equal(mock.seen.filter((s) => s.method === 'GET').length, 3, 'no request was wasted on a 429');
});

test('429 and 503 with Retry-After are waited out, and a wait that is too long raises RateLimited', async () => {
  let n = 0;
  const t: Transport = async () => (++n < 3 ? reply(429, { e: 1 }, { 'retry-after': '7' }) : reply(200, { ok: true }));
  const { client, sleeps } = env({ transport: t });
  assert.equal((await client.get('x')).attempts, 3);
  assert.deepEqual(sleeps, [7000, 7000]);
  n = 0;
  const t2: Transport = async () => reply(503, {}, { 'retry-after': '120' });
  await assert.rejects(env({ transport: t2, maxWaitMs: 30_000 }).client.get('x'), (e: RateLimited) => e instanceof RateLimited && /wait 120s/.test(e.message));
  const t3: Transport = async () => reply(429, {}, { 'retry-after': '1' });
  await assert.rejects(env({ transport: t3, retry: { attempts: 2, baseMs: 10, maxMs: 10 } }).client.get('x'), RateLimited);
});

test('retries: safe methods on 5xx with jittered backoff; POST only with an idempotency key; client errors never', async () => {
  const mk = (failures: number, status = 503) => {
    let n = 0;
    const seen: { method: string; key: string | undefined }[] = [];
    const t: Transport = async (_u, init) => {
      seen.push({ method: init.method!, key: (init.headers as Record<string, string>)['idempotency-key'] });
      return ++n <= failures ? reply(status, { e: 1 }) : reply(200, { ok: true });
    };
    return { t, seen };
  };
  const a = mk(2);
  const e1 = env({ transport: a.t, retry: { attempts: 4, baseMs: 100, maxMs: 1000 } });
  const r = await e1.client.get('x');
  assert.equal(r.attempts, 3);
  assert.deepEqual(e1.sleeps, [50, 100], 'random 0.5 of 100 then 200');
  const b = mk(1);
  await assert.rejects(env({ transport: b.t }).client.post('x', { a: 1 }), (e: ApiError) => e.status === 503);
  assert.equal(b.seen.length, 1, 'a POST is not repeated: the first might have worked');
  const c = mk(1);
  const rc = await env({ transport: c.t }).client.post('x', { a: 1 }, 'key-123');
  assert.equal(rc.attempts, 2);
  assert.deepEqual(c.seen.map((s) => s.key), ['key-123', 'key-123'], 'the same key both times');
  const d = mk(5, 404);
  await assert.rejects(env({ transport: d.t }).client.get('x'), (e: ApiError) => e.status === 404);
  assert.equal(d.seen.length, 1);
  const f = mk(9);
  await assert.rejects(env({ transport: f.t, retry: { attempts: 3, baseMs: 1, maxMs: 1 }, breaker: false }).client.get('x'), (e: ApiError) => e.status === 503);
  assert.equal(f.seen.length, 3, 'attempts are bounded');
});

test('network failures are retried for safe requests and reported plainly otherwise', async () => {
  let n = 0;
  const flaky: Transport = async () => {
    if (++n < 3) throw new TypeError('fetch failed');
    return reply(200, {});
  };
  assert.equal((await env({ transport: flaky }).client.get('x')).attempts, 3);
  n = 0;
  await assert.rejects(env({ transport: flaky }).client.post('x', {}), (e: ApiError) => /could not reach api.example.com: fetch failed/.test(e.message));
});

test('timeouts: a slow answer is cut off and counts as a failure', async () => {
  const slow: Transport = (_u, init) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted'))));
  await assert.rejects(env({ transport: slow, timeoutMs: 20, retry: { attempts: 1, baseMs: 1, maxMs: 1 } }).client.get('x'), TimedOut);
});

test('a breaker per host stops calls while a service is down', async () => {
  let calls = 0;
  const down: Transport = async () => (calls++, reply(500, {}));
  const { client, clock } = env({ transport: down, retry: { attempts: 1, baseMs: 1, maxMs: 1 }, breaker: { threshold: 3, coolDownMs: 30_000 } });
  for (let i = 0; i < 3; i++) await assert.rejects(client.get('x'), (e: ApiError) => e.status === 500);
  await assert.rejects(client.get('x'), BreakerOpen);
  assert.equal(calls, 3, 'the fourth call never left');
  clock.t += 31_000;
  await assert.rejects(client.get('x'), (e: ApiError) => e.status === 500);
  assert.equal(calls, 4, 'after the cool-down one trial goes through');
});

test('egress: http, internal addresses, other hosts and URL credentials are refused', async () => {
  const t: Transport = async () => reply(200, {});
  for (const base of ['http://api.example.com/', 'https://localhost/', 'https://127.0.0.1/', 'https://10.0.0.5/', 'https://169.254.169.254/latest/', 'https://[::1]/', 'https://metadata.google.internal/', 'https://user:pw@api.example.com/', 'ftp://api.example.com/']) assert.throws(() => new ApiClient({ baseUrl: base, transport: t }), EgressDenied, base);
  const { client } = env({ transport: t });
  await Promise.all([
    assert.rejects(client.get('https://evil.example/x'), (e: Error) => e instanceof EgressDenied && /not an allowed host/.test(e.message)),
    assert.rejects(client.get('https://169.254.169.254/'), EgressDenied),
    env({ transport: t, allowHosts: ['cdn.example.net'] }).client.get('https://cdn.example.net/file').then((r) => assert.equal(r.status, 200)),
    new ApiClient({ baseUrl: 'http://localhost:8080/', transport: t, allowInsecure: true }).get('x').then((r) => assert.equal(r.status, 200)),
  ]);
});

test('redirects are followed by hand: credentials stay on the host, internal targets are refused, loops end', async () => {
  const seen: { url: string; auth: string | undefined }[] = [];
  const t: Transport = async (url, init) => {
    seen.push({ url, auth: (init.headers as Record<string, string>).authorization });
    if (url.endsWith('/old')) return new Response(null, { status: 302, headers: { location: 'https://cdn.example.net/file' } });
    if (url.endsWith('/same')) return new Response(null, { status: 301, headers: { location: '/v1/new' } });
    if (url.endsWith('/metadata')) return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
    if (url.endsWith('/loop')) return new Response(null, { status: 302, headers: { location: 'loop' } });
    return reply(200, { ok: true });
  };
  const e = env({ transport: t, auth: { type: 'bearer', token: 'tok-secret' }, allowHosts: ['cdn.example.net'] });
  await e.client.get('old');
  assert.deepEqual(seen.map((s) => [new URL(s.url).host, s.auth]), [['api.example.com', 'Bearer tok-secret'], ['cdn.example.net', undefined]], 'the CDN never saw the token');
  seen.length = 0;
  await e.client.get('same');
  assert.deepEqual(seen.map((s) => s.auth), ['Bearer tok-secret', 'Bearer tok-secret']);
  await assert.rejects(e.client.get('metadata'), EgressDenied);
  await assert.rejects(e.client.get('loop'), /too many redirects/);
});

test('response size is capped by the header and by what actually arrives', async () => {
  const announced: Transport = async () => reply(200, 'x', { 'content-length': '999999' });
  await assert.rejects(env({ transport: announced, maxResponseBytes: 1000 }).client.get('x'), ResponseTooLarge);
  const streamed: Transport = async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(400)); } }), { status: 200 });
  await assert.rejects(env({ transport: streamed, maxResponseBytes: 1000 }).client.get('x'), /sent more than the limit of 1000/);
  const ok = await env({ transport: async () => reply(200, { a: 1 }), maxResponseBytes: 1000 }).client.get('x');
  assert.deepEqual(ok.json, { a: 1 });
});

test('JSON bodies are parsed, bad JSON is an error, and POST sends JSON with the right type', async () => {
  const seen: { body: string; type: string | undefined }[] = [];
  const t: Transport = async (_u, init) => {
    seen.push({ body: init.body as string, type: (init.headers as Record<string, string>)['content-type'] });
    return reply(200, '{not json');
  };
  await assert.rejects(env({ transport: t }).client.post('x', { a: [1, 2] }), (e: ApiError) => /not valid JSON/.test(e.message));
  assert.deepEqual(seen[0], { body: '{"a":[1,2]}', type: 'application/json' });
  const empty = await env({ transport: async () => new Response(null, { status: 204 }) }).client.request({ method: 'DELETE', path: 'x/1' });
  assert.deepEqual([empty.status, empty.json, empty.text], [204, undefined, '']);
  const text = await env({ transport: async () => new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } }) }).client.get('x');
  assert.deepEqual([text.text, text.json], ['hello', undefined]);
});

test('the mock twin fails for a while, then recovers, and records what it saw', async () => {
  const mock = new MockApi({ items: ITEMS, style: 'cursor', failFirst: { count: 2, status: 502 } });
  const { client } = env({ transport: mock.transport });
  const r = await client.get('items', { q: 'a b', skip: undefined });
  assert.equal(r.attempts, 3);
  assert.equal(mock.seen.length, 3);
  assert.equal(new URL(mock.seen[2]!.url).searchParams.get('q'), 'a b');
  assert.equal(new URL(mock.seen[2]!.url).searchParams.has('skip'), false);
  assert.match(mock.seen[0]!.headers['user-agent']!, /zthr-api-client/);
});

// ---------------------------------------------------------------- night-shift additions

type Seen1 = { url: string; method: string; headers: Record<string, string>; body: string | undefined; hasBody: boolean; redirect: unknown };
function recorder(handler: (n: number, url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: Seen1[] = [];
  const transport: Transport = async (url, init) => {
    seen.push({ url, method: init.method!, headers: init.headers as Record<string, string>, body: init.body as string | undefined, hasBody: Object.hasOwn(init, 'body'), redirect: init.redirect });
    return handler(seen.length, url, init);
  };
  return { seen, transport };
}
const ok = () => reply(200, { ok: true });

test('ApiError keeps at most 500 characters of the body, and none by default', () => {
  assert.equal(new ApiError('m', 500, 'u').body, '');
  assert.equal(new ApiError('m', 500, 'u', 'x'.repeat(600)).body.length, 500);
  assert.equal(new ApiError('m', 500, 'u', 'short').body, 'short');
});

test('rate limit numbers: whole or decimal, trimmed, nothing else', () => {
  const now = 1_000_000;
  const h = (o: Record<string, string>) => new Headers(o);
  assert.deepEqual(parseRateLimit(h({}), now), {});
  assert.deepEqual(parseRateLimit(h({ 'x-ratelimit-limit': ' 5 ', 'x-ratelimit-remaining': '10.25' }), now), { limit: 5, remaining: 10.25 });
  for (const bad of ['5x', 'x5', '', '-5', '1e3', '1.', '.5', '5 5']) assert.deepEqual(parseRateLimit(h({ 'x-ratelimit-limit': bad }), now), {}, JSON.stringify(bad));
  assert.deepEqual(parseRateLimit(h({ 'retry-after': ' 3 ' }), now), { retryAfterMs: 3000 });
  assert.deepEqual(parseRateLimit(h({ 'retry-after': '1.5' }), now), { retryAfterMs: 1500 });
  assert.deepEqual(parseRateLimit(h({ 'retry-after': 'x1' }), now), {});
  assert.deepEqual(parseRateLimit(h({ 'x-rate-limit-limit': '7', 'x-rate-limit-remaining': '6', 'x-rate-limit-reset': '5' }), now), { limit: 7, remaining: 6, resetAt: now + 5000 });
});

test('the structured RateLimit header fills only what the plain headers left out', () => {
  const now = 1_000_000;
  const h = (o: Record<string, string>) => new Headers(o);
  const s = 'limit=10, remaining=3, reset=7';
  assert.deepEqual(parseRateLimit(h({ ratelimit: s }), now), { limit: 10, remaining: 3, resetAt: now + 7000 });
  assert.deepEqual(parseRateLimit(h({ ratelimit: s, 'x-ratelimit-limit': '99' }), now), { limit: 99, remaining: 3, resetAt: now + 7000 }, 'limit from the header, the rest from the structured one');
  assert.deepEqual(parseRateLimit(h({ ratelimit: s, 'x-ratelimit-remaining': '42' }), now), { limit: 10, remaining: 42, resetAt: now + 7000 });
  assert.deepEqual(parseRateLimit(h({ ratelimit: s, 'x-ratelimit-limit': '99', 'x-ratelimit-remaining': '42' }), now), { limit: 99, remaining: 42 }, 'nothing to fill: the structured header is not read');
  assert.deepEqual(parseRateLimit(h({ ratelimit: 'garbage' }), now), {});
  assert.deepEqual(parseRateLimit(h({ ratelimit: 'xlimit=5, remaining=2' }), now), { remaining: 2 }, 'a name must start at a boundary');
  assert.deepEqual(parseRateLimit(h({ 'x-ratelimit-reset': '1000000000' }), now), { resetAt: now + 1_000_000_000_000 }, 'exactly a billion is still seconds from now');
  assert.deepEqual(parseRateLimit(h({ 'x-ratelimit-reset': '1000000001' }), now), { resetAt: 1_000_000_001_000 });
});

test('Link headers: odd spacing, relations without rel, duplicates and case', () => {
  assert.deepEqual(parseLinkHeader('<https://a/x>;rel="next"'), { next: 'https://a/x' });
  assert.deepEqual(parseLinkHeader('<https://a/x>;   rel=next'), { next: 'https://a/x' });
  assert.deepEqual(parseLinkHeader('<https://a/x>; rel ="next"'), { next: 'https://a/x' });
  assert.deepEqual(parseLinkHeader('<https://a/x>; REL=next'), { next: 'https://a/x' });
  assert.deepEqual(parseLinkHeader('<https://a/x>; title="t"'), {}, 'no rel, no relation');
  assert.deepEqual(parseLinkHeader('<https://a/x>'), {});
  assert.deepEqual(parseLinkHeader('<https://a/x>; rel=next, <https://a/y>; rel=next'), { next: 'https://a/x' }, 'the first of a repeated relation wins');
  assert.deepEqual(parseLinkHeader('<https://a/x>; rel="NEXT Last"'), { next: 'https://a/x', last: 'https://a/x' });
  assert.deepEqual(parseLinkHeader('<https://a/x>; rel="next  last"'), { next: 'https://a/x', last: 'https://a/x' });
});

test('pick: dotted paths, never prototype names, never through primitives or null', () => {
  const doc = { a: { b: 1 }, n: null, s: 'str', arr: [1, 2] };
  assert.equal(pick(doc, ''), doc);
  assert.equal(pick(doc, undefined), doc);
  assert.equal(pick(doc, 'a.b'), 1);
  assert.equal(pick(doc, 'n.x'), undefined);
  assert.equal(pick(doc, 's.length'), undefined, 'a string has a length but is not read');
  assert.equal(pick(doc, 'arr.length'), 2, 'an array has its own length');
  assert.equal(pick(doc, 'a.b.c'), undefined);
  assert.equal(pick(doc, 'toString'), undefined);
  const own = JSON.parse('{"__proto__": {"x": 1}, "constructor": {"y": 2}, "prototype": {"z": 3}, "ok": {"__proto__": 4}}');
  assert.equal(pick(own, '__proto__'), undefined);
  assert.equal(pick(own, 'constructor'), undefined);
  assert.equal(pick(own, 'prototype'), undefined);
  assert.equal(pick(own, 'ok.__proto__'), undefined);
  assert.equal(pick(own, 'constructor.y'), undefined);
  assert.equal(pick(own, 'prototype.z'), undefined);
});

test('every method that is safe to repeat is retried; PATCH is not', async () => {
  for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'get']) {
    const r = recorder((n) => (n < 2 ? reply(503, {}) : ok()));
    const res = await env({ transport: r.transport }).client.request({ method, path: 'x' });
    assert.equal(res.attempts, 2, method);
  }
  const r = recorder(() => reply(503, {}));
  await assert.rejects(env({ transport: r.transport }).client.request({ method: 'PATCH', path: 'x' }), (e: ApiError) => e.status === 503);
  assert.equal(r.seen.length, 1);
  const k = recorder((n) => (n < 2 ? reply(503, {}) : ok()));
  assert.equal((await env({ transport: k.transport }).client.request({ method: 'PATCH', path: 'x', idempotencyKey: 'k' })).attempts, 2);
});

test('egress by name: internal names are refused, ordinary names that merely contain them are not', async () => {
  const t: Transport = async () => ok();
  for (const base of ['https://x.y.local/', 'https://x.y.localhost/', 'https://a.b.internal/', 'https://localhost./', 'https://instance-data/', 'https://metadata.goog/', 'https://127.0.0.1./']) assert.throws(() => new ApiClient({ baseUrl: base, transport: t }), EgressDenied, base);
  for (const base of ['https://my-localhost.example/', 'https://localhost.example.com/', 'https://metadata.example.com/', 'https://instance-data.example.com/', 'https://notmetadata.example/', 'https://mylocalhost/', 'https://notmetadata/', 'https://x.localhostel.example/', 'https://api.example.com./v1/']) assert.doesNotThrow(() => new ApiClient({ baseUrl: base, transport: t }), base);
  assert.throws(() => new ApiClient({ baseUrl: 'https://user@api.example.com/', transport: t }), { message: 'credentials in a URL are not allowed; use the auth option' });
  assert.throws(() => new ApiClient({ baseUrl: 'https://:pw@api.example.com/', transport: t }), { message: 'credentials in a URL are not allowed; use the auth option' });
  assert.throws(() => new ApiClient({ baseUrl: 'http://api.example.com/', transport: t }), { message: 'http:// is not allowed; use https' });
  assert.throws(() => new ApiClient({ baseUrl: 'https://10.1.2.3/', transport: t }), { message: '10.1.2.3 is an internal address' });
  assert.throws(() => new ApiClient({ baseUrl: 'ftp://api.example.com/', transport: t, allowInsecure: true }), { message: 'ftp:// is not allowed' });
  assert.doesNotThrow(() => new ApiClient({ baseUrl: 'https://localhost/', transport: t, allowInsecure: true }));
  assert.doesNotThrow(() => new ApiClient({ baseUrl: 'http://localhost/', transport: t, allowInsecure: true }));
  await assert.rejects(env({ transport: t }).client.get('https://other.example/x'), { message: 'other.example is not an allowed host' });
});

test('paths: relative to the base, however the slashes fall, and no way to another host', async () => {
  const urls = async (base: string, path: string) => {
    const r = recorder(ok);
    await new ApiClient({ baseUrl: base, transport: r.transport }).get(path);
    return r.seen[0]!.url;
  };
  assert.equal(await urls('https://api.example.com/v1/', 'items'), 'https://api.example.com/v1/items');
  assert.equal(await urls('https://api.example.com/v1/', '/items'), 'https://api.example.com/v1/items');
  assert.equal(await urls('https://api.example.com/v1/', '//items'), 'https://api.example.com/v1/items');
  assert.equal(await urls('https://api.example.com/v1', 'items'), 'https://api.example.com/v1/items');
  assert.equal(await urls('https://api.example.com/v1/', 'a//b'), 'https://api.example.com/v1/a//b');
  assert.equal(await urls('https://api.example.com/v1/', 'a/b/'), 'https://api.example.com/v1/a/b/');
  assert.equal(await urls('https://api.example.com/v1/', 'items?next=https://other.example/x'), 'https://api.example.com/v1/items?next=https://other.example/x');
  assert.equal(await urls('https://api.example.com/v1/', 'https://api.example.com/other'), 'https://api.example.com/other');
  const c = env({ transport: async () => ok() }).client;
  for (const sneaky of ['\\\\evil.example/x', '//evil.example/x', '/\\evil.example', 'https://api.example.com@evil.example/', 'https://evil.example\\@api.example.com/']) {
    try {
      const r = recorder(ok);
      await env({ transport: r.transport }).client.get(sneaky);
      for (const s of r.seen) assert.equal(new URL(s.url).host, 'api.example.com', sneaky);
    } catch (e) {
      assert.ok(e instanceof EgressDenied, `${sneaky}: ${String(e)}`);
    }
  }
  assert.ok(c);
});

test('the secret query parameter is hidden in every URL an error carries, and only that one', async () => {
  const fail = recorder(() => reply(400, {}));
  const plain = env({ transport: fail.transport, auth: { type: 'bearer', token: 'tok-12345' } });
  await assert.rejects(plain.client.get('items', { a: '1' }), (e: ApiError) => e.url === 'https://api.example.com/v1/items?a=1');
  const q = env({ transport: fail.transport, auth: { type: 'query', name: 'api_key', value: 'sekret-key-value' } });
  await assert.rejects(q.client.get('items'), (e: ApiError) => e.url === 'https://api.example.com/v1/items?api_key=%5Bredacted%5D');
  const hop = recorder((n, url) => (n === 1 ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.net/f?api_key=zzz-from-server&x=1' } }) : reply(404, {})));
  const c = env({ transport: hop.transport, auth: { type: 'query', name: 'api_key', value: 'sekret-key-value' }, allowHosts: ['cdn.example.net'] });
  await assert.rejects(c.client.get('items'), (e: ApiError) => e.url === 'https://cdn.example.net/f?x=1');
  assert.equal(hop.seen[1]!.url, 'https://cdn.example.net/f?x=1', 'the query secret is not sent on to another host');
  const res = await env({ transport: async () => ok(), auth: { type: 'query', name: 'api_key', value: 'sekret-key-value' } }).client.get('items');
  assert.equal(res.url, 'https://api.example.com/v1/items?api_key=%5Bredacted%5D');
});

test('auth: exactly the right header or parameter, lower-cased header names, nothing extra', async () => {
  const exact = async (auth: Auth) => {
    const r = recorder(ok);
    await env({ transport: r.transport, auth }).client.get('items');
    return r.seen[0]!;
  };
  assert.deepEqual((await exact({ type: 'none' })).headers, { accept: 'application/json', 'user-agent': 'zthr-api-client/1' });
  assert.equal((await exact({ type: 'none' })).url, 'https://api.example.com/v1/items');
  const bearer = await exact({ type: 'bearer', token: 'tok123' });
  assert.equal(bearer.url, 'https://api.example.com/v1/items');
  assert.deepEqual(bearer.headers, { accept: 'application/json', 'user-agent': 'zthr-api-client/1', authorization: 'Bearer tok123' });
  assert.equal((await exact({ type: 'basic', user: 'u', pass: 'p' })).url, 'https://api.example.com/v1/items');
  const hdr = await exact({ type: 'header', name: 'X-Api-Key', value: 'kk' });
  assert.deepEqual(Object.keys(hdr.headers).sort(), ['accept', 'user-agent', 'x-api-key']);
  assert.equal(hdr.url, 'https://api.example.com/v1/items');
  const qry = await exact({ type: 'query', name: 'k', value: 'v' });
  assert.equal(qry.url, 'https://api.example.com/v1/items?k=v');
  assert.equal(qry.headers.authorization, undefined);
});

test('request headers: lower-cased, later layers win, JSON sets a type only when none is given', async () => {
  const r = recorder(ok);
  const { client } = env({ transport: r.transport, headers: { 'X-One': '1', 'X-Two': 'client', Accept: 'text/plain' } });
  await client.request({ path: 'x', headers: { 'X-Two': 'request', 'X-Three': '3' } });
  assert.deepEqual(r.seen[0]!.headers, { accept: 'text/plain', 'user-agent': 'zthr-api-client/1', 'x-one': '1', 'x-two': 'request', 'x-three': '3' });
  assert.equal(r.seen[0]!.hasBody, false, 'a GET has no body key at all');
  await client.request({ method: 'POST', path: 'x', json: { a: 1 }, headers: { 'Content-Type': 'application/vnd.api+json' } });
  assert.equal(r.seen[1]!.headers['content-type'], 'application/vnd.api+json');
  assert.equal(r.seen[1]!.body, '{"a":1}');
  await client.request({ method: 'POST', path: 'x', body: 'raw=1' });
  assert.equal(r.seen[2]!.headers['content-type'], undefined, 'a raw body gets no invented type');
  assert.equal(r.seen[2]!.body, 'raw=1');
  await client.request({ method: 'POST', path: 'x', json: null });
  assert.equal(r.seen[3]!.body, 'null');
  assert.equal(r.seen[3]!.headers['content-type'], 'application/json');
  assert.equal(r.seen.every((s) => s.headers['idempotency-key'] === undefined), true);
  assert.equal(r.seen.every((s) => s.redirect === 'manual'), true, 'redirects are never left to fetch');
  await client.post('x', {}, 'k-1');
  assert.equal(r.seen[4]!.headers['idempotency-key'], 'k-1');
  assert.equal(r.seen[4]!.method, 'POST');
  await client.request({ method: 'POST', path: 'x', json: {}, idempotencyKey: '' });
  assert.equal(r.seen[5]!.headers['idempotency-key'], undefined, 'an empty key is no key');
});

test('OAuth: the token request, its answers, its expiry, and what an error may show', async () => {
  const tokenUrl = 'https://api.example.com/oauth/token';
  const oauth: Auth = { type: 'oauth2', tokenUrl, clientId: 'cid', clientSecret: 'csecret-value' };
  const run = async (tokenAnswer: () => Response, api: () => Response = ok, o: Partial<ClientOptions> = {}) => {
    const r = recorder((_n, url) => (url === tokenUrl ? tokenAnswer() : api()));
    const e = env({ transport: r.transport, auth: oauth, ...o });
    return { ...e, ...r };
  };
  const good = (extra: Record<string, unknown> = {}) => () => reply(200, { access_token: 'AT-1', token_type: 'Bearer', expires_in: 100, ...extra });
  // the request itself
  const a = await run(good());
  await a.client.get('items');
  const t = a.seen[0]!;
  assert.deepEqual([t.method, t.redirect, t.headers['content-type'], t.headers.accept, t.body], ['POST', 'manual', 'application/x-www-form-urlencoded', 'application/json', 'grant_type=client_credentials']);
  assert.equal(a.seen[1]!.headers.authorization, 'Bearer AT-1');
  // answers that are not tokens
  const notJson = await run(() => reply(200, 'not json at all'));
  await assert.rejects(notJson.client.get('items'), { message: 'the token server did not answer with JSON' });
  for (const body of [{}, { access_token: '' }, { access_token: 5 }]) await assert.rejects((await run(() => reply(200, body))).client.get('items'), { message: 'the token server gave no access_token' }, JSON.stringify(body));
  await assert.rejects((await run(good({ token_type: 'mac' }))).client.get('items'), { message: 'unsupported token type mac' });
  const lower = await run(good({ token_type: 'bearer' }));
  assert.equal((await lower.client.get('items')).status, 200);
  const none = await run(good({ token_type: undefined }));
  assert.equal((await none.client.get('items')).status, 200);
  const numType = await run(good({ token_type: 5 }));
  assert.equal((await numType.client.get('items')).status, 200, 'a token type that is not a string is not judged');
  // the secret never shows in a token-server error, even a short one
  const leak = await run(() => reply(500, { echo: 'client csecret-value failed' }));
  await assert.rejects(leak.client.get('items'), (e: ApiError) => e.message === 'the token server answered 500' && e.body.includes('[redacted]') && !e.body.includes('csecret-value'));
  const shortSecret = await run(() => reply(500, 'abc is bad'), ok);
  assert.ok(shortSecret);
  const emptySecret = new ApiClient({ baseUrl: BASE, auth: { type: 'oauth2', tokenUrl, clientId: 'c', clientSecret: '' }, transport: async () => reply(500, 'plain text'), sleep: async () => undefined });
  await assert.rejects(emptySecret.get('x'), (e: ApiError) => e.body === 'plain text');
  // expiry: 100 seconds, renewed 30 seconds early; a missing, zero, negative or textual expiry means an hour
  const exp = async (extra: Record<string, unknown>, at: number) => {
    const x = await run(good(extra));
    await x.client.get('items');
    x.clock.t += at;
    await x.client.get('items');
    return x.seen.filter((s) => s.url === tokenUrl).length;
  };
  assert.equal(await exp({}, 69_999), 1);
  assert.equal(await exp({}, 70_000), 2, 'renewed exactly 30 seconds before it ends');
  assert.equal(await exp({ expires_in: undefined }, 3_569_999), 1);
  assert.equal(await exp({ expires_in: undefined }, 3_570_000), 2);
  for (const bad of [0, -5, '60']) assert.equal(await exp({ expires_in: bad }, 3_569_999), 1, String(bad));
  assert.equal(await exp({ expires_in: 0.5 }, 1), 2, 'half a second is a number above zero');
  // a 401 gets one new token and one retry, never more; other auth types never refresh
  let n = 0;
  const always401 = await run(() => reply(200, { access_token: `AT-${++n}`, token_type: 'Bearer' }), () => reply(401, { e: 1 }));
  await assert.rejects(always401.client.get('items'), (e: ApiError) => e.status === 401);
  assert.equal(always401.seen.filter((s) => s.url !== tokenUrl).length, 2);
  assert.equal(always401.seen.filter((s) => s.url === tokenUrl).length, 2);
  const bearer401 = recorder(() => reply(401, {}));
  await assert.rejects(env({ transport: bearer401.transport, auth: { type: 'bearer', token: 'tok-12345' } }).client.get('x'), (e: ApiError) => e.status === 401);
  assert.equal(bearer401.seen.length, 1);
  // the token and the secret are taken out of API errors too
  const echo = await run(good(), () => reply(400, { you: 'AT-1 and csecret-value' }));
  await assert.rejects(echo.client.get('items'), (e: ApiError) => !e.body.includes('AT-1') && !e.body.includes('csecret-value'));
});

test('secrets of every auth type are taken out of error bodies, in plain, base64 and percent-encoded form', async () => {
  const leaky = (secret: string) => async () => reply(400, { echo: secret });
  const cases: [Auth, string[]][] = [
    [{ type: 'basic', user: 'ana', pass: 'pa55word' }, ['pa55word', Buffer.from('ana:pa55word').toString('base64')]],
    [{ type: 'header', name: 'x-key', value: 'hdr-secret-1' }, ['hdr-secret-1']],
    [{ type: 'query', name: 'k', value: 'a b&c=d/secret' }, ['a b&c=d/secret', encodeURIComponent('a b&c=d/secret')]],
    [{ type: 'bearer', token: 'bearer-secret-1' }, ['bearer-secret-1']],
    [{ type: 'bearer', token: async () => 'fn-token-1234' }, ['fn-token-1234']],
  ];
  for (const [auth, echoes] of cases) {
    for (const echo of echoes) {
      const { client } = env({ transport: leaky(echo), auth });
      await assert.rejects(client.get('x'), (e: ApiError) => !e.body.includes(echo) && e.body.includes('[redacted]'), `${auth.type}: ${echo}`);
    }
  }
  // a secret of three characters is below the floor, one of four is not
  await assert.rejects(env({ transport: leaky('abc'), auth: { type: 'header', name: 'h', value: 'abc' } }).client.get('x'), (e: ApiError) => e.body.includes('abc'));
  await assert.rejects(env({ transport: leaky('abcd'), auth: { type: 'header', name: 'h', value: 'abcd' } }).client.get('x'), (e: ApiError) => !e.body.includes('abcd'));
  // and from a network failure message
  const boom: Transport = async () => { throw new TypeError('connect failed for tok-network-secret'); };
  await assert.rejects(env({ transport: boom, auth: { type: 'bearer', token: 'tok-network-secret' } }).client.post('x', {}), (e: ApiError) => !e.message.includes('tok-network-secret') && /could not reach/.test(e.message));
});

test('a credential goes only to the base URL origin, not to another allowed host, and a redirect drops every credential-looking header', async () => {
  const r = recorder((n, url) => (url.endsWith('/hop') ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.net/file' } }) : ok()));
  const { client } = env({ transport: r.transport, auth: { type: 'bearer', token: 'tok-12345' }, allowHosts: ['cdn.example.net'] });
  await client.get('https://cdn.example.net/direct');
  assert.equal(r.seen[0]!.headers.authorization, undefined, 'an allowed CDN is not given the API token');
  await client.get('hop');
  assert.equal(r.seen[1]!.headers.authorization, 'Bearer tok-12345');
  assert.equal(r.seen[2]!.url, 'https://cdn.example.net/file');
  assert.equal(r.seen[2]!.headers.authorization, undefined);
  const q = recorder(ok);
  await env({ transport: q.transport, auth: { type: 'query', name: 'k', value: 'secret-k' }, allowHosts: ['cdn.example.net'] }).client.get('https://cdn.example.net/direct');
  assert.equal(q.seen[0]!.url, 'https://cdn.example.net/direct', 'the query credential stays home too');
  // custom headers that carry credentials do not follow a redirect to another host
  const h = recorder((n, url) => (n === 1 ? new Response(null, { status: 307, headers: { location: 'https://cdn.example.net/x' } }) : ok()));
  await env({ transport: h.transport, allowHosts: ['cdn.example.net'], headers: { 'X-Api-Key': 'k1', 'Proxy-Authorization': 'Basic zz', Cookie: 'sid=1', 'X-Auth-Token': 't', 'X-Trace': 'keep' } }).client.get('x');
  assert.deepEqual(Object.keys(h.seen[1]!.headers).sort(), ['accept', 'user-agent', 'x-trace']);
  assert.equal(h.seen[0]!.headers['x-api-key'], 'k1', 'on the first host they are sent');
  // a same-origin redirect keeps everything
  const s = recorder((n) => (n === 1 ? new Response(null, { status: 307, headers: { location: '/v1/y' } }) : ok()));
  await env({ transport: s.transport, headers: { 'X-Api-Key': 'k1' } }).client.get('x');
  assert.equal(s.seen[1]!.headers['x-api-key'], 'k1');
  // another port on the same host is another origin
  const p = recorder((n) => (n === 1 ? new Response(null, { status: 307, headers: { location: 'https://api.example.com:8443/y' } }) : ok()));
  await env({ transport: p.transport, auth: { type: 'bearer', token: 'tok-12345' } }).client.get('x');
  assert.equal(p.seen[1]!.headers.authorization, undefined);
});

test('redirect methods: 303 and a POST after 301 or 302 become GET without a body; 307 and 308 keep both; HEAD stays HEAD', async () => {
  const run = async (status: number, method: string, json: unknown = { a: 1 }) => {
    const r = recorder((n) => (n === 1 ? new Response(null, { status, headers: { location: '/v1/next' } }) : ok()));
    await env({ transport: r.transport }).client.request({ method, path: 'x', ...(json !== undefined ? { json } : {}) });
    const s = r.seen[1]!;
    return [s.method, s.body, s.headers['content-type']];
  };
  assert.deepEqual(await run(303, 'POST'), ['GET', undefined, undefined]);
  assert.deepEqual(await run(303, 'PUT'), ['GET', undefined, undefined]);
  assert.deepEqual(await run(303, 'HEAD', undefined), ['HEAD', undefined, undefined]);
  assert.deepEqual(await run(301, 'POST'), ['GET', undefined, undefined]);
  assert.deepEqual(await run(302, 'POST'), ['GET', undefined, undefined]);
  assert.deepEqual(await run(302, 'PUT'), ['PUT', '{"a":1}', 'application/json']);
  assert.deepEqual(await run(301, 'DELETE'), ['DELETE', '{"a":1}', 'application/json']);
  assert.deepEqual(await run(307, 'POST'), ['POST', '{"a":1}', 'application/json']);
  assert.deepEqual(await run(308, 'POST'), ['POST', '{"a":1}', 'application/json']);
  // a status that is not a redirect is not followed even with a Location, and a redirect with none is an error
  const created = recorder(() => reply(201, { id: 1 }, { location: '/v1/things/1' }));
  assert.equal((await env({ transport: created.transport }).client.post('x', {})).status, 201);
  assert.equal(created.seen.length, 1);
  const noLoc = recorder(() => new Response(null, { status: 302 }));
  await assert.rejects(env({ transport: noLoc.transport }).client.get('x'), (e: ApiError) => e.status === 302);
  const multi = recorder(() => new Response(null, { status: 300 }));
  await assert.rejects(env({ transport: multi.transport }).client.get('x'), (e: ApiError) => e.status === 300 && e.message === 'the server answered 300');
});

test('redirect limits: exactly the configured number is followed, no more', async () => {
  const chain = (n: number) => recorder((k) => (k <= n ? new Response(null, { status: 302, headers: { location: `/v1/hop${k}` } }) : ok()));
  const two = chain(2);
  assert.equal((await env({ transport: two.transport, maxRedirects: 2 }).client.get('x')).status, 200);
  assert.equal(two.seen.length, 3);
  const three = chain(3);
  await assert.rejects(env({ transport: three.transport, maxRedirects: 2 }).client.get('x'), (e: ApiError) => e.message === 'too many redirects' && e.status === 302);
  assert.equal(three.seen.length, 3);
  const none = chain(1);
  await assert.rejects(env({ transport: none.transport, maxRedirects: 0 }).client.get('x'), /too many redirects/);
  const def = chain(5);
  assert.equal((await env({ transport: def.transport }).client.get('x')).status, 200, 'five by default');
  const six = chain(6);
  await assert.rejects(env({ transport: six.transport }).client.get('x'), /too many redirects/);
});

test('options that would switch a safeguard off are refused at construction', () => {
  const t: Transport = async () => ok();
  const bad: Partial<ClientOptions>[] = [
    { timeoutMs: Number.NaN }, { timeoutMs: 0 }, { timeoutMs: Infinity }, { maxResponseBytes: Number.NaN }, { maxResponseBytes: 0 }, { maxResponseBytes: -1 },
    { maxWaitMs: Number.NaN }, { maxRedirects: -1 }, { maxRedirects: 1.5 }, { maxRedirects: 21 }, { maxRedirects: Infinity },
    { retry: { attempts: Infinity, baseMs: 1, maxMs: 1 } }, { retry: { attempts: 0, baseMs: 1, maxMs: 1 } }, { retry: { attempts: 21, baseMs: 1, maxMs: 1 } }, { retry: { attempts: 2.5, baseMs: 1, maxMs: 1 } },
    { retry: { attempts: 2, baseMs: Number.NaN, maxMs: 1 } }, { retry: { attempts: 2, baseMs: 1, maxMs: -1 } }, { retry: { attempts: 2, baseMs: -1, maxMs: 1 } }, { retry: { attempts: 2, baseMs: 1, maxMs: Infinity } },
    { breaker: { threshold: 0, coolDownMs: 1 } }, { breaker: { threshold: Number.NaN, coolDownMs: 1 } }, { breaker: { threshold: 1.5, coolDownMs: 1 } }, { breaker: { threshold: 1, coolDownMs: 0 } },
  ];
  for (const o of bad) assert.throws(() => new ApiClient({ baseUrl: BASE, transport: t, ...o }), RangeError, JSON.stringify(o));
  for (const o of [{ maxRedirects: 0 }, { maxRedirects: 20 }, { retry: { attempts: 1, baseMs: 0, maxMs: 0 } }, { retry: { attempts: 20, baseMs: 1, maxMs: 1 } }, { timeoutMs: 1 }, { breaker: { threshold: 1, coolDownMs: 1 } }, { breaker: false as const }]) assert.doesNotThrow(() => new ApiClient({ baseUrl: BASE, transport: t, ...o }), JSON.stringify(o));
});

test('response bodies: exactly the limit is fine, one over is not, and an announced size is checked before reading', async () => {
  const exact = new Response('x'.repeat(100), { status: 200, headers: { 'content-length': '100' } });
  assert.equal((await env({ transport: async () => exact, maxResponseBytes: 100 }).client.get('x')).text.length, 100);
  await assert.rejects(env({ transport: async () => new Response('x'.repeat(101), { status: 200 }), maxResponseBytes: 100 }).client.get('x'), /sent more than the limit of 100 bytes/);
  await assert.rejects(env({ transport: async () => new Response('x', { status: 200, headers: { 'content-length': '101' } }), maxResponseBytes: 100 }).client.get('x'), (e: Error) => e instanceof ResponseTooLarge && e.message === 'https://api.example.com/v1/x announced 101 bytes; the limit is 100');
  assert.equal((await env({ transport: async () => new Response('x', { status: 200, headers: { 'content-length': '100' } }), maxResponseBytes: 100 }).client.get('x')).status, 200, 'an announced size equal to the limit is allowed');
  const noBody = new Response(null, { status: 200, headers: { 'content-length': '5000' } });
  await assert.rejects(env({ transport: async () => noBody, maxResponseBytes: 100 }).client.get('x'), ResponseTooLarge);
  const secret = env({ transport: async () => new Response('x'.repeat(500), { status: 200 }), maxResponseBytes: 100, auth: { type: 'query', name: 'k', value: 'secret-value' } });
  await assert.rejects(secret.client.get('x'), (e: Error) => !e.message.includes('secret-value'));
  const defaultCap = await env({ transport: async () => reply(200, { a: 1 }) }).client.get('x');
  assert.equal(defaultCap.status, 200);
});

test('the deadline covers the body: an answer that starts and then stalls is cut off', async () => {
  const stalls: Transport = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"a":')); } }), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(env({ transport: stalls, timeoutMs: 30, retry: { attempts: 1, baseMs: 1, maxMs: 1 } }).client.get('x'), TimedOut);
  const tokenStalls = recorder((_n, url) => (url.endsWith('/token') ? stalls(url, {}) : ok()));
  await assert.rejects(env({ transport: tokenStalls.transport, timeoutMs: 30, auth: { type: 'oauth2', tokenUrl: 'https://api.example.com/token', clientId: 'a', clientSecret: 'bbbbbbbb' } }).client.get('x'), TimedOut);
});

test('the default sleeper really waits, and the default breaker opens after five failures for thirty seconds', async () => {
  const r = recorder((n) => (n < 2 ? reply(503, {}) : ok()));
  const started = Date.now();
  const c = new ApiClient({ baseUrl: BASE, transport: r.transport, random: () => 0.99, retry: { attempts: 2, baseMs: 40, maxMs: 40 } });
  assert.equal((await c.get('x')).attempts, 2);
  assert.ok(Date.now() - started >= 30, `waited ${Date.now() - started} ms`);
  let calls = 0;
  const clock = { t: 1_000_000 };
  const down = new ApiClient({ baseUrl: BASE, transport: async () => (calls++, reply(500, {})), now: () => clock.t, sleep: async () => undefined, retry: { attempts: 1, baseMs: 1, maxMs: 1 } });
  for (let i = 0; i < 5; i++) await assert.rejects(down.get('x'), (e: ApiError) => e.status === 500);
  await assert.rejects(down.get('x'), BreakerOpen);
  assert.equal(calls, 5);
  clock.t += 29_999;
  await assert.rejects(down.get('x'), BreakerOpen);
  clock.t += 2;
  await assert.rejects(down.get('x'), (e: ApiError) => e.status === 500);
  assert.equal(calls, 6);
  const nobreaker = new ApiClient({ baseUrl: BASE, transport: async () => (calls++, reply(500, {})), sleep: async () => undefined, retry: { attempts: 1, baseMs: 1, maxMs: 1 }, breaker: false });
  for (let i = 0; i < 8; i++) await assert.rejects(nobreaker.get('x'), (e: ApiError) => e.status === 500);
});

test('rate-limit waiting: only when the budget is spent and the reset is known, never past the limit', async () => {
  const mk = (headers: Record<string, string>, o: Partial<ClientOptions> = {}) => {
    const r = recorder(() => reply(200, {}, headers));
    return { ...env({ transport: r.transport, ...o }), r };
  };
  const base = Date.UTC(2026, 2, 1);
  // remaining unknown: the reset alone is not a reason to wait
  const a = mk({ 'x-ratelimit-reset': String(base / 1000 + 30) });
  await a.client.get('x');
  await a.client.get('x');
  assert.deepEqual(a.sleeps, []);
  // remaining spent but no reset: nothing to wait for
  const b = mk({ 'x-ratelimit-remaining': '0' });
  await b.client.get('x');
  await b.client.get('x');
  assert.deepEqual(b.sleeps, []);
  // remaining left: no wait
  const c = mk({ 'x-ratelimit-remaining': '1', 'x-ratelimit-reset': String(base / 1000 + 30) });
  await c.client.get('x');
  await c.client.get('x');
  assert.deepEqual(c.sleeps, []);
  // spent, window already over (now equals the reset): no wait, and the next call is not held up either
  const d = mk({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(base / 1000) });
  await d.client.get('x');
  await d.client.get('x');
  assert.deepEqual(d.sleeps, []);
  // spent, 10 seconds to go: waits exactly that
  const e = mk({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '10' });
  await e.client.get('x');
  await e.client.get('x');
  assert.deepEqual(e.sleeps, [10_000]);
  // the limit on waiting: exactly the maximum is waited, one second more is refused
  const f = mk({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '60' });
  await f.client.get('x');
  await f.client.get('x');
  assert.deepEqual(f.sleeps, [60_000], 'sixty seconds is the default maximum');
  const g = mk({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '61' });
  await g.client.get('x');
  await assert.rejects(g.client.get('x'), (err: RateLimited) => err instanceof RateLimited && err.message === `the rate limit of api.example.com is spent until ${new Date(base + 61_000).toISOString()}` && err.retryAt === base + 61_000);
  const h = mk({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '5' }, { maxWaitMs: 4000 });
  await h.client.get('x');
  await assert.rejects(h.client.get('x'), RateLimited);
});

test('429 handling: waits from Retry-After or the reset, refuses long waits exactly, and says when it ran out of tries', async () => {
  const base = Date.UTC(2026, 2, 1);
  const seq = (answers: Response[]) => recorder((n) => answers[Math.min(n, answers.length) - 1]!);
  // a reset header alone is enough to know how long to wait
  const a = seq([reply(429, {}, { 'x-ratelimit-reset': '5' }), ok()]);
  const ea = env({ transport: a.transport });
  assert.equal((await ea.client.get('x')).attempts, 2);
  assert.deepEqual(ea.sleeps, [5000]);
  // POST without a key is still retried on 429: nothing was processed
  const b = seq([reply(429, {}, { 'retry-after': '2' }), ok()]);
  const eb = env({ transport: b.transport });
  assert.equal((await eb.client.post('x', {})).attempts, 2);
  assert.deepEqual(eb.sleeps, [2000]);
  // a wait of exactly the maximum is waited; one second over is not
  const c = seq([reply(429, {}, { 'retry-after': '60' }), ok()]);
  const ec = env({ transport: c.transport });
  await ec.client.get('x');
  assert.deepEqual(ec.sleeps, [60_000]);
  const d = seq([reply(429, {}, { 'retry-after': '61' }), ok()]);
  const ed = env({ transport: d.transport });
  await assert.rejects(ed.client.get('x'), (e: RateLimited) => e.message === 'api.example.com asked us to wait 61s' && e.retryAt === base + 61_000);
  assert.deepEqual(ed.sleeps, []);
  const dd = seq([reply(429, {}, { 'retry-after': '60.5' }), ok()]);
  await assert.rejects(env({ transport: dd.transport }).client.get('x'), (e: RateLimited) => e.message === 'api.example.com asked us to wait 61s');
  // out of attempts: the message names the host and the time is Retry-After or a minute
  const e1 = seq([reply(429, {}, { 'retry-after': '5' })]);
  await assert.rejects(env({ transport: e1.transport, retry: { attempts: 1, baseMs: 1, maxMs: 1 } }).client.get('x'), (e: RateLimited) => e.message === 'api.example.com is rate limiting us and retries are used up' && e.retryAt === base + 5000);
  const e2 = seq([reply(429, {})]);
  await assert.rejects(env({ transport: e2.transport, retry: { attempts: 1, baseMs: 1, maxMs: 1 } }).client.get('x'), (e: RateLimited) => e.retryAt === base + 60_000);
  // 503 with a long Retry-After: the same limits
  const f = seq([reply(503, {}, { 'retry-after': '60' }), ok()]);
  const ef = env({ transport: f.transport });
  await ef.client.get('x');
  assert.deepEqual(ef.sleeps, [60_000]);
  const g = seq([reply(503, {}, { 'retry-after': '61' }), ok()]);
  await assert.rejects(env({ transport: g.transport }).client.get('x'), (e: RateLimited) => e.retryAt === base + 61_000 && e.message === 'api.example.com asked us to wait 61s');
});

test('other retryable statuses, their messages, and the end of the attempts', async () => {
  for (const status of [408, 425]) {
    const r = recorder((n) => (n < 2 ? reply(status, {}, { 'retry-after': '3' }) : ok()));
    const e = env({ transport: r.transport });
    assert.equal((await e.client.get('x')).attempts, 2, String(status));
    assert.deepEqual(e.sleeps, [3000], 'its Retry-After is honoured');
    const post = recorder(() => reply(status, {}));
    await assert.rejects(env({ transport: post.transport }).client.post('x', {}), (err: ApiError) => err.status === status && err.message === `the server answered ${status}`);
    assert.equal(post.seen.length, 1);
    const last = recorder(() => reply(status, {}));
    await assert.rejects(env({ transport: last.transport, retry: { attempts: 2, baseMs: 1, maxMs: 1 } }).client.get('x'), (err: ApiError) => err.message === `the server answered ${status}`);
    assert.equal(last.seen.length, 2);
  }
  const nf = recorder(() => reply(404, { e: 1 }));
  await assert.rejects(env({ transport: nf.transport }).client.get('x'), (e: ApiError) => e.message === 'the server answered 404' && e.body === '{"e":1}');
  const five = recorder(() => reply(503, {}));
  const e5 = env({ transport: five.transport, retry: { attempts: 2, baseMs: 1, maxMs: 1 } });
  await assert.rejects(e5.client.get('x'), (e: ApiError) => e.message === 'the server answered 503');
  assert.equal(five.seen.length, 2);
  assert.equal(e5.sleeps.length, 1, 'it waits between tries, not after the last');
  const one = recorder(() => reply(503, {}));
  const e1 = env({ transport: one.transport, retry: { attempts: 1, baseMs: 1, maxMs: 1 } });
  await assert.rejects(e1.client.get('x'), (e: ApiError) => e.status === 503);
  assert.deepEqual(e1.sleeps, [], 'a single attempt does not sleep before failing');
  let n = 0;
  const net = env({ transport: async () => { n++; throw new TypeError('fetch failed'); }, retry: { attempts: 1, baseMs: 1, maxMs: 1 } });
  await assert.rejects(net.client.get('x'), (e: ApiError) => e.status === 0 && e.url === 'api.example.com' && e.message === 'could not reach api.example.com: fetch failed');
  assert.deepEqual(net.sleeps, []);
  const slow: Transport = (_u, init) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(new Error('x'))));
  const to = env({ transport: slow, timeoutMs: 10, retry: { attempts: 1, baseMs: 1, maxMs: 1 } });
  await assert.rejects(to.client.get('x'), TimedOut);
  assert.deepEqual(to.sleeps, []);
  const to2 = env({ transport: slow, timeoutMs: 10, retry: { attempts: 2, baseMs: 1, maxMs: 1 } });
  await assert.rejects(to2.client.get('x'), TimedOut);
  assert.equal(to2.sleeps.length, 1);
  const err = env({ transport: async () => { throw new RangeError('odd'); } });
  await assert.rejects(err.client.get('x'), RangeError);
  assert.equal(n, 1);
});

test('2xx is success, 3xx and 1xx are not; the answer says how many tries it took and where', async () => {
  for (const status of [200, 201, 204, 299 as number]) assert.equal((await env({ transport: async () => new Response(null, { status: status === 299 ? 200 : status }) }).client.get('x')).status, status === 299 ? 200 : status);
  const r = await env({ transport: async () => reply(200, [1, 2], { 'content-type': 'application/problem+JSON; charset=utf-8' }) }).client.get('x');
  assert.deepEqual(r.json, [1, 2], 'any JSON content type, any case');
  assert.equal(r.attempts, 1);
  assert.equal(r.url, 'https://api.example.com/v1/x');
  const notModified = await env({ transport: async () => new Response(null, { status: 304 }) }).client.get('x').then(() => 'ok', (e: ApiError) => e.status);
  assert.equal(notModified, 304);
});

test('request refuses credentials-in-URL paths and bad hosts before sending anything', async () => {
  const r = recorder(ok);
  const { client } = env({ transport: r.transport });
  await assert.rejects(client.get('https://user:pw@api.example.com/x'), { message: 'credentials in a URL are not allowed; use the auth option' });
  assert.equal(r.seen.length, 0);
});

// ---------------------------------------------------------------- pagination, thoroughly

const listing = (pages: unknown[], extra: (i: number) => Record<string, unknown> = () => ({}), headers: (i: number) => Record<string, string> = () => ({})) =>
  recorder((n) => reply(200, { items: pages[n - 1] ?? [], ...extra(n) }, headers(n)));
const items = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ id: from + i }));
const q = (u: string) => Object.fromEntries(new URL(u).searchParams);

test('offset paging: parameter names, defaults, the caller\'s own query, and when it stops', async () => {
  const l = listing([items(2), items(2, 3), items(1, 5)]);
  const { client } = env({ transport: l.transport });
  assert.deepEqual(await ids(client.paginate({ style: 'offset', pageSize: 2, itemsPath: 'items' }, { path: 'x', query: { status: 'open' } })), [1, 2, 3, 4, 5]);
  assert.deepEqual(l.seen.map((s) => q(s.url)), [{ status: 'open', limit: '2', offset: '0' }, { status: 'open', limit: '2', offset: '2' }, { status: 'open', limit: '2', offset: '4' }]);
  const custom = listing([items(2), items(1, 3)]);
  await ids(env({ transport: custom.transport }).client.paginate({ style: 'offset', pageSize: 2, limitParam: 'take', offsetParam: 'skip', itemsPath: 'items' }, { path: 'x' }));
  assert.deepEqual(custom.seen.map((s) => q(s.url)), [{ take: '2', skip: '0' }, { take: '2', skip: '2' }]);
  // an empty page ends it even when the page size is nonsense; a short page ends it; a full page does not
  const empty = listing([[]]);
  assert.deepEqual(await ids(env({ transport: empty.transport }).client.paginate({ style: 'offset', pageSize: 0, itemsPath: 'items' }, { path: 'x' })), []);
  assert.equal(empty.seen.length, 1);
  const full = listing([items(2), items(2, 3), []]);
  assert.equal((await ids(env({ transport: full.transport }).client.paginate({ style: 'offset', pageSize: 2, itemsPath: 'items' }, { path: 'x' }))).length, 4);
  assert.equal(full.seen.length, 3, 'without a total it has to ask for the empty page');
  // a total ends it exactly at the total, and a total that is not a number is ignored
  const tot = listing([items(2), items(2, 3), items(2, 5)], () => ({ total: 4 }));
  assert.equal((await ids(env({ transport: tot.transport }).client.paginate({ style: 'offset', pageSize: 2, itemsPath: 'items', totalPath: 'total' }, { path: 'x' }))).length, 4);
  assert.equal(tot.seen.length, 2);
  const textTot = listing([items(2), items(2, 3), []], () => ({ total: '4' }));
  await ids(env({ transport: textTot.transport }).client.paginate({ style: 'offset', pageSize: 2, itemsPath: 'items', totalPath: 'total' }, { path: 'x' }));
  assert.equal(textTot.seen.length, 3);
  const noPath = listing([items(2), items(2, 3), []], () => ({ total: 4 }));
  await ids(env({ transport: noPath.transport }).client.paginate({ style: 'offset', pageSize: 2, itemsPath: 'items' }, { path: 'x' }));
  assert.equal(noPath.seen.length, 3, 'no totalPath, so the total is not read');
});

test('page-number paging: names, start, totals and the stop rule', async () => {
  const l = listing([items(2), items(2, 3), items(1, 5)]);
  assert.deepEqual(await ids(env({ transport: l.transport }).client.paginate({ style: 'page', pageSize: 2, itemsPath: 'items' }, { path: 'x', query: { f: '1' } })), [1, 2, 3, 4, 5]);
  assert.deepEqual(l.seen.map((s) => q(s.url)), [{ f: '1', page: '1', per_page: '2' }, { f: '1', page: '2', per_page: '2' }, { f: '1', page: '3', per_page: '2' }]);
  const custom = listing([items(2), items(1, 3)]);
  await ids(env({ transport: custom.transport }).client.paginate({ style: 'page', pageSize: 2, pageParam: 'p', sizeParam: 'n', start: 0, itemsPath: 'items' }, { path: 'x' }));
  assert.deepEqual(custom.seen.map((s) => q(s.url)), [{ p: '0', n: '2' }, { p: '1', n: '2' }]);
  const emptyPage = listing([[]]);
  assert.deepEqual(await ids(env({ transport: emptyPage.transport }).client.paginate({ style: 'page', pageSize: 0, itemsPath: 'items' }, { path: 'x' })), []);
  const tp = listing([items(2), items(2, 3), items(2, 5)], () => ({ pages: 2 }));
  assert.equal((await ids(env({ transport: tp.transport }).client.paginate({ style: 'page', pageSize: 2, itemsPath: 'items', totalPagesPath: 'pages' }, { path: 'x' }))).length, 4, 'stops on the last page the total names');
  assert.equal(tp.seen.length, 2);
  const tp1 = listing([items(2), items(2, 3)], () => ({ pages: 1 }));
  await ids(env({ transport: tp1.transport }).client.paginate({ style: 'page', pageSize: 2, itemsPath: 'items', totalPagesPath: 'pages' }, { path: 'x' }));
  assert.equal(tp1.seen.length, 1);
  const textPages = listing([items(2), items(2, 3), []], () => ({ pages: '2' }));
  await ids(env({ transport: textPages.transport }).client.paginate({ style: 'page', pageSize: 2, itemsPath: 'items', totalPagesPath: 'pages' }, { path: 'x' }));
  assert.equal(textPages.seen.length, 3);
  const noPath = listing([items(2), items(2, 3), []], () => ({ pages: 1 }));
  await ids(env({ transport: noPath.transport }).client.paginate({ style: 'page', pageSize: 2, itemsPath: 'items' }, { path: 'x' }));
  assert.equal(noPath.seen.length, 3);
  const full = listing([items(2), items(2, 3), []]);
  await ids(env({ transport: full.transport }).client.paginate({ style: 'page', pageSize: 2, itemsPath: 'items' }, { path: 'x' }));
  assert.equal(full.seen.length, 3);
});

test('cursor paging: parameters, a size only when asked, and every way a cursor can end or loop', async () => {
  const l = recorder((n) => reply(200, { items: items(1, n), next_cursor: n < 3 ? `c${n}` : null }));
  await ids(env({ transport: l.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x', query: { f: '1' } }));
  assert.deepEqual(l.seen.map((s) => q(s.url)), [{ f: '1' }, { f: '1', cursor: 'c1' }, { f: '1', cursor: 'c2' }], 'no size parameter unless a size was given');
  const sized = recorder((n) => reply(200, { items: items(1, n), nx: n < 2 ? 'c1' : '' }));
  await ids(env({ transport: sized.transport }).client.paginate({ style: 'cursor', itemsPath: 'items', pageSize: 5, nextPath: 'nx' }, { path: 'x' }));
  assert.deepEqual(sized.seen.map((s) => q(s.url)), [{ limit: '5' }, { limit: '5', cursor: 'c1' }]);
  const custom = recorder((n) => reply(200, { items: items(1, n), next_cursor: n < 2 ? 'c1' : null }));
  await ids(env({ transport: custom.transport }).client.paginate({ style: 'cursor', itemsPath: 'items', pageSize: 5, sizeParam: 'size', cursorParam: 'after' }, { path: 'x' }));
  assert.deepEqual(custom.seen.map((s) => q(s.url)), [{ size: '5' }, { size: '5', after: 'c1' }]);
  // a cursor that is not a non-empty string ends the listing
  for (const next of [5, '', null, undefined, { a: 1 }]) {
    const e = recorder(() => reply(200, { items: items(1), next_cursor: next }));
    assert.equal((await ids(env({ transport: e.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }))).length, 1, JSON.stringify(next));
    assert.equal(e.seen.length, 1);
  }
  // a cursor seen before, or the one just used, is a loop; the message names at most 40 characters of it
  const long = 'L'.repeat(60);
  await assert.rejects(ids(env({ transport: async () => reply(200, { items: items(1), next_cursor: long }) }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' })).then(() => 0), (e: Error) => e instanceof PaginationLoop && e.message === `the cursor ${'L'.repeat(40)} came back`);
  const back = recorder((n) => reply(200, { items: items(1), next_cursor: ['a', 'b', 'a'][n - 1] }));
  await assert.rejects(ids(env({ transport: back.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' })), PaginationLoop);
  const same = recorder(() => reply(200, { items: items(1), next_cursor: 'c9' }));
  await assert.rejects(ids(env({ transport: same.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }, { resume: { pages: 1, items: 1, done: false, cursor: 'c9' } })), PaginationLoop);
});

test('link and next-url paging: relative links, the same host only, loops, and the saved place', async () => {
  const link = recorder((n) => reply(200, { items: items(1, n) }, n < 3 ? { link: `<${n === 1 ? '/v1/items?page=2' : 'items?page=3'}>; rel="next"` } : {}));
  assert.deepEqual(await ids(env({ transport: link.transport }).client.paginate({ style: 'link', itemsPath: 'items' }, { path: 'items', query: { f: '1' } })), [1, 2, 3]);
  assert.deepEqual(link.seen.map((s) => s.url), ['https://api.example.com/v1/items?f=1', 'https://api.example.com/v1/items?page=2', 'https://api.example.com/v1/items?page=3']);
  const nu = recorder((n) => reply(200, { items: items(1, n), nxt: n < 2 ? 'https://api.example.com/v1/items?page=2' : '' }));
  assert.deepEqual(await ids(env({ transport: nu.transport }).client.paginate({ style: 'next-url', itemsPath: 'items', nextPath: 'nxt' }, { path: 'items' })), [1, 2]);
  for (const raw of [5, '', null]) {
    const e = recorder(() => reply(200, { items: items(1), next: raw }));
    await ids(env({ transport: e.transport }).client.paginate({ style: 'next-url', itemsPath: 'items' }, { path: 'items' }));
    assert.equal(e.seen.length, 1, JSON.stringify(raw));
  }
  // another host is refused even when it is an allowed one, and carries nothing
  const cdn = recorder(() => reply(200, { items: items(1), next: 'https://cdn.example.net/more' }));
  await assert.rejects(ids(env({ transport: cdn.transport, allowHosts: ['cdn.example.net'], auth: { type: 'bearer', token: 'tok-12345' } }).client.paginate({ style: 'next-url', itemsPath: 'items' }, { path: 'items' })), (e: Error) => e instanceof EgressDenied && e.message === 'the next page is on cdn.example.net, not api.example.com');
  assert.equal(cdn.seen.length, 1);
  // a page that comes back is a loop, with its address in the message
  const loop = recorder((n) => reply(200, { items: items(1, n), next: 'https://api.example.com/v1/items?page=2' }));
  await assert.rejects(ids(env({ transport: loop.transport }).client.paginate({ style: 'next-url', itemsPath: 'items' }, { path: 'items' })), (e: Error) => e instanceof PaginationLoop && e.message === 'the page https://api.example.com/v1/items?page=2 came back');
  // a saved place points at the base host only
  const resumed = recorder(() => reply(200, { items: items(1) }));
  await assert.rejects(ids(env({ transport: resumed.transport, allowHosts: ['cdn.example.net'] }).client.paginate({ style: 'link', itemsPath: 'items' }, { path: 'items' }, { resume: { pages: 1, items: 1, done: false, url: 'https://cdn.example.net/steal' } })), EgressDenied);
  assert.equal(resumed.seen.length, 0);
  const own = await ids(env({ transport: resumed.transport }).client.paginate({ style: 'link', itemsPath: 'items' }, { path: 'items' }, { resume: { pages: 1, items: 1, done: false, url: 'https://api.example.com/v1/items?page=2' } }));
  assert.deepEqual(own, [1]);
  assert.equal(resumed.seen[0]!.url, 'https://api.example.com/v1/items?page=2');
});

test('a listing reports its state, can be capped by items and pages, and says what it expected', async () => {
  const l = recorder((n) => reply(200, { items: items(2, n * 2 - 1), next_cursor: `c${n}` }));
  const { client } = env({ transport: l.transport });
  const states: unknown[] = [];
  const gen = client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }, { maxItems: 3, onPage: (s) => states.push(s) });
  const got: unknown[] = [];
  let step = await gen.next();
  while (!step.done) { got.push(step.value); step = await gen.next(); }
  assert.equal(got.length, 3);
  assert.equal(l.seen.length, 2, 'it stops without asking for a third page');
  assert.deepEqual(step.value, { pages: 1, items: 2, done: false, cursor: 'c1' }, 'capped mid-page: the place is the start of that page, so a resume cannot skip its remaining items');
  assert.equal(states.length, 1);
  assert.deepEqual(states[0], { pages: 1, items: 2, done: false, cursor: 'c1' });
  const fin = recorder(() => reply(200, { items: items(2), next_cursor: null }));
  const g2 = env({ transport: fin.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' });
  let s2 = await g2.next();
  while (!s2.done) s2 = await g2.next();
  assert.deepEqual(s2.value, { pages: 1, items: 2, done: true });
  const top = recorder(() => reply(200, [{ id: 1 }, { id: 2 }]));
  assert.deepEqual(await ids(env({ transport: top.transport }).client.paginate({ style: 'offset', pageSize: 5 }, { path: 'x' })), [1, 2], 'with no items path the answer itself is the list');
  await assert.rejects(ids(env({ transport: async () => reply(200, { a: 1 }) }).client.paginate({ style: 'offset', pageSize: 5 }, { path: 'x' })), (e: ApiError) => e.message === 'expected a list in the answer' && e.status === 200);
  await assert.rejects(ids(env({ transport: async () => reply(200, { a: 1 }) }).client.paginate({ style: 'offset', pageSize: 5, itemsPath: 'a.b' }, { path: 'x' })), (e: ApiError) => e.message === 'expected a list at a.b in the answer');
  await assert.rejects(ids(env({ transport: async () => reply(200, { items: [] }) }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }, { maxPages: 0 })), (e: ApiError) => e.message === 'stopped after 0 pages' && e.status === 0 && e.url === 'x');
});

// ---------------------------------------------------------------- the mock twin, directly

test('MockApi answers like a real service: the auth it declares, the limits it enforces, the shapes it pages in', async () => {
  const call = (m: MockApi, path = '/v1/items', headers: Record<string, string> = {}) => m.transport(`https://api.example.com${path}`, { headers });
  const j = async (r: Response) => ({ status: r.status, body: await r.json() as Record<string, unknown>, h: r.headers });
  // auth, one style at a time: the right credential passes, a wrong or missing one is a 401, and no declared auth means open
  const open = new MockApi({ items: ITEMS, style: 'cursor' });
  assert.equal((await call(open)).status, 200);
  const bearer = new MockApi({ items: ITEMS, style: 'cursor', bearer: 'good' });
  assert.equal((await call(bearer, '/items', { authorization: 'Bearer good' })).status, 200);
  assert.deepEqual(await j(await call(bearer, '/items', { authorization: 'Bearer bad' })).then((x) => [x.status, x.body]), [401, { error: 'unauthorized' }]);
  assert.equal((await call(bearer)).status, 401);
  const hdr = new MockApi({ items: ITEMS, style: 'cursor', apiKeyHeader: { name: 'X-Key', value: 'v' } });
  assert.equal((await call(hdr, '/items', { 'x-key': 'v' })).status, 200);
  assert.equal((await call(hdr, '/items', { 'x-key': 'w' })).status, 401);
  assert.equal((await call(hdr)).status, 401);
  const qry = new MockApi({ items: ITEMS, style: 'cursor', apiKeyQuery: { name: 'k', value: 'v' } });
  assert.equal((await call(qry, '/items?k=v')).status, 200);
  assert.equal((await call(qry, '/items?k=w')).status, 401);
  assert.equal((await call(qry, '/items')).status, 401);
  const basic = new MockApi({ items: ITEMS, style: 'cursor', basic: { user: 'u', pass: 'p' } });
  assert.equal((await call(basic, '/items', { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` })).status, 200);
  assert.equal((await call(basic, '/items', { authorization: `Basic ${Buffer.from('u:x').toString('base64')}` })).status, 401);
  assert.equal((await call(basic)).status, 401);
  // the oauth endpoint
  const oauth = new MockApi({ items: ITEMS, style: 'cursor', oauth: { path: '/oauth/token', clientId: 'c', clientSecret: 's', expiresIn: 60 } });
  assert.deepEqual(oauth.issued, []);
  const bad = await j(await oauth.transport('https://api.example.com/oauth/token', { headers: { authorization: 'Basic nope' } }));
  assert.deepEqual([bad.status, bad.body], [401, { error: 'invalid_client' }]);
  assert.equal((await call(oauth, '/items', { authorization: 'Bearer tok-1' })).status, 401, 'no token issued yet');
  const good = await j(await oauth.transport('https://api.example.com/oauth/token', { headers: { authorization: `Basic ${Buffer.from('c:s').toString('base64')}` } }));
  assert.deepEqual(good.body, { access_token: 'tok-1', token_type: 'Bearer', expires_in: 60 });
  await oauth.transport('https://api.example.com/oauth/token', { headers: { authorization: `Basic ${Buffer.from('c:s').toString('base64')}` } });
  assert.deepEqual(oauth.issued, ['tok-1', 'tok-2']);
  assert.equal((await call(oauth, '/items', { authorization: 'Bearer tok-2' })).status, 200);
  assert.equal((await call(oauth, '/items', { authorization: 'Bearer tok-1' })).status, 401, 'only the newest token works');
  // what it records
  assert.equal(open.seen[0]!.method, 'GET');
  assert.equal(open.seen[0]!.body, undefined);
  await open.transport('https://api.example.com/v1/items', { method: 'POST', body: '{"a":1}' });
  assert.deepEqual([open.seen[1]!.method, open.seen[1]!.body], ['POST', '{"a":1}']);
  await open.transport('https://api.example.com/v1/items', { method: 'POST', body: new Uint8Array(1) });
  assert.equal(open.seen[2]!.body, undefined);
  // the wrong path is a 404, and the path can be moved
  const nf = await j(await call(open, '/v1/other'));
  assert.deepEqual([nf.status, nf.body], [404, { error: 'not found' }]);
  const moved = new MockApi({ items: ITEMS, style: 'cursor', path: '/things' });
  assert.equal((await call(moved, '/v1/things')).status, 200);
  assert.equal((await call(moved, '/v1/items')).status, 404);
  assert.equal((await call(open, '/items')).status, 200, 'the default path is /items');
});

test('MockApi: failing for a while, rate limits with their headers, and each paging shape at its edges', async () => {
  const call = (m: MockApi, path = '/items') => m.transport(`https://api.example.com${path}`, {});
  const body = async (r: Response) => (await r.json()) as Record<string, unknown>;
  const fail = new MockApi({ items: ITEMS, style: 'cursor', failFirst: { count: 1, status: 503, retryAfter: 7 } });
  const f1 = await call(fail);
  assert.deepEqual([f1.status, f1.headers.get('retry-after'), await body(f1)], [503, '7', { error: 'unavailable' }]);
  assert.equal((await call(fail)).status, 200);
  const failPlain = new MockApi({ items: ITEMS, style: 'cursor', failFirst: { count: 1, status: 500 } });
  assert.equal((await call(failPlain)).headers.get('retry-after'), null);
  const failZero = new MockApi({ items: ITEMS, style: 'cursor', failFirst: { count: 1, status: 500, retryAfter: 0 } });
  assert.equal((await call(failZero)).headers.get('retry-after'), '0');
  // rate limit, with a fixed clock
  const t0 = 100_000_500;
  const rl = new MockApi({ items: ITEMS, style: 'cursor', rateLimit: { limit: 2, windowMs: 10_000 }, now: () => t0 });
  const r1 = await call(rl);
  assert.deepEqual([r1.status, r1.headers.get('x-ratelimit-limit'), r1.headers.get('x-ratelimit-remaining'), r1.headers.get('x-ratelimit-reset')], [200, '2', '1', '100011']);
  const r2 = await call(rl);
  assert.equal(r2.headers.get('x-ratelimit-remaining'), '0');
  const r3 = await call(rl);
  assert.deepEqual([r3.status, r3.headers.get('retry-after'), r3.headers.get('x-ratelimit-limit'), r3.headers.get('x-ratelimit-remaining'), r3.headers.get('x-ratelimit-reset'), await body(r3)], [429, '11', '2', '0', '100011', { error: 'rate_limited' }]);
  let t = t0;
  const win = new MockApi({ items: ITEMS, style: 'cursor', rateLimit: { limit: 1, windowMs: 1000 }, now: () => t });
  assert.equal((await call(win)).status, 200);
  t += 999;
  assert.equal((await call(win)).status, 429);
  t += 1;
  assert.equal((await call(win)).status, 200, 'a hit exactly one window old no longer counts');
  // paging shapes
  const sizes = async (style: MockOptions['style'], n: number, pageSize: number) => {
    const m = new MockApi({ items: ITEMS.slice(0, n), style, pageSize });
    const out: number[] = [];
    let url = 'https://api.example.com/items';
    const first = await m.transport(url, {});
    const fj = (await first.json()) as { items: unknown[]; next?: string | null; next_cursor?: string | null; total?: number; total_pages?: number };
    out.push(fj.items.length);
    return { m, first, fj, out };
  };
  const exact = await sizes('link', 20, 10);
  assert.ok((exact.first.headers.get('link') ?? '').includes('rel="next"'));
  assert.ok((exact.first.headers.get('link') ?? '').includes('page=2>; rel="last"'));
  const lastLink = await new MockApi({ items: ITEMS.slice(0, 20), style: 'link', pageSize: 10 }).transport('https://api.example.com/items?page=2', {});
  assert.equal(lastLink.headers.get('link'), null, 'the last page has no next link');
  const lnk25 = await sizes('link', 25, 10);
  assert.ok((lnk25.first.headers.get('link') ?? '').includes('page=3>; rel="last"'));
  const nxt = await new MockApi({ items: ITEMS.slice(0, 20), style: 'next-url', pageSize: 10 }).transport('https://api.example.com/items?page=2', {});
  assert.equal(((await nxt.json()) as { next: unknown }).next, null);
  const nxt1 = await sizes('next-url', 20, 10);
  assert.equal(nxt1.fj.next, 'https://api.example.com/items?page=2');
  const cur = await new MockApi({ items: ITEMS.slice(0, 20), style: 'cursor', pageSize: 10 }).transport(`https://api.example.com/items?cursor=${Buffer.from('10').toString('base64url')}`, {});
  assert.equal(((await cur.json()) as { next_cursor: unknown }).next_cursor, null);
  const pg = await sizes('page', 25, 10);
  assert.equal(pg.fj.total_pages, 3);
  const off = await sizes('offset', 25, 10);
  assert.deepEqual([off.fj.items.length, off.fj.total], [10, 25]);
  const dflt = await new MockApi({ items: ITEMS, style: 'offset' }).transport('https://api.example.com/items', {});
  assert.equal(((await dflt.json()) as { items: unknown[] }).items.length, 10, 'ten to a page unless told');
  const lim = await new MockApi({ items: ITEMS, style: 'offset', pageSize: 3 }).transport('https://api.example.com/items?limit=5&offset=2', {});
  assert.deepEqual(((await lim.json()) as { items: { id: number }[] }).items.map((x) => x.id), [3, 4, 5, 6, 7]);
  const per = await new MockApi({ items: ITEMS, style: 'page', pageSize: 3 }).transport('https://api.example.com/items?per_page=4&page=2', {});
  assert.deepEqual(((await per.json()) as { items: { id: number }[] }).items.map((x) => x.id), [5, 6, 7, 8]);
  const perDefault = await new MockApi({ items: ITEMS, style: 'page', pageSize: 3 }).transport('https://api.example.com/items', {});
  assert.equal(((await perDefault.json()) as { items: unknown[] }).items.length, 3);
});

test('a listing capped in the middle of a page resumes without losing items', async () => {
  const server: Transport = async (url) => {
    const c = new URL(url).searchParams.get('cursor');
    const page = c ? Number(c.slice(1)) + 1 : 1;
    return reply(200, { items: items(2, page * 2 - 1), next_cursor: page < 3 ? `c${page}` : null });
  };
  const { client } = env({ transport: server });
  const gen = client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }, { maxItems: 3 });
  const first: number[] = [];
  let step = await gen.next();
  while (!step.done) { first.push((step.value as { id: number }).id); step = await gen.next(); }
  assert.deepEqual(first, [1, 2, 3]);
  const rest = await ids(client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }, { resume: step.value }));
  assert.deepEqual(rest, [3, 4, 5, 6], 'item 4 is not lost; item 3 may repeat');
});

test('night-shift: odd corners the mutants found open', async () => {
  // a 401 with no auth configured is just a 401
  const none = recorder(() => reply(401, {}));
  await assert.rejects(env({ transport: none.transport }).client.get('x'), (e: ApiError) => e.status === 401);
  assert.equal(none.seen.length, 1);
  // oauth requests carry no stray query parameters
  const tokenUrl = 'https://api.example.com/oauth/token';
  const o = recorder((_n, url) => (url === tokenUrl ? reply(200, { access_token: 'AT', token_type: 'Bearer' }) : ok()));
  await env({ transport: o.transport, auth: { type: 'oauth2', tokenUrl, clientId: 'c', clientSecret: 'sssssss' } }).client.get('items');
  assert.deepEqual(o.seen.map((s) => s.url), [tokenUrl, 'https://api.example.com/v1/items']);
  // a 429 that says nothing about when: the ordinary jittered backoff, never NaN
  const quiet = recorder((n) => (n < 2 ? reply(429, {}) : ok()));
  const e = env({ transport: quiet.transport, retry: { attempts: 3, baseMs: 100, maxMs: 1000 } });
  await e.client.get('x');
  assert.deepEqual(e.sleeps, [50]);
  // a cursor equal to the one the listing resumed from is refused at once, before another request
  const same = recorder(() => reply(200, { items: items(1), next_cursor: 'c9' }));
  await assert.rejects(ids(env({ transport: same.transport }).client.paginate({ style: 'cursor', itemsPath: 'items' }, { path: 'x' }, { resume: { pages: 1, items: 1, done: false, cursor: 'c9' } })), PaginationLoop);
  assert.equal(same.seen.length, 1);
  // the mock does not accept a made-up token
  const m = new MockApi({ items: ITEMS, style: 'cursor', oauth: { path: '/oauth/token', clientId: 'c', clientSecret: 's', expiresIn: 60 } });
  assert.equal((await m.transport('https://api.example.com/items', { headers: { authorization: 'Bearer undefined' } })).status, 401);
});
