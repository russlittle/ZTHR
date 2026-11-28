import assert from 'node:assert/strict';
import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { EgressRefused, EgressTwin, allowed, door, realEgress, routedEgress } from './index.ts';

const allow = {
  'api.weather.example': { purposes: ['weather.forecast'] },
  '*.hooks.example': { purposes: ['webhook.deliver'], methods: ['POST'] },
  'files.example': { purposes: ['*'], ports: [8443] },
};
const PUBLIC = async () => ['93.184.216.34'];

function mk(handler: (url: string, init: RequestInit) => Response | Promise<Response>, extra: Record<string, unknown> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  let t = 1000;
  const egress = door({
    allow,
    resolve: PUBLIC,
    now: () => (t += 5),
    fetch: async (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    },
    ...extra,
  });
  return { egress, calls };
}

test('a call to an allowed host for its declared purpose goes through and is recorded without query values', async () => {
  const { egress, calls } = mk(() => new Response('{"temp":21}', { status: 200 }));
  const r = await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/v1/f?city=Dayton&apikey=hunter2' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json(), { temp: 21 });
  assert.equal(calls.length, 1);
  assert.equal(egress.records.length, 1);
  const rec = egress.records[0]!;
  assert.equal(rec.outcome, 'sent');
  assert.equal(rec.host, 'api.weather.example');
  assert.equal(rec.path, '/v1/f');
  assert.deepEqual(rec.query, ['city', 'apikey']);
  assert.equal(rec.bytes, 11);
  assert.equal(JSON.stringify(rec).includes('hunter2'), false);
});

test('a host not on the list, or a purpose not declared for it, is refused and recorded as refused', async () => {
  const { egress, calls } = mk(() => new Response('x'));
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://evil.example/x' }), /not on the allow-list/);
  await assert.rejects(egress.request({ purpose: 'webhook.deliver', url: 'https://api.weather.example/x' }), /not allowed for webhook.deliver/);
  assert.equal(calls.length, 0, 'nothing left the machine');
  assert.deepEqual(egress.records.map((r) => r.outcome), ['refused', 'refused']);
  assert.match(egress.records[0]!.reason!, /allow-list/);
});

test('http, embedded credentials, bad ports and unnamed purposes are refused', async () => {
  const { egress } = mk(() => new Response('x'));
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'http://api.weather.example/' }), /only https/);
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://u:p@api.weather.example/' }), /credentials in the address/);
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example:8443/' }), /port 8443/);
  await assert.rejects(egress.request({ purpose: '', url: 'https://api.weather.example/' }), /name its purpose/);
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'not a url' }), /not a valid address/);
  const ok = await egress.request({ purpose: 'anything', url: 'https://files.example:8443/a' });
  assert.equal(ok.status, 200, 'a declared port and a wildcard purpose pass');
});

test('wildcards match names below the zone and never the zone itself or a look-alike', () => {
  assert.equal(allowed('*.hooks.example', 'a.hooks.example'), true);
  assert.equal(allowed('*.hooks.example', 'a.b.hooks.example'), true);
  assert.equal(allowed('*.hooks.example', 'hooks.example'), false);
  assert.equal(allowed('*.hooks.example', 'evilhooks.example'), false);
  assert.equal(allowed('*.hooks.example', 'a.hooks.example.evil.test'), false);
  assert.equal(allowed('API.Weather.example.', 'api.weather.example'), true);
});

test('methods are limited per host', async () => {
  const { egress } = mk(() => new Response(null, { status: 204 }));
  await assert.rejects(egress.request({ purpose: 'webhook.deliver', url: 'https://x.hooks.example/in', method: 'GET' }), /GET is not allowed/);
  const r = await egress.request({ purpose: 'webhook.deliver', url: 'https://x.hooks.example/in', method: 'post', body: '{}' });
  assert.equal(r.status, 204);
});

test('internal addresses are refused even when named by an allowed wildcard that resolves inside', async () => {
  const { egress, calls } = mk(() => new Response('x'), { resolve: async () => ['10.0.0.5'] });
  await assert.rejects(egress.request({ purpose: 'webhook.deliver', method: 'POST', url: 'https://a.hooks.example/in' }), /resolves to the internal address 10.0.0.5/);
  assert.equal(calls.length, 0);
  const mapped = mk(() => new Response('x'), { resolve: async () => ['::ffff:169.254.169.254'] });
  await assert.rejects(mapped.egress.request({ purpose: 'webhook.deliver', method: 'POST', url: 'https://a.hooks.example/in' }), /internal address/);
});

test('IP literals and internal names are refused unless declared internal', async () => {
  const e1 = door({ allow: { '127.0.0.1': { purposes: ['*'] }, 'localhost': { purposes: ['*'] }, 'db': { purposes: ['*'] } }, fetch: async () => new Response('x'), resolve: PUBLIC });
  await assert.rejects(e1.request({ purpose: 'p', url: 'https://127.0.0.1/' }), /internal address/);
  await assert.rejects(e1.request({ purpose: 'p', url: 'https://localhost/' }), /internal name/);
  await assert.rejects(e1.request({ purpose: 'p', url: 'https://db/' }), /internal name/);
  const e2 = door({ allow: { '127.0.0.1': { purposes: ['*'], internal: true } }, fetch: async () => new Response('side'), resolve: PUBLIC });
  assert.equal((await e2.request({ purpose: 'p', url: 'https://127.0.0.1/' })).text(), 'side');
});

test('a redirect is followed only to an allowed host, with the same checks, and secrets are not carried across hosts', async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const e = door({
    allow: { 'api.weather.example': { purposes: ['weather.forecast'] }, 'cdn.weather.example': { purposes: ['weather.forecast'] } },
    resolve: PUBLIC,
    fetch: async (url, init) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      if (url.startsWith('https://api.weather.example/a')) return new Response(null, { status: 302, headers: { location: 'https://cdn.weather.example/b' } });
      if (url.startsWith('https://api.weather.example/evil')) return new Response(null, { status: 302, headers: { location: 'https://evil.example/c' } });
      return new Response('done');
    },
  });
  const r = await e.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/a', headers: { Authorization: 'Bearer x', Accept: 'text/plain' } });
  assert.equal(r.text(), 'done');
  assert.equal(r.url, 'https://cdn.weather.example/b');
  assert.equal(seen[1]!.headers['Authorization'], undefined, 'authorization is dropped on another host');
  assert.equal(seen[1]!.headers['Accept'], 'text/plain');
  assert.equal(e.records[0]!.redirects, 1);
  await assert.rejects(e.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/evil' }), /evil.example is not on the allow-list/);
});

test('redirect loops stop at the limit', async () => {
  const e = door({ allow, resolve: PUBLIC, maxRedirects: 2, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://api.weather.example/again' } }) });
  await assert.rejects(e.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /more than 2 redirects/);
});

test('a POST redirected with 303 becomes a GET without a body', async () => {
  const seen: { m: unknown; b: unknown }[] = [];
  const e = door({
    allow: { 'files.example': { purposes: ['*'] } },
    resolve: PUBLIC,
    fetch: async (url, init) => {
      seen.push({ m: init.method, b: init.body });
      return url.endsWith('/a') ? new Response(null, { status: 303, headers: { location: '/b' } }) : new Response('ok');
    },
  });
  await e.request({ purpose: 'p', url: 'https://files.example/a', method: 'POST', body: 'data' });
  assert.deepEqual(seen, [{ m: 'POST', b: 'data' }, { m: 'GET', b: undefined }]);
});

test('responses over the byte cap are refused, declared or streamed', async () => {
  const declared = mk(() => new Response('x', { headers: { 'content-length': '999999' } }));
  await assert.rejects(declared.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 1000 }), /999999 bytes is over the 1000/);
  const streamed = mk(() => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(600)); c.enqueue(new Uint8Array(600)); c.close(); } })));
  await assert.rejects(streamed.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 1000 }), /over the 1000 byte limit/);
  assert.equal(streamed.egress.records[0]!.outcome, 'refused');
});

test('a call that outlives its deadline is aborted and recorded as failed', async () => {
  const { egress } = mk((_u, init) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', timeoutMs: 20 }), /no answer within 20 ms/);
  assert.equal(egress.records[0]!.outcome, 'failed');
  assert.equal(egress.records[0]!.reason, 'no answer within 20 ms');
});

test('a transport error is recorded and thrown as a plain failure, not a refusal', async () => {
  const { egress } = mk(() => { throw new Error('ECONNRESET'); });
  const err = await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }).catch((e) => e);
  assert.equal(err instanceof EgressRefused, false);
  assert.match(err.message, /ECONNRESET/);
  assert.equal(egress.records[0]!.outcome, 'failed');
});

test('records are bounded and handed to a listener', async () => {
  const heard: string[] = [];
  const { egress } = mk(() => new Response('x'), { keepRecords: 2, onRecord: (r: { path: string }) => heard.push(r.path) });
  for (const p of ['/1', '/2', '/3']) await egress.request({ purpose: 'weather.forecast', url: `https://api.weather.example${p}` });
  assert.deepEqual(egress.records.map((r) => r.path), ['/2', '/3']);
  assert.deepEqual(heard, ['/1', '/2', '/3']);
});

test('routed egress runs a service in-process behind the same door', async () => {
  const e = routedEgress({ 'campus.example': { purposes: ['campus.lookup'] } }, { 'campus.example': async (req) => new Response(JSON.stringify({ path: new URL(req.url).pathname }), { status: 200 }) });
  const r = await e.request({ purpose: 'campus.lookup', url: 'https://campus.example/rooms' });
  assert.deepEqual(r.json(), { path: '/rooms' });
  await assert.rejects(e.request({ purpose: 'other', url: 'https://campus.example/rooms' }), /not allowed for other/);
});

test('the twin records what would have been sent and answers from canned replies', async () => {
  const twin = new EgressTwin({ 'api.weather.example': { purposes: ['weather.forecast'] } });
  twin.reply('GET', 'https://api.weather.example/v1/f', 200, '{"ok":true}', { 'content-type': 'application/json' });
  const r = await twin.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/v1/f' });
  assert.equal(r.headers['content-type'], 'application/json');
  assert.deepEqual(r.json(), { ok: true });
  assert.equal(twin.calls.length, 1);
  assert.equal(twin.calls[0]!.method, 'GET');
  await assert.rejects(twin.egress.request({ purpose: 'weather.forecast', url: 'https://nope.example/' }), EgressRefused);
  assert.equal(twin.calls.length, 1, 'refused calls never reach the twin');
});


// ---- Hardening: methods, names, wildcards, caps, redirects, hostile addresses ----

const OPEN = { 'files.example': { purposes: ['*'] } };
const ok = () => new Response('ok');

test('every default method is allowed and anything else is refused, per host and after a redirect', async () => {
  const { egress, calls } = mk(() => new Response('ok'));
  for (const m of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/m', method: m });
    assert.equal(r.status, 200, m);
  }
  assert.deepEqual(calls.map((c) => c.init.method), ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
  for (const m of ['OPTIONS', 'TRACE', 'CONNECT', 'FOO']) await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/m', method: m }), /is not allowed for api.weather.example/);
  // a POST turned into a GET by a redirect is checked against the next host's methods
  const e = door({
    allow: { 'files.example': { purposes: ['*'] }, 'post.example': { purposes: ['*'], methods: ['POST'] } },
    resolve: PUBLIC,
    fetch: async (url) => (url.startsWith('https://files') ? new Response(null, { status: 303, headers: { location: 'https://post.example/x' } }) : new Response('ok')),
  });
  await assert.rejects(e.request({ purpose: 'p', url: 'https://files.example/', method: 'POST', body: 'x' }), /GET is not allowed for post.example/);
});

test('internal names are refused exactly, and look-alike public names are not mistaken for them', async () => {
  const names = ['localhost', 'a.localhost', 'printer.local', 'db.internal', 'metadata.google.internal', 'x.localdomain', 'router.home.arpa', 'home.arpa', 'intranet', 'a.b.internal'];
  const allowAll: Record<string, { purposes: string[] }> = {};
  for (const n of [...names, 'localhost.example.com', 'local.example.com', 'internal.example.com', 'metadata.google.internal.example.com', 'homexarpa.example', 'xlocalhost.example', 'a.arpa']) allowAll[n] = { purposes: ['*'] };
  const e = door({ allow: allowAll, resolve: PUBLIC, fetch: async () => new Response('x') });
  for (const n of names) await assert.rejects(e.request({ purpose: 'p', url: `https://${n}/` }), /is an internal name/, n);
  for (const n of ['localhost.example.com', 'local.example.com', 'internal.example.com', 'metadata.google.internal.example.com', 'homexarpa.example', 'a.arpa'])
    assert.equal((await e.request({ purpose: 'p', url: `https://${n}/` })).status, 200, n);
  // 'xlocalhost.example' is public; 'xlocalhost' (one label) would not be
  assert.equal((await e.request({ purpose: 'p', url: 'https://xlocalhost.example/' })).status, 200);
  // a trailing dot does not hide an internal name
  await assert.rejects(e.request({ purpose: 'p', url: 'https://localhost./' }), /internal name/);
  await assert.rejects(e.request({ purpose: 'p', url: 'https://LOCALHOST/' }), /internal name/);
});

test('allowed() strips IPv6 brackets and one trailing dot only at the ends of a name', () => {
  assert.equal(allowed('[::1]', '::1'), true);
  assert.equal(allowed('::1', '[::1]'), true);
  assert.equal(allowed('x[y', 'xy'), false, 'a bracket in the middle is not stripped');
  assert.equal(allowed('x]y', 'xy'), false);
  assert.equal(allowed('[x', 'x'), true);
  assert.equal(allowed('x]', 'x'), true);
  assert.equal(allowed('a.example', 'a.example'), true);
});

test('an exact pattern matches only that name; it is not a suffix match', async () => {
  assert.equal(allowed('api.weather.example', 'xapi.weather.example'), false);
  assert.equal(allowed('api.weather.example', 'a.api.weather.example'), false);
  assert.equal(allowed('api.weather.example', 'pi.weather.example'), false);
  assert.equal(allowed('*.hooks.example', '.hooks.example'), false, 'an empty label is not a name below the zone');
  assert.equal(allowed('*.hooks.example', 'x.hooks.example'), true);
  const { egress } = mk(() => new Response('x'));
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://sub.api.weather.example/' }), /not on the allow-list/);
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://xapi.weather.example/' }), /not on the allow-list/);
});

test('the most specific rule wins whatever order the list is written in', async () => {
  const pick = async (allowList: Record<string, { purposes: string[] }>, host: string) => {
    const e = door({ allow: allowList, resolve: PUBLIC, fetch: async () => new Response('x') });
    try {
      await e.request({ purpose: 'which', url: `https://${host}/` });
      return 'which';
    } catch {
      return 'none';
    }
  };
  const A = ['which'], B = ['other'];
  // exact beats wildcard, either order, even when the wildcard text is as long or longer
  assert.equal(await pick({ '*.example.com': { purposes: B }, 'a.example.com': { purposes: A } }, 'a.example.com'), 'which');
  assert.equal(await pick({ 'a.example.com': { purposes: A }, '*.example.com': { purposes: B } }, 'a.example.com'), 'which');
  assert.equal(await pick({ '*.b.example.com': { purposes: B }, 'x.y.b.example.com': { purposes: A } }, 'x.y.b.example.com'), 'which');
  // a longer wildcard beats a shorter one, either order
  assert.equal(await pick({ '*.example.com': { purposes: B }, '*.a.example.com': { purposes: A } }, 'x.a.example.com'), 'which');
  assert.equal(await pick({ '*.a.example.com': { purposes: A }, '*.example.com': { purposes: B } }, 'x.a.example.com'), 'which');
  // and the shorter wildcard still serves names the longer one does not cover
  assert.equal(await pick({ '*.a.example.com': { purposes: B }, '*.example.com': { purposes: A } }, 'x.z.example.com'), 'which');
  // equal standing: the first written wins
  assert.equal(await pick({ 'API.example.com': { purposes: A }, 'api.example.com': { purposes: B } }, 'api.example.com'), 'which');
  assert.equal(await pick({ 'API.example.com': { purposes: B }, 'api.example.com': { purposes: A } }, 'api.example.com'), 'none');
});

test('the byte cap is a limit, not a threshold: a response of exactly the cap passes, one byte over is refused', async () => {
  const exactDeclared = mk(() => new Response(new Uint8Array(1000), { headers: { 'content-length': '1000' } }));
  assert.equal((await exactDeclared.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 1000 })).body.byteLength, 1000);
  const exactStreamed = mk(() => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(400)); c.enqueue(new Uint8Array(600)); c.close(); } })));
  assert.equal((await exactStreamed.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 1000 })).body.byteLength, 1000);
  const over = mk(() => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1001)); c.close(); } })));
  await assert.rejects(over.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 1000 }), EgressRefused);
  const overDeclared = mk(() => new Response('x', { headers: { 'content-length': '1001' } }));
  await assert.rejects(overDeclared.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 1000 }), /1001 bytes is over the 1000/);
});

test('a declared oversize response with no body stream is still a refusal, not a crash', async () => {
  const { egress } = mk(() => new Response(null, { status: 200, headers: { 'content-length': '999999' } }));
  const err = await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', maxBytes: 10 }).catch((e) => e);
  assert.ok(err instanceof EgressRefused);
  assert.equal(egress.records[0]!.outcome, 'refused');
});

test('chunks are joined in order', async () => {
  const { egress } = mk(() => new Response(new ReadableStream({ start(c) { for (const w of ['alpha', '-', 'beta', '-', 'gamma']) c.enqueue(new TextEncoder().encode(w)); c.close(); } })));
  const r = await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' });
  assert.equal(r.text(), 'alpha-beta-gamma');
  assert.equal(egress.records[0]!.bytes, 16);
});

test('a purpose must be a plain dotted name, anchored at both ends', async () => {
  const e = door({ allow: OPEN, resolve: PUBLIC, fetch: async () => ok() });
  for (const bad of ['', ' lead', 'trail ', 'a b', '-dash', '.dot', 'bad!', 'nl\n', 'x/y', 'a\nb']) await assert.rejects(e.request({ purpose: bad, url: 'https://files.example/' }), /a call must name its purpose/, JSON.stringify(bad));
  for (const good of ['a', '9', 'weather.forecast', 'a-b_c.d', 'A.B']) assert.equal((await e.request({ purpose: good, url: 'https://files.example/' })).status, 200, good);
});

test('the refusal says which scheme was used, and any credential in the address is refused', async () => {
  const e = door({ allow: OPEN, resolve: PUBLIC, fetch: async () => ok() });
  await assert.rejects(e.request({ purpose: 'p', url: 'http://files.example/' }), (err: Error) => err.message === 'egress refused: only https is allowed, not http');
  await assert.rejects(e.request({ purpose: 'p', url: 'ftp://files.example/' }), (err: Error) => err.message === 'egress refused: only https is allowed, not ftp');
  await assert.rejects(e.request({ purpose: 'p', url: 'https://user@files.example/' }), /credentials in the address/);
  await assert.rejects(e.request({ purpose: 'p', url: 'https://:pw@files.example/' }), /credentials in the address/);
  await assert.rejects(e.request({ purpose: 'p', url: 'https://user:pw@files.example/' }), /credentials in the address/);
});

test('a port is allowed only when the host declares it; 443 is always allowed', async () => {
  const e = door({ allow: { 'a.example': { purposes: ['*'] }, 'b.example': { purposes: ['*'], ports: [8443, 9443] } }, resolve: PUBLIC, fetch: async () => ok() });
  assert.equal((await e.request({ purpose: 'p', url: 'https://a.example:443/' })).status, 200);
  await assert.rejects(e.request({ purpose: 'p', url: 'https://a.example:8443/' }), /port 8443 is not allowed for a.example/);
  assert.equal((await e.request({ purpose: 'p', url: 'https://b.example:9443/' })).status, 200);
  await assert.rejects(e.request({ purpose: 'p', url: 'https://b.example:80/' }), /port 80/);
});

test('IP literals: a public one declared in the list is sent without a lookup; internal ones are refused in every spelling', async () => {
  const lookups: string[] = [];
  const e = door({
    allow: { '93.184.216.34': { purposes: ['*'] }, '127.0.0.1': { purposes: ['*'] }, '::1': { purposes: ['*'] }, '::ffff:7f00:1': { purposes: ['*'] }, '10.0.0.1': { purposes: ['*'] }, '169.254.169.254': { purposes: ['*'] } },
    resolve: async (h) => { lookups.push(h); return ['10.0.0.1']; },
    fetch: async () => ok(),
  });
  assert.equal((await e.request({ purpose: 'p', url: 'https://93.184.216.34/' })).status, 200);
  assert.deepEqual(lookups, [], 'a literal is never resolved');
  for (const u of ['https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::ffff:127.0.0.1]/', 'https://10.0.0.1/', 'https://169.254.169.254/latest/meta-data'])
    await assert.rejects(e.request({ purpose: 'p', url: u }), /internal address|not on the allow-list/, u);
  for (const u of ['https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::ffff:127.0.0.1]/', 'https://10.0.0.1/', 'https://169.254.169.254/'])
    await assert.rejects(e.request({ purpose: 'p', url: u }), /internal address/, u);
});

test('a name with no resolver is checked by name only; with one, an empty answer is a refusal', async () => {
  const noResolver = door({ allow: OPEN, fetch: async () => ok() });
  assert.equal((await noResolver.request({ purpose: 'p', url: 'https://files.example/' })).status, 200);
  const empty = door({ allow: OPEN, resolve: async () => [], fetch: async () => ok() });
  await assert.rejects(empty.request({ purpose: 'p', url: 'https://files.example/' }), (err: Error) => err.message === 'egress refused: files.example did not resolve');
});

test('every address a name resolves to is checked, not just the first', async () => {
  for (const list of [['93.184.216.34', '10.0.0.5'], ['10.0.0.5', '93.184.216.34'], ['93.184.216.34', '::1']]) {
    const e = door({ allow: OPEN, resolve: async () => list, fetch: async () => ok() });
    await assert.rejects(e.request({ purpose: 'p', url: 'https://files.example/' }), /resolves to the internal address/, list.join());
  }
  const fine = door({ allow: OPEN, resolve: async () => ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'], fetch: async () => ok() });
  assert.equal((await fine.request({ purpose: 'p', url: 'https://files.example/' })).status, 200);
});

test('hostile resolved addresses: IPv6 forms that hide an IPv4 or are not routable are refused', async () => {
  const hostile = [
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.1.2.3', '::ffff:a9fe:a9fe', '[::1]', '::1', '::', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12:3456::1', 'ff02::1',
    '::127.0.0.1', '::7f00:1', '::10.0.0.1', '::a9fe:a9fe', '::ffff:0:7f00:1', '::ffff:0:10.0.0.1', '0:0:0:0:ffff:0:a00:1',
    '2002:7f00:1::', '2002:a00:1::1', '2002:a9fe:a9fe::', '2002:c0a8:101::5', '2002:5db8:d822::1', '2002:7f00:1::%eth0', '[2002:7f00:1::]', '2001:db8::1%eth0',
    '2001:0:0:0:0:0:0:1', '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff', '64:ff9b:1:ffff::1', 'fecf::1', 'feff:ffff::1', '::ffff:0:0:1', '::ffff:0:ffff:ffff', '0:0:0:0:0:0:ffff:ffff',
    '64:ff9b::7f00:1', '64:ff9b:1::1', 'fec0::1', '2001:db8::1', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '100.64.0.1', '192.0.0.8', '198.18.0.1', '224.0.0.1', '255.255.255.255', '0.0.0.0', '127.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1',
  ];
  for (const a of hostile) {
    const { egress, calls } = mk(() => new Response('x'), { resolve: async () => [a] });
    await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /resolves to the internal address/, a);
    assert.equal(calls.length, 0, a);
    assert.equal(egress.records[0]!.outcome, 'refused', a);
  }
  const publicOnes = ['93.184.216.34', '2606:2800:220:1::1', '::ffff:93.184.216.34', '::ffff:5db8:d822', '2001:4860:4860::8888', '1::', '0:1::', '0:0:1::', '0:0:0:1::', '0:0:0:0:1::', '0:0:0:0:0:1::', '::1:0:0', '::ffff:1:7f00:1', '0:0:0:0:ffff:1:7f00:1', '2003::1', '2001:1::1', '2001:db9::1', '2000::1', '64:ff9b:2::1', '64:ff9a:1::1', 'fe00::1', 'fe7f::1', '2001:4860::1%eth0', '172.15.0.1', '172.32.0.1', '100.63.255.255', '198.20.0.1', '11.0.0.1'];
  for (const a of publicOnes) {
    const { egress } = mk(() => new Response('x'), { resolve: async () => [a] });
    assert.equal((await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' })).status, 200, a);
  }
});

test('a resolver that answers with something that is not an address is refused, not trusted', async () => {
  for (const junk of ['', 'localhost', 'not-an-ip', '10.0.0', '1.2.3.4.5', '0x7f.1', '2130706433', '::g', '[]', '[::1', '::1]', '93.184.[216.34', '93.184.216.34]', '[93.184.216.34', 'x[::1]', '[[::1]]']) {
    const { egress, calls } = mk(() => new Response('x'), { resolve: async () => [junk] });
    await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /not an address/, JSON.stringify(junk));
    assert.equal(calls.length, 0);
  }
  const mixed = mk(() => new Response('x'), { resolve: async () => ['93.184.216.34', 'junk'] });
  await assert.rejects(mixed.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /not an address/);
});

test('"internal: true" opens one named host and never a wildcard', async () => {
  const e = door({
    allow: { 'sidecar.internal': { purposes: ['*'], internal: true }, '*.corp.example': { purposes: ['*'], internal: true }, 'localhost': { purposes: ['*'], internal: true } },
    resolve: async () => ['10.0.0.9'],
    fetch: async () => new Response('side'),
  });
  assert.equal((await e.request({ purpose: 'p', url: 'https://sidecar.internal/' })).text(), 'side');
  assert.equal((await e.request({ purpose: 'p', url: 'https://localhost/' })).text(), 'side');
  await assert.rejects(e.request({ purpose: 'p', url: 'https://db.corp.example/' }), /resolves to the internal address 10.0.0.9/);
  const named = door({ allow: { '*.corp.example': { purposes: ['*'], internal: true } }, fetch: async () => ok() });
  assert.equal((await named.request({ purpose: 'p', url: 'https://a.corp.example/' })).status, 200, 'a wildcard host that resolves public still works');
  const inner = door({ allow: { '*.corp.example': { purposes: ['*'], internal: true } }, resolve: async () => ['::127.0.0.1'], fetch: async () => ok() });
  await assert.rejects(inner.request({ purpose: 'p', url: 'https://a.corp.example/' }), /internal address/);
});

test('DNS rebinding: a name is looked up on every request and on every redirect hop, and a changed answer is refused', async () => {
  let answer = ['93.184.216.34'];
  const asked: string[] = [];
  const e = door({ allow: { 'api.weather.example': { purposes: ['*'] } }, resolve: async (h) => { asked.push(h); return answer; }, fetch: async () => ok() });
  assert.equal((await e.request({ purpose: 'p', url: 'https://api.weather.example/' })).status, 200);
  answer = ['127.0.0.1'];
  await assert.rejects(e.request({ purpose: 'p', url: 'https://api.weather.example/' }), /resolves to the internal address 127.0.0.1/);
  answer = ['93.184.216.34', '169.254.169.254'];
  await assert.rejects(e.request({ purpose: 'p', url: 'https://api.weather.example/' }), /169.254.169.254/);
  assert.deepEqual(asked, ['api.weather.example', 'api.weather.example', 'api.weather.example']);
  // a redirect hop to a second name that now points inside is refused before anything is sent to it
  const sent: string[] = [];
  const hop = door({
    allow: { 'a.example': { purposes: ['*'] }, 'b.example': { purposes: ['*'] } },
    resolve: async (h) => (h === 'b.example' ? ['10.0.0.7'] : ['93.184.216.34']),
    fetch: async (url) => { sent.push(url); return new Response(null, { status: 302, headers: { location: 'https://b.example/in' } }); },
  });
  await assert.rejects(hop.request({ purpose: 'p', url: 'https://a.example/' }), /b.example resolves to the internal address 10.0.0.7/);
  assert.deepEqual(sent, ['https://a.example/']);
  assert.equal(hop.records[0]!.outcome, 'refused');
  assert.equal(hop.records[0]!.host, 'b.example');
  assert.equal(hop.records[0]!.redirects, 1);
});

test('a redirect to an internal host, an IP literal, plain http or an unlisted host is refused before it is followed', async () => {
  for (const location of ['https://127.0.0.1/admin', 'https://[::1]/', 'https://localhost/', 'https://169.254.169.254/latest', 'http://files.example/', '//evil.example/x', 'https://files.example@evil.example/', 'https://2130706433/', 'ftp://files.example/']) {
    const sent: string[] = [];
    const e = door({ allow: { 'files.example': { purposes: ['*'] }, '127.0.0.1': { purposes: ['*'] }, 'localhost': { purposes: ['*'] } }, resolve: PUBLIC, fetch: async (u) => { sent.push(u); return new Response(null, { status: 302, headers: { location } }); } });
    const err = await e.request({ purpose: 'p', url: 'https://files.example/start' }).catch((x) => x);
    assert.ok(err instanceof EgressRefused, location);
    assert.deepEqual(sent, ['https://files.example/start'], `nothing was sent to ${location}`);
    assert.equal(e.records[0]!.outcome, 'refused', location);
  }
});

test('an Authorization header and other secrets go to the first host and to the same host again, never to another host or port', async () => {
  const seen: { url: string; h: Record<string, string> }[] = [];
  const e = door({
    allow: { 'a.example': { purposes: ['*'], ports: [8443] }, 'b.example': { purposes: ['*'] } },
    resolve: PUBLIC,
    maxRedirects: 5,
    fetch: async (url, init) => {
      seen.push({ url, h: init.headers as Record<string, string> });
      if (url === 'https://a.example/1') return new Response(null, { status: 302, headers: { location: '/2' } });
      if (url === 'https://a.example/2') return new Response(null, { status: 302, headers: { location: 'https://a.example:8443/3' } });
      if (url === 'https://a.example:8443/3') return new Response(null, { status: 302, headers: { location: 'https://b.example/4' } });
      if (url === 'https://b.example/4') return new Response(null, { status: 302, headers: { location: 'https://a.example/5' } });
      return new Response('end');
    },
  });
  const hdrs = { Authorization: 'x', 'X-Api-Key': 'x', Cookie: 'x', 'X-Signature': 'x', 'Proxy-Authorization': 'x', 'X-Token': 'x', 'X-Secret': 'x', 'X-Password': 'x', Accept: 'text/plain' };
  await e.request({ purpose: 'p', url: 'https://a.example/1', headers: hdrs });
  assert.deepEqual(seen.map((s) => s.url), ['https://a.example/1', 'https://a.example/2', 'https://a.example:8443/3', 'https://b.example/4', 'https://a.example/5']);
  assert.deepEqual(Object.keys(seen[0]!.h).sort(), Object.keys(hdrs).sort(), 'first hop carries everything');
  assert.deepEqual(Object.keys(seen[1]!.h).sort(), Object.keys(hdrs).sort(), 'same host and port keeps everything');
  assert.deepEqual(Object.keys(seen[2]!.h), ['Accept'], 'another port of the same host loses the secrets');
  assert.deepEqual(Object.keys(seen[3]!.h), ['Accept'], 'another host loses the secrets');
  assert.deepEqual(Object.keys(seen[4]!.h).sort(), Object.keys(hdrs).sort(), 'back on the original host, the caller\'s own headers are sent again');
});

test('only a real redirect (a redirect status with a Location) is followed', async () => {
  const withLocation = mk(() => new Response('body', { status: 200, headers: { location: 'https://evil.example/' } }));
  const a = await withLocation.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' });
  assert.equal(a.text(), 'body');
  assert.equal(withLocation.calls.length, 1);
  const noLocation = mk(() => new Response('moved', { status: 302 }));
  const b = await noLocation.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' });
  assert.equal(b.status, 302);
  assert.equal(b.text(), 'moved');
  assert.equal(noLocation.calls.length, 1);
  assert.equal(noLocation.egress.records[0]!.redirects, 0);
  for (const status of [300, 304, 305, 306, 309]) {
    const r = mk(() => new Response(null, { status, headers: { location: 'https://api.weather.example/next' } }));
    assert.equal((await r.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' })).status, status);
    assert.equal(r.calls.length, 1, String(status));
  }
});

test('exactly the allowed number of redirects is fine; one more is refused', async () => {
  let n = 0;
  const e = door({ allow, resolve: PUBLIC, maxRedirects: 2, fetch: async () => (n++ < 2 ? new Response(null, { status: 302, headers: { location: 'https://api.weather.example/n' } }) : new Response('end')) });
  const r = await e.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' });
  assert.equal(r.text(), 'end');
  assert.equal(e.records[0]!.redirects, 2);
  const zero = door({ allow, resolve: PUBLIC, maxRedirects: 0, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://api.weather.example/n' } }) });
  await assert.rejects(zero.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /more than 0 redirects/);
  const dflt = door({ allow, resolve: PUBLIC, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://api.weather.example/n' } }) });
  await assert.rejects(dflt.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /more than 3 redirects/);
});

test('redirect statuses keep or change the method and body the way HTTP says', async () => {
  const run = async (status: number, method: string) => {
    const seen: { m: unknown; b: unknown }[] = [];
    const e = door({
      allow: OPEN,
      resolve: PUBLIC,
      fetch: async (url, init) => {
        seen.push({ m: init.method, b: init.body });
        return url.endsWith('/a') ? new Response(null, { status, headers: { location: '/b' } }) : new Response('ok');
      },
    });
    await e.request({ purpose: 'p', url: 'https://files.example/a', method, body: 'data' });
    return seen;
  };
  const same = (m: string) => [{ m, b: 'data' }, { m, b: 'data' }];
  const toGet = (m: string) => [{ m, b: 'data' }, { m: 'GET', b: undefined }];
  assert.deepEqual(await run(301, 'POST'), toGet('POST'));
  assert.deepEqual(await run(302, 'POST'), toGet('POST'));
  assert.deepEqual(await run(303, 'POST'), toGet('POST'));
  assert.deepEqual(await run(303, 'PUT'), toGet('PUT'));
  assert.deepEqual(await run(303, 'DELETE'), toGet('DELETE'));
  assert.deepEqual(await run(307, 'POST'), same('POST'));
  assert.deepEqual(await run(308, 'POST'), same('POST'));
  assert.deepEqual(await run(307, 'PUT'), same('PUT'));
  assert.deepEqual(await run(301, 'PUT'), same('PUT'));
  assert.deepEqual(await run(302, 'PUT'), same('PUT'));
  assert.deepEqual(await run(302, 'PATCH'), same('PATCH'));
  assert.deepEqual(await run(308, 'DELETE'), same('DELETE'));
  const g = await run(302, 'GET');
  assert.deepEqual(g.map((x) => x.m), ['GET', 'GET']);
  assert.deepEqual(g.map((x) => x.b), [undefined, undefined]);
});

test('a body is sent only with methods that carry one', async () => {
  const { egress, calls } = mk(() => new Response('ok'));
  for (const m of ['GET', 'HEAD']) await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', method: m, body: 'nope' });
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', method: m, body: 'yes' });
  await egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', method: 'POST' });
  const bodies = calls.map((c) => c.init.body);
  assert.deepEqual(bodies.slice(0, 2), [undefined, undefined]);
  assert.deepEqual(bodies.slice(2, 6), ['yes', 'yes', 'yes', 'yes']);
  assert.equal(Object.hasOwn(calls[6]!.init, 'body'), false, 'no body key at all when there is none');
  assert.equal(Object.hasOwn(calls[0]!.init, 'body'), false);
  assert.equal(calls[0]!.init.redirect, 'manual');
});

test('an invalid address is recorded as a refused call with its whole record', async () => {
  const { egress } = mk(() => new Response('x'));
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: '::not a url::', method: 'post' }), (e) => e instanceof EgressRefused && e.reason === 'not a valid address');
  assert.deepEqual(egress.records, [{ at: 1005, purpose: 'weather.forecast', method: 'POST', host: '', path: '', query: [], outcome: 'refused', ms: 0, reason: 'not a valid address', redirects: 0 }]);
});

test('records carry the elapsed time for sent, refused and failed calls', async () => {
  const sent = mk(() => new Response('abc'));
  await sent.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/p?a=1&a=2&b=3' });
  assert.deepEqual(sent.egress.records[0], { at: 1005, purpose: 'weather.forecast', method: 'GET', host: 'api.weather.example', path: '/p', query: ['a', 'b'], outcome: 'sent', status: 200, bytes: 3, ms: 5, redirects: 0 });
  const refused = mk(() => new Response('x'));
  await assert.rejects(refused.egress.request({ purpose: 'weather.forecast', url: 'https://nope.example/' }));
  assert.equal(refused.egress.records[0]!.ms, 5);
  assert.equal(refused.egress.records[0]!.at, 1005);
  const failed = mk(() => { throw new Error('boom'); });
  await assert.rejects(failed.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /egress failed: boom/);
  assert.equal(failed.egress.records[0]!.ms, 5);
  assert.equal(failed.egress.records[0]!.reason, 'boom');
});

test('the deadline timer is cleared once a call finishes, whatever the outcome', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const before = timers();
  const good = mk(() => new Response('ok'));
  await good.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', timeoutMs: 600_000 });
  assert.equal(timers(), before, 'after a normal call');
  const redirecting = door({ allow, resolve: PUBLIC, maxRedirects: 1, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://api.weather.example/again' } }) });
  await assert.rejects(redirecting.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', timeoutMs: 600_000 }));
  assert.equal(timers(), before, 'after redirects that end in a refusal');
  const bad = mk(() => { throw new Error('x'); });
  await assert.rejects(bad.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', timeoutMs: 600_000 }));
  assert.equal(timers(), before, 'after a failure');
});

test('a TimeoutError from the transport is reported as a missed deadline too', async () => {
  const { egress } = mk(() => { throw new DOMException('too slow', 'TimeoutError'); });
  await assert.rejects(egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/', timeoutMs: 77 }), /no answer within 77 ms/);
  assert.equal(egress.records[0]!.reason, 'no answer within 77 ms');
  const dflt = mk(() => { throw new DOMException('too slow', 'TimeoutError'); });
  await assert.rejects(dflt.egress.request({ purpose: 'weather.forecast', url: 'https://api.weather.example/' }), /no answer within 10000 ms/);
});

test('realEgress sends with the given fetch and checks names with the given resolver; its defaults are fetch and the system resolver', async () => {
  const sent: string[] = [];
  const custom = realEgress({ 'a.example': { purposes: ['*'] } }, { fetch: async (u) => { sent.push(u); return ok(); }, resolve: async () => ['93.184.216.34'] });
  assert.equal((await custom.request({ purpose: 'p', url: 'https://a.example/x' })).status, 200);
  assert.deepEqual(sent, ['https://a.example/x']);
  const inside = realEgress({ 'a.example': { purposes: ['*'] } }, { fetch: async () => ok(), resolve: async () => ['10.9.8.7'] });
  await assert.rejects(inside.request({ purpose: 'p', url: 'https://a.example/' }), /10.9.8.7/);

  // defaults: the global fetch and node:dns/promises lookup({all:true}), swapped for fakes for the length of this test
  const realFetch = globalThis.fetch;
  const realLookup = dnsPromises.lookup;
  const lookups: { host: string; opts: unknown }[] = [];
  let addresses = [{ address: '93.184.216.34', family: 4 }];
  const viaGlobal: { url: string; method: unknown }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { viaGlobal.push({ url: String(url), method: init.method }); return new Response('global'); }) as typeof fetch;
  (dnsPromises as { lookup: unknown }).lookup = async (host: string, opts: unknown) => { lookups.push({ host, opts }); return addresses; };
  syncBuiltinESMExports();
  try {
    const dflt = realEgress({ 'a.example': { purposes: ['*'] } });
    assert.equal((await dflt.request({ purpose: 'p', url: 'https://a.example/y', method: 'PUT', body: 'z' })).text(), 'global');
    assert.deepEqual(viaGlobal, [{ url: 'https://a.example/y', method: 'PUT' }]);
    assert.deepEqual(lookups, [{ host: 'a.example', opts: { all: true } }]);
    addresses = [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.1', family: 4 }];
    await assert.rejects(dflt.request({ purpose: 'p', url: 'https://a.example/y' }), /resolves to the internal address 192.168.1.1/);
    assert.equal(viaGlobal.length, 1, 'the refused call never reached fetch');
  } finally {
    globalThis.fetch = realFetch;
    (dnsPromises as { lookup: unknown }).lookup = realLookup;
    syncBuiltinESMExports();
  }
});

test('routed egress: an unknown service is a plain failure naming the host, and its resolver says public', async () => {
  const e = routedEgress({ 'known.example': { purposes: ['*'] }, 'unknown.example': { purposes: ['*'] } }, { 'known.example': async () => new Response('hi') });
  assert.equal((await e.request({ purpose: 'p', url: 'https://known.example/' })).text(), 'hi');
  await assert.rejects(e.request({ purpose: 'p', url: 'https://unknown.example/' }), (err: Error) => err.message === 'egress failed: no in-process service for unknown.example');
  assert.equal(e.records[1]!.outcome, 'failed');
  const inside = routedEgress({ 'known.example': { purposes: ['*'] } }, { 'known.example': async () => new Response('hi') }, { resolve: async () => ['10.0.0.1'] });
  await assert.rejects(inside.request({ purpose: 'p', url: 'https://known.example/' }), /internal address/);
});

test('the twin keeps each call in full, answers per URL or per host, and defaults to an empty 200', async () => {
  const twin = new EgressTwin({ 'a.example': { purposes: ['*'] }, 'b.example': { purposes: ['*'] }, 'c.example': { purposes: ['*'] } });
  twin.reply('post', 'https://a.example/x', 201, 'made', { 'x-h': '1' }).reply('*', 'b.example', 503, 'down').reply('GET', 'https://c.example/e', 200);
  const a = await twin.egress.request({ purpose: 'p', url: 'https://a.example/x', method: 'POST', body: 'payload', headers: { 'X-One': '1' } });
  assert.equal(a.status, 201);
  assert.equal(a.text(), 'made');
  assert.equal(a.headers['x-h'], '1');
  const b = await twin.egress.request({ purpose: 'p', url: 'https://b.example/anything?q=1' });
  assert.equal(b.status, 503);
  assert.equal(b.text(), 'down');
  const miss = await twin.egress.request({ purpose: 'p', url: 'https://a.example/other' });
  assert.equal(miss.status, 200);
  assert.equal(miss.text(), '');
  assert.equal(miss.headers['x-h'], undefined, 'another reply\'s headers are not borrowed');
  const bare = await twin.egress.request({ purpose: 'p', url: 'https://c.example/e' });
  assert.equal(bare.text(), '', 'a reply with no body is empty');
  assert.equal(bare.status, 200);
  assert.deepEqual(twin.calls[0], { purpose: '', method: 'POST', url: 'https://a.example/x', headers: { 'X-One': '1' }, body: 'payload' });
  assert.deepEqual(twin.calls[2], { purpose: '', method: 'GET', url: 'https://a.example/other', headers: {}, body: '' });
  assert.equal(twin.calls.length, 4);
});

test('the twin cannot be used to reach an address the door refuses', async () => {
  const twin = new EgressTwin({ 'a.example': { purposes: ['*'] } }, { resolve: async () => ['127.0.0.1'] });
  await assert.rejects(twin.egress.request({ purpose: 'p', url: 'https://a.example/' }), /internal address/);
  assert.equal(twin.calls.length, 0);
});
