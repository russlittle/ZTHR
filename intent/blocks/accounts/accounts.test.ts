import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Queue } from '../jobs/index.ts';
import { Accounts, REVOKE as REVOKE_KIND, Refused } from './index.ts';

const setup = () => {
  let t = 0;
  const sent: { to: string; purpose: string; link: string }[] = [];
  const log: string[] = [];
  const announced: string[] = [];
  const revoked: string[] = [];
  const a = new Accounts(
    {
      send: async (to, purpose, link) => void sent.push({ to, purpose, link }),
      hash: async (pw) => `h:${pw}`,
      check: async (pw, h) => h === `h:${pw}`,
      record: async (actor, action, target) => void log.push(`${actor} ${action} ${target}`),
      announce: async (e) => void announced.push(e.kind),
      revokeAll: async (id) => void revoked.push(id),
    },
    { now: () => t, baseUrl: 'https://app.example.org/' },
  );
  const tokenOf = (i: number) => sent[i]!.link.split('/').pop()!;
  return { a, sent, log, announced, revoked, tokenOf, tick: (ms: number) => (t += ms) };
};

test('sign-up sends a confirmation; a second sign-up with the same email reveals nothing', async () => {
  const { a, sent, tokenOf } = setup();
  const ana = await a.signUp(' Ana@Example.org ', 'Ana', 'pw-ana-12345');
  assert.equal(ana.email, 'ana@example.org');
  assert.equal(sent[0]!.purpose, 'confirm');
  assert.equal(sent[0]!.link.startsWith('https://app.example.org/confirm/'), true);
  await a.confirm(tokenOf(0));
  assert.equal(ana.emailConfirmed, true);
  await assert.rejects(a.confirm(tokenOf(0)), /not valid/, 'a link works once');
  const again = await a.signUp('ana@example.org', 'Someone', 'other-pw-123');
  assert.notEqual(again.id, ana.id, 'the existing account is not handed to whoever typed its address');
  assert.equal(a.accounts.size, 1);
  assert.equal((await a.signIn('ANA@example.org', 'pw-ana-12345')).id, ana.id);
  await assert.rejects(a.signIn('ana@example.org', 'wrong'), Refused);
});

test('a reset link works once, before it expires, and the request never says whether the email exists', async () => {
  const { a, sent, tokenOf, tick } = setup();
  await a.signUp('ana@example.org', 'Ana', 'old-password-1');
  await a.requestReset('nobody@example.org');
  assert.equal(sent.length, 1, 'nothing sent for an unknown email, and nothing different returned');
  await a.requestReset('ana@example.org');
  tick(3_600_001);
  await assert.rejects(a.reset(tokenOf(1), 'new-password-1'), /expired/);
  await a.requestReset('ana@example.org');
  await a.reset(tokenOf(2), 'new-password-1');
  assert.ok(await a.signIn('ana@example.org', 'new-password-1'));
});

test('invitations bring people into an organisation with a role; they switch between orgs and roles', async () => {
  const { a, sent, tokenOf } = setup();
  const owner = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North campus', owner.id);
  const org2 = a.createOrg('South campus', owner.id);
  await a.invite(owner.id, org.id, 'ben@example.org', 'advisor');
  const ben = await a.accept(tokenOf(1), { name: 'Ben', password: 'ben-pass-123' });
  assert.equal(ben.state, 'active');
  assert.deepEqual(a.rolesIn(ben.id, org.id), ['advisor']);
  await assert.rejects(a.invite(ben.id, org.id, 'cy@example.org', 'admin'), /only an owner or admin/);
  await a.invite(owner.id, org2.id, 'ben@example.org', 'lead');
  await a.accept(tokenOf(sent.length - 1));
  assert.deepEqual(a.choices(ben.id).map((c) => `${c.name}:${c.role}`), ['North campus:advisor', 'South campus:lead']);
  a.switchTo(ben.id, org2.id, 'lead');
  assert.deepEqual(ben.current, { org: org2.id, role: 'lead' });
  assert.throws(() => a.switchTo(ben.id, org.id, 'owner'), /do not hold that role/);
});

test('the lifecycle: deactivate and reactivate; offboarding removes every membership and grant for good', async () => {
  const { a, revoked, log } = setup();
  const owner = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  const org = a.createOrg('North', owner.id);
  a.memberships.push({ org: org.id, account: ben.id, roles: ['advisor'], since: 0 });
  a.deactivate(owner.id, ben.id);
  await assert.rejects(a.signIn('ben@example.org', 'ben-pass-123'), /not active/);
  a.reactivate(owner.id, ben.id);
  await a.offboard(owner.id, ben.id);
  assert.equal(a.rolesIn(ben.id, org.id).length, 0);
  assert.deepEqual(revoked, [ben.id]);
  await assert.rejects(a.signIn('ben@example.org', 'ben-pass-123'), Refused);
  assert.ok(log.includes(`${owner.id} offboard ${ben.id}`));
});

test('acting as someone and break-glass are time-boxed, need a reason, and are recorded, announced and reviewed', async () => {
  const { a, announced, log, tick } = setup();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const ana = await a.signUp('ana@example.org', 'Ana', 'ana-pass-123');
  await assert.rejects(a.elevate('act-as', adm.id, { as: ana.id, reason: 'help', minutes: 30 }), /in a sentence/);
  await assert.rejects(a.elevate('act-as', adm.id, { as: ana.id, reason: 'reproducing ticket 412 about uploads', minutes: 120 }), /at most 1 hour/);
  const e = await a.elevate('act-as', adm.id, { as: ana.id, reason: 'reproducing ticket 412 about uploads', minutes: 30 });
  assert.equal(a.active(adm.id)?.id, e.id);
  tick(30 * 60_000);
  assert.equal(a.active(adm.id), undefined, 'it ends on its own');
  await a.elevate('break-glass', adm.id, { reason: 'production outage, restoring the student table', minutes: 60 });
  assert.deepEqual(announced, ['act-as', 'break-glass']);
  assert.ok(log.some((l) => l.startsWith(`${adm.id} break-glass`)));
  assert.equal(a.toReview().length, 1, 'the ended one waits for review');
});

test('a password reset spends every other reset link for that account', async () => {
  const { a, tokenOf } = setup();
  await a.signUp('ana@example.org', 'Ana', 'old-password-1');
  await a.requestReset('ana@example.org');
  await a.requestReset('ana@example.org');
  await a.reset(tokenOf(2), 'new-password-1');
  await assert.rejects(a.reset(tokenOf(1), 'attacker-pass-1'), /not valid/, 'an older link left in a mailbox does not reset it again');
});

test('an admin cannot make anyone an owner, themselves included', async () => {
  const { a, sent, tokenOf } = setup();
  const owner = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', owner.id);
  await a.invite(owner.id, org.id, 'adm@example.org', 'admin');
  const adm = await a.accept(tokenOf(1), { password: 'admin-pass-1' });
  await assert.rejects(a.invite(adm.id, org.id, 'adm@example.org', 'owner'), /only an owner/);
  assert.equal(sent.length, 2);
  await a.invite(owner.id, org.id, 'co@example.org', 'owner');
});

test('an elevation needs a real length of time, and ends when its holder is deactivated or offboarded', async () => {
  const { a } = setup();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const reason = 'production outage, restoring the student table';
  await assert.rejects(a.elevate('break-glass', adm.id, { reason, minutes: Number.NaN }), Refused);
  await a.elevate('break-glass', adm.id, { reason, minutes: 60 });
  a.deactivate(adm.id, adm.id);
  assert.equal(a.active(adm.id), undefined);
  a.reactivate(adm.id, adm.id);
  await a.elevate('break-glass', adm.id, { reason, minutes: 60 });
  await a.offboard(adm.id, adm.id);
  assert.equal(a.active(adm.id), undefined);
  assert.equal(a.toReview().length, 2, 'both wait for review');
});

test('a sign-up with an address that has an account looks like any sign-up, and tells the owner instead', async () => {
  const { a, sent } = setup();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  const fresh = await a.signUp('ben@example.org', 'Ben', 'pw-ben-12345');
  const again = await a.signUp('ANA@example.org', 'Mallory', 'other-pw-123');
  assert.deepEqual(Object.keys(again).sort(), Object.keys(fresh).sort(), 'the same shape as a new sign-up');
  assert.equal(again.passwordHash, 'h:other-pw-123', 'only the hash of what the caller typed');
  assert.notEqual(again.id, ana.id);
  assert.equal(again.emailConfirmed, false);
  assert.equal(again.name, 'Mallory', 'nothing of the real account shows through');
  assert.equal(a.accounts.size, 2, 'nothing new is kept');
  assert.deepEqual(sent.at(-1), { to: 'ana@example.org', purpose: 'signup-attempt', link: 'https://app.example.org/signin' });
  assert.equal((await a.signIn('ana@example.org', 'pw-ana-12345')).id, ana.id, 'the real account is untouched');
});

test('signing in with an unknown address costs a password check like a known one', async () => {
  let checks = 0;
  const a = new Accounts(
    { send: async () => undefined, hash: async (pw) => `h:${pw}`, check: async (pw, h) => (checks++, h === `h:${pw}`) },
    { baseUrl: 'https://app.example.org' },
  );
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await assert.rejects(a.signIn('ana@example.org', 'wrong'), /do not sign in/);
  assert.equal(checks, 1);
  await assert.rejects(a.signIn('nobody@example.org', 'wrong'), /do not sign in/);
  assert.equal(checks, 2, 'a dummy hash is checked for an unknown address');
  await assert.rejects(a.signIn('nobody@example.org', 'h:'), /do not sign in/, 'and the dummy never signs anyone in');
});

test('links that expire unused are swept, not kept until someone uses them', async () => {
  const { a, tick } = setup();
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await a.requestReset('ana@example.org');
  await a.requestReset('ana@example.org');
  assert.equal(a.sweep(), 0, 'nothing has expired yet');
  tick(3_600_001);
  assert.equal(a.sweep(), 2, 'the two reset links');
  tick(7 * 86_400_000);
  await a.requestReset('ana@example.org');
  assert.equal(a.sweep(), 0, 'making a link swept the expired confirmation on its own');
});

// ---------------------------------------------------------------------------------------------------------------
// Detail: exact records, identifiers, limits and boundaries, and who is and is not affected by each change.
// ---------------------------------------------------------------------------------------------------------------

const DAY = 86_400_000;
const HOUR = 3_600_000;
const REASON = 'production outage, restoring the student table';

/** Like `setup`, but the audit log keeps each entry's detail and the clock can be set as well as moved. */
const rig = () => {
  let t = 0;
  const sent: { to: string; purpose: string; link: string }[] = [];
  const log: { actor: string; action: string; target: string; detail?: Record<string, unknown> }[] = [];
  const announced: { id: string; kind: string; by: string; as?: string }[] = [];
  const a = new Accounts(
    {
      send: async (to, purpose, link) => void sent.push({ to, purpose, link }),
      hash: async (pw) => `h:${pw}`,
      check: async (pw, h) => h === `h:${pw}`,
      record: async (actor, action, target, detail) => void log.push({ actor, action, target, ...(detail ? { detail } : {}) }),
      announce: async (e) => void announced.push({ id: e.id, kind: e.kind, by: e.by, ...(e.as ? { as: e.as } : {}) }),
    },
    { now: () => t, baseUrl: 'https://app.example.org' },
  );
  const tokenOf = (i: number) => sent[i]!.link.split('/').pop()!;
  return { a, sent, log, announced, tokenOf, tick: (ms: number) => (t += ms), at: (ms: number) => void (t = ms) };
};

test('a link that is not one we made is never valid, and a link made for one purpose is not valid for another', async () => {
  const { a, sent, tokenOf } = rig();
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await a.requestReset('ana@example.org');
  await assert.rejects(a.confirm('not-a-token'), /not valid/);
  await assert.rejects(a.reset(tokenOf(0), 'x-new-password'), /not valid/, 'a confirmation link cannot reset a password');
  await assert.rejects(a.confirm(tokenOf(1)), /not valid/, 'a reset link cannot confirm an address');
  assert.equal(sent.length, 2);
  assert.equal((await a.confirm(tokenOf(0))).emailConfirmed, true, 'and the confirmation link still works for its own purpose after being tried elsewhere');
});

test('identifiers are numbered in order with their kind in front', async () => {
  const { a } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  a.grantPlatform('platform', ana.id);
  const org = a.createOrg('North', ana.id);
  const ben = await a.invite(ana.id, org.id, 'ben@example.org', 'advisor');
  const e = await a.elevate('break-glass', ana.id, { reason: REASON, minutes: 10 });
  assert.deepEqual([ana.id, org.id, ben.id, e.id], ['acct_1', 'org_2', 'acct_3', 'elev_4']);
});

test('a new account starts empty: no memberships, no elevations', () => {
  const { a } = rig();
  assert.deepEqual(a.memberships, []);
  assert.deepEqual(a.elevations, []);
  assert.deepEqual(a.closed, [], 'and no closed records');
  assert.deepEqual([...a.accounts.keys(), ...a.orgs.keys()], []);
});

test('sign-up: the name is trimmed, the account starts unconfirmed and active, and the sign-up is recorded', async () => {
  const { a, log, sent } = rig();
  const ana = await a.signUp('ana@example.org', '  Ana Okafor  ', 'pw-ana-12345');
  assert.deepEqual({ ...ana }, { id: 'acct_1', email: 'ana@example.org', name: 'Ana Okafor', state: 'active', emailConfirmed: false, passwordHash: 'h:pw-ana-12345', created: 0 });
  assert.deepEqual(log, [{ actor: 'acct_1', action: 'sign-up', target: 'acct_1' }]);
  assert.equal(sent[0]!.to, 'ana@example.org');
});

test('a repeated sign-up is recorded as an attempt against the real account, with no actor', async () => {
  const { a, log } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  const again = await a.signUp('ana@example.org', 'Mallory', 'x-other-12345');
  assert.equal(again.emailConfirmed, false);
  assert.deepEqual(log.at(-1), { actor: '*', action: 'sign-up-attempt', target: ana.id });
});

test('a confirmation link lasts seven days, exactly', async () => {
  const { a, tokenOf, tick } = rig();
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  tick(7 * DAY);
  assert.equal((await a.confirm(tokenOf(0))).emailConfirmed, true, 'still valid at the last moment');
  await a.signUp('ben@example.org', 'Ben', 'pw-ben-12345');
  tick(7 * DAY + 1);
  await assert.rejects(a.confirm(tokenOf(1)), /expired/);
});

test('a reset link lasts one hour, exactly, and an expired one is not kept', async () => {
  const { a, tokenOf, tick } = rig();
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await a.requestReset('ana@example.org');
  tick(HOUR);
  assert.equal(a.sweep(), 0, 'a link is not swept at the moment it expires');
  assert.equal((await a.reset(tokenOf(1), 'brand-new-pw-1')).passwordHash, 'h:brand-new-pw-1');
});

test('an invitation lasts fourteen days, exactly', async () => {
  const { a, tokenOf, tick } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  await a.invite(own.id, org.id, 'cy@example.org', 'advisor');
  tick(14 * DAY);
  assert.equal((await a.accept(tokenOf(1), { password: 'ben-pass-123' })).state, 'active');
  tick(1);
  await assert.rejects(a.accept(tokenOf(2), { password: 'cy-pass-1234' }), /expired/);
});

test('expired links are swept as new ones are made, but not more than once a minute', async () => {
  // A link expired and still held, a sweep less than a minute ago: making a link does not sweep again.
  const quick = rig();
  await quick.a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await quick.a.requestReset('ana@example.org');
  quick.at(HOUR - 1000);
  assert.equal(quick.a.sweep(), 0);
  quick.tick(2000);
  await quick.a.requestReset('ana@example.org');
  assert.equal(quick.a.sweep(), 1, 'the first reset link had expired, but the last sweep was only two seconds ago');
  // A minute to the millisecond is enough to sweep.
  const exact = rig();
  await exact.a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await exact.a.requestReset('ana@example.org');
  exact.at(HOUR - 1000 + 1);
  assert.equal(exact.a.sweep(), 0);
  exact.tick(60_000);
  await exact.a.requestReset('ana@example.org');
  assert.equal(exact.a.sweep(), 0, 'sixty seconds after the last sweep, making a link swept the expired one');
  // The very first link already counts as swept-never: an old link is cleared without anyone calling sweep.
  const first = rig();
  await first.a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  first.tick(8 * DAY);
  await first.a.requestReset('ana@example.org');
  assert.equal(first.a.sweep(), 0, 'the unused confirmation link went when the reset link was made');
});

test('sign-in refuses an account that has no password yet in the same words as a wrong password', async () => {
  const { a } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  await assert.rejects(a.signIn('ben@example.org', ''), (e: unknown) => e instanceof Refused && e.message === 'that email and password do not sign in');
  await assert.rejects(a.signIn('nobody@example.org', 'x'), (e: unknown) => e instanceof Refused && e.message === 'that email and password do not sign in');
});

test('sign-in tells an invited account to accept, and any other non-active account that it is not active', async () => {
  const { a } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  ana.state = 'invited';
  await assert.rejects(a.signIn('ana@example.org', 'pw-ana-12345'), (e: unknown) => e instanceof Refused && e.message === 'accept your invitation first');
  ana.state = 'deactivated';
  await assert.rejects(a.signIn('ana@example.org', 'pw-ana-12345'), (e: unknown) => e instanceof Refused && e.message === 'this account is not active');
  ana.state = 'offboarded';
  await assert.rejects(a.signIn('ana@example.org', 'pw-ana-12345'), (e: unknown) => e instanceof Refused && e.message === 'this account is not active');
});

test('a reset link is only sent for an active account', async () => {
  const { a, sent } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  a.deactivate(ana.id, ana.id);
  await a.requestReset('ana@example.org');
  assert.equal(sent.length, 1, 'only the confirmation');
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  const before = sent.length;
  await a.requestReset('ben@example.org');
  assert.equal(sent.length, before, 'an invited account has nothing to reset yet');
});

test('resetting one account spends only that account\'s other reset links, and leaves other kinds of link and other people alone', async () => {
  const { a, tokenOf } = rig();
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345'); // 0: ana confirm
  await a.signUp('ben@example.org', 'Ben', 'pw-ben-12345'); // 1: ben confirm
  await a.requestReset('ana@example.org'); // 2
  await a.requestReset('ben@example.org'); // 3
  const done = await a.reset(tokenOf(2), 'new-pass-12345');
  assert.equal(done.emailConfirmed, true, 'a reset link proves control of the address');
  assert.equal((await a.confirm(tokenOf(0))).emailConfirmed, true, 'her own confirmation link is not a reset link');
  assert.equal((await a.reset(tokenOf(3), 'ben-new-pass-1')).passwordHash, 'h:ben-new-pass-1', 'and his reset link still works');
});

test('a password reset is recorded', async () => {
  const { a, log, tokenOf } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await a.requestReset('ana@example.org');
  await a.reset(tokenOf(1), 'new-pass-12345');
  assert.deepEqual(log.at(-1), { actor: ana.id, action: 'password-reset', target: ana.id });
});

test('creating an organisation makes the creator its owner and sets their current role once', async () => {
  const { a } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  const north = a.createOrg('North', ana.id);
  assert.deepEqual(ana.current, { org: north.id, role: 'owner' });
  assert.deepEqual(a.memberships, [{ org: north.id, account: ana.id, roles: ['owner'], since: 0 }]);
  a.createOrg('South', ana.id);
  assert.deepEqual(ana.current, { org: north.id, role: 'owner' }, 'a second organisation does not move them');
  const ghost = a.createOrg('Elsewhere', 'acct_unknown');
  assert.equal(a.rolesIn('acct_unknown', ghost.id)[0], 'owner', 'the membership is made even for an id with no account here');
});

test('who may invite: owners and admins, and a person with several roles needs only one of them', async () => {
  const { a, tokenOf, sent } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  await a.invite(own.id, org.id, 'adm@example.org', 'admin');
  const adm = await a.accept(tokenOf(1), { password: 'admin-pass-1' });
  await a.invite(own.id, org.id, 'adm@example.org', 'advisor');
  await a.accept(tokenOf(sent.length - 1));
  assert.deepEqual(a.rolesIn(adm.id, org.id), ['admin', 'advisor']);
  const cy = await a.invite(adm.id, org.id, 'cy@example.org', 'advisor');
  assert.equal(cy.state, 'invited');
  const stranger = await a.signUp('str@example.org', 'Stranger', 'strange-pass-1');
  await assert.rejects(a.invite(stranger.id, org.id, 'x@example.org', 'advisor'), /only an owner or admin invites people/);
  await assert.rejects(a.invite(adm.id, org.id, 'y@example.org', 'owner'), /only an owner makes someone an owner/);
});

test('an invited person is a new account with no name, no password and an unconfirmed address, and the invitation is recorded', async () => {
  const { a, log } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  const ben = await a.invite(own.id, org.id, ' BEN@example.org ', 'advisor');
  assert.deepEqual({ ...ben }, { id: 'acct_3', email: 'ben@example.org', name: '', state: 'invited', emailConfirmed: false, created: 0 });
  assert.deepEqual(log.at(-1), { actor: own.id, action: 'invite', target: ben.id, detail: { org: org.id, role: 'advisor' } });
  const again = await a.invite(own.id, org.id, 'ben@example.org', 'lead');
  assert.equal(again, ben, 'inviting an address that already has an account reuses it');
});

test('accepting: an invitee must choose a password, takes the name given or else their address, and becomes active and confirmed', async () => {
  const { a, tokenOf } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  await assert.rejects(a.accept(tokenOf(1), { name: 'Ben' }), /choose a password to accept/);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  const ben = await a.accept(tokenOf(2), { name: '  Ben Ito  ', password: 'ben-pass-123' });
  assert.deepEqual([ben.name, ben.state, ben.emailConfirmed, ben.passwordHash], ['Ben Ito', 'active', true, 'h:ben-pass-123']);
  await a.invite(own.id, org.id, 'cy@example.org', 'advisor');
  assert.equal((await a.accept(tokenOf(3), { password: 'cy-pass-1234' })).name, 'cy@example.org', 'no name given');
  await a.invite(own.id, org.id, 'di@example.org', 'advisor');
  assert.equal((await a.accept(tokenOf(4), { name: '   ', password: 'di-pass-1234' })).name, 'di@example.org', 'a blank name is no name');
});

test('accepting an invitation into an organisation the person already belongs to adds the role once, in one membership', async () => {
  const { a, tokenOf, sent } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  const south = a.createOrg('South', own.id);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  const ben = await a.accept(tokenOf(1), { password: 'ben-pass-123' });
  assert.deepEqual(ben.current, { org: org.id, role: 'advisor' });
  await a.invite(own.id, org.id, 'ben@example.org', 'lead');
  await a.accept(tokenOf(sent.length - 1));
  await a.invite(own.id, org.id, 'ben@example.org', 'lead');
  await a.accept(tokenOf(sent.length - 1));
  assert.deepEqual(a.memberships.filter((m) => m.account === ben.id).map((m) => [m.org, m.roles]), [[org.id, ['advisor', 'lead']]]);
  await a.invite(own.id, south.id, 'ben@example.org', 'viewer');
  await a.accept(tokenOf(sent.length - 1));
  assert.deepEqual(ben.current, { org: org.id, role: 'advisor' }, 'joining another organisation does not change the one in use');
  assert.equal(a.memberships.filter((m) => m.account === ben.id).length, 2);
});

test('accepting an invitation sent to an account that was closed is refused', async () => {
  const { a, tokenOf } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  await a.offboard(own.id, ben.id);
  await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  await assert.rejects(a.accept(tokenOf(2), { password: 'ben-pass-123' }), (e: unknown) => e instanceof Refused && e.message === 'this account was closed');
  assert.deepEqual(a.rolesIn(ben.id, org.id), []);
  assert.equal(ben.state, 'offboarded');
});

test('the top-bar choices name each organisation, or fall back to its id when it is not known', () => {
  const { a } = rig();
  a.memberships.push({ org: 'org_gone', account: 'acct_9', roles: ['advisor', 'lead'], since: 0 });
  assert.deepEqual(a.choices('acct_9'), [{ org: 'org_gone', name: 'org_gone', role: 'advisor' }, { org: 'org_gone', name: 'org_gone', role: 'lead' }]);
  assert.deepEqual(a.choices('acct_nobody'), []);
});

test('deactivate and reactivate: only from the right state, with the new state and a record', async () => {
  const { a, log } = rig();
  const ana = await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  const ben = await a.signUp('ben@example.org', 'Ben', 'pw-ben-12345');
  assert.throws(() => a.deactivate(ana.id, 'acct_nobody'), /only an active account can be deactivated/);
  assert.throws(() => a.reactivate(ana.id, ana.id), /only a deactivated account can be reactivated/, 'active accounts are not reactivated');
  assert.throws(() => a.reactivate(ana.id, 'acct_nobody'), /only a deactivated account can be reactivated/);
  a.deactivate(ana.id, ben.id);
  assert.equal(ben.state, 'deactivated');
  assert.throws(() => a.deactivate(ana.id, ben.id), /only an active account can be deactivated/, 'twice is refused');
  a.reactivate(ana.id, ben.id);
  assert.equal(ben.state, 'active');
  assert.equal((await a.signIn('ben@example.org', 'pw-ben-12345')).id, ben.id);
  ben.state = 'invited';
  assert.throws(() => a.deactivate(ana.id, ben.id), /only an active account/);
  assert.throws(() => a.reactivate(ana.id, ben.id), /only a deactivated account/);
  assert.deepEqual(log.filter((l) => l.action === 'deactivate' || l.action === 'reactivate'), [
    { actor: ana.id, action: 'deactivate', target: ben.id },
    { actor: ana.id, action: 'reactivate', target: ben.id },
  ]);
});

test('offboarding: an unknown account is refused, and only that person\'s memberships, links and passwords go', async () => {
  const { a, tokenOf } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  const org = a.createOrg('North', own.id);
  a.createOrg('South', ben.id);
  a.memberships.push({ org: org.id, account: ben.id, roles: ['advisor'], since: 0 });
  await a.requestReset('ben@example.org');
  await a.requestReset('own@example.org');
  await assert.rejects(a.offboard(own.id, 'acct_nobody'), /no such account/);
  const keptElsewhere = a.memberships.filter((m) => m.account !== ben.id).length;
  await a.offboard(own.id, ben.id);
  assert.equal(ben.state, 'offboarded');
  assert.equal(ben.passwordHash, undefined);
  assert.equal(ben.current, undefined);
  assert.equal(a.memberships.some((m) => m.account === ben.id), false);
  assert.equal(a.memberships.length, keptElsewhere, 'nobody else lost anything');
  await assert.rejects(a.reset(tokenOf(2), 'x-new-password'), /not valid/, 'his reset link is gone');
  assert.equal((await a.reset(tokenOf(3), 'owner-new-pass-1')).passwordHash, 'h:owner-new-pass-1', 'the owner\'s reset link is not');
});

test('offboarding removes the first membership in the list too', async () => {
  const { a } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  assert.equal(a.memberships[0]!.account, own.id);
  await a.offboard(own.id, own.id);
  assert.deepEqual(a.rolesIn(own.id, org.id), []);
  assert.deepEqual(a.memberships, []);
});

test('everything works without the optional hooks (record, announce, revoke)', async () => {
  const a = new Accounts({ send: async () => undefined, hash: async (pw) => `h:${pw}`, check: async (pw, h) => h === `h:${pw}` }, { baseUrl: 'https://app.example.org' });
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  await a.signUp('own@example.org', 'Again', 'owner-pass-2');
  await a.requestReset('own@example.org');
  const org = a.createOrg('North', own.id);
  const ben = await a.invite(own.id, org.id, 'ben@example.org', 'advisor');
  const cy = await a.signUp('cy@example.org', 'Cy', 'cy-pass-12345');
  a.grantPlatform('platform', own.id);
  a.grantPlatform('platform', cy.id);
  a.revokePlatform('platform', cy.id);
  a.deactivate(own.id, own.id);
  a.reactivate(own.id, own.id);
  await a.elevate('act-as', own.id, { as: cy.id, reason: REASON, minutes: 5 });
  await a.offboard(own.id, ben.id);
  assert.equal(ben.state, 'offboarded');
});

test('the audit log has one entry for each change worth recording, with the detail an auditor needs', async () => {
  const { a, log, tokenOf, tick } = rig();
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  const org = a.createOrg('North', own.id);
  a.grantPlatform('platform', own.id);
  await a.invite(own.id, org.id, 'cy@example.org', 'advisor');
  a.deactivate(own.id, ben.id);
  a.reactivate(own.id, ben.id);
  const act = await a.elevate('act-as', own.id, { as: ben.id, reason: `  ${REASON}  `, minutes: 20 });
  const bg = await a.elevate('break-glass', own.id, { reason: REASON, minutes: 5 });
  await a.offboard(own.id, ben.id);
  tick(0);
  assert.deepEqual(log, [
    { actor: 'acct_1', action: 'sign-up', target: 'acct_1' },
    { actor: 'acct_2', action: 'sign-up', target: 'acct_2' },
    { actor: 'platform', action: 'grant-platform', target: 'acct_1' },
    { actor: 'acct_1', action: 'invite', target: 'acct_4', detail: { org: 'org_3', role: 'advisor' } },
    { actor: 'acct_1', action: 'deactivate', target: 'acct_2' },
    { actor: 'acct_1', action: 'reactivate', target: 'acct_2' },
    { actor: 'acct_1', action: 'act-as', target: 'acct_2', detail: { reason: REASON, until: 20 * 60_000 } },
    { actor: 'acct_1', action: 'break-glass', target: '*', detail: { reason: REASON, until: 5 * 60_000 } },
    { actor: 'acct_1', action: 'offboard', target: 'acct_2' },
  ]);
  assert.equal(tokenOf(0).length > 20, true);
  assert.deepEqual([act.id, bg.id], ['elev_5', 'elev_6']);
});

test('an elevation needs a real reason: fifteen characters once trimmed, no fewer', async () => {
  const { a } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  await assert.rejects(a.elevate('break-glass', adm.id, { reason: '12345678901234', minutes: 5 }), /write the reason in a sentence/);
  await assert.rejects(a.elevate('break-glass', adm.id, { reason: `   ${'x'.repeat(10)}   `, minutes: 5 }), /write the reason in a sentence/);
  const e = await a.elevate('break-glass', adm.id, { reason: '  123456789012345  ', minutes: 5 });
  assert.equal(e.reason, '123456789012345', 'kept without the spaces around it');
});

test('an elevation lasts from one minute up to one hour (acting as) or four hours (break-glass), no more, no less', async () => {
  const { a } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const ana = await a.signUp('ana@example.org', 'Ana', 'ana-pass-123');
  const act = (minutes: number) => a.elevate('act-as', adm.id, { as: ana.id, reason: REASON, minutes });
  const glass = (minutes: number) => a.elevate('break-glass', adm.id, { reason: REASON, minutes });
  for (const m of [0, -5, 0.5, Number.POSITIVE_INFINITY, 61, 240]) await assert.rejects(act(m), (e: unknown) => e instanceof Refused && e.message === 'act-as lasts at most 1 hour', `act-as ${m}`);
  for (const m of [0, -5, 0.5, Number.NaN, 241, 1000]) await assert.rejects(glass(m), (e: unknown) => e instanceof Refused && e.message === 'break-glass lasts at most 4 hours', `break-glass ${m}`);
  assert.equal((await act(1)).until, 60_000);
  assert.equal((await act(60)).until, 60 * 60_000);
  assert.equal((await glass(1)).until, 60_000);
  assert.equal((await glass(61)).until, 61 * 60_000);
  assert.equal((await glass(240)).until, 240 * 60_000);
});

test('acting as someone needs a named, existing person who is not yourself; break-glass needs no one', async () => {
  const { a } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const ana = await a.signUp('ana@example.org', 'Ana', 'ana-pass-123');
  const named = (e: unknown) => e instanceof Refused && e.message === 'name the person to act as';
  await assert.rejects(a.elevate('act-as', adm.id, { reason: REASON, minutes: 5 }), named);
  await assert.rejects(a.elevate('act-as', adm.id, { as: '', reason: REASON, minutes: 5 }), named);
  await assert.rejects(a.elevate('act-as', adm.id, { as: 'acct_nobody', reason: REASON, minutes: 5 }), named);
  await assert.rejects(a.elevate('act-as', adm.id, { as: adm.id, reason: REASON, minutes: 5 }), (e: unknown) => e instanceof Refused && e.message === 'you cannot act as yourself');
  const act = await a.elevate('act-as', adm.id, { as: ana.id, reason: REASON, minutes: 5 });
  assert.deepEqual([act.kind, act.by, act.as, act.from, act.until, act.ended], ['act-as', adm.id, ana.id, 0, 5 * 60_000, undefined]);
  const glass = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 5 });
  assert.equal('as' in glass, false, 'no one is acted as');
  await assert.rejects(a.elevate('break-glass', adm.id, { as: adm.id, reason: REASON, minutes: 5 }), /cannot act as yourself/);
  assert.equal((await a.elevate('break-glass', adm.id, { as: 'acct_nobody', reason: REASON, minutes: 5 })).as, 'acct_nobody', 'break-glass names no one to act as, and one named is only recorded');
});

test('an elevation is announced when it starts', async () => {
  const { a, announced } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const ana = await a.signUp('ana@example.org', 'Ana', 'ana-pass-123');
  const e = await a.elevate('act-as', adm.id, { as: ana.id, reason: REASON, minutes: 5 });
  assert.deepEqual(announced, [{ id: e.id, kind: 'act-as', by: adm.id, as: ana.id }]);
});

test('only the holder\'s own elevation is in force for them; an expired or ended one is not', async () => {
  const { a, tick } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const ana = await a.signUp('ana@example.org', 'Ana', 'ana-pass-123');
  const e = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 10 });
  assert.equal(a.active(ana.id), undefined, 'someone else is not elevated');
  assert.equal(a.active(adm.id), e);
  tick(10 * 60_000 - 1);
  assert.equal(a.active(adm.id), e, 'one millisecond left');
  tick(1);
  assert.equal(a.active(adm.id), undefined, 'at its end time it is over');
});

test('ending an elevation: now, once, only that one', async () => {
  const { a, tick } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  const first = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 30 });
  const second = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 30 });
  tick(1000);
  a.end(first.id);
  assert.deepEqual([first.ended, second.ended], [1000, undefined]);
  tick(1000);
  a.end(first.id);
  assert.equal(first.ended, 1000, 'ending it again does not move the time');
  a.end('elev_nobody');
  assert.equal(second.ended, undefined);
  assert.equal(a.active(adm.id), second);
});

test('deactivating or offboarding a person ends what they hold and what is acted as them, and nobody else\'s', async () => {
  const { a, tick } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  const ana = await a.signUp('ana@example.org', 'Ana', 'ana-pass-123');
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  a.grantPlatform('platform', adm.id);
  a.grantPlatform('platform', ana.id);
  a.grantPlatform('platform', ben.id);
  const byAna = await a.elevate('break-glass', ana.id, { reason: REASON, minutes: 30 });
  const asAna = await a.elevate('act-as', adm.id, { as: ana.id, reason: REASON, minutes: 30 });
  const unrelated = await a.elevate('act-as', adm.id, { as: ben.id, reason: REASON, minutes: 30 });
  const byBen = await a.elevate('break-glass', ben.id, { reason: REASON, minutes: 30 });
  const lapsed = await a.elevate('break-glass', ana.id, { reason: REASON, minutes: 1 });
  const early = await a.elevate('break-glass', ana.id, { reason: REASON, minutes: 30 });
  a.end(early.id);
  tick(60_000);
  const atLapse = await a.elevate('break-glass', ana.id, { reason: REASON, minutes: 1 });
  tick(60_000);
  assert.equal(atLapse.until, 120_000);
  a.deactivate(adm.id, ana.id);
  assert.deepEqual([byAna.ended, asAna.ended], [120_000, 120_000]);
  assert.deepEqual([unrelated.ended, byBen.ended], [undefined, undefined]);
  assert.equal(lapsed.ended, undefined, 'one that ran out by itself is not marked ended');
  assert.equal(atLapse.ended, undefined, 'nor one that runs out at this very moment');
  assert.equal(early.ended, 0, 'one already ended keeps its time');
  await a.offboard(adm.id, ben.id);
  assert.deepEqual([unrelated.ended, byBen.ended], [120_000, 120_000]);
});

test('elevations waiting for review are those that have ended or run out, oldest first', async () => {
  const { a, tick, at } = rig();
  const adm = await a.signUp('adm@example.org', 'Admin', 'admin-pass-1');
  a.grantPlatform('platform', adm.id);
  at(5000);
  const later = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 1 });
  at(1000);
  const earlier = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 1 });
  at(2000);
  const open = await a.elevate('break-glass', adm.id, { reason: REASON, minutes: 30 });
  assert.deepEqual(a.toReview(), [], 'all still running');
  at(5000 + 60_000);
  assert.deepEqual(a.toReview().map((e) => e.id), [earlier.id, later.id], 'oldest first, and the one still running is not listed');
  assert.equal(a.elevations[0], later, 'listing does not reorder the record');
  tick(1);
  a.end(open.id);
  assert.deepEqual(a.toReview().map((e) => e.id), [earlier.id, open.id, later.id]);
});

test('a password can be reset without the optional audit hook', async () => {
  const links: string[] = [];
  const a = new Accounts({ send: async (_to, _purpose, link) => void links.push(link), hash: async (pw) => `h:${pw}`, check: async (pw, h) => h === `h:${pw}` }, { baseUrl: 'https://app.example.org' });
  await a.signUp('ana@example.org', 'Ana', 'pw-ana-12345');
  await a.requestReset('ana@example.org');
  const done = await a.reset(links[1]!.split('/').pop()!, 'new-pass-12345');
  assert.equal(done.passwordHash, 'h:new-pass-12345');
});

// ---------------------------------------------------------------- a verified identity: no passwords, no links

const people = () => {
  const r = rig();
  r.a.restore('org', [
    { email: 'Own@Example.org', name: 'Owner', state: 'active', roles: ['owner'], since: 1 },
    { email: 'adm@example.org', name: 'Admin', state: 'active', roles: ['admin'], since: 2, invitedBy: 'own@example.org' },
    { email: 'mem@example.org', name: 'Member', state: 'active', roles: ['member'], since: 3 },
    { email: 'new@example.org', name: 'New', state: 'invited', roles: ['member'], since: 4 },
    { email: 'off@example.org', name: 'Paused admin', state: 'deactivated', roles: ['admin'], since: 5 },
    { email: 'gone@example.org', name: 'Gone', state: 'offboarded', roles: ['member'], since: 6 },
  ]);
  const id = (e: string) => r.a.byEmail(e)!.id;
  return { ...r, id };
};
const refused = (why: string) => (e: unknown) => e instanceof Refused && e.message === why;

test('restore and rows carry an organisation to and from a store; a closed account is kept as a record', () => {
  const { a, id } = people();
  assert.equal(a.byEmail('own@example.org')!.email, 'own@example.org', 'addresses are kept in one form');
  assert.equal(a.byEmail('new@example.org')!.emailConfirmed, false, 'an invitation not yet taken is not confirmed');
  assert.equal(a.byEmail('mem@example.org')!.emailConfirmed, true);
  assert.equal(a.byEmail('mem@example.org')!.created, 3);
  assert.ok([...a.accounts.keys()].every((k) => /^acct_\d+$/.test(k)), 'restored accounts take ids like any other');
  assert.deepEqual(a.rolesIn(id('gone@example.org'), 'org'), [], 'a closed account belongs nowhere');
  assert.deepEqual(a.memberships.find((m) => m.account === id('adm@example.org')), { org: 'org', account: id('adm@example.org'), roles: ['admin'], since: 2, invitedBy: 'own@example.org' });
  assert.equal('invitedBy' in a.memberships.find((m) => m.account === id('mem@example.org'))!, false);
  assert.deepEqual(a.rows('org'), [
    { email: 'own@example.org', name: 'Owner', state: 'active', roles: ['owner'], since: 1 },
    { email: 'adm@example.org', name: 'Admin', state: 'active', roles: ['admin'], since: 2, invitedBy: 'own@example.org' },
    { email: 'mem@example.org', name: 'Member', state: 'active', roles: ['member'], since: 3 },
    { email: 'new@example.org', name: 'New', state: 'invited', roles: ['member'], since: 4 },
    { email: 'off@example.org', name: 'Paused admin', state: 'deactivated', roles: ['admin'], since: 5 },
    { email: 'gone@example.org', name: 'Gone', state: 'offboarded', roles: [], since: 6 },
  ]);
  assert.deepEqual(a.rows('elsewhere'), [], 'an organisation lists only its own people: nobody closed in another is named here');
  const row = a.rows('org')[0]!;
  (row.roles as string[]).push('x');
  assert.deepEqual(a.rolesIn(id('own@example.org'), 'org'), ['owner'], 'rows are copies');
  assert.throws(() => a.restore('org', [{ email: ' MEM@example.org', name: 'Again', state: 'active', roles: [], since: 9 }]), refused('mem@example.org is listed twice'));
});

test('inviteVerified: an active owner or admin offers a person a membership with a role, which they accept after their first sign-in', () => {
  const { a, id, log, tick } = people();
  tick(50);
  const p = a.inviteVerified(id('adm@example.org'), 'org', ' Pat@Example.org ', 'member', '  Pat  ');
  assert.match(p.id, /^acct_\d+$/);
  assert.deepEqual({ ...p, id: '' }, { id: '', email: 'pat@example.org', name: 'Pat', state: 'invited', emailConfirmed: false, created: 50 });
  assert.deepEqual(a.memberships.at(-1), { org: 'org', account: p.id, roles: ['member'], since: 50, invitedBy: id('adm@example.org'), offered: true }, 'a new address is offered the membership too');
  assert.deepEqual(a.rows('org').find((r) => r.email === 'pat@example.org'), { email: 'pat@example.org', name: 'Pat', state: 'invited', roles: ['member'], since: 50, invitedBy: 'adm@example.org' });
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'invite', target: p.id, detail: { org: 'org', role: 'member' } });
  assert.equal(a.inviteVerified(id('own@example.org'), 'org', 'quin@example.org', 'owner', ' ').name, 'quin@example.org', 'no name: the address');
  // Someone with an account in one organisation is added to another without a new account.
  a.memberships.push({ org: 'org2', account: id('own@example.org'), roles: ['owner'], since: 0 });
  const other = a.inviteVerified(id('own@example.org'), 'org2', 'mem@example.org', 'member', 'ignored');
  assert.equal(other.id, id('mem@example.org'));
  assert.equal(other.name, 'Member');
  assert.equal(a.accounts.size, 8);
});

test('inviteVerified refuses: not an active manager, owners only by owners, themselves, closed, already a member, not an address', () => {
  const { a, id } = people();
  assert.throws(() => a.inviteVerified(id('mem@example.org'), 'org', 'x@example.org', 'member', 'X'), refused('only an owner or admin manages people'));
  assert.throws(() => a.inviteVerified(id('off@example.org'), 'org', 'x@example.org', 'member', 'X'), refused('only an active account manages people'));
  assert.throws(() => a.inviteVerified(id('new@example.org'), 'org', 'x@example.org', 'member', 'X'), refused('only an active account manages people'));
  assert.throws(() => a.inviteVerified('acct_nobody', 'org', 'x@example.org', 'member', 'X'), refused('only an active account manages people'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'other', 'x@example.org', 'member', 'X'), refused('only an owner or admin manages people'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'x@example.org', 'owner', 'X'), refused('only an owner makes someone an owner'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'ADM@example.org', 'admin', 'Me'), refused('nobody changes their own access'));
  assert.throws(() => a.inviteVerified(id('own@example.org'), 'elsewhere', 'own@example.org', 'admin', 'Me'), refused('only an owner or admin manages people'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'gone@example.org', 'member', 'G'), refused('this account was closed'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'new@example.org', 'admin', 'N'), refused('already a member: change their role instead'));
  for (const bad of ['', 'x', 'x@', '@example.org', 'x@example', 'a b@example.org', 'x@example.', 'x@.org', 'x@@example.org', 'x@example..org', 'x@example.org@x', 'x@example.org x'])
    assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', bad, 'member', 'X'), refused('give an email address'), bad);
  assert.equal(a.inviteVerified(id('adm@example.org'), 'org', 'x@mail.example.org', 'member', 'X').email, 'x@mail.example.org');
  assert.equal(a.accounts.size, 7, 'only the last was added');
});

test('inviteVerified works without the audit hook', () => {
  const a = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  a.restore('org', [{ email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 }]);
  const adm = a.byEmail('adm@example.org')!.id;
  const p = a.inviteVerified(adm, 'org', 'p@example.org', 'member', 'P');
  a.setRole(adm, 'org', p.id, 'admin');
  a.pause(adm, 'org', p.id);
  a.resume(adm, 'org', p.id);
  assert.equal(a.signInVerified('p@example.org', true).state, 'active');
  a.join(p.id, 'org');
  assert.deepEqual(a.rolesIn(p.id, 'org'), ['admin']);
  a.inviteVerified(adm, 'org', 'q@example.org', 'member', 'Q');
  assert.equal(a.signInVerified('q@example.org', true).state, 'active', 'a first sign-in needs no hook');
});

test('signInVerified: only a verified, invited address; the first sign-in makes the invitation active', () => {
  const { a, id, log } = people();
  assert.throws(() => a.signInVerified('new@example.org', false), refused('that address is not verified'));
  assert.equal(a.byEmail('new@example.org')!.state, 'invited');
  assert.throws(() => a.signInVerified('who@example.org', true), refused('that address is not invited'));
  const n = a.signInVerified(' NEW@example.org', true);
  assert.equal(n.state, 'active');
  assert.equal(n.emailConfirmed, true);
  assert.deepEqual(log.at(-1), { actor: id('new@example.org'), action: 'first-sign-in', target: id('new@example.org') });
  assert.equal(a.signInVerified('new@example.org', true).id, n.id);
  assert.equal(log.filter((l) => l.action === 'first-sign-in').length, 1, 'recorded once');
  assert.throws(() => a.signInVerified('off@example.org', true), refused('this account is not active'));
  assert.throws(() => a.signInVerified('gone@example.org', true), refused('this account is not active'));
});

test('setRole: a manager replaces another member’s role; owners only by owners; never their own', () => {
  const { a, id, log } = people();
  a.setRole(id('adm@example.org'), 'org', id('mem@example.org'), 'admin');
  assert.deepEqual(a.rolesIn(id('mem@example.org'), 'org'), ['admin']);
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'set-role', target: id('mem@example.org'), detail: { org: 'org', role: 'admin' } });
  assert.throws(() => a.setRole(id('adm@example.org'), 'org', id('mem@example.org'), 'owner'), refused('only an owner makes someone an owner'));
  a.setRole(id('own@example.org'), 'org', id('mem@example.org'), 'owner');
  assert.deepEqual(a.rolesIn(id('mem@example.org'), 'org'), ['owner']);
  assert.throws(() => a.setRole(id('adm@example.org'), 'org', id('adm@example.org'), 'owner'), refused('nobody changes their own access'));
  assert.throws(() => a.setRole(id('new@example.org'), 'org', id('new@example.org'), 'admin'), refused('only an active account manages people'));
  assert.throws(() => a.setRole(id('adm@example.org'), 'org', id('gone@example.org'), 'admin'), refused('not a member here'));
  assert.throws(() => a.setRole(id('adm@example.org'), 'org', 'acct_nobody', 'admin'), refused('not a member here'));
  a.memberships.push({ org: 'org2', account: id('gone@example.org'), roles: ['member'], since: 0 });
  assert.throws(() => a.setRole(id('adm@example.org'), 'org', id('gone@example.org'), 'admin'), refused('not a member here'), 'a membership elsewhere is not one here');
  assert.equal(log.filter((l) => l.action === 'set-role').length, 2);
});

test('pause and resume: an invited or active member, by a manager, never themselves; recorded', () => {
  const { a, id, log } = people();
  const row = (e: string) => a.rows('org').find((r) => r.email === e)!;
  a.pause(id('adm@example.org'), 'org', id('new@example.org'));
  assert.equal(row('new@example.org').state, 'deactivated', 'an invitation not yet taken can be paused');
  assert.equal(a.byEmail('new@example.org')!.state, 'invited', 'the membership is paused, not the account');
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'pause', target: id('new@example.org'), detail: { org: 'org' } });
  a.pause(id('adm@example.org'), 'org', id('mem@example.org'));
  assert.equal(row('mem@example.org').state, 'deactivated');
  assert.deepEqual(a.rolesIn(id('mem@example.org'), 'org'), []);
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'pause', target: id('mem@example.org'), detail: { org: 'org' } });
  assert.throws(() => a.pause(id('adm@example.org'), 'org', id('mem@example.org')), refused('already paused here'));
  assert.throws(() => a.pause(id('mem@example.org'), 'org', id('adm@example.org')), refused('only an active account manages people'));
  assert.throws(() => a.pause(id('adm@example.org'), 'org', id('adm@example.org')), refused('nobody changes their own access'));
  assert.throws(() => a.pause(id('adm@example.org'), 'org', id('gone@example.org')), refused('not a member here'));
  a.resume(id('adm@example.org'), 'org', id('mem@example.org'));
  assert.equal(row('mem@example.org').state, 'active');
  assert.deepEqual(a.rolesIn(id('mem@example.org'), 'org'), ['member']);
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'resume', target: id('mem@example.org'), detail: { org: 'org' } });
  assert.throws(() => a.resume(id('adm@example.org'), 'org', id('mem@example.org')), refused('not paused here'));
  assert.throws(() => a.resume(id('off@example.org'), 'org', id('new@example.org')), refused('only an active account manages people'));
  assert.throws(() => a.resume(id('adm@example.org'), 'org', id('gone@example.org')), refused('not a member here'));
  assert.throws(() => a.resume(id('adm@example.org'), 'other', id('new@example.org')), refused('only an owner or admin manages people'));
  assert.equal(a.signInVerified('new@example.org', true).state, 'active', 'an offer never accepted shuts nobody out, paused or not');
  assert.deepEqual(a.rolesIn(id('new@example.org'), 'org'), [], 'and grants nothing');
  a.resume(id('adm@example.org'), 'org', id('off@example.org'));
  assert.equal(a.byEmail('off@example.org')!.state, 'active');
  assert.equal(row('off@example.org').state, 'active', 'a person kept as paused is resumed by their organisation');
  assert.deepEqual(a.rolesIn(id('off@example.org'), 'org'), ['admin']);
});

test('close: a manager closes another member here; the record is kept and the door stays closed', async () => {
  const { a, id, log } = people();
  await a.close(id('adm@example.org'), 'org', id('mem@example.org'));
  assert.equal(a.byEmail('mem@example.org')!.state, 'active', 'closing the account itself is the platform\'s, even from its last organisation');
  assert.deepEqual(a.rows('org').find((r) => r.email === 'mem@example.org'), { email: 'mem@example.org', name: 'Member', state: 'offboarded', roles: [], since: 3 });
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'close', target: id('mem@example.org'), detail: { org: 'org' } });
  await assert.rejects(a.close(id('adm@example.org'), 'org', id('mem@example.org')), refused('not a member here'));
  await assert.rejects(a.close(id('adm@example.org'), 'org', id('adm@example.org')), refused('nobody changes their own access'));
  await assert.rejects(a.close(id('new@example.org'), 'org', id('adm@example.org')), refused('only an active account manages people'));
  assert.throws(() => a.resume(id('adm@example.org'), 'org', id('mem@example.org')), refused('not a member here'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'mem@example.org', 'member', 'M'), refused('this account was closed'));
  assert.throws(() => a.signInVerified('mem@example.org', true), refused('this account is not active'));
  assert.equal(a.byEmail('adm@example.org')!.state, 'active');
});

// ---------------------------------------------------------------- several organisations: authority stays in its own

/** The people rig with a second organisation: own@ owns it, and mem@ and new@ belong to it as well. */
const twoOrgs = () => {
  const r = people();
  const { a, id } = r;
  a.memberships.push({ org: 'org2', account: id('own@example.org'), roles: ['owner'], since: 10 });
  a.memberships.push({ org: 'org2', account: id('mem@example.org'), roles: ['lead'], since: 11 });
  a.memberships.push({ org: 'org2', account: id('new@example.org'), roles: ['member'], since: 12 });
  return r;
};

test('an organisation lists only the people closed in it, never those closed in another', async () => {
  const { a, id } = twoOrgs();
  a.memberships.push({ org: 'org2', account: id('adm@example.org'), roles: ['admin'], since: 13 });
  await a.close(id('adm@example.org'), 'org', id('off@example.org'));
  assert.equal(a.byEmail('off@example.org')!.state, 'active', 'their one organisation closed them: the membership closes, the account is the platform\'s');
  assert.throws(() => a.signInVerified('off@example.org', true), refused('this account is not active'), 'and every organisation they belonged to has closed its door');
  assert.deepEqual(a.rows('org').find((r) => r.email === 'off@example.org'), { email: 'off@example.org', name: 'Paused admin', state: 'offboarded', roles: [], since: 5 });
  assert.deepEqual(
    a.rows('org2').map((r) => r.email),
    ['own@example.org', 'adm@example.org', 'mem@example.org', 'new@example.org'],
    'neither off@ nor gone@, both closed in org, is named in org2',
  );
  assert.deepEqual(a.rows('org3'), [], 'an organisation nobody belongs to lists nobody');
  await a.offboard(id('own@example.org'), id('mem@example.org'));
  assert.deepEqual(a.rows('org').find((r) => r.email === 'mem@example.org'), { email: 'mem@example.org', name: 'Member', state: 'offboarded', roles: [], since: 3 }, 'closed for good: a record in each organisation it belonged to');
  assert.deepEqual(a.rows('org2').find((r) => r.email === 'mem@example.org'), { email: 'mem@example.org', name: 'Member', state: 'offboarded', roles: [], since: 11 });
  assert.equal(a.rows('org3').length, 0);
});

test('pause in one organisation leaves the account, and every other organisation, as it was', () => {
  const { a, id, log } = twoOrgs();
  const mem = a.byEmail('mem@example.org')!;
  a.switchTo(mem.id, 'org', 'member');
  a.pause(id('adm@example.org'), 'org', mem.id);
  assert.equal(mem.state, 'active', 'the account stays active');
  assert.deepEqual(a.rolesIn(mem.id, 'org'), [], 'a paused membership grants nothing');
  assert.deepEqual(a.rolesIn(mem.id, 'org2'), ['lead'], 'the other organisation is untouched');
  assert.deepEqual(a.choices(mem.id).map((c) => `${c.org}:${c.role}`), ['org2:lead'], 'only what they can still use is offered');
  assert.deepEqual(mem.current, { org: 'org2', role: 'lead' }, 'they are moved to what they can still use');
  assert.throws(() => a.switchTo(mem.id, 'org', 'member'), /do not hold that role/);
  assert.equal(a.rows('org').find((r) => r.email === 'mem@example.org')!.state, 'deactivated');
  assert.deepEqual(a.rows('org').find((r) => r.email === 'mem@example.org')!.roles, ['member'], 'the role is kept for when they are resumed');
  assert.equal(a.rows('org2').find((r) => r.email === 'mem@example.org')!.state, 'active');
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'pause', target: mem.id, detail: { org: 'org' } });
  assert.equal(a.signInVerified('mem@example.org', true).id, mem.id, 'they still sign in, for the organisations that have them');
  assert.throws(() => a.pause(id('adm@example.org'), 'org', mem.id), refused('already paused here'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'mem@example.org', 'member', 'M'), refused('already a member: change their role instead'), 'a paused member is not invited again');
  a.resume(id('adm@example.org'), 'org', mem.id);
  assert.deepEqual(a.rolesIn(mem.id, 'org'), ['member']);
  assert.equal(a.rows('org').find((r) => r.email === 'mem@example.org')!.state, 'active');
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'resume', target: mem.id, detail: { org: 'org' } });
  assert.equal('paused' in a.memberships.find((m) => m.org === 'org' && m.account === mem.id)!, false, 'resumed, not marked');
  assert.throws(() => a.resume(id('adm@example.org'), 'org', mem.id), refused('not paused here'));
  assert.deepEqual(mem.current, { org: 'org2', role: 'lead' }, 'their choice is left where it is');
});

test('a person paused in an organisation they are not using now keeps what they use', () => {
  const { a, id } = twoOrgs();
  const mem = a.byEmail('mem@example.org')!;
  a.switchTo(mem.id, 'org2', 'lead');
  a.pause(id('adm@example.org'), 'org', mem.id);
  assert.deepEqual(mem.current, { org: 'org2', role: 'lead' });
  a.pause(id('own@example.org'), 'org2', mem.id);
  assert.equal(mem.state, 'active');
  assert.equal(mem.current, undefined, 'nothing left to use: no current choice');
  assert.deepEqual(a.choices(mem.id), []);
});

test('a paused admin manages nobody in that organisation', () => {
  const { a, id } = twoOrgs();
  a.memberships.push({ org: 'org2', account: id('adm@example.org'), roles: ['admin'], since: 13 });
  a.pause(id('own@example.org'), 'org2', id('adm@example.org'));
  assert.throws(() => a.pause(id('adm@example.org'), 'org2', id('mem@example.org')), refused('only an active account manages people'), 'paused there: not active there');
  a.pause(id('adm@example.org'), 'org', id('mem@example.org'));
  assert.deepEqual(a.rolesIn(id('mem@example.org'), 'org2'), ['lead']);
});

test('each organisation controls its own membership: a pause in one never strands the person in another', () => {
  const { a, id } = twoOrgs();
  // off@ is kept as paused in org, its one organisation; then org2 adds them.
  const off = a.byEmail('off@example.org')!;
  a.inviteVerified(id('own@example.org'), 'org2', 'off@example.org', 'member', 'O');
  a.join(off.id, 'org2');
  assert.deepEqual(a.rolesIn(off.id, 'org2'), ['member'], 'org2 decides org2: the person is usable there');
  assert.deepEqual(a.rolesIn(off.id, 'org'), [], 'and still paused in org');
  assert.equal(a.signInVerified('off@example.org', true).id, off.id);
  assert.throws(() => a.resume(id('own@example.org'), 'org2', off.id), refused('not paused here'), 'org2 cannot lift org\'s pause');
  a.resume(id('adm@example.org'), 'org', off.id);
  assert.deepEqual(a.rolesIn(off.id, 'org'), ['admin'], 'org can still resume its own');
  // The reviewer's order: paused by the one organisation, then added by another.
  const mem = a.byEmail('mem@example.org')!;
  a.memberships.splice(a.memberships.findIndex((m) => m.org === 'org2' && m.account === mem.id), 1);
  a.pause(id('adm@example.org'), 'org', mem.id);
  assert.equal(mem.state, 'active', 'pausing in their one organisation pauses the membership, not the account');
  a.inviteVerified(id('own@example.org'), 'org2', 'mem@example.org', 'lead', 'M');
  a.join(mem.id, 'org2');
  assert.deepEqual(a.rolesIn(mem.id, 'org2'), ['lead']);
  a.resume(id('adm@example.org'), 'org', mem.id);
  assert.deepEqual(a.rolesIn(mem.id, 'org'), ['member']);
  // An account the platform deactivated is reactivated by the platform, not by an organisation's admin.
  a.signInVerified('new@example.org', true);
  a.deactivate(id('own@example.org'), id('new@example.org'));
  assert.throws(() => a.resume(id('own@example.org'), 'org2', id('new@example.org')), refused('not paused here'));
  assert.equal(a.byEmail('new@example.org')!.state, 'deactivated');
});

test('pausing or closing a membership ends what the person holds: elevations, and that organisation\'s sessions', async () => {
  const revoked: string[] = [];
  const a = new Accounts(
    { send: async () => undefined, hash: async () => '', check: async () => false, revokeIn: async (account, org) => void revoked.push(`${account}@${org}`) },
    { now: () => 1_000, baseUrl: 'https://app.example.org' },
  );
  a.restore('org', [
    { email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 },
    { email: 't@example.org', name: 'T', state: 'active', roles: ['member'], since: 0 },
    { email: 'u@example.org', name: 'U', state: 'active', roles: ['member'], since: 0 },
  ]);
  const adm = a.byEmail('adm@example.org')!.id;
  const t = a.byEmail('t@example.org')!.id;
  const u = a.byEmail('u@example.org')!.id;
  a.memberships.push({ org: 'org2', account: t, roles: ['member'], since: 0 }, { org: 'org2', account: u, roles: ['member'], since: 0 });
  const glass = await a.elevate('break-glass', t, { reason: 'the database is down and on fire', minutes: 30, org: 'org' });
  const actAs = await a.elevate('act-as', adm, { as: t, reason: 'reproducing the reported problem', minutes: 30, org: 'org' });
  const other = await a.elevate('break-glass', u, { reason: 'the database is down and on fire', minutes: 30, org: 'org' });
  a.pause(adm, 'org', t);
  assert.equal(glass.ended, 1_000, 'their break-glass ends');
  assert.equal(actAs.ended, 1_000, 'and nobody acts as them');
  assert.equal(other.ended, undefined, 'nobody else\'s');
  assert.equal(a.active(t), undefined);
  await Promise.resolve();
  assert.deepEqual(revoked, [`${t}@org`], 'their sessions for that organisation are revoked');
  a.resume(adm, 'org', t);
  const again = await a.elevate('break-glass', t, { reason: 'the database is down and on fire', minutes: 30, org: 'org' });
  await a.close(adm, 'org', t);
  assert.equal(again.ended, 1_000);
  assert.deepEqual(revoked, [`${t}@org`, `${t}@org`]);
  assert.equal(a.byEmail('t@example.org')!.state, 'active', 'org2 still has them');
});

test('a person paused everywhere they belong cannot sign in; one live membership is enough', () => {
  const { a, id } = twoOrgs();
  a.pause(id('adm@example.org'), 'org', id('mem@example.org'));
  assert.equal(a.signInVerified('mem@example.org', true).email, 'mem@example.org');
  a.pause(id('own@example.org'), 'org2', id('mem@example.org'));
  assert.throws(() => a.signInVerified('mem@example.org', true), refused('this account is not active'));
  assert.throws(() => a.signInVerified('off@example.org', true), refused('this account is not active'), 'kept as paused in its one organisation');
  assert.equal(a.byEmail('off@example.org')!.state, 'active', 'restored as a paused membership, not a paused account');
});

test('an emailed invitation needs an active inviter', async () => {
  const { a } = setup();
  const owner = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', owner.id);
  a.deactivate(owner.id, owner.id);
  await assert.rejects(a.invite(owner.id, org.id, 'ben@example.org', 'member'), (e: unknown) => e instanceof Refused && e.message === 'only an active account invites people');
  await assert.rejects(a.invite('acct_nobody', org.id, 'ben@example.org', 'member'), (e: unknown) => e instanceof Refused && e.message === 'only an active account invites people', 'nor does someone with no account');
});

test('close in one organisation closes the membership there; the account closes only with its last organisation', async () => {
  const { a, id, log, sent } = twoOrgs();
  const mem = a.byEmail('mem@example.org')!;
  a.switchTo(mem.id, 'org', 'member');
  await a.close(id('adm@example.org'), 'org', mem.id);
  assert.equal(mem.state, 'active', 'the account stays open for the other organisation');
  assert.deepEqual(a.rolesIn(mem.id, 'org'), []);
  assert.deepEqual(a.rolesIn(mem.id, 'org2'), ['lead']);
  assert.deepEqual(mem.current, { org: 'org2', role: 'lead' });
  assert.deepEqual(a.rows('org').find((r) => r.email === 'mem@example.org'), { email: 'mem@example.org', name: 'Member', state: 'offboarded', roles: [], since: 3 }, 'closed here, kept as a record here');
  assert.equal(a.rows('org2').find((r) => r.email === 'mem@example.org')!.state, 'active');
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'close', target: mem.id, detail: { org: 'org' } });
  assert.equal(a.signInVerified('mem@example.org', true).id, mem.id);
  await assert.rejects(a.close(id('adm@example.org'), 'org', mem.id), refused('not a member here'));
  assert.throws(() => a.resume(id('adm@example.org'), 'org', mem.id), refused('not a member here'));
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'mem@example.org', 'member', 'M'), refused('this account was closed'), 'closed here stays closed here');
  await a.invite(id('adm@example.org'), 'org', 'mem@example.org', 'member');
  await assert.rejects(a.accept(sent.at(-1)!.link.split('/').pop()!), refused('this account was closed'));
  assert.deepEqual(a.rolesIn(mem.id, 'org'), [], 'and an emailed invitation does not reopen it');
  await a.close(id('own@example.org'), 'org2', mem.id);
  assert.equal(mem.state, 'active', 'their last organisation closed them: the account itself is the platform\'s to close');
  assert.deepEqual(log.at(-1), { actor: id('own@example.org'), action: 'close', target: mem.id, detail: { org: 'org2' } });
  assert.throws(() => a.signInVerified('mem@example.org', true), refused('this account is not active'), 'closed everywhere they belonged: the door is closed');
  assert.equal(a.rows('org').filter((r) => r.email === 'mem@example.org').length, 1, 'one record per organisation');
  assert.deepEqual(a.rows('org2').find((r) => r.email === 'mem@example.org'), { email: 'mem@example.org', name: 'Member', state: 'offboarded', roles: [], since: 11 });
});

test('closing a paused membership elsewhere still leaves the account open', async () => {
  const { a, id } = twoOrgs();
  const nu = a.byEmail('new@example.org')!;
  a.pause(id('adm@example.org'), 'org', nu.id);
  await a.close(id('adm@example.org'), 'org', nu.id);
  assert.equal(nu.state, 'invited');
  assert.equal(a.rows('org').find((r) => r.email === 'new@example.org'), undefined, 'an offer never accepted is withdrawn, with no record');
  assert.equal(a.signInVerified('new@example.org', true).state, 'active');
});

test('the organisation-scoped changes work without the audit hook', async () => {
  const a = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  a.restore('org', [
    { email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 },
    { email: 'p@example.org', name: 'P', state: 'active', roles: ['member'], since: 0 },
  ]);
  const p = a.byEmail('p@example.org')!.id;
  a.memberships.push({ org: 'org2', account: p, roles: ['member'], since: 0 });
  const adm = a.byEmail('adm@example.org')!.id;
  a.pause(adm, 'org', p);
  a.resume(adm, 'org', p);
  await a.close(adm, 'org', p);
  assert.deepEqual(a.rows('org').map((r) => r.state), ['active', 'offboarded']);
});

test('closed in one organisation is closed there alone; closed for good is closed everywhere', async () => {
  const { a, id } = twoOrgs();
  await a.close(id('adm@example.org'), 'org', id('mem@example.org'));
  a.memberships.push({ org: 'org3', account: id('adm@example.org'), roles: ['admin'], since: 20 });
  a.inviteVerified(id('adm@example.org'), 'org3', 'mem@example.org', 'member', 'M');
  a.join(id('mem@example.org'), 'org3');
  assert.deepEqual(a.rolesIn(id('mem@example.org'), 'org3'), ['member'], 'another organisation may still add them, with their consent');
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org3', 'gone@example.org', 'member', 'G'), refused('this account was closed'), 'an account closed for good is added nowhere');
});

test('pausing a person moves them only off the organisation they were using', () => {
  const { a, id } = twoOrgs();
  const mem = a.byEmail('mem@example.org')!;
  a.memberships.push({ org: 'org3', account: mem.id, roles: ['guest'], since: 20 });
  a.switchTo(mem.id, 'org3', 'guest');
  a.pause(id('adm@example.org'), 'org', mem.id);
  assert.deepEqual(mem.current, { org: 'org3', role: 'guest' }, 'not moved to the first choice');
});

// ---------------------------------------------------------------- one way in, and authority that stays where it was given

/** An organisation with an owner and a member who signed up with a password and accepted an emailed invitation. */
const doors = async () => {
  const r = setup();
  const own = await r.a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = r.a.createOrg('North', own.id);
  await r.a.invite(own.id, org.id, 'ana@example.org', 'member');
  const ana = await r.a.accept(r.tokenOf(r.sent.length - 1), { name: 'Ana', password: 'ana-pass-123' });
  return { ...r, own, org, ana };
};

test('a person paused in every organisation is refused on every way in: password, verified, links, a resumed session, act-as', async () => {
  const { a, sent, tokenOf, own, org, ana } = await doors();
  const helper = await a.signUp('help@example.org', 'Help', 'help-pass-123');
  await a.requestReset('ana@example.org');
  const earlier = tokenOf(sent.length - 1);
  await a.invite(own.id, a.createOrg('South', own.id).id, 'ana@example.org', 'member');
  const invitation = tokenOf(sent.length - 1);
  assert.equal(a.admit(ana.id), ana, 'before the pause, a session resumes');
  await a.pause(own.id, org.id, ana.id);
  const notActive = (e: unknown) => e instanceof Refused && e.message === 'this account is not active';
  await assert.rejects(a.signIn('ana@example.org', 'ana-pass-123'), notActive, 'password');
  assert.throws(() => a.signInVerified('ana@example.org', true), notActive, 'verified address');
  assert.throws(() => a.admit(ana.id), notActive, 'a session the product resumes');
  const before = sent.length;
  await a.requestReset('ana@example.org');
  assert.equal(sent.length, before, 'no reset link is sent to someone who could not use it');
  await assert.rejects(a.reset(earlier, 'new-pass-12345'), notActive, 'a reset link sent before the pause');
  assert.equal(ana.passwordHash, 'h:ana-pass-123', 'and the password is not changed');
  await assert.rejects(a.accept(invitation), notActive, 'an invitation into another organisation');
  assert.deepEqual(a.choices(ana.id), []);
  await assert.rejects(a.elevate('break-glass', ana.id, { reason: REASON_LONG, minutes: 5 }), notActive, 'they take no elevation');
  await assert.rejects(a.elevate('act-as', helper.id, { as: ana.id, reason: REASON_LONG, minutes: 5 }), (e: unknown) => e instanceof Refused && e.message === 'they cannot get in, so nobody acts as them');
  a.resume(own.id, org.id, ana.id);
  assert.equal((await a.signIn('ana@example.org', 'ana-pass-123')).id, ana.id, 'resumed: the door opens again');
});
const REASON_LONG = 'reproducing the reported problem';

test('admit: an unknown, invited, deactivated or closed account is refused; one that never belonged anywhere gets in', async () => {
  const { a, own, org } = await doors();
  const solo = await a.signUp('solo@example.org', 'Solo', 'solo-pass-123');
  assert.equal(a.admit(solo.id), solo, 'a support or break-glass account belongs to no organisation and still gets in');
  assert.throws(() => a.admit('acct_nobody'), refused('this account is not active'));
  const inv = await a.invite(own.id, org.id, 'inv@example.org', 'member');
  assert.throws(() => a.admit(inv.id), refused('accept your invitation first'));
  a.deactivate(own.id, solo.id);
  assert.throws(() => a.admit(solo.id), refused('this account is not active'));
  a.reactivate(own.id, solo.id);
  await a.offboard(own.id, solo.id);
  assert.throws(() => a.admit(solo.id), refused('this account is not active'));
});

test('an organisation offers a membership to an account that already exists: nothing is granted, and nothing of theirs changes, until they accept', async () => {
  const { a, id, log } = people();
  const support = await a.signUp('support@example.org', 'Support', 'support-pass-1');
  a.grantPlatform('platform', support.id);
  const glass = await a.elevate('break-glass', support.id, { reason: REASON_LONG, minutes: 30 });
  const before = a.accounts.size;
  const s = a.inviteVerified(id('adm@example.org'), 'org', 'support@example.org', 'admin', 'S');
  assert.equal(s, support);
  assert.equal(a.accounts.size, before);
  assert.deepEqual(a.memberships.at(-1), { org: 'org', account: support.id, roles: ['admin'], since: 0, invitedBy: id('adm@example.org'), offered: true });
  assert.deepEqual(a.rolesIn(support.id, 'org'), [], 'an offer grants nothing');
  assert.deepEqual(a.choices(support.id), []);
  assert.equal(a.rows('org').find((r) => r.email === 'support@example.org')!.state, 'invited', 'the organisation lists them as invited');
  const waiting = refused('they have not accepted yet');
  assert.throws(() => a.pause(id('adm@example.org'), 'org', support.id), waiting);
  assert.throws(() => a.resume(id('adm@example.org'), 'org', support.id), waiting);
  assert.throws(() => a.setRole(id('own@example.org'), 'org', support.id, 'owner'), waiting);
  assert.throws(() => a.inviteVerified(id('adm@example.org'), 'org', 'support@example.org', 'member', 'S'), refused('already a member: change their role instead'));
  assert.equal(a.admit(support.id), support, 'an offer does not shut them out');
  assert.equal(glass.ended, undefined);
  await a.close(id('adm@example.org'), 'org', support.id);
  assert.equal(a.memberships.some((m) => m.account === support.id), false, 'closing an offer withdraws it');
  assert.equal(a.closed.some((c) => c.account === support.id), false, 'and keeps no record: they never belonged');
  assert.deepEqual(log.at(-1), { actor: id('adm@example.org'), action: 'withdraw', target: support.id, detail: { org: 'org' } });
  assert.equal(support.state, 'active');
  assert.equal(glass.ended, undefined, 'their break-glass is untouched');
  assert.equal(a.admit(support.id), support);
  a.inviteVerified(id('adm@example.org'), 'org', 'support@example.org', 'member', 'S');
  assert.throws(() => a.join(support.id, 'org2'), refused('nothing to accept there'));
  a.join(support.id, 'org');
  assert.deepEqual(a.rolesIn(support.id, 'org'), ['member'], 'accepted: the membership is theirs');
  assert.equal('offered' in a.memberships.find((m) => m.account === support.id)!, false);
  assert.deepEqual(log.at(-1), { actor: support.id, action: 'join', target: support.id, detail: { org: 'org' } });
  assert.throws(() => a.join(support.id, 'org'), refused('nothing to accept there'), 'once');
  assert.throws(() => a.join(id('mem@example.org'), 'org'), refused('nothing to accept there'), 'a member has nothing to accept');
});

test('no organisation closes an account everywhere: closing the last membership leaves the account to the platform', async () => {
  const r = setup();
  const { a, revoked, log } = r;
  const own = await a.signUp('own@example.org', 'Owner', 'owner-pass-1');
  const org = a.createOrg('North', own.id);
  const support = await a.signUp('support@example.org', 'Support', 'support-pass-1');
  await a.invite(own.id, org.id, 'support@example.org', 'member');
  await a.accept(r.tokenOf(r.sent.length - 1));
  a.memberships.push({ org: 'x', account: own.id, roles: ['admin'], since: 0 });
  await a.close(own.id, org.id, support.id);
  assert.equal(support.state, 'active', 'not offboarded');
  assert.equal(support.passwordHash, 'h:support-pass-1');
  assert.deepEqual(revoked, [support.id], 'their last accepted membership closed: what they were given outside memberships goes');
  assert.equal(log.some((l) => l.includes(' offboard ')), false);
});

test('a pause or close in one organisation ends only what was taken there; elevations elsewhere and the platform\'s go on', async () => {
  const revoked: string[] = [];
  let t = 1_000;
  const a = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false, revokeIn: async (account, org) => void revoked.push(`${account}@${org}`) }, { now: () => t, baseUrl: 'https://app.example.org' });
  a.restore('A', [
    { email: 'owna@example.org', name: 'Owner A', state: 'active', roles: ['owner'], since: 0 },
    { email: 'mem@example.org', name: 'M', state: 'active', roles: ['member'], since: 0 },
  ]);
  const ownA = a.byEmail('owna@example.org')!.id;
  const mem = a.byEmail('mem@example.org')!.id;
  a.memberships.push({ org: 'B', account: a.byEmail('owna@example.org')!.id, roles: ['member'], since: 0 });
  a.memberships.push({ org: 'B', account: mem, roles: ['admin'], since: 0 });
  a.grantPlatform('platform', ownA);
  const platform = await a.elevate('break-glass', ownA, { reason: REASON_LONG, minutes: 30 });
  const inA = await a.elevate('act-as', ownA, { as: mem, reason: REASON_LONG, minutes: 30, org: 'A' });
  const inB = await a.elevate('break-glass', ownA, { reason: REASON_LONG, minutes: 30, org: 'B' });
  assert.equal(inA.org, 'A');
  assert.equal('org' in platform, false, 'the platform\'s own names no organisation');
  t = 2_000;
  await a.pause(mem, 'B', ownA);
  assert.equal(inB.ended, 2_000, 'what they took in B ends');
  assert.deepEqual([platform.ended, inA.ended], [undefined, undefined], 'what they took elsewhere goes on');
  assert.deepEqual(revoked, [`${ownA}@B`], 'only B\'s sessions are revoked');
  assert.deepEqual(a.rolesIn(ownA, 'A'), ['owner']);
  assert.equal(a.admit(ownA).id, ownA, 'they still get in');
  await assert.rejects(a.elevate('break-glass', ownA, { reason: REASON_LONG, minutes: 5, org: 'B' }), refused('you hold nothing there'), 'paused in B: nothing new is taken there');
  await assert.rejects(a.elevate('act-as', mem, { as: ownA, reason: REASON_LONG, minutes: 5, org: 'B' }), refused('they hold nothing there'));
  await assert.rejects(a.elevate('act-as', mem, { as: ownA, reason: REASON_LONG, minutes: 5, org: 'A' }), refused('only an owner or admin acts as someone there'));
  assert.equal((await a.elevate('break-glass', mem, { reason: REASON_LONG, minutes: 5, org: 'A' })).org, 'A', 'a member takes break-glass where they belong');
  await a.close(mem, 'B', ownA);
  assert.deepEqual([platform.ended, inA.ended], [undefined, undefined], 'closing them in B ends nothing elsewhere either');
  // Once no organisation has them, nothing they hold goes on.
  await a.pause(ownA, 'A', mem);
  assert.equal(inA.ended, 2_000, 'acting as someone paused there ends');
  const own = await a.elevate('act-as', ownA, { as: mem, reason: REASON_LONG, minutes: 30 });
  t = 3_000;
  a.memberships.push({ org: 'C', account: ownA, roles: ['owner'], since: 0 }, { org: 'C', account: mem, roles: ['member'], since: 0 });
  await a.pause(ownA, 'C', mem);
  assert.equal(own.ended, undefined, 'still live in B');
  a.memberships.push({ org: 'D', account: ownA, roles: ['owner'], since: 0 });
  a.memberships.find((m) => m.org === 'B' && m.account === mem)!.paused = true;
  a.memberships.push({ org: 'D', account: mem, roles: ['member'], since: 0 });
  await a.close(ownA, 'D', mem);
  assert.equal(own.ended, 3_000, 'paused or closed everywhere they belong: even the platform acting as them ends');
});

test('an elevation is recorded with the organisation it was taken in', async () => {
  const { a, log, id } = people();
  await a.elevate('break-glass', id('mem@example.org'), { reason: REASON_LONG, minutes: 5, org: 'org' });
  assert.deepEqual(log.at(-1), { actor: id('mem@example.org'), action: 'break-glass', target: '*', detail: { reason: REASON_LONG, until: 5 * 60_000, org: 'org' } });
});

test('a platform deactivation survives a store round trip, and no organisation lifts it', async () => {
  const { a, id } = people();
  a.deactivate('platform', id('mem@example.org'));
  a.deactivate('platform', id('adm@example.org'));
  await a.pause(id('own@example.org'), 'org', id('adm@example.org'));
  const rows = a.rows('org');
  assert.deepEqual(rows.find((r) => r.email === 'mem@example.org'), { email: 'mem@example.org', name: 'Member', state: 'deactivated', roles: ['member'], since: 3, account: 'deactivated' });
  assert.deepEqual(rows.find((r) => r.email === 'adm@example.org'), { email: 'adm@example.org', name: 'Admin', state: 'deactivated', roles: ['admin'], since: 2, invitedBy: 'own@example.org', account: 'deactivated', paused: true });
  assert.deepEqual(rows.find((r) => r.email === 'off@example.org'), { email: 'off@example.org', name: 'Paused admin', state: 'deactivated', roles: ['admin'], since: 5 }, 'a paused membership alone is not marked');
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  b.restore('org', rows);
  const mem = b.byEmail('mem@example.org')!;
  const adm = b.byEmail('adm@example.org')!;
  const own = b.byEmail('own@example.org')!.id;
  assert.equal(mem.state, 'deactivated', 'kept as a platform deactivation');
  assert.equal(b.memberships.find((m) => m.account === mem.id)!.paused, undefined, 'their membership here was never paused');
  assert.deepEqual(b.rolesIn(mem.id, 'org'), [], 'a deactivated account holds no roles');
  assert.throws(() => b.resume(own, 'org', mem.id), refused('not paused here'), 'nothing for the organisation to lift');
  assert.throws(() => b.signInVerified('mem@example.org', true), refused('this account is not active'));
  assert.equal(adm.state, 'deactivated');
  assert.deepEqual(b.rolesIn(adm.id, 'org'), [], 'and the organisation\'s own pause is kept too');
  b.resume(own, 'org', adm.id);
  assert.equal(adm.state, 'deactivated', 'resuming the membership leaves the platform\'s deactivation');
  assert.throws(() => b.admit(adm.id), refused('this account is not active'));
  assert.deepEqual(b.rows('org'), a.rows('org').map((r) => (r.email === 'adm@example.org' ? { email: r.email, name: r.name, state: 'deactivated', roles: r.roles, since: r.since, invitedBy: r.invitedBy, account: 'deactivated' } : r)), 'and a second round trip says the same');
  b.reactivate('platform', mem.id);
  assert.equal(b.admit(mem.id), mem, 'the platform lifts it');
  const c = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  c.restore('org', [{ email: 'p@example.org', name: 'P', state: 'deactivated', roles: ['member'], since: 0, account: 'deactivated', paused: true }]);
  assert.equal(c.memberships[0]!.paused, true);
  assert.equal(c.byEmail('p@example.org')!.emailConfirmed, true);
});

test('a pause waits for what the person holds there to be revoked, and reports a revocation that fails', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => void unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    let fail = true;
    const waiting: (() => void)[] = [];
    const release = () => waiting.splice(0).forEach((r) => r());
    const calls: string[] = [];
    const a = new Accounts(
      {
        send: async () => undefined,
        hash: async () => '',
        check: async () => false,
        revokeIn: async (account, org) => {
          calls.push(`${account}@${org}`);
          if (fail) throw new Error('session store down');
          await new Promise<void>((r) => void waiting.push(r));
        },
      },
      { baseUrl: 'https://app.example.org' },
    );
    a.restore('org', [
      { email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 },
      { email: 'p@example.org', name: 'P', state: 'active', roles: ['member'], since: 0 },
      { email: 'q@example.org', name: 'Q', state: 'active', roles: ['member'], since: 0 },
      { email: 'r@example.org', name: 'R', state: 'active', roles: ['member'], since: 0 },
    ]);
    const adm = a.byEmail('adm@example.org')!.id;
    const [p, q, r] = ['p', 'q', 'r'].map((x) => a.byEmail(`${x}@example.org`)!.id) as [string, string, string];
    await assert.rejects(a.pause(adm, 'org', p), (e: unknown) => e instanceof Error && !(e instanceof Refused) && e.message === 'the pause is made, but ending what they hold there failed; retryRevocations() tries again' && (e.cause as Error).message === 'session store down');
    assert.deepEqual(a.rolesIn(p, 'org'), [], 'the pause stands: closed, not open');
    assert.deepEqual(a.unrevoked, [{ email: 'p@example.org', org: 'org' }], 'kept to try again, by address');
    void a.pause(adm, 'org', q);
    await assert.rejects(a.close(adm, 'org', r), /the close is made, but ending what they hold there failed/);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(a.unrevoked.map((x) => x.email), ['p@example.org', 'q@example.org', 'r@example.org'], 'a pause nobody waited for is kept as well');
    assert.equal(await a.retryRevocations(), 3, 'still failing');
    assert.equal(a.unrevoked.length, 3);
    fail = false;
    const retried = a.retryRevocations();
    for (let i = 0; i < 3; i++) {
      await new Promise((res) => setImmediate(res));
      assert.equal(waiting.length, 1, 'each is tried, one at a time');
      release();
    }
    assert.equal(await retried, 0);
    assert.deepEqual(a.unrevoked, []);
    // A pause settles only once the revocation has.
    a.resume(adm, 'org', p);
    let settled = false;
    const pausing = a.pause(adm, 'org', p).then(() => (settled = true));
    await new Promise((res) => setImmediate(res));
    assert.equal(settled, false, 'still revoking');
    release();
    await pausing;
    assert.equal(settled, true);
    assert.equal(calls.length, 3 + 3 + 3 + 1);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(unhandled, [], 'no unhandled rejections');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a pause or close whose audit entry fails reports it, after the revocation', async () => {
  const a = new Accounts(
    { send: async () => undefined, hash: async () => '', check: async () => false, record: async () => Promise.reject(new Error('audit down')), revokeIn: async () => undefined },
    { baseUrl: 'https://app.example.org' },
  );
  a.restore('org', [
    { email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 },
    { email: 'p@example.org', name: 'P', state: 'active', roles: ['member'], since: 0 },
  ]);
  const adm = a.byEmail('adm@example.org')!.id;
  const p = a.byEmail('p@example.org')!.id;
  await assert.rejects(a.pause(adm, 'org', p), /audit down/);
  assert.deepEqual(a.unrevoked, [], 'the revocation itself went through');
});

test('an invitation sent before a pause does not work after it, nor one sent by someone who may no longer invite', async () => {
  const { a, sent, tokenOf, own, org, ana } = await doors();
  await a.invite(own.id, org.id, 'ana@example.org', 'admin');
  const toAdmin = tokenOf(sent.length - 1);
  await a.pause(own.id, org.id, ana.id);
  await assert.rejects(a.accept(toAdmin), refused('you are paused there'));
  assert.deepEqual(a.memberships.find((m) => m.account === ana.id)!.roles, ['member'], 'no role is added');
  assert.notEqual(ana.current?.org, org.id);
  a.resume(own.id, org.id, ana.id);
  // An admin's invitation is good only while they may still invite there.
  a.setRole(own.id, org.id, ana.id, 'admin');
  await a.invite(ana.id, org.id, 'cy@example.org', 'admin');
  const fromAna = tokenOf(sent.length - 1);
  await a.invite(ana.id, org.id, 'di@example.org', 'member');
  const stillGood = tokenOf(sent.length - 1);
  await a.pause(own.id, org.id, ana.id);
  const gone = refused('whoever invited you can no longer do so; ask for a new invitation');
  await assert.rejects(a.accept(fromAna, { password: 'cy-pass-12345' }), gone);
  assert.equal(a.byEmail('cy@example.org')!.state, 'invited', 'nothing was granted');
  assert.deepEqual(a.rolesIn(a.byEmail('cy@example.org')!.id, org.id), []);
  a.resume(own.id, org.id, ana.id);
  a.setRole(own.id, org.id, ana.id, 'member');
  await assert.rejects(a.accept(stillGood, { password: 'di-pass-12345' }), gone, 'no longer an admin there');
  a.setRole(own.id, org.id, ana.id, 'admin');
  await a.invite(ana.id, org.id, 'ed@example.org', 'member');
  const fromAdmin = tokenOf(sent.length - 1);
  a.deactivate('platform', ana.id);
  await assert.rejects(a.accept(fromAdmin, { password: 'ed-pass-12345' }), gone, 'deactivated by the platform');
  a.reactivate('platform', ana.id);
  await a.invite(own.id, org.id, 'fay@example.org', 'owner');
  const toOwner = tokenOf(sent.length - 1);
  a.memberships.find((m) => m.account === own.id)!.roles = ['admin'];
  await assert.rejects(a.accept(toOwner, { password: 'fay-pass-12345' }), gone, 'only an owner\'s invitation makes an owner');
});

test('an emailed invitation accepted by an account that was offered the membership makes it theirs', async () => {
  const { a, sent, tokenOf, id } = people();
  const support = await a.signUp('support@example.org', 'Support', 'support-pass-1');
  a.inviteVerified(id('own@example.org'), 'org', 'support@example.org', 'member', 'S');
  await a.invite(id('own@example.org'), 'org', 'support@example.org', 'admin');
  await a.accept(tokenOf(sent.length - 1));
  assert.deepEqual(a.rolesIn(support.id, 'org'), ['member', 'admin']);
  assert.equal('offered' in a.memberships.find((m) => m.account === support.id)!, false);
});

test('a deactivated account cannot accept an invitation', async () => {
  const { a, sent, tokenOf, own, org } = await doors();
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  await a.invite(own.id, org.id, 'ben@example.org', 'member');
  const link = tokenOf(sent.length - 1);
  a.deactivate('platform', ben.id);
  await assert.rejects(a.accept(link), refused('this account is not active'));
  assert.deepEqual(a.rolesIn(ben.id, org.id), []);
});

test('an offer never accepted shuts nobody out: paused, it leaves their other invitations open', async () => {
  const { a, sent, tokenOf, id } = people();
  const nu = a.byEmail('new@example.org')!;
  await a.pause(id('adm@example.org'), 'org', nu.id);
  a.memberships.push({ org: 'org2', account: id('own@example.org'), roles: ['owner'], since: 0 });
  await a.invite(id('own@example.org'), 'org2', 'new@example.org', 'member');
  await a.accept(tokenOf(sent.length - 1), { password: 'new-pass-12345' });
  assert.equal(nu.state, 'active');
  assert.deepEqual(a.rolesIn(nu.id, 'org2'), ['member']);
  assert.deepEqual(a.rolesIn(nu.id, 'org'), [], 'the paused offer still grants nothing');
});

test('a verified sign-in makes an invited address active but accepts nothing; a paused offer is not joined', async () => {
  const { a, id } = people();
  await a.pause(id('adm@example.org'), 'org', id('new@example.org'));
  assert.equal(a.signInVerified('new@example.org', true).state, 'active');
  assert.equal(a.byEmail('new@example.org')!.emailConfirmed, true);
  assert.throws(() => a.join(id('new@example.org'), 'org'), refused('you are paused there'));
  assert.deepEqual(a.rolesIn(id('new@example.org'), 'org'), []);
});

test('nobody is acted as who could not get in: deactivated, offboarded, or invited and not yet signed in', async () => {
  const { a, own, org } = await doors();
  a.grantPlatform('platform', own.id);
  const ben = await a.signUp('ben@example.org', 'Ben', 'ben-pass-123');
  const inv = await a.invite(own.id, org.id, 'inv@example.org', 'member');
  const no = refused('they cannot get in, so nobody acts as them');
  await assert.rejects(a.elevate('act-as', own.id, { as: inv.id, reason: REASON_LONG, minutes: 5 }), no);
  assert.equal((await a.elevate('act-as', own.id, { as: ben.id, reason: REASON_LONG, minutes: 5 })).as, ben.id);
  a.deactivate('platform', ben.id);
  await assert.rejects(a.elevate('act-as', own.id, { as: ben.id, reason: REASON_LONG, minutes: 5 }), no);
  a.reactivate('platform', ben.id);
  await a.offboard('platform', ben.id);
  await assert.rejects(a.elevate('act-as', own.id, { as: ben.id, reason: REASON_LONG, minutes: 5 }), no);
});

test('an offer is withdrawn only for that person in that organisation; anyone else\'s offer and membership stay', async () => {
  const { a, id } = twoOrgs();
  const support = await a.signUp('support@example.org', 'Support', 'support-pass-1');
  a.inviteVerified(id('adm@example.org'), 'org', 'support@example.org', 'member', 'S');
  a.memberships.push({ org: 'org3', account: id('adm@example.org'), roles: ['admin'], since: 0 });
  a.inviteVerified(id('adm@example.org'), 'org3', 'mem@example.org', 'member', 'M');
  await a.close(id('adm@example.org'), 'org', id('mem@example.org'));
  assert.equal(a.closed.some((c) => c.org === 'org' && c.account === id('mem@example.org')), true, 'the member is closed, with a record');
  assert.equal(a.memberships.find((m) => m.account === support.id)?.offered, true, 'another person\'s offer stays');
  assert.equal(a.memberships.find((m) => m.org === 'org3' && m.account === id('mem@example.org'))?.offered, true, 'their offer elsewhere stays');
  // An offer at the front of the list is found too.
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  b.restore('org', [{ email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 }]);
  const s = await b.signUp('s@example.org', 'S', 's-pass-12345');
  const adm = b.byEmail('adm@example.org')!.id;
  b.inviteVerified(adm, 'org', 's@example.org', 'member', 'S');
  b.memberships.unshift(b.memberships.pop()!);
  await b.close(adm, 'org', s.id);
  assert.equal(b.memberships.some((m) => m.account === s.id), false, 'withdrawn without the audit hook');
  b.inviteVerified(adm, 'org', 's@example.org', 'member', 'S');
  b.join(s.id, 'org');
  assert.deepEqual(b.rolesIn(s.id, 'org'), ['member'], 'accepted without the audit hook');
  assert.deepEqual(b.unrevoked, [], 'no hook, so nothing was ever owed (the list is read from the jobs, not pushed to)');
  assert.equal(await b.retryRevocations(), 0, 'with no revocation hook there is nothing to fail');
});

test('acting as someone in an organisation needs only one owner or admin role among several; the platform ends elevations taken anywhere', async () => {
  const { a, id } = people();
  a.memberships.find((m) => m.account === id('adm@example.org'))!.roles = ['member', 'admin'];
  const e = await a.elevate('act-as', id('adm@example.org'), { as: id('mem@example.org'), reason: REASON_LONG, minutes: 5, org: 'org' });
  assert.equal(e.org, 'org');
  const g = await a.elevate('break-glass', id('mem@example.org'), { reason: REASON_LONG, minutes: 5, org: 'org' });
  a.deactivate('platform', id('mem@example.org'));
  assert.notEqual(e.ended, undefined, 'deactivated by the platform: acting as them ends, wherever it was taken');
  assert.notEqual(g.ended, undefined, 'and so does what they took');
});

// ---------------------------------------------------------------- every membership by consent; the account is the platform's

/** Two organisations, A and B, each with an owner who signed up with a password. */
const world = async (hooks: { revokeIn?: (a: string, org: string) => Promise<void>; revokeAll?: (a: string) => Promise<void> } = {}, jobs?: Queue) => {
  let t = 1_000;
  const sent: string[] = [];
  const log: string[] = [];
  const a = new Accounts(
    { send: async (_to, _p, link) => void sent.push(link), hash: async (pw) => `h:${pw}`, check: async (pw, h) => h === `h:${pw}`, record: async (actor, action, target) => void log.push(`${actor} ${action} ${target}`), ...hooks },
    { now: () => t, baseUrl: 'https://app.example.org', ...(jobs ? { jobs } : {}) },
  );
  const ownA = await a.signUp('owna@a.org', 'Owner A', 'owner-a-pass');
  const ownB = await a.signUp('ownb@b.org', 'Owner B', 'owner-b-pass');
  const A = a.createOrg('A', ownA.id).id;
  const B = a.createOrg('B', ownB.id).id;
  const last = () => sent.at(-1)!.split('/').pop()!;
  /** A person who accepted an emailed invitation into an organisation. */
  const joined = async (by: string, org: string, email: string, role = 'member') => {
    await a.invite(by, org, email, role);
    return a.accept(last(), { name: email, password: 'a-good-password' });
  };
  return { a, sent, log, ownA, ownB, A, B, last, joined, tick: (ms: number) => (t += ms) };
};

test('an organisation that offers a new address a membership, then pauses or closes the offer, shuts that address out of nothing', async () => {
  const { a, ownA, ownB, A, B, last } = await world();
  const v = a.inviteVerified(ownB.id, B, 'victim@example.org', 'member', 'V');
  await a.pause(ownB.id, B, v.id);
  await a.invite(ownA.id, A, 'victim@example.org', 'member');
  await a.accept(last(), { name: 'V', password: 'victim-pass-1' });
  assert.deepEqual(a.rolesIn(v.id, A), ['member'], 'the organisation they chose has them');
  assert.deepEqual(a.rolesIn(v.id, B), []);
  const w = a.inviteVerified(ownB.id, B, 'other@example.org', 'member', 'W');
  await a.close(ownB.id, B, w.id);
  assert.equal(a.signInVerified('other@example.org', true).id, w.id, 'a closed offer leaves the address free');
  assert.equal(a.closed.some((c) => c.account === w.id), false);
});

test('a first verified sign-in accepts nothing: the person joins the organisation, and only then holds its role', async () => {
  const { a, ownB, B } = await world();
  a.inviteVerified(ownB.id, B, 'pat@example.org', 'admin', 'Pat');
  const pat = a.signInVerified('pat@example.org', true);
  assert.deepEqual(a.rolesIn(pat.id, B), []);
  assert.equal(pat.current, undefined);
  a.join(pat.id, B);
  assert.deepEqual(a.rolesIn(pat.id, B), ['admin']);
  assert.deepEqual(pat.current, { org: B, role: 'admin' }, 'what they joined becomes their current organisation when they had none');
  const { a: a2, ownA, ownB: ob, A, B: B2, joined } = await world();
  const ana = await joined(ownA.id, A, 'ana@a.org');
  a2.inviteVerified(ob.id, B2, 'ana@a.org', 'member', 'Ana');
  a2.join(ana.id, B2);
  assert.deepEqual(ana.current, { org: A, role: 'member' }, 'and is left where it was otherwise');
});

test('an offer to an address that has signed in is the person\'s to accept: the organisation can only withdraw it; one to an address that has not, it may pause and re-role', async () => {
  const { a, ownA, ownB, A, B, joined } = await world();
  const ana = await joined(ownA.id, A, 'ana@a.org');
  a.inviteVerified(ownB.id, B, 'ana@a.org', 'member', 'Ana');
  const waiting = refused('they have not accepted yet');
  assert.throws(() => a.pause(ownB.id, B, ana.id), waiting);
  assert.throws(() => a.setRole(ownB.id, B, ana.id, 'admin'), waiting);
  const fresh = a.inviteVerified(ownB.id, B, 'fresh@example.org', 'member', 'F');
  a.setRole(ownB.id, B, fresh.id, 'admin');
  await a.pause(ownB.id, B, fresh.id);
  a.resume(ownB.id, B, fresh.id);
  a.signInVerified('fresh@example.org', true);
  a.join(fresh.id, B);
  assert.deepEqual(a.rolesIn(fresh.id, B), ['admin']);
});

test('platform standing: no organisation\'s pause or close shuts it out or ends its platform elevations, and its last close revokes nothing', async () => {
  const revokedAll: string[] = [];
  const { a, ownB, B, log } = await world({ revokeAll: async (x) => void revokedAll.push(x) });
  const sup = await a.signUp('support@platform.org', 'Support', 'support-pass-1');
  a.grantPlatform('platform', sup.id);
  assert.equal(sup.platform, true);
  assert.equal(log.at(-1), `platform grant-platform ${sup.id}`);
  const glass = await a.elevate('break-glass', sup.id, { reason: REASON_LONG, minutes: 60 });
  a.inviteVerified(ownB.id, B, 'support@platform.org', 'member', 'S');
  a.join(sup.id, B);
  const inB = await a.elevate('break-glass', sup.id, { reason: REASON_LONG, minutes: 60, org: B });
  await a.pause(ownB.id, B, sup.id);
  assert.equal(glass.ended, undefined, 'the platform break-glass goes on');
  assert.notEqual(inB.ended, undefined, 'what they took in B ends');
  assert.equal(a.admit(sup.id), sup);
  await a.close(ownB.id, B, sup.id);
  assert.equal(a.admit(sup.id), sup, 'closed in B, still in the platform');
  assert.deepEqual(revokedAll, [], 'nothing of theirs outside memberships is revoked');
  assert.equal(glass.ended, undefined);
  a.revokePlatform('platform', sup.id);
  assert.notEqual(glass.ended, undefined, 'without standing, what was taken with it ends');
  assert.equal(log.at(-1), `platform revoke-platform ${sup.id}`);
  assert.throws(() => a.admit(sup.id), refused('this account is not active'), 'and B\'s close now counts');
  assert.throws(() => a.revokePlatform('platform', sup.id), refused('they have no platform standing'));
  assert.throws(() => a.grantPlatform('platform', 'acct_nobody'), refused('only an active account is given platform standing'));
  const inv = a.inviteVerified(ownB.id, B, 'inv@example.org', 'member', 'I');
  assert.throws(() => a.grantPlatform('platform', inv.id), refused('only an active account is given platform standing'));
});

test('revoking platform standing ends only the elevations taken with it', async () => {
  const { a, ownA, A } = await world();
  a.grantPlatform('platform', ownA.id);
  const plat = await a.elevate('break-glass', ownA.id, { reason: REASON_LONG, minutes: 60 });
  const inA = await a.elevate('break-glass', ownA.id, { reason: REASON_LONG, minutes: 60, org: A });
  a.revokePlatform('platform', ownA.id);
  assert.notEqual(plat.ended, undefined);
  assert.equal(inA.ended, undefined);
});

test('outside an organisation only someone with platform standing elevates; in one, a pause there ends it', async () => {
  const { a, ownA, ownB, A, joined } = await world();
  const mem = await joined(ownA.id, A, 'mem@a.org');
  const no = refused('outside an organisation, only someone with platform standing elevates');
  await assert.rejects(a.elevate('act-as', mem.id, { as: ownB.id, reason: REASON_LONG, minutes: 30 }), no);
  await assert.rejects(a.elevate('break-glass', ownA.id, { reason: REASON_LONG, minutes: 30 }), no);
  const x = await joined(ownA.id, A, 'x@a.org', 'admin');
  const e = await a.elevate('act-as', x.id, { as: mem.id, reason: REASON_LONG, minutes: 30, org: A });
  await a.pause(ownA.id, A, x.id);
  assert.notEqual(e.ended, undefined);
});

test('an offer is good only while whoever made it may still invite there; a store\'s address for them is enough to tell', async () => {
  const { a, ownA, A, joined } = await world();
  const adm = await joined(ownA.id, A, 'adm@a.org', 'admin');
  const eve = a.inviteVerified(adm.id, A, 'eve@x.org', 'admin', 'Eve');
  const ivy = a.inviteVerified(adm.id, A, 'ivy@x.org', 'member', 'Ivy');
  await a.pause(ownA.id, A, adm.id);
  a.signInVerified('eve@x.org', true);
  const gone = refused('whoever invited you can no longer do so; ask for a new invitation');
  assert.throws(() => a.join(eve.id, A), gone, 'paused since');
  assert.deepEqual(a.rolesIn(eve.id, A), []);
  a.resume(ownA.id, A, adm.id);
  a.setRole(ownA.id, A, adm.id, 'member');
  a.signInVerified('ivy@x.org', true);
  assert.throws(() => a.join(ivy.id, A), gone, 'demoted since');
  a.setRole(ownA.id, A, adm.id, 'admin');
  a.join(ivy.id, A);
  assert.deepEqual(a.rolesIn(ivy.id, A), ['member']);
  // An owner's offer of owner dies with their ownership.
  const co = await joined(ownA.id, A, 'co@a.org', 'owner');
  const oli = a.inviteVerified(co.id, A, 'oli@x.org', 'owner', 'Oli');
  a.setRole(ownA.id, A, co.id, 'admin');
  a.signInVerified('oli@x.org', true);
  assert.throws(() => a.join(oli.id, A), gone);
  // Restored from a store, the offer names its sender by address.
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  b.restore('org', [
    { email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 },
    { email: 'p@example.org', name: 'P', state: 'invited', roles: ['member'], since: 0, invitedBy: 'adm@example.org' },
    { email: 'q@example.org', name: 'Q', state: 'invited', roles: ['member'], since: 0 },
  ]);
  b.signInVerified('p@example.org', true);
  b.join(b.byEmail('p@example.org')!.id, 'org');
  assert.deepEqual(b.rolesIn(b.byEmail('p@example.org')!.id, 'org'), ['member']);
  b.signInVerified('q@example.org', true);
  assert.throws(() => b.join(b.byEmail('q@example.org')!.id, 'org'), gone, 'an offer whose sender is not known is not taken');
});

test('a store round trip keeps an offer an offer, paused or not, and keeps the account\'s own state', async () => {
  const { a, ownA, ownB, A, B, joined } = await world();
  const ana = await joined(ownA.id, A, 'ana@a.org');
  const ben = await joined(ownA.id, A, 'ben@a.org');
  a.inviteVerified(ownB.id, B, 'ana@a.org', 'member', 'Ana');
  const cy = a.inviteVerified(ownB.id, B, 'cy@x.org', 'member', 'Cy');
  await a.pause(ownB.id, B, cy.id);
  a.inviteVerified(ownB.id, B, 'ben@a.org', 'member', 'Ben');
  const rows = a.rows(B);
  assert.deepEqual(rows.find((r) => r.email === 'ana@a.org'), { email: 'ana@a.org', name: 'ana@a.org', state: 'invited', roles: ['member'], since: 1_000, invitedBy: 'ownb@b.org', account: 'active', offered: true });
  assert.deepEqual(rows.find((r) => r.email === 'cy@x.org'), { email: 'cy@x.org', name: 'Cy', state: 'deactivated', roles: ['member'], since: 1_000, invitedBy: 'ownb@b.org', account: 'invited', paused: true });
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  b.restore(B, rows);
  const own = b.byEmail('ownb@b.org')!.id;
  const ana2 = b.byEmail('ana@a.org')!;
  assert.equal(ana2.state, 'active');
  assert.equal(ana2.emailConfirmed, true);
  assert.throws(() => b.setRole(own, B, ana2.id, 'admin'), refused('they have not accepted yet'), 'after a reload too');
  assert.throws(() => b.pause(own, B, ana2.id), refused('they have not accepted yet'));
  const cy2 = b.byEmail('cy@x.org')!;
  assert.equal(cy2.state, 'invited');
  assert.deepEqual(b.memberships.find((m) => m.account === cy2.id), { org: B, account: cy2.id, roles: ['member'], since: 1_000, invitedBy: 'ownb@b.org', paused: true, offered: true });
  assert.deepEqual(b.rows(B), rows, 'and a second trip writes the same');
  // A paused offer to an address that has signed in.
  void ben;
  b.signInVerified('cy@x.org', true);
  const again = b.rows(B).find((r) => r.email === 'cy@x.org')!;
  assert.deepEqual(again, { email: 'cy@x.org', name: 'Cy', state: 'deactivated', roles: ['member'], since: 1_000, invitedBy: 'ownb@b.org', offered: true });
  const c = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  c.restore(B, [again]);
  assert.equal(c.memberships[0]!.offered, true);
  assert.equal(c.memberships[0]!.paused, true);
  assert.equal(c.byEmail('cy@x.org')!.state, 'active');
});

test('the last accepted membership closing revokes what they were given outside memberships; a failure is owed and retried', async () => {
  let fail = true;
  const all: string[] = [];
  const { a, ownA, ownB, A, B, joined } = await world({ revokeAll: async (x) => (fail ? Promise.reject(new Error('keys store down')) : void all.push(x)) });
  const ana = await joined(ownA.id, A, 'ana@a.org');
  a.inviteVerified(ownB.id, B, 'ana@a.org', 'member', 'Ana');
  await assert.rejects(a.close(ownA.id, A, ana.id), (e: unknown) => e instanceof Error && (e.cause as Error).message === 'keys store down');
  assert.deepEqual(a.unrevoked, [{ email: 'ana@a.org' }], 'owed, with no organisation: everything outside memberships');
  fail = false;
  assert.equal(await a.retryRevocations(), 0);
  assert.deepEqual(all, [ana.id]);
  // Not owed once they have an accepted membership again.
  const ben = await joined(ownA.id, A, 'ben@a.org');
  fail = true;
  await assert.rejects(a.close(ownA.id, A, ben.id));
  a.inviteVerified(ownB.id, B, 'ben@a.org', 'member', 'Ben');
  a.join(ben.id, B);
  fail = false;
  assert.equal(await a.retryRevocations(), 0);
  assert.deepEqual(all, [ana.id], 'ben belongs to B now: nothing of theirs is revoked');
});

test('the platform restores someone every organisation shut out: they get in to nothing, until an organisation has them again', async () => {
  const { a, ownA, ownB, A, B, joined, log } = await world();
  const ana = await joined(ownA.id, A, 'ana@a.org');
  await a.close(ownA.id, A, ana.id);
  assert.throws(() => a.admit(ana.id), refused('this account is not active'));
  assert.throws(() => a.reactivate('platform', ana.id), refused('only a deactivated account can be reactivated'));
  a.restoreAccess('platform', ana.id);
  assert.equal(log.at(-1), `platform restore-access ${ana.id}`);
  assert.equal(a.admit(ana.id), ana);
  assert.deepEqual(a.choices(ana.id), []);
  assert.throws(() => a.restoreAccess('platform', ana.id), refused('they are not shut out'));
  assert.throws(() => a.restoreAccess('platform', ownA.id), refused('they are not shut out'));
  assert.throws(() => a.restoreAccess('platform', 'acct_nobody'), refused('they are not shut out'));
  a.inviteVerified(ownB.id, B, 'ana@a.org', 'member', 'Ana');
  a.join(ana.id, B);
  assert.equal(ana.reopened, undefined, 'once an organisation has them, its door decides again');
  await a.pause(ownB.id, B, ana.id);
  assert.throws(() => a.admit(ana.id), refused('this account is not active'));
  // An emailed invitation accepted after a restore clears it the same way.
  const cy = await joined(ownA.id, A, 'cy@a.org');
  await a.close(ownA.id, A, cy.id);
  a.restoreAccess('platform', cy.id);
  await joined(ownB.id, B, 'cy@a.org');
  assert.equal(cy.reopened, undefined);
  const deact = await joined(ownA.id, A, 'dee@a.org');
  await a.close(ownA.id, A, deact.id);
  a.deactivate('platform', deact.id);
  assert.throws(() => a.restoreAccess('platform', deact.id), refused('they are not shut out'), 'a deactivated account is reactivated, not restored');
});

test('an open offer lets someone shut out everywhere in, to accept it and nothing else', async () => {
  const { a, ownA, ownB, A, B, joined } = await world();
  const ana = await joined(ownA.id, A, 'ana@a.org');
  await a.pause(ownA.id, A, ana.id);
  assert.throws(() => a.admit(ana.id), refused('this account is not active'));
  a.inviteVerified(ownB.id, B, 'ana@a.org', 'member', 'Ana');
  assert.equal(a.admit(ana.id), ana);
  assert.deepEqual(a.choices(ana.id), [], 'they hold nothing until they accept');
  a.join(ana.id, B);
  assert.deepEqual(a.rolesIn(ana.id, B), ['member']);
  assert.deepEqual(a.rolesIn(ana.id, A), [], 'A\'s pause stands');
});

test('owed revocations are jobs: one retry at a time, kept across a restart, and skipped for someone resumed since', async () => {
  let fail = true;
  const done: string[] = [];
  const revokeIn = async (x: string, org: string) => {
    await new Promise((r) => setTimeout(r, 5));
    if (fail) throw new Error('down');
    done.push(`${x}@${org}`);
  };
  const q = new Queue();
  const { a, ownA, A, joined } = await world({ revokeIn }, q);
  assert.equal(a.jobs, q);
  const ana = await joined(ownA.id, A, 'ana@a.org');
  const ben = await joined(ownA.id, A, 'ben@a.org');
  await assert.rejects(a.pause(ownA.id, A, ana.id));
  await assert.rejects(a.pause(ownA.id, A, ben.id));
  const [one, two] = await Promise.all([a.retryRevocations(), a.retryRevocations()]);
  assert.deepEqual([one, two], [2, 2], 'the second waits for the first and reports what still fails');
  assert.equal([...q.jobs.values()].filter((j) => j.kind === 'accounts.revoke').length, 2, 'one job per person and organisation');
  await assert.rejects(a.pause(ownA.id, A, (await joined(ownA.id, A, 'cy@a.org')).id));
  // A restart: the queue's jobs are saved with the accounts and loaded again.
  const q2 = new Queue();
  for (const j of q.jobs.values()) q2.jobs.set(j.id, structuredClone(j));
  const r = await world({ revokeIn }, q2);
  r.a.restore(r.A, a.rows(A).filter((x) => x.email !== 'owna@a.org'));
  assert.equal(r.a.unrevoked.length, 3, 'nothing owed is forgotten');
  a.resume(ownA.id, A, ben.id);
  delete r.a.memberships.find((m) => m.account === r.a.byEmail('ben@a.org')!.id)!.paused;
  fail = false;
  assert.equal(await r.a.retryRevocations(), 0);
  assert.deepEqual(done.sort(), [`${r.a.byEmail('ana@a.org')!.id}@${A}`, `${r.a.byEmail('cy@a.org')!.id}@${A}`].sort(), 'found by address after the restart; ben, resumed since, is not revoked');
  // The same in one process: a resume before the retry leaves the new sessions alone.
  fail = true;
  await assert.rejects(a.retryRevocations().then((n) => (n ? Promise.reject(new Error(String(n))) : n)));
  a.resume(ownA.id, A, ana.id);
  done.length = 0;
  fail = false;
  await a.retryRevocations();
  assert.deepEqual(done, [`${a.byEmail('cy@a.org')!.id}@${A}`]);
  assert.deepEqual(a.unrevoked, []);
});

test('a revocation that has run out of attempts is retried too', async () => {
  let fail = true;
  const q = new Queue({ baseMs: 0 });
  const { a, ownA, A, joined } = await world({ revokeIn: async () => (fail ? Promise.reject(new Error('down')) : undefined) }, q);
  const ana = await joined(ownA.id, A, 'ana@a.org');
  await assert.rejects(a.pause(ownA.id, A, ana.id));
  for (let i = 0; i < 5; i++) await q.tick();
  assert.equal(q.dead().length, 1);
  assert.equal(a.unrevoked.length, 1, 'a dead job is still owed');
  fail = false;
  assert.equal(await a.retryRevocations(), 0);
});

test('a close nobody waits for leaves no unhandled rejection; its refusals still reject', async () => {
  const unhandled: unknown[] = [];
  const h = (e: unknown) => void unhandled.push(e);
  process.on('unhandledRejection', h);
  try {
    const { a, ownA, A, joined } = await world({ revokeIn: async () => Promise.reject(new Error('down')) });
    const ana = await joined(ownA.id, A, 'ana@a.org');
    void a.close(ownA.id, A, ana.id);
    void a.close(ownA.id, A, 'acct_nobody');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(unhandled, []);
    await assert.rejects(a.close(ownA.id, A, 'acct_nobody'), refused('not a member here'));
  } finally {
    process.off('unhandledRejection', h);
  }
});

test('a deactivated account holds no roles anywhere and is offered no choice', async () => {
  const { a, ownA, A, joined } = await world();
  const adm = await joined(ownA.id, A, 'adm@a.org', 'admin');
  a.deactivate('platform', adm.id);
  assert.deepEqual(a.rolesIn(adm.id, A), []);
  assert.deepEqual(a.choices(adm.id), []);
  assert.throws(() => a.switchTo(adm.id, A, 'admin'), /do not hold that role/);
  a.reactivate('platform', adm.id);
  assert.deepEqual(a.rolesIn(adm.id, A), ['admin']);
});

test('an owed revocation is one job per person and organisation, on the block\'s clock, and the rest of the queue is left alone', async () => {
  let fail = true;
  const revoked: string[] = [];
  const all: string[] = [];
  const { a, ownA, ownB, A, B, joined, tick } = await world({
    revokeIn: async (x, org) => (fail ? Promise.reject(new Error('down')) : void revoked.push(`${x}@${org}`)),
    revokeAll: async (x) => (fail ? Promise.reject(new Error('down')) : void all.push(x)),
  });
  const ana = await joined(ownA.id, A, 'ana@a.org');
  await joined(ownB.id, B, 'ana@a.org');
  tick(500);
  await assert.rejects(a.pause(ownB.id, B, ana.id));
  const [job] = [...a.jobs.jobs.values()];
  assert.deepEqual(job!.payload, { account: ana.id, email: 'ana@a.org', org: B });
  assert.equal(job!.key, `${ana.id}@${B}`);
  assert.equal(job!.created, 1_500, 'on the block\'s clock');
  a.resume(ownB.id, B, ana.id);
  await assert.rejects(a.pause(ownB.id, B, ana.id));
  assert.equal(a.jobs.jobs.size, 1, 'the same person and organisation owed twice is one job');
  // Closing one of two accepted memberships revokes nothing outside memberships.
  await assert.rejects(a.close(ownA.id, A, ana.id));
  assert.deepEqual(a.unrevoked.map((x) => x.org), [B, A], 'A\'s close is owed for A alone');
  const ben = await joined(ownA.id, A, 'ben@a.org');
  await assert.rejects(a.close(ownA.id, A, ben.id));
  const benAll = [...a.jobs.jobs.values()].find((j) => j.key === `${ben.id}@*`)!;
  assert.deepEqual(benAll.payload, { account: ben.id, email: 'ben@a.org' }, 'everything outside memberships names no organisation');
  // Another kind of job on the queue is neither counted, hurried nor replayed.
  const later = a.jobs.enqueue('other', {}, { runAt: 9e15 });
  const dead = a.jobs.enqueue('orphan', {});
  let flakyRuns = 0;
  a.jobs.handle('flaky', async () => {
    flakyRuns++;
    throw new Error('not ours');
  });
  const flaky = a.jobs.enqueue('flaky', {}, { maxAttempts: 1 });
  await a.jobs.tick();
  assert.equal(flaky.state, 'dead');
  assert.equal(dead.state, 'dead');
  a.jobs.cancel(a.jobs.enqueue(REVOKE_KIND, { account: ben.id, email: 'ben@a.org' }).id);
  assert.equal(a.unrevoked.length, 4, 'only revocations still owed are counted');
  fail = false;
  // The address changed since: the job still finds them by id.
  ana.email = 'ana.new@a.org';
  assert.equal(await a.retryRevocations(), 0);
  assert.deepEqual(revoked.sort(), [`${ana.id}@${A}`, `${ana.id}@${B}`, `${ben.id}@${A}`].sort(), 'ana is still paused in B, and closed in A');
  assert.deepEqual(all, [ben.id]);
  assert.equal(later.state, 'waiting');
  assert.equal(later.runAt, 9e15);
  assert.equal(dead.state, 'dead');
  assert.equal(flakyRuns, 1, 'a dead job of another kind is not replayed');
});

test('owed revocations survive a restart into a process with no revocation hooks: nothing to call, nothing left owed', async () => {
  const q = new Queue();
  const { a, ownA, A, joined } = await world({ revokeIn: async () => Promise.reject(new Error('down')), revokeAll: async () => Promise.reject(new Error('down')) }, q);
  const ana = await joined(ownA.id, A, 'ana@a.org');
  await assert.rejects(a.close(ownA.id, A, ana.id));
  assert.equal(a.unrevoked.length, 2);
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org', jobs: q });
  b.restore(A, a.rows(A));
  assert.equal(await b.retryRevocations(), 0);
});

test('platform calls refuse an account that is not there, and work without the audit hook', async () => {
  const { a } = await world();
  assert.throws(() => a.revokePlatform('platform', 'acct_nobody'), refused('they have no platform standing'));
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  b.restore('org', [{ email: 'adm@example.org', name: 'A', state: 'active', roles: ['admin'], since: 0 }, { email: 'p@example.org', name: 'P', state: 'active', roles: ['member'], since: 0 }]);
  const p = b.byEmail('p@example.org')!;
  await b.close(b.byEmail('adm@example.org')!.id, 'org', p.id);
  b.restoreAccess('platform', p.id);
  assert.equal(b.admit(p.id), p);
});

test('an offer whose sender\'s address is not known here is not taken', () => {
  const b = new Accounts({ send: async () => undefined, hash: async () => '', check: async () => false }, { baseUrl: 'https://app.example.org' });
  b.restore('org', [{ email: 'p@example.org', name: 'P', state: 'invited', roles: ['member'], since: 0, invitedBy: 'gone@example.org' }]);
  b.signInVerified('p@example.org', true);
  assert.throws(() => b.join(b.byEmail('p@example.org')!.id, 'org'), refused('whoever invited you can no longer do so; ask for a new invitation'));
});

test('a revocation owed in one organisation is owed while that membership is paused, whatever the person holds elsewhere', async () => {
  let fail = true;
  const revoked: string[] = [];
  const { a, ownA, ownB, A, B, joined } = await world({ revokeIn: async (x, org) => (fail ? Promise.reject(new Error('down')) : void revoked.push(`${x}@${org}`)) });
  const cy = await joined(ownA.id, A, 'cy@a.org');
  await joined(ownB.id, B, 'cy@a.org');
  await assert.rejects(a.pause(ownB.id, B, cy.id));
  fail = false;
  assert.equal(await a.retryRevocations(), 0);
  assert.deepEqual(revoked, [`${cy.id}@${B}`], 'live in A, paused in B: B\'s is still revoked');
});
