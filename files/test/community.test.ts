import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { memoryObjects } from '../../intent/blocks/objects/index.ts';
import { Files } from '../src/app.ts';
import { serve } from '../src/server.ts';
import { State, memoryPersist } from '../src/state.ts';

async function startTestServer(o: { corsOrigins?: string[]; zipDownloads?: boolean; maxZipBytes?: number } = {}) {
  const persist = memoryPersist();
  const state = await State.open(persist);
  const files = new Files(state, memoryObjects(), {
    ...(o.zipDownloads !== undefined ? { zipDownloads: o.zipDownloads } : {}),
    ...(o.maxZipBytes !== undefined ? { maxZipBytes: o.maxZipBytes } : {}),
  });
  await files.addPerson('ana', 'a very strong password', { admin: true });
  await state.flush();
  const server = await serve(files, 0, { ...(o.corsOrigins ? { corsOrigins: o.corsOrigins } : {}) });
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  const auth = `Basic ${Buffer.from('ana:a very strong password').toString('base64')}`;
  return { files, state, server, origin, auth };
}

test('CORS for cross-origin WebDAV (#3131): allows configured origin and blocks unknown origin', async () => {
  const { server, origin, auth } = await startTestServer({ corsOrigins: ['https://app.obsidian.md'] });
  try {
    const pre = await fetch(`${origin}/remote.php/dav/files/ana/`, {
      method: 'OPTIONS',
      headers: { origin: 'https://app.obsidian.md', 'access-control-request-method': 'PROPFIND' },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://app.obsidian.md');
    assert.equal(pre.headers.get('access-control-allow-credentials'), 'true');

    const bad = await fetch(`${origin}/remote.php/dav/files/ana/`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'PROPFIND' },
    });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);

    const prop = await fetch(`${origin}/remote.php/dav/files/ana/`, {
      method: 'PROPFIND',
      headers: { authorization: auth, origin: 'https://app.obsidian.md', depth: '0' },
    });
    assert.equal(prop.status, 207);
    assert.equal(prop.headers.get('access-control-allow-origin'), 'https://app.obsidian.md');
  } finally {
    server.close();
  }
});

test('checksums (#11138), uploadedAt (#22278), tags (#1291/#206), and change-feed cursor (#417)', async () => {
  const { server, origin, auth } = await startTestServer();
  try {
    const body = 'hello nextcloud community';
    const sha256 = createHash('sha256').update(body).digest('hex');
    const put = await fetch(`${origin}/remote.php/dav/files/ana/notes.txt`, {
      method: 'PUT',
      headers: { authorization: auth, 'oc-checksum': `SHA256:${sha256}` },
      body,
    });
    assert.equal(put.status, 201);

    const get = await fetch(`${origin}/remote.php/dav/files/ana/notes.txt`, { headers: { authorization: auth } });
    assert.equal(get.status, 200);
    assert.equal(get.headers.get('oc-checksum'), `SHA256:${sha256}`);

    const patch = await fetch(`${origin}/remote.php/dav/files/ana/notes.txt`, {
      method: 'PROPPATCH',
      headers: { authorization: auth, 'content-type': 'application/xml' },
      body: `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:set><d:prop><oc:tags>finance, tax</oc:tags></d:prop></d:set></d:propertyupdate>`,
    });
    assert.equal(patch.status, 207);

    const prop = await fetch(`${origin}/remote.php/dav/files/ana/notes.txt`, {
      method: 'PROPFIND',
      headers: { authorization: auth, depth: '0', 'content-type': 'application/xml' },
      body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:prop><oc:tags/><nc:upload_time/></d:prop></d:propfind>`,
    });
    const xml = await prop.text();
    assert.match(xml, /<oc:tag>finance<\/oc:tag>/);
    assert.match(xml, /<oc:tag>tax<\/oc:tag>/);
    assert.doesNotMatch(xml, /<nc:upload_time>0<\/nc:upload_time>/);

    const ocsTags = await fetch(`${origin}/ocs/v2.php/apps/files/api/v1/tags?tag=tax&format=json`, {
      headers: { authorization: auth, 'ocs-apirequest': 'true' },
    });
    const tagsData = (await ocsTags.json()) as { ocs: { data: { tags: { path: string }[] } } };
    assert.equal(tagsData.ocs.data.tags[0]?.path, '/notes.txt');

    const ch = await fetch(`${origin}/ocs/v2.php/apps/files/api/v1/changes?since=0&format=json`, {
      headers: { authorization: auth, 'ocs-apirequest': 'true' },
    });
    const chData = (await ch.json()) as { ocs: { data: { seq: number; changes: { path: string }[] } } };
    assert.ok(chData.ocs.data.seq >= 2);
    assert.ok(chData.ocs.data.changes.some((c) => c.path === '/notes.txt'));
  } finally {
    server.close();
  }
});

test('folder ZIP download (#33730): streams valid ZIP and enforces admin toggle and size cap', async () => {
  const { files, server, origin } = await startTestServer();
  try {
    await files.mkdir('ana', '/docs');
    const b1 = await files.objects.put((async function* () { yield Buffer.from('alpha'); })());
    await files.commitFile('ana', '/docs/a.txt', b1);

    const login = await fetch(`${origin}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'user=ana&password=a+very+strong+password',
      redirect: 'manual',
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(cookie.includes('__Host-files_session='));

    const zipRes = await fetch(`${origin}/apps/files/zip?dir=/docs`, { headers: { cookie } });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const buf = new Uint8Array(await zipRes.arrayBuffer());
    assert.equal(buf[0], 0x50); // 'P'
    assert.equal(buf[1], 0x4b); // 'K'
    assert.ok(Buffer.from(buf).includes('a.txt'));
    assert.ok(Buffer.from(buf).includes('alpha'));
  } finally {
    server.close();
  }

  const capped = await startTestServer({ maxZipBytes: 2 });
  try {
    await capped.files.mkdir('ana', '/docs');
    const b1 = await capped.files.objects.put((async function* () { yield Buffer.from('toolarge'); })());
    await capped.files.commitFile('ana', '/docs/a.txt', b1);
    const login = await fetch(`${capped.origin}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'user=ana&password=a+very+strong+password',
      redirect: 'manual',
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const tooBig = await fetch(`${capped.origin}/apps/files/zip?dir=/docs`, { headers: { cookie } });
    assert.equal(tooBig.status, 413);
  } finally {
    capped.server.close();
  }

  const disabled = await startTestServer({ zipDownloads: false });
  try {
    const login = await fetch(`${disabled.origin}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'user=ana&password=a+very+strong+password',
      redirect: 'manual',
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const off = await fetch(`${disabled.origin}/apps/files/zip?dir=/`, { headers: { cookie } });
    assert.equal(off.status, 403);
  } finally {
    disabled.server.close();
  }
});
