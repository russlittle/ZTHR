import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SETTINGS, settings } from '../src/settings.ts';

const gcs = { INTAKE_STORE: 'gcs', INTAKE_BUCKET: 'zthr-ai-intake' };
const fails = async (env: Record<string, string>, production: boolean, ...why: RegExp[]) => {
  await assert.rejects(settings(env, production), (e: unknown) => {
    for (const w of why) assert.match((e as Error).message, w);
    return true;
  });
};

test('the defaults: a local folder, zthr.ai, one proxy, port 8080', async () => {
  assert.deepEqual(await settings({}, false), { store: 'disk', bucket: undefined, dir: '/tmp/intake', origins: ['https://zthr.ai'], proxyHops: 1, port: 8080, revision: 'local' });
});

test('Cloud Storage with its bucket, origins listed with commas, hops and port as numbers', async () => {
  assert.deepEqual(await settings({ ...gcs, INTAKE_ORIGINS: ' https://zthr.ai , https://www.zthr.ai ', INTAKE_PROXY_HOPS: '2', PORT: '9000', K_REVISION: 'intake-00042-abc' }, true), {
    store: 'gcs',
    bucket: 'zthr-ai-intake',
    dir: '/tmp/intake',
    origins: ['https://zthr.ai', 'https://www.zthr.ai'],
    proxyHops: 2,
    port: 9000,
    revision: 'intake-00042-abc',
  });
  assert.equal((await settings({ ...gcs, INTAKE_PROXY_HOPS: '0' }, true)).proxyHops, 0, 'no proxy in front');
});

test('it will not start misconfigured, and says which setting and why', async () => {
  await fails({ INTAKE_STORE: 'gcs' }, false, /INTAKE_BUCKET is needed with INTAKE_STORE=gcs/);
  await fails({ INTAKE_STORE: 's3' }, false, /INTAKE_STORE must be gcs or disk/);
  await fails({ ...gcs, INTAKE_PROXY_HOPS: 'one' }, false, /INTAKE_PROXY_HOPS must be a number/);
  await fails({ ...gcs, INTAKE_PROXY_HOPS: '-1' }, false, /INTAKE_PROXY_HOPS must be a whole number, 0 or more/);
  await fails({ ...gcs, INTAKE_PROXY_HOPS: '1.5' }, false, /INTAKE_PROXY_HOPS must be a whole number, 0 or more/);
  await fails({ ...gcs, PORT: 'http' }, false, /PORT must be a number/);
  await fails({ ...gcs, PORT: '70000' }, false, /PORT must be a port number/);
  await fails({ ...gcs, INTAKE_ORIGINS: 'zthr.ai' }, false, /INTAKE_ORIGINS is not a list of origins: "zthr.ai" is not an origin/);
  await fails({ ...gcs, INTAKE_ORIGINS: 'https://zthr.ai/intake' }, false, /INTAKE_ORIGINS is not a list of origins: .* is not an origin/);
  await fails({ ...gcs, INTAKE_ORIGINS: '*' }, false, /INTAKE_ORIGINS must list the pages' origins/);
  await fails({ INTAKE_STORE: 's3', PORT: 'x' }, false, /INTAKE_STORE/, /PORT/);
  await fails({ INTAKE_STORE: 'gcs', PORT: 'x' }, false, /PORT must be a number/, /INTAKE_BUCKET is needed with INTAKE_STORE=gcs/);
  await fails({ INTAKE_STORE: ' gcs ', INTAKE_BUCKET: ' ' }, false, /INTAKE_BUCKET is needed with INTAKE_STORE=gcs/);
});

test('in production: only https pages, and never a local folder', async () => {
  await fails({ ...gcs, INTAKE_ORIGINS: 'http://zthr.ai' }, true, /INTAKE_ORIGINS lists http:\/\/zthr.ai: only https pages may send here in production/);
  await fails({ INTAKE_STORE: 'disk' }, true, /INTAKE_STORE is disk: a local folder is for trying it out, and is lost when the instance stops/);
  assert.deepEqual((await settings({ ...gcs, INTAKE_ORIGINS: 'http://localhost:8000' }, false)).origins, ['http://localhost:8000'], 'outside production a local page may send');
});

test('every setting is declared once, with what it is for', () => {
  assert.deepEqual(SETTINGS.map((s) => s.name), ['PORT', 'INTAKE_STORE', 'INTAKE_BUCKET', 'INTAKE_DIR', 'INTAKE_ORIGINS', 'INTAKE_PROXY_HOPS', 'K_REVISION']);
  for (const s of SETTINGS) assert.ok(s.description.length > 10, s.name);
  assert.equal(SETTINGS.some((s) => s.secret), false, 'none is a secret');
});
