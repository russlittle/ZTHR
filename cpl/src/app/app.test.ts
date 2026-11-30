import assert from 'node:assert/strict';
import { test } from 'node:test';
import { envSecrets } from '../../../intent/blocks/config/index.ts';
import { App } from './app.ts';
import { settings } from './settings.ts';

const req = (method: string, path: string) => ({ method, path, headers: {}, body: '' });
const ENV = { CPL_ORIGIN: 'https://cpl.example.edu', CPL_IDENTITY_TENANT: 'tenant', CPL_IDENTITY_CLIENT_ID: 'client', CPL_IDENTITY_CLIENT_SECRET: 's3cret-value' };

test('the app answers health with its version and parts, routes to the part that matches, and says not found otherwise', async () => {
  const app = new App('1.2.3').register({ name: 'requests', routes: [{ method: 'GET', path: '/requests/:id', handle: (_r, p) => ({ status: 200, body: p['id']! }) }] });
  const h = await app.handle(req('GET', '/health'));
  assert.equal(h.status, 200);
  assert.deepEqual(JSON.parse(h.body), { ok: true, version: '1.2.3', parts: ['requests'] });
  assert.equal((await app.handle(req('GET', '/requests/CPL-2026-0418'))).body, 'CPL-2026-0418');
  assert.equal((await app.handle(req('POST', '/requests/x'))).status, 404, 'a route is matched by method too');
  assert.equal((await app.handle(req('GET', '/requests/x/y'))).status, 404);
});

test('planted: two parts may not answer the same route', () => {
  const r = { method: 'GET', path: '/x', handle: () => ({ status: 200, body: '' }) };
  assert.throws(() => new App('v').register({ name: 'a', routes: [r] }).register({ name: 'b', routes: [r] }), /a and b both answer GET \/x/);
});

test('settings: Entra ID, the registrar form and the AI tier off are the defaults; everything is chosen without code', async () => {
  const s = await settings(ENV, envSecrets(ENV), true);
  assert.deepEqual([s.cloud, s.identity, s.sis, s.aiTier, s.demo], ['gcp', 'entra-id', 'form', false, false]);
  const azure = await settings({ ...ENV, CPL_CLOUD: 'azure', CPL_SIS: 'banner-ethos', CPL_AI_TIER: 'true' }, envSecrets(ENV), true);
  assert.deepEqual([azure.cloud, azure.sis, azure.aiTier], ['azure', 'banner-ethos', true]);
});

test('planted: the service will not start on an unknown choice, a missing tenant, a missing secret, or sample data in production', async () => {
  await assert.rejects(settings({ ...ENV, CPL_CLOUD: 'aws' }, envSecrets(ENV), false), /CPL_CLOUD must be one of gcp, azure/);
  const { CPL_IDENTITY_TENANT: _t, ...noTenant } = ENV;
  await assert.rejects(settings(noTenant, envSecrets(noTenant), false), /CPL_IDENTITY_TENANT is required/);
  const { CPL_IDENTITY_CLIENT_SECRET: _s, ...noSecret } = ENV;
  await assert.rejects(settings(noSecret, envSecrets(noSecret), false), /CPL_IDENTITY_CLIENT_SECRET is required/);
  await assert.rejects(settings({ ...ENV, CPL_DEMO: 'true' }, envSecrets(ENV), true), /sample data is for review copies only/);
  assert.equal((await settings({ ...ENV, CPL_DEMO: 'true' }, envSecrets(ENV), false)).demo, true, 'a review copy may carry sample data');
});
