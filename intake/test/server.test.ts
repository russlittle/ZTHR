import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { resolve } from 'node:path';
import type { IntakeDef } from '../../intent/blocks/factory-intake/index.ts';
import { memoryObjects } from '../../intent/blocks/objects/index.ts';
import { handler } from '../src/server.ts';

const def = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../intent/factory/walks/cpl/intake/form.json'), 'utf8')) as IntakeDef;
const files = memoryObjects();
const replies = memoryObjects();
const ORIGIN = 'https://zthr.ai';
let server: Server;
let base = '';

before(async () => {
  server = createServer(handler({ forms: new Map([[def.id, { def, files, replies }]]), origins: [ORIGIN], formBytes: 10_000, rate: { burst: 40, perSecond: 1 }, now: () => Date.parse('2026-12-01T10:00:00Z') }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const up = (item: string, name: string, bytes: Uint8Array | string, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/cpl/files?item=${item}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { origin: ORIGIN, ...headers }, body: typeof bytes === 'string' ? bytes : Buffer.from(bytes) });

test('it answers its health check, and nothing else without a form', async () => {
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/v1/cpl/replies`, { headers: { origin: ORIGIN } })).status, 404, 'nothing kept is ever served');
  assert.equal((await fetch(`${base}/v1/nope/submit`, { method: 'POST', headers: { origin: ORIGIN }, body: '{}' })).status, 404);
});

test('only the allowed page may send, and its preflight is answered', async () => {
  const pre = await fetch(`${base}/v1/cpl/files`, { method: 'OPTIONS', headers: { origin: ORIGIN } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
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
