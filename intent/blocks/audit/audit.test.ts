import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { Audit, AuditConflict, type AuditStore, type Entry, FORGED, UNKEYED, canonical, check, macOf, memoryAudit, seal } from './index.ts';

test('entries chain, and the whole chain verifies', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => new Date('2026-11-26T12:00:00Z') });
  await a.record({ actor: 'ana', action: 'update', target: 'student/7', detail: { field: 'phone' } });
  await a.read('ben', 'student/7', 'health', 'reviewing an accommodation');
  await a.record({ actor: 'admin', onBehalfOf: 'cy', action: 'delete', target: 'note/3', reason: 'acting as cy to reproduce a ticket' });
  assert.equal(s.entries[1]!.prev, s.entries[0]!.hash);
  assert.equal(await a.verify(), null);
  assert.deepEqual((await a.about({ target: 'student/7' })).map((e) => e.action), ['update', 'read']);
  assert.equal((await a.about({ actor: 'cy' })).length, 1, 'acting for someone shows in their history');
});

test('changing, removing or reordering any entry is found, at the entry where it happened', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  for (let i = 0; i < 5; i++) await a.record({ actor: 'ana', action: 'update', target: `r/${i}` });
  const head = await a.head();
  const original = [...s.entries];
  s.entries[2] = { ...s.entries[2]!, actor: 'mallory' };
  assert.deepEqual(await a.verify(), { at: 3, why: 'its content was changed after it was written' });
  s.entries.splice(0, s.entries.length, ...original.filter((e) => e.n !== 3));
  assert.deepEqual(await a.verify(), { at: 4, why: 'entry 3 is missing' });
  s.entries.splice(0, s.entries.length, ...original.slice(0, 3));
  assert.match((await a.verify(head))!.why, /published head is entry 5/, 'cutting the tail is caught by the published head');
});

test('entries written at the same moment are chained in order, never forked', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  await Promise.all(Array.from({ length: 30 }, (_, i) => a.record({ actor: 'x', action: 'read', target: String(i) })));
  assert.deepEqual(s.entries.map((e) => e.n), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(await a.verify(), null);
  assert.equal(canonical({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
});

test('an entry still verifies after a trip through a JSON store, and the caller changing its detail later changes nothing', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => new Date('2026-11-26T12:00:00Z') });
  const detail: Record<string, unknown> = { when: new Date('2026-01-01T00:00:00Z'), gone: undefined, n: 1 };
  await a.record({ actor: 'ana', action: 'update', target: 'x', detail });
  detail['n'] = 2;
  assert.equal(await a.verify(), null, 'the caller kept a reference to the detail');
  const stored = s.entries.map((e) => JSON.parse(JSON.stringify(e)));
  s.entries.splice(0, s.entries.length, ...stored);
  assert.equal(await a.verify(), null, 'dates and undefined values do not hash differently once stored');
});

test('an empty log has a head of entry 0 and a hash of 64 zeros, and the first entry chains to it', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  assert.deepEqual(await a.head(), { n: 0, hash: '0'.repeat(64) });
  const first = await a.record({ actor: 'ana', action: 'update', target: 'x' });
  assert.equal(first.prev, '0'.repeat(64));
  assert.equal(first.n, 1);
  assert.deepEqual(await a.head(), { n: 1, hash: first.hash });
  const second = await a.record({ actor: 'ana', action: 'update', target: 'y' });
  assert.deepEqual(await a.head(), { n: 2, hash: second.hash });
});

test('canonical encodes arrays in order, with commas, at any depth', () => {
  assert.equal(canonical([1, 'a', null]), '[1,"a",null]');
  assert.equal(canonical([]), '[]');
  assert.equal(canonical({ z: [{ b: 1, a: [2, 3] }], a: [] }), '{"a":[],"z":[{"a":[2,3],"b":1}]}');
});

test('sensitivity, reason and detail are kept on the entry, and left off when not given', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => new Date('2026-11-26T12:00:00Z') });
  const r = await a.read('ben', 'student/7', 'health', 'reviewing an accommodation');
  assert.equal(r.action, 'read');
  assert.equal(r.sensitivity, 'health');
  assert.equal(r.reason, 'reviewing an accommodation');
  const bare = await a.read('ben', 'student/8', 'finance');
  assert.equal(bare.sensitivity, 'finance');
  assert.equal('reason' in bare, false);
  const d = await a.record({ actor: 'ana', action: 'update', target: 'x', sensitivity: 'pii', reason: 'fixing a typo', detail: { when: new Date('2026-01-01T00:00:00Z'), gone: undefined, n: 1, list: [1, 2] } });
  assert.equal(d.sensitivity, 'pii');
  assert.equal(d.reason, 'fixing a typo');
  assert.deepEqual(d.detail, { when: '2026-01-01T00:00:00.000Z', n: 1, list: [1, 2] });
  const plain = await a.record({ actor: 'ana', action: 'update', target: 'x' });
  for (const k of ['sensitivity', 'reason', 'detail', 'onBehalfOf']) assert.equal(k in plain, false, k);
  assert.equal(s.entries[2]!.detail!['n'], 1);
});

test('the store can be read by entry number, from one end, to the other, or both inclusive', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  for (let i = 0; i < 5; i++) await a.record({ actor: 'ana', action: 'update', target: `r/${i}` });
  const ns = async (f: number, t?: number) => (await s.range(f, t)).map((e) => e.n);
  assert.deepEqual(await ns(1), [1, 2, 3, 4, 5]);
  assert.deepEqual(await ns(3), [3, 4, 5]);
  assert.deepEqual(await ns(2, 4), [2, 3, 4]);
  assert.deepEqual(await ns(1, 1), [1]);
  assert.deepEqual(await ns(5, 5), [5]);
  assert.deepEqual(await ns(4, 2), []);
});

test('an entry that does not follow the one before it is found even when its own hash is right', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  for (let i = 0; i < 3; i++) await a.record({ actor: 'ana', action: 'update', target: `r/${i}` });
  const { hash: _h, ...body } = s.entries[1]!;
  const forgedBody = { ...body, prev: 'f'.repeat(64) };
  s.entries[1] = { ...forgedBody, hash: createHash('sha256').update(canonical(forgedBody)).digest('hex') };
  assert.deepEqual(await a.verify(), { at: 2, why: 'it does not follow the entry before it' });
});

test('a published head must match the log: a different hash, a longer head, and the true head are told apart', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  for (let i = 0; i < 3; i++) await a.record({ actor: 'ana', action: 'update', target: `r/${i}` });
  const head = await a.head();
  assert.equal(await a.verify(head), null, 'the true head of the whole log');
  assert.equal(await a.verify({ n: 2, hash: s.entries[1]!.hash }), null, 'an earlier head that is still in the chain');
  assert.equal(await a.verify({ n: 0, hash: '0'.repeat(64) }), null);
  assert.deepEqual(await a.verify({ n: 3, hash: 'f'.repeat(64) }), { at: 3, why: 'it differs from the published head' });
  assert.deepEqual(await a.verify({ n: 2, hash: 'f'.repeat(64) }), { at: 2, why: 'it differs from the published head' });
  assert.deepEqual(await a.verify({ n: 5, hash: head.hash }), { at: 4, why: 'the published head is entry 5, but the log ends at 3' });
  assert.deepEqual(await a.verify({ n: 4, hash: head.hash }), { at: 4, why: 'the published head is entry 4, but the log ends at 3' });
});

test('about finds by record, by actor, or by who was acted for, and with no filter finds everything', async () => {
  const s = memoryAudit();
  const a = new Audit(s);
  await a.record({ actor: 'ana', action: 'update', target: 'student/7' });
  await a.record({ actor: 'admin', onBehalfOf: 'cy', action: 'delete', target: 'note/3' });
  await a.record({ actor: 'cy', action: 'read', target: 'note/3' });
  await a.record({ actor: 'ben', action: 'read', target: 'student/7' });
  const acts = async (o: { target?: string; actor?: string }) => (await a.about(o)).map((e) => e.n);
  assert.deepEqual(await acts({ target: 'note/3' }), [2, 3], 'an entry made on behalf of someone is still about its record');
  assert.deepEqual(await acts({ actor: 'ana' }), [1]);
  assert.deepEqual(await acts({ actor: 'admin' }), [2]);
  assert.deepEqual(await acts({ actor: 'cy' }), [2, 3]);
  assert.deepEqual(await acts({ target: 'student/7', actor: 'ben' }), [4]);
  assert.deepEqual(await acts({ target: 'note/3', actor: 'ana' }), []);
  assert.deepEqual(await acts({}), [1, 2, 3, 4]);
});

/** Two instances of a service over one store: every read of the head waits a turn, so their writes interleave. */
const shared = (s: AuditStore): AuditStore => ({ ...s, last: async () => {
  const l = await s.last();
  await new Promise((r) => setImmediate(r));
  return l;
}, ...(s.appendIf ? { appendIf: s.appendIf } : {}) });

test('two instances writing at once to a store with a conditional append never fork the chain', async () => {
  const s = memoryAudit();
  const a = new Audit(shared(s));
  const b = new Audit(shared(s));
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).record({ actor: i % 2 ? 'a' : 'b', action: 'update', target: String(i) })));
  assert.deepEqual(s.entries.map((e) => e.n), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual(new Set(s.entries.map((e) => e.target)).size, 20, 'every write is kept once');
  assert.equal(await a.verify(), null);
  assert.equal(await b.verify(), null);
});

test('without a conditional append, two instances writing at once fork the chain, and verify finds it', async () => {
  const s = memoryAudit();
  const plain: AuditStore = { append: s.append, last: s.last, range: s.range };
  const a = new Audit(shared(plain));
  const b = new Audit(shared(plain));
  await Promise.all([a.record({ actor: 'a', action: 'update', target: 'x' }), b.record({ actor: 'b', action: 'update', target: 'y' })]);
  assert.deepEqual(s.entries.map((e) => e.n), [1, 1]);
  assert.deepEqual(await a.verify(), { at: 1, why: 'entry 2 is missing' });
});

test('the conditional append refuses an entry that does not follow the head, with what was expected and found', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => new Date('2026-11-26T12:00:00Z') });
  const first = await a.record({ actor: 'ana', action: 'update', target: 'x' });
  const stale: Entry = { ...first, target: 'y' };
  await assert.rejects(s.appendIf!(stale), (e: unknown) => {
    assert.ok(e instanceof AuditConflict);
    assert.ok(e instanceof Error);
    assert.equal(e.name, 'AuditConflict');
    assert.deepEqual(e.expected, { n: 0, hash: '0'.repeat(64) });
    assert.deepEqual(e.found, { n: 1, hash: first.hash });
    assert.equal(e.message, 'the audit log moved on: expected to follow entry 0, but the head is entry 1');
    return true;
  });
  await assert.rejects(s.appendIf!({ ...first, n: 3, prev: first.hash }), (e: unknown) => e instanceof AuditConflict && e.expected.n === 2 && e.found.n === 1, 'the right hash but the wrong number');
  await assert.rejects(s.appendIf!({ ...first, n: 2, prev: 'f'.repeat(64) }), AuditConflict, 'the right number but the wrong hash');
  assert.equal(s.entries.length, 1, 'a refused entry is not kept');
  await s.appendIf!({ ...first, n: 2, prev: first.hash });
  assert.equal(s.entries.length, 2);
});

test('a writer that keeps losing gives up after its retries with the typed conflict; other errors are not retried', async () => {
  const s = memoryAudit();
  let offers = 0;
  const losing: AuditStore = { ...s, appendIf: async (e) => {
    offers++;
    throw new AuditConflict({ n: e.n - 1, hash: e.prev }, { n: e.n, hash: 'f'.repeat(64) });
  } };
  await assert.rejects(new Audit(losing, { conflictRetries: 2 }).record({ actor: 'a', action: 'update', target: 'x' }), AuditConflict);
  assert.equal(offers, 3, 'the first offer and two retries');
  offers = 0;
  await assert.rejects(new Audit(losing, { conflictRetries: 0 }).record({ actor: 'a', action: 'update', target: 'x' }), AuditConflict);
  assert.equal(offers, 1, 'no retries');
  offers = 0;
  await assert.rejects(new Audit(losing).record({ actor: 'a', action: 'update', target: 'x' }), AuditConflict);
  assert.equal(offers, 17, 'sixteen retries by default');
  offers = 0;
  const broken: AuditStore = { ...s, appendIf: async () => {
    offers++;
    throw new Error('disk full');
  } };
  await assert.rejects(new Audit(broken).record({ actor: 'a', action: 'update', target: 'x' }), /disk full/);
  assert.equal(offers, 1);
  assert.equal(s.entries.length, 0);
});

test('a writer that lost once is chained after the entry that won, with the same content it was asked to record', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => new Date('2026-11-26T12:00:00Z') });
  let raced = false;
  const racing: AuditStore = { ...s, appendIf: async (e) => {
    if (!raced) {
      raced = true;
      await a.record({ actor: 'other', action: 'update', target: 'first' });
    }
    return s.appendIf!(e);
  } };
  const b = new Audit(racing, { now: () => new Date('2026-11-26T12:00:00Z') });
  const detail = { n: 1 };
  const mine = await b.record({ actor: 'me', action: 'update', target: 'second', detail });
  assert.equal(mine.n, 2);
  assert.equal(mine.prev, s.entries[0]!.hash);
  assert.deepEqual(mine.detail, { n: 1 });
  assert.deepEqual(s.entries.map((e) => e.target), ['first', 'second']);
  assert.equal(await a.verify(), null);
});

const KEY = Buffer.alloc(32, 0x5a);
const ZERO = '0'.repeat(64);
const at = new Date('2026-11-30T09:00:00Z');

test('a keyed log: every entry carries the HMAC of its hash, and the chain verifies only with the key', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => at, key: KEY });
  await a.record({ actor: 'ana', action: 'update', target: 'x' });
  await a.record({ actor: 'ben', action: 'delete', target: 'y' });
  for (const e of s.entries) assert.equal(e.mac, createHmac('sha256', KEY).update(`audit:${e.hash}`).digest('hex'));
  assert.equal(macOf(KEY, s.entries[0]!.hash), s.entries[0]!.mac);
  assert.equal(await a.verify(), null);
  const { mac: _m, ...unkeyed } = s.entries[0]!;
  assert.equal(await new Audit(memoryAudit()).record({ actor: 'c', action: 'read', target: 'z' }).then((e) => e.mac), undefined, 'an unkeyed log writes no MAC');
  const hash = createHash('sha256').update(canonical(Object.fromEntries(Object.entries(unkeyed).filter(([k]) => k !== 'hash')))).digest('hex');
  assert.equal(hash, s.entries[0]!.hash, 'the MAC is not part of what is hashed');
});

test('planted: a keyed chain rebuilt without the key, or with another key, is refused at its first entry', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => at, key: KEY });
  for (let i = 0; i < 3; i++) await a.record({ actor: 'ana', action: 'update', target: String(i) });
  const rebuild = (key?: Uint8Array) => {
    const out: Entry[] = [];
    for (const e of s.entries) out.push(seal(out.at(-1), { actor: e.actor, action: e.action === 'update' && e.target === '1' ? 'read' : e.action, target: e.target }, new Date(e.at), key));
    return out;
  };
  assert.equal(UNKEYED, 'it carries no MAC: anyone who can write the store could have written it');
  assert.equal(FORGED, "its MAC is not the writer's: the chain was rebuilt without the key");
  assert.deepEqual(check(rebuild(), { key: KEY }), { at: 1, why: UNKEYED });
  assert.deepEqual(check(rebuild(Buffer.alloc(32, 1)), { key: KEY }), { at: 1, why: FORGED });
  assert.equal(check(rebuild()), null, 'without the key a rebuilt chain holds: this is what the key is for');
  assert.equal(check(rebuild(KEY), { key: KEY }), null, 'only the key holder can rebuild it');
  const short = s.entries.map((e, i) => (i === 1 ? { ...e, mac: e.mac!.slice(0, 10) } : e));
  assert.deepEqual(check(short, { key: KEY }), { at: 2, why: FORGED }, 'a MAC of the wrong length is refused, not thrown on');
  const odd = s.entries.map((e, i) => (i === 2 ? { ...e, mac: 'z'.repeat(64) } : e));
  assert.deepEqual(check(odd, { key: KEY }), { at: 3, why: FORGED });
  const verifyWith = new Audit({ ...s, range: async () => rebuild() }, { key: KEY });
  assert.deepEqual(await verifyWith.verify(), { at: 1, why: UNKEYED }, 'verify uses the key it was given');
  assert.equal(await new Audit({ ...s, range: async () => rebuild() }).verify(), null);
});

test('with a key, the MAC is checked before the link and the content: an entry without it says nothing', () => {
  const e1 = seal(undefined, { actor: 'a', action: 'update', target: 'x' }, at, KEY);
  const e2 = seal(e1, { actor: 'a', action: 'update', target: 'y' }, at, KEY);
  const { mac: _m, ...bare } = e2;
  assert.deepEqual(check([e1, { ...bare, prev: ZERO, target: 'changed' }], { key: KEY }), { at: 2, why: UNKEYED });
  assert.deepEqual(check([e1, { ...e2, prev: ZERO }], { key: KEY }), { at: 2, why: 'it does not follow the entry before it' });
  assert.deepEqual(check([e1, { ...e2, target: 'changed' }], { key: KEY }), { at: 2, why: 'its content was changed after it was written' });
  assert.deepEqual(check([e1, { ...e2, n: 3 }], { key: KEY }), { at: 3, why: 'entry 2 is missing' });
});

test('seal and check work in step, with no store: numbered, dated, chained from 64 zeros, published heads held', () => {
  const detail: Record<string, unknown> = { when: new Date('2026-01-01T00:00:00Z'), gone: undefined, n: 1 };
  const e1 = seal(undefined, { actor: 'ana', action: 'update', target: 'x', onBehalfOf: 'cy', sensitivity: 'health', reason: 'r', detail }, at);
  detail['n'] = 2;
  assert.deepEqual(e1.detail, { when: '2026-01-01T00:00:00.000Z', n: 1 }, 'the detail is kept as stored JSON, and the caller changing it later changes nothing');
  assert.equal(e1.n, 1);
  assert.equal(e1.prev, ZERO);
  assert.equal(e1.at, '2026-11-30T09:00:00.000Z');
  assert.equal(e1.mac, undefined);
  assert.deepEqual([e1.onBehalfOf, e1.sensitivity, e1.reason], ['cy', 'health', 'r']);
  const e2 = seal(e1, { actor: 'ben', action: 'read', target: 'x' }, at);
  assert.deepEqual([e2.n, e2.prev], [2, e1.hash]);
  assert.ok(!('onBehalfOf' in e2) && !('sensitivity' in e2) && !('reason' in e2) && !('detail' in e2));
  assert.equal(check([e1, e2]), null);
  assert.equal(check([]), null);
  assert.equal(check([e1, e2], { published: { n: 2, hash: e2.hash } }), null);
  assert.deepEqual(check([e1, e2], { published: { n: 1, hash: ZERO } }), { at: 1, why: 'it differs from the published head' });
  assert.deepEqual(check([e1], { published: { n: 2, hash: e2.hash } }), { at: 2, why: 'the published head is entry 2, but the log ends at 1' });
});

test('record takes the detail as it was when called, even if the caller changes it before the entry is written', async () => {
  const s = memoryAudit();
  const a = new Audit(s, { now: () => at });
  const detail: Record<string, unknown> = { n: 1 };
  const first = a.record({ actor: 'a', action: 'update', target: 'x' });
  const second = a.record({ actor: 'a', action: 'update', target: 'y', detail });
  detail['n'] = 2;
  await Promise.all([first, second]);
  assert.deepEqual(s.entries[1]!.detail, { n: 1 });
  const plain = a.record({ actor: 'a', action: 'update', target: 'z' });
  assert.ok(!('detail' in (await plain)), 'no detail given, none kept');
});
