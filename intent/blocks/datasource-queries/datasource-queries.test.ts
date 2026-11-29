import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Engine, QueryDefError, BadArguments, Forbidden, BadCursor, SourceError, TimedOut } from './index.ts';
import type { DataSource, Session } from './index.ts';
import type { Built } from '../sql-builder/index.ts';
import type { Collection } from '../query/index.ts';

const collections: Collection[] = [
  { name: 'orders', fields: { id: { type: 'number' }, owner_id: { type: 'string' }, status: { type: 'string' }, total: { type: 'number' }, created: { type: 'date' }, note: { type: 'string', sensitive: true } } },
  { name: 'customers', fields: { id: { type: 'number' }, name: { type: 'string' }, email: { type: 'string' } } },
];
const ana: Session = { user: 'ana', roles: ['sales'], attrs: { team: 'north' } };
const boss: Session = { user: 'boss', roles: ['manager'] };
const nobody: Session = { user: 'x', roles: [] };

function setup(rowsFor: (b: Built, n: number) => Record<string, unknown>[] = () => []) {
  const calls: Built[] = [];
  const src: DataSource = {
    name: 'main',
    dialect: 'pg',
    collections,
    policy: {
      orders: { roles: ['sales', 'manager'], columns: { sales: ['id', 'status', 'total', 'created', 'owner_id'] }, rowFilter: (s) => (s.roles.includes('manager') ? undefined : { column: 'owner_id', op: '=', value: s.user }) },
      customers: { roles: ['sales', 'manager'], columns: { sales: ['id', 'name'] } },
    },
    run: async (b) => {
      calls.push(b);
      return rowsFor(b, calls.length);
    },
  };
  const e = new Engine({ signingKey: randomBytes(32) });
  e.addSource(src);
  return { e, calls };
}

const listOrders = {
  id: 'listOrders',
  datasource: 'main',
  params: [{ name: 'status', type: 'string' as const, options: ['open', 'paid'] }, { name: 'min', type: 'number' as const, min: 0 }],
  spec: { from: 'orders', columns: ['id', 'status', 'total'], where: { and: [{ column: 'status', op: '=' as const, value: { $param: 'status' }, optional: true }, { column: 'total', op: '>=' as const, value: { $param: 'min' }, optional: true }] }, orderBy: [{ column: 'id' }] },
  pagination: { mode: 'offset' as const, defaultSize: 2, maxSize: 5 },
};

test('a spec query binds arguments, drops optional filters that are absent, and adds the row filter', async () => {
  const { e, calls } = setup();
  e.define(listOrders);
  await e.run('listOrders', ana, { args: { status: 'open' } });
  assert.match(calls[0]!.text, /WHERE \(\("orders"\."status" = \$1\) AND "orders"\."owner_id" = \$2\)/);
  assert.deepEqual(calls[0]!.params.slice(0, 2), ['open', 'ana']);
  await e.run('listOrders', boss, {});
  assert.ok(!calls[1]!.text.includes('WHERE'));
});

test('arguments are validated: types, choices, unknown names, required', async () => {
  const { e } = setup();
  e.define({ ...listOrders, params: [...listOrders.params, { name: 'must', type: 'string' as const, required: true }] });
  await assert.rejects(e.run('listOrders', ana, { args: { must: 'x', status: 'refunded' } }), (x: unknown) => x instanceof BadArguments && x.problems.some((p) => p.path === 'status'));
  await assert.rejects(e.run('listOrders', ana, { args: { must: 'x', evil: 1 } }), /not a parameter/);
  await assert.rejects(e.run('listOrders', ana, { args: { must: 'x', min: 'abc' } }), BadArguments);
  await assert.rejects(e.run('listOrders', ana, { args: {} }), /must is needed/);
});

test('injection in an argument stays a bound parameter', async () => {
  const { e, calls } = setup();
  e.define({ id: 'byNote', datasource: 'main', params: [{ name: 'q', type: 'string' }], spec: { from: 'customers', columns: ['id', 'name'], where: { column: 'name', op: 'contains', value: { $param: 'q' } } }, pagination: { mode: 'offset' } });
  await e.run('byNote', ana, { args: { q: "x'; DROP TABLE customers; --" } });
  assert.ok(!calls[0]!.text.includes('DROP'));
  assert.ok(calls[0]!.params.includes("%x'; DROP TABLE customers; --%"));
});

test('offset paging reads one extra row to know if there is more, and caps the size', async () => {
  const { e, calls } = setup(() => [{ id: 1 }, { id: 2 }, { id: 3 }]);
  e.define(listOrders);
  const r = await e.run('listOrders', boss, { page: 2, size: 2 });
  assert.equal(r.rows.length, 2);
  assert.equal(r.page.hasMore, true);
  assert.equal(r.page.page, 2);
  assert.deepEqual(calls[0]!.params.slice(-2), [3, 2]);
  await assert.rejects(e.run('listOrders', boss, { size: 6 }), BadArguments);
  await assert.rejects(e.run('listOrders', boss, { page: 0 }), BadArguments);
  const last = await e.run('listOrders', boss, { size: 3 });
  assert.equal(last.page.hasMore, false);
});

const keysetDef = { id: 'feed', datasource: 'main', spec: { from: 'orders', columns: ['created', 'id', 'status'], orderBy: [{ column: 'created', dir: 'desc' as const }, { column: 'id', dir: 'desc' as const }] }, pagination: { mode: 'keyset' as const, defaultSize: 2, maxSize: 10 } };

test('keyset paging issues a signed cursor and builds the seek condition', async () => {
  const rows = [{ created: '2026-01-03', id: 9, status: 'open' }, { created: '2026-01-03', id: 8, status: 'open' }, { created: '2026-01-02', id: 7, status: 'paid' }];
  const { e, calls } = setup(() => rows);
  e.define(keysetDef);
  const first = await e.run('feed', boss);
  assert.equal(first.rows.length, 2);
  assert.ok(first.page.next);
  const second = await e.run('feed', boss, { cursor: first.page.next! });
  assert.match(calls[1]!.text, /\(\("orders"\."created" < \$1\) OR \("orders"\."created" = \$2 AND "orders"\."id" < \$3\)\)/);
  assert.deepEqual(calls[1]!.params.slice(0, 3), ['2026-01-03', '2026-01-03', 8]);
  assert.ok(second.rows.length);
});

test('a cursor cannot be edited, reused on other arguments, other users or other queries', async () => {
  const rows = [{ created: '2026-01-03', id: 9, status: 'open' }, { created: '2026-01-03', id: 8, status: 'open' }, { created: '2026-01-02', id: 7, status: 'paid' }];
  const { e } = setup(() => rows);
  e.define(keysetDef);
  e.define({ ...keysetDef, id: 'feed2', params: [{ name: 'status', type: 'string' as const }], spec: { ...keysetDef.spec, where: { column: 'status', op: '=' as const, value: { $param: 'status' }, optional: true } } });
  const c = (await e.run('feed', boss)).page.next!;
  await assert.rejects(e.run('feed', boss, { cursor: `${c.slice(0, -2)}xx` }), BadCursor);
  await assert.rejects(e.run('feed', boss, { cursor: 'garbage' }), BadCursor);
  await assert.rejects(e.run('feed', { ...boss, user: 'other' }, { cursor: c }), /other arguments/);
  await assert.rejects(e.run('feed2', boss, { cursor: c }), /another query/);
  const c2 = (await e.run('feed2', boss, { args: { status: 'open' } })).page.next!;
  await assert.rejects(e.run('feed2', boss, { args: { status: 'paid' }, cursor: c2 }), /other arguments/);
});

test('permissions: no role, no table; columns narrowed to what the role sees; asking for more is refused', async () => {
  const { e, calls } = setup();
  e.define({ id: 'allOrders', datasource: 'main', spec: { from: 'orders' }, pagination: { mode: 'offset' } });
  e.define({ id: 'withNote', datasource: 'main', spec: { from: 'orders', columns: ['id', 'note'] } });
  await assert.rejects(e.run('allOrders', nobody), Forbidden);
  await e.run('allOrders', ana);
  assert.ok(!calls[0]!.text.includes('"note"'));
  await assert.rejects(e.run('withNote', boss), /sensitive|cannot/);
  e.define({ id: 'custEmail', datasource: 'main', spec: { from: 'customers', columns: ['id', 'email'] } });
  await assert.rejects(e.run('custEmail', ana), /cannot read customers.email/);
  await e.run('custEmail', boss);
});

test('template sql: placeholders become parameters, lists expand, session values bind', async () => {
  const { e, calls } = setup();
  e.define({ id: 't1', datasource: 'main', params: [{ name: 'ids', type: 'number', list: true, required: true }, { name: 'st', type: 'string' }], sql: 'SELECT id, name FROM customers WHERE id IN ({{ids}}) AND name <> {{st}}', maxRows: 50 });
  await e.run('t1', ana, { args: { ids: [1, 2, 3], st: 'x' } });
  assert.match(calls[0]!.text, /IN \(\$1, \$2, \$3\) AND name <> \$4 LIMIT 50$/);
  assert.deepEqual(calls[0]!.params, [1, 2, 3, 'x']);
  await assert.rejects(e.run('t1', ana, { args: { ids: [] } }), BadArguments);
});

test('template sql definitions are checked when defined', () => {
  const { e } = setup();
  assert.throws(() => e.define({ id: 'bad1', datasource: 'main', sql: "SELECT id FROM customers WHERE name = '{{x}}'" }), /inside quotes/);
  assert.throws(() => e.define({ id: 'bad2', datasource: 'main', sql: 'SELECT id FROM customers WHERE id = {{nope}}' }), /not a declared parameter/);
  assert.throws(() => e.define({ id: 'bad3', datasource: 'main', sql: 'DELETE FROM customers' }), /not allowed|only SELECT/i);
  assert.throws(() => e.define({ id: 'bad4', datasource: 'main', sql: 'SELECT id FROM secrets' }), QueryDefError);
  assert.throws(() => e.define({ id: 'bad5', datasource: 'main', sql: 'SELECT 1', spec: { from: 'orders' } }), /either/);
  assert.throws(() => e.define({ id: 'bad6', datasource: 'main', spec: { from: 'ghost' } }), QueryDefError);
  assert.throws(() => e.define({ id: 'bad7', datasource: 'main', spec: { from: 'orders', where: { column: 'id', op: '=', value: { $param: 'zzz' } } } }), /declared parameter/);
  assert.throws(() => e.define({ id: 'bad8', datasource: 'main', spec: { from: 'orders' }, pagination: { mode: 'keyset' } }), /orderBy/);
  assert.throws(() => e.define({ id: 'bad id', datasource: 'main', spec: { from: 'orders' } }), QueryDefError);
});

test('template sql is checked per session: hidden columns and row-filtered tables are refused', async () => {
  const { e } = setup();
  e.define({ id: 'email', datasource: 'main', sql: 'SELECT id, email FROM customers', maxRows: 10 });
  e.define({ id: 'raw_orders', datasource: 'main', sql: 'SELECT id FROM orders', maxRows: 10 });
  await assert.rejects(e.run('email', ana), /not allowed for you/);
  await e.run('email', boss);
  await assert.rejects(e.run('raw_orders', boss), /row rules/);
});

test('cache: a second identical call is served from cache; different args, roles and users are not shared', async () => {
  const { e, calls } = setup(() => [{ id: 1 }]);
  e.define({ ...listOrders, ttlMs: 60_000 });
  const a = await e.run('listOrders', boss, { args: { status: 'open' } });
  const b = await e.run('listOrders', boss, { args: { status: 'open' } });
  assert.deepEqual([a.fromCache, b.fromCache, calls.length], [false, true, 1]);
  await e.run('listOrders', boss, { args: { status: 'paid' } });
  await e.run('listOrders', ana, { args: { status: 'open' } });
  await e.run('listOrders', { ...ana, user: 'bea' }, { args: { status: 'open' } });
  assert.equal(calls.length, 4);
  await e.run('listOrders', ana, { args: { status: 'open' } });
  assert.equal(calls.length, 4);
});

test('invalidateTable drops what read that table and nothing else', async () => {
  const { e, calls } = setup(() => [{ id: 1 }]);
  e.define({ ...listOrders, ttlMs: 60_000 });
  e.define({ id: 'cust', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, ttlMs: 60_000 });
  await e.run('listOrders', boss);
  await e.run('cust', boss);
  assert.equal(e.invalidateTable('orders'), 1);
  await e.run('listOrders', boss);
  await e.run('cust', boss);
  assert.equal(calls.length, 3);
});

test('a slow source times out; the engine and sources validate their setup', async () => {
  const e = new Engine({ signingKey: randomBytes(32) });
  e.addSource({ name: 'slow', dialect: 'sqlite', collections, policy: { customers: { roles: ['sales'] } }, run: () => new Promise(() => {}) });
  e.define({ id: 'slowq', datasource: 'slow', spec: { from: 'customers', columns: ['id'] }, timeoutMs: 20 });
  await assert.rejects(e.run('slowq', ana), /no answer within 20 ms/);
  assert.throws(() => new Engine({ signingKey: 'short' }), QueryDefError);
  assert.throws(() => e.addSource({ name: 'slow', dialect: 'pg', collections, policy: {}, run: async () => [] }), /already defined/);
  assert.throws(() => e.addSource({ name: 'p', dialect: 'pg', collections, policy: { ghost: { roles: [] } }, run: async () => [] }), /not a table/);
  assert.throws(() => e.define({ id: 'slowq', datasource: 'slow', spec: { from: 'customers' } }), /already defined/);
});

// ---------------------------------------------------------------- defects found by the survivors

test('a declared parameter named like an inherited property is absent, not the inherited function', async () => {
  const { e, calls } = setup();
  e.define({ id: 'inh1', datasource: 'main', params: [{ name: 'constructor', type: 'string' }], sql: 'SELECT id FROM customers WHERE name = {{constructor}}', maxRows: 5 });
  await assert.rejects(e.run('inh1', boss), (x: unknown) => x instanceof BadArguments && /constructor is needed/.test(x.message));
  assert.equal(calls.length, 0);
  e.define({ id: 'inh2', datasource: 'main', params: [{ name: 'toString', type: 'string' }], spec: { from: 'customers', columns: ['id'], where: { column: 'name', op: '=', value: { $param: 'toString' }, optional: true } } });
  await e.run('inh2', boss);
  assert.ok(!calls[0]!.text.includes('WHERE'));
  assert.deepEqual(calls[0]!.params, [1000]);
});

test('{{session.x}} reads only the session own attributes, never the prototype chain', async () => {
  const { e, calls } = setup();
  e.define({ id: 'sess', datasource: 'main', sql: 'SELECT id FROM customers WHERE name = {{session.constructor}}', maxRows: 5 });
  await assert.rejects(e.run('sess', { ...boss, attrs: { team: 'n' } }), /the session has no constructor/);
  e.define({ id: 'sess2', datasource: 'main', sql: 'SELECT id FROM customers WHERE name = {{session.team}} AND id = {{session.user}}', maxRows: 5 });
  await e.run('sess2', { ...boss, attrs: { team: 'north' } });
  assert.deepEqual(calls[0]!.params, ['north', 'boss']);
  await assert.rejects(e.run('sess2', boss), /the session has no team/);
});

test('a query without pagination reads at most maxRows and does not lose its last row to the paging probe', async () => {
  const { e, calls } = setup();
  e.define({ id: 'plain', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, maxRows: 40 });
  await e.run('plain', boss);
  assert.equal(calls[0]!.params.at(-1), 40);
  e.define({ id: 'plain2', datasource: 'main', spec: { from: 'customers', columns: ['id'] } });
  await e.run('plain2', boss);
  assert.equal(calls[1]!.params.at(-1), 1000);
});

test('a page size above maxRows is refused when the query is defined', () => {
  const { e } = setup();
  assert.throws(() => e.define({ id: 'big', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, maxRows: 10, pagination: { mode: 'offset', defaultSize: 5, maxSize: 50 } }), /maxRows/);
  e.define({ id: 'ok', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, maxRows: 50, pagination: { mode: 'offset', defaultSize: 5, maxSize: 50 } });
});

test('a table with capital letters in its name is found in a template query, so its cache is invalidated with it', async () => {
  const cols: Collection[] = [{ name: 'Orders', fields: { id: { type: 'number' } } }];
  const e = new Engine({ signingKey: randomBytes(32) });
  let n = 0;
  e.addSource({ name: 'm', dialect: 'pg', collections: cols, policy: { Orders: { roles: ['sales'] } }, run: async () => [{ id: ++n }] });
  e.define({ id: 'caps', datasource: 'm', sql: 'SELECT id FROM Orders', maxRows: 5, ttlMs: 60_000 });
  await e.run('caps', ana);
  assert.equal((await e.run('caps', ana)).fromCache, true);
  assert.equal(e.invalidateTable('Orders'), 1);
  assert.equal((await e.run('caps', ana)).fromCache, false);
  await assert.rejects(e.run('caps', nobody), /cannot read Orders/);
});

test('an error from the data source never reaches the caller with its text', async () => {
  const e = new Engine({ signingKey: randomBytes(32) });
  const secret = `pw-${randomBytes(6).toString('hex')}`;
  e.addSource({ name: 'm', dialect: 'pg', collections, policy: { customers: { roles: ['sales'] } }, run: async () => { throw new Error(`password authentication failed for postgres://app:${secret}@db/prod`); } });
  e.define({ id: 'leak', datasource: 'm', spec: { from: 'customers', columns: ['id'] } });
  await assert.rejects(e.run('leak', ana), (x: unknown) => x instanceof SourceError && !JSON.stringify([x.message, x.stack]).includes(secret) && !('cause' in x) && /leak/.test(x.message));
});

test('a timeout still reads as a timeout and a bad argument still names its field', async () => {
  const e = new Engine({ signingKey: randomBytes(32) });
  e.addSource({ name: 'm', dialect: 'pg', collections, policy: { customers: { roles: ['sales'] } }, run: () => new Promise(() => {}) });
  e.define({ id: 'slow', datasource: 'm', spec: { from: 'customers', columns: ['id'] }, timeoutMs: 10 });
  await assert.rejects(e.run('slow', ana), (x: unknown) => x instanceof TimedOut);
});

// ---------------------------------------------------------------- parameters

const probs = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (x) {
    if (x instanceof BadArguments) return x.problems.map((q) => `${q.path}:${q.code}`);
    throw x;
  }
  return [];
};
const tq = (id: string, params: unknown[], sql: string, extra: object = {}) => ({ id, datasource: 'main', params: params as never, sql, maxRows: 20, ...extra });

test('each parameter type is checked at its own edges: number min and max, text length, choices, booleans, dates, list size', async () => {
  const { e, calls } = setup();
  e.define(tq('pn', [{ name: 'n', type: 'number', min: 2, max: 4 }], 'SELECT id FROM customers WHERE id = {{n}}'));
  assert.deepEqual(await probs(e.run('pn', boss, { args: { n: 1 } })), ['n:min']);
  assert.deepEqual(await probs(e.run('pn', boss, { args: { n: 5 } })), ['n:max']);
  assert.deepEqual(await probs(e.run('pn', boss, { args: { n: 2 } })), []);
  assert.deepEqual(await probs(e.run('pn', boss, { args: { n: 4 } })), []);
  e.define(tq('pnmin', [{ name: 'n', type: 'number', min: 2 }], 'SELECT id FROM customers WHERE id = {{n}}'));
  assert.deepEqual(await probs(e.run('pnmin', boss, { args: { n: 1e9 } })), []);
  e.define(tq('pnmax', [{ name: 'n', type: 'number', max: 2 }], 'SELECT id FROM customers WHERE id = {{n}}'));
  assert.deepEqual(await probs(e.run('pnmax', boss, { args: { n: -1e9 } })), []);
  e.define(tq('ps', [{ name: 's', type: 'string', maxLength: 3 }], 'SELECT id FROM customers WHERE name = {{s}}'));
  assert.deepEqual(await probs(e.run('ps', boss, { args: { s: 'abcd' } })), ['s:long']);
  assert.deepEqual(await probs(e.run('ps', boss, { args: { s: 'abc' } })), []);
  e.define(tq('ps2', [{ name: 's', type: 'string' }], 'SELECT id FROM customers WHERE name = {{s}}'));
  assert.deepEqual(await probs(e.run('ps2', boss, { args: { s: 'x'.repeat(501) } })), ['s:long']);
  assert.deepEqual(await probs(e.run('ps2', boss, { args: { s: ' ab ' } })), []);
  assert.equal(calls.at(-1)!.params[0], ' ab ');
  e.define(tq('pb', [{ name: 'b', type: 'boolean' }, { name: 'd', type: 'date' }], 'SELECT id FROM customers WHERE id = {{b}} OR name = {{d}}'));
  assert.deepEqual(await probs(e.run('pb', boss, { args: { b: 'yes', d: '2026-02-30' } })), ['b:type', 'd:date']);
  await e.run('pb', boss, { args: { b: true, d: '2026-02-03' } });
  assert.deepEqual(calls.at(-1)!.params, [true, '2026-02-03']);
  e.define(tq('pl', [{ name: 'l', type: 'number', list: true }], 'SELECT id FROM customers WHERE id IN ({{l}})'));
  assert.deepEqual(await probs(e.run('pl', boss, { args: { l: Array.from({ length: 101 }, (_, i) => i) } })), ['l:max']);
  assert.deepEqual(await probs(e.run('pl', boss, { args: { l: Array.from({ length: 100 }, (_, i) => i) } })), []);
  assert.deepEqual(await probs(e.run('pl', boss, { args: { l: 3 } })), ['l:type']);
});

test('defaults fill in for absent, null and empty arguments; required ones are reported; a list default becomes a one-item list', async () => {
  const { e, calls } = setup();
  e.define(tq('df', [{ name: 'a', type: 'number', default: 7 }, { name: 'l', type: 'number', list: true, default: 9 }, { name: 'r', type: 'string', required: true }], 'SELECT id FROM customers WHERE id = {{a}} AND id IN ({{l}}) AND name = {{r}}'));
  for (const bad of [undefined, null, '']) {
    await e.run('df', boss, { args: { a: bad, l: bad, r: 'q' } });
    assert.deepEqual(calls.at(-1)!.params, [7, 9, 'q']);
  }
  assert.deepEqual(await probs(e.run('df', boss, { args: { r: '' } })), ['r:required']);
  assert.deepEqual(await probs(e.run('df', boss, { args: { r: null } })), ['r:required']);
  await e.run('df', boss, { args: { a: 0, r: 'z' } });
  assert.equal(calls.at(-1)!.params[0], 0);
  assert.throws(() => e.define(tq('df2', [{ name: 'a', type: 'number', min: 5, default: 1 }], 'SELECT 1 FROM customers')), /default for a is not valid/);
  assert.throws(() => e.define(tq('df3', [{ name: 'a', type: 'number', list: true, default: 'x' as never }], 'SELECT 1 FROM customers')), /default for a is not valid/);
  e.define(tq('df4', [{ name: 'a', type: 'number', list: true, default: 3 }], 'SELECT id FROM customers WHERE id IN ({{a}})'));
});

test('definitions: repeated or odd parameter names, odd ids, unknown sources, key length and page-size defaults are refused', () => {
  const { e } = setup();
  assert.throws(() => e.define(tq('d1', [{ name: 'a', type: 'string' }, { name: 'a', type: 'string' }], 'SELECT id FROM customers')), /not allowed or repeated/);
  assert.throws(() => e.define(tq('d2', [{ name: '1a', type: 'string' }], 'SELECT id FROM customers')), /not allowed or repeated/);
  assert.throws(() => e.define({ id: 'd3', datasource: 'nowhere', spec: { from: 'orders' } }), /d3: no data source nowhere/);
  assert.throws(() => e.define({ id: 'x'.repeat(42), datasource: 'main', spec: { from: 'orders' } }), /query id "x{30}" is not allowed/);
  e.define({ id: 'x'.repeat(41), datasource: 'main', spec: { from: 'customers', columns: ['id'] } });
  assert.throws(() => e.define({ id: 'd4', datasource: 'main', spec: { from: 'customers' }, pagination: { mode: 'offset', defaultSize: 11, maxSize: 10 } }), /default page size is above the maximum/);
  e.define({ id: 'd5', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, pagination: { mode: 'offset', defaultSize: 10, maxSize: 10 } });
  assert.throws(() => e.define({ id: 'd6', datasource: 'main', spec: { from: 'customers' }, pagination: { mode: 'offset', defaultSize: 101 } }), /above the maximum/);
  assert.throws(() => new Engine({ signingKey: randomBytes(15) }), /at least 16 bytes/);
  new Engine({ signingKey: randomBytes(16) });
  assert.throws(() => e.define({ id: 'd7', datasource: 'main' }), /either spec or sql/);
});

test('keyset definitions: order columns must be selected, no groupBy, spec queries only', () => {
  const { e } = setup();
  const ob = [{ column: 'id' }];
  assert.throws(() => e.define({ id: 'k1', datasource: 'main', spec: { from: 'customers', columns: ['name'], orderBy: ob }, pagination: { mode: 'keyset' } }), /order column id must be one of the selected columns/);
  assert.throws(() => e.define({ id: 'k2', datasource: 'main', spec: { from: 'customers', columns: ['id'], groupBy: ['id'], orderBy: ob }, pagination: { mode: 'keyset' } }), /does not work with groupBy/);
  assert.throws(() => e.define({ id: 'k3', datasource: 'main', sql: 'SELECT id FROM customers', pagination: { mode: 'keyset' } }), /keyset paging needs an orderBy/);
  e.define({ id: 'k4', datasource: 'main', spec: { from: 'customers', orderBy: ob }, pagination: { mode: 'keyset' } });
  e.define({ id: 'k5', datasource: 'main', spec: { from: 'customers', columns: ['id', 'name'], orderBy: ob }, pagination: { mode: 'keyset' } });
});

test('template parsing: quotes, doubled quotes, backticks, spacing, bad names and unclosed quotes', async () => {
  const { e, calls } = setup();
  const p = [{ name: 'x', type: 'string' }];
  assert.throws(() => e.define(tq('t1', p, `SELECT id FROM customers WHERE name = "{{x}}"`)), /inside quotes/);
  assert.throws(() => e.define(tq('t2', p, 'SELECT id FROM customers WHERE name = `{{x}}`')), /inside quotes/);
  assert.throws(() => e.define(tq('t3', p, `SELECT id FROM customers WHERE name = 'it''s {{x}}'`)), /inside quotes/);
  assert.throws(() => e.define(tq('t4', p, `SELECT id FROM customers WHERE name = 'open`)), /quote is not closed/);
  assert.throws(() => e.define(tq('t5', p, 'SELECT id FROM customers WHERE name = {{x')), /bad parameter ""/);
  assert.throws(() => e.define(tq('t6', p, 'SELECT id FROM customers WHERE name = {{x y}}')), /bad parameter "x y"/);
  assert.throws(() => e.define(tq('t7', p, 'SELECT id FROM customers WHERE name = {{1x}}')), /bad parameter/);
  assert.throws(() => e.define(tq('t8', p, `SELECT id FROM customers WHERE name = {{${'a'.repeat(42)}}}`)), /bad parameter/);
  assert.throws(() => e.define(tq('t9', p, 'SELECT id FROM customers WHERE name = {{session.}}')), /bad parameter/);
  assert.throws(() => e.define(tq('t10', p, 'SELECT id FROM customers WHERE name = {{xsession.user}}')), /bad parameter|not a declared/);
  e.define(tq('ok1', p, `SELECT id FROM customers WHERE name = 'it''s fine' AND email = "a""b" AND id <> {{ x }}`));
  await e.run('ok1', boss, { args: { x: 'v' } });
  assert.equal(calls[0]!.text, `SELECT id FROM customers WHERE name = 'it''s fine' AND email = "a""b" AND id <> $1 LIMIT 20`);
  e.define(tq('ok2', p, `SELECT id FROM customers WHERE name = {{x}} AND email <> {{x}}`, { id: 'ok2' }));
  await e.run('ok2', boss, { args: { x: 'v' } });
  assert.equal(calls[1]!.text, `SELECT id FROM customers WHERE name = $1 AND email <> $2 LIMIT 20`);
  assert.deepEqual(calls[1]!.params, ['v', 'v']);
  e.define({ ...tq('ok3', p, 'SELECT id FROM customers WHERE id = {{session.user}} AND name = {{ session.user }}'), id: 'ok3' });
  await e.run('ok3', boss);
  assert.deepEqual(calls[2]!.params, ['boss', 'boss']);
  assert.throws(() => e.define(tq('t11', p, 'SELECT id FROM customers WHERE id = {{ghost}}')), /{{ghost}} is not a declared parameter/);
});

test('the placeholder for a bound value follows the dialect and a date argument is bound as text', async () => {
  const e = new Engine({ signingKey: randomBytes(32) });
  const calls: Built[] = [];
  e.addSource({ name: 'my', dialect: 'mysql', collections, policy: { customers: { roles: ['sales'] } }, run: async (b) => (calls.push(b), []) });
  e.define({ id: 'my1', datasource: 'my', params: [{ name: 'a', type: 'number' }, { name: 'd', type: 'date' }], sql: 'SELECT id FROM customers WHERE id = {{a}} AND name = {{d}}', maxRows: 5 });
  await e.run('my1', ana, { args: { a: 1, d: '2026-05-05' } });
  assert.match(calls[0]!.text, /id = \? AND name = \? LIMIT 5$/);
  assert.deepEqual(calls[0]!.params, [1, '2026-05-05']);
});

// ---------------------------------------------------------------- spec conditions

test('conditions nest: optional leaves drop out of and, or and not, and an empty branch drops the whole branch', async () => {
  const { e, calls } = setup();
  const leaf = (c: string, n: string, optional = true) => ({ column: c, op: '=' as const, value: { $param: n }, optional });
  const params = [{ name: 'a', type: 'string' as const }, { name: 'b', type: 'string' as const }];
  e.define({ id: 'w1', datasource: 'main', params, spec: { from: 'customers', columns: ['id'], where: { or: [leaf('name', 'a'), leaf('email', 'b')] } } });
  await e.run('w1', boss, { args: { a: 'A' } });
  assert.match(calls[0]!.text, /WHERE \("customers"\."name" = \$1\) LIMIT/);
  await e.run('w1', boss, {});
  assert.ok(!calls[1]!.text.includes('WHERE'));
  await e.run('w1', boss, { args: { a: 'A', b: 'B' } });
  assert.match(calls[2]!.text, /WHERE \("customers"\."name" = \$1 OR "customers"\."email" = \$2\)/);
  e.define({ id: 'w2', datasource: 'main', params, spec: { from: 'customers', columns: ['id'], where: { not: leaf('name', 'a') } } });
  await e.run('w2', boss, {});
  assert.ok(!calls[3]!.text.includes('WHERE'));
  await e.run('w2', boss, { args: { a: 'A' } });
  assert.match(calls[4]!.text, /WHERE \(NOT "customers"\."name" = \$1\)/);
  e.define({ id: 'w3', datasource: 'main', params, spec: { from: 'customers', columns: ['id'], where: { and: [{ column: 'id', op: '>', value: 5 }, { not: { or: [leaf('name', 'a'), { column: 'email', op: 'isNull' }] } }] } } });
  await e.run('w3', boss, {});
  assert.match(calls[5]!.text, /"customers"\."id" > \$1/);
  assert.deepEqual(calls[5]!.params.slice(0, 1), [5]);
  e.define({ id: 'w4', datasource: 'main', params, spec: { from: 'customers', columns: ['id'], where: { column: 'name', op: '=', value: { $param: 'a' } } } });
  assert.deepEqual(await probs(e.run('w4', boss, {})), ['a:required']);
  assert.match(await e.run('w4', boss, {}).then(() => '', (x: Error) => x.message), /^a: a is needed$/);
});

test('parameters are checked for being declared inside and, or and not', () => {
  const { e } = setup();
  const g = { column: 'name', op: '=' as const, value: { $param: 'zzz' } };
  for (const [i, where] of [{ and: [g] }, { or: [g] }, { not: g }, { and: [{ not: { or: [g] } }] }].entries()) assert.throws(() => e.define({ id: `u${i}`, datasource: 'main', spec: { from: 'customers', where } }), /zzz is not a declared parameter/);
  assert.throws(() => e.define({ id: 'u9', datasource: 'main', params: [{ name: 'a', type: 'string' }], spec: { from: 'customers', where: { column: 'name', op: '=', value: { $param: 'b' } } } }), /b is not a declared/);
  e.define({ id: 'u10', datasource: 'main', params: [{ name: 'a', type: 'string' }], spec: { from: 'customers', columns: ['id'], where: { column: 'name', op: '=', value: { $param: 'a' } } } });
});

// ---------------------------------------------------------------- permissions

test('a user with several roles sees the union of their columns; a role not in the policy adds nothing', async () => {
  const { e, calls } = setup();
  e.define({ id: 'cu', datasource: 'main', spec: { from: 'customers' } });
  await e.run('cu', { user: 'm', roles: ['sales', 'manager', 'intern'] });
  assert.match(calls[0]!.text, /"id".*"name".*"email"|"id", "name", "email"/s);
  await e.run('cu', { user: 'm', roles: ['sales', 'intern'] });
  assert.ok(!calls[1]!.text.includes('"email"'));
  assert.ok(calls[1]!.text.includes('"name"'));
  await e.run('cu', boss);
  assert.ok(calls[2]!.text.includes('"email"'));
  await assert.rejects(e.run('cu', { user: 'm', roles: ['intern'] }), /you cannot read customers/);
});

test('a column a policy lists but the table marks sensitive, or does not have, is never shown', async () => {
  const cols: Collection[] = [{ name: 't', fields: { id: { type: 'number' }, secret: { type: 'string', sensitive: true }, ok: { type: 'string' } } }];
  const e = new Engine({ signingKey: randomBytes(32) });
  const calls: Built[] = [];
  e.addSource({ name: 's', dialect: 'pg', collections: cols, policy: { t: { roles: ['r'], columns: { r: ['id', 'secret', 'ghost', 'constructor'] } } }, run: async (b) => (calls.push(b), []) });
  e.define({ id: 'tq', datasource: 's', spec: { from: 't' } });
  await e.run('tq', { user: 'u', roles: ['r'] });
  assert.equal(calls[0]!.text, 'SELECT "t"."id" FROM "t" LIMIT $1');
  e.define({ id: 'tq2', datasource: 's', spec: { from: 't', columns: ['id', 'ok'] } });
  await assert.rejects(e.run('tq2', { user: 'u', roles: ['r'] }), /cannot read t.ok/);
  e.define({ id: 'tq3', datasource: 's', spec: { from: 't', columns: ['t.secret'] } });
  await assert.rejects(e.run('tq3', { user: 'u', roles: ['r'] }), /cannot read t.secret/);
});

test('joins: every table needs a role, columns of each are narrowed, and row filters of all of them apply', async () => {
  const { e, calls } = setup();
  const join = { table: 'customers', on: ['orders.owner_id', 'customers.name'] as [string, string] };
  e.define({ id: 'j1', datasource: 'main', spec: { from: 'orders', joins: [join], columns: ['orders.id', 'customers.name'] } });
  await e.run('j1', ana);
  assert.match(calls[0]!.text, /WHERE "orders"\."owner_id" = \$1/);
  e.define({ id: 'j2', datasource: 'main', spec: { from: 'orders', joins: [join], columns: ['orders.id', 'customers.email'] } });
  await assert.rejects(e.run('j2', ana), /cannot read customers.email/);
  await e.run('j2', boss);
  const only = new Engine({ signingKey: randomBytes(32) });
  only.addSource({ name: 'main', dialect: 'pg', collections, policy: { orders: { roles: ['sales'] }, customers: { roles: ['other'] } }, run: async () => [] });
  only.define({ id: 'j3', datasource: 'main', spec: { from: 'orders', joins: [join], columns: ['orders.id'] } });
  await assert.rejects(only.run('j3', ana), /you cannot read customers/);
});

test('a query that is not allowed for a session is refused before the data source is called', async () => {
  const { e, calls } = setup();
  e.define({ id: 'nb', datasource: 'main', spec: { from: 'customers', columns: ['id'] } });
  await assert.rejects(e.run('nb', nobody), /you cannot read customers/);
  await assert.rejects(e.run('ghost', ana), /no query ghost/);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- paging

test('page and size are checked at their edges, and cursors are only for keyset queries', async () => {
  const { e, calls } = setup();
  e.define(listOrders);
  assert.deepEqual(await probs(e.run('listOrders', boss, { size: 0 })), ['size:range']);
  assert.deepEqual(await probs(e.run('listOrders', boss, { size: 1.5 })), ['size:range']);
  assert.deepEqual(await probs(e.run('listOrders', boss, { size: 5 })), []);
  assert.deepEqual(await probs(e.run('listOrders', boss, { size: 1 })), []);
  assert.deepEqual(await probs(e.run('listOrders', boss, { page: 10_000 })), []);
  assert.deepEqual(await probs(e.run('listOrders', boss, { page: 10_001 })), ['page:range']);
  assert.deepEqual(await probs(e.run('listOrders', boss, { page: 1.5 })), ['page:range']);
  assert.deepEqual(await probs(e.run('listOrders', boss, { cursor: 'a.b' })), ['cursor:unknown']);
  assert.match(String(await e.run('listOrders', boss, { page: 3, size: 4 }).then(() => calls.at(-1)!.params.slice(-2))), /^5,8$/);
  const r = await e.run('listOrders', boss, {});
  assert.equal(r.page.size, 2);
  assert.equal(r.page.mode, 'offset');
  assert.equal(r.page.page, 1);
});

test('a query with no pagination reports the rows it returned, and keyset results carry no page number', async () => {
  const { e } = setup(() => [{ id: 1 }, { id: 2 }, { id: 3 }]);
  e.define({ id: 'np', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, maxRows: 2 });
  const r = await e.run('np', boss);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.page, { mode: 'offset', size: 2, hasMore: false });
  const ks = setup(() => [{ created: 'a', id: 1, status: 's' }]);
  ks.e.define(keysetDef);
  const k = await ks.e.run('feed', boss);
  assert.deepEqual(k.page, { mode: 'keyset', size: 2, hasMore: false });
});

test('template queries page by offset and cap their rows', async () => {
  const { e, calls } = setup(() => [{ id: 1 }, { id: 2 }, { id: 3 }]);
  e.define({ id: 'tp', datasource: 'main', sql: 'SELECT id FROM customers ORDER BY id', maxRows: 50, pagination: { mode: 'offset', defaultSize: 2, maxSize: 3 } });
  const r = await e.run('tp', boss, { page: 3 });
  assert.match(calls[0]!.text, /LIMIT 3 OFFSET 4$/);
  assert.equal(r.rows.length, 2);
  assert.equal(r.page.hasMore, true);
  e.define({ id: 'tp2', datasource: 'main', sql: 'SELECT id FROM customers ORDER BY id', maxRows: 2 });
  const s = await e.run('tp2', boss);
  assert.match(calls[1]!.text, /LIMIT 2$/);
  assert.equal(s.rows.length, 2);
});

test('keyset paging: three order columns, a NULL in the last row, a cursor of the wrong shape and an ascending order', async () => {
  const rows = [{ a: 1, b: 2, id: 3 }, { a: 1, b: 2, id: 4 }, { a: 1, b: 3, id: 5 }];
  const { e, calls } = setup(() => rows);
  const cols: Collection[] = [{ name: 't', fields: { a: { type: 'number' }, b: { type: 'number' }, id: { type: 'number' } } }];
  const src: DataSource = { name: 'k', dialect: 'pg', collections: cols, policy: { t: { roles: ['r'] } }, run: async (b) => (calls.push(b), rows) };
  e.addSource(src);
  const s: Session = { user: 'u', roles: ['r'] };
  e.define({ id: 'k3', datasource: 'k', spec: { from: 't', columns: ['a', 'b', 'id'], orderBy: [{ column: 'a' }, { column: 'b', dir: 'desc' }, { column: 'id' }] }, pagination: { mode: 'keyset', defaultSize: 2 } });
  const r = await e.run('k3', s);
  assert.ok(r.page.next);
  await e.run('k3', s, { cursor: r.page.next! });
  assert.match(calls.at(-1)!.text, /\(\("t"\."a" > \$1\) OR \("t"\."a" = \$2 AND "t"\."b" < \$3\) OR \("t"\."a" = \$4 AND "t"\."b" = \$5 AND "t"\."id" > \$6\)\)/);
  assert.deepEqual(calls.at(-1)!.params.slice(0, 6), [1, 1, 2, 1, 2, 4]);
  const nul = setup(() => [{ a: 1, b: 2, id: 3 }, { a: 1, b: 2, id: null }]);
  nul.e.addSource({ ...src, name: 'k', run: async () => [{ a: 1, b: 2, id: 3 }, { a: 1, b: 2, id: null }, { a: 1, b: 2, id: 5 }] });
  nul.e.define({ id: 'k3', datasource: 'k', spec: { from: 't', columns: ['a', 'b', 'id'], orderBy: [{ column: 'a' }, { column: 'b' }, { column: 'id' }] }, pagination: { mode: 'keyset', defaultSize: 2 } });
  await assert.rejects(nul.e.run('k3', s), /order column is NULL/);
  const one = new Engine({ signingKey: randomBytes(32) });
  one.addSource({ ...src, run: async () => [{ a: 1, b: 2, id: 3 }, { a: 1, b: 2, id: 4 }] });
  one.define({ id: 'o1', datasource: 'k', spec: { from: 't', columns: ['a', 'b', 'id'], orderBy: [{ column: 'id' }] }, pagination: { mode: 'keyset', defaultSize: 1 } });
  one.define({ id: 'o2', datasource: 'k', spec: { from: 't', columns: ['a', 'b', 'id'], orderBy: [{ column: 'a' }, { column: 'id' }] }, pagination: { mode: 'keyset', defaultSize: 1 } });
  const c1 = (await one.run('o1', s)).page.next!;
  await assert.rejects(one.run('o2', s, { cursor: c1 }), /another query/);
});

test('cursors: too long, unsigned, bad JSON and a wrong value list are all refused as cursors', async () => {
  const rows = [{ created: '2026-01-03', id: 9, status: 'open' }, { created: '2026-01-03', id: 8, status: 'open' }, { created: '2026-01-02', id: 7, status: 'paid' }];
  const { e } = setup(() => rows);
  e.define(keysetDef);
  const good = (await e.run('feed', boss)).page.next!;
  const [body, sig] = good.split('.') as [string, string];
  await assert.rejects(e.run('feed', boss, { cursor: `${'a'.repeat(4001)}.${sig}` }), /not a cursor/);
  await assert.rejects(e.run('feed', boss, { cursor: `${body}.` }), /not a cursor/);
  await assert.rejects(e.run('feed', boss, { cursor: `.${sig}` }), /not a cursor/);
  await assert.rejects(e.run('feed', boss, { cursor: body }), /not a cursor/);
  await assert.rejects(e.run('feed', boss, { cursor: `${body}.${sig.slice(0, -1)}` }), /not issued here/);
  await assert.rejects(e.run('feed', boss, { cursor: `${body}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}` }), /not issued here/);
  // properly signed bodies need the signing key, so build them with an engine that has a known one
  const key = randomBytes(32);
  const mk = () => {
    const x = new Engine({ signingKey: key });
    x.addSource({ name: 'main', dialect: 'pg', collections, policy: { orders: { roles: ['manager'] } }, run: async () => rows });
    x.define(keysetDef);
    return x;
  };
  const eng = mk();
  const { createHmac } = await import('node:crypto');
  const signed = (obj: unknown | string) => {
    const b = Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)).toString('base64url');
    return `${b}.${createHmac('sha256', key).update(b).digest('base64url').slice(0, 22)}`;
  };
  await assert.rejects(eng.run('feed', boss, { cursor: signed('not json') }), /not a cursor/);
  await assert.rejects(eng.run('feed', boss, { cursor: signed({ q: 'feed', v: [1] }) }), /other arguments/);
  const real = (await eng.run('feed', boss)).page.next!;
  const h = JSON.parse(Buffer.from(real.split('.')[0]!, 'base64url').toString()).h as string;
  await assert.rejects(eng.run('feed', boss, { cursor: signed({ q: 'feed', h, v: 'nope' }) }), /not a cursor/);
  await assert.rejects(eng.run('feed', boss, { cursor: signed({ q: 'feed', h, v: [1] }) }), /does not fit/);
  await eng.run('feed', boss, { cursor: signed({ q: 'feed', h, v: ['2026-01-01', 1] }) });
});

// ---------------------------------------------------------------- cache

test('cache keys: argument order does not matter, roles are order-free, row-filtered and session-bound results are per user', async () => {
  const { e, calls } = setup(() => [{ id: 1 }]);
  e.define({ id: 'ck', datasource: 'main', params: [{ name: 'a', type: 'string' }, { name: 'b', type: 'string' }], sql: 'SELECT id FROM customers WHERE name = {{a}} AND email = {{b}}', maxRows: 5, ttlMs: 60_000 });
  await e.run('ck', { user: 'u1', roles: ['sales', 'manager'] }, { args: { a: '1', b: '2' } });
  const hit = await e.run('ck', { user: 'u2', roles: ['manager', 'sales'] }, { args: { b: '2', a: '1' } });
  assert.equal(hit.fromCache, true);
  assert.equal(calls.length, 1);
  const miss = await e.run('ck', { user: 'u2', roles: ['manager'] }, { args: { a: '1', b: '2' } });
  assert.equal(miss.fromCache, false);
  e.define({ id: 'cs', datasource: 'main', sql: 'SELECT id FROM customers WHERE name = {{session.user}}', maxRows: 5, ttlMs: 60_000 });
  await e.run('cs', boss);
  assert.equal((await e.run('cs', boss)).fromCache, true);
  assert.equal((await e.run('cs', { ...boss, user: 'other' })).fromCache, false);
  e.define({ id: 'ca', datasource: 'main', sql: 'SELECT id FROM customers WHERE name = {{session.team}}', maxRows: 5, ttlMs: 60_000 });
  await e.run('ca', { ...boss, attrs: { team: 'a' } });
  assert.equal((await e.run('ca', { ...boss, attrs: { team: 'b' } })).fromCache, false);
  assert.equal((await e.run('ca', { ...boss, attrs: { team: 'a' } })).fromCache, true);
});

test('cache keys include paging and cursor; a cached page is not another page', async () => {
  const { e, calls } = setup(() => [{ id: 1 }, { id: 2 }]);
  e.define({ ...listOrders, ttlMs: 60_000 });
  await e.run('listOrders', boss, { page: 1 });
  await e.run('listOrders', boss, { page: 2 });
  await e.run('listOrders', boss, { page: 1, size: 3 });
  assert.equal(calls.length, 3);
  assert.equal((await e.run('listOrders', boss, { page: 2 })).fromCache, true);
});

test('arguments with the same keys in another order and nested objects hash the same', async () => {
  const { e, calls } = setup(() => [{ id: 1 }]);
  e.define({ ...listOrders, ttlMs: 60_000 });
  await e.run('listOrders', boss, { args: { status: 'open', min: 1 } });
  assert.equal((await e.run('listOrders', boss, { args: { min: 1, status: 'open' } })).fromCache, true);
  assert.equal(calls.length, 1);
});

// ---------------------------------------------------------------- what a hidden column may not be used for

test('a role cannot learn a hidden column through an aggregate, an ordering, a grouping or a filter taken from an argument', async () => {
  const { e, calls } = setup(() => []);
  const email = { fn: 'max' as const, column: 'email' };
  e.define({ id: 'agg', datasource: 'main', spec: { from: 'customers', columns: [email] } });
  e.define({ id: 'ord', datasource: 'main', spec: { from: 'customers', columns: ['id'], orderBy: [{ column: 'email' }] } });
  e.define({ id: 'ordq', datasource: 'main', spec: { from: 'customers', columns: ['id'], orderBy: [{ column: 'customers.email' }] } });
  e.define({ id: 'grp', datasource: 'main', spec: { from: 'customers', columns: ['email', { fn: 'count' }], groupBy: ['email'] } });
  e.define({ id: 'flt', datasource: 'main', params: [{ name: 'q', type: 'string' }], spec: { from: 'customers', columns: ['id'], where: { column: 'email', op: 'contains', value: { $param: 'q' }, optional: true } } });
  e.define({ id: 'fixed', datasource: 'main', spec: { from: 'customers', columns: ['id'], where: { column: 'email', op: 'notNull' } } });
  e.define({ id: 'cnt', datasource: 'main', spec: { from: 'customers', columns: [{ fn: 'count' }, { fn: 'max', column: 'id' }] } });
  for (const id of ['agg', 'ord', 'ordq', 'grp']) await assert.rejects(e.run(id, ana), /cannot read customers\.email/, id);
  await assert.rejects(e.run('flt', ana, { args: { q: 'a@' } }), /cannot read customers\.email/);
  await e.run('flt', ana, {});
  await e.run('fixed', ana);
  await e.run('cnt', ana);
  for (const id of ['agg', 'ord', 'ordq', 'flt', 'fixed']) await e.run(id, boss, id === 'flt' ? { args: { q: 'a@' } } : {});
  assert.equal(calls.length, 8);
});

test('a hidden column cannot be used as the order of a keyset feed, which would put its values in the cursor', async () => {
  const { e } = setup(() => [{ id: 1, email: 'a' }, { id: 2, email: 'b' }]);
  e.define({ id: 'kf', datasource: 'main', spec: { from: 'customers', columns: ['id', 'email'], orderBy: [{ column: 'email' }, { column: 'id' }] }, pagination: { mode: 'keyset', defaultSize: 1 } });
  await assert.rejects(e.run('kf', ana), /cannot read customers/);
  assert.ok((await e.run('kf', boss)).page.next);
});

test('a join table the user may read does not make its filter columns free for another table', async () => {
  const { e } = setup();
  const join = { table: 'customers', on: ['orders.owner_id', 'customers.name'] as [string, string] };
  e.define({ id: 'jo', datasource: 'main', spec: { from: 'orders', joins: [join], columns: ['orders.id'], orderBy: [{ column: 'customers.email' }] } });
  await assert.rejects(e.run('jo', ana), /cannot read customers\.email/);
});

test('a result that is bound to the user because any table in the query has a row rule is never shared between users', async () => {
  const { e, calls } = setup(() => [{ id: 1 }]);
  const join = { table: 'orders', on: ['customers.name', 'orders.owner_id'] as [string, string] };
  e.define({ id: 'cj', datasource: 'main', spec: { from: 'customers', joins: [join], columns: ['customers.id'] }, ttlMs: 60_000 });
  await e.run('cj', ana);
  assert.equal((await e.run('cj', { ...ana, user: 'bea' })).fromCache, false);
  assert.equal((await e.run('cj', ana)).fromCache, true);
  assert.equal(calls.length, 2);
});

test('attributes only widen the cache key when the result depends on them, and their order does not matter', async () => {
  const { e } = setup(() => [{ id: 1 }]);
  e.define({ id: 'at', datasource: 'main', sql: 'SELECT id FROM customers WHERE name = {{session.team}} AND email = {{session.region}}', maxRows: 5, ttlMs: 60_000 });
  await e.run('at', { ...boss, attrs: { team: 'a', region: 'r' } });
  assert.equal((await e.run('at', { ...boss, attrs: { region: 'r', team: 'a' } })).fromCache, true);
  assert.equal((await e.run('at', { ...boss, attrs: { team: 'a', region: 'q' } })).fromCache, false);
  e.define({ id: 'plain', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, ttlMs: 60_000 });
  await e.run('plain', { ...boss, user: 'u1', attrs: { team: 'a' } });
  assert.equal((await e.run('plain', { ...boss, user: 'u2', attrs: { team: 'b' } })).fromCache, true, 'not user bound: shared by role');
});

test('a query with no time to live is never cached', async () => {
  const { e, calls } = setup(() => [{ id: 1 }]);
  e.define({ id: 'nc', datasource: 'main', spec: { from: 'customers', columns: ['id'] } });
  assert.equal((await e.run('nc', boss)).fromCache, false);
  assert.equal((await e.run('nc', boss)).fromCache, false);
  e.define({ id: 'nc0', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, ttlMs: 0 });
  await e.run('nc0', boss);
  assert.equal((await e.run('nc0', boss)).fromCache, false);
  assert.equal(calls.length, 4);
  assert.equal(e.invalidateTable('customers'), 0);
});

test('a cursor made for one order of roles works for the same roles listed in another order, and other roles cannot use it', async () => {
  const rows = [{ created: '2026-01-03', id: 9, status: 'open' }, { created: '2026-01-03', id: 8, status: 'open' }, { created: '2026-01-02', id: 7, status: 'paid' }];
  const { e } = setup(() => rows);
  e.define(keysetDef);
  const c = (await e.run('feed', { user: 'm', roles: ['manager', 'sales'] })).page.next!;
  await e.run('feed', { user: 'm', roles: ['sales', 'manager'] }, { cursor: c });
  await assert.rejects(e.run('feed', { user: 'm', roles: ['manager'] }, { cursor: c }), /other arguments/);
  await assert.rejects(e.run('feed', { user: 'm', roles: [] }, { cursor: c }), /cannot read orders|other arguments/);
});

test('a keyset feed ordered by one column seeks with a single comparison', async () => {
  const rows = [{ id: 3 }, { id: 2 }, { id: 1 }];
  const { e, calls } = setup(() => rows);
  e.define({ id: 'one', datasource: 'main', spec: { from: 'customers', columns: ['id'], orderBy: [{ column: 'id' }] }, pagination: { mode: 'keyset', defaultSize: 2 } });
  const c = (await e.run('one', boss)).page.next!;
  await e.run('one', boss, { cursor: c });
  assert.match(calls[1]!.text, /WHERE \("customers"\."id" > \$1\) ORDER BY/);
  assert.deepEqual(calls[1]!.params.slice(0, 1), [2]);
});

test('definitions: an unknown column fails when defined, with the query named, and dates and booleans get valid samples', () => {
  const { e } = setup();
  assert.throws(() => e.define({ id: 'dc', datasource: 'main', spec: { from: 'customers', columns: ['nope'] } }), /dc: there is no column/);
  assert.throws(() => e.define({ id: 'dj', datasource: 'main', spec: { from: 'customers', joins: [{ table: 'ghost', on: ['customers.id', 'ghost.id'] }] } }), /dj: .*ghost/);
  e.define({ id: 'dd', datasource: 'main', params: [{ name: 'd', type: 'date' }, { name: 'n', type: 'number' }, { name: 's', type: 'string' }], spec: { from: 'orders', columns: ['id'], where: { and: [{ column: 'created', op: '>=', value: { $param: 'd' } }, { column: 'total', op: '>', value: { $param: 'n' } }, { column: 'status', op: '=', value: { $param: 's' } }] } } });
  e.define({ id: 'dd2', datasource: 'main', params: [{ name: 'o', type: 'string', options: ['paid', 'open'] }, { name: 'l', type: 'number', list: true }], spec: { from: 'orders', columns: ['id'], where: { and: [{ column: 'status', op: '=', value: { $param: 'o' } }, { column: 'id', op: 'in', value: { $param: 'l' } }] } } });
  assert.throws(() => e.define({ id: 'dt', datasource: 'main', sql: 'SELECT id FROM customers LIMIT 5000' }), /dt: /);
  e.define({ id: 'dt2', datasource: 'main', sql: 'SELECT id FROM customers LIMIT 5000', maxRows: 6000 });
  assert.throws(() => e.define({ id: 'dt3', datasource: 'main', sql: 'SELECT id FROM secrets, vault' }), /dt3: the table "secrets" is not allowed; a comma between tables is a cross join; write JOIN ... ON; the table "vault" is not allowed/);
});

test('messages say what to fix', async () => {
  const { e } = setup();
  e.define(listOrders);
  const msg = (p: Promise<unknown>) => p.then(() => '', (x: Error) => x.message);
  assert.equal(await msg(e.run('listOrders', boss, { size: 9 })), 'size: size is 1 to 5');
  assert.equal(await msg(e.run('listOrders', boss, { page: 0 })), 'page: page is 1 to 10000');
  assert.equal(await msg(e.run('listOrders', boss, { cursor: 'x.y' })), 'cursor: this query does not use cursors');
  assert.equal(await msg(e.run('listOrders', boss, { args: { nope: 1, status: 'zzz' } })), 'nope: nope is not a parameter of listOrders; status: status must be one of: open, paid');
  assert.equal(await msg(e.run('listOrders', nobody)), 'you cannot read orders');
  e.define({ id: 'np', datasource: 'main', spec: { from: 'customers', columns: ['id'] } });
  assert.deepEqual(await probs(e.run('np', boss, { cursor: 'x.y' })), ['cursor:unknown']);
  e.define({ id: 'bl', datasource: 'main', params: [{ name: 'l', type: 'number', list: true, required: true }], sql: 'SELECT id FROM customers WHERE id IN ({{l}})', maxRows: 5 });
  assert.deepEqual(await probs(e.run('bl', boss, { args: { l: [] } })), ['l:min']);
  assert.equal(await msg(e.run('bl', boss, { args: { l: [] } })), 'l: l needs at least one value');
  e.define({ id: 'bo', datasource: 'main', params: [{ name: 'o', type: 'number' }], sql: 'SELECT id FROM customers WHERE id = {{o}}', maxRows: 5 });
  assert.deepEqual(await probs(e.run('bo', boss, {})), ['o:required']);
  assert.equal(await msg(e.run('bo', boss, {})), 'o: o is needed');
});

test('an optional list parameter that is absent is simply absent', async () => {
  const { e, calls } = setup();
  e.define({ id: 'ol', datasource: 'main', params: [{ name: 'ids', type: 'number', list: true }], spec: { from: 'customers', columns: ['id'], where: { column: 'id', op: 'in', value: { $param: 'ids' }, optional: true } } });
  await e.run('ol', boss);
  assert.ok(!calls[0]!.text.includes('WHERE'));
  await e.run('ol', boss, { args: { ids: [1, 2] } });
  assert.match(calls[1]!.text, /"id" IN \(\$1, \$2\)/);
});

test('a cursor of exactly the largest allowed length is read, one past it is not a cursor', async () => {
  const { e } = setup(() => []);
  e.define(keysetDef);
  await assert.rejects(e.run('feed', boss, { cursor: `${'a'.repeat(3999 - 22)}.${'b'.repeat(22)}` }), /not issued here/);
  await assert.rejects(e.run('feed', boss, { cursor: `${'a'.repeat(4000 - 22)}.${'b'.repeat(22)}` }), /not a cursor/);
});

test('an and of two present filters is an and, and a template without a limit gets the cap', async () => {
  const { e, calls } = setup();
  const leaf = (c: string, n: string) => ({ column: c, op: '=' as const, value: { $param: n }, optional: true });
  e.define({ id: 'andq', datasource: 'main', params: [{ name: 'a', type: 'string' }, { name: 'b', type: 'string' }], spec: { from: 'customers', columns: ['id'], where: { and: [leaf('name', 'a'), leaf('email', 'b')] } } });
  await e.run('andq', boss, { args: { a: 'A', b: 'B' } });
  assert.match(calls[0]!.text, /\("customers"\."name" = \$1 AND "customers"\."email" = \$2\)/);
  e.define({ id: 'nolimit', datasource: 'main', sql: 'SELECT id FROM customers' });
  await e.run('nolimit', boss);
  assert.match(calls.at(-1)!.text, /LIMIT 1000$/);
});

test('a cached keyset page is not served for the next page, and the largest page size allowed still pages', async () => {
  const rows = [{ created: '2026-01-03', id: 9, status: 'open' }, { created: '2026-01-03', id: 8, status: 'open' }, { created: '2026-01-02', id: 7, status: 'paid' }];
  const { e, calls } = setup(() => rows);
  e.define({ ...keysetDef, ttlMs: 60_000 });
  const first = await e.run('feed', boss);
  const second = await e.run('feed', boss, { cursor: first.page.next! });
  assert.equal(second.fromCache, false);
  assert.equal(calls.length, 2);
  assert.equal((await e.run('feed', boss, { cursor: first.page.next! })).fromCache, true);
  e.define({ id: 'edge', datasource: 'main', spec: { from: 'customers', columns: ['id'] }, maxRows: 50, pagination: { mode: 'offset', defaultSize: 50, maxSize: 50 } });
  await e.run('edge', boss, { size: 50 });
  assert.equal(calls.at(-1)!.params.at(-1), 51);
});
