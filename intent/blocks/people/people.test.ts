import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ADMIN_AREA, CASES, MAX_TEXT, ORG, People, Refused, ROLES, SEED, SIGNED_IN, areaPolicy, mayOpen, stateOf, write, type AccessRecord } from './index.ts';

const AREAS = ['intent', 'mission', 'cpl'];
const seen = Object.fromEntries(SIGNED_IN.map((e, i) => [e, 1000 + i]));
const fresh = () => new People({ areas: AREAS, records: SEED, seen });
const refused = (why: string) => (e: unknown) => e instanceof Refused && e.message === why;

test('the block answers every case as the table says, and as the database rules are tried against', async () => {
  assert.ok(CASES.length >= 30);
  assert.ok(CASES.some((c) => c.allowed) && CASES.some((c) => !c.allowed));
  for (const c of CASES) {
    const p = fresh();
    const got = await p.apply(c.by, c.ask).then(
      (w) => {
        assert.deepEqual(w, write(c.by, c.ask), `${c.why}: an allowed change writes exactly what the rules are tried with`);
        return true;
      },
      (e: unknown) => {
        assert.ok(e instanceof Refused, `${c.why}: refused with a reason, not broken (${String(e)})`);
        return false;
      },
    );
    assert.equal(got, c.allowed, c.why);
  }
});

test('the table is pinned: the rules test reads this same table, so a change to it is a change to both', () => {
  const print = createHash('sha256').update(JSON.stringify({ SEED, SIGNED_IN, CASES })).digest('hex');
  assert.equal(print, '5a65cdff4ab1e56b1196a65f8904a0c39e075ed22815235dbf698fc90d3e4de5');
});

test('the seed: everyone who acts has signed in, and the table names only people in it or strangers', () => {
  assert.deepEqual(SIGNED_IN, ['admin@example.com', 'admin2@example.com', 'member@example.com', 'pausedadmin@example.com']);
  assert.equal(SEED['invited@example.com']!.state, 'invited');
  assert.deepEqual(Object.keys(SEED).sort(), ['admin2@example.com', 'admin@example.com', 'closed@example.com', 'invited@example.com', 'member@example.com', 'paused@example.com', 'pausedadmin@example.com']);
  assert.equal(ORG, 'people');
  assert.equal(ADMIN_AREA, 'admin');
  assert.equal(MAX_TEXT, 320);
  assert.deepEqual(ROLES, ['member', 'admin']);
});

test('write: an invitation creates the record, stamped by the admin, with the areas once each', () => {
  assert.deepEqual(write(' Admin@Example.com ', { op: 'invite', email: ' New@Example.com ', name: '  New Person ', areas: ['cpl', 'cpl', 'intent'] }), {
    path: 'access/new@example.com',
    mode: 'create',
    fields: { active: true, state: 'invited', name: 'New Person', role: 'member', areas: ['cpl', 'intent'], invitedBy: 'admin@example.com', changedBy: 'admin@example.com' },
    audit: { actor: 'admin@example.com', action: 'invite', target: 'new@example.com', detail: { role: 'member', areas: ['cpl', 'intent'] } },
  });
  assert.deepEqual(write('a@example.com', { op: 'invite', email: 'n@example.com', role: 'admin' }), {
    path: 'access/n@example.com',
    mode: 'create',
    fields: { active: true, state: 'invited', name: 'n@example.com', role: 'admin', invitedBy: 'a@example.com', changedBy: 'a@example.com' },
    audit: { actor: 'a@example.com', action: 'invite', target: 'n@example.com', detail: { role: 'admin' } },
  });
  assert.equal(write('a@example.com', { op: 'invite' }).path, 'access/');
});

test('write: pause, resume, make admin and close update the record; reporting sets its switch', () => {
  const u = (op: 'pause' | 'resume' | 'make-admin' | 'close') => write('A@example.com', { op, email: 'P@example.com' });
  const audit = (action: string) => ({ actor: 'a@example.com', action, target: 'p@example.com' });
  assert.deepEqual(u('pause'), { path: 'access/p@example.com', mode: 'update', fields: { active: false, state: 'deactivated', changedBy: 'a@example.com' }, audit: audit('pause') });
  assert.deepEqual(u('resume'), { path: 'access/p@example.com', mode: 'update', fields: { active: true, state: 'active', changedBy: 'a@example.com' }, audit: audit('resume') });
  assert.deepEqual(u('make-admin'), { path: 'access/p@example.com', mode: 'update', fields: { role: 'admin', changedBy: 'a@example.com' }, audit: audit('make-admin') });
  assert.deepEqual(u('close'), { path: 'access/p@example.com', mode: 'update', fields: { active: false, state: 'offboarded', changedBy: 'a@example.com' }, audit: audit('close') });
  assert.deepEqual(write('A@example.com', { op: 'feedback-on' }), { path: 'config/feedback', mode: 'set', fields: { enabled: true, changedBy: 'a@example.com' }, audit: { actor: 'a@example.com', action: 'feedback-on', target: 'config/feedback' } });
  assert.deepEqual(write('A@example.com', { op: 'feedback-off' }), { path: 'config/feedback', mode: 'set', fields: { enabled: false, changedBy: 'a@example.com' }, audit: { actor: 'a@example.com', action: 'feedback-off', target: 'config/feedback' } });
  assert.equal(write('a@example.com', { op: 'pause' }).path, 'access/');
});

test('apply refuses with the reason: a role, an area, a length, and what accounts decides', async () => {
  const p = fresh();
  const by = 'admin@example.com';
  await assert.rejects(p.apply(by, { op: 'invite', email: 'n@example.com', role: 'owner' as 'admin' }), refused('the role is member or admin'));
  await assert.rejects(p.apply(by, { op: 'invite', email: 'n@example.com', areas: ['cpl', 'payroll'] }), refused('payroll is not an area here'));
  await assert.rejects(p.apply(by, { op: 'invite', email: 'n@example.com', name: 'x'.repeat(321) }), refused('a name or address is at most 320 characters'));
  await assert.rejects(p.apply(by, { op: 'invite', email: `${'x'.repeat(309)}@example.com` }), refused('a name or address is at most 320 characters'));
  const longest = `${'x'.repeat(64)}@${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(57), 'com'].join('.')}`;
  assert.equal(longest.length, 318, 'the longest address there is: 64 before @, 253 after');
  assert.equal((await p.apply(by, { op: 'invite', email: longest, name: ` ${'y'.repeat(320)} ` })).mode, 'create', 'a name of exactly the limit, after trimming');
  await assert.rejects(p.apply(by, { op: 'invite', email: `${'x'.repeat(65)}@example.com` }), refused('give an email address'), 'more than 64 before @ is no address');
  await assert.rejects(p.apply(by, { op: 'invite', email: 'not an address' }), refused('give an email address'));
  await assert.rejects(p.apply(by, { op: 'invite' }), refused('give an email address'));
  await assert.rejects(p.apply(by, { op: 'pause' }), refused('not a member here'));
  await assert.rejects(p.apply(by, { op: 'make-admin', email: 'ADMIN2@example.com' }), refused('already an admin'));
  await assert.rejects(p.apply(by, { op: 'make-admin', email: 'nobody@example.com' }), refused('not a member here'));
  await assert.rejects(p.apply(by, { op: 'make-admin', email: 'admin@example.com' }), refused('already an admin'));
  await assert.rejects(p.apply('member@example.com', { op: 'feedback-on' }), refused('only an active admin switches reporting'));
  await assert.rejects(p.apply('stranger@example.com', { op: 'feedback-on' }), refused('only an active admin switches reporting'));
  await assert.rejects(p.apply('member@example.com', { op: 'make-admin', email: 'member@example.com' }), refused('only an owner or admin manages people'));
  await assert.rejects(p.apply('admin@example.com', { op: 'pause', email: 'admin@example.com' }), refused('nobody changes their own access'));
  assert.equal((await p.apply(' ADMIN@example.com ', { op: 'pause', email: ' Member@Example.com ' })).path, 'access/member@example.com', 'addresses in any form');
  assert.equal((await p.apply(by, { op: 'invite', email: 'm@example.com', areas: ['cpl'] })).fields['areas'] instanceof Array, true);
});

test('apply decides in sequence: what one change did, the next sees', async () => {
  const p = fresh();
  await p.apply('admin@example.com', { op: 'invite', email: 'n@example.com', name: 'N' });
  await assert.rejects(p.apply('admin@example.com', { op: 'invite', email: 'n@example.com', name: 'N' }), refused('already a member: change their role instead'));
  await p.apply('admin@example.com', { op: 'make-admin', email: 'member@example.com' });
  assert.equal(p.isAdmin('member@example.com'), true);
  await p.apply('member@example.com', { op: 'pause', email: 'admin2@example.com' });
  assert.equal(p.isAdmin('admin2@example.com'), false, 'a paused admin is not an admin');
  await p.apply('admin@example.com', { op: 'close', email: 'paused@example.com' });
  await assert.rejects(p.apply('admin@example.com', { op: 'resume', email: 'paused@example.com' }), refused('not a member here'));
});

test('isAdmin: an active admin only', () => {
  const p = fresh();
  assert.equal(p.isAdmin('Admin@example.com'), true);
  assert.equal(p.isAdmin('member@example.com'), false);
  assert.equal(p.isAdmin('pausedadmin@example.com'), false);
  assert.equal(p.isAdmin('nobody@example.com'), false);
  const q = new People({ areas: AREAS, records: { 'a@example.com': { active: true, state: 'invited', role: 'admin' } } });
  assert.equal(q.isAdmin('a@example.com'), false, 'an admin who has not signed in yet');
});

test('stateOf: the stored state, an invitation taken once signed in, and a record with no state reads from active', () => {
  assert.equal(stateOf({ active: true, state: 'invited' }, false), 'invited');
  assert.equal(stateOf({ active: true, state: 'invited' }, true), 'active');
  assert.equal(stateOf({ active: false, state: 'deactivated' }, true), 'deactivated');
  assert.equal(stateOf({ active: false, state: 'offboarded' }, true), 'offboarded');
  assert.equal(stateOf({ active: true }, false), 'active');
  assert.equal(stateOf({ active: false }, true), 'deactivated');
});

test('mayOpen: admins open everything and the admin surface; others the areas granted, or all but the admin surface', () => {
  const pol = areaPolicy(AREAS);
  const r = (x: Partial<AccessRecord>): AccessRecord => ({ active: true, state: 'active', ...x });
  for (const a of [...AREAS, ADMIN_AREA]) assert.equal(mayOpen(r({ role: 'admin' }), a, pol), true, a);
  for (const a of AREAS) assert.equal(mayOpen(r({}), a, pol), true, `everything granted: ${a}`);
  assert.equal(mayOpen(r({}), ADMIN_AREA, pol), false);
  assert.equal(mayOpen(r({ role: 'member', areas: ['cpl'] }), 'cpl', pol), true);
  assert.equal(mayOpen(r({ areas: ['cpl'] }), 'intent', pol), false);
  assert.equal(mayOpen(r({ areas: [] }), 'intent', pol), false, 'an empty list opens nothing');
  assert.equal(mayOpen(r({ areas: ['cpl'] }), ADMIN_AREA, pol), false);
  assert.equal(mayOpen(r({}), 'payroll', pol), false, 'an area that is not here');
  assert.equal(mayOpen(r({}), 'cpl/../admin', pol), false);
  assert.equal(mayOpen(r({ active: false, state: 'deactivated' }), 'cpl', pol), false);
  assert.equal(mayOpen(r({ active: false, state: 'offboarded', role: 'admin' }), ADMIN_AREA, pol), false);
  assert.equal(mayOpen(r({ active: true, state: 'offboarded' }), 'cpl', pol), false, 'a closed record opens nothing even if marked active');
  assert.equal(mayOpen(r({ active: false, state: 'active' }), 'cpl', pol), false, 'nor an active one marked closed');
  assert.equal(mayOpen(r({ state: 'invited' }), 'cpl', pol), true, 'a person signing in for the first time');
  assert.equal(mayOpen(undefined, 'cpl', pol), false);
});

test('areaPolicy: one rule for the admin surface, then one per area, each for the area and below it', () => {
  const pol = areaPolicy(['cpl']);
  const sub = (groups: string[]) => ({ user: ORG, groups, level: 'one_factor' as const });
  const at = (path: string, groups: string[]) => pol.decide({ host: ORG, path, method: 'GET', subject: sub(groups) }, 0);
  assert.equal(at('/cpl/forms/1', ['area:cpl']).action, 'allow');
  assert.equal(at('/cpl', ['area:cpl']).rule, 'cpl');
  assert.equal(at('/admin/x', ['admin']).rule, 'admin');
  assert.equal(at('/admin', ['all-areas']).action, 'deny');
  assert.equal(at('/cpl', ['all-areas']).action, 'allow');
  assert.equal(at('/cpl', ['area:intent']).action, 'deny');
  assert.equal(pol.decide({ host: ORG, path: '/cpl', method: 'POST', subject: sub(['admin']) }, 0).action, 'deny', 'opening is a read');
  assert.equal(pol.decide({ host: ORG, path: '/cpl', method: 'GET', subject: null }, 0).action, 'authenticate', 'not signed in: sign in first');
  assert.equal(pol.explain({ host: ORG, path: '/x', method: 'GET' }).length, 2);
});

test('canOpen reads the stored record by address', () => {
  const p = new People({ areas: AREAS, records: { 'C@example.com': { active: true, state: 'active', areas: ['cpl'] }, 'm@example.com': { active: true } } });
  assert.equal(p.canOpen('c@example.com', 'cpl'), true);
  assert.equal(p.canOpen(' C@EXAMPLE.com', 'intent'), false);
  assert.equal(p.canOpen('m@example.com', 'mission'), true);
  assert.equal(p.canOpen('x@example.com', 'cpl'), false);
  assert.deepEqual(p.areas, AREAS);
});

test('roster: everyone by address, with who invited them, when, the last change and the last sign-in', () => {
  const p = new People({
    areas: AREAS,
    records: {
      'zed@example.com': { active: true, state: 'invited', name: 'Zed', role: 'member', areas: ['cpl'], invitedBy: 'admin@example.com', at: 10, changedBy: 'admin@example.com', changedAt: 11 },
      'Admin@example.com': { active: true, role: 'admin', name: 'Admin' },
      'old@example.com': { active: false, state: 'offboarded' },
      'new@example.com': { active: true, state: 'invited', role: 'owner' },
    },
    seen: { 'admin@example.com': 99, 'zed@example.com': 50 },
  });
  assert.deepEqual(p.roster(), [
    { email: 'admin@example.com', name: 'Admin', state: 'active', role: 'admin', lastSignIn: 99 },
    { email: 'new@example.com', name: 'new@example.com', state: 'invited', role: 'member' },
    { email: 'old@example.com', name: 'old@example.com', state: 'offboarded', role: 'member' },
    { email: 'zed@example.com', name: 'Zed', state: 'active', role: 'member', areas: ['cpl'], invitedBy: 'admin@example.com', at: 10, changedBy: 'admin@example.com', changedAt: 11, lastSignIn: 50 },
  ]);
  assert.deepEqual(new People({ areas: [], records: {} }).roster(), []);
  const q = new People({ areas: [], records: { 'b@example.com': { active: true }, 'a@example.com': { active: true } }, seen: { 'b@example.com': 0 } });
  assert.deepEqual(q.roster().map((x) => [x.email, x.lastSignIn]), [['a@example.com', undefined], ['b@example.com', 0]], 'sorted, and a sign-in at time zero is still a sign-in');
  assert.equal('lastSignIn' in q.roster()[0]!, false);
});

test('a record kept with who invited them is restored into accounts, and an invitation from it is decided as any other', async () => {
  const p = new People({ areas: AREAS, records: { 'a@example.com': { active: true, role: 'admin', invitedBy: 'root@example.com', at: 5 } }, seen: { 'a@example.com': 1 } });
  assert.equal((await p.apply('a@example.com', { op: 'invite', email: 'b@example.com' })).mode, 'create');
  assert.equal(p.roster()[0]!.invitedBy, 'root@example.com');
  assert.equal(p.roster()[0]!.at, 5);
  assert.deepEqual(p.roster()[1], { email: 'b@example.com', name: 'b@example.com', state: 'invited', role: 'member' }, 'invited since the records were read: what accounts holds');
  await p.apply('a@example.com', { op: 'make-admin', email: 'b@example.com' });
  assert.equal(p.roster()[1]!.role, 'admin');
});
