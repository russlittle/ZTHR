import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ChangeFeed, ResumeError, FeedError, compileFilter, parseFilter, coalesce, toCloudEvent, isGap } from './index.ts';
import type { Change, Gap } from './index.ts';

const key = randomBytes(32);
const mk = (o: { retain?: number; epoch?: string } = {}) => new ChangeFeed({ signingKey: key, now: () => 1_700_000_000_000, epoch: 'e1', ...o });
const changes = (items: ReturnType<ChangeFeed['subscribe']>['poll'] extends (...a: never[]) => infer R ? R : never) => items.filter((i): i is Change => !isGap(i));

test('captured changes get gapless, increasing sequence numbers and frozen rows', () => {
  const f = mk();
  const a = f.capture('orders', 'insert', '1', null, { id: 1, status: 'new' })!;
  const b = f.capture('orders', 'update', '1', { id: 1, status: 'new' }, { id: 1, status: 'paid' })!;
  const c = f.capture('orders', 'delete', '1', { id: 1, status: 'paid' }, null)!;
  assert.deepEqual([a.seq, b.seq, c.seq], [1, 2, 3]);
  assert.deepEqual(b.changed, ['status']);
  assert.ok(Object.isFrozen(a.after));
  assert.equal(f.head, 3);
});

test('an update that changes nothing is not a change; malformed changes are refused', () => {
  const f = mk();
  assert.equal(f.capture('t', 'update', '1', { a: 1, b: { x: [1] } }, { a: 1, b: { x: [1] } }), undefined);
  assert.equal(f.head, 0);
  assert.throws(() => f.capture('t', 'insert', '1', { a: 1 }, { a: 1 }), FeedError);
  assert.throws(() => f.capture('t', 'delete', '1', null, null), FeedError);
  assert.throws(() => f.capture('', 'insert', '1', null, { a: 1 }), FeedError);
  assert.throws(() => f.capture('t', 'update', '1', null, { a: 1 }), FeedError);
});

test('a transaction publishes together on commit and not at all on error', async () => {
  const f = mk();
  const s = f.subscribe();
  await f.transaction((tx) => {
    tx.capture('a', 'insert', '1', null, { v: 1 });
    tx.capture('b', 'insert', '9', null, { v: 2 });
  });
  const got = changes(s.poll());
  assert.deepEqual(got.map((c) => c.seq), [1, 2]);
  assert.equal(got[0]!.tx, got[1]!.tx);
  await assert.rejects(f.transaction((tx) => { tx.capture('a', 'insert', '2', null, { v: 3 }); throw new Error('rolled back'); }));
  assert.equal(f.head, 2);
  assert.equal(s.poll().length, 0);
});

test('filters by table, operation, column values and changed columns', () => {
  const f = mk();
  const s = f.subscribe({ filter: { tables: ['orders'], ops: ['insert', 'update'], where: [{ column: 'status', cmp: 'in', value: ['paid', 'shipped'] }, { column: 'total', cmp: 'gte', value: 10 }] } });
  f.capture('orders', 'insert', '1', null, { status: 'paid', total: 50 });
  f.capture('orders', 'insert', '2', null, { status: 'new', total: 50 });
  f.capture('orders', 'insert', '3', null, { status: 'paid', total: 5 });
  f.capture('users', 'insert', '1', null, { status: 'paid', total: 50 });
  f.capture('orders', 'delete', '1', { status: 'paid', total: 50 }, null);
  assert.deepEqual(changes(s.poll()).map((c) => c.key), ['1']);
  const u = f.subscribe({ filter: { changedAny: ['email'] } });
  f.capture('u', 'update', '1', { name: 'a', email: 'x' }, { name: 'b', email: 'x' });
  f.capture('u', 'update', '1', { name: 'b', email: 'x' }, { name: 'b', email: 'y' });
  assert.equal(changes(u.poll()).length, 1);
});

test('delete is matched on the row as it was; isNull and notNull work', () => {
  const m = compileFilter({ where: [{ column: 'archived', cmp: 'isNull' }] });
  const base = { seq: 1, table: 't', key: '1', changed: [], tx: null, time: 0 };
  assert.equal(m({ ...base, op: 'delete', before: { archived: null }, after: null }), true);
  assert.equal(m({ ...base, op: 'delete', before: { archived: 'x' }, after: null }), false);
  assert.equal(compileFilter({ where: [{ column: 'archived', cmp: 'notNull' }] })({ ...base, op: 'insert', before: null, after: { archived: 'x' } }), true);
});

test('bad filters are refused; the text form parses', () => {
  assert.throws(() => compileFilter({ where: [{ column: 'a b', cmp: 'eq', value: 1 }] }), FeedError);
  assert.throws(() => compileFilter({ where: [{ column: 'a', cmp: 'like' as never, value: 1 }] }), FeedError);
  assert.throws(() => compileFilter({ where: [{ column: 'a', cmp: 'in', value: [] }] }), FeedError);
  assert.throws(() => compileFilter({ ops: ['upsert' as never] }), FeedError);
  assert.deepEqual(parseFilter('status=eq.open&id=in.(1,2,3)&deleted_at=is.null&age=gte.18'), [
    { column: 'status', cmp: 'eq', value: 'open' },
    { column: 'id', cmp: 'in', value: [1, 2, 3] },
    { column: 'deleted_at', cmp: 'isNull' },
    { column: 'age', cmp: 'gte', value: 18 },
  ]);
  assert.throws(() => parseFilter('status;DROP=eq.1'), FeedError);
  assert.throws(() => parseFilter('a=is.5'), FeedError);
});

test('permissions and hidden columns keep rows and columns away from a subscriber', () => {
  const f = mk();
  const s = f.subscribe({ canSee: (c) => c.after?.['owner'] === 'me', hide: ['salary'] });
  f.capture('p', 'insert', '1', null, { owner: 'me', salary: 100, name: 'a' });
  f.capture('p', 'insert', '2', null, { owner: 'you', salary: 100, name: 'b' });
  f.capture('p', 'update', '1', { owner: 'me', salary: 100, name: 'a' }, { owner: 'me', salary: 200, name: 'a' });
  const got = changes(s.poll());
  assert.equal(got.length, 2);
  assert.deepEqual(got[0]!.after, { owner: 'me', name: 'a' });
  assert.deepEqual(got[1]!.changed, []);
  assert.ok(!JSON.stringify(got).includes('200'));
});

test('resume replays exactly what was missed, in order, filtered', () => {
  const f = mk();
  const s = f.subscribe();
  f.capture('t', 'insert', '1', null, { v: 1 });
  f.capture('t', 'insert', '2', null, { v: 2 });
  assert.equal(changes(s.poll(1)).length, 1);
  const token = s.token();
  s.close();
  f.capture('t', 'insert', '3', null, { v: 3 });
  const r = f.subscribe({ from: token });
  assert.deepEqual(changes(r.poll()).map((c) => c.key), ['2', '3']);
  f.capture('t', 'insert', '4', null, { v: 4 });
  assert.deepEqual(changes(r.poll()).map((c) => c.key), ['4']);
});

test('token with nothing missed replays nothing; new subscription starts at the head', () => {
  const f = mk();
  f.capture('t', 'insert', '1', null, { v: 1 });
  const s = f.subscribe();
  assert.equal(s.poll().length, 0);
  assert.equal(f.subscribe({ from: f.tokenFor(f.head) }).poll().length, 0);
});

test('resume refuses forged, edited, other-epoch, expired and future tokens', () => {
  const f = mk({ retain: 3 });
  for (let i = 1; i <= 6; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const reason = (t: string) => { try { f.subscribe({ from: t }); return 'ok'; } catch (e) { return e instanceof ResumeError ? e.reason : 'other'; } };
  assert.equal(reason('garbage'), 'invalid');
  const good = f.tokenFor(4);
  assert.equal(reason(good), 'ok');
  assert.equal(reason(good.replace('.4.', '.2.')), 'invalid');
  assert.equal(reason(`${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`), 'invalid');
  assert.equal(reason(f.tokenFor(1)), 'expired');
  assert.equal(reason(f.tokenFor(99)), 'ahead');
  assert.equal(reason(new ChangeFeed({ signingKey: key, epoch: 'e2' }).tokenFor(0)), 'epoch');
  assert.equal(reason(new ChangeFeed({ signingKey: randomBytes(32), epoch: 'e1' }).tokenFor(4)), 'invalid');
});

test('a short signing key is refused', () => {
  assert.throws(() => new ChangeFeed({ signingKey: 'short' }), FeedError);
});

test('retention keeps the last N records', () => {
  const f = mk({ retain: 2 });
  for (let i = 1; i <= 5; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(f.oldest, 4);
  assert.deepEqual(f.since(0).map((c) => c.seq), [4, 5]);
});

test('a slow subscriber with onFull gap gets one gap marker with a resume token, then the newest', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 3 });
  for (let i = 1; i <= 7; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const items = s.poll();
  const gap = items.find(isGap) as Gap;
  assert.ok(gap);
  assert.equal(items.filter(isGap).length, 1);
  assert.equal(gap.count, 4);
  assert.deepEqual([gap.from, gap.to], [1, 4]);
  assert.deepEqual(changes(items).map((c) => c.seq), [5, 6, 7]);
  const lost = f.subscribe({ from: gap.resume, filter: {} });
  assert.deepEqual(changes(lost.poll()).slice(0, 4).map((c) => c.seq), [1, 2, 3, 4]);
});

test('onFull close ends the subscription as slow and the feed carries on', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 2, onFull: 'close' });
  const other = f.subscribe();
  for (let i = 1; i <= 3; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(s.endedBecause, 'slow');
  assert.equal(s.poll().length, 0);
  assert.equal(changes(other.poll()).length, 3);
  assert.equal(f.subscribers, 1);
});

test('a consumer that keeps up never sees a gap, and onReady fires', () => {
  const f = mk();
  let ready = 0;
  const s = f.subscribe({ buffer: 2, onReady: () => void ready++ });
  for (let i = 1; i <= 10; i++) {
    f.capture('t', 'insert', String(i), null, { v: i });
    assert.equal(changes(s.poll()).length, 1);
  }
  assert.equal(ready, 10);
});

test('bad buffer sizes are refused', () => {
  assert.throws(() => mk().subscribe({ buffer: 0 }), FeedError);
});

test('coalesce folds to the net change per row', () => {
  const f = mk();
  const out = [
    f.capture('t', 'insert', '1', null, { v: 1 })!,
    f.capture('t', 'update', '1', { v: 1 }, { v: 2 })!,
    f.capture('t', 'insert', '2', null, { v: 1 })!,
    f.capture('t', 'delete', '2', { v: 1 }, null)!,
    f.capture('t', 'update', '3', { v: 1, w: 1 }, { v: 2, w: 1 })!,
    f.capture('t', 'update', '3', { v: 2, w: 1 }, { v: 1, w: 5 })!,
    f.capture('t', 'update', '4', { v: 1 }, { v: 2 })!,
    f.capture('t', 'update', '4', { v: 2 }, { v: 1 })!,
    f.capture('t', 'delete', '5', { v: 1 }, null)!,
    f.capture('t', 'insert', '5', null, { v: 2 })!,
  ];
  const net = coalesce(out);
  assert.deepEqual(net.map((c) => `${c.key}:${c.op}`), ['1:insert', '3:update', '5:update']);
  assert.deepEqual(net[0]!.after, { v: 2 });
  assert.deepEqual(net[1]!.changed, ['w']);
  assert.deepEqual(net[2]!.before, { v: 1 });
});

test('toCloudEvent gives a CloudEvents 1.0 record', () => {
  const f = mk();
  const c = f.capture('orders', 'insert', '7', null, { id: 7 })!;
  const e = toCloudEvent(c, '/db/main');
  assert.equal(e.specversion, '1.0');
  assert.equal(e.type, 'row.inserted');
  assert.equal(e.subject, 'orders/7');
  assert.equal(e.time, '2023-11-14T22:13:20.000Z');
  assert.deepEqual(e.data['after'], { id: 7 });
});

// ------------------------------------------------------------------ defects found by the surviving mutants

test('a slow subscriber that was closed can resume from before what it never drained', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 2, onFull: 'close' });
  for (let i = 1; i <= 4; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(s.endedBecause, 'slow');
  const r = f.subscribe({ from: s.token() });
  assert.deepEqual(changes(r.poll()).map((c) => c.seq), [1, 2, 3, 4]);
  const some = f.subscribe({ buffer: 2, onFull: 'close' });
  f.capture('t', 'insert', '5', null, { v: 5 });
  assert.equal(changes(some.poll(1)).length, 1);
  f.capture('t', 'insert', '6', null, { v: 6 });
  f.capture('t', 'insert', '7', null, { v: 7 });
  f.capture('t', 'insert', '8', null, { v: 8 });
  assert.equal(some.endedBecause, 'slow');
  assert.deepEqual(changes(f.subscribe({ from: some.token() }).poll()).map((c) => c.seq), [6, 7, 8]);
});

test('a permission check or readiness callback that throws costs the other subscribers nothing and shows the thrower nothing', () => {
  const f = mk();
  const bad = f.subscribe({ canSee: () => { throw new Error('boom'); } });
  const noisy = f.subscribe({ onReady: () => { throw new Error('boom'); } });
  const good = f.subscribe();
  assert.doesNotThrow(() => f.capture('t', 'insert', '1', null, { v: 1 }));
  assert.equal(bad.poll().length, 0);
  assert.equal(changes(noisy.poll()).length, 1);
  assert.equal(changes(good.poll()).length, 1);
  assert.equal(f.head, 1);
});

test('a filter that looks at a hidden column is refused, so hidden values cannot be probed', () => {
  const f = mk();
  assert.throws(() => f.subscribe({ hide: ['salary'], filter: { where: [{ column: 'salary', cmp: 'gt', value: 100 }] } }), /hidden column "salary"/);
  assert.throws(() => f.subscribe({ hide: ['salary'], filter: { changedAny: ['salary'] } }), FeedError);
  assert.doesNotThrow(() => f.subscribe({ hide: ['salary'], filter: { where: [{ column: 'name', cmp: 'eq', value: 'a' }], changedAny: ['name'] } }));
  assert.equal(f.subscribers, 1);
});

test('what one subscriber is handed cannot be altered to change what another sees', () => {
  const f = mk();
  const a = f.subscribe();
  const b = f.subscribe();
  const c = f.capture('t', 'update', '1', { x: 1, y: 1 }, { x: 2, y: 2 })!;
  assert.ok(Object.isFrozen(c.changed));
  const got = changes(a.poll())[0]!;
  assert.throws(() => (got.changed as string[]).push('z'), TypeError);
  assert.deepEqual(changes(b.poll())[0]!.changed, ['x', 'y']);
  assert.deepEqual(f.since(0)[0]!.changed, ['x', 'y']);
});

test('a date is not the same as an object that merely has no keys, and two different dates differ', () => {
  const f = mk();
  assert.ok(f.capture('t', 'update', '1', { d: {} }, { d: new Date(5) }));
  assert.ok(f.capture('t', 'update', '1', { d: new Date(5) }, { d: {} }));
  assert.ok(f.capture('t', 'update', '1', { d: new Date(5) }, { d: new Date(6) }));
  assert.equal(f.capture('t', 'update', '1', { d: new Date(5) }, { d: new Date(5) }), undefined);
});

test('coalesce lists a row once, even when it was folded away and came back', () => {
  const f = mk();
  const out = [
    f.capture('t', 'insert', '1', null, { v: 1 })!,
    f.capture('t', 'insert', '2', null, { v: 1 })!,
    f.capture('t', 'delete', '1', { v: 1 }, null)!,
    f.capture('t', 'insert', '1', null, { v: 2 })!,
  ];
  assert.deepEqual(coalesce(out).map((c) => `${c.key}:${c.op}`), ['2:insert', '1:insert']);
});

// ------------------------------------------------------------------ equality of row values

const cap = (f: ChangeFeed, before: Record<string, unknown>, after: Record<string, unknown>) => f.capture('t', 'update', '1', before, after);
const chain = (n: number, leaf: unknown = 1): unknown => (n === 0 ? leaf : { n: chain(n - 1, leaf) });

test('values are compared deeply: nested objects, arrays, missing keys and kinds that look alike', () => {
  const f = mk();
  assert.equal(cap(f, { x: { a: 1, b: [1, { c: 2 }] } }, { x: { a: 1, b: [1, { c: 2 }] } }), undefined);
  for (const [a, b] of [
    [{ a: 1 }, { a: 1, b: 2 }], [{ a: 1, b: 2 }, { a: 1 }], [{ a: 1, b: 2 }, { a: 1, b: 3 }], [{ a: 1, b: 2 }, { a: 1, c: 2 }], [{ a: 1, b: 2 }, { a: 9, b: 2 }],
    [[], {}], [{}, []], [[1], [1, 2]], [1, {}], [{}, 1], ['x', {}], [{}, 'x'], [null, {}], [{}, null], [undefined, null], [0, false], [NaN, 0],
  ] as [unknown, unknown][]) assert.ok(cap(f, { v: a }, { v: b }), JSON.stringify([a, b]));
  assert.equal(cap(f, { v: NaN }, { v: NaN }), undefined);
  assert.equal(cap(f, { v: null }, { v: null }), undefined);
  assert.equal(cap(f, { v: [] }, { v: [] }), undefined);
  assert.equal(cap(f, { v: {} }, { v: {} }), undefined);
});

test('nesting deeper than 20 levels is treated as changed rather than compared forever', () => {
  const f = mk();
  assert.equal(cap(f, { v: chain(21) }, { v: chain(21) }), undefined);
  assert.ok(cap(f, { v: chain(22) }, { v: chain(22) }));
  assert.ok(cap(f, { v: chain(5, 1) }, { v: chain(5, 2) }));
  assert.ok(cap(f, { v: chain(30, 1) }, { v: chain(30, 2) }));
});

test('an insert has no before row and a delete no after row, as null', () => {
  const f = mk();
  const i = f.capture('t', 'insert', '1', null, { a: 1 })!;
  const d = f.capture('t', 'delete', '1', { a: 1 }, null)!;
  assert.deepEqual([i.before, d.after, i.changed, d.changed], [null, null, [], []]);
  assert.deepEqual(f.capture('t', 'update', '1', { b: 1, a: 1, c: 1 }, { c: 2, a: 2, b: 2 })!.changed, ['a', 'b', 'c']);
});

// ------------------------------------------------------------------ filters

const base = { seq: 1, table: 't', key: '1', changed: [], tx: null, time: 0 };
const ins = (after: Record<string, unknown> | null): Change => ({ ...base, op: 'insert', before: null, after });
const holds = (cmp: string, value: unknown, col: unknown, present = true) => compileFilter({ where: [{ column: 'c', cmp: cmp as never, value }] })(ins(present ? { c: col } : {}));

test('every comparison is accepted and decides on the row after the change', () => {
  for (const cmp of ['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'isNull', 'notNull']) assert.doesNotThrow(() => compileFilter({ where: [{ column: 'c', cmp: cmp as never, value: cmp === 'in' ? [1] : 1 }] }), cmp);
  assert.throws(() => compileFilter({ where: [{ column: 'c', cmp: '' as never }] }), /unknown comparison ""/);
  assert.throws(() => compileFilter({ where: [{ column: 'c', cmp: 'x'.repeat(40) as never }] }), (e: Error) => e instanceof FeedError && /unknown comparison "x{12}"/.test(e.message) && !e.message.includes('x'.repeat(13)));
});

test('eq and neq: same value, numbers against their text, and null is not the word "null"', () => {
  assert.equal(holds('eq', 1, 1), true);
  assert.equal(holds('eq', 1, 2), false);
  assert.equal(holds('eq', '1', 1), true);
  assert.equal(holds('eq', '1', 2), false);
  assert.equal(holds('eq', 'b', 'a'), false);
  assert.equal(holds('eq', 'a', 'a'), true);
  assert.equal(holds('eq', 2, '2'), false);
  assert.equal(holds('eq', 'null', null), false);
  assert.equal(holds('eq', 'undefined', undefined), false);
  assert.equal(holds('eq', 'undefined', undefined, false), false);
  assert.equal(holds('eq', 'null', 'null'), true);
  assert.equal(holds('eq', null, null), true);
  assert.equal(holds('neq', 1, 1), false);
  assert.equal(holds('neq', 1, 2), true);
  assert.equal(holds('neq', '1', 1), false);
  assert.equal(holds('neq', 'x', null), true);
  assert.equal(holds('neq', 'x', undefined, false), true);
  assert.equal(holds('neq', 'x', 'x'), false);
  assert.equal(holds('in', [1, 'b'], 1), true);
  assert.equal(holds('in', [2, 'b'], 'b'), true);
  assert.equal(holds('in', ['1', 'b'], 1), true);
  assert.equal(holds('in', [1, 'b'], 'c'), false);
});

test('isNull and notNull: a missing column and null are null; zero, empty text and false are not', () => {
  assert.equal(holds('isNull', undefined, undefined, false), true);
  assert.equal(holds('isNull', undefined, null), true);
  assert.equal(holds('notNull', undefined, undefined, false), false);
  assert.equal(holds('notNull', undefined, null), false);
  for (const v of [0, '', false]) {
    assert.equal(holds('isNull', undefined, v), false);
    assert.equal(holds('notNull', undefined, v), true);
  }
  assert.equal(compileFilter({ where: [{ column: 'c', cmp: 'isNull' }] })(ins(null)), true);
  assert.equal(compileFilter({ where: [{ column: 'c', cmp: 'notNull' }] })(ins(null)), false);
});

test('ordering comparisons: numbers, text, numeric text against a number, and nothing across kinds', () => {
  const t = (cmp: string, value: unknown, col: unknown) => holds(cmp, value, col);
  for (const [cmp, lt, eq, gt] of [['gt', false, false, true], ['gte', false, true, true], ['lt', true, false, false], ['lte', true, true, false]] as [string, boolean, boolean, boolean][]) {
    assert.deepEqual([t(cmp, 5, 4), t(cmp, 5, 5), t(cmp, 5, 6)], [lt, eq, gt], `${cmp} numbers`);
    assert.deepEqual([t(cmp, 'b', 'a'), t(cmp, 'b', 'b'), t(cmp, 'b', 'c')], [lt, eq, gt], `${cmp} text`);
    assert.deepEqual([t(cmp, 5, '4'), t(cmp, 5, '5'), t(cmp, 5, '6')], [lt, eq, gt], `${cmp} numeric text`);
    assert.equal(t(cmp, 5, 'abc'), false, `${cmp} text that is not a number`);
    assert.equal(t(cmp, 5, null), false);
    assert.equal(t(cmp, 5, undefined), false);
    assert.equal(holds(cmp, 5, undefined, false), false);
    assert.equal(t(cmp, '3', 5), false, `${cmp} number column, text value`);
    assert.equal(t(cmp, 0, true), false, `${cmp} boolean`);
    assert.equal(t(cmp, 0, false), false, `${cmp} boolean`);
    assert.equal(t(cmp, 'a', 5), false);
    assert.equal(holds(cmp, true, '5'), false, `${cmp} text against a boolean`);
    assert.equal(holds(cmp, [1], '5'), false);
    assert.equal(t(cmp, 5, {}), false);
  }
});

test('limits on a compiled filter sit exactly at 20 conditions and 100 values', () => {
  const w = (n: number) => Array.from({ length: n }, () => ({ column: 'c', cmp: 'eq' as const, value: 1 }));
  assert.doesNotThrow(() => compileFilter({ where: w(20) }));
  assert.throws(() => compileFilter({ where: w(21) }), /at most 20 conditions/);
  const inn = (n: number) => compileFilter({ where: [{ column: 'c', cmp: 'in', value: Array.from({ length: n }, (_, i) => i) }] });
  assert.doesNotThrow(() => inn(100));
  assert.throws(() => inn(101), /in needs a list of 1 to 100 values/);
  assert.throws(() => inn(0), /in needs a list/);
  assert.throws(() => compileFilter({ where: [{ column: 'c', cmp: 'in', value: 'abc' }] }), /in needs a list/);
});

test('column names must be real strings of the right shape, and the refusal never echoes more than 30 characters', () => {
  assert.throws(() => compileFilter({ where: [{ column: ['abc'] as never, cmp: 'eq', value: 1 }] }), /is not a column name/);
  assert.throws(() => compileFilter({ where: [{ column: 5 as never, cmp: 'eq', value: 1 }] }), /is not a column name/);
  assert.throws(() => compileFilter({ where: [{ column: 'q'.repeat(100) + ' ', cmp: 'eq', value: 1 }] }), (e: Error) => /^"q{30}" is not a column name/.test(e.message));
  assert.doesNotThrow(() => compileFilter({ where: [{ column: 'a' + 'b'.repeat(62), cmp: 'eq', value: 1 }] }));
  assert.throws(() => compileFilter({ where: [{ column: 'a' + 'b'.repeat(63), cmp: 'eq', value: 1 }] }), FeedError);
  assert.throws(() => compileFilter({ ops: ['x'.repeat(40) as never] }), (e: Error) => /unknown operation "x{12}"/.test(e.message) && !e.message.includes('x'.repeat(13)));
  assert.doesNotThrow(() => compileFilter({ ops: ['delete'] }));
});

test('a table or operation filter keeps what it names and drops the rest; changedAny needs one named column among those changed', () => {
  const f = mk();
  const only = f.subscribe({ filter: { tables: ['orders'] } });
  const del = f.subscribe({ filter: { ops: ['delete'] } });
  f.capture('orders', 'insert', 'o1', null, { a: 1 });
  f.capture('users', 'insert', 'u1', null, { a: 1 });
  f.capture('users', 'delete', 'u2', { a: 1 }, null);
  assert.deepEqual(changes(only.poll()).map((c) => c.key), ['o1']);
  assert.deepEqual(changes(del.poll()).map((c) => c.key), ['u2']);
  const cols = f.subscribe({ filter: { changedAny: ['email'] } });
  f.capture('u', 'update', 'k1', { name: 'a', email: 'x' }, { name: 'b', email: 'x' });
  f.capture('u', 'update', 'k2', { name: 'a', email: 'x' }, { name: 'b', email: 'y' });
  f.capture('u', 'insert', 'k3', null, { name: 'a', email: 'x' });
  f.capture('u', 'delete', 'k4', { name: 'a', email: 'x' }, null);
  assert.deepEqual(changes(cols.poll()).map((c) => c.key), ['k2']);
  const two = f.subscribe({ filter: { changedAny: ['name'] } });
  f.capture('u', 'update', 'k5', { name: 'a', email: 'x', z: 1 }, { name: 'b', email: 'y', z: 1 });
  assert.deepEqual(changes(two.poll()).map((c) => c.key), ['k5']);
});

test('the text form: literals, lists, null tests, and its limits', () => {
  assert.deepEqual(parseFilter('a=eq.-5&b=eq.1.25&c=eq.v2&d=eq.12abc&e=eq.1.2.3&f=eq.true&g=eq.false&h=eq.trueish&i=eq.falsey'), [
    { column: 'a', cmp: 'eq', value: -5 }, { column: 'b', cmp: 'eq', value: 1.25 }, { column: 'c', cmp: 'eq', value: 'v2' }, { column: 'd', cmp: 'eq', value: '12abc' },
    { column: 'e', cmp: 'eq', value: '1.2.3' }, { column: 'f', cmp: 'eq', value: true }, { column: 'g', cmp: 'eq', value: false }, { column: 'h', cmp: 'eq', value: 'trueish' }, { column: 'i', cmp: 'eq', value: 'falsey' },
  ]);
  assert.deepEqual(parseFilter('a=neq.x&b=gt.1&c=gte.2&d=lt.3&e=lte.4&f=not.is.null&g=is.null'), [
    { column: 'a', cmp: 'neq', value: 'x' }, { column: 'b', cmp: 'gt', value: 1 }, { column: 'c', cmp: 'gte', value: 2 }, { column: 'd', cmp: 'lt', value: 3 }, { column: 'e', cmp: 'lte', value: 4 },
    { column: 'f', cmp: 'notNull' }, { column: 'g', cmp: 'isNull' },
  ]);
  assert.deepEqual(parseFilter('a=in.( 1 , b ,true )'), [{ column: 'a', cmp: 'in', value: [1, 'b', true] }]);
  assert.deepEqual(parseFilter('a=eq.1&'), [{ column: 'a', cmp: 'eq', value: 1 }]);
  assert.deepEqual(parseFilter('&&'), []);
  assert.deepEqual(parseFilter(''), []);
  assert.deepEqual(parseFilter('a=eq.x=y&b=eq.'), [{ column: 'a', cmp: 'eq', value: 'x=y' }, { column: 'b', cmp: 'eq', value: '' }]);
  for (const bad of ['x=eq.1\nz=eq.2', 'a=in.1,2', 'a=in.(1,2)x', 'a=in.x(1,2)', 'a=bogus.1', 'a=eq', '=eq.1', '1a=eq.1']) assert.throws(() => parseFilter(bad), FeedError, bad);
  assert.throws(() => parseFilter('a=is.5'), /is and not\.is only compare with null/);
  assert.throws(() => parseFilter('a=not.is.5'), /is and not\.is only compare with null/);
  assert.throws(() => parseFilter('a=in.1'), /in takes a list like in\.\(1,2,3\)/);
  assert.throws(() => parseFilter('a b'), (e: Error) => /^cannot read the condition "a b"/.test(e.message));
  assert.throws(() => parseFilter('z'.repeat(60)), (e: Error) => e.message === `cannot read the condition ${JSON.stringify('z'.repeat(40))}`);
  const exact = 'a=eq.' + 'x'.repeat(995);
  assert.equal(exact.length, 1000);
  assert.equal(parseFilter(exact).length, 1);
  assert.throws(() => parseFilter(exact + 'x'), /the filter is too long/);
});

// ------------------------------------------------------------------ subscriptions

test('hidden columns are removed from before, after and changed, and what is visible in changed stays', () => {
  const f = mk();
  const s = f.subscribe({ hide: ['salary'] });
  f.capture('p', 'update', '1', { name: 'a', salary: 1, team: 'x' }, { name: 'b', salary: 2, team: 'y' });
  const c = changes(s.poll())[0]!;
  assert.deepEqual(c.changed, ['name', 'team']);
  assert.deepEqual(c.before, { name: 'a', team: 'x' });
  assert.deepEqual(c.after, { name: 'b', team: 'y' });
  assert.ok(Object.isFrozen(c.before));
  const d = f.subscribe({ hide: ['salary'] });
  f.capture('p', 'delete', '1', { name: 'b', salary: 2 }, null);
  const g = changes(d.poll())[0]!;
  assert.deepEqual([g.before, g.after], [{ name: 'b' }, null]);
});

test('a canSee that says no leaves nothing behind, and only the changes it allows count', () => {
  const f = mk();
  const s = f.subscribe({ canSee: (c) => c.key !== 'secret' });
  f.capture('t', 'insert', 'secret', null, { v: 1 });
  f.capture('t', 'insert', 'open', null, { v: 2 });
  assert.deepEqual(changes(s.poll()).map((c) => c.key), ['open']);
});

test('a drained gap is not reported twice, and an undrained one keeps growing', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 2 });
  for (let i = 1; i <= 4; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(s.waiting, 3);
  assert.equal(s.poll(0).length, 0);
  for (let i = 5; i <= 6; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const first = s.poll();
  const g1 = first.find(isGap) as Gap;
  assert.equal(g1.gap, true);
  assert.deepEqual([g1.count, g1.from, g1.to], [4, 1, 4]);
  assert.equal(g1.resume, f.tokenFor(0));
  assert.deepEqual(changes(first).map((c) => c.seq), [5, 6]);
  for (let i = 7; i <= 10; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const second = s.poll();
  const g2 = second.find(isGap) as Gap;
  assert.deepEqual([g2.count, g2.from, g2.to], [2, 7, 8], 'only what was lost since the last gap was delivered');
  assert.equal(g2.resume, f.tokenFor(6));
  assert.equal(s.poll().length, 0);
});

test('poll with a limit takes the gap first and leaves the rest', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 2 });
  for (let i = 1; i <= 5; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const one = s.poll(1);
  assert.equal(one.length, 1);
  assert.ok(isGap(one[0]!));
  assert.equal(s.waiting, 2);
  f.capture('t', 'insert', '6', null, { v: 6 });
  const rest = s.poll();
  assert.ok(rest.find(isGap));
  assert.deepEqual(changes(rest).map((c) => c.seq), [5, 6]);
});

test('a token taken while a gap waits resumes at the first lost change', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 2 });
  for (let i = 1; i <= 5; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const gap = s.poll(1)[0] as Gap;
  f.capture('t', 'insert', '6', null, { v: 6 });
  assert.ok(gap.gap);
  assert.equal(s.token(), f.tokenFor(3), 'a gap at the head of the queue means resume from just before what it lost');
  const t = f.subscribe({ buffer: 2 });
  for (let i = 7; i <= 10; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(t.token(), f.tokenFor(6));
  assert.deepEqual(changes(f.subscribe({ from: t.token() }).poll()).map((c) => c.seq), [7, 8, 9, 10]);
});

test('closing a subscription ends it, drops it from the feed and stops further changes reaching it', () => {
  const f = mk();
  const a = f.subscribe();
  const b = f.subscribe();
  assert.equal(f.subscribers, 2);
  assert.notEqual(a.id, b.id);
  assert.equal(b.id, a.id + 1);
  a.close();
  assert.equal(a.endedBecause, 'closed');
  assert.equal(f.subscribers, 1);
  f.capture('t', 'insert', '1', null, { v: 1 });
  assert.equal(a.poll().length, 0);
  assert.equal(changes(b.poll()).length, 1);
  b.close();
  b.close();
  assert.equal(b.endedBecause, 'closed');
  const slow = f.subscribe({ buffer: 1, onFull: 'close' });
  f.capture('t', 'insert', '2', null, { v: 2 });
  f.capture('t', 'insert', '3', null, { v: 3 });
  assert.equal(slow.endedBecause, 'slow');
  slow.close();
  assert.equal(slow.endedBecause, 'slow', 'it ended as slow and stays that way');
  f.capture('t', 'insert', '4', null, { v: 4 });
  f.capture('t', 'insert', '5', null, { v: 5 });
  assert.equal(slow.poll().length, 0);
  assert.equal(slow.waiting, 0);
});

test('buffer sizes run from 1 to 100000 and the feed refuses others', () => {
  const f = mk();
  assert.doesNotThrow(() => f.subscribe({ buffer: 1 }));
  assert.doesNotThrow(() => f.subscribe({ buffer: 100_000 }));
  assert.throws(() => f.subscribe({ buffer: 100_001 }), /buffer is 1 to 100000/);
  assert.throws(() => f.subscribe({ buffer: 1.5 }), FeedError);
  assert.throws(() => f.subscribe({ buffer: 0 }), /buffer is 1 to 100000/);
  const one = f.subscribe({ buffer: 1 });
  f.capture('t', 'insert', '1', null, { v: 1 });
  f.capture('t', 'insert', '2', null, { v: 2 });
  f.capture('t', 'insert', '3', null, { v: 3 });
  assert.ok(one.waiting <= 2, 'one gap marker and the newest change at most');
  assert.deepEqual(changes(one.poll()).map((c) => c.seq), [3]);
});

test('a buffer that overflows never holds more than the buffer plus one gap marker', () => {
  const f = mk();
  const s = f.subscribe({ buffer: 5 });
  for (let i = 1; i <= 1000; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.ok(s.waiting <= 6);
  const items = s.poll();
  assert.equal(items.filter(isGap).length, 1);
  assert.deepEqual(changes(items).map((c) => c.seq), [996, 997, 998, 999, 1000]);
  assert.equal((items.find(isGap) as Gap).count, 995);
});

// ------------------------------------------------------------------ the feed itself

test('keys, epochs and retention are checked when the feed is made', () => {
  const ok = (o: Partial<ConstructorParameters<typeof ChangeFeed>[0]>) => new ChangeFeed({ signingKey: key, ...o });
  assert.doesNotThrow(() => new ChangeFeed({ signingKey: 'x'.repeat(16) }));
  assert.throws(() => new ChangeFeed({ signingKey: 'x'.repeat(15) }), /at least 16 bytes/);
  assert.throws(() => new ChangeFeed({ signingKey: new Uint8Array(15) }), FeedError);
  assert.doesNotThrow(() => new ChangeFeed({ signingKey: new Uint8Array(16) }));
  assert.equal(new ChangeFeed({ signingKey: 'k'.repeat(16), epoch: 'e1' }).tokenFor(3), new ChangeFeed({ signingKey: Buffer.from('k'.repeat(16)), epoch: 'e1' }).tokenFor(3));
  assert.doesNotThrow(() => ok({ retain: 1 }));
  for (const retain of [0, -1, 1.5, Number.NaN]) assert.throws(() => ok({ retain }), /retain is at least 1/, String(retain));
  assert.throws(() => ok({ epoch: '' }), /letters and digits/);
  assert.throws(() => ok({ epoch: 'a.b' }), /letters and digits/);
  assert.throws(() => ok({ epoch: 'ab.' }), FeedError);
  assert.throws(() => ok({ epoch: '.ab' }), FeedError);
  assert.throws(() => ok({ epoch: 'a'.repeat(33) }), FeedError);
  assert.doesNotThrow(() => ok({ epoch: 'a'.repeat(32) }));
  const e1 = ok({}).epoch;
  assert.match(e1, /^[0-9a-f]{12}$/);
  assert.notEqual(e1, ok({}).epoch);
});

test('an empty feed starts at sequence 0 with nothing kept', () => {
  const f = mk();
  assert.deepEqual([f.head, f.oldest, f.subscribers], [0, 1, 0]);
  assert.deepEqual(f.since(0), []);
  f.capture('t', 'insert', '1', null, { v: 1 });
  assert.deepEqual([f.head, f.oldest], [1, 1]);
});

test('a change needs a real table, key and operation, and says what is wrong', () => {
  const f = mk();
  const bad = (t: unknown, op: unknown, k: unknown, b: unknown, a: unknown, re: RegExp) => assert.throws(() => f.capture(t as never, op as never, k as never, b as never, a as never), re);
  bad(5, 'insert', '1', null, { a: 1 }, /needs a table and a key/);
  bad('t', 'insert', 5, null, { a: 1 }, /needs a table and a key/);
  bad('t', 'insert', '', null, { a: 1 }, /needs a table and a key/);
  bad('', 'insert', '1', null, { a: 1 }, /needs a table and a key/);
  bad('t', 'insert', '1', { a: 1 }, { a: 1 }, /an insert has an after row and no before row/);
  bad('t', 'insert', '1', null, null, /an insert has an after row and no before row/);
  bad('t', 'delete', '1', null, null, /a delete has a before row and no after row/);
  bad('t', 'delete', '1', { a: 1 }, { a: 1 }, /a delete has a before row and no after row/);
  bad('t', 'update', '1', null, { a: 1 }, /an update has a before and an after row/);
  bad('t', 'update', '1', { a: 1 }, null, /an update has a before and an after row/);
  bad('t', 'upsert', '1', null, { a: 1 }, /unknown operation/);
  assert.equal(f.head, 0);
});

test('retention drops exactly the oldest records beyond N, and no more', () => {
  const f = mk({ retain: 3 });
  for (let i = 1; i <= 3; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(f.oldest, 1);
  f.capture('t', 'insert', '4', null, { v: 4 });
  assert.deepEqual([f.oldest, f.since(0).length], [2, 3]);
  f.capture('t', 'insert', '5', null, { v: 5 });
  assert.deepEqual(f.since(0).map((c) => c.seq), [3, 4, 5]);
});

test('transactions get their own ids, ignore updates that changed nothing, and publish nothing when empty', async () => {
  const f = mk();
  const s = f.subscribe();
  await f.transaction((tx) => { tx.capture('t', 'update', '1', { a: 1 }, { a: 1 }); tx.capture('t', 'insert', '2', null, { a: 1 }); });
  await f.transaction((tx) => { tx.capture('t', 'insert', '3', null, { a: 1 }); });
  await f.transaction((tx) => { tx.capture('t', 'update', '1', { a: 1 }, { a: 1 }); });
  const got = changes(s.poll());
  assert.deepEqual(got.map((c) => [c.seq, c.tx]), [[1, 'tx1'], [2, 'tx2']]);
  assert.equal(f.head, 2);
  assert.equal(await f.transaction(() => 42), 42);
  assert.equal(f.head, 2);
  assert.equal(f.capture('t', 'insert', '4', null, { a: 1 })!.tx, null);
});

// ------------------------------------------------------------------ resume tokens

test('a token is for a whole sequence number', () => {
  const f = mk();
  assert.throws(() => f.tokenFor(-1), /0 or more/);
  assert.throws(() => f.tokenFor(1.5), FeedError);
  assert.throws(() => f.tokenFor(Number.NaN), FeedError);
  assert.match(f.tokenFor(0), /^e1\.0\.[A-Za-z0-9_-]{22}$/);
});

test('a token is accepted only exactly as issued: no prefix, no suffix, no padding, no other feed', () => {
  const f = mk();
  f.capture('t', 'insert', '1', null, { v: 1 });
  const good = f.tokenFor(1);
  const code = (t: string) => { try { f.readToken(t); return 'ok'; } catch (e) { return e instanceof ResumeError ? e.reason : 'other'; } };
  assert.equal(code(good), 'ok');
  for (const t of [`x${good}`, `!!${good}`, `${good}x`, `${good}.`, ` ${good}`, `${good} `, `${good}\n`, '', 'e1.1', 'e1.1.', `e1.${'1'.repeat(16)}.${good.split('.')[2]}`, good.replace('e1.', 'e1..'), `${'e'.repeat(33)}.1.${good.split('.')[2]}`]) assert.equal(code(t), 'invalid', JSON.stringify(t));
  assert.throws(() => f.readToken('nonsense'), (e: Error) => e instanceof ResumeError && e.reason === 'invalid' && /not a resume token/.test(e.message));
  assert.throws(() => f.readToken(good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A')), (e: Error) => e instanceof ResumeError && /not issued by this feed/.test(e.message));
  assert.throws(() => f.readToken(new ChangeFeed({ signingKey: key, epoch: 'e2' }).tokenFor(1)), (e: Error) => e instanceof ResumeError && e.reason === 'epoch' && /restarted/.test(e.message));
  assert.throws(() => f.readToken(f.tokenFor(9)), (e: Error) => e instanceof ResumeError && e.reason === 'ahead' && /ahead of the feed/.test(e.message));
  assert.equal(f.readToken(good), 1);
});

test('a token names the records it asks for: the boundary of what is kept is exact and the message says so', () => {
  const f = mk({ retain: 3 });
  for (let i = 1; i <= 6; i++) f.capture('t', 'insert', String(i), null, { v: i });
  assert.equal(f.oldest, 4);
  assert.equal(f.readToken(f.tokenFor(3)), 3);
  assert.equal(f.readToken(f.tokenFor(6)), 6);
  assert.throws(() => f.readToken(f.tokenFor(2)), (e: Error) => e instanceof ResumeError && e.reason === 'expired' && /records from 3 are no longer kept \(oldest is 4\)/.test(e.message));
  const r = f.subscribe({ from: f.tokenFor(3) });
  assert.deepEqual(changes(r.poll()).map((c) => c.seq), [4, 5, 6]);
});

test('a token issued to one subscriber replays only what the resuming subscriber may see', () => {
  const f = mk();
  const a = f.subscribe({ canSee: (c) => c.after?.['tenant'] === 'a' });
  f.capture('t', 'insert', '1', null, { tenant: 'a', v: 1 });
  f.capture('t', 'insert', '2', null, { tenant: 'b', v: 2 });
  f.capture('t', 'insert', '3', null, { tenant: 'a', v: 3 });
  changes(a.poll(0));
  const token = f.tokenFor(0);
  const asB = f.subscribe({ from: token, canSee: (c) => c.after?.['tenant'] === 'b', hide: ['v'] });
  const got = changes(asB.poll());
  assert.deepEqual(got.map((c) => c.key), ['2']);
  assert.ok(!JSON.stringify(got).includes('"v"'));
  assert.deepEqual(changes(f.subscribe({ from: token, filter: { where: [{ column: 'tenant', cmp: 'eq', value: 'a' }] } }).poll()).map((c) => c.key), ['1', '3']);
});

// ------------------------------------------------------------------ since

test('since gives the kept records after a number that match, up to a limit', () => {
  const f = mk();
  for (let i = 1; i <= 5; i++) f.capture(i % 2 ? 'odd' : 'even', 'insert', String(i), null, { v: i });
  assert.deepEqual(f.since(2).map((c) => c.seq), [3, 4, 5]);
  assert.deepEqual(f.since(0, { tables: ['odd'] }).map((c) => c.seq), [1, 3, 5]);
  assert.deepEqual(f.since(0, {}, 2).map((c) => c.seq), [1, 2]);
  assert.deepEqual(f.since(1, { tables: ['even'] }, 1).map((c) => c.seq), [2]);
  assert.equal(f.since(5).length, 0);
});

// ------------------------------------------------------------------ coalesce and CloudEvents

test('coalesce: every pair of steps on one row folds to the right net change', () => {
  const f = mk();
  const k = (key: string, op: 'insert' | 'update' | 'delete', b: Record<string, unknown> | null, a: Record<string, unknown> | null) => f.capture('t', op, key, b, a)!;
  const net = coalesce([
    k('iu', 'insert', null, { a: 1, b: 1 }), k('iu', 'update', { a: 1, b: 1 }, { a: 2, b: 1 }),
    k('id', 'insert', null, { a: 1 }), k('id', 'delete', { a: 1 }, null),
    k('uu', 'update', { z: 1, y: 1, gone: 1 }, { z: 2, y: 1, gone: 1 }), k('uu', 'update', { z: 2, y: 1, gone: 1 }, { z: 2, y: 3, fresh: 1 }),
    k('ud', 'update', { a: 1 }, { a: 2 }), k('ud', 'delete', { a: 2 }, null),
    k('di', 'delete', { a: 1, b: 1, gone: 1 }, null), k('di', 'insert', null, { a: 1, b: 2, c: 1 }),
  ]);
  const by = Object.fromEntries(net.map((c) => [c.key, c]));
  assert.deepEqual(Object.keys(by), ['iu', 'uu', 'ud', 'di']);
  assert.deepEqual([by['iu']!.op, by['iu']!.before, by['iu']!.after, by['iu']!.changed], ['insert', null, { a: 2, b: 1 }, []]);
  assert.deepEqual([by['uu']!.op, by['uu']!.before, by['uu']!.changed], ['update', { z: 1, y: 1, gone: 1 }, ['fresh', 'gone', 'y', 'z']]);
  assert.deepEqual([by['ud']!.op, by['ud']!.before, by['ud']!.after, by['ud']!.changed], ['delete', { a: 1 }, null, []]);
  assert.deepEqual([by['di']!.op, by['di']!.before, by['di']!.changed], ['update', { a: 1, b: 1, gone: 1 }, ['b', 'c', 'gone']]);
  assert.deepEqual(by['di']!.changed.length, 3);
  assert.deepEqual(by['uu']!.seq, 6, 'the net change carries the last sequence number');
});

test('coalesce keeps tables apart and rows with the same key in different tables separate', () => {
  const f = mk();
  const out = coalesce([f.capture('a', 'insert', '1', null, { v: 1 })!, f.capture('b', 'insert', '1', null, { v: 1 })!, f.capture('a', 'update', '1', { v: 1 }, { v: 2 })!]);
  assert.deepEqual(out.map((c) => `${c.table}:${c.key}:${c.op}`), ['a:1:insert', 'b:1:insert']);
  assert.deepEqual(coalesce([]), []);
});

test('each kind of change becomes the right CloudEvent', () => {
  const f = mk();
  const i = f.capture('t', 'insert', '1', null, { a: 1 })!;
  const u = f.capture('t', 'update', '1', { a: 1 }, { a: 2 })!;
  const d = f.capture('t', 'delete', '1', { a: 2 }, null)!;
  assert.deepEqual([i, u, d].map((c) => toCloudEvent(c, '/s').type), ['row.inserted', 'row.updated', 'row.deleted']);
  assert.deepEqual([i, u, d].map((c) => toCloudEvent(c, '/s').id), ['1', '2', '3']);
  const e = toCloudEvent(u, '/db/main');
  assert.equal(e.dataschema, 'urn:change-feed:v1');
  assert.equal(e.datacontenttype, 'application/json');
  assert.equal(e.source, '/db/main');
  assert.deepEqual(e.data, { table: 't', key: '1', op: 'update', before: { a: 1 }, after: { a: 2 }, changed: ['a'], tx: null });
  assert.equal(toCloudEvent(u, '/s', 'urn:x:1').dataschema, 'urn:x:1');
});

test('an event is delivered once across a resume: nothing lost and nothing twice', () => {
  const f = mk();
  const s = f.subscribe();
  const seen: number[] = [];
  for (let i = 1; i <= 3; i++) f.capture('t', 'insert', String(i), null, { v: i });
  for (const c of changes(s.poll(2))) seen.push(c.seq);
  const token = s.token();
  s.close();
  for (let i = 4; i <= 6; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const r = f.subscribe({ from: token });
  for (const c of changes(r.poll())) seen.push(c.seq);
  f.capture('t', 'insert', '7', null, { v: 7 });
  for (const c of changes(r.poll())) seen.push(c.seq);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
});

test('ended subscriptions are not kept by the feed', () => {
  const f = mk();
  const held = () => (f as unknown as { subs: Set<unknown> }).subs.size;
  const a = f.subscribe();
  f.subscribe({ buffer: 1, onFull: 'close' });
  assert.equal(held(), 2);
  a.close();
  assert.equal(held(), 1, 'a closed subscription is dropped at once');
  f.capture('t', 'insert', '1', null, { v: 1 });
  f.capture('t', 'insert', '2', null, { v: 2 });
  assert.equal(held(), 0, 'a subscription that ended as slow is dropped by the feed without anyone asking');
});

test('a subscription that is already too slow while it replays its backlog ends at once and is not counted', () => {
  const f = mk();
  const first = f.subscribe();
  for (let i = 1; i <= 5; i++) f.capture('t', 'insert', String(i), null, { v: i });
  const late = f.subscribe({ from: f.tokenFor(0), buffer: 2, onFull: 'close' });
  assert.equal(late.endedBecause, 'slow');
  assert.equal(f.subscribers, 1, 'only the first subscription is live');
  first.close();
  assert.equal(f.subscribers, 0);
});
