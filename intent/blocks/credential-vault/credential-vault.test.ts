import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKey } from '../crypto/index.ts';
import { load, envSecrets, Unsafe } from '../config/index.ts';
import { Vault, VaultError, vaultSettings, ringFromValues, hostAllowed, type AuditEvent, type VaultOptions } from './index.ts';

const mk = (o: Partial<VaultOptions> = {}) => {
  let t = 1_000_000;
  const events: AuditEvent[] = [];
  const ring = o.ring ?? { current: 'k1', keys: { k1: newKey() } };
  const v = new Vault({ ring, now: () => t, audit: (e) => events.push(e), ...o });
  return { v, events, ring, adv: (ms: number) => { t += ms; }, now: () => t };
};
const kind = (k: string) => (e: unknown) => e instanceof VaultError && e.kind === k;

test('secrets are sealed at rest and bound to the credential', () => {
  const { v } = mk();
  const id = v.create('ana', { name: 'github', type: 'bearer', secret: { token: 'tok-SECRETVALUE' } });
  assert.ok(!v.rawFor(id).includes('SECRETVALUE'));
  assert.deepEqual(v.reveal(id, 'ana'), { token: 'tok-SECRETVALUE' });
  const id2 = v.create('ana', { name: 'other', type: 'bearer', secret: { token: 'x'.repeat(10) } });
  // Copying a sealed value onto another row does not open.
  const raw = JSON.parse(v.rawFor(id)) as { sealed: string };
  const row2 = (v as unknown as { rows: Map<string, { sealed: string }> }).rows.get(id2)!;
  row2.sealed = raw.sealed;
  assert.throws(() => v.reveal(id2, 'ana'), /changed, or belongs somewhere else/);
});

test('type checks: required and unknown fields, names, host patterns', () => {
  const { v } = mk();
  assert.throws(() => v.create('a', { name: 'x', type: 'basic', secret: { username: 'u' } }), /needs password/);
  assert.throws(() => v.create('a', { name: 'x', type: 'apiKey', secret: { key: 'k', extra: 'e' } }), /no field extra/);
  assert.throws(() => v.create('a', { name: 'x', type: 'oauth2', secret: { clientId: 'c', clientSecret: 's', tokenUrl: 'http://evil.example/t' } }), kind('host'));
  assert.throws(() => v.create('a', { name: ' ', type: 'custom', secret: { a: '1' } }), /name/);
  assert.throws(() => v.create('a', { name: 'x', type: 'custom', secret: {}, hosts: [] }), /at least one/);
  assert.throws(() => v.create('a', { name: 'x', type: 'custom', secret: { a: '1' }, hosts: ['bad host'] }), /host pattern/);
  v.create('a', { name: 'dup', type: 'custom', secret: { a: '1' } });
  assert.throws(() => v.create('a', { name: 'dup', type: 'custom', secret: { a: '1' } }), /already have/);
  v.create('b', { name: 'dup', type: 'custom', secret: { a: '1' } });
});

test('sharing levels: use cannot see, view can, manage can share', async () => {
  const { v } = mk();
  const id = v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'sk_live_123456789' } });
  assert.throws(() => v.describe(id, 'bob'), kind('missing'));
  v.share(id, 'ana', 'bob', 'use');
  const d = v.describe(id, 'bob');
  assert.equal(d.level, 'use');
  assert.deepEqual(d.fields, { key: '********' });
  assert.throws(() => v.reveal(id, 'bob'), kind('denied'));
  assert.deepEqual(await v.headersFor(id, 'bob', { url: 'https://api.ex.com/x' }), { 'X-Api-Key': 'sk_live_123456789' });
  v.share(id, 'ana', 'cy', 'view');
  assert.equal(v.reveal(id, 'cy').key, 'sk_live_123456789');
  assert.match(v.describe(id, 'cy').fields.key!, /^\*{8}89$/);
  assert.throws(() => v.share(id, 'cy', 'dee', 'use'), kind('denied'));
  assert.throws(() => v.rotate(id, 'cy', { key: 'n' }), kind('denied'));
  assert.deepEqual(v.list('bob').map((x) => x.name), ['k']);
  assert.deepEqual(v.list('zed'), []);
});

test('share rules: no granting above own level, manage only from the owner, expiry, groups, revoke', () => {
  const { v, adv } = mk({ groups: { groupsOf: (a) => (a === 'eve' ? ['ops'] : []) } });
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  v.share(id, 'ana', 'bob', 'manage');
  assert.throws(() => v.share(id, 'bob', 'cy', 'manage'), kind('denied'));
  v.share(id, 'bob', 'cy', 'view');
  assert.throws(() => v.share(id, 'ana', 'ana', 'use'), /owner already/);
  assert.throws(() => v.share(id, 'ana', 'x y', 'use'), /target/);
  assert.throws(() => v.share(id, 'ana', 'dee', 'use', 1), /already be expired/);
  v.share(id, 'ana', 'group:ops', 'use', 1_000_000 + 1000);
  assert.equal(v.levelOf(id, 'eve'), 'use');
  adv(2000);
  assert.equal(v.levelOf(id, 'eve'), null);
  assert.equal(v.shares(id, 'ana').length, 3);
  assert.ok(v.unshare(id, 'ana', 'cy'));
  assert.ok(!v.unshare(id, 'ana', 'cy'));
  assert.equal(v.levelOf(id, 'cy'), null);
  assert.throws(() => v.delete(id, 'bob'), kind('denied'));
  v.delete(id, 'ana');
  assert.throws(() => v.reveal(id, 'ana'), kind('missing'));
  assert.equal(v.levelOf(id, 'bob'), null);
});

test('host allow-list and scopes stop a credential going where it should not', async () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 'slack', type: 'bearer', secret: { token: 'chat-secret-token' }, scopes: ['chat:write'], hosts: ['slack.com', '*.slack.com'] });
  assert.equal((await v.headersFor(id, 'ana', { scope: 'chat:write', url: 'https://api.slack.com/chat' })).Authorization, 'Bearer chat-secret-token');
  assert.equal((await v.headersFor(id, 'ana', { url: 'https://slack.com/x' })).Authorization!.startsWith('Bearer'), true);
  await assert.rejects(v.headersFor(id, 'ana', { url: 'https://evil.example/x' }), kind('host'));
  await assert.rejects(v.headersFor(id, 'ana', { url: 'https://slack.com.evil.example/x' }), kind('host'));
  await assert.rejects(v.headersFor(id, 'ana', { url: 'https://notslack.com/x' }), kind('host'));
  await assert.rejects(v.headersFor(id, 'ana', { url: 'http://api.slack.com/x' }), kind('host'));
  await assert.rejects(v.headersFor(id, 'ana', { scope: 'files:read', url: 'https://api.slack.com/x' }), kind('scope'));
  assert.ok(events.some((e) => e.action === 'denied' && e.detail === 'host evil.example'));
  assert.ok(hostAllowed('a.b.slack.com', ['*.slack.com']));
  assert.ok(!hostAllowed('slack.com', ['*.slack.com']));
});

test('basic and custom credentials build headers and fields', async () => {
  const { v } = mk();
  const b = v.create('ana', { name: 'basic', type: 'basic', secret: { username: 'u', password: 'p:w' } });
  assert.equal((await v.headersFor(b, 'ana', { url: 'https://x.example/a' })).Authorization, `Basic ${Buffer.from('u:p:w').toString('base64')}`);
  const c = v.create('ana', { name: 'c', type: 'custom', secret: { region: 'eu', secret: 'abc123xyz' } });
  await assert.rejects(v.headersFor(c, 'ana', { url: 'https://x.example/a' }), /fieldsFor/);
  assert.deepEqual(v.fieldsFor(c, 'ana', ['region'], { url: 'https://x.example/a' }), { region: 'eu' });
  assert.throws(() => v.fieldsFor(c, 'ana', ['nope'], { url: 'https://x.example/a' }), /no field/);
});

test('audit trail records use and reveal and never a secret', async () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'TOPSECRET-123' } });
  v.share(id, 'ana', 'bob', 'view');
  await v.headersFor(id, 'bob', { scope: 's', url: 'https://x.example/a' });
  v.reveal(id, 'bob');
  try { v.rotate(id, 'bob', { token: 'a' }); } catch { /* denied */ }
  assert.deepEqual(events.map((e) => `${e.actor}:${e.action}`), ['ana:create', 'ana:share', 'bob:use', 'bob:reveal', 'bob:denied']);
  assert.ok(!JSON.stringify(events).includes('TOPSECRET'));
});

const oauth = (extra: Record<string, string | number> = {}) => ({ clientId: 'cid', clientSecret: 'csecret-xyz', tokenUrl: 'https://auth.example.com/token', ...extra });

test('OAuth: a valid token is used, an expiring one is refreshed, and a rotated refresh token is kept', async () => {
  const calls: Record<string, string>[] = [];
  const m = mk({ http: async (_u, f) => { calls.push(f); return { status: 200, json: { access_token: `at${calls.length}`, expires_in: 3600, refresh_token: `rt${calls.length}` } }; } });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ accessToken: 'at0', refreshToken: 'rt0', expiresAt: m.now() + 600_000 }) });
  assert.equal(await m.v.accessToken(id, 'ana'), 'at0');
  assert.equal(calls.length, 0);
  m.adv(560_000);
  assert.equal(await m.v.accessToken(id, 'ana'), 'at1');
  assert.deepEqual(calls[0], { grant_type: 'refresh_token', refresh_token: 'rt0', client_id: 'cid', client_secret: 'csecret-xyz' });
  assert.equal(m.v.reveal(id, 'ana').refreshToken, 'rt1');
  assert.equal(await m.v.accessToken(id, 'ana'), 'at1');
  m.adv(3_600_000);
  await m.v.accessToken(id, 'ana');
  assert.equal(calls[1]!.refresh_token, 'rt1');
  assert.ok(m.events.some((e) => e.action === 'refresh'));
});

test('OAuth: concurrent callers share one refresh; client credentials without a refresh token; headersFor uses it', async () => {
  let n = 0;
  const m = mk({ http: async () => { n++; await new Promise((r) => setTimeout(r, 10)); return { status: 200, json: { access_token: 'fresh', expires_in: 60 } }; } });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ scope: 'read' }), hosts: ['api.example.com'] });
  const [a, b, c] = await Promise.all([m.v.accessToken(id, 'ana'), m.v.accessToken(id, 'ana'), m.v.accessToken(id, 'ana')]);
  assert.deepEqual([a, b, c], ['fresh', 'fresh', 'fresh']);
  assert.equal(n, 1);
  assert.equal((await m.v.headersFor(id, 'ana', { url: 'https://api.example.com/v1' })).Authorization, 'Bearer fresh');
  const m2 = mk({ http: async (_u, f) => ({ status: 200, json: { access_token: JSON.stringify(f) } }) });
  const id2 = m2.v.create('ana', { name: 'cc', type: 'oauth2', secret: oauth({ scope: 'read' }) });
  assert.match(await m2.v.accessToken(id2, 'ana'), /client_credentials.*"scope":"read"/);
});

test('OAuth: invalid_grant needs re-authorisation; transient errors back off; reauthorize clears', async () => {
  let mode: 'grant' | '500' | 'ok' | 'net' = 'grant';
  const m = mk({ http: async () => {
    if (mode === 'net') throw new Error('ECONNRESET');
    if (mode === '500') return { status: 503, json: {} };
    if (mode === 'ok') return { status: 200, json: { access_token: 'good', expires_in: 100 } };
    return { status: 400, json: { error: 'invalid_grant' } };
  } });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ refreshToken: 'dead' }) });
  mode = '500';
  await assert.rejects(m.v.accessToken(id, 'ana'), kind('refresh'));
  await assert.rejects(m.v.accessToken(id, 'ana'), /trying again after/);
  m.adv(6000);
  mode = 'net';
  await assert.rejects(m.v.accessToken(id, 'ana'), /network/);
  m.adv(11_000);
  mode = 'grant';
  await assert.rejects(m.v.accessToken(id, 'ana'), kind('reauth'));
  await assert.rejects(m.v.accessToken(id, 'ana'), kind('reauth'));
  assert.equal(m.v.describe(id, 'ana').needsReauth, true);
  assert.deepEqual(m.v.due('ana', 90), [{ id, name: 'g', reason: 'needs re-authorisation' }]);
  m.v.reauthorize(id, 'ana', { accessToken: 'new', refreshToken: 'rt', expiresAt: m.now() + 3_600_000 });
  assert.equal(await m.v.accessToken(id, 'ana'), 'new');
  assert.ok(m.events.some((e) => e.action === 'refresh-failed' && e.detail === 'invalid_grant'));
});

test('rotation: new secret, grace window for the old one, version, due list', () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'old-key-123' } });
  assert.equal(m.v.rotate(id, 'ana', { key: 'new-key-456' }, { graceMs: 60_000 }), 2);
  assert.equal(m.v.reveal(id, 'ana').key, 'new-key-456');
  assert.ok(m.v.accepts(id, 'ana', 'key', 'new-key-456'));
  assert.ok(m.v.accepts(id, 'ana', 'key', 'old-key-123'));
  assert.ok(!m.v.accepts(id, 'ana', 'key', 'other'));
  m.adv(61_000);
  assert.ok(!m.v.accepts(id, 'ana', 'key', 'old-key-123'));
  assert.throws(() => m.v.rotate(id, 'ana', { wrong: 'x' }), /needs key/);
  m.adv(100 * 86_400_000);
  assert.match(m.v.due('ana', 90)[0]!.reason, /not rotated for 100 days/);
  m.v.rotate(id, 'ana', { key: 'third-key-789' });
  assert.deepEqual(m.v.due('ana', 90), []);
  assert.ok(!m.v.accepts(id, 'ana', 'key', 'new-key-456'));
});

test('expired credentials are refused and cannot be shared', async () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' }, expiresAt: m.now() + 1000 });
  m.adv(2000);
  await assert.rejects(m.v.headersFor(id, 'ana', { url: 'https://x.example/a' }), kind('expired'));
  assert.throws(() => m.v.share(id, 'ana', 'bob', 'use'), kind('expired'));
  assert.deepEqual(m.v.due('ana', 90), [{ id, name: 'k', reason: 'expired' }]);
});

test('redaction removes secrets and their encoded forms for logs', () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'sk_live_a+b/c=d' } });
  m.v.share(id, 'ana', 'bob', 'use');
  const msg = `failed: key sk_live_a+b/c=d (${Buffer.from('sk_live_a+b/c=d').toString('base64')}) url ?k=${encodeURIComponent('sk_live_a+b/c=d')}`;
  for (const who of ['ana', 'bob']) assert.equal(m.v.redact(who, msg), 'failed: key [redacted] ([redacted]) url ?k=[redacted]');
  assert.equal(m.v.redact('zed', msg), msg);
});

test('key ring from config; test keys refused in production; re-seal after a key change', async () => {
  const k1 = newKey();
  const k2 = newKey();
  const env = { VAULT_KEYS: `prod1:${k1},prod2:${k2}`, VAULT_CURRENT_KEY: 'prod1' };
  const vals = await load(vaultSettings, env, envSecrets(env), { production: true });
  const ring = ringFromValues(vals);
  assert.equal(ring.current, 'prod1');
  const bad = { VAULT_KEYS: `test1:${k1}`, VAULT_CURRENT_KEY: 'test1' };
  await assert.rejects(load(vaultSettings, bad, envSecrets(bad), { production: true }), Unsafe);
  assert.throws(() => ringFromValues({ VAULT_KEYS: [`a:${k1}`], VAULT_CURRENT_KEY: 'zz' }), /not in the ring/);
  assert.throws(() => ringFromValues({ VAULT_KEYS: ['a:AAAA'], VAULT_CURRENT_KEY: 'a' }), /32 bytes/);
  const m = mk({ ring });
  const id = m.v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'abcdefgh' } });
  m.v.rotate(id, 'ana', { key: 'ijklmnop' }, { graceMs: 1000 });
  const ring2 = { current: 'prod2', keys: ring.keys };
  const v2 = new Vault({ ring: ring2, now: m.now });
  (v2 as unknown as { rows: unknown }).rows = (m.v as unknown as { rows: unknown }).rows;
  assert.equal(v2.resealAll(), 1);
  assert.match(JSON.parse(v2.rawFor(id)).sealed, /^v1\.prod2\./);
  assert.equal(v2.reveal(id, 'ana').key, 'ijklmnop');
  assert.ok(v2.accepts(id, 'ana', 'key', 'abcdefgh'));
  assert.equal(v2.resealAll(), 0);
});

// ---------------------------------------------------------------- survivors closed by the night crew

const invalid = (re: RegExp) => (e: unknown) => e instanceof VaultError && e.kind === 'invalid' && re.test(e.message);
const URLX = { url: 'https://x.example/a' };
const rowsOf = (v: Vault) => (v as unknown as { rows: Map<string, Record<string, unknown>> }).rows;
const DAY = 86_400_000;

test('the vault settings declare what they are, who reads them, and refuse test key ids in production', () => {
  const [keys, current] = vaultSettings as [(typeof vaultSettings)[number], (typeof vaultSettings)[number]];
  assert.equal(keys.name, 'VAULT_KEYS');
  assert.equal(keys.kind, 'list');
  assert.equal(keys.description, 'Key ring entries as id:base64(32 bytes), comma separated');
  assert.equal(keys.secret, true);
  assert.equal(keys.required, true);
  assert.deepEqual(keys.usedBy, ['credential-vault']);
  assert.equal(keys.rotateDays, 180);
  assert.equal(current.name, 'VAULT_CURRENT_KEY');
  assert.equal(current.kind, 'text');
  assert.equal(current.description, 'The id in VAULT_KEYS that seals new credentials');
  assert.equal(current.required, true);
  assert.deepEqual(current.usedBy, ['credential-vault']);
  const unsafe = keys.unsafeInProduction!;
  const why = 'a test key id is in the vault key ring';
  for (const v of ['test1:abc', 'prod1:abc, test2:abc', 'prod1:abc,dev-key-1:abc', 'DEMO_x:abc', 'prod:a,  demo:b', 'testing-key:abc']) assert.equal(unsafe(v), why, v);
  for (const v of ['prod1:abc', 'latest:abc,prod:abc', 'prod:testkey', 'contest:abc']) assert.equal(unsafe(v), null, v);
});

test('ringFromValues refuses a missing setting, a malformed entry and a bad key, each as invalid', () => {
  const k = newKey();
  const bad = (v: Parameters<typeof ringFromValues>[0], re: RegExp) => assert.throws(() => ringFromValues(v), invalid(re));
  bad({ VAULT_CURRENT_KEY: 'a' }, /VAULT_KEYS and VAULT_CURRENT_KEY are needed/);
  bad({ VAULT_KEYS: `a:${k}` }, /VAULT_KEYS and VAULT_CURRENT_KEY are needed/);
  bad({ VAULT_KEYS: `a:${k}`, VAULT_CURRENT_KEY: 'a' }, /are needed/);
  bad({ VAULT_KEYS: [`a:${k}`], VAULT_CURRENT_KEY: 5 }, /are needed/);
  bad({ VAULT_KEYS: [k], VAULT_CURRENT_KEY: 'a' }, /id:base64key|not 32 bytes/);
  // A bare key with no id: everything before its last character would otherwise pass for an id.
  bad({ VAULT_KEYS: [`${'A'.repeat(43)}=`], VAULT_CURRENT_KEY: 'a' }, /id:base64key/);
  bad({ VAULT_KEYS: [`:${k}`], VAULT_CURRENT_KEY: 'a' }, /id:base64key/);
  bad({ VAULT_KEYS: [`a b:${k}`], VAULT_CURRENT_KEY: 'a' }, /id:base64key/);
  bad({ VAULT_KEYS: [`!a:${k}`], VAULT_CURRENT_KEY: 'a' }, /id:base64key/);
  bad({ VAULT_KEYS: [`a!:${k}`], VAULT_CURRENT_KEY: 'a' }, /id:base64key/);
  bad({ VAULT_KEYS: ['a:AAAA'], VAULT_CURRENT_KEY: 'a' }, /key a is not 32 bytes/);
  bad({ VAULT_KEYS: [`a:${k}`], VAULT_CURRENT_KEY: 'b' }, /the current key b is not in the ring/);
  bad({ VAULT_KEYS: [`a:${k}`], VAULT_CURRENT_KEY: 'toString' }, /not in the ring/);
  // Spaces around the id and the key are ignored, and what is stored is the trimmed text.
  const ring = ringFromValues({ VAULT_KEYS: [` a-1 : ${k} `], VAULT_CURRENT_KEY: 'a-1' });
  assert.deepEqual(ring, { current: 'a-1', keys: { 'a-1': k } });
});

test('an extra field is refused for every type, whatever its name', () => {
  const { v } = mk();
  const base = { apiKey: { key: 'k' }, basic: { username: 'u', password: 'p' }, bearer: { token: 't' } } as const;
  for (const [type, secret] of Object.entries(base)) {
    for (const extra of ['Stryker was here', 'accessToken', 'extra']) assert.throws(() => v.create('a', { name: `${type}${extra}`, type: type as 'apiKey', secret: { ...secret, [extra]: 'x' } }), invalid(new RegExp(`${type} has no field ${extra}`)));
  }
  assert.throws(() => v.create('a', { name: 'o', type: 'oauth2', secret: oauth({ nope: 'x' }) }), invalid(/oauth2 has no field nope/));
  assert.throws(() => v.create('a', { name: 'o', type: 'oauth2', secret: oauth({ 'Stryker was here': 'x' }) }), invalid(/no field/));
  // The optional OAuth fields are accepted there.
  v.create('a', { name: 'ok', type: 'oauth2', secret: oauth({ accessToken: 'a', refreshToken: 'r', expiresAt: 5, scope: 's' }) });
});

test('create: errors are invalid, an empty required field is missing, host patterns are checked and lowercased, ids count up', () => {
  const { v } = mk();
  assert.throws(() => v.create('a', { name: 'x', type: 'custom', secret: {} }), invalid(/at least one field/));
  assert.throws(() => v.create('a', { name: 'x', type: 'apiKey', secret: { key: '' } }), invalid(/apiKey needs key/));
  assert.throws(() => v.create('a', { name: 'x', type: 'apiKey', secret: {} }), invalid(/apiKey needs key/));
  assert.throws(() => v.create('a', { name: ' ', type: 'custom', secret: { a: '1' } }), invalid(/needs a name/));
  assert.throws(() => v.create('a', { name: 'x', type: 'custom', secret: { a: '1' }, hosts: ['*.'] }), invalid(/bad host pattern \*\./));
  assert.throws(() => v.create('a', { name: 'x', type: 'custom', secret: { a: '1' }, hosts: ['a/b'] }), invalid(/bad host pattern a\/b/));
  const id1 = v.create('a', { name: 'one', type: 'custom', secret: { a: '1' }, hosts: ['API.Example.COM', '*.Other.com'] });
  assert.throws(() => v.create('a', { name: 'one', type: 'custom', secret: { a: '1' } }), invalid(/already have a credential called one/));
  const id2 = v.create('a', { name: 'two', type: 'custom', secret: { a: '1' } });
  assert.equal(id1, `cred_1${(1_000_000).toString(36)}`);
  assert.equal(id2, `cred_2${(1_000_000).toString(36)}`);
  assert.deepEqual(v.describe(id1, 'a').hosts, ['api.example.com', '*.other.com']);
  // A deleted credential frees its name.
  v.delete(id2, 'a');
  v.create('a', { name: 'two', type: 'custom', secret: { a: '1' } });
});

test('hostAllowed: a wildcard needs a real label before the domain; exact entries ignore case', () => {
  assert.ok(hostAllowed('x.slack.com', ['*.slack.com']));
  assert.ok(!hostAllowed('.slack.com', ['*.slack.com']));
  assert.ok(!hostAllowed('slack.com', ['*.slack.com']));
  assert.ok(!hostAllowed('xslack.com', ['*.slack.com']));
  assert.ok(hostAllowed('slack.com', ['Slack.COM']));
  assert.ok(!hostAllowed('a.slack.com', ['slack.com']));
  assert.ok(!hostAllowed('slack.com', []));
});

test('a credential is only ever sent over https, or http to the local machine, and a bad URL is a host error', async () => {
  const { v } = mk();
  const ok = (url: string) => v.create('a', { name: url, type: 'oauth2', secret: oauth({ tokenUrl: url }) });
  ok('http://localhost:9/t');
  ok('http://127.0.0.1/t');
  for (const url of ['http://evil.example/t', 'http://localhost.evil.example/t', 'ftp://localhost/t', 'ftp://127.0.0.1/t', 'file:///etc/passwd']) {
    assert.throws(() => ok(url), (e: unknown) => e instanceof VaultError && e.kind === 'host' && /only sent over https/.test(e.message), url);
  }
  assert.throws(() => ok('not a url'), (e: unknown) => e instanceof VaultError && e.kind === 'host' && e.message === 'not a URL');
  const id = v.create('a', { name: 'b', type: 'bearer', secret: { token: 'tttttttt' }, hosts: ['localhost'] });
  assert.equal((await v.headersFor(id, 'a', { url: 'http://localhost:8080/x' })).Authorization, 'Bearer tttttttt');
  await assert.rejects(v.headersFor(id, 'a', { url: 'ftp://localhost/x' }), kind('host'));
  await assert.rejects(v.headersFor(id, 'a', { url: 'nonsense' }), (e: unknown) => e instanceof VaultError && e.kind === 'host' && e.message === 'not a URL');
});

test('unknown and deleted credentials look the same and are not audited as denied; a wrong level is audited', () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  assert.throws(() => v.describe('cred_nope', 'ana'), (e: unknown) => e instanceof VaultError && e.kind === 'missing' && e.message === 'no such credential');
  v.delete(id, 'ana');
  assert.throws(() => v.reveal(id, 'ana'), (e: unknown) => e instanceof VaultError && e.kind === 'missing' && e.message === 'no such credential');
  assert.throws(() => v.share(id, 'ana', 'bob', 'use'), kind('missing'));
  assert.equal(events.filter((e) => e.action === 'denied').length, 0);
  assert.deepEqual(rowsOf(v).get(id)!.sealed, '');
  assert.equal(rowsOf(v).get(id)!.previous, null);
  assert.equal(JSON.parse(v.rawFor(id)).sealed, '');
  assert.equal(events.at(-1)!.action, 'delete');
  // A stranger is told "no such credential"; a sharee who lacks the level is told what they may do.
  const id2 = v.create('ana', { name: 'k2', type: 'bearer', secret: { token: 'tttttttt' } });
  v.share(id2, 'ana', 'bob', 'view');
  assert.throws(() => v.rotate(id2, 'zed', { token: 'x' }), (e: unknown) => e instanceof VaultError && e.kind === 'missing' && e.message === 'no such credential');
  assert.throws(() => v.rotate(id2, 'bob', { token: 'x' }), (e: unknown) => e instanceof VaultError && e.kind === 'denied' && e.message === 'you may only view this credential');
  assert.deepEqual(events.filter((e) => e.action === 'denied').map((e) => `${e.actor}:${e.credential === id2}:${e.detail}`), ['zed:true:manage', 'bob:true:manage']);
});

test('describe: only plain-text fields are shown at view level, the rest are masked; use level sees nothing', () => {
  const { v } = mk();
  const secret = { clientId: 'client-public', tokenUrl: 'https://auth.example.com/t', username: 'alice', scope: 'read write', expiresAt: 1234, pass: 'abcdefgh', longer: 'abcdefghij', short: 'abc', empty: '', n: 123456789 };
  const id = v.create('ana', { name: 'c', type: 'custom', secret, scopes: ['s1'], hosts: ['a.example'] });
  v.share(id, 'ana', 'vic', 'view');
  v.share(id, 'ana', 'uma', 'use');
  const d = v.describe(id, 'vic');
  assert.deepEqual(d.fields, { clientId: 'client-public', tokenUrl: 'https://auth.example.com/t', username: 'alice', scope: 'read write', expiresAt: '1234', pass: '********', longer: '********ij', short: '********', empty: '********', n: '********89' });
  assert.deepEqual(Object.values(v.describe(id, 'uma').fields), Array(10).fill('********'));
  assert.equal(d.level, 'view');
  assert.deepEqual(d.scopes, ['s1']);
  assert.deepEqual(d.hosts, ['a.example']);
  (d.scopes as string[]).push('evil');
  (d.hosts as string[]).push('evil.example');
  assert.deepEqual(v.describe(id, 'ana').scopes, ['s1']);
  assert.deepEqual(v.describe(id, 'ana').hosts, ['a.example']);
});

test('list is sorted by name and shows only what the actor can use', () => {
  const { v } = mk();
  for (const n of ['b', 'c', 'a']) v.create('ana', { name: n, type: 'bearer', secret: { token: 'tttttttt' } });
  const hidden = v.create('ana', { name: 'hidden', type: 'bearer', secret: { token: 'tttttttt' } });
  const gone = v.create('ana', { name: 'gone', type: 'bearer', secret: { token: 'tttttttt' } });
  v.delete(gone, 'ana');
  v.share(hidden, 'ana', 'bob', 'use');
  assert.deepEqual(v.list('ana').map((x) => x.name), ['a', 'b', 'c', 'hidden']);
  assert.deepEqual(v.list('bob').map((x) => x.name), ['hidden']);
});

test('share expiry: a share ends at its expiry instant, the highest level wins, groups and direct shares combine', () => {
  const { v, adv } = mk({ groups: { groupsOf: (a) => (a === 'eve' ? ['ops'] : []) } });
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  v.share(id, 'ana', 'eve', 'view');
  v.share(id, 'ana', 'group:ops', 'use');
  assert.equal(v.levelOf(id, 'eve'), 'view');
  v.share(id, 'ana', 'eve', 'use');
  v.share(id, 'ana', 'group:ops', 'view');
  assert.equal(v.levelOf(id, 'eve'), 'view');
  v.share(id, 'ana', 'eve', 'use');
  v.share(id, 'ana', 'group:ops', 'use');
  assert.equal(v.levelOf(id, 'eve'), 'use');
  // A share named like a group does not apply to someone whose own name is that text without being in the group.
  assert.equal(v.levelOf(id, 'ops'), null);
  const t0 = 1_000_000;
  v.share(id, 'ana', 'dee', 'view', t0 + 1000);
  adv(999);
  assert.equal(v.levelOf(id, 'dee'), 'view');
  adv(1);
  assert.equal(v.levelOf(id, 'dee'), null);
  assert.throws(() => v.share(id, 'ana', 'x', 'use', t0 + 1000), invalid(/already be expired/));
  assert.throws(() => v.share(id, 'ana', 'x', 'use', t0 + 1000 - 1), invalid(/already be expired/));
  v.share(id, 'ana', 'x', 'use', t0 + 1001);
});

test('share: the owner and bad targets are refused as invalid; re-sharing replaces; managers cannot grant manage', () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  assert.throws(() => v.share(id, 'ana', 'ana', 'use'), invalid(/owner already has full access/));
  assert.throws(() => v.share(id, 'ana', 'a b', 'use'), invalid(/bad share target/));
  assert.throws(() => v.share(id, 'ana', 'group:', 'use'), invalid(/bad share target/));
  assert.throws(() => v.share(id, 'ana', 'x', 'use', 5), invalid(/already be expired/));
  v.share(id, 'ana', 'bob', 'manage');
  assert.throws(() => v.share(id, 'bob', 'cy', 'manage'), (e: unknown) => e instanceof VaultError && e.kind === 'denied' && e.message === 'only the owner can grant manage');
  v.share(id, 'ana', 'bob', 'use');
  assert.equal(v.levelOf(id, 'bob'), 'use');
  v.share(id, 'ana', 'bob', 'view');
  assert.equal(v.levelOf(id, 'bob'), 'view');
  assert.deepEqual(v.shares(id, 'ana').map((s) => `${s.to}:${s.level}`), ['bob:view']);
  assert.equal(events.filter((e) => e.action === 'share').at(-1)!.detail, 'bob:view');
  assert.deepEqual(v.shares(id, 'ana')[0], { to: 'bob', level: 'view', by: 'ana', expiresAt: null });
});

test('an expired credential cannot be shared, and the expiry instant itself counts as expired', async () => {
  const m = mk();
  const live = m.v.create('ana', { name: 'live', type: 'bearer', secret: { token: 'tttttttt' }, expiresAt: m.now() + 1000 });
  m.v.share(live, 'ana', 'bob', 'use');
  assert.equal((await m.v.headersFor(live, 'bob', URLX)).Authorization, 'Bearer tttttttt');
  assert.deepEqual(m.v.due('ana', 90), []);
  m.adv(999);
  assert.equal((await m.v.headersFor(live, 'bob', URLX)).Authorization, 'Bearer tttttttt');
  m.adv(1);
  await assert.rejects(m.v.headersFor(live, 'bob', URLX), (e: unknown) => e instanceof VaultError && e.kind === 'expired' && e.message === 'the credential has expired');
  assert.throws(() => m.v.share(live, 'ana', 'cy', 'use'), (e: unknown) => e instanceof VaultError && e.kind === 'expired' && e.message === 'the credential itself has expired');
  assert.deepEqual(m.v.due('ana', 90), [{ id: live, name: 'live', reason: 'expired' }]);
  assert.throws(() => m.v.fieldsFor(live, 'ana', [], URLX), kind('expired'));
});

test('unshare and shares need manage; leaving is audited only when something was removed', () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  v.share(id, 'ana', 'bob', 'view');
  v.share(id, 'ana', 'cy', 'manage');
  assert.throws(() => v.unshare(id, 'bob', 'bob'), (e: unknown) => e instanceof VaultError && e.kind === 'denied' && e.message === 'you may only view this credential');
  assert.throws(() => v.shares(id, 'bob'), kind('denied'));
  assert.equal(v.levelOf(id, 'bob'), 'view');
  assert.equal(v.shares(id, 'cy').length, 2);
  assert.equal(v.unshare(id, 'cy', 'zzz'), false);
  assert.equal(events.filter((e) => e.action === 'unshare').length, 0);
  assert.equal(v.unshare(id, 'cy', 'bob'), true);
  assert.deepEqual(events.filter((e) => e.action === 'unshare').map((e) => `${e.actor}:${e.detail}`), ['cy:bob']);
});

test('delete: only the owner, audited, and a view or manage sharee is told so', () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  v.share(id, 'ana', 'vic', 'view');
  v.share(id, 'ana', 'mel', 'manage');
  assert.throws(() => v.delete(id, 'vic'), (e: unknown) => e instanceof VaultError && e.kind === 'denied' && e.message === 'you may only view this credential');
  assert.throws(() => v.delete(id, 'mel'), (e: unknown) => e instanceof VaultError && e.kind === 'denied' && e.message === 'only the owner can delete');
  assert.equal(v.levelOf(id, 'ana'), 'manage');
  v.delete(id, 'ana');
  assert.deepEqual(events.at(-1), { at: 1_000_000, actor: 'ana', credential: id, action: 'delete' });
});

test('scope and host refusals are audited with their detail and say what was refused', async () => {
  const { v, events } = mk();
  const id = v.create('ana', { name: 's', type: 'bearer', secret: { token: 'tttttttt' }, scopes: ['a'], hosts: ['ok.example'] });
  await assert.rejects(v.headersFor(id, 'ana', { scope: 'b', url: 'https://ok.example/x' }), (e: unknown) => e instanceof VaultError && e.kind === 'scope' && e.message === 'this credential is not allowed for b');
  await assert.rejects(v.headersFor(id, 'ana', { scope: 'a', url: 'https://bad.example/x' }), (e: unknown) => e instanceof VaultError && e.kind === 'host' && e.message === 'this credential may not be sent to bad.example');
  assert.deepEqual(events.filter((e) => e.action === 'denied').map((e) => e.detail), ['scope b', 'host bad.example']);
  // The right scope and host pass, and the audit says which scope and host were used (or "-" when no scope was named).
  await v.headersFor(id, 'ana', { scope: 'a', url: 'https://OK.example/x' });
  await v.headersFor(id, 'ana', { url: 'https://ok.example/x' });
  const c = v.create('ana', { name: 'c', type: 'custom', secret: { f: 'v' } });
  v.fieldsFor(c, 'ana', ['f'], { scope: 'z', url: 'https://ok.example/x' });
  v.fieldsFor(c, 'ana', ['f'], { url: 'https://ok.example/x' });
  assert.deepEqual(events.filter((e) => e.action === 'use').map((e) => e.detail), ['a ok.example', '- ok.example', 'z ok.example', '- ok.example']);
  assert.throws(() => v.fieldsFor(c, 'ana', ['g'], URLX), invalid(/no field g/));
  await assert.rejects(v.headersFor(c, 'ana', URLX), invalid(/fieldsFor/));
  // A non-empty scope list refuses a call with a scope outside it, but a credential with no scope list allows any.
  assert.equal((await v.headersFor(v.create('ana', { name: 'free', type: 'bearer', secret: { token: 'tttttttt' } }), 'ana', { scope: 'whatever', url: 'https://any.example/x' })).Authorization, 'Bearer tttttttt');
});

test('apiKey headers use the named header, and a credential that needs re-authorisation is refused without a call', async () => {
  let calls = 0;
  const m = mk({ http: async () => { calls++; return { status: 400, json: { error: 'invalid_grant' } }; } });
  const k = m.v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'kkkkkkkk' } });
  assert.deepEqual(await m.v.headersFor(k, 'ana', { url: 'https://x.example/a', apiKeyHeader: 'X-Custom' }), { 'X-Custom': 'kkkkkkkk' });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ refreshToken: 'dead' }) });
  await assert.rejects(m.v.accessToken(id, 'ana'), (e: unknown) => e instanceof VaultError && e.kind === 'reauth' && e.message === 'the provider rejected the refresh (invalid_grant); the connection must be authorised again');
  assert.equal(calls, 1);
  await assert.rejects(m.v.accessToken(id, 'ana'), (e: unknown) => e instanceof VaultError && e.kind === 'reauth' && e.message === 'the connection must be authorised again');
  await assert.rejects(m.v.headersFor(id, 'ana', { url: 'https://api.example.com/x' }), kind('reauth'));
  assert.equal(calls, 1);
});

test('accepts: needs manage, never matches an absent field, and the grace window ends at its instant', () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'old-key-123' } });
  m.v.share(id, 'ana', 'vic', 'view');
  assert.throws(() => m.v.accepts(id, 'vic', 'key', 'old-key-123'), (e: unknown) => e instanceof VaultError && e.kind === 'denied');
  assert.equal(m.v.accepts(id, 'ana', 'nofield', 'undefined'), false);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'old-key-123'), true);
  m.v.rotate(id, 'ana', { key: 'new-key-456' }, { graceMs: 1000 });
  assert.equal(m.v.accepts(id, 'ana', 'nofield', 'undefined'), false);
  m.adv(999);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'old-key-123'), true);
  m.adv(1);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'old-key-123'), false);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'new-key-456'), true);
});

test('accessToken: only for OAuth 2; a token with no expiry is used as is; the refresh margin is exact', async () => {
  let calls = 0;
  const m = mk({ http: async () => { calls++; return { status: 200, json: { access_token: `fresh${calls}`, expires_in: 3600 } }; } });
  const b = m.v.create('ana', { name: 'b', type: 'bearer', secret: { token: 'tttttttt' } });
  await assert.rejects(m.v.accessToken(b, 'ana'), invalid(/not an OAuth 2 credential/));
  assert.throws(() => m.v.reauthorize(b, 'ana', { accessToken: 'x' }), invalid(/not an OAuth 2 credential/));
  const noExpiry = m.v.create('ana', { name: 'n', type: 'oauth2', secret: oauth({ accessToken: 'forever' }) });
  assert.equal(await m.v.accessToken(noExpiry, 'ana'), 'forever');
  assert.equal(calls, 0);
  // Exactly at the margin (expiry minus 60 s equals now) the token is refreshed; one millisecond earlier it is not.
  const edge = m.v.create('ana', { name: 'e', type: 'oauth2', secret: oauth({ accessToken: 'edge', expiresAt: m.now() + 60_001 }) });
  assert.equal(await m.v.accessToken(edge, 'ana'), 'edge');
  m.adv(1);
  assert.equal(await m.v.accessToken(edge, 'ana'), 'fresh1');
  // A token that is not text is not trusted as one.
  const num = m.v.create('ana', { name: 'num', type: 'oauth2', secret: oauth({ accessToken: 12345 }) });
  assert.equal(await m.v.accessToken(num, 'ana'), 'fresh2');
  const empty = m.v.create('ana', { name: 'empty', type: 'oauth2', secret: oauth({ accessToken: '' }) });
  assert.equal(await m.v.accessToken(empty, 'ana'), 'fresh3');
  // A different margin is honoured.
  const m2 = mk({ refreshSkewMs: 5000, http: async () => ({ status: 200, json: { access_token: 'later' } }) });
  const id = m2.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ accessToken: 'cur', expiresAt: m2.now() + 5001 }) });
  assert.equal(await m2.v.accessToken(id, 'ana'), 'cur');
  m2.adv(1);
  assert.equal(await m2.v.accessToken(id, 'ana'), 'later');
});

test('refresh without an HTTP client says so; the form is built from the stored values', async () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth() });
  await assert.rejects(m.v.accessToken(id, 'ana'), (e: unknown) => e instanceof VaultError && e.kind === 'refresh' && e.message === 'no HTTP client is configured for token requests');
  const seen: { url: string; form: Record<string, string> }[] = [];
  const mk2 = (secret: Record<string, string | number>) => {
    const mm = mk({ http: async (url, form) => { seen.push({ url, form }); return { status: 200, json: { access_token: 'tk' } }; } });
    return { mm, id: mm.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth(secret) }) };
  };
  const cases: [Record<string, string | number>, Record<string, string>][] = [
    [{ scope: 'a b' }, { grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret-xyz', scope: 'a b' }],
    [{ scope: 'a b', refreshToken: 'rt' }, { grant_type: 'refresh_token', refresh_token: 'rt', client_id: 'cid', client_secret: 'csecret-xyz' }],
    [{ refreshToken: '' }, { grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret-xyz' }],
    [{ refreshToken: 12345 }, { grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret-xyz' }],
    [{ scope: '' }, { grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret-xyz' }],
    [{ scope: 42 }, { grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret-xyz' }],
    [{}, { grant_type: 'client_credentials', client_id: 'cid', client_secret: 'csecret-xyz' }],
  ];
  for (const [secret, want] of cases) {
    const { mm, id: cid } = mk2(secret);
    await mm.v.accessToken(cid, 'ana');
    assert.deepEqual(seen.at(-1), { url: 'https://auth.example.com/token', form: want }, JSON.stringify(secret));
  }
});

test('refresh: only a 2xx answer with a real access token is accepted', async () => {
  const answers: { status: number; json: unknown }[] = [];
  const m = mk({ http: async () => answers.shift()! });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth() });
  const tryWith = async (status: number, json: unknown) => {
    m.adv(20 * 60_000);
    answers.push({ status, json });
    return m.v.accessToken(id, 'ana');
  };
  for (const [status, json] of [[200, {}], [200, null], [200, { access_token: '' }], [200, { access_token: 123 }], [199, { access_token: 'x' }], [100, { access_token: 'x' }], [300, { access_token: 'x' }], [500, { access_token: 'x' }], [404, { access_token: 'x' }]] as [number, unknown][]) {
    await assert.rejects(tryWith(status, json), (e: unknown) => e instanceof VaultError && e.kind === 'refresh' && e.message === `could not refresh the token (status ${status})`, `${status} ${JSON.stringify(json)}`);
  }
  assert.equal(await tryWith(200, { access_token: 'a200', expires_in: 1 }), 'a200');
  assert.equal(await tryWith(299, { access_token: 'a299', expires_in: 1 }), 'a299');
  assert.equal(await tryWith(201, { access_token: 'a201' }), 'a201');
});

test('refresh: what the provider sends is stored only when it is well formed', async () => {
  const answers: { status: number; json: unknown }[] = [];
  const m = mk({ http: async () => answers.shift()! });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ accessToken: 'old', refreshToken: 'rt0', expiresAt: m.now() + 1000, scope: 'orig' }) });
  const go = async (json: Record<string, unknown>) => {
    m.adv(24 * 3_600_000);
    m.v.reauthorize(id, 'ana', { accessToken: 'stale', expiresAt: m.now() - 1 });
    answers.push({ status: 200, json });
    const t = await m.v.accessToken(id, 'ana');
    return { t, s: m.v.reveal(id, 'ana') };
  };
  let r = await go({ access_token: 'a1', expires_in: 100, refresh_token: 'rt1', scope: 'new scope' });
  assert.deepEqual([r.t, r.s.expiresAt, r.s.refreshToken, r.s.scope], ['a1', m.now() + 100_000, 'rt1', 'new scope']);
  for (const bad of [0, -5, '60', null, undefined]) {
    r = await go({ access_token: 'a2', expires_in: bad, refresh_token: '', scope: 7 });
    assert.equal(r.s.expiresAt, undefined, `expires_in ${String(bad)}`);
    assert.equal(r.s.refreshToken, 'rt1');
    assert.equal(r.s.scope, 'new scope');
  }
  r = await go({ access_token: 'a3', expires_in: 1, refresh_token: 99 });
  assert.equal(r.s.refreshToken, 'rt1');
  assert.equal(r.s.expiresAt, m.now() + 1000);
  r = await go({ access_token: 'a4', expires_in: 5 });
  assert.equal(r.s.scope, 'new scope');
  r = await go({ access_token: 'a5', scope: '' });
  assert.equal(r.s.scope, '');
});

test('refresh failures: only invalid_grant, invalid_client and unauthorized_client at 400 or 401 need re-authorisation', async () => {
  const run = async (status: number, json: unknown) => {
    const m = mk({ http: async () => ({ status, json }) });
    const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ refreshToken: 'rt' }) });
    const err = await m.v.accessToken(id, 'ana').then(() => null, (e: unknown) => e as VaultError);
    return { err, m, id };
  };
  for (const status of [400, 401]) {
    for (const code of ['invalid_grant', 'invalid_client', 'unauthorized_client']) {
      const { err, m, id } = await run(status, { error: code });
      assert.equal(err!.kind, 'reauth', `${status} ${code}`);
      assert.equal(err!.message, `the provider rejected the refresh (${code}); the connection must be authorised again`);
      assert.equal(m.v.describe(id, 'ana').needsReauth, true);
      assert.deepEqual(m.events.at(-1), { at: m.now(), actor: 'ana', credential: id, action: 'refresh-failed', detail: code });
    }
  }
  for (const [status, json] of [[400, { error: 'invalid_request' }], [400, {}], [400, { error: 7 }], [500, { error: 'invalid_grant' }], [403, { error: 'invalid_grant' }], [503, { error: 'invalid_client' }]] as [number, unknown][]) {
    const { err, m, id } = await run(status, json);
    assert.equal(err!.kind, 'refresh', `${status} ${JSON.stringify(json)}`);
    assert.equal(err!.message, `could not refresh the token (status ${status})`);
    assert.equal(m.v.describe(id, 'ana').needsReauth, false);
    assert.deepEqual(m.events.at(-1), { at: m.now(), actor: 'ana', credential: id, action: 'refresh-failed', detail: `status ${status}` });
  }
});

test('refresh back-off doubles from five seconds, never passes fifteen minutes, and a retry at the instant is allowed', async () => {
  let mode: 'fail' | 'ok' = 'fail';
  const m = mk({ http: async () => (mode === 'fail' ? { status: 503, json: {} } : { status: 200, json: { access_token: 'back', expires_in: 3600 } }) });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth() });
  const wait = async () => {
    const e = await m.v.accessToken(id, 'ana').then(() => null, (x: unknown) => x as VaultError);
    return e;
  };
  const waits: number[] = [];
  for (let i = 0; i < 12; i++) {
    const e = (await wait())!;
    assert.equal(e.kind, 'refresh');
    assert.equal(e.message, `could not refresh the token (status 503)`);
    const blocked = (await wait())!;
    assert.equal(blocked.kind, 'refresh');
    const at = Date.parse(/after (\S+)$/.exec(blocked.message)![1]!);
    assert.match(blocked.message, /^the last refresh failed; trying again after /);
    waits.push(at - m.now());
    m.adv(at - m.now() - 1);
    assert.match(((await wait()) as VaultError).message, /trying again after/);
    m.adv(1);
  }
  assert.deepEqual(waits, [5000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000, 640_000, 900_000, 900_000, 900_000, 900_000]);
  // At the retry instant a call goes out again, and a success clears the back-off.
  mode = 'ok';
  assert.equal(await m.v.accessToken(id, 'ana'), 'back');
});

test('reauthorize stores the new tokens, keeps an old refresh token when none is given, and drops a stale expiry', async () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ refreshToken: 'old-rt', accessToken: 'old', expiresAt: 5 }) });
  m.v.reauthorize(id, 'ana', { accessToken: 'new1' });
  let s = m.v.reveal(id, 'ana');
  assert.deepEqual([s.accessToken, s.refreshToken, s.expiresAt], ['new1', 'old-rt', undefined]);
  m.v.reauthorize(id, 'ana', { accessToken: 'new2', refreshToken: 'new-rt', expiresAt: 0 });
  s = m.v.reveal(id, 'ana');
  assert.deepEqual([s.accessToken, s.refreshToken, s.expiresAt], ['new2', 'new-rt', 0]);
  m.v.reauthorize(id, 'ana', { accessToken: 'new3', refreshToken: '' });
  const last = m.events.at(-1);
  assert.equal(m.v.reveal(id, 'ana').refreshToken, 'new-rt');
  assert.deepEqual(last, { at: m.now(), actor: 'ana', credential: id, action: 'update', detail: 'reauthorized' });
  m.v.share(id, 'ana', 'vic', 'view');
  assert.throws(() => m.v.reauthorize(id, 'vic', { accessToken: 'x' }), kind('denied'));
});

test('rotation: no grace keeps nothing of the old secret; a later rotation keeps the one before it, not older', () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'k', type: 'apiKey', secret: { key: 'key-one-111' } });
  assert.equal(m.v.rotate(id, 'ana', { key: 'key-two-222' }), 2);
  assert.equal(JSON.parse(m.v.rawFor(id)).previous, null);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'key-one-111'), false);
  assert.equal(m.v.rotate(id, 'ana', { key: 'key-three-333' }, { graceMs: 5000 }), 3);
  assert.equal(JSON.parse(m.v.rawFor(id)).previous.until, m.now() + 5000);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'key-two-222'), true);
  assert.equal(m.v.accepts(id, 'ana', 'key', 'key-one-111'), false);
  assert.deepEqual(m.events.filter((e) => e.action === 'rotate').map((e) => e.detail), ['v2', 'v3']);
  m.v.rotate(id, 'ana', { key: 'key-four-444' }, { graceMs: 0 });
  assert.equal(JSON.parse(m.v.rawFor(id)).previous, null);
});

test('due: only what the actor manages, sorted by name, exact on the age and expiry boundaries', () => {
  let t = 5_000_000_000_000;
  const events: AuditEvent[] = [];
  const v = new Vault({ ring: { current: 'k1', keys: { k1: newKey() } }, now: () => t, audit: (e) => events.push(e) });
  const mkc = (name: string, extra: { expiresAt?: number } = {}) => v.create('ana', { name, type: 'bearer', secret: { token: 'tttttttt' }, ...extra });
  const b = mkc('b');
  const a = mkc('a');
  const fresh = mkc('fresh');
  const exp = mkc('exp', { expiresAt: t + 10 * DAY });
  mkc('future', { expiresAt: t + 400 * DAY });
  const gone = mkc('gone');
  v.delete(gone, 'ana');
  v.share(b, 'ana', 'bob', 'use');
  v.share(a, 'ana', 'bob', 'view');
  v.share(exp, 'ana', 'bob', 'view');
  t += 90 * DAY;
  assert.deepEqual(v.due('ana', 90).map((x) => x.name), ['exp']);
  assert.deepEqual(v.due('ana', 90).map((x) => x.reason), ['expired']);
  t += 1;
  assert.deepEqual(v.due('ana', 90).map((x) => `${x.name}:${x.reason}`), ['a:not rotated for 90 days', 'b:not rotated for 90 days', 'exp:expired', 'fresh:not rotated for 90 days', 'future:not rotated for 90 days']);
  assert.deepEqual(v.due('bob', 90), []);
  assert.deepEqual(v.due('ana', 91), [{ id: exp, name: 'exp', reason: 'expired' }]);
  t += 10 * DAY;
  assert.deepEqual(v.due('ana', 1000), [{ id: exp, name: 'exp', reason: 'expired' }]);
  assert.equal(v.due('ana', 1).find((x) => x.id === fresh)!.reason, 'not rotated for 100 days');
});

test('due lists a credential that needs re-authorisation, and the expired reason wins', async () => {
  const m = mk({ http: async () => ({ status: 400, json: { error: 'invalid_grant' } }) });
  const id = m.v.create('ana', { name: 'g', type: 'oauth2', secret: oauth({ refreshToken: 'x' }), expiresAt: m.now() + 500 });
  await assert.rejects(m.v.accessToken(id, 'ana'), kind('reauth'));
  assert.deepEqual(m.v.due('ana', 90), [{ id, name: 'g', reason: 'needs re-authorisation' }]);
  m.adv(500);
  assert.deepEqual(m.v.due('ana', 90), [{ id, name: 'g', reason: 'expired' }]);
});

test('re-sealing moves both the current and the previous value to the current key, once, and audits the count', () => {
  const k1 = newKey();
  const k2 = newKey();
  const ring1 = { current: 'one', keys: { one: k1, two: k2 } };
  const m = mk({ ring: ring1 });
  const a = m.v.create('ana', { name: 'a', type: 'apiKey', secret: { key: 'a-old-key' } });
  m.v.rotate(a, 'ana', { key: 'a-new-key' }, { graceMs: 10_000 });
  const b = m.v.create('ana', { name: 'b', type: 'apiKey', secret: { key: 'b-only-key' } });
  const gone = m.v.create('ana', { name: 'gone', type: 'apiKey', secret: { key: 'gone-key-1' } });
  m.v.delete(gone, 'ana');
  const ring2 = { current: 'two', keys: ring1.keys };
  const v2 = new Vault({ ring: ring2, now: m.now, audit: (e) => m.events.push(e) });
  (v2 as unknown as { rows: unknown }).rows = rowsOf(m.v);
  const before = m.events.length;
  assert.equal(v2.resealAll(), 2);
  const raw = (id: string) => JSON.parse(v2.rawFor(id)) as { sealed: string; previous: { sealed: string; until: number } | null };
  assert.match(raw(a).sealed, /^v1\.two\./);
  assert.match(raw(a).previous!.sealed, /^v1\.two\./);
  assert.match(raw(b).sealed, /^v1\.two\./);
  assert.equal(raw(b).previous, null);
  assert.deepEqual(m.events.slice(before), [{ at: m.now(), actor: 'system', credential: '*', action: 'reseal', detail: '2' }]);
  const snap = [raw(a).sealed, raw(a).previous!.sealed, raw(b).sealed];
  assert.equal(v2.resealAll('ops'), 0);
  assert.deepEqual([raw(a).sealed, raw(a).previous!.sealed, raw(b).sealed], snap);
  assert.equal(m.events.length, before + 1);
  assert.equal(v2.accepts(a, 'ana', 'key', 'a-old-key'), true);
  assert.equal(v2.reveal(b, 'ana').key, 'b-only-key');
  // The actor named by the caller is the one audited.
  const ring3 = { current: 'one', keys: ring1.keys };
  const v3 = new Vault({ ring: ring3, now: m.now, audit: (e) => m.events.push(e) });
  (v3 as unknown as { rows: unknown }).rows = rowsOf(m.v);
  assert.equal(v3.resealAll('ops'), 2);
  assert.equal(m.events.at(-1)!.actor, 'ops');
});

test('redaction: only secret fields, longest first, six characters and up, and unrelated text is untouched', () => {
  const m = mk();
  const id = m.v.create('ana', { name: 'c', type: 'custom', secret: { clientId: 'public-client-id', tokenUrl: 'https://auth.example.com/t', username: 'alice-user', scope: 'read-write', expiresAt: 1700000000000, pass: 'abcdef', longer: 'abcdef-and-more', five: 'abcde', tiny: 'xy' } });
  const keep = 'public-client-id https://auth.example.com/t alice-user read-write 1700000000000 xy abcde Stryker was here';
  assert.equal(m.v.redact('ana', keep), keep);
  assert.equal(m.v.redact('ana', 'p=abcdef-and-more q=abcdef'), 'p=[redacted] q=[redacted]');
  assert.equal(m.v.redact('ana', 'abcdef'), '[redacted]');
  assert.equal(m.v.redact('ana', 'abcde'), 'abcde');
  // Whatever order the credentials were stored in, the longer secret goes first so no tail is left behind.
  for (const order of [['s-short', 's-long'], ['s-long', 's-short']] as const) {
    const m2 = mk();
    const secrets: Record<string, string> = { 's-short': 'secret1', 's-long': 'secret1-extended-tail' };
    for (const n of order) m2.v.create('ana', { name: n, type: 'apiKey', secret: { key: secrets[n]! } });
    assert.equal(m2.v.redact('ana', 'x secret1-extended-tail y secret1 z'), 'x [redacted] y [redacted] z');
  }
  assert.ok(id.length > 0);
});

test('a share to a group is for the group: an actor whose own name looks like the group does not receive it', () => {
  const { v } = mk({ groups: { groupsOf: (a) => (a === 'eve' ? ['ops'] : []) } });
  const id = v.create('ana', { name: 'k', type: 'bearer', secret: { token: 'tttttttt' } });
  v.share(id, 'ana', 'group:ops', 'view');
  assert.equal(v.levelOf(id, 'eve'), 'view');
  assert.equal(v.levelOf(id, 'group:ops'), null);
  assert.throws(() => v.reveal(id, 'group:ops'), kind('missing'));
  assert.deepEqual(v.list('group:ops'), []);
  // A direct share still reaches an ordinary name.
  v.share(id, 'ana', 'ops', 'use');
  assert.equal(v.levelOf(id, 'ops'), 'use');
});
