import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectSql, insertSql, updateSql, deleteSql, planToSql, placeholdersMatch, checkReadOnly, assertReadOnly, policyFor, limitTo, checkExplain, SqlError, UnsafeSql, SAFE_FUNCTIONS, NEVER_FUNCTIONS } from './index.ts';
import type { Collection } from '../query/index.ts';

const cols: Collection[] = [
  { name: 'customers', fields: { id: { type: 'number' }, name: { type: 'string' }, email: { type: 'string', sensitive: true }, created: { type: 'date' }, vip: { type: 'boolean' } } },
  { name: 'orders', fields: { id: { type: 'number' }, customer_id: { type: 'number' }, total: { type: 'number' }, status: { type: 'string' } } },
];
const policy = policyFor(cols, { maxLimit: 500 });

test('select quotes names and binds every value (pg)', () => {
  const b = selectSql({ from: 'orders', columns: ['id', 'total'], where: { and: [{ column: 'status', op: '=', value: 'open' }, { column: 'total', op: '>=', value: 10 }] }, limit: 20 }, cols);
  assert.equal(b.text, 'SELECT "orders"."id", "orders"."total" FROM "orders" WHERE ("orders"."status" = $1 AND "orders"."total" >= $2) LIMIT $3');
  assert.deepEqual(b.params, ['open', 10, 20]);
  assert.ok(placeholdersMatch(b));
});

test('mysql and sqlite use ? and their quoting', () => {
  const b = selectSql({ from: 'orders', columns: ['id'], where: { column: 'id', op: 'in', value: [1, 2, 3] } }, cols, { dialect: 'mysql' });
  assert.match(b.text, /^SELECT `orders`\.`id` FROM `orders` WHERE `orders`\.`id` IN \(\?, \?, \?\) LIMIT \?$/);
  assert.deepEqual(b.params, [1, 2, 3, 100]);
  assert.ok(placeholdersMatch(b, 'mysql'));
});

test('injection text stays in the parameters', () => {
  const evil = "x'; DROP TABLE orders; --";
  const b = selectSql({ from: 'orders', columns: ['id'], where: { column: 'status', op: '=', value: evil } }, cols);
  assert.ok(!b.text.includes('DROP'));
  assert.deepEqual(b.params[0], evil);
});

test('unknown tables and columns, and name-shaped injection, are refused', () => {
  assert.throws(() => selectSql({ from: 'users', columns: ['id'] }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'orders', columns: ['id; DROP TABLE x'] }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'orders', where: { column: 'nope', op: '=', value: 1 } }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'orders', columns: ['constructor'] }, cols), SqlError);
});

test('sensitive columns are excluded by default and refused when named', () => {
  const b = selectSql({ from: 'customers' }, cols);
  assert.ok(!b.text.includes('email'));
  assert.throws(() => selectSql({ from: 'customers', columns: ['email'] }, cols), /sensitive/);
  assert.throws(() => selectSql({ from: 'customers', where: { column: 'email', op: '=', value: 'a' } }, cols), /sensitive/);
  assert.ok(selectSql({ from: 'customers', columns: ['email'] }, cols, { allowSensitive: true }).text.includes('email'));
});

test('values are type checked against the column', () => {
  assert.throws(() => selectSql({ from: 'orders', where: { column: 'total', op: '=', value: '5 OR 1=1' } }, cols), /number/);
  assert.throws(() => selectSql({ from: 'customers', where: { column: 'vip', op: '>', value: true } }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'customers', where: { column: 'created', op: '=', value: 'yesterday' } }, cols), /date/);
  assert.ok(selectSql({ from: 'customers', where: { column: 'created', op: '>', value: '2026-03-01' } }, cols).params.includes('2026-03-01'));
});

test('contains escapes LIKE wildcards', () => {
  const b = selectSql({ from: 'customers', columns: ['id'], where: { column: 'name', op: 'contains', value: '50%_off' } }, cols);
  assert.deepEqual(b.params[0], '%50\\%\\_off%');
  assert.match(b.text, /ILIKE \$1 ESCAPE/);
});

test('joins need a real pair of columns of matching type', () => {
  const b = selectSql({ from: 'orders', columns: ['orders.id', 'customers.name'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }] }, cols);
  assert.match(b.text, /INNER JOIN "customers" ON "orders"\."customer_id" = "customers"\."id"/);
  assert.throws(() => selectSql({ from: 'orders', joins: [{ table: 'customers', on: ['orders.status', 'customers.id'] }] }, cols), /same kind/);
  assert.throws(() => selectSql({ from: 'orders', columns: ['id'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }] }, cols), /more than one table/);
});

test('aggregates need grouping and numeric columns', () => {
  const b = selectSql({ from: 'orders', columns: ['status', { fn: 'sum', column: 'total', as: 'revenue' }], groupBy: ['status'], having: { fn: 'count', op: '>', value: 2 }, orderBy: [{ column: 'revenue', dir: 'desc' }] }, cols);
  assert.match(b.text, /SUM\("orders"\."total"\) AS "revenue" FROM "orders" GROUP BY "orders"."status" HAVING COUNT\(\*\) > \$1 ORDER BY "revenue" DESC/);
  assert.throws(() => selectSql({ from: 'orders', columns: ['status', { fn: 'count' }] }, cols), /groupBy/);
  assert.throws(() => selectSql({ from: 'orders', columns: [{ fn: 'sum', column: 'status' }] }, cols), /number/);
});

test('limit and offset are clamped by refusal', () => {
  assert.throws(() => selectSql({ from: 'orders', limit: 5000 }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'orders', limit: 1.5 }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'orders', offset: -1 }, cols), SqlError);
  assert.throws(() => selectSql({ from: 'orders', where: { column: 'id', op: 'in', value: [] } }, cols), SqlError);
});

test('insert, update and delete are parameterised and delete/update need a condition', () => {
  const i = insertSql('orders', { customer_id: 1, total: 9.5, status: 'new' }, cols);
  assert.equal(i.text, 'INSERT INTO "orders" ("customer_id", "total", "status") VALUES ($1, $2, $3)');
  const u = updateSql('orders', { status: 'done' }, { column: 'id', op: '=', value: 3 }, cols);
  assert.equal(u.text, 'UPDATE "orders" SET "status" = $1 WHERE "orders"."id" = $2');
  assert.deepEqual(u.params, ['done', 3]);
  const d = deleteSql('orders', { column: 'id', op: '=', value: 3 }, cols);
  assert.equal(d.text, 'DELETE FROM "orders" WHERE "orders"."id" = $1');
  assert.throws(() => updateSql('orders', { status: 'x' }, undefined as never, cols), SqlError);
  assert.throws(() => deleteSql('orders', undefined as never, cols), SqlError);
  assert.throws(() => insertSql('customers', { email: 'a' }, cols), /cannot be written/);
  assert.throws(() => updateSql('orders', { status: 'x' }, { column: 'id', op: '=', value: 1 }, cols, { writable: ['total'] }), /cannot be written/);
});

test('a plan from the query block becomes SQL', () => {
  const b = planToSql({ from: 'orders', where: [{ field: 'status', op: '=', value: 'open' }], order: { field: 'total', desc: true }, limit: 5, select: ['id'] }, cols);
  assert.match(b.text, /WHERE \("orders"."status" = \$1\) ORDER BY "orders"."total" DESC LIMIT \$2/);
});

test('checker accepts plain selects, joins, CTEs and subqueries over allowed tables', () => {
  assert.ok(checkReadOnly('SELECT o.id, c.name FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.total > 5 LIMIT 10', policy).ok);
  const c = checkReadOnly('WITH big AS (SELECT id FROM orders WHERE total > 100) SELECT id FROM big LIMIT 5;', policy);
  assert.ok(c.ok, c.problems.join());
  const s = checkReadOnly('SELECT id FROM orders WHERE customer_id IN (SELECT id FROM customers WHERE vip = true) LIMIT 5', policy);
  assert.ok(s.ok, s.problems.join());
  assert.equal(s.subqueryDepth, 1);
});

test('checker refuses writes, second statements and SELECT INTO', () => {
  for (const q of ['DELETE FROM orders', 'SELECT 1; DROP TABLE orders', 'SELECT id INTO t FROM orders LIMIT 1', 'UPDATE orders SET total = 0', 'SELECT id FROM orders LIMIT 1 FOR UPDATE', 'WITH d AS (DELETE FROM orders RETURNING id) SELECT id FROM d LIMIT 1', 'COPY orders TO STDOUT']) {
    assert.equal(checkReadOnly(q, policy).ok, false, q);
  }
});

test('checker refuses tables off the list, including schema-qualified catalog tables', () => {
  assert.equal(checkReadOnly('SELECT id FROM users LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT relname FROM pg_catalog.pg_class LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT id FROM orders, users LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT id FROM orders JOIN secrets ON 1=1 LIMIT 1', policy).ok, false);
});

test('checker refuses dangerous and unlisted functions', () => {
  assert.equal(checkReadOnly('SELECT pg_sleep(10) FROM orders LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly("SELECT pg_read_file('/etc/passwd') FROM orders LIMIT 1", policy).ok, false);
  assert.equal(checkReadOnly('SELECT public.my_fn(id) FROM orders LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT whatever(id) FROM orders LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT id FROM generate_series(1, 100000000) LIMIT 1', policy).ok, false);
  assert.ok(checkReadOnly('SELECT lower(status), count(*) FROM orders GROUP BY 1 LIMIT 5', policy).ok);
});

test('checker refuses comments, dollar quotes, backslashes and non-ASCII tricks', () => {
  for (const q of ['SELECT id FROM orders -- x\nLIMIT 1', 'SELECT id FROM orders /* x */ LIMIT 1', 'SELECT id FROM orders /*! DROP */ LIMIT 1', 'SELECT $$x$$ FROM orders LIMIT 1', "SELECT E'\\x' FROM orders LIMIT 1", "SELECT 'a\\' FROM orders LIMIT 1", 'SELECT id FROM orders LIMIT 1', 'SELECT id FROM orders # x\nLIMIT 1']) {
    assert.equal(checkReadOnly(q, policy).ok, false, JSON.stringify(q));
  }
  // a semicolon or keyword inside a string is only text
  assert.ok(checkReadOnly("SELECT id FROM orders WHERE status = 'a; DROP TABLE x' LIMIT 1", policy).ok);
});

test('checker keeps sensitive columns out, including through *', () => {
  assert.equal(checkReadOnly('SELECT email FROM customers LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT "email" FROM customers LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT * FROM customers LIMIT 1', policy).ok, false);
  assert.equal(checkReadOnly('SELECT c.* FROM customers c LIMIT 1', { ...policy, allowStar: true }).ok, false);
  assert.ok(checkReadOnly('SELECT count(*) FROM customers LIMIT 1', policy).ok);
});

test('cost caps: limit required and capped, offset, joins, cross joins, subquery depth, length', () => {
  assert.equal(checkReadOnly('SELECT id FROM orders', policy).ok, false);
  assert.equal(checkReadOnly('SELECT id FROM orders LIMIT 501', policy).ok, false);
  assert.equal(checkReadOnly('SELECT id FROM orders LIMIT 5 OFFSET 9999999', policy).ok, false);
  assert.equal(checkReadOnly('SELECT a.id FROM orders a CROSS JOIN orders b LIMIT 5', policy).ok, false);
  assert.equal(checkReadOnly('SELECT id FROM orders LIMIT 5', { ...policy, maxLength: 10 }).ok, false);
  const deep = 'SELECT id FROM orders WHERE id IN (SELECT id FROM orders WHERE id IN (SELECT id FROM orders WHERE id IN (SELECT id FROM orders WHERE id IN (SELECT id FROM orders)))) LIMIT 1';
  assert.equal(checkReadOnly(deep, policy).ok, false);
  assert.ok(checkReadOnly('SELECT id FROM orders', { ...policy, requireLimit: false }).ok);
});

test('assertReadOnly throws UnsafeSql listing the problems', () => {
  assert.throws(() => assertReadOnly('DROP TABLE orders', policy), (e: unknown) => e instanceof UnsafeSql && e.problems.length > 0);
});

test('limitTo adds or clamps the outer limit and leaves inner ones', () => {
  assert.equal(limitTo('SELECT id FROM orders', 50), 'SELECT id FROM orders LIMIT 50');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 900;', 50), 'SELECT id FROM orders LIMIT 50');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 10', 50), 'SELECT id FROM orders LIMIT 10');
  assert.equal(limitTo('SELECT id FROM (SELECT id FROM orders LIMIT 9000) t', 50), 'SELECT id FROM (SELECT id FROM orders LIMIT 9000) t LIMIT 50');
  assert.throws(() => limitTo('SELECT 1 -- x', 5), UnsafeSql);
});

test('checkExplain flags cost, rows and big sequential scans', () => {
  const plan = [{ Plan: { 'Node Type': 'Hash Join', 'Total Cost': 5000, 'Plan Rows': 200, Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'orders', 'Plan Rows': 900000, 'Total Cost': 10 }] } }];
  assert.deepEqual(checkExplain(plan, { maxTotalCost: 10000, maxRows: 1000 }), []);
  assert.equal(checkExplain(plan, { maxTotalCost: 1000 }).length, 1);
  assert.equal(checkExplain(plan, { maxRows: 100 }).length, 1);
  const seq = checkExplain(plan, { maxSeqScanRows: 100000 });
  assert.match(seq[0]!, /orders/);
  assert.throws(() => checkExplain({ nope: 1 }, {}), SqlError);
});

// ---------------------------------------------------------------------------------------------------------------
// Security hardening: tests written first, each failing on the code as it stood.

const NUL = String.fromCharCode(0);
const refused = (q: string, p = policy) => !checkReadOnly(q, p).ok;
const accepted = (q: string, p = policy) => {
  const c = checkReadOnly(q, p);
  assert.ok(c.ok, `${q}: ${c.problems.join('; ')}`);
  return c;
};

test('LIMIT and OFFSET are plain whole numbers: an expression cannot lift the cap', () => {
  for (const q of [
    'SELECT id FROM orders LIMIT 1 + 1000000',
    'SELECT id FROM orders LIMIT 1 * 999999',
    'SELECT id FROM orders LIMIT 1 - -9999',
    'SELECT id FROM orders LIMIT 5, 1 + 9999',
    'SELECT id FROM orders LIMIT 5 OFFSET 1 + 99999999',
    'SELECT id FROM orders LIMIT 5 OFFSET 1 * 99999999',
    'SELECT id FROM orders LIMIT 5 LIMIT 99999',
    'SELECT id FROM orders LIMIT 99999 OFFSET 1 LIMIT 5',
    'SELECT id FROM orders LIMIT 5 5',
    'SELECT id FROM orders LIMIT 5 .5',
    'SELECT id FROM orders LIMIT 1e9',
    'SELECT id FROM orders LIMIT 0x10',
    'SELECT id FROM orders LIMIT 5.5',
    'SELECT id FROM orders LIMIT ALL',
    'SELECT id FROM orders LIMIT NULL',
    'SELECT id FROM orders LIMIT -1',
    'SELECT id FROM orders LIMIT (1000000)',
    'SELECT id FROM orders LIMIT $1 + 5',
    'SELECT id FROM orders LIMIT $1 OFFSET $2 + 5',
  ]) assert.equal(refused(q), true, q);
  assert.equal(accepted('SELECT id FROM orders LIMIT 5').limit, 5);
  assert.equal(accepted('SELECT id FROM orders LIMIT 500').limit, 500);
  assert.equal(refused('SELECT id FROM orders LIMIT 501'), true);
  for (const q of ['SELECT id FROM orders LIMIT 5 OFFSET 10', 'SELECT id FROM orders LIMIT $1', 'SELECT id FROM orders LIMIT $1 OFFSET $2', 'SELECT id FROM orders LIMIT ? OFFSET ?', 'SELECT id FROM orders OFFSET 5 LIMIT 10', 'SELECT id FROM orders LIMIT 5 OFFSET 5 ROWS']) accepted(q);
  assert.equal(accepted('SELECT id FROM orders LIMIT 10, 20').limit, 20, 'MySQL "LIMIT offset, count"');
  assert.equal(refused('SELECT id FROM orders LIMIT 10, 501'), true);
  assert.equal(accepted('SELECT id FROM orders OFFSET 5 LIMIT 10').limit, 10);
  assert.equal(accepted('SELECT id FROM orders WHERE id = 1 LIMIT 3 OFFSET 99999').limit, 3);
  assert.equal(refused('SELECT id FROM orders LIMIT 3 OFFSET 100001'), true);
  assert.equal(refused('SELECT id FROM orders LIMIT 3, 5 OFFSET 7'), true);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 5 + 1000000', 50), SqlError);
});

test('a bound parameter somewhere does not excuse a missing LIMIT', () => {
  assert.equal(refused('SELECT id FROM orders WHERE id > $1'), true);
  assert.equal(refused('SELECT id FROM orders WHERE id > ?'), true);
  assert.equal(refused('SELECT id FROM (SELECT id FROM orders LIMIT $1) t'), true, 'an inner LIMIT is not the outer one');
  assert.equal(accepted('SELECT id FROM orders WHERE id > $1 LIMIT $2').limit, undefined);
  assert.ok(checkReadOnly('SELECT id FROM orders WHERE id > $1', { ...policy, requireLimit: false }).ok);
});

test('a table whose name is also a SQL keyword is still checked against the list', () => {
  for (const name of ['rows', 'range', 'groups', 'first', 'last', 'next', 'current', 'row', 'interval', 'ties', 'filter', 'over', 'within', 'nulls', 'partition', 'escape', 'at', 'to']) {
    const c = checkReadOnly(`SELECT id FROM ${name} LIMIT 1`, policy);
    assert.equal(c.ok, false, name);
    assert.match(c.problems.join(' '), new RegExp(`table "${name}"`), name);
    assert.equal(refused(`SELECT o.id FROM orders o JOIN ${name} ON 1 = 1 LIMIT 1`), true, `join ${name}`);
    assert.equal(refused(`SELECT o.id FROM orders o, ${name} LIMIT 1`, { ...policy, allowCrossJoin: true }), true, `comma ${name}`);
    const listed = checkReadOnly(`SELECT id FROM ${name} LIMIT 1`, { ...policy, tables: [...policy.tables, name] });
    assert.ok(listed.ok, `${name}: ${listed.problems.join('; ')}`);
    assert.deepEqual(listed.tables, [name]);
  }
  accepted('SELECT id FROM ONLY orders LIMIT 1');
  accepted('SELECT a.id FROM orders a JOIN LATERAL (SELECT id FROM orders LIMIT 1) b ON true LIMIT 1');
});

test('a WITH query name cannot hide a function call or a real table', () => {
  for (const q of [
    'WITH pg_sleep AS (SELECT 1) SELECT 1, pg_sleep(10) FROM orders LIMIT 1',
    'WITH pg_sleep(a) AS (SELECT 1) SELECT 1, pg_sleep(10) FROM orders LIMIT 1',
    'WITH x AS (SELECT 1), pg_sleep AS (SELECT 1) SELECT (pg_sleep(10)) FROM orders LIMIT 1',
    'WITH whatever AS (SELECT 1) SELECT id, whatever(id) FROM orders LIMIT 1',
    'WITH users AS (SELECT id FROM users) SELECT id FROM users LIMIT 1',
    'WITH a AS (SELECT id FROM b), b AS (SELECT id FROM orders) SELECT id FROM a LIMIT 1',
    'WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a), c AS (SELECT id FROM d), d AS (SELECT id FROM orders) SELECT id FROM c LIMIT 1',
  ]) assert.equal(refused(q), true, q);
  accepted('WITH big(id, total) AS (SELECT id, total FROM orders) SELECT id FROM big LIMIT 5');
  accepted('WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a) SELECT id FROM b LIMIT 1');
  accepted('WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a), c AS (SELECT id FROM b) SELECT id FROM a, c LIMIT 1', { ...policy, allowCrossJoin: true });
  accepted('WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n FROM t) SELECT n FROM t LIMIT 5');
  assert.deepEqual(accepted('WITH a AS (SELECT id FROM orders) SELECT id FROM a LIMIT 1').tables, ['orders', 'a']);
  assert.equal(refused('WITH a AS (SELECT id FROM a) SELECT id FROM a LIMIT 1'), true, 'without RECURSIVE a CTE cannot read itself');
});

test('unicode-escaped identifiers cannot smuggle a denied column past the name check', () => {
  for (const q of [
    'SELECT U&"\\0065mail" FROM customers LIMIT 1',
    'SELECT u&"\\0065mail" FROM customers LIMIT 1',
    'SELECT U&"!0065mail" UESCAPE \'!\' FROM customers LIMIT 1',
    'SELECT id FROM customers WHERE U&\'\\0041\' = name LIMIT 1',
    'SELECT id FROM U&"orders" LIMIT 1',
    'SELECT "ema\\il" FROM customers LIMIT 1',
    'SELECT id FROM orders WHERE status = N\'x\' LIMIT 1',
    'SELECT id FROM orders WHERE status = X\'41\' LIMIT 1',
    'SELECT id FROM orders WHERE status = b\'1\' LIMIT 1',
  ]) assert.equal(refused(q), true, q);
  accepted('SELECT id FROM orders WHERE total & 1 = 1 LIMIT 1');
  accepted('SELECT id FROM orders WHERE status = \'u&\' LIMIT 1');
  accepted('SELECT id FROM orders u WHERE u.id & 1 = 1 LIMIT 1');
});

test('SELECT * is recognised wherever it can stand, and never when sensitive columns exist', () => {
  const star = { ...policy, allowStar: true };
  for (const q of [
    'SELECT * FROM customers LIMIT 1',
    'SELECT DISTINCT * FROM customers LIMIT 1',
    'SELECT DISTINCT ON (id) * FROM customers LIMIT 1',
    'SELECT ALL * FROM customers LIMIT 1',
    'SELECT id, * FROM customers LIMIT 1',
    'SELECT id,* FROM customers LIMIT 1',
    'SELECT customers.* FROM customers LIMIT 1',
    'SELECT max(customers.*) FROM customers LIMIT 1',
    'SELECT (c).* FROM customers c LIMIT 1',
    'SELECT count(*), * FROM customers LIMIT 1',
  ]) {
    assert.equal(refused(q), true, q);
    assert.equal(refused(q, star), true, `${q} (allowStar, but sensitive columns exist)`);
  }
  const plain = { tables: ['orders'], allowStar: true };
  assert.ok(checkReadOnly('SELECT * FROM orders LIMIT 1', plain).ok, 'allowed when nothing is sensitive');
  assert.ok(checkReadOnly('SELECT DISTINCT ON (id) * FROM orders LIMIT 1', plain).ok);
  assert.equal(refused('SELECT * FROM orders LIMIT 1', { tables: ['orders'] }), true, 'refused when not allowed');
  assert.equal(refused('SELECT DISTINCT ON (id) * FROM orders LIMIT 1', { tables: ['orders'] }), true);
  assert.equal(refused('SELECT ALL * FROM orders LIMIT 1', { tables: ['orders'] }), true);
  // multiplication and count(*) are not stars
  for (const q of ['SELECT total * 2 FROM orders LIMIT 1', 'SELECT 2 * total FROM orders LIMIT 1', 'SELECT (total) * 2 FROM orders LIMIT 1', 'SELECT total*2 AS t FROM orders LIMIT 1', "SELECT 'a' * 2 FROM orders LIMIT 1", 'SELECT id FROM orders WHERE total * 2 > 5 LIMIT 1', 'SELECT count(*) FROM orders LIMIT 1', 'SELECT count(*) FROM customers LIMIT 1', 'SELECT count(c.*) FROM customers c LIMIT 1', 'SELECT sum(total) * count(*) FROM orders LIMIT 1', 'SELECT id FROM orders WHERE id * $1 > 5 LIMIT 1', 'SELECT "total" * 2 FROM orders LIMIT 1']) accepted(q);
});

test('a whole-row reference to a table would reveal its sensitive columns, so it is refused', () => {
  for (const q of [
    'SELECT c FROM customers c LIMIT 1',
    'SELECT customers FROM customers LIMIT 1',
    'SELECT c::text FROM customers c LIMIT 1',
    'SELECT id, c FROM customers AS c LIMIT 1',
    'SELECT "c" FROM customers "c" LIMIT 1',
    'SELECT x FROM customers x WHERE id = 1 LIMIT 1',
    'SELECT o.id FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c IS NOT NULL LIMIT 1',
    'SELECT lower(c) FROM customers c LIMIT 1',
    'SELECT o FROM orders o LIMIT 1',
    'SELECT orders FROM public.orders LIMIT 1',
  ]) assert.equal(refused(q, { ...policy, tables: [...policy.tables, 'public.orders'] }), true, q);
  for (const q of [
    'SELECT c.id FROM customers c LIMIT 1',
    'SELECT customers.id FROM customers LIMIT 1',
    'SELECT o.id, c.name FROM orders o JOIN customers c ON c.id = o.customer_id LIMIT 1',
    'SELECT o.id FROM orders AS o LIMIT 1',
    'SELECT id AS orders FROM orders LIMIT 1',
    'SELECT (SELECT max(id) FROM orders) AS m FROM customers LIMIT 1',
    'SELECT id FROM customers c WHERE c.vip = true ORDER BY c.id LIMIT 1',
    'SELECT x.id FROM (SELECT id FROM orders) x LIMIT 1',
    'WITH t AS (SELECT id FROM orders) SELECT t.id FROM t LIMIT 1',
  ]) accepted(q);
  assert.ok(checkReadOnly('SELECT o FROM orders o LIMIT 1', { tables: ['orders'] }).ok, 'no sensitive columns declared, nothing to reveal');
});

test('a quoted table name must match the list exactly, so "ORDERS" is not "orders"', () => {
  for (const q of ['SELECT id FROM "ORDERS" LIMIT 1', 'SELECT id FROM "Orders" LIMIT 1', 'SELECT id FROM `Orders` LIMIT 1', 'SELECT id FROM "orders" JOIN "Customers" ON 1 = 1 LIMIT 1', 'SELECT id FROM "orders ", orders LIMIT 1']) {
    assert.equal(refused(q, { ...policy, allowCrossJoin: true }), true, q);
  }
  accepted('SELECT id FROM "orders" LIMIT 1');
  accepted('SELECT o.id FROM "orders" o LIMIT 1');
  accepted('SELECT id FROM ORDERS LIMIT 1');
  accepted('SELECT id FROM Orders LIMIT 1');
  assert.ok(checkReadOnly('SELECT id FROM "Weird Name" LIMIT 1', { tables: ['weird name'] }).ok === false);
});

test('limitTo refuses what it cannot place safely', () => {
  assert.equal(limitTo('SELECT id FROM orders LIMIT 5 OFFSET 7', 50), 'SELECT id FROM orders LIMIT 5 OFFSET 7');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 500 OFFSET 7', 50), 'SELECT id FROM orders LIMIT 50 OFFSET 7');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 7, 500', 50), 'SELECT id FROM orders LIMIT 7, 50');
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT $1', 50), SqlError);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 5 LIMIT 600', 50), SqlError);
  assert.throws(() => limitTo('SELECT id FROM orders -- x', 50), UnsafeSql);
});

test('LIKE patterns: NUL bytes and over-long text are refused, and the escape clause is right for each dialect', () => {
  for (const op of ['contains', 'startsWith'] as const) {
    assert.throws(() => selectSql({ from: 'customers', columns: ['id'], where: { column: 'name', op, value: `a${NUL}b` } }, cols), /null character/, op);
    assert.throws(() => selectSql({ from: 'customers', columns: ['id'], where: { column: 'name', op, value: 'a'.repeat(10_001) } }, cols), /10000/, op);
    assert.doesNotThrow(() => selectSql({ from: 'customers', columns: ['id'], where: { column: 'name', op, value: 'a'.repeat(10_000) } }, cols));
  }
  const like = (dialect: 'pg' | 'sqlite' | 'mysql', op: 'contains' | 'startsWith') => selectSql({ from: 'customers', columns: ['id'], where: { column: 'name', op, value: '100%_\\' } }, cols, { dialect });
  assert.match(like('pg', 'contains').text, / ILIKE \$1 ESCAPE '\\' LIMIT/);
  assert.match(like('sqlite', 'startsWith').text, / LIKE \? ESCAPE '\\' LIMIT/);
  // MySQL reads a backslash in a string as an escape, so the escape character is written as two of them.
  assert.match(like('mysql', 'contains').text, / LIKE \? ESCAPE '\\\\' LIMIT/);
  assert.deepEqual(like('mysql', 'contains').params, ['%100\\%\\_\\\\%', 100]);
  assert.deepEqual(like('pg', 'startsWith').params, ['100\\%\\_\\\\%', 100]);
  assert.ok(placeholdersMatch(like('mysql', 'contains'), 'mysql'));
  assert.throws(() => selectSql({ from: 'customers', columns: ['id'], where: { column: 'name', op: 'contains', value: 5 as never } }, cols), /needs text/);
  assert.throws(() => selectSql({ from: 'customers', columns: ['id'], where: { column: 'id', op: 'contains', value: 'x' } }, cols), /not text/);
});

test('only the three known dialects are written; anything else is refused, not guessed', () => {
  for (const d of ['MYSQL', 'oracle', 'postgres', '', 'mysql ', null, 5]) {
    assert.throws(() => selectSql({ from: 'orders', columns: ['id'] }, cols, { dialect: d as never }), SqlError, String(d));
    assert.throws(() => insertSql('orders', { total: 1 }, cols, { dialect: d as never }), SqlError, String(d));
    assert.throws(() => updateSql('orders', { total: 1 }, { column: 'id', op: '=', value: 1 }, cols, { dialect: d as never }), SqlError, String(d));
    assert.throws(() => deleteSql('orders', { column: 'id', op: '=', value: 1 }, cols, { dialect: d as never }), SqlError, String(d));
  }
  assert.match(selectSql({ from: 'orders', columns: ['id'] }, cols, {}).text, /^SELECT "orders"."id" FROM "orders" LIMIT \$1$/);
  assert.match(selectSql({ from: 'orders', columns: ['id'] }, cols, { dialect: 'sqlite' }).text, /^SELECT "orders"."id" FROM "orders" LIMIT \?$/);
  assert.match(insertSql('orders', { total: 1 }, cols, { dialect: 'mysql' }).text, /^INSERT INTO `orders` \(`total`\) VALUES \(\?\)$/);
});

test('malformed descriptions are refused with a SqlError, never a crash and never a guess', () => {
  const evilName = (() => {
    let n = 0;
    return { toString: () => (n++ === 0 ? 'ok_name' : '"; DROP TABLE orders; --') };
  })();
  const bad: [string, () => unknown][] = [
    ['spec null', () => selectSql(null as never, cols)],
    ['spec string', () => selectSql('orders' as never, cols)],
    ['where primitive', () => selectSql({ from: 'orders', where: 5 as never }, cols)],
    ['where string', () => selectSql({ from: 'orders', where: 'id = 1' as never }, cols)],
    ['and with null', () => selectSql({ from: 'orders', where: { and: [null as never] } }, cols)],
    ['and with number', () => selectSql({ from: 'orders', where: { and: [7 as never] } }, cols)],
    ['or not array', () => selectSql({ from: 'orders', where: { or: 'x' as never } }, cols)],
    ['not null', () => selectSql({ from: 'orders', where: { not: null as never } }, cols)],
    ['column spec null', () => selectSql({ from: 'orders', columns: [null as never] }, cols)],
    ['column spec number', () => selectSql({ from: 'orders', columns: [5 as never] }, cols)],
    ['column spec object without fn', () => selectSql({ from: 'orders', columns: [{} as never] }, cols)],
    ['columns not array', () => selectSql({ from: 'orders', columns: 'id' as never }, cols)],
    ['agg column number', () => selectSql({ from: 'orders', columns: [{ fn: 'sum', column: 5 as never }] }, cols)],
    ['alias array', () => selectSql({ from: 'orders', columns: [{ fn: 'count', as: ['x'] as never }] }, cols)],
    ['alias object', () => selectSql({ from: 'orders', columns: [{ fn: 'count', as: evilName as never }] }, cols)],
    ['alias number', () => selectSql({ from: 'orders', columns: [{ fn: 'count', as: 5 as never }] }, cols)],
    ['groupBy string', () => selectSql({ from: 'orders', columns: ['id'], groupBy: 'id' as never }, cols)],
    ['groupBy number', () => selectSql({ from: 'orders', columns: ['id'], groupBy: [5 as never] }, cols)],
    ['orderBy string', () => selectSql({ from: 'orders', columns: ['id'], orderBy: 'id' as never }, cols)],
    ['orderBy column number', () => selectSql({ from: 'orders', columns: ['id'], orderBy: [{ column: 5 as never }] }, cols)],
    ['orderBy column object', () => selectSql({ from: 'orders', columns: ['id'], orderBy: [{ column: evilName as never }] }, cols)],
    ['orderBy null', () => selectSql({ from: 'orders', columns: ['id'], orderBy: [null as never] }, cols)],
    ['orderBy dir', () => selectSql({ from: 'orders', columns: ['id'], orderBy: [{ column: 'id', dir: 'sideways' as never }] }, cols)],
    ['joins not array', () => selectSql({ from: 'orders', joins: 5 as never }, cols)],
    ['join null', () => selectSql({ from: 'orders', joins: [null as never] }, cols)],
    ['join on not array', () => selectSql({ from: 'orders', joins: [{ table: 'customers', on: 'a=b' as never }] }, cols)],
    ['join type', () => selectSql({ from: 'orders', joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'], type: 'full' as never }] }, cols)],
    ['having null fn', () => selectSql({ from: 'orders', having: { fn: null as never, op: '>', value: 1 } }, cols)],
    ['having op object', () => selectSql({ from: 'orders', having: { fn: 'count', op: { toString: () => '>' } as never, value: 1 } }, cols)],
    ['where op object', () => selectSql({ from: 'orders', where: { column: 'id', op: { toString: () => '=' } as never, value: 1 } }, cols)],
    ['where op array', () => selectSql({ from: 'orders', where: { column: 'id', op: ['='] as never, value: 1 } }, cols)],
    ['from object', () => selectSql({ from: evilName as never }, cols)],
    ['insert values null', () => insertSql('orders', null as never, cols)],
    ['insert value object', () => insertSql('orders', { status: { toString: () => 'x' } as never }, cols)],
    ['insert value undefined', () => insertSql('orders', { status: undefined as never }, cols)],
    ['update set null', () => updateSql('orders', null as never, { column: 'id', op: '=', value: 1 }, cols)],
    ['update cond empty object', () => updateSql('orders', { status: 'x' }, {} as never, cols)],
    ['delete cond empty and', () => deleteSql('orders', { and: [] }, cols)],
    ['delete table object', () => deleteSql(evilName as never, { column: 'id', op: '=', value: 1 }, cols)],
  ];
  for (const [what, fn] of bad) assert.throws(fn, (e: unknown) => e instanceof SqlError, what);
  assert.equal(selectSql({ from: 'orders', columns: ['id'], where: undefined as never }, cols).text.includes('WHERE'), false);
});

test('dates must be real calendar dates, in range', () => {
  const on = (v: string) => selectSql({ from: 'customers', columns: ['id'], where: { column: 'created', op: '=', value: v } }, cols);
  for (const bad of ['2026-02-31', '2025-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026-01-32', '2026-03-01T24:30:00Z', '2026-03-01T12:60:00Z', '2026-03-01T12:00:60Z', '2026-02-30T10:00:00Z', 'tomorrow', '', '2026-3-1']) {
    assert.throws(() => on(bad), /date/, bad);
  }
  for (const good of ['2024-02-29', '2026-12-31', '2026-03-01', '2026-03-01T23:59:59Z', '2026-03-01 08:30', '2026-03-01T08:30:15.123456+02:00', '2026-03-01T08:30:15-0700', '2000-02-29']) {
    assert.equal(on(good).params[0], good, good);
  }
  assert.throws(() => on('2026-03-01; DROP TABLE customers'), /date/);
  assert.throws(() => selectSql({ from: 'customers', columns: ['id'], where: { column: 'created', op: '=', value: new Date(Number.NaN) } }, cols), /date/);
  assert.equal(selectSql({ from: 'customers', columns: ['id'], where: { column: 'created', op: '=', value: new Date('2026-03-01T10:00:00Z') } }, cols).params[0], '2026-03-01T10:00:00.000Z');
});

// ---------------------------------------------------------------------------------------------------------------
// The word lists are the policy: each entry is pinned by a case that depends on it.

const problemsOf = (q: string, p = policy) => checkReadOnly(q, p).problems.join(' | ');

test('every function on the default list can be called, and every other function cannot', () => {
  const safe = ['count', 'sum', 'avg', 'min', 'max', 'coalesce', 'nullif', 'greatest', 'least', 'lower', 'upper', 'length', 'char_length', 'substr', 'substring', 'trim', 'ltrim', 'rtrim', 'replace', 'concat', 'concat_ws', 'left', 'right', 'abs', 'round', 'floor', 'ceil', 'ceiling', 'trunc', 'mod', 'power', 'sqrt', 'sign', 'date_trunc', 'extract', 'date', 'year', 'month', 'day', 'now', 'current_date', 'current_timestamp', 'to_char', 'cast', 'row_number', 'rank', 'dense_rank', 'lag', 'lead', 'first_value', 'last_value', 'ntile', 'string_agg', 'array_agg', 'bool_and', 'bool_or', 'position', 'strpos', 'initcap', 'md5', 'age', 'date_part', 'ifnull', 'if', 'iif', 'typeof', 'cume_dist', 'percent_rank', 'stddev', 'variance', 'overlay', 'lpad', 'rpad', 'reverse', 'split_part', 'regexp_replace'];
  assert.deepEqual([...SAFE_FUNCTIONS].sort(), [...safe].sort());
  for (const f of safe) {
    const c = checkReadOnly(`SELECT ${f}(status, 1) FROM orders LIMIT 1`, policy);
    assert.ok(c.ok, `${f}: ${c.problems.join('; ')}`);
    assert.deepEqual(c.functions, [f]);
    // the same function is refused once the policy lists others only
    assert.match(problemsOf(`SELECT ${f}(status, 1) FROM orders LIMIT 1`, { ...policy, functions: ['zzz'] }), new RegExp(`the function ${f} is not on the allowed list`), f);
  }
  assert.match(problemsOf('SELECT mystery(1) FROM orders LIMIT 1'), /the function mystery is not on the allowed list/);
});

test('left and right are functions when called, and keywords in a join', () => {
  const only = { ...policy, functions: ['lower'] };
  assert.match(problemsOf('SELECT left(status, 2) FROM orders LIMIT 1', only), /the function left is not on the allowed list/);
  assert.match(problemsOf('SELECT RIGHT(status, 2) FROM orders LIMIT 1', only), /the function right is not on the allowed list/);
  assert.deepEqual(accepted('SELECT left(status, 2), right(status, 1) FROM orders LIMIT 1').functions, ['left', 'right']);
  accepted('SELECT o.id FROM orders o LEFT JOIN customers c ON c.id = o.customer_id LIMIT 1', only);
  accepted('SELECT o.id FROM orders o LEFT OUTER JOIN customers c ON c.id = o.customer_id LIMIT 1', only);
  accepted('SELECT o.id FROM orders o RIGHT JOIN customers c ON c.id = o.customer_id LIMIT 1', only);
  accepted('SELECT o.id FROM orders o RIGHT JOIN (SELECT id FROM customers LIMIT 5) c ON c.id = o.customer_id LIMIT 1', only);
});

test('every function on the never list is refused even when the policy lists it', () => {
  const never = ['pg_sleep', 'pg_sleep_for', 'pg_sleep_until', 'sleep', 'benchmark', 'pg_read_file', 'pg_read_binary_file', 'pg_ls_dir', 'pg_stat_file', 'lo_import', 'lo_export', 'lo_open', 'lo_get', 'lo_from_bytea', 'dblink', 'dblink_exec', 'dblink_connect', 'set_config', 'pg_terminate_backend', 'pg_cancel_backend', 'pg_reload_conf', 'pg_rotate_logfile', 'pg_advisory_lock', 'pg_try_advisory_lock', 'pg_notify', 'nextval', 'setval', 'currval', 'load_extension', 'load_file', 'readfile', 'writefile', 'edit', 'sys_exec', 'sys_eval', 'xp_cmdshell', 'query_to_xml', 'table_to_xml', 'database_to_xml', 'current_setting', 'pg_logical_emit_message', 'txid_current', 'gen_random_bytes', 'random', 'rand', 'randomblob', 'last_insert_rowid', 'get_lock', 'release_lock', 'uuid_generate_v4', 'generate_series', 'unnest', 'regexp_matches', 'regexp_split_to_table'];
  assert.deepEqual([...NEVER_FUNCTIONS].sort(), [...never].sort());
  for (const f of never) {
    const listed = { ...policy, functions: [...SAFE_FUNCTIONS, f] };
    assert.match(problemsOf(`SELECT ${f}(1) FROM orders LIMIT 1`, listed), new RegExp(`the function ${f} is never allowed`), f);
    assert.match(problemsOf(`SELECT ${f.toUpperCase()}(1) FROM orders LIMIT 1`, listed), new RegExp(`the function ${f} is never allowed`), f);
  }
});

test('every keyword that changes state is refused wherever it appears', () => {
  const deny = ['insert', 'update', 'delete', 'merge', 'into', 'drop', 'alter', 'create', 'truncate', 'grant', 'revoke', 'copy', 'call', 'exec', 'execute', 'set', 'reset', 'lock', 'vacuum', 'attach', 'detach', 'pragma', 'returning', 'outfile', 'dumpfile', 'procedure', 'share', 'handler', 'replace_into', 'listen', 'notify', 'prepare', 'deallocate', 'discard', 'load', 'reindex', 'cluster', 'rename', 'begin', 'commit', 'rollback', 'savepoint', 'do', 'explain'];
  for (const k of deny) {
    assert.match(problemsOf(`SELECT id FROM orders WHERE status = ${k} LIMIT 1`), new RegExp(`${k.toUpperCase()} is not allowed`), k);
    assert.match(problemsOf(`SELECT id FROM orders WHERE status = ${k.toUpperCase()} LIMIT 1`), new RegExp(`${k.toUpperCase()} is not allowed`), k);
    assert.equal(refused(`${k} id FROM orders LIMIT 1`), true, `first word ${k}`);
  }
  // a quoted name or a string is not a keyword
  assert.ok(checkReadOnly('SELECT id FROM orders WHERE status = \'update\' OR "set" = 1 LIMIT 1', policy).ok);
});

test('keywords followed by a parenthesis are not function calls', () => {
  const none = { ...policy, functions: [] as string[] };
  const words = ['in', 'exists', 'any', 'all', 'some', 'and', 'or', 'not', 'on', 'using', 'as', 'over', 'filter', 'within', 'select', 'from', 'where', 'values', 'union', 'intersect', 'except', 'case', 'when', 'then', 'else', 'end', 'is', 'like', 'ilike', 'between', 'join', 'lateral', 'distinct', 'by', 'having', 'limit', 'offset', 'partition', 'order', 'group', 'with', 'recursive', 'array', 'row', 'interval', 'similar', 'to', 'at', 'escape', 'fetch', 'rows', 'range', 'groups', 'unbounded', 'preceding', 'following', 'current', 'asc', 'desc', 'nulls', 'first', 'last', 'collate', 'inner', 'full', 'outer', 'cross', 'natural', 'materialized', 'only', 'ties', 'next', 'window', 'tablesample'];
  for (const k of words) {
    assert.doesNotMatch(problemsOf(`SELECT id FROM orders WHERE id ${k} (1) LIMIT 1`, none), /function/, k);
    assert.deepEqual(checkReadOnly(`SELECT id FROM orders WHERE id ${k.toUpperCase()} (1) LIMIT 1`, none).functions, [], k);
  }
  assert.match(problemsOf('SELECT id FROM orders WHERE id mystery (1) LIMIT 1', none), /function mystery/);
});

test('a type with a size is a type, not a call', () => {
  const none = { ...policy, functions: [] as string[] };
  const types = ['varchar', 'char', 'character', 'numeric', 'decimal', 'timestamp', 'timestamptz', 'time', 'timetz', 'float', 'double', 'bit', 'varbit', 'nvarchar', 'nchar', 'int', 'integer', 'bigint', 'smallint', 'real', 'boolean', 'bool', 'text', 'date'];
  for (const t of types) {
    assert.deepEqual(accepted(`SELECT CAST(status AS ${t}(10)) FROM orders LIMIT 1`, { ...none, functions: ['cast'] }).functions, ['cast'], t);
    accepted(`SELECT status::${t}(10) FROM orders LIMIT 1`, none);
    assert.match(problemsOf(`SELECT ${t}(status) FROM orders LIMIT 1`, none), new RegExp(`function ${t} is not on the allowed list`), `${t} used as a function`);
  }
});

test('EXTRACT, SUBSTRING, TRIM, OVERLAY and POSITION use FROM inside their parentheses without naming a table', () => {
  for (const f of ['extract', 'substring', 'trim', 'overlay', 'position']) {
    const c = checkReadOnly(`SELECT ${f}(status FROM total) FROM orders LIMIT 1`, { ...policy, functions: [f] });
    assert.ok(c.ok, `${f}: ${c.problems.join('; ')}`);
    assert.deepEqual(c.tables, ['orders']);
  }
  assert.deepEqual(checkReadOnly('SELECT a FROM orders WHERE x IS DISTINCT FROM y LIMIT 1', policy).tables, ['orders']);
  assert.deepEqual(checkReadOnly('SELECT DISTINCT id FROM orders LIMIT 1', policy).tables, ['orders']);
  assert.match(problemsOf('SELECT mystery(status FROM total) FROM orders LIMIT 1'), /mystery/);
});

test('each clause that ends a FROM list stops table reading', () => {
  for (const k of ['where', 'group', 'order', 'having', 'limit', 'offset', 'union', 'intersect', 'except', 'window', 'fetch', 'returning']) {
    const p = problemsOf(`SELECT id FROM orders ${k} id, id, id`);
    assert.doesNotMatch(p, /cross join|table "/, k);
    assert.doesNotMatch(problemsOf(`SELECT id FROM orders ${k.toUpperCase()} secrets, secrets`), /table "secrets"/, k);
  }
  assert.match(problemsOf('SELECT id FROM orders, secrets LIMIT 1'), /table "secrets"/);
});

test('the default caps sit exactly where documented', () => {
  const base = { tables: ['orders', 'customers'] };
  const pad = (q: string, n: number) => q + ' '.repeat(n - q.length);
  assert.ok(checkReadOnly(pad('SELECT id FROM orders LIMIT 1', 20_000), base).ok);
  assert.match(problemsOf(pad('SELECT id FROM orders LIMIT 1', 20_001), base), /longer than 20000 characters/);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 1', { ...base, maxLength: 5 }), /longer than 5 characters/);
  // tokens
  const nums = (n: number) => `SELECT id FROM orders WHERE id IN (${Array.from({ length: n }, () => '1').join(',')}) LIMIT 1`;
  const tokensFor = (n: number) => 4 + 3 + 2 * n - 1 + 1 + 2 + 1; // SELECT id FROM orders | WHERE id IN | ( 1 , 1 ... ) | LIMIT 1
  const fit = (target: number) => {
    let n = 1;
    while (tokensFor(n) < target) n++;
    return n;
  };
  const at5000 = fit(5000);
  assert.equal(tokensFor(at5000), 5000);
  assert.ok(checkReadOnly(nums(at5000), base).ok, 'exactly 5000 tokens');
  assert.match(problemsOf(nums(at5000 + 1), base), /more than 5000 tokens/);
  // joins: 5 allowed, 6 not
  const join = (n: number) => `SELECT a.id FROM orders a ${Array.from({ length: n }, (_, i) => `JOIN orders b${i} ON b${i}.id = a.id`).join(' ')} LIMIT 1`;
  assert.equal(accepted(join(5), base).joins, 5);
  assert.match(problemsOf(join(6), base), /more than 5 joins/);
  assert.match(problemsOf(join(2), { ...base, maxJoins: 1 }), /more than 1 joins/);
  assert.ok(checkReadOnly(join(2), { ...base, maxJoins: 2 }).ok);
  // tables: 8 allowed, 9 not
  const many = (n: number) => `SELECT a.id FROM t0 a ${Array.from({ length: n - 1 }, (_, i) => `JOIN t${i + 1} ON 1 = 1`).join(' ')} LIMIT 1`;
  const names = Array.from({ length: 12 }, (_, i) => `t${i}`);
  assert.ok(checkReadOnly(many(8), { tables: names, maxJoins: 20 }).ok);
  assert.match(problemsOf(many(9), { tables: names, maxJoins: 20 }), /more than 8 tables/);
  assert.match(problemsOf(many(3), { tables: names, maxTables: 2 }), /more than 2 tables/);
  // subquery depth: 3 allowed, 4 not
  const nest = (n: number) => `SELECT id FROM orders ${'WHERE id IN (SELECT id FROM orders '.repeat(n)}${')'.repeat(n)} LIMIT 1`;
  assert.equal(accepted(nest(3), base).subqueryDepth, 3);
  assert.match(problemsOf(nest(4), base), /nested more than 3 deep/);
  assert.match(problemsOf(nest(2), { ...base, maxSubqueryDepth: 1 }), /nested more than 1 deep/);
  // limit and offset defaults
  assert.ok(checkReadOnly('SELECT id FROM orders LIMIT 1000', base).ok);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 1001', base), /LIMIT 1001 is more than 1000/);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 11', { ...base, maxLimit: 10 }), /LIMIT 11 is more than 10/);
  assert.ok(checkReadOnly('SELECT id FROM orders LIMIT 1 OFFSET 100000', base).ok);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 1 OFFSET 100001', base), /OFFSET 100001 is more than 100000/);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 1 OFFSET 11', { ...base, maxOffset: 10 }), /OFFSET 11 is more than 10/);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 10, 5 OFFSET 11', { ...base, maxOffset: 10 }), /./);
  assert.match(problemsOf('SELECT id FROM orders LIMIT 11, 5', { ...base, maxOffset: 10 }), /OFFSET 11 is more than 10/, 'MySQL form carries the offset first');
  assert.ok(checkReadOnly('SELECT id FROM orders LIMIT 0', base).ok, 'LIMIT 0 reads nothing');
});

// ---------------------------------------------------------------------------------------------------------------
// Builder: exact output for every operator and clause, and the reason given for every refusal.

const sel = (spec: Parameters<typeof selectSql>[0], o: Parameters<typeof selectSql>[2] = {}) => selectSql(spec, cols, o);
const msg = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof SqlError, String(e));
    return (e as Error).message;
  }
  assert.fail('did not throw');
};

test('every comparison operator is written as its SQL form with one parameter', () => {
  const pairs: [string, string][] = [['=', '='], ['!=', '<>'], ['<', '<'], ['<=', '<='], ['>', '>'], ['>=', '>=']];
  for (const [op, sql] of pairs) {
    const b = sel({ from: 'orders', columns: ['id'], where: { column: 'total', op: op as '=', value: 5 } });
    assert.equal(b.text, `SELECT "orders"."id" FROM "orders" WHERE "orders"."total" ${sql} $1 LIMIT $2`);
    assert.deepEqual(b.params, [5, 100]);
    const h = sel({ from: 'orders', columns: [{ fn: 'count' }], having: { fn: 'count', op: op as '=', value: 2 } });
    assert.match(h.text, new RegExp(`HAVING COUNT\\(\\*\\) ${sql} \\$1 LIMIT`));
  }
  assert.equal(sel({ from: 'customers', columns: ['id'], where: { column: 'vip', op: '=', value: true } }).params[0], true);
  assert.match(sel({ from: 'customers', columns: ['id'], where: { column: 'vip', op: '!=', value: false } }).text, /"vip" <> \$1/);
  assert.match(msg(() => sel({ from: 'customers', where: { column: 'vip', op: '<=', value: true } })), /customers\.vip is true or false; it only compares with = and !=/);
  assert.match(msg(() => sel({ from: 'customers', where: { column: 'vip', op: '=', value: 'yes' } })), /customers\.vip is true or false/);
});

test('null checks, lists, ranges and grouping of conditions', () => {
  const t = (where: Parameters<typeof selectSql>[0]['where'], rest: string, params: unknown[] = [], dialect: 'pg' | 'mysql' = 'pg') => {
    const b = sel({ from: 'orders', columns: ['id'], where: where! }, { dialect });
    assert.equal(b.text, `SELECT ${dialect === 'pg' ? '"orders"."id" FROM "orders"' : '`orders`.`id` FROM `orders`'} WHERE ${rest}`);
    assert.deepEqual(b.params, [...params, 100]);
  };
  t({ column: 'status', op: 'isNull' }, '"orders"."status" IS NULL LIMIT $1');
  t({ column: 'status', op: 'notNull' }, '"orders"."status" IS NOT NULL LIMIT $1');
  t({ column: 'id', op: 'in', value: [1, 2] }, '"orders"."id" IN ($1, $2) LIMIT $3', [1, 2]);
  t({ column: 'id', op: 'notIn', value: [1, 2] }, '"orders"."id" NOT IN ($1, $2) LIMIT $3', [1, 2]);
  t({ column: 'total', op: 'between', value: [1, 9] }, '"orders"."total" BETWEEN $1 AND $2 LIMIT $3', [1, 9]);
  t({ column: 'status', op: 'startsWith', value: 'a_b' }, '"orders"."status" ILIKE $1 ESCAPE \'\\\' LIMIT $2', ['a\\_b%']);
  t({ or: [{ column: 'id', op: '=', value: 1 }, { column: 'id', op: '=', value: 2 }] }, '("orders"."id" = $1 OR "orders"."id" = $2) LIMIT $3', [1, 2]);
  t({ not: { column: 'id', op: '=', value: 1 } }, '(NOT "orders"."id" = $1) LIMIT $2', [1]);
  t({ and: [{ column: 'id', op: '=', value: 1 }, { or: [{ column: 'id', op: '=', value: 2 }, { column: 'id', op: '=', value: 3 }] }] }, '("orders"."id" = $1 AND ("orders"."id" = $2 OR "orders"."id" = $3)) LIMIT $4', [1, 2, 3]);
  t({ column: 'id', op: 'in', value: [1, 2] }, '`orders`.`id` IN (?, ?) LIMIT ?', [1, 2], 'mysql');
  assert.match(sel({ from: 'orders', columns: ['id'], where: { column: 'status', op: 'contains', value: 'x' } }, { dialect: 'sqlite' }).text, /"status" LIKE \? ESCAPE/);
});

test('every refusal says why', () => {
  const w = (where: unknown) => msg(() => sel({ from: 'orders', where: where as never }));
  assert.match(w({ column: 'id', op: 'bogus', value: 1 }), /unknown operator "bogus"/);
  assert.match(w({ column: 'id', op: 'in', value: 5 }), /in needs a list of 1 to 500 values/);
  assert.match(w({ column: 'id', op: 'notIn', value: [] }), /notIn needs a list of 1 to 500 values/);
  assert.match(w({ column: 'id', op: 'in', value: Array.from({ length: 501 }, () => 1) }), /1 to 500/);
  assert.doesNotMatch(String(msg(() => sel({ from: 'orders', where: { column: 'id', op: 'in', value: [1, 2, 3] } }, { maxIn: 2 }))), /500/);
  assert.match(w({ column: 'total', op: 'between', value: [1] }), /between needs two values/);
  assert.match(w({ column: 'total', op: 'between', value: [1, 2, 3] }), /between needs two values/);
  assert.match(msg(() => sel({ from: 'customers', where: { column: 'vip', op: 'between', value: [true, false] } })), /customers\.vip is true or false; between does not apply/);
  assert.match(w({ and: [] }), /and and or need at least one condition/);
  assert.match(w({ or: [] }), /and and or need at least one condition/);
  assert.match(w({}), /a condition names a column, an operator and a value/);
  assert.match(w({ column: 'id' }), /a condition needs an operator/);
  assert.match(w({ column: 'id', op: '=', value: 'x' }), /orders\.id is a number; "x" is not/);
  assert.match(w({ column: 'id', op: '=', value: Number.POSITIVE_INFINITY }), /is a number/);
  assert.match(w({ column: 'status', op: '=', value: 5 }), /orders\.status is text/);
  assert.match(w({ column: 'status', op: '=', value: 'a'.repeat(10_001) }), /orders\.status is longer than 10000 characters/);
  assert.match(w({ column: 'status', op: '=', value: `a${NUL}` }), /orders\.status contains a null character/);
  assert.match(w({ column: 'a.b.c', op: '=', value: 1 }), /column "a\.b\.c" is not a column/);
  assert.match(w({ column: 'a.', op: '=', value: 1 }), /is not a column/);
  assert.match(w({ column: '.a', op: '=', value: 1 }), /is not a column/);
  assert.match(w({ column: 'users.id', op: '=', value: 1 }), /column users\.id: users is not in this query/);
  assert.match(w({ column: 'orders.nope', op: '=', value: 1 }), /orders has no column "nope"/);
  assert.match(w({ column: 'nope', op: '=', value: 1 }), /column "nope" is not a column of orders/);
  assert.match(w({ column: 'orders.constructor', op: '=', value: 1 }), /orders has no column/);
  assert.match(w({ column: 'toString', op: '=', value: 1 }), /is not a column of orders/);
  assert.match(msg(() => sel({ from: 'orders', columns: ['customers.id'] })), /column customers\.id: customers is not in this query/);
  assert.match(msg(() => sel({ from: 'customers', where: { column: 'email', op: '=', value: 'a' } })), /customers\.email is sensitive and cannot be used here/);
  assert.match(msg(() => sel({ from: 'users' })), /there is no table "users"; the tables are customers, orders/);
  assert.match(msg(() => sel({ from: 'orders', where: { column: 'id', op: '=', value: 1 } }, { maxConditions: 0 })), /at most 0 conditions/);
  const deep = (n: number): unknown => (n === 0 ? { column: 'id', op: '=', value: 1 } : { not: deep(n - 1) });
  assert.match(w(deep(9)), /nested too deeply/);
  assert.doesNotThrow(() => sel({ from: 'orders', where: deep(8) as never }));
  assert.match(msg(() => sel({ from: 'orders', where: { and: Array.from({ length: 51 }, () => ({ column: 'id', op: '=' as const, value: 1 })) } })), /at most 50 conditions/);
  assert.doesNotThrow(() => sel({ from: 'orders', where: { and: Array.from({ length: 49 }, () => ({ column: 'id', op: '=' as const, value: 1 })) } }));
});

test('select shapes: aggregates, default names, distinct, joins, order, limit and offset', () => {
  const b = sel({ from: 'orders', distinct: true, columns: [{ fn: 'count' }, { fn: 'count', column: '*', as: 'n' }, { fn: 'count', column: 'status', distinct: true }, { fn: 'min', column: 'orders.total' }, { fn: 'max', column: 'total', as: 'top' }, { fn: 'avg', column: 'total' }, { fn: 'sum', column: 'total', distinct: false }] });
  assert.equal(b.text, 'SELECT DISTINCT COUNT(*) AS "count", COUNT(*) AS "n", COUNT(DISTINCT "orders"."status") AS "count_status", MIN("orders"."total") AS "min_total", MAX("orders"."total") AS "top", AVG("orders"."total") AS "avg_total", SUM("orders"."total") AS "sum_total" FROM "orders" LIMIT $1');
  const g = sel({ from: 'orders', columns: ['status', { fn: 'count' }], groupBy: ['orders.status'], orderBy: [{ column: 'status' }, { column: 'count', dir: 'desc' }], limit: 7, offset: 14 });
  assert.equal(g.text, 'SELECT "orders"."status", COUNT(*) AS "count" FROM "orders" GROUP BY "orders"."status" ORDER BY "orders"."status" ASC, "count" DESC LIMIT $1 OFFSET $2');
  assert.deepEqual(g.params, [7, 14]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'], offset: 0 }).params, [100, 0]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'] }, { defaultLimit: 7 }).params, [7]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'], limit: 500 }, { maxLimit: 500 }).params, [500]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'], limit: 1 }).params, [1]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'], offset: 100_000 }).params, [100, 100_000]);
  const j = sel({ from: 'orders', columns: ['orders.id', 'customers.name'], joins: [{ table: 'customers', on: ['customers.id', 'orders.customer_id'], type: 'left' }] });
  assert.match(j.text, /FROM "orders" LEFT JOIN "customers" ON "customers"\."id" = "orders"\."customer_id" LIMIT/);
  assert.match(sel({ from: 'orders', columns: ['orders.id'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'], type: 'inner' }] }).text, /INNER JOIN "customers"/);
  const all = sel({ from: 'customers' });
  assert.equal(all.text, 'SELECT "customers"."id", "customers"."name", "customers"."created", "customers"."vip" FROM "customers" LIMIT $1');
  assert.equal(sel({ from: 'customers' }, { allowSensitive: true }).text.includes('"email"'), true);
  assert.match(sel({ from: 'orders', columns: [{ fn: 'sum', column: 'total' }], having: { fn: 'sum', column: 'total', op: '>=', value: 3 } }).text, /HAVING SUM\("orders"\."total"\) >= \$1/);
  assert.match(sel({ from: 'orders', columns: [{ fn: 'count' }], having: { fn: 'count', column: '*', op: '<', value: 3 } }).text, /HAVING COUNT\(\*\) < \$1/);
  assert.deepEqual(sel({ from: 'orders', columns: [{ fn: 'count' }], having: { fn: 'count', op: '<', value: 3 } }).params, [3, 100]);
  assert.deepEqual(sel({ from: 'orders', where: { column: 'id', op: '=', value: 1 }, columns: [{ fn: 'count' }], having: { fn: 'count', op: '<', value: 3 }, limit: 4 }).params, [1, 3, 4]);
});

test('select refusals say why', () => {
  assert.match(msg(() => sel({ from: 'orders', limit: 0 })), /limit is a whole number from 1 to 1000/);
  assert.match(msg(() => sel({ from: 'orders', limit: 11 }, { maxLimit: 10 })), /limit is a whole number from 1 to 10/);
  assert.match(msg(() => sel({ from: 'orders', limit: '5' as never })), /limit is a whole number/);
  assert.match(msg(() => sel({ from: 'orders', offset: 100_001 })), /offset is a whole number from 0 to 100000/);
  assert.match(msg(() => sel({ from: 'orders', offset: 11 }, { maxOffset: 10 })), /from 0 to 10/);
  assert.match(msg(() => sel({ from: 'orders', offset: 1.5 })), /offset is a whole number/);
  assert.match(msg(() => sel({ from: 'orders', columns: [{ fn: 'sum' }] })), /sum needs a column/);
  assert.match(msg(() => sel({ from: 'orders', columns: [{ fn: 'avg', column: '*' }] })), /avg needs a column/);
  assert.match(msg(() => sel({ from: 'orders', columns: [{ fn: 'drop' as never }] })), /unknown function "drop"/);
  assert.match(msg(() => sel({ from: 'orders', columns: [{ fn: 'avg', column: 'status' }] })), /avg needs a number column; orders\.status is string/);
  assert.match(msg(() => sel({ from: 'orders', columns: [{ fn: 'count', as: 'a b' }] })), /"a b" is not a name for a result column/);
  assert.match(msg(() => sel({ from: 'orders', columns: [{ fn: 'count' }, { fn: 'count' }] })), /two result columns are called count/);
  assert.match(msg(() => sel({ from: 'orders', columns: Array.from({ length: 101 }, () => 'id') })), /at most 100 columns/);
  assert.match(msg(() => sel({ from: 'orders', columns: ['status', { fn: 'count' }], groupBy: ['id'] })), /status is selected next to an aggregate, so it must be in groupBy/);
  assert.match(msg(() => sel({ from: 'orders', columns: ['id'], groupBy: ['nope'] })), /group column "nope" is not a column/);
  assert.match(msg(() => sel({ from: 'orders', columns: ['id'], orderBy: [{ column: 'nope' }] })), /order column "nope" is not a column/);
  assert.match(msg(() => sel({ from: 'orders', orderBy: [{ column: 'id', dir: 'up' as never }] })), /order is asc or desc/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'count', op: 'in' as never, value: 1 } })), /having needs an aggregate and a comparison/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'drop' as never, op: '>', value: 1 } })), /having needs an aggregate and a comparison/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'count', op: '>', value: '1' as never } })), /having compares with a number/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'count', op: '>', value: Number.NaN } })), /having compares with a number/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'sum', op: '>', value: 1 } })), /sum needs a column/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'sum', column: 'status', op: '>', value: 1 } })), /sum needs a number column/);
  assert.match(msg(() => sel({ from: 'orders', having: { fn: 'count', column: 'nope', op: '>', value: 1 } })), /column "nope" is not a column/);
  const j = (joins: unknown, o = {}) => msg(() => sel({ from: 'orders', joins: joins as never }, o));
  assert.match(j([{ table: 'orders', on: ['orders.id', 'orders.id'] }]), /orders is already in the query/);
  assert.match(j([{ table: 'customers', on: ['orders.id'] }]), /a join says which two columns match/);
  assert.match(j([{ table: 'customers', on: ['orders.id', 'orders.customer_id'] }]), /a join on customers matches a column of customers with a column of a table already in the query/);
  assert.match(j([{ table: 'customers', on: ['customers.id', 'customers.vip'] }]), /a join on customers matches/);
  assert.match(j([{ table: 'customers', on: ['orders.customer_id', 'customers.id'], type: 'cross' }]), /a join is inner or left/);
  assert.match(j([{ table: 'customers', on: ['orders.customer_id', 'customers.email'] }]), /sensitive/);
  assert.match(j([{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }, { table: 'orders', on: ['orders.id', 'customers.id'] }], { maxJoins: 1 }), /at most 1 joins/);
  assert.match(j([{ table: 'customers', on: ['orders.status', 'customers.id'] }]), /orders\.status \(string\) and customers\.id \(number\) are not the same kind of value/);
  assert.match(j([{ table: 'nope', on: ['a.b', 'c.d'] }]), /there is no table "nope"/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: ['id'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }] }, cols, { maxJoins: 0 })), /at most 0 joins/);
});

test('writes: exact text, nulls, writable lists and refusals', () => {
  const i = insertSql('customers', { name: 'a', created: '2026-03-01', vip: false }, cols, { dialect: 'mysql' });
  assert.equal(i.text, 'INSERT INTO `customers` (`name`, `created`, `vip`) VALUES (?, ?, ?)');
  assert.deepEqual(i.params, ['a', '2026-03-01', false]);
  assert.deepEqual(insertSql('orders', { status: null, total: 1 }, cols).params, [null, 1]);
  assert.equal(insertSql('orders', { status: null, total: 1 }, cols).text, 'INSERT INTO "orders" ("status", "total") VALUES ($1, $2)');
  const u = updateSql('orders', { status: null, total: 2 }, { and: [{ column: 'id', op: '>', value: 1 }, { column: 'status', op: 'isNull' }] }, cols, { dialect: 'sqlite' });
  assert.equal(u.text, 'UPDATE "orders" SET "status" = ?, "total" = ? WHERE ("orders"."id" > ? AND "orders"."status" IS NULL)');
  assert.deepEqual(u.params, [null, 2, 1]);
  assert.equal(deleteSql('customers', { column: 'name', op: 'contains', value: 'x' }, cols, { dialect: 'mysql' }).text, "DELETE FROM `customers` WHERE `customers`.`name` LIKE ? ESCAPE '\\\\'");
  assert.equal(insertSql('customers', { email: 'a' }, cols, { allowSensitive: true }).text, 'INSERT INTO "customers" ("email") VALUES ($1)');
  assert.equal(insertSql('orders', { total: 1 }, cols, { writable: ['total'] }).params[0], 1);
  assert.match(msg(() => insertSql('users', { a: 1 }, cols)), /there is no table "users"/);
  assert.match(msg(() => insertSql('orders', {}, cols)), /an insert has 1 to 100 columns/);
  assert.match(msg(() => insertSql('orders', Object.fromEntries(Array.from({ length: 101 }, (_, k) => [`c${k}`, 1])), cols)), /an insert has 1 to 100 columns/);
  assert.match(msg(() => insertSql('orders', { nope: 1 }, cols)), /orders\.nope cannot be written/);
  assert.match(msg(() => insertSql('orders', { total: 'x' }, cols)), /orders\.total is a number/);
  assert.match(msg(() => insertSql('orders', { total: 1 }, cols, { writable: ['status'] })), /orders\.total cannot be written/);
  assert.match(msg(() => updateSql('orders', {}, { column: 'id', op: '=', value: 1 }, cols)), /an update sets 1 to 100 columns/);
  assert.match(msg(() => updateSql('orders', { total: 1 }, undefined as never, cols)), /an update needs a condition/);
  assert.match(msg(() => deleteSql('orders', undefined as never, cols)), /a delete needs a condition/);
  assert.match(msg(() => deleteSql('users', { column: 'id', op: '=', value: 1 }, cols)), /there is no table/);
  assert.match(msg(() => updateSql('orders', { total: 1 }, { column: 'id', op: '=', value: 1 }, cols, { maxConditions: 0 })), /at most 0 conditions/);
});

test('plan to SQL, placeholder bookkeeping and the SQL error types', () => {
  const b = planToSql({ from: 'orders', where: [], limit: 3 } as never, cols);
  assert.equal(b.text, 'SELECT "orders"."id", "orders"."customer_id", "orders"."total", "orders"."status" FROM "orders" LIMIT $1');
  const c = planToSql({ from: 'orders', where: [{ field: 'id', op: '>', value: 1 }], order: { field: 'id', desc: false }, limit: 3, select: ['id', 'total'] } as never, cols);
  assert.equal(c.text, 'SELECT "orders"."id", "orders"."total" FROM "orders" WHERE ("orders"."id" > $1) ORDER BY "orders"."id" ASC LIMIT $2');
  assert.ok(placeholdersMatch({ text: 'SELECT "a?" FROM t WHERE x = $1 AND y = \'$9\'', params: [1] }));
  assert.ok(!placeholdersMatch({ text: 'SELECT 1 WHERE x = $2', params: [1] }));
  assert.ok(!placeholdersMatch({ text: 'SELECT 1 WHERE x = $1 AND y = $1', params: [1, 2] }));
  assert.ok(!placeholdersMatch({ text: 'SELECT 1 WHERE x = $1 AND y = ?', params: [1] }));
  assert.ok(!placeholdersMatch({ text: 'SELECT 1 WHERE x = $1', params: [1, 2] }));
  assert.ok(placeholdersMatch({ text: 'SELECT `a?` FROM t WHERE x = ? AND y = \'?\' AND z = "?"', params: [1] }, 'mysql'));
  assert.ok(!placeholdersMatch({ text: 'SELECT 1 WHERE x = ? AND y = $1', params: [1, 2] }, 'sqlite'));
  assert.ok(!placeholdersMatch({ text: 'SELECT 1 WHERE x = ?', params: [] }, 'mysql'));
  const e = new UnsafeSql(['a', 'b']);
  assert.equal(e.message, 'this SQL is not allowed: a; b');
  assert.deepEqual(e.problems, ['a', 'b']);
  assert.ok(e instanceof Error);
  assert.equal(new SqlError('why').message, 'why');
  assert.throws(() => assertReadOnly('DROP TABLE x', policy), /this SQL is not allowed: only SELECT is allowed, not "DROP"; DROP is not allowed/);
  assert.equal(assertReadOnly('SELECT id FROM orders LIMIT 1', policy).ok, true);
  const pf = policyFor(cols, { maxLimit: 7 });
  assert.deepEqual(pf.tables, ['customers', 'orders']);
  assert.deepEqual(pf.deniedColumns, ['email']);
  assert.equal(pf.maxLimit, 7);
});

// ---------------------------------------------------------------------------------------------------------------
// Checker: what is said for each kind of refusal, and what the tokenizer lets through.

test('each tokenizer refusal gives its own reason', () => {
  const why = (q: string, re: RegExp, p = policy) => assert.match(problemsOf(q, p), re, q);
  why('SELECT id FROM orders LIMIT 1 -- x', /comments are not allowed/);
  why('SELECT id FROM orders LIMIT 1 # x', /comments are not allowed/);
  why('SELECT id FROM orders LIMIT 1 /* x */', /comments are not allowed/);
  why('SELECT total -- \n FROM orders LIMIT 1', /comments are not allowed/);
  why('SELECT total*-/*x*/1 FROM orders LIMIT 1', /comments are not allowed/);
  why('SELECT total +-- 1 FROM orders LIMIT 1', /comments are not allowed/);
  why("SELECT id FROM orders WHERE status = 'abc LIMIT 1", /a string is not closed/);
  why('SELECT "id FROM orders LIMIT 1', /a quoted name is not closed/);
  why('SELECT `id FROM orders LIMIT 1', /a quoted name is not closed/);
  why("SELECT id FROM orders WHERE status = 'a\\b' LIMIT 1", /a backslash in a string/);
  why(`SELECT id FROM orders WHERE status = 'a${NUL}b' LIMIT 1`, /null characters are not allowed/);
  why(`SELECT id FROM orders LIMIT 1${NUL}`, /control characters are not allowed/);
  why('SELECT id FROM orders LIMIT 1\u007f', /control characters are not allowed/);
  why('SELECT id FROM orders\u000b LIMIT 1', /control characters are not allowed/);
  why('SELECT id FROM ordersé LIMIT 1', /only plain ASCII is allowed outside quotes/);
  why('SELECT "é" FROM orders LIMIT 1', /only plain ASCII is allowed in a quoted name/);
  why('SELECT "a\\b" FROM orders LIMIT 1', /a backslash in a quoted name/);
  why('SELECT [id] FROM orders LIMIT 1', /bracketed names are not allowed/);
  why('SELECT $$x$$ FROM orders LIMIT 1', /dollar quoting is not allowed/);
  why('SELECT $tag$x$tag$ FROM orders LIMIT 1', /dollar quoting is not allowed/);
  why('SELECT id FROM orders WHERE id = @x LIMIT 1', /variables \(@\) are not allowed/);
  why('SELECT id FROM orders WHERE id = :x LIMIT 1', /assignment and named parameters \(:\) are not allowed/);
  why('SELECT id FROM orders WHERE id := 1 LIMIT 1', /assignment and named parameters/);
  why('SELECT id FROM orders \\ LIMIT 1', /a backslash outside a string is not allowed/);
  why('SELECT id FROM orders WHERE id = {x} LIMIT 1', /the character "\{" is not allowed/);
  why("SELECT E'x' FROM orders LIMIT 1", /prefixed strings/);
  why('SELECT U&"x" FROM orders LIMIT 1', /Unicode-escaped names and strings \(U&\)/);
  why('SELECT 1; SELECT 2', /more than one statement/);
  why('', /there is no SQL/);
  why(';', /only SELECT is allowed, not nothing/);
  why('   ', /there is no SQL/);
  why('SELECT (id FROM orders LIMIT 1', /a parenthesis is not closed/);
  why('SELECT id) FROM orders LIMIT 1', /a closing parenthesis has no opening one/);
  why(5 as never, /the SQL must be text/);
  why('INSERT INTO orders VALUES (1)', /only SELECT is allowed, not "INSERT"/);
  why('VALUES (1) LIMIT 1', /^$/);
  // allowed pieces of text
  for (const q of ["SELECT id FROM orders WHERE status = 'it''s' LIMIT 1", 'SELECT id FROM orders WHERE total > 1.5e3 AND total < .5 AND id = 0x1F LIMIT 1', 'SELECT id::text FROM orders LIMIT 1', 'SELECT id FROM orders WHERE a$b = 1 LIMIT 1', "SELECT \"it\"\"s\" FROM orders LIMIT 1", 'SELECT id FROM orders WHERE id = $1 AND status = $2 LIMIT $3', 'SELECT id FROM orders WHERE total >= -1 AND total <> 2 AND total != 3 AND (id % 2) = 1 LIMIT 1', "SELECT id FROM orders WHERE status = 'café' LIMIT 1", 'SELECT 1 LIMIT 1', 'SELECT id FROM orders LIMIT 1 ;', 'VALUES (1), (2) LIMIT 2']) accepted(q);
  // a semicolon is only a terminator at the end
  assert.deepEqual(checkReadOnly('SELECT id FROM orders LIMIT 1;', policy).problems, []);
  assert.deepEqual(checkReadOnly(';SELECT id FROM orders LIMIT 1', policy).ok, false);
});

test('checker reasons for names, functions, joins and clauses', () => {
  const why = (q: string, re: RegExp, p = policy) => assert.match(problemsOf(q, p), re, q);
  why('SELECT id FROM orders LIMIT 1 FOR SHARE', /locking clauses are not allowed/);
  why('SELECT id FROM orders LIMIT 1 FOR NO KEY UPDATE', /locking clauses are not allowed/);
  why('SELECT id FROM orders LIMIT 1 FOR KEY SHARE', /locking clauses are not allowed/);
  assert.doesNotMatch(problemsOf("SELECT id FROM orders WHERE status = 'a' LIMIT 1 FOR x"), /locking/);
  why('SELECT a.id FROM orders a CROSS JOIN orders b LIMIT 1', /cross joins are not allowed/);
  assert.ok(checkReadOnly('SELECT a.id FROM orders a CROSS JOIN orders b LIMIT 1', { ...policy, allowCrossJoin: true }).ok);
  why('SELECT id FROM orders, customers LIMIT 1', /a comma between tables is a cross join; write JOIN \.\.\. ON/);
  assert.ok(checkReadOnly('SELECT o.id FROM orders o, customers c LIMIT 1', { ...policy, allowCrossJoin: true }).ok);
  assert.equal(checkReadOnly('SELECT o.id FROM orders o, customers c LIMIT 1', { ...policy, allowCrossJoin: true }).joins, 1);
  why('SELECT id FROM orders LIMIT 1 UNION SELECT 2 WITH x', /WITH is only allowed at the start/);
  assert.equal(refused('SELECT id FROM orders WHERE id IN (WITH x AS (SELECT 1) SELECT id FROM x) LIMIT 1'), true, 'a nested WITH is not understood, so it is refused');
  why('SELECT id FROM orders WHERE id = 1 LIMIT 1 WITH', /WITH is only allowed at the start/);
  why('SELECT public.f(id) FROM orders LIMIT 1', /the qualified function public\.f is not allowed/);
  why('SELECT pg_catalog.lower(id) FROM orders LIMIT 1', /the qualified function pg_catalog\.lower is not allowed/);
  why('SELECT "lower"(id) FROM orders LIMIT 1', /a quoted function name \(lower\) is not allowed/);
  why('SELECT id FROM generate_series(1, 2) LIMIT 1', /a function in FROM \(generate_series\) is not allowed/);
  why('SELECT id FROM orders JOIN lower(x) ON 1 = 1 LIMIT 1', /a function in FROM \(lower\) is not allowed/);
  why('SELECT id FROM pg_catalog.generate_series(1, 2) LIMIT 1', /qualified function pg_catalog\.generate_series is not allowed/);
  why('SELECT id FROM public.orders LIMIT 1', /the table "public\.orders" is not allowed/);
  why('SELECT id FROM orders LIMIT 1 INTO x', /INTO is not allowed/);
  why('WITH', /a WITH clause names each query/);
  why('WITH 5 AS (SELECT 1) SELECT 1 LIMIT 1', /a WITH clause names each query/);
  why('WITH a (SELECT 1) SELECT 1 LIMIT 1', /a WITH query needs AS/);
  why('WITH a AS SELECT 1', /a WITH query is written in parentheses/);
  why('WITH a AS NOT MATERIALIZED SELECT 1', /a WITH query is written in parentheses/);
  accepted('WITH a AS NOT MATERIALIZED (SELECT id FROM orders) SELECT id FROM a LIMIT 1');
  accepted('WITH a AS MATERIALIZED (SELECT id FROM orders) SELECT id FROM a LIMIT 1');
  accepted('WITH "a" AS (SELECT id FROM orders) SELECT id FROM "a" LIMIT 1');
  accepted('WITH A AS (SELECT id FROM orders) SELECT id FROM a LIMIT 1');
  accepted('WITH RECURSIVE a AS (SELECT id FROM orders), b AS (SELECT id FROM a) SELECT id FROM b LIMIT 1');
  const withs = checkReadOnly('WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a) SELECT id FROM b LIMIT 1', policy);
  assert.deepEqual(withs.tables, ['orders', 'a', 'b']);
  why('SELECT id FROM orders WHERE "EMAIL" = 1 LIMIT 1', /the column EMAIL may not be used/);
  why('SELECT id FROM orders WHERE Email = 1 LIMIT 1', /the column email may not be used/);
  why('SELECT id FROM orders WHERE x LIKE 1 LIMIT 5, 5 5', /./);
  why('SELECT id FROM orders LIMIT x', /LIMIT must be a whole number/);
  why('SELECT id FROM orders LIMIT 1 OFFSET x', /OFFSET must be a whole number/);
  why('SELECT id FROM orders LIMIT 1 OFFSET 5 5', /OFFSET must be a whole number or a parameter, followed by nothing but ROWS or LIMIT/);
  why('SELECT id FROM orders LIMIT 5 5', /LIMIT must be a whole number or a parameter, followed by nothing but OFFSET/);
  why('SELECT id FROM orders', /a LIMIT is required/);
  why('SELECT id FROM orders LIMIT 1000000', /LIMIT 1000000 is more than 500/);
  assert.equal(checkReadOnly('SELECT id FROM orders LIMIT 10, 20', policy).limit, 20);
  assert.equal(checkReadOnly('SELECT id FROM orders', policy).limit, undefined);
  assert.equal(checkReadOnly('SELECT id FROM orders LIMIT 1', { ...policy, requireLimit: true }).limit, 1);
  const c = checkReadOnly('SELECT lower(status), count(*) FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id IN (SELECT id FROM orders) LIMIT 5', policy);
  assert.deepEqual({ tables: c.tables, functions: c.functions, joins: c.joins, subqueryDepth: c.subqueryDepth, limit: c.limit }, { tables: ['orders', 'customers'], functions: ['lower', 'count'], joins: 1, subqueryDepth: 1, limit: 5 });
  assert.equal(checkReadOnly('SELECT x FROM (SELECT id x FROM orders) t, orders LIMIT 1', { ...policy, allowCrossJoin: true }).joins, 1);
  accepted('SELECT id FROM orders UNION ALL SELECT id FROM customers LIMIT 1');
  accepted('SELECT id FROM orders o WHERE EXISTS (SELECT 1 FROM customers c WHERE c.id = o.customer_id) LIMIT 1');
  accepted('SELECT id, CASE WHEN total > 1 THEN 1 ELSE 0 END FROM orders LIMIT 1');
  accepted('SELECT id FROM orders WHERE total IS NOT NULL AND status NOT LIKE \'a%\' AND id NOT IN (1, 2) AND total BETWEEN 1 AND 2 LIMIT 1');
  accepted('SELECT id FROM orders ORDER BY id DESC NULLS LAST LIMIT 1');
  accepted('SELECT id FROM orders GROUP BY id HAVING count(*) > 1 LIMIT 1');
  accepted('SELECT row_number() OVER (PARTITION BY status ORDER BY id) FROM orders LIMIT 1');
  accepted('SELECT count(DISTINCT id) FROM orders LIMIT 1');
  accepted('SELECT DISTINCT status FROM orders LIMIT 1');
  accepted('SELECT id FROM orders WHERE created > now() LIMIT 1');
});

test('checkExplain reads cost, rows and scans from an EXPLAIN result', () => {
  const plan = (p: object) => [{ Plan: p }];
  assert.deepEqual(checkExplain(plan({ 'Total Cost': 10, 'Plan Rows': 5 }), {}), []);
  assert.deepEqual(checkExplain({ Plan: { 'Total Cost': 10, 'Plan Rows': 5 } }, { maxTotalCost: 10, maxRows: 5 }), [], 'at the cap is within it');
  assert.deepEqual(checkExplain(plan({ 'Total Cost': 11, 'Plan Rows': 6 }), { maxTotalCost: 10, maxRows: 5 }), ['the estimated cost 11 is more than 10', 'the estimated 6 rows are more than 5']);
  const seq = plan({ 'Node Type': 'Limit', 'Total Cost': 1, 'Plan Rows': 1, Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'orders', 'Plan Rows': 101, Plans: [] }, { 'Node Type': 'Index Scan', 'Relation Name': 'x', 'Plan Rows': 9999 }, { 'Node Type': 'Seq Scan', 'Plan Rows': 100 }, { 'Node Type': 'Seq Scan' }, null, 7] });
  assert.deepEqual(checkExplain(seq, { maxSeqScanRows: 100 }), ['a sequential scan of orders reads an estimated 101 rows, more than 100']);
  assert.deepEqual(checkExplain(plan({ 'Node Type': 'Seq Scan', 'Total Cost': 1, 'Plan Rows': 500 }), { maxSeqScanRows: 100 }), ['a sequential scan of a table reads an estimated 500 rows, more than 100']);
  assert.deepEqual(checkExplain(seq, {}), []);
  assert.throws(() => checkExplain(null, {}), /not an EXPLAIN \(FORMAT JSON\) result/);
  assert.throws(() => checkExplain([], {}), /not an EXPLAIN/);
  assert.throws(() => checkExplain({ Plan: 5 }, {}), /not an EXPLAIN/);
  assert.throws(() => checkExplain(plan({ 'Plan Rows': 1 }), {}), /the plan has no Total Cost or Plan Rows/);
  assert.throws(() => checkExplain(plan({ 'Total Cost': 1 }), {}), /the plan has no Total Cost or Plan Rows/);
  assert.throws(() => checkExplain(plan({ 'Total Cost': Number.NaN, 'Plan Rows': 1 }), {}), /no Total Cost/);
  assert.throws(() => checkExplain(plan({ 'Total Cost': '1', 'Plan Rows': 1 }), {}), /no Total Cost/);
  let deep: object = { 'Total Cost': 1, 'Plan Rows': 1 };
  for (let i = 0; i < 64; i++) deep = { 'Total Cost': 1, 'Plan Rows': 1, Plans: [deep] };
  assert.doesNotThrow(() => checkExplain(plan(deep), {}));
  assert.throws(() => checkExplain(plan({ 'Total Cost': 1, 'Plan Rows': 1, Plans: [deep] }), {}), /nested too deeply/);
});

test('limitTo handles each placement', () => {
  assert.equal(limitTo('SELECT id FROM orders LIMIT 5;', 50), 'SELECT id FROM orders LIMIT 5');
  assert.equal(limitTo('SELECT id FROM orders ;  ', 50), 'SELECT id FROM orders LIMIT 50');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 50', 50), 'SELECT id FROM orders LIMIT 50');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 51', 50), 'SELECT id FROM orders LIMIT 50');
  assert.equal(limitTo('SELECT id FROM orders LIMIT 7, 5', 50), 'SELECT id FROM orders LIMIT 7, 5');
  assert.equal(limitTo('SELECT id FROM (SELECT id FROM orders LIMIT 9000) t', 50), 'SELECT id FROM (SELECT id FROM orders LIMIT 9000) t LIMIT 50');
  assert.equal(limitTo('SELECT id FROM orders OFFSET 3', 5), 'SELECT id FROM orders OFFSET 3 LIMIT 5');
  assert.equal(limitTo('SELECT id FROM orders limit 99 offset 3', 5), 'SELECT id FROM orders limit 5 offset 3');
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => limitTo('SELECT 1', bad), /the limit is a whole number of at least 1/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT x', 5), /the existing LIMIT is not a plain number/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 1.5', 5), /not a plain number/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT', 5), /not a plain number/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 5, 1e3', 5), /not a plain number/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 5 5', 5), /followed by more than an OFFSET/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 5, 6 OFFSET 1', 5), /followed by more than an OFFSET/);
  assert.throws(() => limitTo('SELECT id FROM orders LIMIT 5 LIMIT 6', 5), /more than one LIMIT/);
});

test('the default LIMIT never exceeds the largest allowed one', () => {
  assert.deepEqual(sel({ from: 'orders', columns: ['id'] }, { maxLimit: 10 }).params, [10]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'] }, { defaultLimit: 5000 }).params, [1000]);
  assert.deepEqual(sel({ from: 'orders', columns: ['id'] }, { defaultLimit: 7, maxLimit: 10 }).params, [7]);
  assert.deepEqual(insertSql('orders', { total: 1 }, cols, { maxLimit: 10 }).params, [1]);
});

test('a cap that is not a whole number is refused, not read as "no cap"', () => {
  for (const o of [{ maxLimit: Number.NaN }, { maxLimit: Infinity }, { maxLimit: -1 }, { maxLimit: 1.5 }, { maxIn: Number.NaN }, { maxOffset: -1 }, { maxConditions: Number.NaN }, { defaultLimit: -5 }, { maxLimit: '10' as unknown as number }]) {
    assert.throws(() => sel({ from: 'orders', columns: ['id'] }, o), SqlError, JSON.stringify(o));
    assert.throws(() => deleteSql('orders', { column: 'id', op: '=', value: 1 }, cols, o), SqlError, JSON.stringify(o));
  }
});

test('maxJoins is checked too', () => {
  assert.throws(() => sel({ from: 'orders', columns: ['id'] }, { maxJoins: Infinity }), SqlError);
  assert.throws(() => sel({ from: 'orders', columns: ['id'] }, { maxJoins: -1 }), SqlError);
});

test('only the boolean true allows sensitive columns', () => {
  assert.throws(() => sel({ from: 'customers', columns: ['email'] }, { allowSensitive: 'no' as unknown as boolean }), SqlError);
  assert.match(sel({ from: 'customers', columns: ['email'] }, { allowSensitive: true }).text, /"email"/);
});

// ---------------------------------------------------------------- survivors of the first gauge: builder

const items: Collection = { name: 'items', fields: { id: { type: 'number' }, order_id: { type: 'number' }, sku: { type: 'string' } } };
const cols3: Collection[] = [...cols, items];
const wide: Collection = { name: 'wide', fields: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`c${i}`, { type: 'number' as const }])) };
const LONG = 'q'.repeat(1000);

test('a name that is an object with a changing toString is never written', () => {
  let calls = 0;
  const sly = { toString: () => (++calls % 2 === 1 ? 'orders' : 'orders"; DROP TABLE x; --') } as unknown as string;
  const hostile: Collection[] = [{ name: sly, fields: { id: { type: 'number' } } }];
  assert.throws(() => selectSql({ from: sly, columns: ['id'] }, hostile), SqlError);
  assert.throws(() => selectSql({ from: sly }, hostile), SqlError);
  assert.throws(() => insertSql(sly, { id: 1 }, hostile), SqlError);
  assert.ok(msg(() => selectSql({ from: 'orders' }, [{ name: 'orders', fields: { [LONG]: { type: 'number' } } }])).length < 120, 'an unusable declared name is not echoed whole');
});

test('every refusal in the builder names its reason, and what it echoes of the input is bounded', () => {
  const on = (v: unknown, op: 'in' | '=' = '=') => selectSql({ from: 'customers', columns: ['id'], where: { column: 'created', op, value: v as never } }, cols);
  assert.match(msg(() => selectSql({ from: 'orders' }, cols, { dialect: 'oracle' as never })), /the dialect is pg, sqlite or mysql, not "oracle"/);
  assert.ok(msg(() => selectSql({ from: 'orders' }, cols, { dialect: LONG as never })).length < 120);
  assert.match(msg(() => selectSql({ from: 'orders' }, cols, { dialect: 5 as never })), /the dialect is pg, sqlite or mysql, not "5"/);
  assert.match(msg(() => selectSql({ from: 'orders', groupBy: [5 as never] }, cols)), /^group column must be a name/);
  assert.match(msg(() => selectSql({ from: 'orders', groupBy: 'id' as never }, cols)), /groupBy is a list of columns/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: 'id' as never }, cols)), /^columns is a list/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: [5 as never] }, cols)), /a column is a name or an aggregate/);
  assert.match(msg(() => selectSql({ from: 'orders', joins: 'x' as never }, cols)), /^joins is a list/);
  assert.match(msg(() => selectSql({ from: 'orders', joins: [5 as never] }, cols)), /a join names a table and the two columns that match/);
  assert.match(msg(() => selectSql({ from: 'orders', orderBy: 'id' as never }, cols)), /^orderBy is a list/);
  assert.match(msg(() => selectSql({ from: 'orders', orderBy: [{ dir: 'asc' } as never] }, cols)), /^an order names a column/);
  assert.match(msg(() => selectSql({ from: 'orders', orderBy: [5 as never] }, cols)), /^an order names a column/);
  assert.match(msg(() => selectSql(5 as never, cols)), /a select is described by an object/);
  assert.match(msg(() => selectSql(null as never, cols)), /a select is described by an object/);
  assert.match(msg(() => selectSql({ from: 'orders', where: { op: '=', value: 1 } as never }, cols)), /a condition names a column, an operator and a value/);
  assert.match(msg(() => selectSql({ from: 'orders', where: 5 as never }, cols)), /^a condition names a column, an operator and a value/);
  assert.match(msg(() => selectSql({ from: 'orders', where: { and: [null as never] } }, cols)), /^a condition names a column, an operator and a value/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: [{ fn: 'sum', column: 'nope' }] }, cols)), /^column "nope" is not a column of orders/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: [{ fn: 'count', as: { toString: () => 'ok' } as never }] }, cols)), /is not a name for a result column/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: [{ fn: 'count', as: 5 as never }] }, cols)), /is not a name for a result column/);
  assert.match(msg(() => selectSql({ from: 'orders' }, [{ name: 'orders', fields: { 'x y': { type: 'number' } } }])), /is not a name this builder will write/);
  // echoed input is cut: nothing an attacker sends comes back a thousand characters long
  for (const f of [
    () => selectSql({ from: LONG }, cols),
    () => selectSql({ from: 'orders', columns: [`orders.${LONG}`] }, cols),
    () => selectSql({ from: 'orders', columns: [LONG] }, cols),
    () => selectSql({ from: 'orders', columns: [`${LONG}.${LONG}.${LONG}`] }, cols),
    () => selectSql({ from: 'orders', columns: [{ fn: LONG as never }] }, cols),
    () => selectSql({ from: 'orders', columns: [{ fn: 'count', as: LONG }] }, cols),
    () => selectSql({ from: 'orders', where: { column: 'id', op: LONG as never, value: 1 } }, cols),
    () => selectSql({ from: 'orders', where: { column: 'total', op: '=', value: LONG } }, cols),
    () => insertSql(LONG, { id: 1 }, cols),
    () => insertSql('orders', { [LONG]: 1 }, cols, { writable: [LONG] }),
  ]) assert.ok(msg(f).length < 160, msg(f).slice(0, 80));
  assert.ok(msg(() => on('x'.repeat(5000))).length < 160);
});

test('a cap says which cap it is when it is not a whole number', () => {
  const joined = { from: 'orders', joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] as const }] };
  for (const name of ['maxLimit', 'defaultLimit', 'maxOffset', 'maxIn', 'maxConditions']) {
    assert.match(msg(() => selectSql({ from: 'orders' }, cols, { [name]: -1 })), new RegExp(`^${name} is a whole number, 0 or more`), name);
    assert.match(msg(() => selectSql({ from: 'orders' }, cols, { [name]: '5' as never })), new RegExp(`^${name} is a whole number`), name);
  }
  assert.match(msg(() => selectSql(joined, cols, { maxJoins: -1 })), /^maxJoins is a whole number, 0 or more/);
  // a write has no joins, so a nonsense maxJoins is not read there
  assert.equal(insertSql('orders', { id: 1 }, cols, { maxJoins: -1 }).params[0], 1);
});

test('a column named in two tables must be qualified, and the message lists both', () => {
  const j = { from: 'orders', columns: ['id'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] as [string, string] }] };
  assert.match(msg(() => selectSql(j, cols)), /id is in more than one table \(orders, customers\); say which/);
  assert.match(msg(() => selectSql({ ...j, columns: ['nope'] }, cols)), /is not a column of orders, customers/);
  assert.match(msg(() => selectSql({ ...j, columns: ['customers.nope'] }, cols)), /^column customers\.nope|customers has no column "nope"/);
  assert.ok(msg(() => selectSql({ ...j, columns: [`customers.${LONG}`] }, cols)).length < 100);
  assert.match(msg(() => selectSql({ from: 'orders', columns: ['orders.id.x'] }, cols)), /is not a column/);
  assert.match(msg(() => selectSql({ from: 'orders', columns: ['orders.'] }, cols)), /is not a column/);
});

test('join kinds, joins and the join-on rules', () => {
  const on = (t: string, a: string, b: string, extra = {}) => ({ from: 'orders', columns: ['orders.id'], joins: [{ table: t, on: [a, b] as [string, string], ...extra }] });
  assert.match(msg(() => selectSql({ from: 'orders', joins: [{ table: 'customers', on: ['nope.x', 'customers.id'] }] }, cols)), /^join column nope\.x: nope is not in this query/);
  assert.match(msg(() => selectSql({ from: 'orders', joins: [{ table: 'customers', on: ['orders.id', 'zzz'] }] }, cols)), /^join column "zzz" is not a column/);
  // a join must tie the new table to one already there: two old tables with the new one on neither side is refused
  assert.throws(() => selectSql({ from: 'orders', columns: ['orders.id'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }, { table: 'items', on: ['orders.id', 'customers.id'] }] }, cols3), /matches a column of items with a column of a table already in the query/);
  const two = selectSql({ from: 'orders', columns: ['orders.id'], joins: [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }, { table: 'items', on: ['items.order_id', 'orders.id'], type: 'left' }] }, cols3);
  assert.equal(two.text, 'SELECT "orders"."id" FROM "orders" INNER JOIN "customers" ON "orders"."customer_id" = "customers"."id" LEFT JOIN "items" ON "items"."order_id" = "orders"."id" LIMIT $1');
  assert.equal(selectSql(on('customers', 'orders.customer_id', 'customers.id'), cols, { maxJoins: 1 }).params.length, 1, 'exactly the cap is allowed');
  assert.throws(() => selectSql({ from: 'orders', columns: ['orders.id'], joins: two.text ? [{ table: 'customers', on: ['orders.customer_id', 'customers.id'] }, { table: 'items', on: ['items.order_id', 'orders.id'] }] : [] }, cols3, { maxJoins: 1 }), /at most 1 joins/);
});

test('columns: exactly 100 are allowed, a count star is named count, and aggregates sit with grouped columns', () => {
  assert.equal(selectSql({ from: 'orders', columns: Array.from({ length: 100 }, () => 'id') }, cols).text.split(',').length, 100);
  assert.throws(() => selectSql({ from: 'orders', columns: Array.from({ length: 101 }, () => 'id') }, cols), /at most 100 columns/);
  assert.equal(selectSql({ from: 'orders', columns: [{ fn: 'count', column: '*' }] }, cols).text, 'SELECT COUNT(*) AS "count" FROM "orders" LIMIT $1');
  assert.equal(selectSql({ from: 'orders', columns: [{ fn: 'count' }] }, cols).text, 'SELECT COUNT(*) AS "count" FROM "orders" LIMIT $1');
  assert.equal(
    selectSql({ from: 'orders', columns: ['status', { fn: 'count' }, { fn: 'sum', column: 'total' }], groupBy: ['status'] }, cols).text,
    'SELECT "orders"."status", COUNT(*) AS "count", SUM("orders"."total") AS "sum_total" FROM "orders" GROUP BY "orders"."status" LIMIT $1',
  );
  assert.equal(
    selectSql({ from: 'orders', columns: ['status', 'customer_id', { fn: 'count' }], groupBy: ['status', 'customer_id'] }, cols).text.includes('GROUP BY "orders"."status", "orders"."customer_id"'),
    true,
  );
  assert.throws(() => selectSql({ from: 'orders', columns: ['status', { fn: 'count' }] }, cols), /status is selected next to an aggregate, so it must be in groupBy/);
  assert.throws(() => selectSql({ from: 'orders', columns: [{ fn: 'sum', column: 'status' }] }, cols), /sum needs a number column; orders\.status is string/);
});

test('having: sum and avg need numbers, min and max do not', () => {
  const h = (fn: string, column: string) => selectSql({ from: 'orders', having: { fn: fn as never, column, op: '>', value: 1 } }, cols);
  assert.match(msg(() => h('sum', 'status')), /^sum needs a number column/);
  assert.match(msg(() => h('avg', 'status')), /^avg needs a number column/);
  assert.match(h('max', 'status').text, /HAVING MAX\("orders"\."status"\) > \$1/);
  assert.match(h('min', 'status').text, /HAVING MIN\("orders"\."status"\) > \$1/);
  assert.match(h('avg', 'total').text, /HAVING AVG\("orders"\."total"\) > \$1/);
  assert.match(h('sum', 'total').text, /HAVING SUM\("orders"\."total"\) > \$1/);
  assert.match(msg(() => selectSql({ from: 'orders', having: { fn: 'max', op: '>', value: 1 } }, cols)), /^max needs a column/);
});

test('group by lists several columns with a comma and a space', () => {
  assert.match(selectSql({ from: 'orders', columns: ['status', 'customer_id', { fn: 'count' }], groupBy: ['status', 'customer_id'] }, cols).text, /GROUP BY "orders"\."status", "orders"\."customer_id" LIMIT/);
});

test('an order column that is an aggregate alias is quoted as that alias', () => {
  assert.match(selectSql({ from: 'orders', columns: ['status', { fn: 'count', as: 'n' }], groupBy: ['status'], orderBy: [{ column: 'n', dir: 'desc' }] }, cols).text, /ORDER BY "n" DESC LIMIT/);
});

test('dates: January and the extremes of every part are accepted, the next step out is not', () => {
  const on = (v: unknown) => selectSql({ from: 'customers', columns: ['id'], where: { column: 'created', op: '=', value: v as never } }, cols);
  for (const good of ['2026-01-01', '2026-01-31', '2026-12-01', '2026-03-01T00:00:00Z', '2026-03-01T23:59:59+23:59', '2026-03-01T23:59:59-00:59', '2026-03-01T00:00:00+23:00', '2026-03-01 23:59:59.999999Z']) assert.equal(on(good).params[0], good, good);
  for (const bad of ['2026-03-01T00:00:00+24:00', '2026-03-01T00:00:00+00:60', '2026-03-01T00:00:00+99:00', 'x2026-03-01', '2026-03-01x', ' 2026-03-01', '2026-03-01 ', '12026-03-01', '2026-03-011']) assert.throws(() => on(bad), /date/, bad);
  // an object that merely reads as a date is not a date
  assert.throws(() => on({ toString: () => '2026-03-01' }), /a date like 2026-03-01/);
  assert.throws(() => on(Date.UTC(2026, 2, 1)), /a date like 2026-03-01/);
});

test('numbers: the message does not echo more than a short piece of the input', () => {
  assert.ok(msg(() => selectSql({ from: 'orders', where: { column: 'total', op: '=', value: LONG as never } }, cols)).length < 160);
  assert.match(msg(() => selectSql({ from: 'orders', where: { column: 'total', op: '=', value: Number.NaN } }, cols)), /orders\.total is a number; "NaN" is not/);
});

test('nesting more than eight deep is refused, eight is fine', () => {
  const nest = (n: number): never => {
    let w: unknown = { column: 'id', op: '=', value: 1 };
    for (let i = 0; i < n; i++) w = { not: w };
    return w as never;
  };
  assert.equal(selectSql({ from: 'orders', where: nest(8) }, cols).params.length, 2);
  assert.throws(() => selectSql({ from: 'orders', where: nest(9) }, cols), /nested too deeply/);
  assert.throws(() => selectSql({ from: 'orders', where: nest(12) }, cols), /nested too deeply/);
});

test('an IN list may be exactly maxIn long', () => {
  const inList = (n: number) => selectSql({ from: 'orders', where: { column: 'id', op: 'in', value: Array.from({ length: n }, (_, i) => i) } }, cols, { maxIn: 3 });
  assert.equal(inList(3).params.length, 4);
  assert.throws(() => inList(4), /in needs a list of 1 to 3 values/);
  assert.throws(() => inList(0), /in needs a list of 1 to 3 values/);
});

test('writes: bounds and labels', () => {
  const w = [wide];
  const row = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, i]));
  assert.equal(insertSql('wide', row(100), w).params.length, 100);
  assert.throws(() => insertSql('wide', row(101), w), /an insert has 1 to 100 columns/);
  assert.equal(updateSql('wide', row(100), { column: 'c0', op: '=', value: 1 }, w).params.length, 101);
  assert.throws(() => updateSql('wide', row(101), { column: 'c0', op: '=', value: 1 }, w), /an update sets 1 to 100 columns/);
  assert.throws(() => insertSql('wide', {}, w), /an insert has 1 to 100 columns/);
  assert.throws(() => updateSql('wide', {}, { column: 'c0', op: '=', value: 1 }, w), /an update sets 1 to 100 columns/);
  assert.match(msg(() => insertSql('orders', 5 as never, cols)), /an insert gives a value for each column/);
  assert.match(msg(() => insertSql('orders', [1] as never, cols)), /an insert gives a value for each column/);
  assert.match(msg(() => updateSql('orders', 5 as never, { column: 'id', op: '=', value: 1 }, cols)), /an update gives a value for each column/);
  assert.match(msg(() => updateSql('orders', { total: 'x' }, { column: 'id', op: '=', value: 1 }, cols)), /^orders\.total is a number/);
  assert.match(msg(() => insertSql('orders', { total: 'x' }, cols)), /^orders\.total is a number/);
  assert.match(msg(() => insertSql('orders', { ghost: 1 }, cols, { writable: ['ghost'] })), /^column "ghost" is not a column of orders/);
});

// ---------------------------------------------------------------- survivors of the first gauge: SQL placeholders and the checker

const policy3 = policyFor(cols3, { maxLimit: 500 });
const chk = (sql: string, extra: Partial<Parameters<typeof checkReadOnly>[1]> = {}) => checkReadOnly(sql, { ...policy3, ...extra });
const probs = (sql: string, extra: Partial<Parameters<typeof checkReadOnly>[1]> = {}) => chk(sql, extra).problems;

test('placeholder bookkeeping reads whole numbers, ignores quoted text and counts correctly with no placeholder at all', () => {
  const ten = insertSql('wide', Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`c${i}`, i])), [wide]);
  assert.ok(placeholdersMatch(ten), 'pg numbers $1 to $10');
  assert.equal(placeholdersMatch({ text: 'SELECT $1, $10', params: [1, 2] }), false);
  assert.equal(placeholdersMatch({ text: 'SELECT 1', params: [] }, 'mysql'), true);
  assert.equal(placeholdersMatch({ text: 'SELECT 1', params: [] }, 'sqlite'), true);
  assert.equal(placeholdersMatch({ text: 'SELECT ?, $1', params: [1] }, 'mysql'), false, 'a $1 in a ? dialect is not a placeholder it can bind');
  assert.equal(placeholdersMatch({ text: "SELECT '?' FROM a WHERE b = ?", params: [1] }, 'mysql'), true);
  assert.equal(placeholdersMatch({ text: 'SELECT "a?" FROM a WHERE b = ?', params: [1] }, 'mysql'), true);
  assert.equal(placeholdersMatch({ text: 'SELECT `a?` FROM a WHERE b = ?', params: [1] }, 'mysql'), true);
  // text inside quotes is dropped before counting, whole, and nothing it leaves behind joins a $ to a digit
  assert.equal(placeholdersMatch({ text: "SELECT $'x'1", params: [] }), true);
  assert.equal(placeholdersMatch({ text: 'SELECT $"x"1', params: [] }), true);
  assert.equal(placeholdersMatch({ text: 'SELECT $`x`1', params: [] }), true);
});

test('whitespace of every kind separates tokens; other control characters are refused once', () => {
  for (const ws of ['\t', '\n', '\r', '\f', ' ', '\r\n']) assert.deepEqual(probs(`SELECT${ws}id${ws}FROM${ws}orders${ws}LIMIT${ws}1`), [], JSON.stringify(ws));
  assert.deepEqual(probs('SELECT id FROM orders LIMIT 1\u0001\u0002\u0003').filter((p) => /control/.test(p)), ['control characters are not allowed'], 'one report, not one per character');
  assert.ok(probs('SELECT id FROM orders LIMIT 1\u007f').includes('control characters are not allowed'));
  assert.ok(probs('SELECT id FROM orders LIMIT 1\u0080').includes('only plain ASCII is allowed outside quotes'));
  assert.deepEqual(probs('SELECT id FROM orders LIMIT 1\u0000').filter((p) => /control/.test(p)), ['control characters are not allowed']);
});

test('a comment ends the reading, so what follows it is never taken for SQL', () => {
  for (const c of ['--', '#', '/*']) assert.deepEqual(probs(`SELECT 1 ${c} DROP TABLE orders; SELECT * FROM secret`), ['comments are not allowed', 'a LIMIT is required'], c);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 1 --'), ['comments are not allowed']);
  for (const fine of ['SELECT 4/2 FROM orders LIMIT 1', 'SELECT 1-1 FROM orders LIMIT 1', 'SELECT total-1 FROM orders LIMIT 1', 'SELECT 1 FROM orders WHERE total > 1-total LIMIT 1', 'SELECT total*2 FROM orders LIMIT 1', 'SELECT total / 2, total - 1 FROM orders LIMIT 1']) assert.deepEqual(probs(fine), [], fine);
  assert.ok(probs('SELECT 1-- x').includes('comments are not allowed'), 'a comment glued to an operator is still a comment');
  assert.ok(probs('SELECT 1 FROM orders WHERE total >-- x\n 1 LIMIT 1').includes('comments are not allowed'));
});

test('a quoted string and a quoted name read doubled quotes as one quote, and the first token says so when it is not SELECT', () => {
  assert.deepEqual(probs("'it''s' LIMIT 1"), ['only SELECT is allowed, not "it\'s"']);
  assert.deepEqual(probs('"a""b" LIMIT 1'), ['only SELECT is allowed, not "a\\"b"']);
  assert.deepEqual(probs('`a``b` LIMIT 1'), ['only SELECT is allowed, not "a`b"']);
  assert.deepEqual(probs('? LIMIT 1'), ['only SELECT is allowed, not "?"']);
  assert.deepEqual(probs('$1 LIMIT 1'), ['only SELECT is allowed, not "$1"']);
  assert.deepEqual(probs('42 LIMIT 1'), ['only SELECT is allowed, not "42"']);
  assert.deepEqual(probs('.5 LIMIT 1'), ['only SELECT is allowed, not ".5"']);
  assert.deepEqual(probs('1.5e-3 LIMIT 1'), ['only SELECT is allowed, not "1.5e-3"']);
  assert.deepEqual(probs('0x1F LIMIT 1'), ['only SELECT is allowed, not "0x1F"']);
  assert.deepEqual(probs('<= LIMIT 1'), ['only SELECT is allowed, not "<="']);
  assert.deepEqual(probs(':: LIMIT 1'), ['only SELECT is allowed, not "::"']);
  assert.deepEqual(probs('(1) LIMIT 1').slice(0, 1), ['only SELECT is allowed, not "("']);
  assert.ok(probs(`${LONG} LIMIT 1`)[0]!.length < 80);
  assert.deepEqual(probs(''), ['there is no SQL']);
  assert.match(probs('  ')[0]!, /there is no SQL/);
});

test('a bound parameter is $ and digits, wherever it is', () => {
  assert.deepEqual(probs('SELECT 1 FROM orders WHERE total = $q = $1 LIMIT 1'), ['dollar quoting is not allowed']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT $10'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders WHERE id = $12 LIMIT $1'), []);
  assert.deepEqual(probs('SELECT $$x$$ FROM orders LIMIT 1'), ['dollar quoting is not allowed']);
  assert.deepEqual(probs('SELECT 1 FROM orders WHERE id = $ LIMIT 1 $1'), ['dollar quoting is not allowed', 'LIMIT must be a whole number or a parameter, followed by nothing but OFFSET']);
});

test('prefixed strings are refused whichever letter and case, and a word beside a string is not a prefix', () => {
  for (const p of ['E', 'e', 'N', 'n', 'B', 'b', 'X', 'x', 'U', 'u']) assert.ok(probs(`SELECT ${p}'a' FROM orders LIMIT 1`).includes('prefixed strings (E, N, B, X, U&) are not allowed'), p);
  for (const p of ['U', 'u']) {
    for (const q of ['"', "'"]) assert.ok(probs(`SELECT ${p}&${q}d\\0061ta${q} FROM orders LIMIT 1`).includes('Unicode-escaped names and strings (U&) are not allowed'), `${p}&${q}`);
  }
  for (const w of ['id', 'a', 'Q', 'ee', 'xx', 'uu']) assert.ok(!probs(`SELECT ${w}'a' FROM orders LIMIT 1`).some((p) => /prefixed/.test(p)), w);
  for (const q of ['SELECT u"" FROM orders LIMIT 1', 'SELECT U"x" FROM orders LIMIT 1', 'SELECT u"&" FROM orders LIMIT 1']) assert.ok(!probs(q).some((p) => /U&/.test(p)), q);
  for (const ok of ['SELECT u&1 FROM orders LIMIT 1', 'SELECT U&total FROM orders LIMIT 1', 'SELECT x&"a" FROM orders LIMIT 1', "SELECT total&'a' FROM orders LIMIT 1", 'SELECT u & "a" FROM orders LIMIT 1']) assert.ok(!probs(ok).some((p) => /U&/.test(p)), ok);
});

test('numbers are read whole: hex, decimals, exponents and a leading dot', () => {
  for (const n of ['1e3', '1E3', '1e+3', '1e-3', '1.5', '1.', '.5', '.5e3', '.5E-3', '1.5e-3', '0x10', '0XfF', '0x', '10.5', '007.5']) {
    const ps = probs(`SELECT 1 FROM orders LIMIT ${n}`);
    const whole = /^\d+$/.test(n);
    assert.deepEqual(ps, whole ? [] : n === '0x' ? ps : ['LIMIT must be a whole number'], n);
  }
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 1e2'), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET .5'), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 0x10'), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 1.5e+2'), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 12'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 12, 5'), []);
  assert.deepEqual(probs('SELECT x.5 FROM orders x LIMIT 1').filter((p) => /whole/.test(p)), []);
});

test('an operator character run is one operator, and := or @ or : is its own refusal', () => {
  assert.deepEqual(probs('SELECT total, ** FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT total, *- 1 FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT total <= 1, total <> 1, total >= 1, total != 1, total || 1 FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT @:x FROM orders LIMIT 1'), ['variables (@) are not allowed', 'assignment and named parameters (:) are not allowed']);
  assert.deepEqual(probs('SELECT total::int FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT :a FROM orders LIMIT 1'), ['assignment and named parameters (:) are not allowed']);
  assert.deepEqual(probs('SELECT @a FROM orders LIMIT 1'), ['variables (@) are not allowed']);
  assert.deepEqual(probs('SELECT a := 1 FROM orders LIMIT 1'), ['assignment and named parameters (:) are not allowed']);
  assert.deepEqual(probs('SELECT a FROM orders WHERE (b = 1) := 2 LIMIT 1'), ['assignment and named parameters (:) are not allowed']);
});

test('what a policy leaves out is not read as a denied column or a short list', () => {
  const bare = { tables: ['orders'] };
  assert.deepEqual(checkReadOnly('SELECT o FROM orders o LIMIT 1', bare).problems, [], 'no denied columns, so a bare alias reveals nothing denied');
  assert.deepEqual(checkReadOnly('SELECT * FROM orders LIMIT 1', { ...bare, allowStar: true }).problems, []);
  assert.deepEqual(checkReadOnly("SELECT 'stryker was here' FROM orders LIMIT 1", bare).problems, []);
  assert.deepEqual(checkReadOnly('SELECT stryker FROM orders LIMIT 1', bare).problems, []);
});

test('a semicolon inside a string or a quoted name is not a statement break', () => {
  for (const ok of ["SELECT ';' FROM orders LIMIT 1", 'SELECT ";" FROM orders LIMIT 1', 'SELECT 1 AS ";" FROM orders LIMIT 1;', "SELECT ';;' FROM orders LIMIT 1;"]) assert.deepEqual(probs(ok), [], ok);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 1; SELECT 2'), ['more than one statement']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 1;;'), ['more than one statement']);
  for (const ok of ["SELECT '(' FROM orders LIMIT 1", "SELECT ')' FROM orders LIMIT 1", 'SELECT "(" FROM orders LIMIT 1', 'SELECT ")" FROM orders LIMIT 1', "SELECT ')))' FROM orders LIMIT 1"]) assert.deepEqual(probs(ok), [], ok);
  assert.deepEqual(chk("SELECT x FROM (SELECT '(' AS x FROM orders) s LIMIT 1").problems, []);
  assert.deepEqual(chk("WITH a AS (SELECT '(' AS x FROM orders) SELECT x FROM a LIMIT 1").problems, []);
  assert.deepEqual(chk("WITH a AS (SELECT ')' AS x FROM orders) SELECT x FROM a LIMIT 1").problems, []);
  assert.deepEqual(chk("WITH a AS (SELECT ')' AS x FROM orders), b AS (SELECT 1 FROM a) SELECT 1 FROM b LIMIT 1").problems, []);
});

test('a string that is a denied column name is a string, a quoted name is a column', () => {
  assert.deepEqual(probs("SELECT 'email' FROM customers LIMIT 1"), []);
  assert.deepEqual(probs('SELECT 5 FROM customers WHERE name = \'email\' LIMIT 1'), []);
  assert.deepEqual(probs('SELECT "email" FROM customers LIMIT 1'), ['the column email may not be used']);
  assert.deepEqual(probs('SELECT "EMAIL" FROM customers LIMIT 1'), ['the column EMAIL may not be used']);
  assert.deepEqual(probs('SELECT email FROM customers LIMIT 1'), ['the column email may not be used']);
  assert.deepEqual(probs('SELECT EMAIL FROM customers LIMIT 1'), ['the column email may not be used']);
});

test('WITH: repeated names, truncated clauses, CTEs separated by commas, and the places WITH may stand', () => {
  for (const cut of ['WITH', 'WITH x', 'WITH x (', 'WITH x (a', 'WITH x AS', 'WITH x AS NOT', 'WITH x AS MATERIALIZED', 'WITH x AS (', 'WITH x AS (SELECT 1)', 'WITH x AS (SELECT 1),', 'WITH x AS (SELECT 1), y', 'WITH RECURSIVE', 'WITH RECURSIVE x AS (SELECT 1)', 'abs(1) LIMIT 1', 'char(5) LIMIT 1', '.abs(1) LIMIT 1', 'a.abs(1) LIMIT 1', 'x::char(5)', '(']) {
    assert.doesNotThrow(() => chk(cut), cut);
    assert.equal(chk(cut).ok, false, cut);
  }
  assert.deepEqual(probs('WITH a AS (SELECT 1 AS x), b AS (SELECT 2 AS x) SELECT a.x FROM a JOIN b ON a.x = b.x LIMIT 1'), []);
  assert.deepEqual(probs('WITH a AS (SELECT 1), a AS (SELECT 1 FROM a) SELECT 1 FROM a LIMIT 1'), [], 'the first definition of a name stands');
  assert.deepEqual(probs('WITH A AS (SELECT 1), a AS (SELECT 1 FROM A) SELECT 1 FROM a LIMIT 1'), [], 'names are compared in lower case');
  assert.deepEqual(probs('WITH a AS (SELECT 1) (SELECT 2 FROM a) LIMIT 1'), [], 'a parenthesised query may follow the WITH list');
  assert.ok(!probs('SELECT x FROM (WITH a AS (SELECT 1 AS x) SELECT x FROM a) s LIMIT 1').includes('WITH is only allowed at the start'), 'a WITH inside parentheses is a subquery; it is read as one (and its CTE names fail closed)');
  assert.ok(probs('SELECT 1 WITH a AS (SELECT 1) LIMIT 1').includes('WITH is only allowed at the start'));
  assert.ok(probs('SELECT 1 FROM orders WITH LIMIT 1').includes('WITH is only allowed at the start'));
  assert.equal(chk('SELECT x FROM (VALUES (1)) v(x) LIMIT 1').subqueryDepth, 1);
  assert.ok(!probs('SELECT x FROM (VALUES (1)) v(x) LIMIT 1').some((p) => /table/.test(p)), 'VALUES in a FROM is a row source, not a table name');
  assert.deepEqual(probs('SELECT x FROM (VALUES (1)) AS v LIMIT 1').filter((p) => /table|function/.test(p)), []);
  assert.equal(chk('SELECT x FROM (WITH a AS (SELECT 1 AS x) SELECT x FROM a) s LIMIT 1').subqueryDepth, 2);
});

test('a CTE named like a schema table does not unlock that table', () => {
  const ps = probs('WITH "pg_catalog.pg_user" AS (SELECT 1) SELECT 1 FROM pg_catalog.pg_user LIMIT 1');
  assert.deepEqual(ps, ['the table "pg_catalog.pg_user" is not allowed']);
  assert.deepEqual(probs('WITH "a.b" AS (SELECT 1) SELECT 1 FROM a.b LIMIT 1'), ['the table "a.b" is not allowed']);
  assert.ok(probs(`SELECT 1 FROM ${LONG}.${LONG} LIMIT 1`).every((p) => p.length < 120));
  assert.deepEqual(probs('SELECT 1 FROM "ORDERS" LIMIT 1'), ['the quoted name "ORDERS" must be written in lower case to match the table list']);
  assert.ok(probs(`SELECT 1 FROM "${'Q'.repeat(300)}" LIMIT 1`).every((p) => p.length < 160));
});

test('a CTE referenced with an alias does not make that alias a whole-row reference to a real table', () => {
  assert.deepEqual(probs('WITH c AS (SELECT id FROM customers) SELECT x FROM c x LIMIT 1'), []);
  assert.deepEqual(probs('SELECT x FROM customers x LIMIT 1'), ['"x" on its own would return every column of that table, sensitive ones included; name the columns']);
  assert.deepEqual(probs('SELECT x.id FROM customers x LIMIT 1'), []);
  assert.deepEqual(probs('SELECT x::text FROM customers x LIMIT 1').length, 1);
  assert.ok(probs(`SELECT ${'k'.repeat(300)} FROM customers ${'k'.repeat(300)} LIMIT 1`).every((p) => p.length < 160));
});

test('FOR and CROSS: only the real clauses are refused', () => {
  assert.ok(probs('SELECT 1 FROM orders LIMIT 1 FOR UPDATE').includes('locking clauses are not allowed'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 1 FOR SHARE').includes('locking clauses are not allowed'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 1 FOR NO KEY UPDATE').includes('locking clauses are not allowed'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 1 FOR KEY SHARE').includes('locking clauses are not allowed'));
  assert.deepEqual(probs('SELECT total key FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT total no FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT total x, total y FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT cross FROM orders LIMIT 1'), []);
  assert.ok(probs('SELECT 1 FROM orders CROSS JOIN customers LIMIT 1').includes('cross joins are not allowed'));
  assert.deepEqual(probs('SELECT 1 FROM orders CROSS JOIN customers LIMIT 1', { allowCrossJoin: true }), []);
});

test('functions: calls are told from keywords, types and column lists wherever they start', () => {
  assert.deepEqual(probs('SELECT 1 FROM orders o JOIN customers c ON abs(o.customer_id) = c.id LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o JOIN customers c ON (o.customer_id = c.id) LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o JOIN customers c ON (o.customer_id = c.id AND abs(c.id) > 0) LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders WHERE total IN (1, 2) LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders , abs(1) LIMIT 1', { allowCrossJoin: true }), ['a function in FROM (abs) is not allowed']);
  assert.deepEqual(probs('.abs(1) LIMIT 1').filter((p) => /qualified/.test(p)), ['the qualified function .abs is not allowed']);
  assert.deepEqual(probs('SELECT x.abs(1) FROM orders x LIMIT 1').filter((p) => /qualified/.test(p)), ['the qualified function x.abs is not allowed']);
  assert.deepEqual(probs('SELECT 1 FROM orders WHERE "abs"(1) > 0 LIMIT 1'), ['a quoted function name (abs) is not allowed']);
  assert.deepEqual(probs('SELECT CAST(total AS varchar(5)) FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT total::varchar(5) FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('WITH a(x) AS (SELECT 1) SELECT x FROM a LIMIT 1'), []);
});

test('a group of joined tables in parentheses is read table by table', () => {
  assert.ok(probs('SELECT 1 FROM (secret JOIN orders ON secret.id = orders.id) LIMIT 1').includes('the table "secret" is not allowed'));
  assert.ok(probs('SELECT 1 FROM orders JOIN (secret JOIN items ON secret.id = items.id) ON items.order_id = orders.id LIMIT 1').includes('the table "secret" is not allowed'));
  assert.deepEqual(probs('SELECT 1 FROM (orders JOIN items ON items.order_id = orders.id) LIMIT 1'), []);
  assert.ok(probs('SELECT 1 FROM (SELECT 1 FROM secret) s LIMIT 1').includes('the table "secret" is not allowed'));
  assert.deepEqual(probs('SELECT 1 FROM (SELECT 1 FROM orders) s, items LIMIT 1', { allowCrossJoin: true }), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o, LATERAL (SELECT 1 FROM items) s, customers c LIMIT 1', { allowCrossJoin: true }), []);
  assert.ok(probs('SELECT 1 FROM orders o, LATERAL (SELECT 1 FROM items) s, secret c LIMIT 1', { allowCrossJoin: true }).includes('the table "secret" is not allowed'));
});

test('sibling subqueries do not add up to depth', () => {
  const two = chk('SELECT 1 FROM orders WHERE id IN (SELECT id FROM items) AND id IN (SELECT id FROM items) LIMIT 1', { maxSubqueryDepth: 1 });
  assert.deepEqual(two.problems, []);
  assert.equal(two.subqueryDepth, 1);
  assert.ok(probs('SELECT 1 FROM orders WHERE id IN (SELECT id FROM items WHERE id IN (SELECT 1)) LIMIT 1', { maxSubqueryDepth: 1 }).includes('subqueries nested more than 1 deep'));
});

test('LEFT and RIGHT joins do not become aliases, so a second one is not a bare table name', () => {
  assert.deepEqual(probs('SELECT orders.id FROM orders LEFT JOIN customers ON customers.id = orders.customer_id LEFT JOIN items ON items.order_id = orders.id LIMIT 1'), []);
  assert.deepEqual(probs('SELECT orders.id FROM orders RIGHT JOIN customers ON customers.id = orders.customer_id RIGHT JOIN items ON items.order_id = orders.id LIMIT 1'), []);
  assert.deepEqual(probs('SELECT orders.id FROM orders INNER JOIN customers ON customers.id = orders.customer_id LEFT JOIN items ON items.order_id = orders.id LIMIT 1'), []);
  assert.deepEqual(probs('SELECT orders.id FROM orders FULL OUTER JOIN customers ON customers.id = orders.customer_id LIMIT 1'), []);
});

test('a star before INTO or FOR is still a star', () => {
  assert.ok(probs('SELECT DISTINCT ON (id) * INTO x FROM orders LIMIT 1').includes('SELECT * is not allowed; name the columns'));
  assert.ok(probs('SELECT DISTINCT ON (id) * FROM orders LIMIT 1 FOR UPDATE').includes('SELECT * is not allowed; name the columns'));
  assert.ok(probs('SELECT (id) * FROM orders LIMIT 1').includes('SELECT * is not allowed; name the columns'));
  assert.ok(probs('SELECT (id) * 2 FROM orders LIMIT 1').every((p) => !/SELECT \*/.test(p)));
  assert.ok(probs('SELECT id, * FROM orders LIMIT 1').includes('SELECT * is not allowed; name the columns'));
  assert.ok(probs('SELECT orders.* FROM orders LIMIT 1').includes('SELECT * is not allowed; name the columns'));
  assert.ok(probs('SELECT count(*) FROM orders LIMIT 1').every((p) => !/SELECT \*/.test(p)));
  assert.ok(probs('SELECT id * 2, 2 * id FROM orders LIMIT 1').every((p) => !/SELECT \*/.test(p)));
  assert.ok(probs('SELECT (1) * (2) FROM orders LIMIT 1').every((p) => !/SELECT \*/.test(p)));
  assert.equal(probs('SELECT * FROM orders LIMIT 1', { allowStar: true }).length, 1, 'allowed, but not when columns are sensitive');
  assert.deepEqual(probs('SELECT * FROM orders LIMIT 1', { allowStar: true, deniedColumns: [] }), []);
  assert.ok(probs('SELECT * FROM orders LIMIT 1', { allowStar: true }).every((p) => /sensitive/.test(p)));
});

test('LIMIT and OFFSET: one whole number or one parameter, nothing else, and LIMIT 0 is a limit', () => {
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 0'), []);
  assert.equal(chk('SELECT 1 FROM orders LIMIT 0').limit, 0);
  assert.equal(chk('SELECT 1 FROM orders LIMIT 7').limit, 7);
  assert.equal(chk('SELECT 1 FROM orders').limit, undefined);
  assert.equal(chk('SELECT 1 FROM orders LIMIT $1').limit, undefined);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 5'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET $2'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 5 ROWS'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders OFFSET 5 LIMIT 5'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders OFFSET 5 ROWS LIMIT 5'), []);
  assert.ok(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 500000').includes('OFFSET 500000 is more than 100000'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 500000', { maxOffset: 499999 }).includes('OFFSET 500000 is more than 499999'));
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 100000'), []);
  assert.ok(probs('SELECT 1 FROM orders LIMIT 501').includes('LIMIT 501 is more than 500'));
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 500'), []);
  assert.ok(probs('SELECT 1 FROM orders LIMIT 5 + 1000000').includes('LIMIT must be a whole number or a parameter, followed by nothing but OFFSET'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 5, 1000000').includes('LIMIT 1000000 is more than 500'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 5, 6, 7').includes('LIMIT must be a whole number or a parameter, followed by nothing but OFFSET'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 5 + 1').includes('OFFSET must be a whole number or a parameter, followed by nothing but ROWS or LIMIT'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT ALL').includes('LIMIT must be a whole number'));
  assert.ok(probs('SELECT 1 FROM orders OFFSET ALL LIMIT 1').includes('OFFSET must be a whole number'));
  assert.ok(probs('SELECT 1 FROM orders LIMIT').includes('LIMIT must be a whole number'));
  assert.deepEqual(probs('SELECT 1 FROM (SELECT 1 FROM items LIMIT 99999) s LIMIT 5'), [], 'only the outer LIMIT is capped');
  assert.ok(probs('SELECT 1 FROM (SELECT 1 FROM items LIMIT 5) s').includes('a LIMIT is required'));
});

test('limitTo: parentheses and strings do not move the outer LIMIT', () => {
  assert.equal(limitTo('SELECT id FROM (SELECT id FROM orders LIMIT 5) s LIMIT 5000', 100), 'SELECT id FROM (SELECT id FROM orders LIMIT 5) s LIMIT 100');
  assert.equal(limitTo('SELECT id FROM (SELECT id FROM orders LIMIT 5) s', 100), 'SELECT id FROM (SELECT id FROM orders LIMIT 5) s LIMIT 100');
  assert.equal(limitTo("SELECT ')' FROM orders LIMIT 5000", 100), "SELECT ')' FROM orders LIMIT 100");
  assert.equal(limitTo("SELECT '(' FROM orders LIMIT 5000", 100), "SELECT '(' FROM orders LIMIT 100");
  assert.equal(limitTo('SELECT ")" FROM orders LIMIT 5000', 100), 'SELECT ")" FROM orders LIMIT 100');
  assert.equal(limitTo('SELECT (1) FROM orders LIMIT 5000;', 100), 'SELECT (1) FROM orders LIMIT 100');
  assert.equal(limitTo('SELECT 1 FROM orders LIMIT 5000 ; ', 100), 'SELECT 1 FROM orders LIMIT 100');
  assert.equal(limitTo('SELECT 1 FROM orders;', 100), 'SELECT 1 FROM orders LIMIT 100');
  assert.equal(limitTo('SELECT 1 FROM orders LIMIT 5000 OFFSET 7', 100), 'SELECT 1 FROM orders LIMIT 100 OFFSET 7');
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 5 + 1000000', 100), /followed by more than an OFFSET/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 1e3', 100), /not a plain number/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 5, 1e3', 100), /not a plain number/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 5 /* x */', 100), UnsafeSql);
  assert.equal(limitTo('SELECT 1 FROM orders LIMIT 5, 6', 100), 'SELECT 1 FROM orders LIMIT 5, 6');
  assert.equal(limitTo('SELECT 1 FROM orders LIMIT 5', 100), 'SELECT 1 FROM orders LIMIT 5');
});

// ---------------------------------------------------------------- second pass: stars, clauses, qualified names, limitTo

test('a refused input still answers with empty lists, never invented ones', () => {
  for (const sql of [5 as never, '', 'x'.repeat(30_000), `SELECT ${'1,'.repeat(3000)}1 FROM orders LIMIT 1`]) {
    const c = chk(sql);
    assert.equal(c.ok, false);
    assert.deepEqual(c.tables, []);
    assert.deepEqual(c.functions, []);
    assert.equal(c.joins, 0);
    assert.equal(c.limit, undefined);
  }
  assert.deepEqual(chk('SELECT 1 FROM orders LIMIT 1;').tables, ['orders']);
});

test('a parenthesis is a subquery only when SELECT, WITH or VALUES follows it', () => {
  assert.equal(chk('SELECT 1 FROM orders WHERE id IN (1, 2) LIMIT 1').subqueryDepth, 0);
  assert.equal(chk("SELECT 1 FROM orders WHERE status IN ('a') LIMIT 1").subqueryDepth, 0);
  assert.equal(chk('SELECT 1 FROM orders WHERE (id) = 1 LIMIT 1').subqueryDepth, 0);
  assert.equal(chk('SELECT 1 FROM orders WHERE id IN (SELECT 1) LIMIT 1').subqueryDepth, 1);
  assert.equal(chk('SELECT 1 FROM orders WHERE id IN (VALUES (1)) LIMIT 1').subqueryDepth, 1);
  assert.deepEqual(probs('SELECT 1 FROM orders WHERE id IN (1, 2) LIMIT 1', { maxSubqueryDepth: 0 }), []);
});

test('a star: where it names every column, and where it multiplies', () => {
  const STAR = 'SELECT * is not allowed; name the columns';
  const star = (sql: string) => probs(sql).includes(STAR);
  for (const yes of ['* FROM orders LIMIT 1', 'SELECT * FROM orders LIMIT 1', 'SELECT ALL * FROM orders LIMIT 1', 'SELECT DISTINCT * FROM orders LIMIT 1', 'SELECT id, * FROM orders LIMIT 1', 'SELECT orders.* FROM orders LIMIT 1', 'SELECT max(*) FROM orders LIMIT 1', 'SELECT (*) FROM orders LIMIT 1', 'SELECT DISTINCT ON (id) * FROM orders LIMIT 1', 'SELECT (id) * FOR UPDATE', 'SELECT (id) *', 'SELECT (id) * , 1 FROM orders LIMIT 1', 'SELECT ((id) *) FROM orders LIMIT 1']) assert.ok(star(yes), yes);
  for (const no of ['SELECT id * 2 FROM orders LIMIT 1', 'SELECT 2 * id FROM orders LIMIT 1', 'SELECT (id) * 2 FROM orders LIMIT 1', 'SELECT (id) * id FROM orders LIMIT 1', 'SELECT count(*) FROM orders LIMIT 1', 'SELECT total * FROM orders LIMIT 1', "SELECT '*' FROM orders LIMIT 1", 'SELECT "*" FROM orders LIMIT 1', 'SELECT -1 FROM orders LIMIT 1', 'SELECT +total FROM orders LIMIT 1', 'SELECT ~total FROM orders LIMIT 1', "SELECT ',' * 2 FROM orders LIMIT 1", "SELECT (id) * ',' FROM orders LIMIT 1", "SELECT (id) * ')' FROM orders LIMIT 1", "SELECT (id) * 'from' FROM orders LIMIT 1", 'SELECT (id) * "from" FROM orders LIMIT 1', 'SELECT (id) * 2, 1 FROM orders LIMIT 1', 'SELECT 1 FROM orders WHERE 2 * 3 > id LIMIT 1']) assert.ok(!star(no), no);
  assert.ok(probs('SELECT * FROM orders LIMIT 1', { allowStar: true }).every((p) => /sensitive/.test(p)));
});

test('a whole-row reference to a table or alias is refused only where it stands alone', () => {
  const row = (sql: string) => probs(sql).filter((p) => /on its own/.test(p));
  assert.equal(row('SELECT x FROM customers x LIMIT 1').length, 1);
  assert.equal(row('SELECT x FROM customers AS x LIMIT 1').length, 1);
  assert.equal(row('SELECT customers FROM customers LIMIT 1').length, 1);
  assert.equal(row('SELECT x.id, x.name FROM customers x LIMIT 1').length, 0);
  assert.equal(row('SELECT customers.name FROM customers name LIMIT 1').length, 0, 'after a dot it is a column');
  assert.equal(row("SELECT 'x' FROM customers x LIMIT 1").length, 0, 'a string is not a name');
  assert.equal(row('SELECT 1 FROM customers x WHERE x.id = 1 AND x.name = \'x\' LIMIT 1').length, 0);
  assert.equal(row("SELECT x ('1') FROM customers x LIMIT 1").length, 0, 'followed by a parenthesis it is a call');
  assert.equal(row("SELECT '.' x FROM customers x LIMIT 1").length, 1, 'a string before it does not make it qualified');
  assert.equal(row("SELECT x '.' FROM customers x LIMIT 1").length, 1, 'a string after it does not make it qualified');
  assert.equal(row('SELECT CAST(total AS x) FROM customers x LIMIT 1').length, 0);
  assert.equal(row('SELECT x::text FROM customers x LIMIT 1').length, 1);
  assert.equal(row('SELECT "X" FROM customers x LIMIT 1').length, 1, 'names compare in lower case');
});

test('a table after an alias or keyword: keywords are not aliases, so a second WHERE is not a table name', () => {
  assert.deepEqual(probs('SELECT customers.id FROM customers WHERE customers.id IN (SELECT customer_id FROM orders WHERE orders.total > 1) LIMIT 1'), []);
  assert.deepEqual(probs('SELECT customers.id FROM customers JOIN orders ON orders.customer_id = customers.id JOIN items ON items.order_id = orders.id LIMIT 1'), []);
  assert.deepEqual(probs('SELECT customers.id FROM customers WHERE customers.id IN (SELECT customer_id FROM orders ORDER BY id LIMIT 1) ORDER BY customers.id LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM customers UNION SELECT 1 FROM orders UNION SELECT 1 FROM items LIMIT 1'), []);
});

test('qualified table names are read as one name, quoted or not, and a dangling dot is not a crash', () => {
  const sch = { tables: ['public.orders', 'orders'], maxLimit: 10 };
  assert.deepEqual(checkReadOnly('SELECT 1 FROM public.orders LIMIT 1', sch).problems, []);
  assert.deepEqual(checkReadOnly('SELECT 1 FROM public."orders" LIMIT 1', sch).problems, []);
  assert.deepEqual(checkReadOnly('SELECT 1 FROM "public"."orders" LIMIT 1', sch).problems, []);
  assert.deepEqual(checkReadOnly('SELECT 1 FROM public.orders o LIMIT 1', sch).tables, ['public.orders']);
  assert.deepEqual(checkReadOnly('SELECT 1 FROM pg_catalog.orders LIMIT 1', sch).problems, ['the table "pg_catalog.orders" is not allowed']);
  assert.deepEqual(checkReadOnly('SELECT 1 FROM a.b.orders LIMIT 1', sch).problems, ['the table "a.b.orders" is not allowed']);
  assert.deepEqual(checkReadOnly("SELECT 1 FROM orders.'x' LIMIT 1", sch).tables, ['orders']);
  for (const cut of ['SELECT 1 FROM orders.', 'SELECT 1 FROM orders . ', 'SELECT 1 FROM orders.x', 'SELECT 1 FROM public.']) assert.doesNotThrow(() => checkReadOnly(cut, sch), cut);
});

test('keywords before a table name are skipped, and a function there is refused by name', () => {
  assert.deepEqual(probs('SELECT 1 FROM orders, LATERAL abs(1) LIMIT 1', { allowCrossJoin: true }), ['a function in FROM (abs) is not allowed']);
  assert.deepEqual(probs('SELECT 1 FROM ONLY orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o, LATERAL (SELECT 1 FROM items) s LIMIT 1', { allowCrossJoin: true }), []);
});

test('a comma or a parenthesis inside a string or name is not punctuation', () => {
  assert.deepEqual(probs("SELECT 1 FROM orders o JOIN customers c ON o.status = ',' LIMIT 1"), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o JOIN customers c ON o.status = \',\' AND c.name = \')\' LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o JOIN customers c ON o.status = c.name LIMIT 1'), []);
  assert.deepEqual(probs('SELECT 1 FROM orders o, customers c LIMIT 1'), ['a comma between tables is a cross join; write JOIN ... ON']);
});

test('a type name with a quoted spelling is a type, not a quoted function', () => {
  assert.deepEqual(probs('SELECT CAST(total AS "numeric"(10)) FROM orders LIMIT 1'), []);
  assert.deepEqual(probs('SELECT "numeric"(total) FROM orders LIMIT 1'), ['a quoted function name (numeric) is not allowed']);
  assert.deepEqual(probs('SELECT CAST(total AS int), "x"(1) FROM orders LIMIT 1'), ['a quoted function name (x) is not allowed']);
});

test('a WITH query is skipped by its balanced parentheses', () => {
  assert.deepEqual(probs('WITH a AS (SELECT (total) AS x FROM orders) SELECT x FROM a LIMIT 1'), []);
  assert.deepEqual(probs('WITH a AS (SELECT abs(total) AS x FROM orders), b AS (SELECT (x) AS y FROM a) SELECT y FROM b LIMIT 1'), []);
  assert.deepEqual(probs('WITH a(x, y) AS (SELECT (1), (2)) SELECT x FROM a LIMIT 1'), []);
  assert.ok(probs('WITH a AS (SELECT (1) FROM secret) SELECT 1 FROM a LIMIT 1').includes('the table "secret" is not allowed'));
});

test('OFFSET and LIMIT parsing: the end of the text, a non-number, and subqueries', () => {
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET'), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders OFFSET'), ['OFFSET must be a whole number', 'a LIMIT is required']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET ALL x'), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT ALL x'), ['LIMIT must be a whole number']);
  assert.deepEqual(probs("SELECT 1 FROM orders LIMIT '5'"), ['LIMIT must be a whole number']);
  assert.deepEqual(probs("SELECT 1 FROM orders LIMIT 5 OFFSET '5'"), ['OFFSET must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT'), ['LIMIT must be a whole number']);
  assert.deepEqual(probs('SELECT 1 FROM (SELECT 1 FROM items OFFSET 99999999) s LIMIT 5'), [], 'only the outer OFFSET is capped');
  assert.deepEqual(probs('SELECT 1 FROM orders LIMIT 5 OFFSET 99999999'), ['OFFSET 99999999 is more than 100000']);
});

test('limitTo: edge cases of what counts as the outer limit', () => {
  assert.equal(limitTo('SELECT 1 FROM orders', 1), 'SELECT 1 FROM orders LIMIT 1');
  assert.equal(limitTo('SELECT 1 FROM orders LIMIT 9', 1), 'SELECT 1 FROM orders LIMIT 1');
  assert.equal(limitTo('SELECT id, total FROM orders LIMIT 5000', 100), 'SELECT id, total FROM orders LIMIT 100');
  assert.equal(limitTo('SELECT a.id FROM orders a, items b LIMIT 5000', 100), 'SELECT a.id FROM orders a, items b LIMIT 100');
  assert.equal(limitTo("SELECT 'limit' FROM orders LIMIT 5000", 100), "SELECT 'limit' FROM orders LIMIT 100");
  assert.equal(limitTo('SELECT "limit" FROM orders LIMIT 5000', 100), 'SELECT "limit" FROM orders LIMIT 100');
  assert.equal(limitTo("SELECT ';' FROM orders LIMIT 5000", 100), "SELECT ';' FROM orders LIMIT 100");
  assert.equal(limitTo("SELECT ';' FROM orders LIMIT 5000;", 100), "SELECT ';' FROM orders LIMIT 100");
  assert.equal(limitTo("SELECT ';' FROM orders", 100), "SELECT ';' FROM orders LIMIT 100");
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 1e3, 5', 100), /not a plain number/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 1.5, 5', 100), /not a plain number/);
  assert.throws(() => limitTo("SELECT 1 FROM orders LIMIT '5', 5", 100), /not a plain number/);
  assert.throws(() => limitTo("SELECT 1 FROM orders LIMIT '5'", 100), /not a plain number/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT ALL', 100), /not a plain number/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 5,', 100), SqlError);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 5, x', 100), /followed by more than an OFFSET/);
  assert.throws(() => limitTo("SELECT 1 FROM orders LIMIT 5 ';'", 100), /followed by more than an OFFSET/);
  assert.throws(() => limitTo('SELECT (1) FROM orders LIMIT 5 )', 100), /followed by more than an OFFSET/);
  assert.throws(() => limitTo('SELECT 1 FROM orders LIMIT 5 6', 100), /followed by more than an OFFSET/);
  assert.equal(limitTo('SELECT 1 FROM orders LIMIT 5 ;', 100), 'SELECT 1 FROM orders LIMIT 5');
});

test('nesting of AND and OR counts too, and odd tokens near names do not confuse the reader', () => {
  let w: unknown = { column: 'id', op: '=', value: 1 };
  for (let i = 0; i < 9; i++) w = { and: [w] };
  assert.throws(() => selectSql({ from: 'orders', where: w as never }, cols), /nested too deeply/);
  let ok: unknown = { column: 'id', op: '=', value: 1 };
  for (let i = 0; i < 8; i++) ok = { or: [ok] };
  assert.equal(selectSql({ from: 'orders', where: ok as never }, cols).params.length, 2);
  assert.deepEqual(probs("SELECT 1 FROM orders '.' b LIMIT 1"), [], 'a string that reads as a dot does not join two names');
  assert.deepEqual(chk("SELECT 1 FROM orders '.' b LIMIT 1").tables, ['orders']);
  assert.deepEqual(probs("SELECT ')' * FROM orders LIMIT 1"), []);
  assert.doesNotThrow(() => chk('x FROM customers x LIMIT 1'));
  assert.ok(probs('x FROM customers x LIMIT 1').some((p) => /on its own/.test(p)));
  assert.doesNotThrow(() => chk('SELECT 1 FROM customers x WHERE 1 = x'));
  assert.ok(probs('SELECT 1 FROM customers x WHERE 1 = x').some((p) => /on its own/.test(p)));
});
