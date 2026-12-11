import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { InviteGate, NotInvited, NotSignedIn, recordOf } from '../src/invite.ts';

const PROJECT = 'zthr-ai';
const NOW = Date.parse('2026-12-10T20:00:00Z');
const sec = Math.floor(NOW / 1000);

const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
export function idToken(claims: Record<string, unknown>, o: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
  const head = b64({ alg: o.alg ?? 'RS256', kid: o.kid ?? 'k1', typ: 'JWT' });
  const body = b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'uid-1', iat: sec - 60, exp: sec + 3000, email: 'invited@example.com', email_verified: true, ...claims });
  const sig = o.alg === 'none' ? '' : sign('sha256', Buffer.from(`${head}.${body}`), o.key ?? google.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

type Invite = { active: boolean; state?: string; role?: string; areas?: string[] };
function world(invites: Record<string, Invite>) {
  const calls = { jwks: 0, firestore: 0, tokens: [] as string[] };
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('securetoken@system')) {
      calls.jwks++;
      return Response.json({ keys: [{ ...google.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    }
    calls.firestore++;
    calls.tokens.push(String(new Headers(init?.headers).get('authorization')));
    const email = decodeURIComponent(url.split('/access/')[1] ?? '');
    const i = invites[email];
    if (!i) return new Response('{}', { status: 404 });
    const fields: Record<string, unknown> = { active: { booleanValue: i.active } };
    if (i.state) fields['state'] = { stringValue: i.state };
    if (i.role) fields['role'] = { stringValue: i.role };
    if (i.areas) fields['areas'] = { arrayValue: { values: i.areas.map((a) => ({ stringValue: a })) } };
    return Response.json({ fields });
  }) as typeof fetch;
  let now = NOW;
  const gate = new InviteGate({ project: PROJECT, fetch: f, now: () => now, accessToken: async () => 'sa-token' });
  return { gate, calls, tick: (ms: number) => (now += ms) };
}

const bearer = (t: string) => `Bearer ${t}`;

test('an invited, verified person opens the studio reader', async () => {
  const { gate, calls } = world({ 'invited@example.com': { active: true, state: 'active' } });
  assert.equal(await gate.check(bearer(idToken({ email: 'Invited@Example.com' })), 'intent'), 'invited@example.com', 'addresses are compared in lower case');
  assert.deepEqual(calls.tokens, ['Bearer sa-token'], 'the invitation is read with the receiver\'s own service account');
});

test('anything that is not a Google-signed token for this project is not a sign-in', async () => {
  const { gate } = world({ 'invited@example.com': { active: true, state: 'active' } });
  const refused = async (auth: string | undefined, why: string) => assert.rejects(gate.check(auth, 'intent'), NotSignedIn, why);
  await refused(undefined, 'no Authorization header');
  await refused('Basic abc', 'not a bearer token');
  await refused(bearer(idToken({}, { key: stranger.privateKey })), 'signed by a key Google does not publish under that id');
  await refused(bearer(idToken({}, { kid: 'k9' })), 'a key id Google does not publish');
  await refused(bearer(idToken({}, { alg: 'none' }).replace(/\.$/, '.x')), 'alg none is never a sign-in');
  await refused(bearer(idToken({ aud: 'another-project' })), 'a token for another Firebase project');
  await refused(bearer(idToken({ iss: 'https://securetoken.google.com/another-project' })), 'issued for another project');
  await refused(bearer(idToken({ exp: sec - 3600 })), 'expired');
  await refused(bearer(idToken({ email_verified: false })), 'an unverified address');
  await refused(bearer(idToken({ email: undefined })), 'no address at all');
  await refused(bearer(idToken({ sub: undefined })), 'no subject');
});

test('a sign-in without an open invitation to the studio is refused', async () => {
  const { gate } = world({
    'paused@example.com': { active: false, state: 'deactivated' },
    'closed@example.com': { active: false, state: 'offboarded' },
    'cpl-only@example.com': { active: true, state: 'active', areas: ['cpl'] },
    'studio@example.com': { active: true, state: 'active', areas: ['intent'] },
    'admin@example.com': { active: true, state: 'active', role: 'admin', areas: ['cpl'] },
    'new@example.com': { active: true, state: 'invited' },
  });
  for (const email of ['stranger@example.com', 'paused@example.com', 'closed@example.com', 'cpl-only@example.com']) {
    await assert.rejects(gate.check(bearer(idToken({ email })), 'intent'), NotInvited, email);
  }
  for (const email of ['studio@example.com', 'admin@example.com', 'new@example.com']) {
    assert.equal(await gate.check(bearer(idToken({ email })), 'intent'), email);
  }
});

test('keys and invitations are kept briefly, so a pause closes the door within a minute', async () => {
  const invites: Record<string, Invite> = { 'invited@example.com': { active: true, state: 'active' } };
  const { gate, calls, tick } = world(invites);
  const t = bearer(idToken({}));
  await gate.check(t, 'intent');
  await gate.check(t, 'intent');
  assert.equal(calls.jwks, 1, 'Google\'s keys fetched once');
  assert.equal(calls.firestore, 1, 'the invitation read once inside the minute');
  invites['invited@example.com'] = { active: false, state: 'deactivated' };
  tick(61_000);
  await assert.rejects(gate.check(t, 'intent'), NotInvited, 'paused on the People page: refused after the minute');
});

test('a Firestore document reads as the access record the people block decides on', () => {
  assert.deepEqual(recordOf({ active: { booleanValue: true }, state: { stringValue: 'active' }, role: { stringValue: 'admin' }, areas: { arrayValue: { values: [{ stringValue: 'cpl' }] } } }), { active: true, state: 'active', role: 'admin', areas: ['cpl'] });
  assert.deepEqual(recordOf({ active: { stringValue: 'true' } }), { active: false }, 'only a real boolean true is active');
  assert.equal(recordOf(undefined), undefined);
});
