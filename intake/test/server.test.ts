import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { resolve } from 'node:path';
import type { IntakeDef } from '../../intent/blocks/factory-intake/index.ts';
import { memoryObjects } from '../../intent/blocks/objects/index.ts';
import { Drain } from '../../intent/blocks/health/index.ts';
import { Logger } from '../../intent/blocks/observe/index.ts';
import { handler } from '../src/server.ts';
import { NotInvited, NotSignedIn, type Gate } from '../src/invite.ts';

const def = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../intent/factory/walks/cpl/intake/form.json'), 'utf8')) as IntakeDef;
const files = memoryObjects();
const replies = memoryObjects();
const ORIGIN = 'https://zthr.ai';
let server: Server;
let base = '';

before(async () => {
  server = createServer(handler({ forms: new Map([[def.id, { def, files, replies }]]), origins: [ORIGIN], formBytes: 10_000, rate: { burst: 40, perSecond: 1 }, revision: 'test-rev', now: () => Date.parse('2026-12-01T10:00:00Z') }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const up = (item: string, name: string, bytes: Uint8Array | string, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/cpl/files?item=${item}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { origin: ORIGIN, ...headers }, body: typeof bytes === 'string' ? bytes : Buffer.from(bytes) });

test('it answers its health check, and nothing else without a form', async () => {
  const h = await fetch(`${base}/health`);
  assert.equal(h.status, 200);
  const body = (await h.json()) as { status: string; checks: { name: string; ok: boolean }[]; revision: string };
  assert.equal(body.status, 'ok', 'ready: every store it keeps things in answers');
  assert.deepEqual(body.checks.map((c) => [c.name, c.ok]), [['cpl files', true], ['cpl replies', true]]);
  assert.equal(body.revision, 'test-rev', 'it says which revision is serving');
  assert.equal((await fetch(`${base}/healthz`)).status, 404, 'not at /healthz, a path Cloud Run keeps for itself and never passes on');
  assert.equal((await fetch(`${base}/v1/cpl/replies`, { headers: { origin: ORIGIN } })).status, 404, 'nothing kept is ever served');
  assert.equal((await fetch(`${base}/v1/nope/submit`, { method: 'POST', headers: { origin: ORIGIN }, body: '{}' })).status, 404);
});

test('only the allowed page may send, and its preflight is answered', async () => {
  const pre = await fetch(`${base}/v1/cpl/files`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type, x-confirm-no-student-details' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(String(pre.headers.get('access-control-allow-methods')), /\bPOST\b/);
  assert.equal(pre.headers.get('access-control-allow-headers'), 'content-type, x-confirm-no-student-details');
  assert.equal(pre.headers.get('access-control-max-age'), '600');
  assert.match(String(pre.headers.get('vary')), /\bOrigin\b/);
  const preflight = (headers: Record<string, string>) => fetch(`${base}/v1/cpl/files`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', ...headers } });
  assert.equal((await preflight({ 'access-control-request-method': 'PUT' })).status, 403, 'only the methods it takes');
  assert.equal((await preflight({ 'access-control-request-headers': 'authorization' })).status, 403, 'only the headers the page sends');
  const bare = await fetch(`${base}/v1/cpl/files`, { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assert.equal(bare.headers.get('access-control-allow-methods'), null, 'an OPTIONS without Access-Control-Request-Method is not a preflight and is not answered as one');
  assert.equal(bare.status, 403, 'and it is refused, as cors-cookies decides');
  assert.equal((await up('syllabi', 'a.txt', 'hello', { origin: 'https://ZTHR.ai' })).status, 201, 'the origin is compared as a browser writes it');
  assert.equal((await up('syllabi', 'a.txt', 'hello', { origin: 'https://zthr.ai.evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/v1/cpl/files?item=syllabi&name=a.txt`, { method: 'POST', body: 'hello' })).status, 403, 'a request with no origin is no page of ours');
  assert.equal((await fetch(`${base}/v1/cpl/files`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await up('syllabi', 'a.txt', 'hello', { origin: 'https://evil.example' })).status, 403);
});

test('a clean text file is kept and described; its key is what a reply lists', async () => {
  const r = await up('syllabi', 'BUSN 3010.txt', 'Business Ethics. Outcomes: analyse frameworks.');
  assert.equal(r.status, 201);
  const j = (await r.json()) as Record<string, unknown>;
  assert.equal(j['item'], 'syllabi');
  assert.equal(j['checked'], true);
  assert.equal(j['signs'], undefined);
  assert.match(String(j['key']), /^[0-9a-f-]{36}$/);
  assert.match(String(j['sha256']), /^[0-9a-f]{64}$/);
});

test('a file that seems to hold student details is not kept unless the sender confirms it holds none', async () => {
  const before = files.count();
  const r = await up('samples', 'essay.txt', 'Student name: Ana Lopez\nStudent ID: A00123456');
  assert.equal(r.status, 422);
  assert.deepEqual(((await r.json()) as { signs: unknown }).signs, { 'student id': 1, 'student name': 1 });
  assert.equal(files.count(), before, 'nothing was kept');
  const ok = await up('samples', 'essay.txt', 'Student name: Sample Person\nStudent ID: A00000000', { 'x-confirm-no-student-details': 'yes' });
  assert.equal(ok.status, 201);
  assert.equal(((await ok.json()) as { confirmed: boolean }).confirmed, true);
});

test('programs, disguised files, wrong kinds, bad names and files over the limit are refused', async () => {
  assert.equal((await up('syllabi', 'syllabus.pdf', Uint8Array.from([0x4d, 0x5a, 0x90, 0]))).status, 415);
  assert.equal((await up('syllabi', 'syllabus.pdf', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).status, 415);
  assert.equal((await up('syllabi', 'run.exe', 'x')).status, 415);
  assert.equal((await up('syllabi', 'CON.txt', 'x')).status, 400);
  assert.equal((await up('levels', 'a.txt', 'x')).status, 400, 'not a request for files');
  assert.equal((await up('syllabi', 'big.txt', 'x'.repeat(10_001))).status, 507, 'the form total is held');
});

test('a reply from the untouched page is kept, and files it lists must have been received', async () => {
  const key = ((await (await up('banner-fields', 'fields.csv', 'field,meaning\nSHRTRCE,credit')).json()) as { key: string; size: number; sha256: string }) as { key: string; size: number; sha256: string };
  const sub = { form: 'cpl', version: def.version, from: { name: 'Cheryl', email: 'cheryl@example.edu' }, replies: { 'notes-size': { state: 'ask', name: 'Pat', email: 'pat@example.edu' } }, files: [{ key: key.key, item: 'banner-fields', name: 'fields.csv', size: key.size, sha256: key.sha256, type: 'text/plain' }] };
  const before = replies.count();
  const r = await fetch(`${base}/v1/cpl/submit`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(sub) });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { ok: true, receivedAt: '2026-12-01T10:00:00.000Z', asked: ['Pat'] });
  assert.equal(replies.count(), before + 1);
  const lost = await fetch(`${base}/v1/cpl/submit`, { method: 'POST', headers: { origin: ORIGIN }, body: JSON.stringify({ ...sub, files: [{ ...sub.files[0], key: '00000000-0000-4000-8000-000000000000' }] }) });
  assert.equal(lost.status, 422);
  const bad = await fetch(`${base}/v1/cpl/submit`, { method: 'POST', headers: { origin: ORIGIN }, body: JSON.stringify({ ...sub, from: { name: '', email: 'x' } }) });
  assert.equal(bad.status, 422);
  assert.equal(((await bad.json()) as { problems: unknown[] }).problems.length, 2);
  assert.equal((await fetch(`${base}/v1/cpl/submit`, { method: 'POST', headers: { origin: ORIGIN }, body: 'not json' })).status, 400);
  assert.equal((await fetch(`${base}/v1/cpl/submit`, { method: 'POST', headers: { origin: ORIGIN }, body: 'null' })).status, 400);
});

test('every answer carries the security headers for an API, and is never cached', async () => {
  for (const r of [await fetch(`${base}/health`), await up('syllabi', 'run.exe', 'x'), await fetch(`${base}/nowhere`), await fetch(`${base}/v1/cpl/files`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } })]) {
    assert.equal(r.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'", r.url);
    assert.match(String(r.headers.get('strict-transport-security')), /^max-age=\d+; includeSubDomains$/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(String(r.headers.get('permissions-policy')), /camera=\(\)/);
    assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin', 'the page on zthr.ai reads the answer');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
});

test('an unexpected failure is logged once, redacted and with the request\'s trace, and the sender sees no detail', async () => {
  const lines: Record<string, unknown>[] = [];
  const broken = { ...files, put: async () => { throw new Error('the bucket refused: token=abc123 Bearer eyJhbGciOiJIUzI1NiJ9.eyJ4IjoxfQ.c2ln'); } };
  const s = createServer(handler({ forms: new Map([[def.id, { def, files: broken, replies }]]), origins: [ORIGIN], log: new Logger({ write: (l) => lines.push(JSON.parse(l)) }) }));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  try {
    const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const trace = '4bf92f3577b34da6a3ce929d0e0e4736';
    const r = await fetch(`${at}/v1/cpl/files?item=syllabi&name=a.txt`, { method: 'POST', headers: { origin: ORIGIN, traceparent: `00-${trace}-00f067aa0ba902b7-01` }, body: 'hello' });
    assert.equal(r.status, 500);
    assert.deepEqual(await r.json(), { error: 'something went wrong on our side; please try again' });
    assert.equal(lines.length, 1);
    const line = lines[0]!;
    assert.equal(line['severity'], 'ERROR');
    assert.equal(line['logging.googleapis.com/trace'], trace, 'the line names the request it came from');
    assert.doesNotMatch(JSON.stringify(line), /eyJhbGciOiJIUzI1NiJ9/, 'a token in the error is not written');
    assert.match(JSON.stringify(line), /the bucket refused/);
    assert.equal((await fetch(`${at}/health`)).status, 200);
    assert.equal(lines.length, 1, 'answers that went as planned are not logged as errors');
  } finally {
    s.close();
  }
});

const serve = async (o: Partial<Parameters<typeof handler>[0]>, run: (at: string) => Promise<void>) => {
  const s = createServer(handler({ forms: new Map([[def.id, { def, files, replies }]]), origins: [ORIGIN], ...o }));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  try {
    await run(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
  } finally {
    s.close();
  }
};

test('health is readiness: a store that does not answer makes it 503, naming the store', async () => {
  const down = { ...replies, size: async () => { throw new Error('bucket unreachable'); } };
  await serve({ forms: new Map([[def.id, { def, files, replies: down }]]), log: new Logger({ write: () => undefined }) }, async (at) => {
    const r = await fetch(`${at}/health`);
    assert.equal(r.status, 503);
    const body = (await r.json()) as { status: string; checks: { name: string; ok: boolean; error?: string }[] };
    assert.equal(body.status, 'down');
    assert.deepEqual(body.checks.map((c) => [c.name, c.ok, c.error]), [['cpl files', true, undefined], ['cpl replies', false, undefined]], 'which store, not the store\'s own words');
  });
});

test('health tells the public which store is down, never why; the reason goes to the log', async () => {
  const lines: Record<string, unknown>[] = [];
  const down = { ...replies, size: async () => { throw new Error('bucket unreachable: gs://private-bucket-name token=abc'); } };
  await serve({ forms: new Map([[def.id, { def, files, replies: down }]]), log: new Logger({ write: (l) => lines.push(JSON.parse(l)) }) }, async (at) => {
    const r = await fetch(`${at}/health`);
    assert.equal(r.status, 503);
    const text = await r.text();
    assert.doesNotMatch(text, /bucket unreachable|private-bucket-name/, 'the store\'s own words are not served');
    assert.deepEqual((JSON.parse(text) as { checks: Record<string, unknown>[] }).checks.map((c) => Object.keys(c).sort()), [['ms', 'name', 'ok'], ['ms', 'name', 'ok']]);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!['severity'], 'WARNING');
    assert.match(JSON.stringify(lines[0]), /cpl replies/);
    assert.match(JSON.stringify(lines[0]), /bucket unreachable/);
  });
  await serve({ log: new Logger({ write: (l) => lines.push(JSON.parse(l)) }) }, async (at) => {
    assert.equal((await fetch(`${at}/health`)).status, 200);
    assert.equal(lines.length, 1, 'a ready answer is not logged');
  });
});

test('health is limited like any other request from an address', async () => {
  await serve({ rate: { burst: 2, perSecond: 0.001 }, now: () => 0 }, async (at) => {
    assert.equal((await fetch(`${at}/health`)).status, 200);
    assert.equal((await fetch(`${at}/health`)).status, 200);
    const third = await fetch(`${at}/health`);
    assert.equal(third.status, 429);
    assert.ok(third.headers.get('retry-after'));
  });
});

test('once shutting down it takes no new work, health included, and says when to come back', async () => {
  const drain = new Drain();
  await serve({ drain }, async (at) => {
    assert.equal((await fetch(`${at}/health`)).status, 200);
    await drain.stop(0);
    const h = await fetch(`${at}/health`);
    assert.equal(h.status, 503);
    assert.equal(h.headers.get('retry-after'), '5');
    assert.deepEqual(await h.json(), { error: 'the service is shutting down; try again in a moment' });
    const p = await fetch(`${at}/v1/cpl/files?item=syllabi&name=a.txt`, { method: 'POST', headers: { origin: ORIGIN }, body: 'hello' });
    assert.equal(p.status, 503);
    assert.equal(p.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'", 'with the same headers as any answer');
  });
});

test('the SHA-256 it answers is the one the store computed as the bytes went in', async () => {
  const asked: unknown[] = [];
  const hashed = { ...files, put: async (bytes: Uint8Array, o?: { algos?: readonly string[]; maxBytes?: number }) => { asked.push(o); const w = await files.put(bytes, o as never); return { ...w, checksums: ['SHA256:' + 'ab'.repeat(32)] }; } };
  await serve({ forms: new Map([[def.id, { def, files: hashed, replies }]]) }, async (at) => {
    const r = await fetch(`${at}/v1/cpl/files?item=syllabi&name=a.txt`, { method: 'POST', headers: { origin: ORIGIN }, body: 'hello' });
    assert.equal(r.status, 201);
    assert.equal(((await r.json()) as { sha256: string }).sha256, 'ab'.repeat(32));
    assert.deepEqual(asked, [{ algos: ['SHA256'], maxBytes: def.limits.fileBytes }]);
  });
});

test('the per-form byte cap holds when uploads arrive at once: each is reserved before it is kept', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const mem = memoryObjects();
  const slow = { ...mem, put: async (b: Uint8Array, o?: { algos?: readonly string[]; maxBytes?: number }) => { await gate; return mem.put(b, o as never); } };
  await serve({ forms: new Map([[def.id, { def, files: slow, replies }]]), formBytes: 1000 }, async (at) => {
    const send = () => fetch(`${at}/v1/cpl/files?item=syllabi&name=a.txt`, { method: 'POST', headers: { origin: ORIGIN }, body: 'a'.repeat(600) });
    const all = [send(), send(), send()];
    await new Promise((r) => setTimeout(r, 200));
    release();
    const st = (await Promise.all(all)).map((r) => r.status).sort();
    assert.deepEqual(st, [201, 507, 507], 'three 600-byte uploads against 1000 bytes: one is kept');
  });
});

test('a reservation is given back when the store fails to keep the file', async () => {
  let fail = true;
  const mem = memoryObjects();
  const flaky = { ...mem, put: async (b: Uint8Array, o?: { algos?: readonly string[]; maxBytes?: number }) => { if (fail) throw new Error('bucket hiccup'); return mem.put(b, o as never); } };
  await serve({ forms: new Map([[def.id, { def, files: flaky, replies }]]), formBytes: 1000, log: new Logger({ write: () => undefined }) }, async (at) => {
    const send = () => fetch(`${at}/v1/cpl/files?item=syllabi&name=a.txt`, { method: 'POST', headers: { origin: ORIGIN }, body: 'a'.repeat(600) });
    assert.equal((await send()).status, 500);
    fail = false;
    assert.equal((await send()).status, 201, 'the failed upload holds no room');
    assert.equal((await send()).status, 507);
  });
});

test('behind a proxy, an X-Forwarded-For entry that is not an address is not believed: the connection is', async () => {
  await serve({ rate: { burst: 2, perSecond: 0.001 }, now: () => 0 }, async (at) => {
    const st: number[] = [];
    for (let i = 0; i < 3; i++) st.push((await fetch(`${at}/health`, { headers: { 'x-forwarded-for': `made-up-${i}` } })).status);
    assert.deepEqual(st, [200, 200, 429]);
  });
});

test('the model reader opens only to invited people: an Origin header is not a key', async () => {
  const spent: string[] = [];
  const gate: Gate = {
    check: async (auth, area) => {
      if (auth !== 'Bearer invited' && auth !== 'Bearer cpl-only') throw new NotSignedIn('sign in to use the model reader');
      if (auth === 'Bearer cpl-only' || area !== 'intent') throw new NotInvited('not invited to intent');
      return 'invited@example.com';
    },
  };
  const readFn = async (_f: string, prompt: string) => {
    spent.push(prompt);
    return { model: 'deepseek-ai/deepseek-v4.1-flash-maas', text: `{"family":"deepseek","promptLen":${prompt.length}}` };
  };
  const read = (at: string, headers: Record<string, string>, body: unknown = { family: 'deepseek', prompt: 'hello world' }) =>
    fetch(`${at}/v1/read`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const log = new Logger({ write: () => undefined });

  await serve({ readFn, log }, async (at) => {
    const r = await read(at, { origin: ORIGIN, authorization: 'Bearer invited' });
    assert.equal(r.status, 503, 'without a door the reader is closed, never open');
  });

  await serve({ readFn, gate, log, readRate: { burst: 2, perSecond: 0.001 }, now: () => 0 }, async (at) => {
    const forged = await read(at, { origin: ORIGIN });
    assert.equal(forged.status, 401, 'a script that writes our Origin, with no sign-in, gets nothing');
    assert.match(String(forged.headers.get('www-authenticate')), /^Bearer/);
    assert.equal((await read(at, { origin: ORIGIN, authorization: 'Bearer someone-else' })).status, 401, 'a sign-in the door cannot check');
    const notHere = await read(at, { origin: ORIGIN, authorization: 'Bearer cpl-only' });
    assert.equal(notHere.status, 403, 'invited, but not to the studio');
    assert.match(((await notHere.json()) as { error: string }).error, /invitation/);
    assert.equal((await read(at, { origin: 'https://evil.example', authorization: 'Bearer invited' })).status, 403, 'another page is still refused first');
    assert.equal(spent.length, 0, 'not one reading spent on anyone who is not invited');

    const pre = await fetch(`${at}/v1/read`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' } });
    assert.equal(pre.status, 204, 'the studio may send its sign-in to the reader');

    const other = await read(at, { origin: ORIGIN, authorization: 'Bearer invited' }, { family: 'gpt', prompt: 'hello' });
    assert.equal(other.status, 403);
    assert.match(((await other.json()) as { error: string }).error, /production keys/i);

    const ok = await read(at, { origin: ORIGIN, authorization: 'Bearer invited' });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { family: string; model: string; text: string };
    assert.equal(body.family, 'deepseek');
    assert.equal(body.model, 'deepseek-ai/deepseek-v4.1-flash-maas');
    assert.match(body.text, /"promptLen":11/);
    assert.equal((await read(at, { origin: ORIGIN, authorization: 'Bearer invited' })).status, 429, 'each person has a reading allowance, whatever address they come from');
  });
});
