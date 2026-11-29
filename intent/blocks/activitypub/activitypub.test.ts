import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import {
  ApError, AS_CONTEXT, CollectionStore, Inbox, PUBLIC, accept, actorFromWebfinger, announce, asArray, block, checkId, create, deliver, digestOf, follow, hasActivityStreamsContext, hostOf, idOf,
  like, makeActor, move, parseAcct, parseSignatureHeader, planDelivery, reject, remove, signRequest, typesOf, undo, update, validateActivity, validateActor, verifyRequest, webfinger, withContext, type Doc, type Json,
} from './index.ts';

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ed = generateKeyPairSync('ed25519');
const pem = rsa.publicKey.export({ type: 'spki', format: 'pem' }) as string;

const ALICE = 'https://a.example/users/alice';
const BOB = 'https://b.example/users/bob';
const note = (id: string, by: string): Doc => ({ id, type: 'Note', attributedTo: by, content: '<p>hi</p>', to: [PUBLIC], cc: [`${by}/followers`], published: '2026-11-28T12:00:00Z' });

let n = 0;
const inbox = (manual = false) => new Inbox({ self: ALICE, manuallyApprovesFollowers: manual, newId: (l) => `https://a.example/activities/${l}-${++n}` });

test('an actor document has the required parts, the security context and a key owned by the actor', () => {
  const a = makeActor({ id: ALICE, preferredUsername: 'alice', name: 'Alice', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox`, followers: `${ALICE}/followers`, sharedInbox: 'https://a.example/inbox', publicKeyPem: pem, manuallyApprovesFollowers: false });
  assert.deepEqual(a['@context'], [AS_CONTEXT, 'https://w3id.org/security/v1']);
  assert.deepEqual(a['publicKey'], { id: `${ALICE}#main-key`, owner: ALICE, publicKeyPem: pem });
  const v = validateActor(a);
  assert.equal(v.sharedInbox, 'https://a.example/inbox');
  assert.equal(v.keyId, `${ALICE}#main-key`);
  assert.throws(() => makeActor({ id: 'http://a.example/x', preferredUsername: 'x', inbox: 'i', outbox: 'o' }), /https/);
  assert.throws(() => makeActor({ id: ALICE, preferredUsername: 'bad name!', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` }), /preferredUsername/);
});

test('actor checks refuse an inbox on another host, a key owned by someone else, and a non-actor type', () => {
  const ok = makeActor({ id: ALICE, preferredUsername: 'alice', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox`, publicKeyPem: pem });
  assert.throws(() => validateActor({ ...ok, inbox: 'https://evil.example/inbox' }), (e: unknown) => e instanceof ApError && e.code === 'forbidden');
  assert.throws(() => validateActor({ ...ok, publicKey: { id: `${ALICE}#k`, owner: BOB, publicKeyPem: pem } }), /not owned/);
  assert.throws(() => validateActor({ ...ok, type: 'Note' }), /not an actor type/);
  assert.throws(() => validateActor({ ...ok, publicKey: { id: `${ALICE}#k`, owner: ALICE, publicKeyPem: 'nope' } }), /not PEM/);
});

test('WebFinger: the answer points at the actor, and an answer about someone else is refused', () => {
  assert.deepEqual(parseAcct('acct:Alice@A.Example'), { user: 'Alice', host: 'a.example' });
  assert.deepEqual(parseAcct('@bob@b.example'), { user: 'bob', host: 'b.example' });
  assert.throws(() => parseAcct('not an acct'), ApError);
  const jrd = webfinger('alice', 'a.example', ALICE);
  assert.equal(jrd['subject'], 'acct:alice@a.example');
  assert.equal(actorFromWebfinger(jrd, 'alice@a.example'), ALICE);
  assert.throws(() => actorFromWebfinger(jrd, 'bob@a.example'), /another subject/);
  assert.throws(() => actorFromWebfinger({ subject: 'acct:alice@a.example', links: [] }, 'alice@a.example'), /no ActivityPub link/);
  assert.throws(() => actorFromWebfinger({ subject: 'acct:alice@a.example', links: [{ rel: 'self', type: 'application/activity+json', href: 'http://a.example/x' }] }, 'alice@a.example'), /https/);
});

test('activity builders produce the documented shapes', () => {
  const c = create('https://a.example/a/1', ALICE, note('https://a.example/n/1', ALICE));
  assert.equal(c['type'], 'Create');
  assert.deepEqual(c['to'], [PUBLIC]);
  assert.deepEqual(c['cc'], [`${ALICE}/followers`]);
  assert.equal(c['published'], '2026-11-28T12:00:00Z');
  assert.equal(c['@context'], AS_CONTEXT);
  assert.deepEqual(remove('https://a.example/a/2', ALICE, 'https://a.example/n/1')['object'], { id: 'https://a.example/n/1', type: 'Tombstone' });
  const f = follow('https://a.example/a/3', ALICE, BOB);
  assert.deepEqual([f['type'], f['object'], f['to']], ['Follow', BOB, [BOB]]);
  const acc = accept('https://b.example/a/4', BOB, f);
  assert.deepEqual([acc['type'], acc['to']], ['Accept', [ALICE]]);
  const u = undo('https://a.example/a/5', ALICE, f);
  assert.equal((u['object'] as Doc)['id'], 'https://a.example/a/3');
  assert.deepEqual(announce('https://a.example/a/6', ALICE, 'https://b.example/n/9')['to'], [PUBLIC]);
  const mv = move('https://a.example/a/7', ALICE, ALICE, BOB);
  assert.deepEqual([mv['object'], mv['target']], [ALICE, BOB]);
  assert.ok(hasActivityStreamsContext(like('https://a.example/a/8', ALICE, 'https://b.example/n/9')));
  assert.equal(block('https://a.example/a/9', ALICE, BOB)['type'], 'Block');
  assert.equal(update('https://a.example/a/10', ALICE, note('https://a.example/n/1', ALICE))['type'], 'Update');
});

test('validateActivity refuses missing context, unknown types, missing parts, non-https ids and deep or huge documents', () => {
  const good = create('https://a.example/a/1', ALICE, note('https://a.example/n/1', ALICE));
  assert.equal(validateActivity(good).type, 'Create');
  const bad = (d: unknown, re: RegExp) => assert.throws(() => validateActivity(d), re);
  bad('x', /JSON object/);
  bad({ ...good, '@context': 'https://example.com/other' }, /@context/);
  bad({ ...good, type: 'Frobnicate' }, /not an activity type/);
  bad({ ...good, id: 'http://a.example/a/1' }, /https/);
  bad({ ...good, actor: undefined }, /actor is missing/);
  bad({ ...good, object: undefined }, /needs an object/);
  bad({ ...good, object: 'https://a.example/n/1' }, /embedded/);
  bad({ ...good, object: { ...note('https://a.example/n/1', ALICE), x: 'y'.repeat(1_100_000) } }, /1 MB/);
  let deep: Doc = { v: 1 };
  for (let i = 0; i < 20; i++) deep = { v: deep };
  bad({ ...good, object: { ...note('https://a.example/n/1', ALICE), deep } }, /nesting/);
});

test('spoofing is refused: objects on another host, someone else’s attribution, moving another actor', () => {
  const cross = create('https://a.example/a/1', ALICE, note('https://evil.example/n/1', ALICE));
  assert.throws(() => validateActivity(cross), (e: unknown) => e instanceof ApError && e.code === 'forbidden' && /another host/.test(e.message));
  assert.throws(() => validateActivity(update('https://a.example/a/2', ALICE, note('https://b.example/n/1', BOB))), /another host/);
  assert.throws(() => validateActivity(remove('https://a.example/a/3', ALICE, 'https://b.example/n/1')), /another host/);
  assert.throws(() => validateActivity(create('https://a.example/a/4', ALICE, note('https://a.example/n/4', BOB))), /attributed to someone other/);
  assert.throws(() => validateActivity(move('https://a.example/a/5', ALICE, BOB, 'https://a.example/users/new')), /only an actor can move itself/);
});

test('the inbox refuses a signer who is not the activity actor, and a replayed id', () => {
  const ib = inbox();
  const f = follow('https://b.example/a/1', BOB, ALICE);
  assert.throws(() => ib.receive(f, 'https://c.example/users/carol'), (e: unknown) => e instanceof ApError && e.code === 'forbidden');
  const r = ib.receive(f, BOB);
  assert.equal(r.status, 'processed');
  assert.throws(() => ib.receive(f, BOB), (e: unknown) => e instanceof ApError && e.code === 'duplicate');
});

test('Follow is accepted at once, with an Accept to send; with manual approval it waits, then approve or deny', () => {
  const ib = inbox();
  const r = ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB);
  assert.deepEqual(r.events, [{ kind: 'follower-added', actor: BOB }]);
  assert.deepEqual([...ib.followers], [BOB]);
  assert.equal(r.outgoing[0]!['type'], 'Accept');
  assert.equal(((r.outgoing[0]!['object']) as Doc)['id'], 'https://b.example/a/1');
  assert.equal(r.outgoing[0]!['actor'], ALICE);

  const m = inbox(true);
  const w = m.receive(follow('https://b.example/a/2', BOB, ALICE), BOB);
  assert.deepEqual(w.events, [{ kind: 'follow-request', actor: BOB, activity: 'https://b.example/a/2' }]);
  assert.equal(m.followers.size, 0);
  const acc = m.approve('https://b.example/a/2');
  assert.equal(acc['type'], 'Accept');
  assert.deepEqual([...m.followers], [BOB]);
  m.receive(follow('https://b.example/a/3', 'https://b.example/users/zed', ALICE), 'https://b.example/users/zed');
  assert.equal(m.deny('https://b.example/a/3')['type'], 'Reject');
  assert.equal(m.followers.has('https://b.example/users/zed'), false);
  assert.throws(() => m.approve('https://b.example/a/missing'), /no such follow request/);
  assert.equal(inbox().receive(follow('https://b.example/a/9', BOB, 'https://a.example/users/other'), BOB).status, 'ignored');
});

test('our Follow is matched by the Accept, and an Accept from anyone else is refused', () => {
  const ib = inbox();
  const f = ib.startFollow(BOB);
  assert.equal(ib.following.get(BOB), 'pending');
  const wrong = accept('https://c.example/a/1', 'https://c.example/users/carol', f);
  assert.throws(() => ib.receive(wrong, 'https://c.example/users/carol'), /someone other than who was asked/);
  const r = ib.receive(accept('https://b.example/a/2', BOB, f), BOB);
  assert.deepEqual(r.events, [{ kind: 'follow-accepted', actor: BOB }]);
  assert.equal(ib.following.get(BOB), 'accepted');
  const g = ib.startFollow('https://b.example/users/dan');
  ib.receive({ ...accept('https://b.example/a/3', 'https://b.example/users/dan', g), type: 'Reject' }, 'https://b.example/users/dan');
  assert.equal(ib.following.has('https://b.example/users/dan'), false);
});

test('Like and Announce are counted per object and Undo removes only the undoer’s own', () => {
  const ib = inbox();
  const obj = 'https://a.example/n/1';
  const l = like('https://b.example/a/1', BOB, obj);
  ib.receive(l, BOB);
  ib.receive(announce('https://b.example/a/2', BOB, obj), BOB);
  assert.deepEqual([...ib.likes.get(obj)!], [BOB]);
  assert.deepEqual([...ib.announces.get(obj)!], [BOB]);
  const carol = 'https://c.example/users/carol';
  assert.throws(() => ib.receive(undo('https://c.example/a/3', carol, l), carol), /someone other than the original actor/);
  const r = ib.receive(undo('https://b.example/a/4', BOB, l), BOB);
  assert.deepEqual(r.events, [{ kind: 'unlike', actor: BOB, object: obj }]);
  assert.equal(ib.likes.get(obj)!.size, 0);
  assert.equal(ib.announces.get(obj)!.size, 1);
  ib.receive(follow('https://b.example/a/5', BOB, ALICE), BOB);
  const un = ib.receive(undo('https://b.example/a/6', BOB, 'https://b.example/a/5' as unknown as Doc), BOB);
  assert.deepEqual(un.events, [{ kind: 'follower-removed', actor: BOB }]);
  assert.equal(ib.followers.size, 0);
});

test('Create, Update and Delete reach the app as events, and deleting an actor drops its relationships', () => {
  const ib = inbox();
  ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB);
  const n1 = note('https://b.example/n/1', BOB);
  assert.deepEqual(ib.receive(create('https://b.example/a/2', BOB, n1), BOB).events, [{ kind: 'create', actor: BOB, object: n1 }]);
  assert.equal(ib.receive(update('https://b.example/a/3', BOB, n1), BOB).events[0]!.kind, 'update');
  assert.deepEqual(ib.receive(remove('https://b.example/a/4', BOB, 'https://b.example/n/1'), BOB).events, [{ kind: 'delete', actor: BOB, object: 'https://b.example/n/1' }]);
  ib.receive(remove('https://b.example/a/5', BOB, BOB), BOB);
  assert.equal(ib.followers.has(BOB), false);
});

test('Block removes a follower and blocked actors are ignored from then on', () => {
  const ib = inbox();
  ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB);
  const r = ib.receive(block('https://b.example/a/2', BOB, ALICE), BOB);
  assert.deepEqual(r.events, [{ kind: 'blocked', actor: BOB }]);
  assert.equal(ib.followers.size, 0);
  ib.blockActor(BOB);
  assert.equal(ib.receive(create('https://b.example/a/3', BOB, note('https://b.example/n/3', BOB)), BOB).status, 'ignored');
});

test('Move changes nothing until both actors vouch for it', () => {
  const ib = inbox();
  const old = BOB;
  const neu = 'https://c.example/users/bob';
  ib.startFollow(old);
  ib.following.set(old, 'accepted');
  const r = ib.receive(move('https://b.example/a/1', old, old, neu), old);
  assert.deepEqual(r.events, [{ kind: 'move-claimed', from: old, to: neu }]);
  assert.equal(ib.following.has(old), true);
  const oldDoc: Doc = { id: old, movedTo: neu };
  assert.throws(() => ib.confirmMove(oldDoc, { id: neu, alsoKnownAs: [] }), /alsoKnownAs/);
  assert.throws(() => ib.confirmMove({ id: old }, { id: neu, alsoKnownAs: [old] }), /does not say it moved/);
  const out = ib.confirmMove(oldDoc, { id: neu, alsoKnownAs: [old] });
  assert.equal(out[0]!['type'], 'Follow');
  assert.equal(out[0]!['object'], neu);
  assert.equal(ib.following.has(old), false);
  assert.equal(ib.following.get(neu), 'pending');
});

test('collections: totals, newest first, pages with next and prev, removal', () => {
  const c = new CollectionStore();
  for (let i = 1; i <= 5; i++) c.add(String(i).padStart(4, '0'), { id: `https://a.example/n/${i}` });
  assert.equal(c.add('0003', { id: 'dup' }), false);
  const top = c.collection('https://a.example/users/alice/outbox');
  assert.deepEqual([top['type'], top['totalItems'], top['first']], ['OrderedCollection', 5, 'https://a.example/users/alice/outbox?page=true']);
  const p1 = c.page({ id: 'https://a.example/users/alice/outbox', limit: 2 });
  assert.deepEqual((p1['orderedItems'] as Doc[]).map((x) => x['id']), ['https://a.example/n/5', 'https://a.example/n/4']);
  assert.equal(p1['next'], 'https://a.example/users/alice/outbox?page=true&max_id=0004');
  assert.equal(p1['prev'], undefined);
  const p2 = c.page({ id: 'https://a.example/users/alice/outbox', limit: 2, maxKey: '0004' });
  assert.deepEqual((p2['orderedItems'] as Doc[]).map((x) => x['id']), ['https://a.example/n/3', 'https://a.example/n/2']);
  assert.ok(p2['next'] && p2['prev']);
  const p3 = c.page({ id: 'https://a.example/users/alice/outbox', limit: 2, maxKey: '0002' });
  assert.equal(p3['next'], undefined);
  assert.equal(c.remove('0005'), true);
  assert.equal(c.totalItems, 4);
  assert.equal(c.page({ id: 'x', limit: 1000 })['orderedItems'] instanceof Array, true);
});

test('delivery plan: expands followers, uses shared inboxes once, skips public and the sender, strips bto and bcc', () => {
  const act: Doc = { ...create('https://a.example/a/1', ALICE, note('https://a.example/n/1', ALICE)), bcc: [BOB], bto: ['https://d.example/users/dan'] };
  const dir: Record<string, { inbox: string; sharedInbox?: string }> = {
    'https://b.example/users/bob': { inbox: 'https://b.example/users/bob/inbox', sharedInbox: 'https://b.example/inbox' },
    'https://b.example/users/zed': { inbox: 'https://b.example/users/zed/inbox', sharedInbox: 'https://b.example/inbox' },
    'https://c.example/users/carol': { inbox: 'https://c.example/users/carol/inbox' },
    'https://d.example/users/dan': { inbox: 'https://d.example/users/dan/inbox' },
    [ALICE]: { inbox: `${ALICE}/inbox` },
  };
  const plan = planDelivery(act, ALICE, () => [BOB, 'https://b.example/users/zed', 'https://c.example/users/carol', ALICE], (id) => dir[id], { followersCollection: `${ALICE}/followers` });
  assert.deepEqual(plan.inboxes, ['https://b.example/inbox', 'https://c.example/users/carol/inbox', 'https://d.example/users/dan/inbox']);
  assert.equal('bcc' in plan.body, false);
  assert.equal('bto' in plan.body, false);
  assert.equal(plan.body['id'], 'https://a.example/a/1');
});

test('signing: a signed POST verifies, with RSA and with Ed25519, and the digest binds the body', () => {
  const body = JSON.stringify(follow('https://a.example/a/1', ALICE, BOB));
  const keyId = `${ALICE}#main-key`;
  for (const [priv, pub] of [[rsa.privateKey, rsa.publicKey], [ed.privateKey, ed.publicKey]] as const) {
    const h = signRequest({ method: 'POST', url: 'https://b.example/users/bob/inbox', body, keyId, privateKey: priv, now: NOW });
    assert.equal(h['digest'], digestOf(body));
    assert.match(h['signature']!, /headers="\(request-target\) host date digest"/);
    assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/users/bob/inbox', headers: h, body, now: NOW + 1000, publicKey: (k) => (k === keyId ? pub : undefined) }), keyId);
  }
  assert.match(digestOf(''), /^SHA-256=47DEQpj8HBSa\+\/TImW\+5JCeuQeRkm5NMpJWZG3hSuFU=$/, 'the SHA-256 of empty input');
});

test('verification refuses a changed body, a wrong key, a stale date, a missing key, missing covered headers and a repeated parameter', () => {
  const body = '{"a":1}';
  const keyId = `${ALICE}#main-key`;
  const url = 'https://b.example/inbox';
  const h = signRequest({ method: 'POST', url, body, keyId, privateKey: rsa.privateKey, now: NOW });
  const keys = (k: string) => (k === keyId ? rsa.publicKey : undefined);
  const v = (over: Partial<Parameters<typeof verifyRequest>[0]>) => verifyRequest({ method: 'POST', url, headers: h, body, now: NOW, publicKey: keys, ...over });
  assert.equal(v({}), keyId);
  assert.throws(() => v({ body: '{"a":2}' }), /Digest does not match/);
  assert.throws(() => v({ now: NOW + 6 * 60_000 }), /too far from now/);
  assert.throws(() => v({ publicKey: () => undefined }), /no key for/);
  assert.throws(() => v({ publicKey: () => generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey }), /does not verify/);
  assert.throws(() => v({ url: 'https://b.example/other' }), /does not verify/, 'the path is signed');
  assert.throws(() => v({ headers: { ...h, signature: h['signature']!.replace('digest', 'x-other') } }), /does not cover digest/);
  assert.throws(() => v({ headers: { ...h, signature: h['signature']! + ',keyId="again"' } }), /repeats keyId/);
  assert.throws(() => v({ headers: { ...h, signature: h['signature']!.replace('rsa-sha256', 'md5') } }), /unsupported algorithm/);
  assert.throws(() => v({ headers: { host: h['host']!, date: h['date']!, digest: h['digest']! } }), /no Signature header/);
  assert.throws(() => parseSignatureHeader('garbage'), /malformed/);
  assert.throws(() => parseSignatureHeader('keyId="a"'), /lacks keyId or signature/);
});

test('deliver signs and posts to each inbox, and one failing server does not stop the rest', async () => {
  const keyId = `${ALICE}#main-key`;
  const plan = { inboxes: ['https://b.example/inbox', 'https://c.example/inbox', 'https://d.example/inbox'], body: follow('https://a.example/a/1', ALICE, BOB) };
  const seen: string[] = [];
  const res = await deliver(plan, {
    keyId, privateKey: rsa.privateKey, now: () => NOW,
    send: async (inbox, req) => {
      seen.push(inbox);
      if (inbox.includes('c.example')) throw new Error('down');
      verifyRequest({ method: 'POST', url: inbox, headers: req.headers, body: req.body, now: NOW, publicKey: () => rsa.publicKey });
      assert.equal(req.headers['content-type'], 'application/activity+json');
      return { status: inbox.includes('d.example') ? 410 : 202 };
    },
  });
  assert.deepEqual(res, [{ inbox: 'https://b.example/inbox', status: 202, ok: true }, { inbox: 'https://c.example/inbox', status: 'error', ok: false }, { inbox: 'https://d.example/inbox', status: 410, ok: false }]);
  assert.equal(seen.length, 3);
});

// ------------------------------------------------------------------------------------------------------------
// Behaviour pinned by the mutation survivors, and the spoofing and replay gaps they pointed at.
// ------------------------------------------------------------------------------------------------------------

const refuses = (fn: () => unknown, code: ApError['code'], re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ApError && e.code === code && re.test(e.message), `expected ${code} matching ${re}`);
const BASE = 'https://a.example/a/';
const actorDoc = (over: Doc = {}): Doc => ({ ...makeActor({ id: ALICE, preferredUsername: 'alice', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` }), ...over });

test('constants and helpers: error name, contexts, one-or-many values, ids, types', () => {
  const e = new ApError('invalid', 'm');
  assert.equal(e.name, 'ApError');
  assert.equal(e.code, 'invalid');
  assert.equal(AS_CONTEXT, 'https://www.w3.org/ns/activitystreams');
  assert.equal(PUBLIC, 'https://www.w3.org/ns/activitystreams#Public');
  assert.deepEqual(asArray(null), []);
  assert.deepEqual(asArray(undefined), []);
  assert.deepEqual(asArray(0), [0]);
  assert.deepEqual(asArray('a'), ['a']);
  assert.deepEqual(asArray(['a', 'b']), ['a', 'b']);
  assert.equal(idOf(null), undefined);
  assert.equal(idOf(undefined), undefined);
  assert.equal(idOf(['x']), undefined);
  assert.equal(idOf({ id: 5 }), undefined);
  assert.equal(idOf({ id: 'https://a.example/x' }), 'https://a.example/x');
  assert.equal(idOf('https://a.example/y'), 'https://a.example/y');
  assert.deepEqual(typesOf({ type: ['Note', 5, 'Image'] }), ['Note', 'Image']);
  assert.deepEqual(typesOf({ type: 'Note' }), ['Note']);
  assert.deepEqual(typesOf({}), []);
  assert.equal(hostOf('https://A.Example:8443/x'), 'a.example:8443');
});

test('the ActivityStreams context is recognised in each spelling and added without duplicates', () => {
  assert.equal(hasActivityStreamsContext({ '@context': AS_CONTEXT }), true);
  assert.equal(hasActivityStreamsContext({ '@context': `${AS_CONTEXT}#` }), true);
  assert.equal(hasActivityStreamsContext({ '@context': 'as:' }), true);
  assert.equal(hasActivityStreamsContext({ '@context': ['https://example.org/x', AS_CONTEXT] }), true);
  assert.equal(hasActivityStreamsContext({ '@context': ['https://example.org/x', { as: 'y' }] }), false);
  assert.equal(hasActivityStreamsContext({ '@context': 'https://example.org/x' }), false);
  assert.equal(hasActivityStreamsContext({}), false);
  assert.deepEqual(withContext({ a: 1 })['@context'], AS_CONTEXT);
  assert.deepEqual(withContext({ '@context': 'https://example.org/x' })['@context'], ['https://example.org/x', AS_CONTEXT]);
  assert.deepEqual(withContext({ '@context': [AS_CONTEXT] })['@context'], AS_CONTEXT);
  const twice = withContext(withContext({ publicKey: { id: 'x' } }, { toot: 'http://joinmastodon.org/ns#' }), { toot: 'http://joinmastodon.org/ns#' });
  assert.deepEqual(twice['@context'], [AS_CONTEXT, 'https://w3id.org/security/v1', { toot: 'http://joinmastodon.org/ns#' }]);
  assert.deepEqual(withContext({ '@context': [AS_CONTEXT, { a: 1 }] }, { a: 1 })['@context'], [AS_CONTEXT, { a: 1 }]);
});

test('ids: https only, no credentials, bounded length, with named messages', () => {
  refuses(() => checkId(5, 'thing'), 'invalid', /^thing must be a URL of up to 2048 characters$/);
  refuses(() => checkId('', 'thing'), 'invalid', /^thing must be a URL of up to 2048 characters$/);
  refuses(() => checkId(undefined, 'thing'), 'invalid', /^thing must be a URL/);
  refuses(() => checkId('not a url', 'thing'), 'invalid', /^thing is not a URL$/);
  refuses(() => checkId('http://a.example/x', 'thing'), 'invalid', /^thing must be an https URL$/);
  refuses(() => checkId('https://user@a.example/x', 'thing'), 'invalid', /^thing must not carry credentials$/);
  refuses(() => checkId('https://:pw@a.example/x', 'thing'), 'invalid', /^thing must not carry credentials$/);
  const pad = (n: number) => `https://a.example/${'a'.repeat(n - 'https://a.example/'.length)}`;
  assert.equal(checkId(pad(2048), 'thing').host, 'a.example');
  refuses(() => checkId(pad(2049), 'thing'), 'invalid', /up to 2048 characters/);
});

test('shape limits: nesting of eight levels is fine, nine is not, in objects and in lists', () => {
  const nest = (n: number): Doc => { let d: Doc = { v: 1 }; for (let i = 1; i < n; i++) d = { v: d }; return d; };
  const withX = (x: Doc | Doc[]) => actorDoc({ x: x as never });
  assert.doesNotThrow(() => validateActor(withX(nest(7))));
  refuses(() => validateActor(withX(nest(8))), 'invalid', /^nesting deeper than 8 levels$/);
  const listNest = (n: number): unknown => { let d: unknown = 1; for (let i = 0; i < n; i++) d = [d]; return d; };
  assert.doesNotThrow(() => validateActor(actorDoc({ x: listNest(7) as never })));
  refuses(() => validateActor(actorDoc({ x: listNest(8) as never })), 'invalid', /nesting deeper/);
});

test('makeActor writes every optional field when given and nothing when not', () => {
  const min = makeActor({ id: ALICE, preferredUsername: 'alice', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` });
  assert.deepEqual(min, { '@context': AS_CONTEXT, id: ALICE, type: 'Person', preferredUsername: 'alice', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` });
  const aka = ['https://old.example/users/alice'];
  const full = makeActor({ id: ALICE, type: 'Service', preferredUsername: 'alice', name: 'Alice', summary: 'hi', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox`, followers: `${ALICE}/followers`, following: `${ALICE}/following`, sharedInbox: 'https://a.example/inbox', publicKeyPem: pem, manuallyApprovesFollowers: false, alsoKnownAs: aka, movedTo: 'https://new.example/users/alice', icon: 'https://a.example/i.png' });
  assert.deepEqual(full, {
    '@context': [AS_CONTEXT, 'https://w3id.org/security/v1'], id: ALICE, type: 'Service', preferredUsername: 'alice', name: 'Alice', summary: 'hi', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox`,
    followers: `${ALICE}/followers`, following: `${ALICE}/following`, endpoints: { sharedInbox: 'https://a.example/inbox' }, publicKey: { id: `${ALICE}#main-key`, owner: ALICE, publicKeyPem: pem },
    manuallyApprovesFollowers: false, alsoKnownAs: aka, movedTo: 'https://new.example/users/alice', icon: { type: 'Image', url: 'https://a.example/i.png' },
  });
  assert.notEqual(full['alsoKnownAs'], aka, 'a copy, so later changes to the input do not leak in');
  assert.equal(makeActor({ id: ALICE, preferredUsername: 'alice', name: '', summary: '', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` })['name'], '');
  assert.deepEqual(makeActor({ id: ALICE, preferredUsername: 'alice', inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox`, alsoKnownAs: [] })['alsoKnownAs'], []);
  refuses(() => makeActor({ id: 'http://a.example/x', preferredUsername: 'x', inbox: 'i', outbox: 'o' }), 'invalid', /^actor id must be an https URL$/);
  for (const bad of ['bad name', 'name with space', '', 'a'.repeat(65), 'ünï']) refuses(() => makeActor({ id: ALICE, preferredUsername: bad, inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` }), 'invalid', /^preferredUsername is letters/);
  assert.doesNotThrow(() => makeActor({ id: ALICE, preferredUsername: 'a'.repeat(64), inbox: `${ALICE}/inbox`, outbox: `${ALICE}/outbox` }));
});

test('actor validation: types, hosts, optional endpoints and key checks each refuse with their own reason', () => {
  const ok = actorDoc();
  refuses(() => validateActor({ ...ok, type: ['Note', 'Image'] }), 'invalid', /^not an actor type$/);
  assert.doesNotThrow(() => validateActor({ ...ok, type: ['Note', 'Group'] }));
  refuses(() => validateActor({ ...ok, id: 'http://a.example/users/alice' }), 'invalid', /^actor id must be an https URL$/);
  refuses(() => validateActor({ ...ok, inbox: 'https://evil.example/inbox' }), 'forbidden', /^inbox is on another host than the actor$/);
  refuses(() => validateActor({ ...ok, outbox: 'https://evil.example/outbox' }), 'forbidden', /^outbox is on another host than the actor$/);
  assert.doesNotThrow(() => validateActor({ ...ok, inbox: 'https://A.EXAMPLE/users/alice/inbox' }));
  refuses(() => validateActor({ ...ok, followers: 'http://a.example/f' }), 'invalid', /^followers must be an https URL$/);
  refuses(() => validateActor({ ...ok, following: 'http://a.example/f' }), 'invalid', /^following must be an https URL$/);
  refuses(() => validateActor({ ...ok, endpoints: { sharedInbox: 'http://a.example/i' } }), 'invalid', /^sharedInbox must be an https URL$/);
  assert.doesNotThrow(() => validateActor({ ...ok, endpoints: null, publicKey: null }));
  const bare = validateActor(ok);
  assert.deepEqual(bare, { id: ALICE, inbox: `${ALICE}/inbox`, sharedInbox: undefined, keyPem: undefined, keyId: undefined });
  refuses(() => validateActor({ ...ok, publicKey: { id: 5, owner: ALICE, publicKeyPem: pem } }), 'forbidden', /^the public key is not owned by the actor$/);
  refuses(() => validateActor({ ...ok, publicKey: { id: `${ALICE}#k`, owner: BOB, publicKeyPem: pem } }), 'forbidden', /not owned/);
  refuses(() => validateActor({ ...ok, publicKey: { id: `${ALICE}#k`, owner: ALICE, publicKeyPem: 5 } }), 'invalid', /^the public key is not PEM$/);
  const keyed = validateActor({ ...ok, publicKey: { id: `${ALICE}#k`, owner: ALICE, publicKeyPem: pem }, endpoints: { sharedInbox: 'https://a.example/inbox' } });
  assert.deepEqual(keyed, { id: ALICE, inbox: `${ALICE}/inbox`, sharedInbox: 'https://a.example/inbox', keyPem: pem, keyId: `${ALICE}#k` });
});

test('acct parsing and WebFinger answers', () => {
  assert.deepEqual(parseAcct(' alice@a.example '), { user: 'alice', host: 'a.example' });
  for (const bad of ['bad name@a.example', 'alice@a.example/path', 'alice@', '@a.example', 'alice@a_b.example', 'a@b@c', '']) refuses(() => parseAcct(bad), 'invalid', /^not an acct: resource$/);
  assert.deepEqual(webfinger('alice', 'a.example', ALICE), { subject: 'acct:alice@a.example', aliases: [ALICE], links: [{ rel: 'self', type: 'application/activity+json', href: ALICE }] });
  refuses(() => webfinger('alice', 'a.example', 'http://a.example/x'), 'invalid', /^actor url must be an https URL$/);
  const subject = 'acct:alice@a.example';
  const pick = (links: unknown[]) => actorFromWebfinger({ subject, links: links as never }, 'alice@a.example');
  const good = { rel: 'self', type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"', href: ALICE };
  assert.equal(pick(['text', 5, null, { rel: 'self', type: 'text/html', href: 'https://a.example/@alice' }, { rel: 'alternate', type: 'application/activity+json', href: 'https://a.example/other' }, { rel: 'self', type: 'application/activity+json' }, { rel: 'self', href: 'https://a.example/x' }, { rel: 'self', type: 'application/activity+json', href: 5 }, good]), ALICE);
  assert.equal(pick([{ rel: 'self', type: 'application/activity+json', href: ALICE }]), ALICE);
  refuses(() => pick([{ rel: 'self', type: 'application/activity+json', href: 'http://a.example/x' }]), 'invalid', /^actor link must be an https URL$/);
  refuses(() => pick([]), 'invalid', /^no ActivityPub link in the answer$/);
  refuses(() => actorFromWebfinger({ subject: 'acct:bob@a.example', links: [] }, 'alice@a.example'), 'forbidden', /^the answer is about another subject$/);
});

test('builders refuse bad ids by name, copy addressing from the object, and answer a Follow by addressing its sender', () => {
  refuses(() => follow('http://a.example/a/1', ALICE, BOB), 'invalid', /^activity id must be an https URL$/);
  refuses(() => follow('https://a.example/a/1', 'http://a.example/u', BOB), 'invalid', /^actor must be an https URL$/);
  const obj = { ...note('https://a.example/n/1', ALICE), to: [PUBLIC, { id: 'x' }, 5], cc: ['https://c.example/c', 7], published: 9 as never };
  const c = create(`${BASE}1`, ALICE, obj);
  assert.deepEqual(c['to'], [PUBLIC]);
  assert.deepEqual(c['cc'], ['https://c.example/c']);
  assert.equal('published' in c, false);
  assert.equal(create(`${BASE}2`, ALICE, { ...obj, published: 'P' }, { to: [], cc: [], published: 'Q' })['published'], 'Q');
  assert.equal(create(`${BASE}3`, ALICE, { ...obj, published: 'P' })['published'], 'P');
  assert.equal('to' in create(`${BASE}4`, ALICE, { id: 'https://a.example/n/9', type: 'Note' }, { to: undefined as never }), true);
  const f = follow(`${BASE}5`, ALICE, BOB);
  const rej = reject('https://b.example/a/6', BOB, f);
  assert.deepEqual([rej['type'], rej['to'], rej['actor'], (rej['object'] as Doc)['id']], ['Reject', [ALICE], BOB, `${BASE}5`]);
  assert.deepEqual(accept('https://b.example/a/7', BOB, { id: `${BASE}8`, type: 'Follow' })['to'], ['']);
  assert.deepEqual(reject('https://b.example/a/9', BOB, { id: `${BASE}8`, type: 'Follow' })['to'], ['']);
  assert.deepEqual(accept('https://b.example/a/7', BOB, { id: `${BASE}8`, type: 'Follow', actor: { id: ALICE } })['to'], [ALICE]);
});

const activityOf = (type: string, over: Doc = {}): Doc => ({ '@context': AS_CONTEXT, id: `${BASE}77`, type, actor: ALICE, object: 'https://a.example/n/77', ...over });

test('validateActivity: each rule refuses with its own code and reason', () => {
  const bad = (d: unknown, code: ApError['code'], re: RegExp) => refuses(() => validateActivity(d), code, re);
  bad('x', 'invalid', /^an activity is a JSON object$/);
  bad(null, 'invalid', /JSON object/);
  bad([1], 'invalid', /JSON object/);
  bad(activityOf('Like', { '@context': 'x' }), 'invalid', /^the ActivityStreams @context is missing$/);
  bad(activityOf('Frobnicate'), 'unsupported', /^not an activity type this server handles: Frobnicate$/);
  bad(activityOf(['Foo', 'Bar'] as never), 'unsupported', /handles: Foo,Bar$/);
  bad({ ...activityOf('Like'), type: undefined }, 'unsupported', /handles: none$/);
  bad(activityOf('Like', { id: 'http://a.example/a/1' }), 'invalid', /^id must be an https URL$/);
  bad(activityOf('Like', { actor: undefined as never }), 'invalid', /^actor is missing$/);
  bad(activityOf('Like', { actor: 'http://a.example/u' }), 'invalid', /^actor must be an https URL$/);
  bad(activityOf('Like', { object: 'http://a.example/n' }), 'invalid', /^object id must be an https URL$/);
  bad(activityOf('Like', { object: null }), 'invalid', /^Like needs an object$/);
  bad(activityOf('Like', { object: undefined as never }), 'invalid', /^Like needs an object$/);
  for (const t of ['Create', 'Update', 'Delete', 'Follow', 'Accept', 'Reject', 'Undo', 'Like', 'Announce', 'Block', 'Move', 'Add', 'Remove', 'Flag']) bad(activityOf(t, { object: undefined as never }), 'invalid', new RegExp(`^${t} needs an object$`));
  bad(activityOf('Update', { object: 'https://a.example/n/1' }), 'invalid', /^Update needs the object embedded$/);
  bad(activityOf('Create', { object: 'https://a.example/n/1' }), 'invalid', /^Create needs the object embedded$/);
  for (const t of ['Follow', 'Like', 'Announce', 'Block', 'Delete']) bad(activityOf(t, { object: { type: 'Note' } }), 'invalid', new RegExp(`^${t} needs an object id$`));
});

test('validateActivity size: exactly one million bytes is the most it takes', () => {
  const mk = (k: number) => activityOf('Create', { object: { id: 'https://a.example/n/1', type: 'Note', content: 'y'.repeat(k) } });
  const base = JSON.stringify(mk(0)).length;
  assert.equal(validateActivity(mk(1_000_000 - base)).type, 'Create');
  refuses(() => validateActivity(mk(1_000_000 - base + 1)), 'invalid', /^the document is over 1 MB$/);
});

test('an activity must come from the host it names, and its object must be attributed to its actor', () => {
  refuses(() => validateActivity(activityOf('Like', { id: 'https://evil.example/a/1' })), 'forbidden', /^the activity id is on another host than the actor$/);
  assert.equal(validateActivity(activityOf('Like', { id: 'https://A.EXAMPLE/a/1' })).type, 'Like');
  const emb = (over: Doc) => ({ id: 'https://a.example/n/1', type: 'Note', ...over });
  assert.equal(validateActivity(activityOf('Create', { object: emb({}) })).type, 'Create');
  assert.equal(validateActivity(activityOf('Create', { object: { type: 'Note', content: 'no id yet' } })).type, 'Create');
  assert.equal(validateActivity(activityOf('Create', { object: emb({ attributedTo: { id: ALICE } }) })).type, 'Create');
  refuses(() => validateActivity(activityOf('Create', { object: emb({ attributedTo: BOB }) })), 'forbidden', /^the object is attributed to someone other than the actor$/);
  refuses(() => validateActivity(activityOf('Update', { object: emb({ attributedTo: BOB }) })), 'forbidden', /attributed to someone other/);
  assert.equal(validateActivity(activityOf('Update', { object: emb({ attributedTo: ALICE }) })).type, 'Update');
  assert.equal(validateActivity(activityOf('Announce', { object: emb({ attributedTo: BOB }) })).type, 'Announce', 'boosting someone else’s note is ordinary');
  assert.equal(validateActivity(activityOf('Like', { object: emb({ attributedTo: BOB }) })).type, 'Like');
});

test('Move: only an actor can move itself, and it must name a target', () => {
  const mv = (over: Doc) => activityOf('Move', { object: ALICE, target: 'https://c.example/users/alice', ...over });
  assert.equal(validateActivity(mv({})).type, 'Move');
  assert.equal(validateActivity(mv({ target: { id: 'https://c.example/users/alice' } })).type, 'Move');
  refuses(() => validateActivity(mv({ object: 'https://a.example/users/mallory-victim' })), 'forbidden', /^only an actor can move itself$/);
  refuses(() => validateActivity(mv({ object: BOB })), 'forbidden', /only an actor can move itself/);
  refuses(() => validateActivity(mv({ object: { type: 'Person' } })), 'invalid', /^Move needs an object id$/);
  refuses(() => validateActivity(mv({ target: undefined as never })), 'invalid', /^Move target must be a URL/);
  refuses(() => validateActivity(mv({ target: 'http://c.example/x' })), 'invalid', /^Move target must be an https URL$/);
});

test('collections: order is by key whatever the insertion order, removal takes the right item, paging is bounded', () => {
  const keys = ['0002', '0005', '0001', '0004', '0003'];
  const c = new CollectionStore();
  assert.equal(c.totalItems, 0);
  for (const k of keys) assert.equal(c.add(k, { k }), true);
  const items = (p: Doc) => (p['orderedItems'] as Doc[]).map((x) => x['k']);
  assert.deepEqual(items(c.page({ id: 'https://a.example/o' })), ['0005', '0004', '0003', '0002', '0001']);
  const asc = new CollectionStore();
  for (const k of [...keys].sort()) asc.add(k, { k });
  assert.deepEqual(items(asc.page({ id: 'https://a.example/o' })), ['0005', '0004', '0003', '0002', '0001']);
  const desc = new CollectionStore();
  for (const k of [...keys].sort().reverse()) desc.add(k, { k });
  assert.deepEqual(items(desc.page({ id: 'https://a.example/o' })), ['0005', '0004', '0003', '0002', '0001']);
  assert.equal(c.has('0003'), true);
  assert.equal(c.has('9999'), false);
  assert.equal(c.remove('9999'), false);
  assert.equal(c.totalItems, 5, 'removing a key that is not there removes nothing');
  assert.equal(c.remove('0003'), true);
  assert.equal(c.has('0003'), false);
  assert.deepEqual(items(c.page({ id: 'https://a.example/o' })), ['0005', '0004', '0002', '0001']);
  assert.equal(c.remove('0005'), true);
  assert.equal(c.remove('0001'), true);
  assert.deepEqual(items(c.page({ id: 'https://a.example/o' })), ['0004', '0002']);
});

test('pages: ids, links, encoding and limits', () => {
  const c = new CollectionStore();
  for (let i = 1; i <= 150; i++) c.add(String(i).padStart(4, '0'), { i });
  const O = 'https://a.example/o';
  const first = c.page({ id: O });
  assert.equal(first['id'], `${O}?page=true`);
  assert.equal(first['type'], 'OrderedCollectionPage');
  assert.equal(first['partOf'], O);
  assert.equal((first['orderedItems'] as Json[]).length, 20, 'twenty by default');
  assert.equal(first['next'], `${O}?page=true&max_id=0131`);
  assert.equal('prev' in first, false);
  for (const [limit, n] of [[0, 1], [-5, 1], [1, 1], [1.9, 1], [100, 100], [1000, 100], [Number.NaN, 20], [Number.POSITIVE_INFINITY, 20]] as const) assert.equal((c.page({ id: O, limit })['orderedItems'] as Json[]).length, n, `limit ${limit}`);
  const next = c.page({ id: O, limit: 5, maxKey: '0100' });
  assert.equal(next['id'], `${O}?page=true&max_id=0100`);
  assert.equal(next['prev'], `${O}?page=true&min_id=0099`);
  assert.equal(next['next'], `${O}?page=true&max_id=0095`);
  const end = c.page({ id: O, limit: 5, maxKey: '0001' });
  assert.deepEqual(end['orderedItems'], []);
  assert.equal('prev' in end, false);
  assert.equal('next' in end, false);
  const exact = c.page({ id: O, limit: 3, maxKey: '0004' });
  assert.equal('next' in exact, false, 'the last page has no next');
  const odd = new CollectionStore();
  odd.add('a/b c', { i: 1 });
  odd.add('a/b d', { i: 2 });
  assert.equal(odd.page({ id: O, limit: 1 })['next'], `${O}?page=true&max_id=${encodeURIComponent('a/b d')}`);
  assert.equal(odd.page({ id: O, maxKey: 'a/b d' })['id'], `${O}?page=true&max_id=a%2Fb%20d`);
});

const labelled = (manual = false) => {
  const labels: string[] = [];
  return { labels, ib: new Inbox({ self: ALICE, manuallyApprovesFollowers: manual, newId: (l) => { labels.push(l); return `https://a.example/activities/${l}-${labels.length}`; } }) };
};

test('inbox: ids for answers come from newId with a label, refusals have their own codes and messages', () => {
  const { labels, ib } = labelled(true);
  const f = ib.startFollow(BOB);
  assert.equal(f['id'], 'https://a.example/activities/follow-1');
  ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB);
  assert.equal(ib.approve('https://b.example/a/1')['id'], 'https://a.example/activities/accept-2');
  ib.receive(follow('https://b.example/a/2', BOB, ALICE), BOB);
  assert.equal(ib.deny('https://b.example/a/2')['id'], 'https://a.example/activities/reject-3');
  const auto = labelled();
  assert.equal(auto.ib.receive(follow('https://b.example/a/3', BOB, ALICE), BOB).outgoing[0]!['id'], 'https://a.example/activities/accept-1');
  assert.deepEqual(labels, ['follow', 'accept', 'reject']);
  refuses(() => ib.approve('https://b.example/a/none'), 'invalid', /^no such follow request is waiting$/);
  refuses(() => ib.deny('https://b.example/a/none'), 'invalid', /^no such follow request is waiting$/);
  refuses(() => ib.approve('https://b.example/a/1'), 'invalid', /waiting/);
  refuses(() => ib.receive(follow('https://b.example/a/9', BOB, ALICE), 'https://c.example/users/carol'), 'forbidden', /^the signature belongs to another actor than the activity$/);
  ib.receive(follow('https://b.example/a/10', BOB, ALICE), BOB);
  refuses(() => ib.receive(follow('https://b.example/a/10', BOB, ALICE), BOB), 'duplicate', /^this activity was already received$/);
  refuses(() => new Inbox({ self: 'http://a.example/u', newId: () => 'x' }), 'invalid', /^self must be an https URL$/);
});

test('replay memory is bounded and forgets the oldest first', () => {
  const ib = new Inbox({ self: ALICE, maxSeen: 2, newId: (l) => `https://a.example/activities/${l}` });
  const l = (n: number) => like(`https://b.example/a/${n}`, BOB, 'https://a.example/n/1');
  ib.receive(l(1), BOB);
  ib.receive(l(2), BOB);
  refuses(() => ib.receive(l(1), BOB), 'duplicate', /already/);
  refuses(() => ib.receive(l(2), BOB), 'duplicate', /already/);
  ib.receive(l(3), BOB);
  assert.equal(ib.receive(l(1), BOB).status, 'processed', 'the oldest id was forgotten');
  refuses(() => ib.receive(l(3), BOB), 'duplicate', /already/);
});

test('an id cannot be pre-claimed by a stranger: the activity id must be on the actor’s host', () => {
  const ib = inbox();
  const evil = 'https://evil.example/users/mallory';
  refuses(() => ib.receive(follow('https://b.example/a/1', evil, ALICE), evil), 'forbidden', /another host/);
  assert.equal(ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB).status, 'processed');
});

test('events and replies: Like, Announce, Undo and the rest say exactly what happened', () => {
  const ib = inbox();
  const obj = 'https://a.example/n/1';
  const exact = (r: ReturnType<Inbox['receive']>, status: string, events: unknown[]) => assert.deepEqual({ status: r.status, events: r.events, outgoing: r.outgoing }, { status, events, outgoing: [] });
  exact(ib.receive(like('https://b.example/a/1', BOB, obj), BOB), 'processed', [{ kind: 'like', actor: BOB, object: obj }]);
  const ann = announce('https://b.example/a/2', BOB, obj);
  exact(ib.receive(ann, BOB), 'processed', [{ kind: 'announce', actor: BOB, object: obj }]);
  assert.equal(ib.likes.get(obj)!.size, 1);
  assert.equal(ib.announces.get(obj)!.size, 1);
  exact(ib.receive(undo('https://b.example/a/3', BOB, ann), BOB), 'processed', [{ kind: 'unannounce', actor: BOB, object: obj }]);
  assert.equal(ib.announces.get(obj)!.size, 0);
  assert.equal(ib.likes.get(obj)!.size, 1);
  exact(ib.receive(undo('https://b.example/a/4', BOB, 'https://b.example/a/unknown' as never), BOB), 'ignored', []);
  exact(ib.receive(undo('https://b.example/a/5', BOB, { id: 'https://b.example/a/unknown', type: 'Like', actor: BOB } as Doc), BOB), 'ignored', []);
  exact(ib.receive(create('https://b.example/a/6', BOB, note('https://b.example/n/6', BOB)), BOB), 'processed', [{ kind: 'create', actor: BOB, object: note('https://b.example/n/6', BOB) }]);
  exact(ib.receive(activityOf('Add', { id: 'https://b.example/a/7', actor: BOB, object: 'https://b.example/n/1' }), BOB), 'ignored', []);
  exact(ib.receive(activityOf('Flag', { id: 'https://b.example/a/8', actor: BOB, object: 'https://b.example/n/1' }), BOB), 'ignored', []);
  exact(ib.receive(follow('https://b.example/a/9', BOB, 'https://a.example/users/other'), BOB), 'ignored', []);
  const r = ib.receive(move('https://b.example/a/10', BOB, BOB, 'https://c.example/users/bob'), BOB);
  exact(r, 'processed', [{ kind: 'move-claimed', from: BOB, to: 'https://c.example/users/bob' }]);
});

test('Undo is by the original actor only, whether the inner activity is embedded or named by id', () => {
  const ib = inbox();
  const carol = 'https://c.example/users/carol';
  const obj = 'https://a.example/n/1';
  const l = like('https://b.example/a/1', BOB, obj);
  ib.receive(l, BOB);
  const msg = /^an Undo by someone other than the original actor$/;
  refuses(() => ib.receive(undo('https://c.example/a/2', carol, { id: 'https://b.example/a/never-seen', type: 'Like', actor: BOB } as Doc), carol), 'forbidden', msg);
  refuses(() => ib.receive(undo('https://c.example/a/3', carol, { id: 'https://b.example/a/1', type: 'Like', actor: carol } as Doc), carol), 'forbidden', msg);
  refuses(() => ib.receive(undo('https://c.example/a/4', carol, 'https://b.example/a/1' as never), carol), 'forbidden', msg);
  assert.deepEqual([...ib.likes.get(obj)!], [BOB], 'nobody else could undo it');
  ib.likes.delete(obj);
  assert.deepEqual(ib.receive(undo('https://b.example/a/5', BOB, l), BOB).events, [{ kind: 'unlike', actor: BOB, object: obj }]);
});

test('Delete and Block touch relationships only when they are about the actor or us', () => {
  const ib = inbox();
  ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB);
  ib.following.set(BOB, 'accepted');
  ib.receive(remove('https://b.example/a/2', BOB, 'https://b.example/n/1'), BOB);
  assert.equal(ib.followers.has(BOB), true);
  assert.equal(ib.following.has(BOB), true);
  const r = ib.receive(block('https://b.example/a/3', BOB, 'https://c.example/users/carol'), BOB);
  assert.deepEqual(r.events, []);
  assert.equal(ib.followers.has(BOB), true);
  ib.receive(remove('https://b.example/a/4', BOB, BOB), BOB);
  assert.equal(ib.followers.has(BOB), false);
  assert.equal(ib.following.has(BOB), false);
});

test('a refused Follow answer is reported, and an answer to a Follow we never sent is ignored', () => {
  const ib = inbox();
  const f = ib.startFollow(BOB);
  const none = ib.receive(accept('https://b.example/a/1', BOB, { id: 'https://a.example/a/never', type: 'Follow', actor: ALICE, object: BOB }), BOB);
  assert.deepEqual({ status: none.status, events: none.events, outgoing: none.outgoing }, { status: 'ignored', events: [], outgoing: [] });
  assert.equal(ib.following.get(BOB), 'pending');
  const r = ib.receive(reject('https://b.example/a/2', BOB, f), BOB);
  assert.deepEqual(r.events, [{ kind: 'follow-rejected', actor: BOB }]);
  assert.equal(ib.following.has(BOB), false);
});

test('confirmMove needs both sides, moves our follower and our follow, and says which side is missing', () => {
  const old = BOB;
  const neu = 'https://c.example/users/bob';
  const ib = inbox();
  refuses(() => ib.confirmMove({ id: 'http://b.example/u', movedTo: neu }, { id: neu }), 'invalid', /^old actor id must be an https URL$/);
  refuses(() => ib.confirmMove({ id: old, movedTo: neu }, { id: 'http://c.example/u' }), 'invalid', /^new actor id must be an https URL$/);
  refuses(() => ib.confirmMove({ id: old, movedTo: neu }, { id: neu, alsoKnownAs: ['https://x.example/other', 5] }), 'forbidden', /^the new account does not list the old one in alsoKnownAs$/);
  refuses(() => ib.confirmMove({ id: old, movedTo: 'https://x.example/else' }, { id: neu, alsoKnownAs: [old] }), 'forbidden', /^the old account does not say it moved to the new one$/);
  assert.deepEqual(ib.confirmMove({ id: old, movedTo: neu }, { id: neu, alsoKnownAs: ['https://x.example/other', old] }), [], 'nothing followed, nothing to send');
  assert.equal(ib.followers.has(neu), false, 'a stranger does not become a follower');
  ib.followers.add(old);
  ib.confirmMove({ id: old, movedTo: { id: neu } }, { id: neu, alsoKnownAs: [old] });
  assert.deepEqual([...ib.followers], [neu]);
  const other = inbox();
  other.following.set(old, 'accepted');
  const out = other.confirmMove({ id: old, movedTo: neu }, { id: neu, alsoKnownAs: [old] });
  assert.equal(out.length, 1);
  assert.equal(other.following.has(old), false);
  assert.equal(other.followers.has(neu), false);
});

test('delivery planning reads every addressing field, skips non-inboxes, ignores unknown actors and sorts the result', () => {
  const lookup = (id: string) => ({ inbox: `${id}/inbox` });
  const plan = (d: Doc, o: { followersCollection?: string } = {}) => planDelivery({ ...d }, ALICE, () => [], lookup, o).inboxes;
  for (const f of ['to', 'cc', 'bto', 'bcc', 'audience']) assert.deepEqual(plan({ [f]: [BOB] }), [`${BOB}/inbox`], f);
  assert.deepEqual(plan({ to: [{ id: BOB }, { type: 'Person' }, 5, null] }), [`${BOB}/inbox`]);
  assert.deepEqual(plan({ to: [PUBLIC, 'as:Public', 'Public', ALICE, `${ALICE}/followers`] }), [`${ALICE}/followers/inbox`]);
  assert.deepEqual(plan({ to: [PUBLIC, 'as:Public', 'Public', ALICE] }), []);
  assert.deepEqual(planDelivery({ to: [BOB, 'https://x.example/unknown'] }, ALICE, () => [], (id) => (id === BOB ? { inbox: 'https://b.example/i' } : undefined)).inboxes, ['https://b.example/i']);
  assert.deepEqual(plan({ to: ['https://z.example/u', 'https://b.example/u', 'https://m.example/u'] }), ['https://b.example/u/inbox', 'https://m.example/u/inbox', 'https://z.example/u/inbox']);
  const viaFollowers = planDelivery({ to: [`${ALICE}/followers`] }, ALICE, () => [BOB, ALICE], lookup, { followersCollection: `${ALICE}/followers` });
  assert.deepEqual(viaFollowers.inboxes, [`${BOB}/inbox`]);
  assert.deepEqual(planDelivery({ to: [undefined as never] }, ALICE, () => [], lookup).inboxes, []);
});

test('deliver posts with POST, counts only 2xx as ok, and signs each request for its own inbox', async () => {
  const keyId = `${ALICE}#main-key`;
  const plan = { inboxes: ['https://b.example/i1', 'https://b.example/i2', 'https://b.example/i3', 'https://b.example/i4', 'https://b.example/i5'], body: follow('https://a.example/a/1', ALICE, BOB) };
  const statuses: Record<string, number> = { 'https://b.example/i1': 199, 'https://b.example/i2': 200, 'https://b.example/i3': 299, 'https://b.example/i4': 300, 'https://b.example/i5': 500 };
  const methods: string[] = [];
  const res = await deliver(plan, { keyId, privateKey: rsa.privateKey, now: () => NOW, send: async (inbox, req) => { methods.push(req.method); return { status: statuses[inbox]! }; } });
  assert.deepEqual(res.map((r) => r.ok), [false, true, true, false, false]);
  assert.deepEqual(methods, ['POST', 'POST', 'POST', 'POST', 'POST']);
});

const exactText = (method: string, path: string, h: Record<string, string>) => `(request-target): ${method} ${path}\nhost: ${h['host']}\ndate: ${h['date']}\ndigest: ${h['digest']}`;
const keyId = `${ALICE}#main-key`;

test('signing: the signed string is exactly the draft-cavage one, a key may be a PEM string, and a missing signed header is refused', () => {
  const body = '{"a":1}';
  const h = signRequest({ method: 'POST', url: 'https://b.example/users/bob/inbox?x=1', body, keyId, privateKey: rsa.privateKey, now: NOW });
  const ok = createVerify('RSA-SHA256').update(exactText('post', '/users/bob/inbox?x=1', h)).verify(rsa.publicKey, Buffer.from(/signature="([^"]+)"/.exec(h['signature']!)![1]!, 'base64'));
  assert.equal(ok, true);
  assert.match(h['signature']!, /^keyId="[^"]+",algorithm="rsa-sha256",headers="\(request-target\) host date digest",signature="[A-Za-z0-9+/=]+"$/);
  const edPemPriv = ed.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const edViaPem = signRequest({ method: 'POST', url: 'https://b.example/inbox', body, keyId, privateKey: edPemPriv, now: NOW });
  assert.match(edViaPem['signature']!, /algorithm="ed25519"/);
  assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: edViaPem, body, now: NOW, publicKey: () => ed.publicKey }), keyId);
  const pemPriv = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const viaPem = signRequest({ method: 'POST', url: 'https://b.example/inbox', body, keyId, privateKey: pemPriv, now: NOW });
  assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: viaPem, body, now: NOW, publicKey: () => rsa.publicKey }), keyId);
  const edH = signRequest({ method: 'POST', url: 'https://b.example/inbox', body, keyId, privateKey: ed.privateKey, now: NOW });
  assert.match(edH['signature']!, /algorithm="ed25519"/);
  const edPem = ed.publicKey.export({ type: 'spki', format: 'pem' }) as string;
  assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: edH, body, now: NOW, publicKey: () => edPem }), keyId);
  const rsaPem = rsa.publicKey.export({ type: 'spki', format: 'pem' }) as string;
  assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: viaPem, body, now: NOW, publicKey: () => rsaPem }), keyId);
  refuses(() => signRequest({ method: 'POST', url: 'https://b.example/inbox', body, keyId, privateKey: rsa.privateKey, now: NOW, headers: ['(request-target)', 'x-missing'] }), 'signature', /^the signed header x-missing is missing$/);
  const extra = signRequest({ method: 'POST', url: 'https://b.example/inbox', body, keyId, privateKey: rsa.privateKey, now: NOW, extra: { 'X-Trace': 'abc' }, headers: ['(request-target)', 'host', 'date', 'digest', 'x-trace'] });
  assert.equal(extra['x-trace'], 'abc');
  assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: extra, body, now: NOW, publicKey: () => rsa.publicKey }), keyId);
});

test('a request without a body signs the request target, host and date only', () => {
  const h = signRequest({ method: 'GET', url: 'https://b.example/users/bob', keyId, privateKey: rsa.privateKey, now: NOW });
  assert.equal('digest' in h, false);
  assert.match(h['signature']!, /headers="\(request-target\) host date"/);
  assert.equal(verifyRequest({ method: 'GET', url: 'https://b.example/users/bob', headers: h, now: NOW, publicKey: () => rsa.publicKey }), keyId);
  const withBody = signRequest({ method: 'POST', url: 'https://b.example/inbox', body: '', keyId, privateKey: rsa.privateKey, now: NOW, headers: ['(request-target)', 'host', 'date'] });
  refuses(() => verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: withBody, body: '', now: NOW, publicKey: () => rsa.publicKey }), 'signature', /^the signature does not cover digest$/);
  refuses(() => verifyRequest({ method: 'post', url: 'https://b.example/inbox', headers: withBody, body: '', now: NOW, publicKey: () => rsa.publicKey }), 'signature', /does not cover digest/);
  const getBody = signRequest({ method: 'GET', url: 'https://b.example/inbox', body: 'x', keyId, privateKey: rsa.privateKey, now: NOW, headers: ['(request-target)', 'host', 'date'] });
  refuses(() => verifyRequest({ method: 'GET', url: 'https://b.example/inbox', headers: getBody, body: 'x', now: NOW, publicKey: () => rsa.publicKey }), 'signature', /does not cover digest/);
  const getEmpty = signRequest({ method: 'GET', url: 'https://b.example/inbox', body: '', keyId, privateKey: rsa.privateKey, now: NOW, headers: ['(request-target)', 'host', 'date'] });
  assert.equal(verifyRequest({ method: 'GET', url: 'https://b.example/inbox', headers: getEmpty, body: '', now: NOW, publicKey: () => rsa.publicKey }), keyId, 'an empty GET body needs no signed digest');
  const postNoBody = signRequest({ method: 'POST', url: 'https://b.example/inbox', keyId, privateKey: rsa.privateKey, now: NOW });
  assert.equal(verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: postNoBody, now: NOW, publicKey: () => rsa.publicKey }), keyId);
});

test('Signature header parsing: limits, repeats, defaults, case, and numeric parameters', () => {
  const hdr = (pad: number) => `keyId="k",signature="${'A'.repeat(pad)}"`;
  const fixed = hdr(0).length;
  assert.equal(parseSignatureHeader(hdr(4096 - fixed)).keyId, 'k');
  refuses(() => parseSignatureHeader(hdr(4097 - fixed)), 'signature', /^the Signature header is too long$/);
  refuses(() => parseSignatureHeader('garbage'), 'signature', /^the Signature header is malformed$/);
  refuses(() => parseSignatureHeader('keyId="a",keyId="b",signature="c"'), 'signature', /^the Signature header repeats keyId$/);
  refuses(() => parseSignatureHeader('keyId="a"'), 'signature', /^the Signature header lacks keyId or signature$/);
  refuses(() => parseSignatureHeader('signature="a"'), 'signature', /lacks keyId/);
  const p = parseSignatureHeader('keyId="k", algorithm="HS2019", headers=" (Request-Target)   host\tDate  digest ", signature="s", created="123", expires="456"');
  assert.deepEqual(p, { keyId: 'k', algorithm: 'HS2019', headers: ['(request-target)', 'host', 'date', 'digest'], signature: 's', created: 123, expires: 456 });
  const bare = parseSignatureHeader('keyId="k",signature="s"');
  assert.deepEqual(bare, { keyId: 'k', algorithm: undefined, headers: ['date'], signature: 's', created: undefined, expires: undefined });
});

test('verification: defaults, Date handling, skew edges, digest shape, key types, and the Host a signature was made for', () => {
  const body = '{"a":1}';
  const url = 'https://b.example/inbox';
  const h = signRequest({ method: 'POST', url, body, keyId, privateKey: rsa.privateKey, now: NOW });
  const keys = () => rsa.publicKey;
  const v = (over: Partial<Parameters<typeof verifyRequest>[0]> = {}) => verifyRequest({ method: 'POST', url, headers: h, body, now: NOW, publicKey: keys, ...over });
  const noAlgo = { ...h, signature: h['signature']!.replace(/algorithm="[^"]*",/, '') };
  assert.equal(v({ headers: noAlgo }), keyId, 'hs2019 is the default algorithm');
  assert.equal(v({ headers: { ...h, signature: h['signature']!.replace('rsa-sha256', 'HS2019') } }), keyId);
  refuses(() => v({ headers: { ...h, signature: h['signature']!.replace('rsa-sha256', 'md5') } }), 'signature', /^unsupported algorithm md5$/);
  refuses(() => v({ headers: { ...h, signature: h['signature']!.replace('algorithm="rsa-sha256"', 'algorithm=""') } }), 'signature', /unsupported algorithm/);
  const { date: _d, ...noDate } = h;
  refuses(() => v({ headers: noDate }), 'signature', /^the Date header is missing or not a date$/);
  refuses(() => v({ headers: { ...h, date: 'garbage' } }), 'signature', /^the Date header is missing or not a date$/);
  assert.equal(v({ now: NOW + 300_000 }), keyId);
  assert.equal(v({ now: NOW - 300_000 }), keyId);
  refuses(() => v({ now: NOW + 300_001 }), 'signature', /^the Date is too far from now$/);
  refuses(() => v({ now: NOW - 300_001 }), 'signature', /too far/);
  assert.equal(v({ now: NOW + 1000, maxSkewMs: 1000 }), keyId);
  refuses(() => v({ now: NOW + 1001, maxSkewMs: 1000 }), 'signature', /too far/);
  refuses(() => v({ headers: { ...h, digest: 'SHA-256=short' } }), 'signature', /^the Digest does not match the body$/);
  const { digest: _g, ...noDigest } = h;
  refuses(() => v({ headers: noDigest }), 'signature', /^the Digest does not match the body$/);
  refuses(() => v({ publicKey: () => undefined }), 'signature', new RegExp(`^no key for ${keyId}$`));
  refuses(() => v({ publicKey: () => ed.publicKey }), 'signature', /^the signature does not verify$/);
  refuses(() => verifyRequest({ method: 'POST', url, headers: { ...h, signature: undefined as never }, body, now: NOW, publicKey: keys }), 'signature', /^there is no Signature header$/);
  refuses(() => v({ headers: { ...h, signature: h['signature']!.replace(/signature="[^"]*"$/, 'signature="AAAA"') } }), 'signature', /^the signature does not verify$/);
});

test('a signed request cannot be replayed at another host', () => {
  const body = '{"a":1}';
  const h = signRequest({ method: 'POST', url: 'https://b.example/inbox', body, keyId, privateKey: rsa.privateKey, now: NOW });
  const at = (url: string) => verifyRequest({ method: 'POST', url, headers: h, body, now: NOW, publicKey: () => rsa.publicKey });
  assert.equal(at('https://B.EXAMPLE/inbox'), keyId);
  refuses(() => at('https://c.example/inbox'), 'signature', /^the signed Host is not the host this request was sent to$/);
  refuses(() => at('https://b.example:8443/inbox'), 'signature', /signed Host/);
  const { host: _h, ...noHost } = h;
  refuses(() => verifyRequest({ method: 'POST', url: 'https://b.example/inbox', headers: noHost, body, now: NOW, publicKey: () => rsa.publicKey }), 'signature', /signed Host/);
});

test('a blocked actor gets nothing back, and a wrong Accept is refused as forbidden', () => {
  const ib = inbox();
  ib.blockActor(BOB);
  assert.deepEqual(ib.receive(follow('https://b.example/a/1', BOB, ALICE), BOB), { status: 'ignored', events: [], outgoing: [] });
  assert.equal(ib.followers.size, 0);
  const g = ib.startFollow(BOB);
  const carol = 'https://c.example/users/carol';
  refuses(() => ib.receive(accept('https://c.example/a/2', carol, g), carol), 'forbidden', /^the answer to a Follow came from someone other than who was asked$/);
  assert.equal(ib.following.get(BOB), 'pending');
});

test('a collection built by a thousand inserts in shuffled order still lists newest first and pages cleanly', () => {
  const c = new CollectionStore();
  const keys = Array.from({ length: 300 }, (_, i) => String(i).padStart(4, '0'));
  let s = 12345;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const order = [...keys].sort(() => rnd() - 0.5);
  for (const k of order) c.add(k, { k });
  const seen: string[] = [];
  let maxKey: string | undefined;
  for (let guard = 0; guard < 10; guard++) {
    const p = c.page({ id: 'https://a.example/o', limit: 100, ...(maxKey === undefined ? {} : { maxKey }) });
    for (const x of p['orderedItems'] as Doc[]) seen.push(x['k'] as string);
    if (!p['next']) break;
    maxKey = new URL(p['next'] as string).searchParams.get('max_id')!;
  }
  assert.deepEqual(seen, [...keys].reverse());
});
