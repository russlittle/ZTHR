// The invitation rules, tried in the Firestore emulator: who may read what, and who may not.
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { doc, getDoc, setDoc, collection, getDocs } from 'firebase/firestore';

let env;
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-zthr', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } });
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(), 'access/invited@example.com'), { active: true, name: 'Invited' });
    await setDoc(doc(c.firestore(), 'access/paused@example.com'), { active: false, name: 'Paused' });
    await setDoc(doc(c.firestore(), 'workspaces/u-invited'), { v: 1, json: '{}', at: 'then' });
  });
});
after(async () => env.cleanup());

const as = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();

test('an invited person reads their own invitation and their own workspace', async () => {
  const db = as('u-invited', 'Invited@Example.com');
  await assertSucceeds(getDoc(doc(db, 'access/invited@example.com')));
  await assertSucceeds(getDoc(doc(db, 'workspaces/u-invited')));
  await assertSucceeds(setDoc(doc(db, 'workspaces/u-invited'), { v: 1, json: '{"words":"x"}', at: 'now' }));
});

test('nobody reads anyone else’s invitation or workspace, or lists invitations', async () => {
  const db = as('u-invited', 'invited@example.com');
  await assertFails(getDoc(doc(db, 'access/paused@example.com')));
  await assertFails(getDoc(doc(db, 'workspaces/u-other')));
  await assertFails(getDocs(collection(db, 'access')));
});

test('signed in but not invited, paused, or unverified: no workspace', async () => {
  await assertFails(setDoc(doc(as('u-x', 'stranger@example.com'), 'workspaces/u-x'), { v: 1, json: '{}', at: 'now' }));
  await assertFails(setDoc(doc(as('u-p', 'paused@example.com'), 'workspaces/u-p'), { v: 1, json: '{}', at: 'now' }));
  await assertFails(getDoc(doc(as('u-invited', 'invited@example.com', false), 'workspaces/u-invited')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'access/invited@example.com')));
});

test('no browser can invite anyone, including itself', async () => {
  await assertFails(setDoc(doc(as('u-x', 'stranger@example.com'), 'access/stranger@example.com'), { active: true }));
  await assertFails(setDoc(doc(as('u-invited', 'invited@example.com'), 'access/invited@example.com'), { active: true, admin: true }));
});

test('a workspace holds only the saved work, within a size', async () => {
  const db = as('u-invited', 'invited@example.com');
  await assertFails(setDoc(doc(db, 'workspaces/u-invited'), { v: 1, json: '{}', at: 'now', role: 'admin' }));
  await assertFails(setDoc(doc(db, 'workspaces/u-invited'), { v: 1, json: 'x'.repeat(900001), at: 'now' }));
});

test('reporting: invited people file tickets while it is switched on, read their own, and only admins triage', async () => {
  const { serverTimestamp, updateDoc, query, where } = await import('firebase/firestore');
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(), 'access/admin@example.com'), { active: true, role: 'admin' });
    await setDoc(doc(c.firestore(), 'config/feedback'), { enabled: true });
  });
  const mine = as('u-invited', 'invited@example.com');
  const t = { reporter: 'u-invited', email: 'invited@example.com', kind: 'bug', title: 'The map will not zoom', happened: 'I pressed +', expected: 'It zooms', page: '/intent', view: 'map', device: 'laptop', status: 'new', createdAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(mine, 'tickets/t1'), t));
  await assertFails(setDoc(doc(mine, 'tickets/t2'), { ...t, reporter: 'someone-else' }), 'nobody files as someone else');
  await assertFails(setDoc(doc(mine, 'tickets/t3'), { ...t, status: 'resolved' }), 'a new ticket starts new');
  await assertFails(setDoc(doc(as('u-x', 'stranger@example.com'), 'tickets/t4'), { ...t, reporter: 'u-x', email: 'stranger@example.com' }), 'the uninvited cannot file');
  await assertSucceeds(getDoc(doc(mine, 'tickets/t1')));
  await assertFails(updateDoc(doc(mine, 'tickets/t1'), { status: 'resolved' }), 'a reporter cannot triage');
  const adm = as('u-admin', 'admin@example.com');
  await assertSucceeds(getDocs(collection(adm, 'tickets')));
  await assertSucceeds(updateDoc(doc(adm, 'tickets/t1'), { status: 'triaged', severity: 'minor', triagedBy: 'admin@example.com', triagedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(adm, 'tickets/t1'), { title: 'rewritten' }), 'triage never rewrites what the person said');
  await assertFails(getDocs(collection(mine, 'tickets')), 'a reporter cannot list everyone’s tickets');
  await assertSucceeds(getDocs(query(collection(mine, 'tickets'), where('reporter', '==', 'u-invited'))));
  await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'config/feedback'), { enabled: false }));
  await assertFails(setDoc(doc(mine, 'tickets/t5'), t), 'switched off, nothing new is filed');
});

// ---------------------------------------------------------------- the admin surface
// The people block (intent/blocks/people) decides each change; these rules must decide the same. Every case in its
// table is written here exactly as the page writes it, and the rules must allow or refuse it as the block does.
const { CASES, SEED, SIGNED_IN, write } = await import('../blocks/people/index.ts');
const { serverTimestamp, updateDoc, deleteDoc, Timestamp } = await import('firebase/firestore');

const uid = (email) => `u-${email.split('@')[0]}`;
async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    for (const [email, r] of Object.entries(SEED)) await setDoc(doc(c.firestore(), `access/${email}`), r);
    for (const email of SIGNED_IN) await setDoc(doc(c.firestore(), `signins/${email}`), { at: Timestamp.now(), uid: uid(email) });
  });
}
// The write the page makes for a change: the store's own clock for at and changedAt.
function send(db, w) {
  const ref = doc(db, w.path);
  if (w.mode === 'create') return setDoc(ref, { ...w.fields, at: serverTimestamp(), changedAt: serverTimestamp() });
  if (w.mode === 'update') return updateDoc(ref, { ...w.fields, changedAt: serverTimestamp() });
  return setDoc(ref, { ...w.fields, changedAt: serverTimestamp() }, { merge: true });
}

test('admin surface: the rules answer every case in the people block’s table as the block does', async () => {
  for (const c of CASES) {
    await seed();
    const attempt = send(as(uid(c.by), c.by), write(c.by, c.ask));
    if (c.allowed) await assertSucceeds(attempt, c.why);
    else await assertFails(attempt, c.why);
  }
});

test('admin surface: an admin reads and lists everyone; nobody else lists, or reads another’s record', async () => {
  await seed();
  const adm = as('u-admin', 'admin@example.com');
  await assertSucceeds(getDocs(collection(adm, 'access')));
  await assertSucceeds(getDoc(doc(adm, 'access/member@example.com')));
  await assertSucceeds(getDocs(collection(adm, 'signins')));
  const mem = as('u-member', 'member@example.com');
  await assertFails(getDocs(collection(mem, 'access')));
  await assertFails(getDoc(doc(mem, 'access/admin@example.com')));
  await assertFails(getDocs(collection(mem, 'signins')));
  await assertFails(getDocs(collection(as('u-pausedadmin', 'pausedadmin@example.com'), 'access')), 'a paused admin lists nothing');
  await assertFails(getDocs(collection(as('u-admin', 'admin@example.com', false), 'access')), 'nor an unverified one');
});

test('admin surface: every change is stamped with the admin’s own address and the server’s time', async () => {
  await seed();
  const adm = as('u-admin', 'admin@example.com');
  const base = { active: true, state: 'invited', name: 'New', role: 'member', invitedBy: 'admin@example.com', changedBy: 'admin@example.com' };
  const at = { at: serverTimestamp(), changedAt: serverTimestamp() };
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, invitedBy: 'admin2@example.com' }), 'invitedBy is the admin');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, changedBy: 'admin2@example.com' }), 'changedBy is the admin');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, at: Timestamp.fromMillis(0), changedAt: serverTimestamp() }), 'at is the server’s time');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, at: serverTimestamp() }), 'changedAt is required');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, state: 'active' }), 'a record starts invited');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, active: false }), 'an invitation opens the door');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, extra: true }), 'nothing but the record’s fields');
  await assertFails(setDoc(doc(adm, 'access/N1@example.com'), { ...base, ...at }), 'records are kept under the address in lower case');
  await assertFails(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, areas: 'cpl' }), 'areas is a list');
  await assertSucceeds(setDoc(doc(adm, 'access/n1@example.com'), { ...base, ...at, areas: ['cpl'] }));
  await assertFails(updateDoc(doc(adm, 'access/member@example.com'), { active: false, state: 'deactivated', changedBy: 'admin2@example.com', changedAt: serverTimestamp() }), 'a pause names the admin');
  await assertFails(updateDoc(doc(adm, 'access/member@example.com'), { active: false, state: 'deactivated', changedBy: 'admin@example.com' }), 'a pause carries the server’s time');
  await assertFails(updateDoc(doc(adm, 'access/member@example.com'), { invitedBy: 'admin@example.com', changedBy: 'admin@example.com', changedAt: serverTimestamp() }), 'who invited them is never rewritten');
  await assertFails(updateDoc(doc(adm, 'access/member@example.com'), { active: true, state: 'deactivated', changedBy: 'admin@example.com', changedAt: serverTimestamp() }), 'a paused record is never marked active');
  await assertSucceeds(updateDoc(doc(adm, 'access/member@example.com'), { active: false, state: 'deactivated', changedBy: 'admin@example.com', changedAt: serverTimestamp() }));
});

test('admin surface: nobody grants themselves admin or writes their own record; nobody deletes a record', async () => {
  await seed();
  const mem = as('u-member', 'member@example.com');
  await assertFails(updateDoc(doc(mem, 'access/member@example.com'), { role: 'admin', changedBy: 'member@example.com', changedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(mem, 'access/member@example.com'), { role: 'admin' }, { merge: true }));
  const adm = as('u-admin', 'admin@example.com');
  await assertFails(updateDoc(doc(adm, 'access/admin@example.com'), { name: 'Renamed', changedBy: 'admin@example.com', changedAt: serverTimestamp() }), 'not even an admin’s own name');
  await assertFails(deleteDoc(doc(adm, 'access/member@example.com')), 'pause instead');
  await assertFails(deleteDoc(doc(adm, 'access/closed@example.com')), 'a closed record is kept');
  await assertFails(deleteDoc(doc(adm, 'config/feedback')));
  await assertFails(deleteDoc(doc(adm, 'signins/member@example.com')));
});

test('admin surface: an admin cannot read or write another person’s workspace', async () => {
  await seed();
  await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'workspaces/u-member'), { v: 1, json: '{}', at: 'then' }));
  const adm = as('u-admin', 'admin@example.com');
  await assertFails(getDoc(doc(adm, 'workspaces/u-member')));
  await assertFails(setDoc(doc(adm, 'workspaces/u-member'), { v: 1, json: '{"words":"mine now"}', at: 'now' }));
  await assertFails(deleteDoc(doc(adm, 'workspaces/u-member')));
});

test('admin surface: reporting is switched by an admin, as themselves, and by nobody else', async () => {
  await seed();
  const adm = as('u-admin', 'admin@example.com');
  await assertSucceeds(setDoc(doc(adm, 'config/feedback'), { enabled: true, changedBy: 'admin@example.com', changedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(adm, 'config/feedback'), { enabled: 'yes', changedBy: 'admin@example.com', changedAt: serverTimestamp() }), 'on or off');
  await assertFails(setDoc(doc(adm, 'config/feedback'), { enabled: false, changedBy: 'member@example.com', changedAt: serverTimestamp() }), 'as themselves');
  await assertFails(setDoc(doc(adm, 'config/feedback'), { enabled: false }), 'stamped');
  await assertFails(setDoc(doc(as('u-member', 'member@example.com'), 'config/feedback'), { enabled: false, changedBy: 'member@example.com', changedAt: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(as('u-member', 'member@example.com'), 'config/feedback')), 'the invited still read the switch');
});

test('admin surface: each invited person records their own sign-in, with the server’s time', async () => {
  await seed();
  const mem = as('u-member', 'member@example.com');
  await assertSucceeds(setDoc(doc(mem, 'signins/member@example.com'), { at: serverTimestamp(), uid: 'u-member' }));
  await assertFails(setDoc(doc(mem, 'signins/admin@example.com'), { at: serverTimestamp(), uid: 'u-member' }), 'only their own');
  await assertFails(setDoc(doc(mem, 'signins/member@example.com'), { at: Timestamp.fromMillis(0), uid: 'u-member' }), 'the server’s time');
  await assertFails(setDoc(doc(mem, 'signins/member@example.com'), { at: serverTimestamp(), uid: 'u-other' }), 'their own uid');
  await assertFails(setDoc(doc(as('u-paused', 'paused@example.com'), 'signins/paused@example.com'), { at: serverTimestamp(), uid: 'u-paused' }), 'not while paused');
  await assertFails(getDoc(doc(mem, 'signins/member@example.com')), 'only admins read them');
});

test('admin surface: the audit chain is appended by an admin as themselves, in order, and never rewritten', async () => {
  await seed();
  const adm = as('u-admin', 'admin@example.com');
  const h = (c) => c.repeat(64);
  const entry = (n, prev, x = {}) => ({ n, at: new Date().toISOString(), actor: 'admin@example.com', action: 'invite', target: 'new@example.com', detail: { role: 'member' }, prev, hash: h(String(n)), ...x });
  await assertFails(setDoc(doc(adm, 'audit/1'), entry(1, h('f'))), 'the first entry follows the genesis');
  await assertFails(setDoc(doc(adm, 'audit/2'), entry(2, h('0'))), 'no entry before the first');
  await assertFails(setDoc(doc(adm, 'audit/1'), entry(1, h('0'), { actor: 'admin2@example.com' })), 'as themselves');
  await assertFails(setDoc(doc(adm, 'audit/7'), entry(1, h('0'))), 'filed under its own number');
  await assertFails(setDoc(doc(as('u-member', 'member@example.com'), 'audit/1'), entry(1, h('0'), { actor: 'member@example.com' })), 'admins only');
  await assertSucceeds(setDoc(doc(adm, 'audit/1'), entry(1, h('0'))));
  await assertFails(setDoc(doc(adm, 'audit/1'), entry(1, h('0'))), 'entry 1 is taken: a second writer loses the race');
  await assertFails(setDoc(doc(adm, 'audit/2'), entry(2, h('9'))), 'it follows the entry before it');
  await assertSucceeds(setDoc(doc(adm, 'audit/2'), entry(2, h('1'))));
  await assertFails(updateDoc(doc(adm, 'audit/1'), { target: 'someone-else@example.com' }));
  await assertFails(deleteDoc(doc(adm, 'audit/2')));
  await assertSucceeds(getDocs(collection(adm, 'audit')));
  await assertFails(getDocs(collection(as('u-member', 'member@example.com'), 'audit')));
});
