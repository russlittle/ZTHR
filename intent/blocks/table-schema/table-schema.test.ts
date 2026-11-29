import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTRY, checkTable, checkRow, findDuplicates, conversion, convertValue, previewConversion, createTable, dropTable, diff, toMigration, needsApproval, fieldTypes, SchemaError } from './index.ts';
import type { Table, Field } from './index.ts';
import { plan } from '../migrations/index.ts';

const f = (o: Partial<Field> & Pick<Field, 'id' | 'name' | 'type'>): Field => o;
const contacts: Table = {
  name: 'contacts',
  fields: [
    f({ id: 'a', name: 'full_name', type: 'text', required: true, maxLength: 80 }),
    f({ id: 'b', name: 'email', type: 'email', unique: true }),
    f({ id: 'c', name: 'age', type: 'integer', min: 0, max: 150 }),
    f({ id: 'd', name: 'stage', type: 'select', options: ['lead', 'won', "it's lost"], default: 'lead' }),
    f({ id: 'e', name: 'tags', type: 'multiselect', options: ['x', 'y'] }),
  ],
};

test('registry covers the documented types', () => {
  assert.deepEqual(fieldTypes().sort(), ['boolean', 'date', 'datetime', 'decimal', 'email', 'integer', 'json', 'longtext', 'multiselect', 'select', 'text', 'url', 'uuid']);
});

test('a sound table has no problems', () => assert.deepEqual(checkTable(contacts), []));

test('bad names, reserved words, duplicates and misplaced options are reported', () => {
  const bad: Table = { name: 'Users;', fields: [f({ id: 'a', name: 'select', type: 'text' }), f({ id: 'a', name: 'x', type: 'text', options: ['a'] }), f({ id: 'c', name: 'x', type: 'weird' as never }), f({ id: 'd', name: 'p', type: 'select' }), f({ id: 'e', name: 'j', type: 'json', unique: true })] };
  const p = checkTable(bad).join('\n');
  for (const s of ['table name', 'not allowed', 'two fields have id a', 'two fields have this name', 'unknown type', 'options are 1 to 200', 'cannot be unique', 'options does not apply']) assert.match(p, new RegExp(s));
});

test('defaults must fit their field', () => {
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', default: 'abc' })] }).join(), /default/);
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'select', options: ['a'], default: 'b' })] }).join(), /default/);
  assert.deepEqual(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'boolean', default: false })] }), []);
});

test('checkRow validates, applies defaults and refuses unknown fields', () => {
  const r = checkRow(contacts, { full_name: ' Ada ', email: 'ada@example.com', age: '36' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value, { full_name: 'Ada', email: 'ada@example.com', age: 36, stage: 'lead', tags: null });
  const bad = checkRow(contacts, { age: 200, email: 'nope', stage: 'zzz', evil: 1 });
  assert.ok(!bad.ok);
  if (!bad.ok) {
    const paths = bad.problems.map((p) => p.path).sort();
    assert.deepEqual(paths, ['age', 'email', 'evil', 'full_name', 'stage']);
  }
});

test('checkRow partial updates skip missing fields but still check given ones', () => {
  assert.ok(checkRow(contacts, { age: 5 }, { partial: true }).ok);
  assert.ok(!checkRow(contacts, { age: -5 }, { partial: true }).ok);
});

test('multiselect, date and datetime values are checked', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'tags', type: 'multiselect', options: ['x', 'y'] }), f({ id: 'b', name: 'due', type: 'date' }), f({ id: 'c', name: 'at', type: 'datetime' })] };
  assert.ok(checkRow(t, { tags: ['x'], due: '2026-02-28', at: '2026-02-28T10:00:00Z' }).ok);
  assert.ok(!checkRow(t, { tags: ['z'] }).ok);
  assert.ok(!checkRow(t, { due: '2026-02-30' }).ok);
  assert.ok(!checkRow(t, { at: '2026-02-28 10:00' }).ok);
});

test('findDuplicates finds repeated unique values, case-insensitive for email', () => {
  const d = findDuplicates(contacts, [{ email: 'A@x.com' }, { email: 'a@x.com ' }, { email: 'b@x.com' }, { email: null }, { email: null }]);
  assert.deepEqual(d, [{ field: 'email', value: 'a@x.com', rows: [0, 1] }]);
});

test('conversion kinds', () => {
  const t = (type: Field['type'], extra: Partial<Field> = {}) => f({ id: 'a', name: 'v', type, ...extra });
  assert.equal(conversion(t('integer'), t('decimal')).kind, 'lossless');
  assert.equal(conversion(t('decimal'), t('integer')).kind, 'lossy');
  assert.equal(conversion(t('text'), t('integer')).kind, 'lossy');
  assert.equal(conversion(t('boolean'), t('json')).kind, 'impossible');
  assert.equal(conversion(t('text', { maxLength: 100 }), t('text', { maxLength: 20 })).kind, 'lossy');
  assert.equal(conversion(t('text', { maxLength: 20 }), t('text', { maxLength: 100 })).kind, 'lossless');
  assert.equal(conversion(t('text'), t('text')).kind, 'lossless');
});

test('convertValue and previewConversion show what would fail', () => {
  const from = f({ id: 'a', name: 'v', type: 'text' });
  const to = f({ id: 'a', name: 'v', type: 'integer' });
  const p = previewConversion(from, to, ['12', '3.5', 'abc', '', null, ' 7 ']);
  assert.equal(p.total, 6);
  assert.equal(p.converted, 4);
  assert.deepEqual(p.failures.map((x) => x.value), ['3.5', 'abc']);
  assert.equal(convertValue(from, to, '12').ok, true);
  assert.deepEqual(convertValue(f({ id: 'a', name: 'v', type: 'boolean' }), f({ id: 'a', name: 'v', type: 'integer' }), true), { ok: true, value: 1 });
  assert.equal(convertValue(f({ id: 'a', name: 'v', type: 'json' }), f({ id: 'a', name: 'v', type: 'boolean' }), {}).ok, false);
});

test('createTable writes columns, checks and escaped literals per dialect', () => {
  const pg = createTable(contacts, 'pg').sql[0]!;
  assert.match(pg, /^CREATE TABLE "contacts" \("id" uuid PRIMARY KEY DEFAULT gen_random_uuid\(\), "full_name" varchar\(80\) NOT NULL/);
  assert.match(pg, /"stage" varchar\(100\) DEFAULT 'lead' CHECK \("stage" IN \('lead', 'won', 'it''s lost'\)\)/);
  assert.match(pg, /"age" bigint CHECK \("age" >= 0 AND "age" <= 150\)/);
  assert.match(createTable(contacts, 'mysql').sql[0]!, /^CREATE TABLE `contacts` \(`id` char\(36\) PRIMARY KEY/);
  assert.match(createTable(contacts, 'sqlite').sql[0]!, /"email" TEXT UNIQUE/);
});

test('createTable refuses an unsound table, and backslash or control characters in literals', () => {
  assert.throws(() => createTable({ name: 'drop', fields: [] }), SchemaError);
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 's', type: 'select', options: ['a\\b'] })] }).join(), /option/);
});

test('diff: add, drop (destructive), rename keeps data', () => {
  const after: Table = { name: 'contacts', fields: [contacts.fields[0]!, f({ id: 'b', name: 'work_email', type: 'email', unique: true }), contacts.fields[2]!, contacts.fields[3]!, f({ id: 'z', name: 'phone', type: 'text' })] };
  const steps = diff(contacts, after, 'pg');
  assert.deepEqual(steps.map((s) => s.kind), ['drop-column', 'rename-column', 'add-column']);
  assert.equal(steps[0]!.field, 'tags');
  assert.match(steps[1]!.sql[0]!, /RENAME COLUMN "email" TO "work_email"/);
  assert.deepEqual(needsApproval(steps).map((s) => s.kind), ['drop-column']);
});

test('diff: swapping two names goes through a temporary name', () => {
  const a = f({ id: 'a', name: 'first', type: 'text' });
  const b = f({ id: 'b', name: 'second', type: 'text' });
  const steps = diff({ name: 't', fields: [a, b] }, { name: 't', fields: [{ ...a, name: 'second' }, { ...b, name: 'first' }] }, 'pg');
  assert.equal(steps.length, 4);
  assert.match(steps[0]!.sql[0]!, /TO "a_tmp"/);
});

test('diff: type change uses USING in pg, a copy through a new column in sqlite, and refuses impossible ones', () => {
  const before: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] };
  const after: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer' })] };
  const pg = diff(before, after, 'pg');
  assert.match(pg[0]!.sql[0]!, /ALTER COLUMN "n" TYPE bigint USING CAST\("n" AS bigint\)/);
  assert.equal(pg[0]!.destructive, true);
  const sl = diff(before, after, 'sqlite')[0]!;
  assert.equal(sl.sql.length, 4);
  assert.match(sl.sql[1]!, /UPDATE "t" SET "n_new" = CAST\("n" AS INTEGER\)/);
  assert.throws(() => diff({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'json' })] }, { name: 't', fields: [f({ id: 'a', name: 'n', type: 'boolean' })] }), /cannot be converted/);
});

test('diff: required, unique, default and range changes', () => {
  const before: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer' })] };
  const after: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', required: true, unique: true, default: 3, min: 1 })] };
  const kinds = diff(before, after, 'pg').map((s) => s.kind);
  assert.deepEqual(kinds, ['set-required', 'set-unique', 'set-default', 'set-checks']);
  const back = diff(after, before, 'pg').map((s) => s.kind);
  assert.deepEqual(back, ['drop-required', 'drop-unique', 'drop-default', 'set-checks']);
});

test('diff refuses renaming the table and identical tables give no steps', () => {
  assert.throws(() => diff(contacts, { ...contacts, name: 'people' }), SchemaError);
  assert.deepEqual(diff(contacts, contacts), []);
  assert.equal(dropTable(contacts).destructive, true);
});

test('toMigration runs every statement in order, renewing the lease, and fits the migrations planner', async () => {
  const steps = [createTable(contacts, 'pg'), ...diff(contacts, { ...contacts, fields: [...contacts.fields, f({ id: 'q', name: 'note', type: 'longtext' })] }, 'pg')];
  const ran: string[] = [];
  let renewed = 0;
  const m = toMigration<{ exec(s: string): Promise<void> }>('2026-11-01-contacts', 'contacts table', steps);
  await m.up({ exec: async (s) => void ran.push(s) }, { renew: async () => void renewed++ });
  assert.equal(ran.length, 2);
  assert.equal(renewed, 2);
  assert.match(ran[1]!, /ADD COLUMN "note" text/);
  assert.deepEqual(plan([m], []).pending, ['2026-11-01-contacts']);
});

// ---- Defects found by auditing the block against what it promises: refuse what is malformed, never throw on it.

test('a field may not be called id: the table already has an id primary key column', () => {
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'id', type: 'text' })] }).join(), /field "id": that name is not allowed/);
});

test('min and max must be finite numbers', () => {
  for (const bad of [NaN, Infinity, -Infinity, '1' as never]) {
    assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', min: bad })] }).join(), /min must be a finite number/);
    assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'decimal', max: bad })] }).join(), /max must be a finite number/);
  }
  assert.deepEqual(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', min: -5, max: 5 })] }), []);
});

test('required and unique must be true or false', () => {
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', required: 'yes' as never })] }).join(), /required must be true or false/);
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', unique: 1 as never })] }).join(), /unique must be true or false/);
});

test('a malformed definition is reported, not thrown on', () => {
  assert.deepEqual(checkTable({ name: 't', fields: null as never }), ['fields must be a list']);
  assert.deepEqual(checkTable({ name: 't', fields: [null as never] }), ['field 0: must be an object']);
  assert.deepEqual(checkTable(null as never), ['a table must be an object']);
  assert.match(checkTable({ name: 't', fields: [f({ id: 'a', name: 'p', type: 'select', options: 'abc' as never })] }).join(), /options are 1 to 200 choices/);
});

test('checkRow refuses a row that is not an object, and a whitespace-only value for a required field', () => {
  for (const bad of [null, [], 'x', 5]) {
    assert.deepEqual(checkRow(contacts, bad as never), { ok: false, problems: [{ path: '', code: 'type', message: 'a row must be an object' }] });
  }
  const r = checkRow(contacts, { full_name: '   ' });
  assert.ok(!r.ok);
  if (!r.ok) assert.deepEqual(r.problems, [{ path: 'full_name', code: 'required', message: 'full_name is needed' }]);
  const o = checkRow({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] }, { n: '  ' });
  assert.deepEqual(o, { ok: true, value: { n: null } });
});

test('datetime refuses impossible calendar dates, hours, minutes, seconds and offsets', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'at', type: 'datetime' })] };
  for (const bad of ['2026-02-30T10:00:00Z', '2026-02-29T10:00:00Z', '2026-04-31T10:00:00Z', '2026-13-01T10:00:00Z', '2026-00-10T10:00:00Z', '2026-01-00T10:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T10:60:00Z', '2026-01-01T10:00:60Z', '2026-01-01T10:00:00+24:00', '2026-01-01T10:00:00+05:60', '2026-01-01T00:00Z', '2026-01-01T10:00:00-0800', '2026-01-01T10:00:00+05', '2026-01-01T10:00:00.Z', '2026-01-01T10:00:00.1234567Z', '2026-01-01T10:00:00', '2026-01-01 10:00:00Z']) {
    assert.ok(!checkRow(t, { at: bad }).ok, bad);
  }
  for (const good of ['2024-02-29T10:00:00Z', '2026-12-31T23:59:59Z', '2026-01-01T10:00:00.123456+05:30', '2026-01-01T10:00:00.5Z', '2026-01-01T10:00:00-08:00']) {
    assert.ok(checkRow(t, { at: good }).ok, good);
  }
});

test('a decimal value with more digits after the point than the scale, or too many digits, is refused', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'd', type: 'decimal', scale: 2 }), f({ id: 'b', name: 'e', type: 'decimal' })] };
  assert.ok(checkRow(t, { d: 1.25, e: 0.1 }).ok);
  assert.ok(checkRow(t, { d: -1.2 }).ok);
  const bad = checkRow(t, { d: 1.234 });
  assert.ok(!bad.ok);
  if (!bad.ok) assert.deepEqual(bad.problems, [{ path: 'd', code: 'scale', message: 'd can have at most 2 digits after the point' }]);
  assert.ok(!checkRow(t, { e: 0.001 }).ok);
  assert.ok(!checkRow(t, { d: 1e18 }).ok);
  assert.ok(!checkRow(t, { e: -1e18 }).ok);
  assert.ok(checkRow(t, { d: 999999999999999 }).ok);
});

test('longtext converts to the checked text types like text does', () => {
  const lt = f({ id: 'a', name: 'v', type: 'longtext' });
  for (const to of ['email', 'url', 'uuid', 'select'] as const) assert.equal(conversion(lt, f({ id: 'a', name: 'v', type: to })).kind, 'lossy');
});

// ---- Defects in the SQL the plan writes: what it says must be what the database does.

test('decimal to integer: the SQL cuts the fraction off, as the preview does, instead of rounding', () => {
  const c = conversion(f({ id: 'a', name: 'v', type: 'decimal' }), f({ id: 'a', name: 'v', type: 'integer' }));
  assert.equal(c.cast('"v"', 'pg'), 'CAST(trunc("v") AS bigint)');
  assert.equal(c.cast('`v`', 'mysql'), 'CAST(truncate(`v`, 0) AS signed)');
  assert.equal(c.cast('"v"', 'sqlite'), 'CAST("v" AS INTEGER)');
  assert.deepEqual(convertValue(f({ id: 'a', name: 'v', type: 'decimal' }), f({ id: 'a', name: 'v', type: 'integer' }), 3.7), { ok: true, value: 3 });
  assert.deepEqual(convertValue(f({ id: 'a', name: 'v', type: 'decimal' }), f({ id: 'a', name: 'v', type: 'integer' }), -3.7), { ok: true, value: -3 });
});

test('sqlite cannot change nullability in place: no ALTER COLUMN is written for it, and the step says so', () => {
  const a: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] };
  const b: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', required: true })] };
  const up = diff(a, b, 'sqlite');
  assert.deepEqual(up.map((s) => [s.kind, s.sql, s.destructive]), [['set-required', [], true]]);
  assert.equal(up[0]!.note, 'n becomes required; rows with no value would block this; SQLite cannot change this in place, so the table has to be rebuilt by hand');
  const down = diff(b, a, 'sqlite');
  assert.deepEqual(down.map((s) => [s.kind, s.sql]), [['drop-required', []]]);
  assert.equal(down[0]!.note, 'n is optional again; SQLite cannot change this in place, so the table has to be rebuilt by hand');
});

test('mysql MODIFY COLUMN restates the whole column, so nullability and the default survive a change to something else', () => {
  const base = f({ id: 'a', name: 'n', type: 'text', maxLength: 100 });
  const sql = (a: Field, b: Field) => diff({ name: 't', fields: [a] }, { name: 't', fields: [b] }, 'mysql').flatMap((s) => s.sql);
  assert.deepEqual(sql(base, { ...base, maxLength: 200 }), ['ALTER TABLE `t` MODIFY COLUMN `n` varchar(200) NULL']);
  assert.deepEqual(sql({ ...base, required: true, default: 'x' }, { ...base, maxLength: 200, required: true, default: 'x' }), ["ALTER TABLE `t` MODIFY COLUMN `n` varchar(200) NOT NULL DEFAULT 'x'"]);
  assert.deepEqual(sql(base, { ...base, required: true, default: "it's" }), ["ALTER TABLE `t` MODIFY COLUMN `n` varchar(100) NOT NULL DEFAULT 'it''s'", "ALTER TABLE `t` ALTER COLUMN `n` SET DEFAULT 'it''s'"]);
  assert.deepEqual(sql({ ...base, required: true, default: 'x' }, { ...base, default: 'x' }), ["ALTER TABLE `t` MODIFY COLUMN `n` varchar(100) NULL DEFAULT 'x'"]);
  assert.deepEqual(sql(base, f({ id: 'a', name: 'n', type: 'integer' })), ['ALTER TABLE `t` MODIFY COLUMN `n` bigint NULL']);
  assert.deepEqual(sql({ ...base, required: true, default: 'x' }, { id: 'a', name: 'n', type: 'longtext', required: true, default: 'x' }), ["ALTER TABLE `t` MODIFY COLUMN `n` longtext NOT NULL DEFAULT 'x'"]);
});

test('postgres: dropping a unique constraint names what createTable made (n_key) as well as what diff makes (n_uq)', () => {
  const a: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', unique: true })] };
  const b: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] };
  assert.deepEqual(diff(a, b, 'pg')[0]!.sql, ['ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_key"', 'DROP INDEX IF EXISTS "t_n_uq"']);
  assert.deepEqual(diff(b, a, 'pg')[0]!.sql, ['CREATE UNIQUE INDEX "t_n_uq" ON "t" ("n")']);
});

test('postgres: replacing a CHECK drops the one createTable wrote inline (n_check) as well as the one diff writes (n_chk)', () => {
  const a: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', min: 0 })] };
  const b: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', min: 5 })] };
  assert.deepEqual(diff(a, b, 'pg')[0]!.sql, ['ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_check"', 'ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_chk"', 'ALTER TABLE "t" ADD CONSTRAINT "t_n_chk" CHECK ("n" >= 5)']);
  const c: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer' })] };
  assert.deepEqual(diff(a, c, 'pg')[0]!.sql, ['ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_check"', 'ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_chk"']);
});

test('a type change that also changes the range or choices updates the CHECK, so the old one cannot keep refusing values', () => {
  const sel: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'select', options: ['x', 'y'] })] };
  const txt: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] };
  const steps = diff(sel, txt, 'pg');
  assert.deepEqual(steps.map((s) => s.kind), ['change-type', 'set-checks']);
  assert.deepEqual(steps[1]!.sql, ['ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_check"', 'ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "t_n_chk"']);
  const toInt: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', min: 1 })] };
  assert.deepEqual(diff(txt, toInt, 'pg').map((s) => s.kind), ['change-type', 'set-checks']);
});

test('a default with a control character or a backslash is refused when the table is checked, not only when the SQL is written', () => {
  for (const bad of ['a\\b', 'a\nb', 'a\u0000b', 'a\tb']) {
    assert.deepEqual(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', default: bad })] }), ['field "n": the default cannot have control characters or backslashes']);
    assert.throws(() => createTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', default: bad })] }), SchemaError);
  }
  assert.deepEqual(checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text', default: "it's ok / fine" })] }), []);
});

// ---- Golden tests: the whole plan, every dialect, every type, so no word of the SQL or the notes is unchecked.

const RESERVED_WORDS = ['select', 'insert', 'update', 'delete', 'drop', 'table', 'from', 'where', 'order', 'group', 'user', 'create', 'alter', 'index', 'primary', 'key', 'null', 'default', 'check', 'unique', 'references', 'constraint', 'column', 'and', 'or', 'not', 'in', 'is', 'like', 'join', 'on', 'as', 'union', 'limit', 'offset', 'values', 'set', 'grant', 'all', 'case', 'when', 'then', 'else', 'end', 'exists', 'having', 'distinct', 'desc', 'asc', 'by', 'to', 'with', 'into', 'trigger', 'view', 'rename'];

test('every SQL reserved word is refused as a table name and as a field name', () => {
  for (const w of RESERVED_WORDS) {
    assert.match(checkTable({ name: w, fields: [f({ id: 'a', name: 'ok', type: 'text' })] }).join(), /^table name "/, w);
    assert.deepEqual(checkTable({ name: 't', fields: [f({ id: 'a', name: w, type: 'text' })] }), [`field "${w}": that name is not allowed`], w);
  }
  assert.equal(RESERVED_WORDS.length, 56);
  assert.deepEqual(checkTable({ name: 'selected', fields: [f({ id: 'a', name: 'ordering', type: 'text' })] }), []);
});

test('names are lower case letters, digits and _, start with a letter, and run to 41 characters at most', () => {
  const ok = (n: string) => checkTable({ name: n, fields: [f({ id: 'a', name: 'ok', type: 'text' })] });
  assert.deepEqual(ok('a'), []);
  assert.deepEqual(ok('a1_b2'), []);
  assert.deepEqual(ok('z'.repeat(41)), []);
  for (const bad of ['', 'Users', 'a-b', 'a b', '1a', '_a', 'a;b', "a'b", 'a\n', 'a\nb', 'é', 'z'.repeat(42), 'a.b', 'a"b']) {
    assert.equal(ok(bad).length, 1, JSON.stringify(bad));
    assert.match(ok(bad)[0]!, /^table name ".*" is not allowed \(lower case letters, digits and _, starting with a letter, not a SQL word\)$/, JSON.stringify(bad));
  }
  assert.equal(ok('Users;')[0], 'table name "Users;" is not allowed (lower case letters, digits and _, starting with a letter, not a SQL word)');
  assert.equal(ok('x'.repeat(60) + 'X')[0]!.length > 0, true);
  assert.match(ok('X'.repeat(60))[0]!, /^table name "X{40}" is not allowed/);
  const fld = (n: string) => checkTable({ name: 't', fields: [f({ id: 'a', name: n, type: 'text' })] });
  assert.deepEqual(fld('q'.repeat(41)), []);
  assert.deepEqual(fld('q'.repeat(42)), [`field "${'q'.repeat(40)}": that name is not allowed`]);
  assert.deepEqual(fld('Q'), ['field "Q": that name is not allowed']);
  assert.deepEqual(fld('a\n'), ['field "a\\n": that name is not allowed']);
});

test('field ids: 1 to 40 letters, digits, - and _, and unique', () => {
  const ids = (a: string, b = 'zz') => checkTable({ name: 't', fields: [f({ id: a, name: 'one', type: 'text' }), f({ id: b, name: 'two', type: 'text' })] });
  assert.deepEqual(ids('A_b-9'), []);
  assert.deepEqual(ids('i'.repeat(40)), []);
  for (const bad of ['', 'i'.repeat(41), 'a b', 'a.b', 'a/b', 'é']) assert.deepEqual(ids(bad), ['field "one": id must be 1 to 40 letters, digits, - or _'], JSON.stringify(bad));
  assert.deepEqual(checkTable({ name: 't', fields: [f({ id: 5 as never, name: 'one', type: 'text' })] }), ['field "one": id must be 1 to 40 letters, digits, - or _']);
  assert.deepEqual(ids('x', 'x'), ['field "two": two fields have id x']);
});

test('field limits: 1 to 200 fields, maxLength, scale, min above max, options, defaults', () => {
  const many = (n: number) => ({ name: 't', fields: Array.from({ length: n }, (_, i) => f({ id: `i${i}`, name: `c${i}`, type: 'text' })) });
  assert.deepEqual(checkTable(many(200)), []);
  assert.deepEqual(checkTable(many(201)), ['at most 200 fields']);
  assert.deepEqual(checkTable({ name: 't', fields: [] }), ['a table needs at least one field']);
  const one = (extra: Partial<Field>, type: Field['type'] = 'text') => checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type, ...extra })] });
  assert.deepEqual(one({ maxLength: 4000 }), []);
  assert.deepEqual(one({ maxLength: 4001 }), ['field "n": maxLength is out of range']);
  assert.deepEqual(one({ maxLength: 0 }), ['field "n": maxLength is out of range']);
  assert.deepEqual(one({ maxLength: 1 }), []);
  assert.deepEqual(one({ maxLength: 1.5 }), ['field "n": maxLength is out of range']);
  assert.deepEqual(one({ maxLength: 1_000_000 }, 'longtext'), []);
  assert.deepEqual(one({ maxLength: 1_000_001 }, 'longtext'), ['field "n": maxLength is out of range']);
  assert.deepEqual(one({ scale: 10 }, 'decimal'), []);
  assert.deepEqual(one({ scale: 0 }, 'decimal'), []);
  assert.deepEqual(one({ scale: 11 }, 'decimal'), ['field "n": scale is 0 to 10']);
  assert.deepEqual(one({ scale: -1 }, 'decimal'), ['field "n": scale is 0 to 10']);
  assert.deepEqual(one({ scale: 1.5 }, 'decimal'), ['field "n": scale is 0 to 10']);
  assert.deepEqual(one({ min: 5, max: 5 }, 'integer'), []);
  assert.deepEqual(one({ min: 6, max: 5 }, 'integer'), ['field "n": min is above max']);
  assert.deepEqual(one({ min: 6 }, 'integer'), []);
  assert.deepEqual(one({ max: 6 }, 'integer'), []);
  for (const k of ['maxLength', 'min', 'max', 'scale'] as const) assert.deepEqual(one({ [k]: 1 }, 'boolean'), [`field "n": ${k} does not apply to boolean`]);
  assert.deepEqual(one({ default: 'x' }, 'multiselect'), ['field "n": default does not apply to multiselect', 'field "n": options are 1 to 200 choices', 'field "n": the default "x" is not valid for the field']);
  assert.deepEqual(one({ default: 'x' }, 'json'), ['field "n": default does not apply to json']);
  assert.deepEqual(one({ maxLength: 5 }, 'integer'), ['field "n": maxLength does not apply to integer']);
  assert.deepEqual(one({ scale: 2 }, 'integer'), ['field "n": scale does not apply to integer']);
  assert.deepEqual(one({ options: ['a'] }, 'integer'), ['field "n": options does not apply to integer']);
  assert.deepEqual(one({}, 'wat' as never), ['field "n": unknown type "wat"']);
  assert.deepEqual(one({}, 'constructor' as never), ['field "n": unknown type "constructor"']);
  assert.deepEqual(one({}, 'w'.repeat(30) as never), [`field "n": unknown type "${'w'.repeat(20)}"`]);
  assert.deepEqual(one({ unique: true }, 'multiselect'), ['field "n": options are 1 to 200 choices', 'field "n": multiselect cannot be unique']);
  assert.deepEqual(one({ unique: true }, 'json'), ['field "n": json cannot be unique']);
  assert.deepEqual(one({ unique: true }, 'boolean'), []);
});

test('select options: 1 to 200, distinct, 1 to 100 characters, no control characters or backslashes', () => {
  const opts = (o: unknown, type: Field['type'] = 'select') => checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type, options: o as never })] });
  assert.deepEqual(opts(['a']), []);
  assert.deepEqual(opts(['a'], 'multiselect'), []);
  assert.deepEqual(opts(Array.from({ length: 200 }, (_, i) => `o${i}`)), []);
  assert.deepEqual(opts(Array.from({ length: 201 }, (_, i) => `o${i}`)), ['field "n": options are 1 to 200 choices']);
  assert.deepEqual(opts([]), ['field "n": options are 1 to 200 choices']);
  assert.deepEqual(opts(undefined), ['field "n": options are 1 to 200 choices']);
  assert.deepEqual(opts(['a', 'a']), ['field "n": two options are the same']);
  assert.deepEqual(opts(['x'.repeat(100)]), []);
  assert.deepEqual(opts(['x'.repeat(101)]), [`field "n": option "${'x'.repeat(20)}" is not allowed`]);
  assert.deepEqual(opts(['']), ['field "n": option "" is not allowed']);
  assert.deepEqual(opts([5]), ['field "n": option "5" is not allowed']);
  assert.deepEqual(opts([null]), ['field "n": option "null" is not allowed']);
  assert.deepEqual(opts(['a\u001fb']), ['field "n": option "a\\u001fb" is not allowed']);
  assert.deepEqual(opts(['a\u0020b']), []);
  assert.deepEqual(opts(['a\\b']), ['field "n": option "a\\\\b" is not allowed']);
  assert.deepEqual(opts(["it's"]), []);
  assert.deepEqual(opts(['a', 'b\n']), ['field "n": option "b\\n" is not allowed']);
});

test('defaults: right type, inside the range, and a message that names the problem', () => {
  const d = (type: Field['type'], def: unknown, extra: Partial<Field> = {}) => checkTable({ name: 't', fields: [f({ id: 'a', name: 'n', type, default: def as never, ...extra })] });
  assert.deepEqual(d('integer', 5, { min: 5 }), []);
  assert.deepEqual(d('integer', 4, { min: 5 }), ['field "n": the default 4 is not valid for the field']);
  assert.deepEqual(d('integer', 6, { max: 5 }), ['field "n": the default 6 is not valid for the field']);
  assert.deepEqual(d('text', 'abc', { maxLength: 2 }), ['field "n": the default "abc" is not valid for the field']);
  assert.deepEqual(d('text', 'ab', { maxLength: 2 }), []);
  assert.deepEqual(d('boolean', true), []);
  assert.deepEqual(d('boolean', 'on'), ['field "n": the default must be true or false']);
  assert.deepEqual(d('boolean', 'yes'), ['field "n": the default "yes" is not valid for the field']);
  assert.deepEqual(d('integer', '5'), ['field "n": the default must be a number']);
  assert.deepEqual(d('decimal', '1.5'), ['field "n": the default must be a number']);
  assert.deepEqual(d('text', 5), ['field "n": the default 5 is not valid for the field']);
  assert.deepEqual(d('date', '2026-02-28'), []);
  assert.deepEqual(d('date', '2026-02-30'), ['field "n": the default "2026-02-30" is not valid for the field']);
  assert.deepEqual(d('datetime', '2026-02-28T10:00:00Z'), []);
  assert.deepEqual(d('email', 'a@b.co'), []);
  assert.deepEqual(d('email', 'nope'), ['field "n": the default "nope" is not valid for the field']);
  assert.deepEqual(d('select', 'b', { options: ['a', 'b'] }), []);
  assert.deepEqual(d('uuid', '00000000-0000-4000-8000-000000000000'), []);
  assert.deepEqual(d('url', 'https://a.example/x'), []);
  assert.deepEqual(d('decimal', 1.5, { scale: 1 }), []);
  assert.deepEqual(d('decimal', 1.55, { scale: 1 }), ['field "n": the default 1.55 is not valid for the field']);
});

test('the whole plan for a table of every type: CREATE TABLE in each dialect', () => {
  const all: Table = { name: 'everything', fields: fieldTypes().map((ty, i) => f({ id: `f${i}`, name: `c_${ty}`, type: ty, ...(ty === 'select' || ty === 'multiselect' ? { options: ['a', "b'c"] } : {}), ...(ty === 'text' ? { maxLength: 30, required: true, unique: true } : {}), ...(ty === 'decimal' ? { scale: 3, min: -1, max: 99 } : {}) })) };
  assert.deepEqual(checkTable(all), []);
  assert.deepEqual(createTable(all, 'pg'), { kind: 'create-table', sql: ["CREATE TABLE \"everything\" (\"id\" uuid PRIMARY KEY DEFAULT gen_random_uuid(), \"c_text\" varchar(30) NOT NULL UNIQUE, \"c_longtext\" text, \"c_integer\" bigint, \"c_decimal\" numeric(20,3) CHECK (\"c_decimal\" >= -1 AND \"c_decimal\" <= 99), \"c_boolean\" boolean, \"c_date\" date, \"c_datetime\" timestamptz, \"c_select\" varchar(100) CHECK (\"c_select\" IN ('a', 'b''c')), \"c_multiselect\" jsonb, \"c_email\" varchar(254), \"c_url\" varchar(2048), \"c_uuid\" uuid, \"c_json\" jsonb)"], destructive: false, note: 'create everything with 13 fields' });
  assert.deepEqual(createTable(all, 'sqlite').sql, ["CREATE TABLE \"everything\" (\"id\" TEXT PRIMARY KEY, \"c_text\" TEXT NOT NULL UNIQUE, \"c_longtext\" TEXT, \"c_integer\" INTEGER, \"c_decimal\" NUMERIC CHECK (\"c_decimal\" >= -1 AND \"c_decimal\" <= 99), \"c_boolean\" INTEGER CHECK (\"c_boolean\" IN (0, 1)), \"c_date\" TEXT, \"c_datetime\" TEXT, \"c_select\" TEXT CHECK (\"c_select\" IN ('a', 'b''c')), \"c_multiselect\" TEXT, \"c_email\" TEXT, \"c_url\" TEXT, \"c_uuid\" TEXT, \"c_json\" TEXT)"]);
  assert.deepEqual(createTable(all, 'mysql').sql, ["CREATE TABLE `everything` (`id` char(36) PRIMARY KEY, `c_text` varchar(30) NOT NULL UNIQUE, `c_longtext` longtext, `c_integer` bigint, `c_decimal` decimal(20,3) CHECK (`c_decimal` >= -1 AND `c_decimal` <= 99), `c_boolean` tinyint(1) CHECK (`c_boolean` IN (0, 1)), `c_date` date, `c_datetime` datetime(3), `c_select` varchar(100) CHECK (`c_select` IN ('a', 'b''c')), `c_multiselect` json, `c_email` varchar(254), `c_url` varchar(2048), `c_uuid` char(36), `c_json` json)"]);
  assert.deepEqual(createTable(all).sql, createTable(all, 'pg').sql);
  assert.deepEqual(dropTable(contacts, 'sqlite'), { kind: 'drop-table', sql: ['DROP TABLE "contacts"'], destructive: true, note: 'delete contacts and all its rows' });
  assert.deepEqual(dropTable(contacts, 'mysql').sql, ['DROP TABLE `contacts`']);
  assert.deepEqual(dropTable(contacts).sql, ['DROP TABLE "contacts"']);
});

test('literals in DDL: numbers, booleans per dialect, quotes doubled', () => {
  const t = (type: Field['type'], def: string | number | boolean, extra: Partial<Field> = {}): Table => ({ name: 't', fields: [f({ id: 'a', name: 'n', type, default: def, ...extra })] });
  assert.match(createTable(t('boolean', true), 'pg').sql[0]!, /"n" boolean DEFAULT true\)$/);
  assert.match(createTable(t('boolean', false), 'pg').sql[0]!, /"n" boolean DEFAULT false\)$/);
  assert.match(createTable(t('boolean', true), 'sqlite').sql[0]!, /"n" INTEGER DEFAULT 1 CHECK \("n" IN \(0, 1\)\)\)$/);
  assert.match(createTable(t('boolean', false), 'mysql').sql[0]!, /`n` tinyint\(1\) DEFAULT 0 CHECK \(`n` IN \(0, 1\)\)\)$/);
  assert.match(createTable(t('integer', -7), 'pg').sql[0]!, /"n" bigint DEFAULT -7\)$/);
  assert.match(createTable(t('decimal', 1.5, { scale: 1 }), 'pg').sql[0]!, /"n" numeric\(20,1\) DEFAULT 1.5\)$/);
  assert.match(createTable(t('text', "o'clock"), 'pg').sql[0]!, /DEFAULT 'o''clock'\)$/);
  assert.match(createTable(t('text', "''"), 'mysql').sql[0]!, /DEFAULT ''''''\)$/);
  assert.match(createTable(t('integer', 3, { min: 1, max: 9 }), 'pg').sql[0]!, /"n" bigint DEFAULT 3 CHECK \("n" >= 1 AND "n" <= 9\)\)$/);
  assert.match(createTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', min: 0 })] }, 'pg').sql[0]!, /"n" bigint CHECK \("n" >= 0\)\)$/);
  assert.match(createTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', max: 0 })] }, 'pg').sql[0]!, /"n" bigint CHECK \("n" <= 0\)\)$/);
  assert.match(createTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', required: true, unique: true, default: 1 })] }, 'pg').sql[0]!, /"n" bigint NOT NULL DEFAULT 1 UNIQUE\)$/);
  assert.match(createTable({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] }).note, /^create t with 1 fields$/);
});

test('every conversion between two types: kind, note and the SQL cast in each dialect', () => {
  const t = (type: Field['type'], extra: Partial<Field> = {}) => f({ id: 'a', name: 'v', type, ...extra });
  const table = [
    ["text","text","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["text","longtext","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["text","integer","lossy","text that is not a number would fail or become empty",["CAST(\"v\" AS bigint)","CAST(\"v\" AS INTEGER)","CAST(\"v\" AS signed)"]],
    ["text","decimal","lossy","text that is not a number would fail or become empty",["CAST(\"v\" AS numeric(20,2))","CAST(\"v\" AS NUMERIC)","CAST(\"v\" AS decimal(20,2))"]],
    ["text","boolean","lossy","only true/false/yes/no/1/0 convert",["(lower(\"v\") IN ('true','yes','1','on'))","(lower(\"v\") IN ('true','yes','1','on'))","(lower(\"v\") IN ('true','yes','1','on'))"]],
    ["text","date","lossy","text that is not a date would fail",["CAST(\"v\" AS date)","date(\"v\")","CAST(\"v\" AS date)"]],
    ["text","datetime","lossy","text that is not a date and time would fail",["CAST(\"v\" AS timestamptz)","\"v\"","CAST(\"v\" AS datetime(3))"]],
    ["text","select","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["text","multiselect","lossy","text that is not JSON would fail",["CAST(\"v\" AS jsonb)","\"v\"","CAST(\"v\" AS json)"]],
    ["text","email","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["text","url","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["text","uuid","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["text","json","lossy","text that is not JSON would fail",["CAST(\"v\" AS jsonb)","\"v\"","CAST(\"v\" AS json)"]],
    ["longtext","text","lossy","long values would be cut or refused",["\"v\"","\"v\"","\"v\""]],
    ["longtext","longtext","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["longtext","integer","lossy","text that is not a number would fail or become empty",["CAST(\"v\" AS bigint)","CAST(\"v\" AS INTEGER)","CAST(\"v\" AS signed)"]],
    ["longtext","decimal","lossy","text that is not a number would fail or become empty",["CAST(\"v\" AS numeric(20,2))","CAST(\"v\" AS NUMERIC)","CAST(\"v\" AS decimal(20,2))"]],
    ["longtext","boolean","lossy","only true/false/yes/no/1/0 convert",["(lower(\"v\") IN ('true','yes','1','on'))","(lower(\"v\") IN ('true','yes','1','on'))","(lower(\"v\") IN ('true','yes','1','on'))"]],
    ["longtext","date","lossy","text that is not a date would fail",["CAST(\"v\" AS date)","date(\"v\")","CAST(\"v\" AS date)"]],
    ["longtext","datetime","lossy","text that is not a date and time would fail",["CAST(\"v\" AS timestamptz)","\"v\"","CAST(\"v\" AS datetime(3))"]],
    ["longtext","select","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["longtext","multiselect","lossy","text that is not JSON would fail",["CAST(\"v\" AS jsonb)","\"v\"","CAST(\"v\" AS json)"]],
    ["longtext","email","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["longtext","url","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["longtext","uuid","lossy","values that do not fit the new type would be refused",["\"v\"","\"v\"","\"v\""]],
    ["longtext","json","lossy","text that is not JSON would fail",["CAST(\"v\" AS jsonb)","\"v\"","CAST(\"v\" AS json)"]],
    ["integer","text","lossless","numbers are written out as text",["CAST(\"v\" AS text)","CAST(\"v\" AS TEXT)","CAST(\"v\" AS char)"]],
    ["integer","longtext","lossless","numbers are written out as text",["CAST(\"v\" AS text)","CAST(\"v\" AS TEXT)","CAST(\"v\" AS char)"]],
    ["integer","integer","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["integer","decimal","lossless","whole numbers become decimals",["\"v\"","\"v\"","\"v\""]],
    ["integer","boolean","lossy","zero is false, anything else is true",["(\"v\" <> 0)","(\"v\" <> 0)","(\"v\" <> 0)"]],
    ["integer","date","impossible","a integer cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","datetime","impossible","a integer cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","select","impossible","a integer cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","multiselect","impossible","a integer cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","email","impossible","a integer cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","url","impossible","a integer cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","uuid","impossible","a integer cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["integer","json","impossible","a integer cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","text","lossless","numbers are written out as text",["CAST(\"v\" AS text)","CAST(\"v\" AS TEXT)","CAST(\"v\" AS char)"]],
    ["decimal","longtext","lossless","numbers are written out as text",["CAST(\"v\" AS text)","CAST(\"v\" AS TEXT)","CAST(\"v\" AS char)"]],
    ["decimal","integer","lossy","the fraction is lost",["CAST(trunc(\"v\") AS bigint)","CAST(\"v\" AS INTEGER)","CAST(truncate(\"v\", 0) AS signed)"]],
    ["decimal","decimal","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["decimal","boolean","impossible","a decimal cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","date","impossible","a decimal cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","datetime","impossible","a decimal cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","select","impossible","a decimal cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","multiselect","impossible","a decimal cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","email","impossible","a decimal cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","url","impossible","a decimal cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","uuid","impossible","a decimal cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["decimal","json","impossible","a decimal cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","text","lossless","true and false become text",["CAST(\"v\" AS text)","CAST(\"v\" AS TEXT)","CAST(\"v\" AS char)"]],
    ["boolean","longtext","lossless","true and false become text",["CAST(\"v\" AS text)","CAST(\"v\" AS TEXT)","CAST(\"v\" AS char)"]],
    ["boolean","integer","lossless","true is 1, false is 0",["(\"v\")::int","\"v\"","\"v\""]],
    ["boolean","decimal","impossible","a boolean cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","boolean","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["boolean","date","impossible","a boolean cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","datetime","impossible","a boolean cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","select","impossible","a boolean cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","multiselect","impossible","a boolean cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","email","impossible","a boolean cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","url","impossible","a boolean cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","uuid","impossible","a boolean cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["boolean","json","impossible","a boolean cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","text","lossless","dates are written out as text",["CAST(\"v\" AS text)","\"v\"","CAST(\"v\" AS char)"]],
    ["date","longtext","lossless","dates are written out as text",["CAST(\"v\" AS text)","\"v\"","CAST(\"v\" AS char)"]],
    ["date","integer","impossible","a date cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","decimal","impossible","a date cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","boolean","impossible","a date cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","date","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["date","datetime","lossless","dates become midnight UTC",["(\"v\"::timestamp AT TIME ZONE 'UTC')","\"v\" || 'T00:00:00Z'","CAST(\"v\" AS datetime(3))"]],
    ["date","select","impossible","a date cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","multiselect","impossible","a date cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","email","impossible","a date cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","url","impossible","a date cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","uuid","impossible","a date cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["date","json","impossible","a date cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","text","lossless","dates are written out as text",["CAST(\"v\" AS text)","\"v\"","CAST(\"v\" AS char)"]],
    ["datetime","longtext","lossless","dates are written out as text",["CAST(\"v\" AS text)","\"v\"","CAST(\"v\" AS char)"]],
    ["datetime","integer","impossible","a datetime cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","decimal","impossible","a datetime cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","boolean","impossible","a datetime cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","date","lossy","the time of day is lost",["CAST(\"v\" AS date)","date(\"v\")","CAST(\"v\" AS date)"]],
    ["datetime","datetime","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["datetime","select","impossible","a datetime cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","multiselect","impossible","a datetime cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","email","impossible","a datetime cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","url","impossible","a datetime cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","uuid","impossible","a datetime cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["datetime","json","impossible","a datetime cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","text","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["select","longtext","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["select","integer","impossible","a select cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","decimal","impossible","a select cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","boolean","impossible","a select cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","date","impossible","a select cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","datetime","impossible","a select cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","select","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["select","multiselect","lossless","each choice becomes a list of one",["jsonb_build_array(\"v\")","json_array(\"v\")","json_array(\"v\")"]],
    ["select","email","impossible","a select cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","url","impossible","a select cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","uuid","impossible","a select cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["select","json","impossible","a select cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","text","impossible","a multiselect cannot be converted to a text; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","longtext","impossible","a multiselect cannot be converted to a longtext; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","integer","impossible","a multiselect cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","decimal","impossible","a multiselect cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","boolean","impossible","a multiselect cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","date","impossible","a multiselect cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","datetime","impossible","a multiselect cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","select","lossy","only the first choice is kept",["(\"v\" ->> 0)","json_extract(\"v\", '$[0]')","json_unquote(json_extract(\"v\", '$[0]'))"]],
    ["multiselect","multiselect","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","email","impossible","a multiselect cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","url","impossible","a multiselect cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","uuid","impossible","a multiselect cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["multiselect","json","impossible","a multiselect cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","text","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["email","longtext","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["email","integer","impossible","a email cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","decimal","impossible","a email cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","boolean","impossible","a email cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","date","impossible","a email cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","datetime","impossible","a email cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","select","impossible","a email cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","multiselect","impossible","a email cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","email","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["email","url","impossible","a email cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","uuid","impossible","a email cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["email","json","impossible","a email cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","text","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["url","longtext","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["url","integer","impossible","a url cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","decimal","impossible","a url cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","boolean","impossible","a url cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","date","impossible","a url cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","datetime","impossible","a url cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","select","impossible","a url cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","multiselect","impossible","a url cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","email","impossible","a url cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","url","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["url","uuid","impossible","a url cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["url","json","impossible","a url cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","text","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["uuid","longtext","lossless","text stays text",["\"v\"","\"v\"","\"v\""]],
    ["uuid","integer","impossible","a uuid cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","decimal","impossible","a uuid cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","boolean","impossible","a uuid cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","date","impossible","a uuid cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","datetime","impossible","a uuid cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","select","impossible","a uuid cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","multiselect","impossible","a uuid cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","email","impossible","a uuid cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","url","impossible","a uuid cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["uuid","uuid","lossless","same type",["\"v\"","\"v\"","\"v\""]],
    ["uuid","json","impossible","a uuid cannot be converted to a json; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","text","impossible","a json cannot be converted to a text; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","longtext","impossible","a json cannot be converted to a longtext; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","integer","impossible","a json cannot be converted to a integer; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","decimal","impossible","a json cannot be converted to a decimal; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","boolean","impossible","a json cannot be converted to a boolean; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","date","impossible","a json cannot be converted to a date; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","datetime","impossible","a json cannot be converted to a datetime; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","select","impossible","a json cannot be converted to a select; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","multiselect","impossible","a json cannot be converted to a multiselect; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","email","impossible","a json cannot be converted to a email; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","url","impossible","a json cannot be converted to a url; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","uuid","impossible","a json cannot be converted to a uuid; add a new field and move the data by hand",["\"v\"","\"v\"","\"v\""]],
    ["json","json","lossless","same type",["\"v\"","\"v\"","\"v\""]],
  ] as const;
  for (const [from, to, kind, note, [pg, sqlite, mysql]] of table) {
    const c = conversion(t(from), t(to));
    assert.deepEqual([c.kind, c.note, c.cast('"v"', 'pg'), c.cast('"v"', 'sqlite'), c.cast('"v"', 'mysql')], from === to ? ['lossless', 'same type', '"v"', '"v"', '"v"'] : [kind, note, pg, sqlite, mysql], `${from} to ${to}`);
  }
  assert.equal(table.length, 169);
});

test('conversion between the same type: narrower limits or choices are lossy, wider or equal are not', () => {
  const t = (type: Field['type'], extra: Partial<Field> = {}) => f({ id: 'a', name: 'v', type, ...extra });
  const k = (a: Field, b: Field) => conversion(a, b).kind;
  assert.equal(k(t('text', { maxLength: 100 }), t('text', { maxLength: 99 })), 'lossy');
  assert.equal(k(t('text', { maxLength: 100 }), t('text', { maxLength: 100 })), 'lossless');
  assert.equal(k(t('text'), t('text', { maxLength: 254 })), 'lossy');
  assert.equal(k(t('text'), t('text', { maxLength: 255 })), 'lossless');
  assert.equal(k(t('text', { maxLength: 100 }), t('text')), 'lossless');
  assert.equal(k(t('text'), t('text', { maxLength: 256 })), 'lossless');
  assert.equal(k(t('decimal', { scale: 4 }), t('decimal', { scale: 3 })), 'lossy');
  assert.equal(k(t('decimal', { scale: 3 }), t('decimal', { scale: 4 })), 'lossless');
  assert.equal(k(t('decimal'), t('decimal', { scale: 1 })), 'lossy');
  assert.equal(k(t('decimal', { scale: 2 }), t('decimal')), 'lossless');
  assert.equal(k(t('integer'), t('integer', { min: 0 })), 'lossy');
  assert.equal(k(t('integer', { min: 0 }), t('integer', { min: 1 })), 'lossy');
  assert.equal(k(t('integer', { min: 1 }), t('integer', { min: 0 })), 'lossless');
  assert.equal(k(t('integer', { min: 1 }), t('integer', { min: 1 })), 'lossless');
  assert.equal(k(t('integer', { min: 1 }), t('integer')), 'lossless');
  assert.equal(k(t('integer'), t('integer', { max: 9 })), 'lossy');
  assert.equal(k(t('integer', { max: 9 }), t('integer', { max: 8 })), 'lossy');
  assert.equal(k(t('integer', { max: 9 }), t('integer', { max: 10 })), 'lossless');
  assert.equal(k(t('integer', { max: 9 }), t('integer', { max: 9 })), 'lossless');
  assert.equal(k(t('integer', { max: 9 }), t('integer')), 'lossless');
  assert.equal(k(t('select', { options: ['a', 'b'] }), t('select', { options: ['a'] })), 'lossy');
  assert.equal(k(t('select', { options: ['a'] }), t('select', { options: ['a', 'b'] })), 'lossless');
  assert.equal(k(t('select', { options: ['a', 'b'] }), t('select', { options: ['b', 'a'] })), 'lossless');
  assert.equal(k(t('multiselect', { options: ['a', 'b'] }), t('multiselect', { options: ['a', 'c'] })), 'lossy');
  assert.equal(k(t('select', { options: ['a'] }), t('select')), 'lossless');
  assert.equal(k(t('select'), t('select', { options: ['a'] })), 'lossless');
  assert.equal(conversion(t('text', { maxLength: 100 }), t('text', { maxLength: 20 })).note, 'the new limits or choices are narrower; values outside them would be refused or changed');
  assert.equal(conversion(t('text'), t('text')).note, 'same type');
  assert.equal(conversion(t('text'), t('text')).cast('x', 'pg'), 'x');
  const imp = conversion(t('boolean'), t('json'));
  assert.equal(imp.note, 'a boolean cannot be converted to a json; add a new field and move the data by hand');
  assert.equal(imp.cast('x', 'mysql'), 'x');
});

test('convertValue: what each value becomes in the new type, or why it cannot', () => {
  const t = (type: Field['type'], extra: Partial<Field> = {}) => f({ id: 'a', name: 'v', type, ...extra });
  const cv = (a: Field, b: Field, v: unknown) => convertValue(a, b, v);
  for (const empty of [null, undefined, '']) assert.deepEqual(cv(t('text'), t('integer'), empty), { ok: true, value: null });
  assert.deepEqual(cv(t('decimal'), t('integer'), 3.9), { ok: true, value: 3 });
  assert.deepEqual(cv(t('decimal'), t('integer'), -3.9), { ok: true, value: -3 });
  assert.deepEqual(cv(t('integer'), t('boolean'), 0), { ok: true, value: false });
  assert.deepEqual(cv(t('integer'), t('boolean'), 7), { ok: true, value: true });
  assert.deepEqual(cv(t('boolean'), t('integer'), false), { ok: true, value: 0 });
  assert.deepEqual(cv(t('boolean'), t('integer'), true), { ok: true, value: 1 });
  assert.deepEqual(cv(t('date'), t('datetime'), '2026-02-28'), { ok: true, value: '2026-02-28T00:00:00Z' });
  assert.deepEqual(cv(t('datetime'), t('date'), '2026-02-28T10:30:00Z'), { ok: true, value: '2026-02-28' });
  assert.deepEqual(cv(t('select', { options: ['a'] }), t('multiselect', { options: ['a', 'b'] }), 'a'), { ok: true, value: ['a'] });
  assert.deepEqual(cv(t('multiselect', { options: ['a', 'b'] }), t('select', { options: ['a', 'b'] }), ['b', 'a']), { ok: true, value: 'b' });
  assert.deepEqual(cv(t('multiselect', { options: ['a', 'b'] }), t('select', { options: ['a', 'b'] }), []), { ok: false, reason: 'cannot be read as select' });
  assert.deepEqual(cv(t('multiselect', { options: ['a'] }), t('select', { options: ['a'] }), 'a'), { ok: false, reason: 'cannot be read as select' });
  for (const [s, b] of [['true', true], [' YES ', true], ['1', true], ['on', true], ['false', false], ['No', false], ['0', false], ['off', false]] as const) assert.deepEqual(cv(t('text'), t('boolean'), s), { ok: true, value: b }, s);
  assert.deepEqual(cv(t('text'), t('boolean'), 'maybe'), { ok: false, reason: 'cannot be read as boolean' });
  assert.deepEqual(cv(t('text'), t('json'), '{"a":[1]}'), { ok: true, value: { a: [1] } });
  assert.deepEqual(cv(t('text'), t('json'), '{nope'), { ok: false, reason: 'not valid JSON' });
  assert.deepEqual(cv(t('text'), t('multiselect', { options: ['a'] }), '["a"]'), { ok: true, value: ['a'] });
  assert.deepEqual(cv(t('text'), t('multiselect', { options: ['a'] }), '["z"]').ok, false);
  assert.deepEqual(cv(t('integer'), t('text'), 42), { ok: true, value: '42' });
  assert.deepEqual(cv(t('boolean'), t('longtext'), true), { ok: true, value: 'true' });
  assert.deepEqual(cv(t('integer'), t('longtext'), 0), { ok: true, value: '0' });
  assert.deepEqual(cv(t('integer'), t('text', { maxLength: 1 }), 42), { ok: false, reason: 'v can have at most 1 characters' });
  assert.deepEqual(cv(t('text'), t('integer'), 'abc'), { ok: false, reason: 'v must be a number' });
  assert.deepEqual(cv(t('text'), t('integer'), '3.5'), { ok: false, reason: 'v must be a whole number' });
  assert.deepEqual(cv(t('text'), t('integer', { min: 5 }), '3'), { ok: false, reason: 'v must be at least 5' });
  assert.deepEqual(cv(t('boolean'), t('json'), true), { ok: false, reason: 'a boolean cannot be converted to a json; add a new field and move the data by hand' });
  assert.deepEqual(cv(t('text'), t('email'), 'a@b.co'), { ok: true, value: 'a@b.co' });
  assert.deepEqual(cv(t('text'), t('email'), 'nope').ok, false);
  assert.deepEqual(cv(t('text'), t('date'), '2026-02-30').ok, false);
  assert.deepEqual(cv(t('text'), t('uuid'), '00000000-0000-4000-8000-000000000000').ok, true);
  assert.deepEqual(cv(t('longtext'), t('select', { options: ['a'] }), 'b').ok, false);
});

test('previewConversion counts, lists failures with their index, and stops listing at maxFailures', () => {
  const from = f({ id: 'a', name: 'v', type: 'text' });
  const to = f({ id: 'a', name: 'v', type: 'integer' });
  const p = previewConversion(from, to, ['1', 'x', '2', 'y', 'z'], 2);
  assert.equal(p.total, 5);
  assert.equal(p.converted, 2);
  assert.deepEqual(p.failures, [{ index: 1, value: 'x', reason: 'v must be a number' }, { index: 3, value: 'y', reason: 'v must be a number' }]);
  assert.equal(p.conversion.kind, 'lossy');
  assert.equal(previewConversion(from, to, ['x', 'y']).failures.length, 2);
  assert.equal(previewConversion(from, to, Array.from({ length: 30 }, () => 'x')).failures.length, 20);
  const none = previewConversion(from, to, []);
  assert.deepEqual([none.total, none.converted, none.failures, none.conversion.kind], [0, 0, [], 'lossy']);
  assert.deepEqual(previewConversion(f({ id: 'a', name: 'v', type: 'boolean' }), f({ id: 'a', name: 'v', type: 'json' }), [true]).failures, [{ index: 0, value: true, reason: 'a boolean cannot be converted to a json; add a new field and move the data by hand' }]);
});

test('findDuplicates: unique fields only, blank values skipped, rows listed by index, emails folded', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'code', type: 'text', unique: true }), f({ id: 'b', name: 'mail', type: 'email', unique: true }), f({ id: 'c', name: 'free', type: 'text' }), f({ id: 'd', name: 'n', type: 'integer', unique: true })] };
  const rows = [{ code: 'A', mail: 'X@y.co', free: 1, n: 1 }, { code: 'a', mail: ' x@Y.co', free: 1, n: 2 }, { code: 'A', mail: 'z@y.co', free: 1, n: 1 }, { code: '', mail: undefined, n: 0 }, { code: null, n: 0 }, {}];
  assert.deepEqual(findDuplicates(t, rows), [{ field: 'code', value: 'A', rows: [0, 2] }, { field: 'mail', value: 'x@y.co', rows: [0, 1] }, { field: 'n', value: '1', rows: [0, 2] }, { field: 'n', value: '0', rows: [3, 4] }]);
  assert.deepEqual(findDuplicates(t, []), []);
  assert.deepEqual(findDuplicates(t, [{ code: 'A' }, { code: 'B' }]), []);
  assert.deepEqual(findDuplicates(t, [{ mail: 5 }, { mail: 5 }]), [{ field: 'mail', value: '5', rows: [0, 1] }]);
});

test('checkRow: each type accepts its good values and refuses its bad ones with a path, a code and a message', () => {
  const one = (type: Field['type'], extra: Partial<Field>, value: unknown) => checkRow({ name: 't', fields: [f({ id: 'a', name: 'v', type, ...extra })] }, { v: value });
  const good = (type: Field['type'], extra: Partial<Field>, value: unknown, out: unknown = value) => assert.deepEqual(one(type, extra, value), { ok: true, value: { v: out } }, `${type} ${String(value).slice(0, 30)}`);
  const bad = (type: Field['type'], extra: Partial<Field>, value: unknown, code: string, message: string) => assert.deepEqual(one(type, extra, value), { ok: false, problems: [{ path: 'v', code, message }] }, `${type} ${String(value).slice(0, 30)}`);
  good('text', { maxLength: 3 }, ' abc ', 'abc');
  bad('text', { maxLength: 3 }, 'abcd', 'long', 'v can have at most 3 characters');
  bad('text', {}, 'x'.repeat(256), 'long', 'v can have at most 255 characters');
  good('text', {}, 'x'.repeat(255));
  bad('text', {}, 5, 'type', 'v must be text');
  good('longtext', {}, '  keep  ');
  good('longtext', {}, 'x'.repeat(100_000));
  bad('longtext', {}, 'x'.repeat(100_001), 'long', 'v can have at most 100000 characters');
  good('longtext', { maxLength: 4 }, 'abcd');
  bad('longtext', { maxLength: 4 }, 'abcde', 'long', 'v can have at most 4 characters');
  good('integer', { min: 1, max: 3 }, 3);
  good('integer', { min: 1, max: 3 }, '2', 2);
  bad('integer', { min: 1, max: 3 }, 4, 'max', 'v must be at most 3');
  bad('integer', { min: 1, max: 3 }, 0, 'min', 'v must be at least 1');
  bad('integer', {}, 1.5, 'integer', 'v must be a whole number');
  bad('integer', {}, 'abc', 'type', 'v must be a number');
  good('decimal', { min: 0.5 }, 0.5);
  bad('decimal', { min: 0.5 }, 0.25, 'min', 'v must be at least 0.5');
  good('decimal', { max: 1 }, 1);
  bad('decimal', { max: 1 }, 1.5, 'max', 'v must be at most 1');
  good('decimal', {}, 12.5);
  good('boolean', {}, true);
  good('boolean', {}, 'off', false);
  bad('boolean', {}, 'maybe', 'type', 'v must be yes or no');
  good('date', {}, '2026-02-28');
  bad('date', {}, '2026-02-30', 'date', '2026-02-30 is not a real date');
  good('datetime', {}, '2026-02-28T10:00:00Z');
  bad('datetime', {}, '2026-02-28', 'datetime', 'v must be a date and time with a zone, like 2026-11-26T09:30:00Z');
  bad('datetime', {}, 5, 'datetime', 'v must be a date and time with a zone, like 2026-11-26T09:30:00Z');
  good('select', { options: ['a', 'b'] }, 'b');
  bad('select', { options: ['a', 'b'] }, 'c', 'choice', 'v must be one of: a, b');
  good('multiselect', { options: ['a', 'b'] }, ['a', 'b']);
  assert.deepEqual(one('multiselect', { options: ['a', 'b'] }, ['c']), { ok: false, problems: [{ path: 'v[0]', code: 'choice', message: '0 must be one of: a, b' }] });
  good('email', {}, ' A@B.co ', 'A@B.co');
  good('url', {}, 'https://a.example/x?y=1');
  good('url', {}, 'HTTP://A.example');
  for (const u of ['ftp://a.example', 'javascript:alert(1)', 'https://', 'a.example', 'https://a b', 'https:///x']) bad('url', {}, u, 'pattern', 'that does not look like a web address');
  bad('url', {}, 'https://a.example/' + 'x'.repeat(2048), 'long', 'v can have at most 2048 characters');
  good('uuid', {}, '00000000-0000-4000-8000-00000000abcd');
  good('uuid', {}, 'ABCDEF01-2345-6789-ABCD-EF0123456789');
  for (const u of ['x', '00000000-0000-4000-8000-00000000abc', '00000000-0000-4000-8000-00000000abcde', '0000000g-0000-4000-8000-000000000000', '00000000000040008000000000000000']) bad('uuid', {}, u, 'pattern', 'that is not a UUID');
  good('json', {}, { a: [1, 'x', null] });
  good('json', {}, [1]);
  good('json', {}, 0);
  good('json', {}, false);
  bad('json', {}, { big: 'x'.repeat(1_000_001) }, 'long', 'the JSON is too large');
  good('json', {}, { big: 'x'.repeat(999_000) });
  const cyc: Record<string, unknown> = {};
  cyc['self'] = cyc;
  bad('json', {}, cyc, 'type', 'that is not JSON');
  bad('json', {}, () => 1, 'type', 'that is not JSON');
});

test('checkRow: absent, null and empty values; required; defaults; partial; unknown fields in order', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'req', type: 'text', required: true }), f({ id: 'b', name: 'opt', type: 'integer' }), f({ id: 'c', name: 'def', type: 'integer', default: 7 }), f({ id: 'd', name: 'rdef', type: 'integer', required: true, default: 9 })] };
  assert.deepEqual(checkRow(t, { req: 'x' }), { ok: true, value: { req: 'x', opt: null, def: 7, rdef: 9 } });
  assert.deepEqual(checkRow(t, { req: 'x', opt: null, def: null, rdef: '' }), { ok: false, problems: [{ path: 'rdef', code: 'required', message: 'rdef is needed' }] });
  assert.deepEqual(checkRow(t, { req: 'x', def: null }), { ok: true, value: { req: 'x', opt: null, def: null, rdef: 9 } });
  assert.deepEqual(checkRow(t, { req: 'x', def: '' }), { ok: true, value: { req: 'x', opt: null, def: null, rdef: 9 } });
  assert.deepEqual(checkRow(t, { req: 'x', opt: '' }), { ok: true, value: { req: 'x', opt: null, def: 7, rdef: 9 } });
  assert.deepEqual(checkRow(t, { req: null }), { ok: false, problems: [{ path: 'req', code: 'required', message: 'req is needed' }] });
  assert.deepEqual(checkRow(t, {}), { ok: false, problems: [{ path: 'req', code: 'required', message: 'req is needed' }] });
  assert.deepEqual(checkRow(t, { req: 'x', zed: 1, alpha: 2 }), { ok: false, problems: [{ path: 'zed', code: 'unknown', message: 'zed is not a field of t' }, { path: 'alpha', code: 'unknown', message: 'alpha is not a field of t' }] });
  assert.deepEqual(checkRow(t, { opt: 3 }, { partial: true }), { ok: true, value: { opt: 3 } });
  assert.deepEqual(checkRow(t, { opt: null }, { partial: true }), { ok: true, value: { opt: null } });
  assert.deepEqual(checkRow(t, { req: null }, { partial: true }), { ok: false, problems: [{ path: 'req', code: 'required', message: 'req is needed' }] });
  assert.deepEqual(checkRow(t, {}, { partial: true }), { ok: true, value: {} });
  assert.deepEqual(checkRow(t, { req: 'x' }, { partial: false }).ok, true);
  assert.deepEqual(checkRow(t, { req: 'x', opt: 'abc', def: 1.5 }), { ok: false, problems: [{ path: 'opt', code: 'type', message: 'opt must be a number' }, { path: 'def', code: 'integer', message: 'def must be a whole number' }] });
  assert.deepEqual(checkRow(t, JSON.parse('{"req":"x","__proto__":{"opt":1}}')), { ok: false, problems: [{ path: '__proto__', code: 'unknown', message: '__proto__ is not a field of t' }] });
  assert.throws(() => checkRow({ name: 'drop', fields: [] }, {}), SchemaError);
  assert.throws(() => checkRow({ name: 't', fields: [f({ id: 'a', name: 'x', type: 'text' }), f({ id: 'b', name: 'x', type: 'text' })] }, {}), /two fields have this name/);
});

test('the plan for a table that changes in every way, per dialect', () => {
  const F = (o: Field): Field => o;
  const before: Table = { name: 't', fields: [F({ id: 'a', name: 'a_txt', type: 'text', maxLength: 100 }), F({ id: 'b', name: 'b_int', type: 'integer' }), F({ id: 'c', name: 'c_dec', type: 'decimal', scale: 4 }), F({ id: 'd', name: 'd_sel', type: 'select', options: ['x', 'y'] }), F({ id: 'e', name: 'e_uni', type: 'text', unique: true, required: true, default: 'q' }), F({ id: 'f', name: 'f_drop', type: 'text' }), F({ id: 'g', name: 'g_ren', type: 'boolean' }), F({ id: 'h', name: 'h_num', type: 'integer', min: 0, max: 10 }), F({ id: 'i', name: 'i_txt', type: 'text' })] };
  const after: Table = { name: 't', fields: [F({ id: 'a', name: 'a_txt', type: 'text', maxLength: 50 }), F({ id: 'b', name: 'b_int', type: 'decimal' }), F({ id: 'c', name: 'c_dec', type: 'decimal', scale: 6 }), F({ id: 'd', name: 'd_sel', type: 'select', options: ['x', 'z'] }), F({ id: 'e', name: 'e_uni', type: 'text', unique: false, required: false }), F({ id: 'g', name: 'g_new', type: 'boolean', required: true, unique: true, default: true }), F({ id: 'h', name: 'h_num', type: 'integer', min: 1, max: 20, default: 3 }), F({ id: 'i', name: 'i_txt', type: 'integer' }), F({ id: 'j', name: 'j_add', type: 'longtext', required: true }), F({ id: 'k', name: 'k_add', type: 'multiselect', options: ['a'] })] };
  const expected = {"pg":[{"kind":"drop-column","field":"f_drop","sql":["ALTER TABLE \"t\" DROP COLUMN \"f_drop\""],"destructive":true,"note":"delete the f_drop column and its values"},{"kind":"rename-column","field":"g_new","sql":["ALTER TABLE \"t\" RENAME COLUMN \"g_ren\" TO \"g_new\""],"destructive":false,"note":"rename g_ren to g_new"},{"kind":"change-type","field":"a_txt","sql":["ALTER TABLE \"t\" ALTER COLUMN \"a_txt\" TYPE varchar(50)"],"destructive":true,"note":"the new size is smaller; longer values would be refused"},{"kind":"change-type","field":"b_int","sql":["ALTER TABLE \"t\" ALTER COLUMN \"b_int\" TYPE numeric(20,2) USING \"b_int\""],"destructive":false,"note":"integer to decimal: whole numbers become decimals"},{"kind":"change-type","field":"c_dec","sql":["ALTER TABLE \"t\" ALTER COLUMN \"c_dec\" TYPE numeric(20,6)"],"destructive":false,"note":"the new size is larger"},{"kind":"set-checks","field":"d_sel","sql":["ALTER TABLE \"t\" DROP CONSTRAINT IF EXISTS \"t_d_sel_check\"","ALTER TABLE \"t\" DROP CONSTRAINT IF EXISTS \"t_d_sel_chk\"","ALTER TABLE \"t\" ADD CONSTRAINT \"t_d_sel_chk\" CHECK (\"d_sel\" IN ('x', 'z'))"],"destructive":true,"note":"d_sel: the allowed range or choices changed; existing values outside them would block this"},{"kind":"drop-required","field":"e_uni","sql":["ALTER TABLE \"t\" ALTER COLUMN \"e_uni\" DROP NOT NULL"],"destructive":false,"note":"e_uni is optional again"},{"kind":"drop-unique","field":"e_uni","sql":["ALTER TABLE \"t\" DROP CONSTRAINT IF EXISTS \"t_e_uni_key\"","DROP INDEX IF EXISTS \"t_e_uni_uq\""],"destructive":false,"note":"e_uni no longer has to be unique"},{"kind":"drop-default","field":"e_uni","sql":["ALTER TABLE \"t\" ALTER COLUMN \"e_uni\" DROP DEFAULT"],"destructive":false,"note":"e_uni has no default"},{"kind":"set-required","field":"g_new","sql":["ALTER TABLE \"t\" ALTER COLUMN \"g_new\" SET NOT NULL"],"destructive":true,"note":"g_new becomes required; rows with no value would block this"},{"kind":"set-unique","field":"g_new","sql":["CREATE UNIQUE INDEX \"t_g_new_uq\" ON \"t\" (\"g_new\")"],"destructive":true,"note":"g_new must be unique; repeated values would block this"},{"kind":"set-default","field":"g_new","sql":["ALTER TABLE \"t\" ALTER COLUMN \"g_new\" SET DEFAULT true"],"destructive":false,"note":"g_new defaults to true"},{"kind":"set-default","field":"h_num","sql":["ALTER TABLE \"t\" ALTER COLUMN \"h_num\" SET DEFAULT 3"],"destructive":false,"note":"h_num defaults to 3"},{"kind":"set-checks","field":"h_num","sql":["ALTER TABLE \"t\" DROP CONSTRAINT IF EXISTS \"t_h_num_check\"","ALTER TABLE \"t\" DROP CONSTRAINT IF EXISTS \"t_h_num_chk\"","ALTER TABLE \"t\" ADD CONSTRAINT \"t_h_num_chk\" CHECK (\"h_num\" >= 1 AND \"h_num\" <= 20)"],"destructive":true,"note":"h_num: the allowed range or choices changed; existing values outside them would block this"},{"kind":"change-type","field":"i_txt","sql":["ALTER TABLE \"t\" ALTER COLUMN \"i_txt\" TYPE bigint USING CAST(\"i_txt\" AS bigint)"],"destructive":true,"note":"text to integer: text that is not a number would fail or become empty"},{"kind":"add-column","field":"j_add","sql":["ALTER TABLE \"t\" ADD COLUMN \"j_add\" text NOT NULL"],"destructive":false,"note":"add j_add (longtext); existing rows have no value, so the database will refuse unless the table is empty"},{"kind":"add-column","field":"k_add","sql":["ALTER TABLE \"t\" ADD COLUMN \"k_add\" jsonb"],"destructive":false,"note":"add k_add (multiselect)"}],"sqlite":[{"kind":"drop-column","field":"f_drop","sql":["ALTER TABLE \"t\" DROP COLUMN \"f_drop\""],"destructive":true,"note":"delete the f_drop column and its values"},{"kind":"rename-column","field":"g_new","sql":["ALTER TABLE \"t\" RENAME COLUMN \"g_ren\" TO \"g_new\""],"destructive":false,"note":"rename g_ren to g_new"},{"kind":"change-type","field":"a_txt","sql":[],"destructive":true,"note":"the new size is smaller; longer values would be refused"},{"kind":"change-type","field":"b_int","sql":["ALTER TABLE \"t\" ADD COLUMN \"b_int_new\" NUMERIC","UPDATE \"t\" SET \"b_int_new\" = \"b_int\"","ALTER TABLE \"t\" DROP COLUMN \"b_int\"","ALTER TABLE \"t\" RENAME COLUMN \"b_int_new\" TO \"b_int\""],"destructive":false,"note":"integer to decimal: whole numbers become decimals"},{"kind":"set-checks","field":"d_sel","sql":[],"destructive":true,"note":"d_sel: the allowed range or choices changed; existing values outside them would block this"},{"kind":"drop-required","field":"e_uni","sql":[],"destructive":false,"note":"e_uni is optional again; SQLite cannot change this in place, so the table has to be rebuilt by hand"},{"kind":"drop-unique","field":"e_uni","sql":["DROP INDEX \"t_e_uni_uq\""],"destructive":false,"note":"e_uni no longer has to be unique"},{"kind":"drop-default","field":"e_uni","sql":[],"destructive":false,"note":"e_uni has no default"},{"kind":"set-required","field":"g_new","sql":[],"destructive":true,"note":"g_new becomes required; rows with no value would block this; SQLite cannot change this in place, so the table has to be rebuilt by hand"},{"kind":"set-unique","field":"g_new","sql":["CREATE UNIQUE INDEX \"t_g_new_uq\" ON \"t\" (\"g_new\")"],"destructive":true,"note":"g_new must be unique; repeated values would block this"},{"kind":"set-default","field":"g_new","sql":[],"destructive":false,"note":"g_new defaults to true"},{"kind":"set-default","field":"h_num","sql":[],"destructive":false,"note":"h_num defaults to 3"},{"kind":"set-checks","field":"h_num","sql":[],"destructive":true,"note":"h_num: the allowed range or choices changed; existing values outside them would block this"},{"kind":"change-type","field":"i_txt","sql":["ALTER TABLE \"t\" ADD COLUMN \"i_txt_new\" INTEGER","UPDATE \"t\" SET \"i_txt_new\" = CAST(\"i_txt\" AS INTEGER)","ALTER TABLE \"t\" DROP COLUMN \"i_txt\"","ALTER TABLE \"t\" RENAME COLUMN \"i_txt_new\" TO \"i_txt\""],"destructive":true,"note":"text to integer: text that is not a number would fail or become empty"},{"kind":"add-column","field":"j_add","sql":["ALTER TABLE \"t\" ADD COLUMN \"j_add\" TEXT NOT NULL"],"destructive":false,"note":"add j_add (longtext); existing rows have no value, so the database will refuse unless the table is empty"},{"kind":"add-column","field":"k_add","sql":["ALTER TABLE \"t\" ADD COLUMN \"k_add\" TEXT"],"destructive":false,"note":"add k_add (multiselect)"}],"mysql":[{"kind":"drop-column","field":"f_drop","sql":["ALTER TABLE `t` DROP COLUMN `f_drop`"],"destructive":true,"note":"delete the f_drop column and its values"},{"kind":"rename-column","field":"g_new","sql":["ALTER TABLE `t` RENAME COLUMN `g_ren` TO `g_new`"],"destructive":false,"note":"rename g_ren to g_new"},{"kind":"change-type","field":"a_txt","sql":["ALTER TABLE `t` MODIFY COLUMN `a_txt` varchar(50) NULL"],"destructive":true,"note":"the new size is smaller; longer values would be refused"},{"kind":"change-type","field":"b_int","sql":["ALTER TABLE `t` MODIFY COLUMN `b_int` decimal(20,2) NULL"],"destructive":false,"note":"integer to decimal: whole numbers become decimals"},{"kind":"change-type","field":"c_dec","sql":["ALTER TABLE `t` MODIFY COLUMN `c_dec` decimal(20,6) NULL"],"destructive":false,"note":"the new size is larger"},{"kind":"set-checks","field":"d_sel","sql":[],"destructive":true,"note":"d_sel: the allowed range or choices changed; existing values outside them would block this"},{"kind":"drop-required","field":"e_uni","sql":["ALTER TABLE `t` MODIFY COLUMN `e_uni` varchar(255) NULL"],"destructive":false,"note":"e_uni is optional again"},{"kind":"drop-unique","field":"e_uni","sql":["DROP INDEX `t_e_uni_uq` ON `t`"],"destructive":false,"note":"e_uni no longer has to be unique"},{"kind":"drop-default","field":"e_uni","sql":["ALTER TABLE `t` ALTER COLUMN `e_uni` DROP DEFAULT"],"destructive":false,"note":"e_uni has no default"},{"kind":"set-required","field":"g_new","sql":["ALTER TABLE `t` MODIFY COLUMN `g_new` tinyint(1) NOT NULL DEFAULT 1"],"destructive":true,"note":"g_new becomes required; rows with no value would block this"},{"kind":"set-unique","field":"g_new","sql":["CREATE UNIQUE INDEX `t_g_new_uq` ON `t` (`g_new`)"],"destructive":true,"note":"g_new must be unique; repeated values would block this"},{"kind":"set-default","field":"g_new","sql":["ALTER TABLE `t` ALTER COLUMN `g_new` SET DEFAULT 1"],"destructive":false,"note":"g_new defaults to true"},{"kind":"set-default","field":"h_num","sql":["ALTER TABLE `t` ALTER COLUMN `h_num` SET DEFAULT 3"],"destructive":false,"note":"h_num defaults to 3"},{"kind":"set-checks","field":"h_num","sql":[],"destructive":true,"note":"h_num: the allowed range or choices changed; existing values outside them would block this"},{"kind":"change-type","field":"i_txt","sql":["ALTER TABLE `t` MODIFY COLUMN `i_txt` bigint NULL"],"destructive":true,"note":"text to integer: text that is not a number would fail or become empty"},{"kind":"add-column","field":"j_add","sql":["ALTER TABLE `t` ADD COLUMN `j_add` longtext NOT NULL"],"destructive":false,"note":"add j_add (longtext); existing rows have no value, so the database will refuse unless the table is empty"},{"kind":"add-column","field":"k_add","sql":["ALTER TABLE `t` ADD COLUMN `k_add` json"],"destructive":false,"note":"add k_add (multiselect)"}]};
  for (const d of ['pg', 'sqlite', 'mysql'] as const) assert.deepEqual(diff(before, after, d), expected[d], d);
  assert.deepEqual(diff(before, after), expected.pg);
  assert.deepEqual(needsApproval(diff(before, after, 'pg')).map((s) => s.kind + ':' + s.field), ['drop-column:f_drop', 'change-type:a_txt', 'set-checks:d_sel', 'set-required:g_new', 'set-unique:g_new', 'set-checks:h_num', 'change-type:i_txt']);
});

// ---- Survivors of the first gauge: boundaries, fall-through combinations and messages.

test('datetime leap years, offset limits and non-string values', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'at', type: 'datetime' })] };
  for (const good of ['2000-02-29T00:00:00Z', '2024-02-29T00:00:00Z', '2026-01-01T00:00:00+23:00', '2026-01-01T00:00:00+05:59', '2026-01-01T00:00:00-23:59']) assert.ok(checkRow(t, { at: good }).ok, good);
  for (const bad of ['1900-02-29T00:00:00Z', '2100-02-29T00:00:00Z', '2026-01-01T00:00:00+23:60']) assert.ok(!checkRow(t, { at: bad }).ok, bad);
  const sneaky = { toString: () => '2026-01-01T00:00:00Z' };
  assert.ok(!REGISTRY.datetime.schema(t.fields[0]!).check(sneaky, 'at').ok);
});

test('the type checks name the path, or say "this" and "(input)" when there is none, and return themselves from optional()', () => {
  const dt = f({ id: 'a', name: 'n', type: 'datetime' });
  assert.deepEqual(REGISTRY.datetime.schema(dt).check('x', ''), { ok: false, problems: [{ path: '(input)', code: 'datetime', message: 'this must be a date and time with a zone, like 2026-11-26T09:30:00Z' }] });
  const dec = f({ id: 'a', name: 'n', type: 'decimal', scale: 1 });
  assert.deepEqual(REGISTRY.decimal.schema(dec).check(1e19, ''), { ok: false, problems: [{ path: '(input)', code: 'big', message: 'this has too many digits before the point' }] });
  assert.deepEqual(REGISTRY.decimal.schema(dec).check(1e19, 'n'), { ok: false, problems: [{ path: 'n', code: 'big', message: 'n has too many digits before the point' }] });
  assert.deepEqual(REGISTRY.decimal.schema(dec).check(1.25, ''), { ok: false, problems: [{ path: '(input)', code: 'scale', message: 'this can have at most 1 digits after the point' }] });
  assert.deepEqual(REGISTRY.decimal.schema(dec).check(1.25, 'n'), { ok: false, problems: [{ path: 'n', code: 'scale', message: 'n can have at most 1 digits after the point' }] });
  assert.deepEqual(REGISTRY.decimal.schema(f({ id: 'a', name: 'n', type: 'decimal', scale: 1 })).check(99999999999999999, 'n'), { ok: true, value: 99999999999999999 });
  const js = f({ id: 'a', name: 'n', type: 'json' });
  assert.deepEqual(REGISTRY.json.schema(js).check(() => 1, ''), { ok: false, problems: [{ path: '(input)', code: 'type', message: 'that is not JSON' }] });
  const cyc: Record<string, unknown> = {};
  cyc['c'] = cyc;
  assert.deepEqual(REGISTRY.json.schema(js).check(cyc, ''), { ok: false, problems: [{ path: '(input)', code: 'type', message: 'that is not JSON' }] });
  assert.deepEqual(REGISTRY.json.schema(js).check('x'.repeat(1_000_000 - 2), ''), { ok: true, value: 'x'.repeat(1_000_000 - 2) });
  assert.deepEqual(REGISTRY.json.schema(js).check('x'.repeat(1_000_000 - 1), ''), { ok: false, problems: [{ path: '(input)', code: 'long', message: 'the JSON is too large' }] });
  for (const [k, def] of [['json', js], ['datetime', dt], ['decimal', dec]] as const) {
    const sch = REGISTRY[k].schema(def);
    assert.equal(sch.optional(), sch, k);
  }
});

test('a select or multiselect with no options accepts nothing; a multiselect holds at most 100 values; url and uuid are anchored', () => {
  assert.equal(REGISTRY.select.schema(f({ id: 'a', name: 'n', type: 'select' })).check('Stryker was here', 'n').ok, false);
  assert.equal(REGISTRY.multiselect.schema(f({ id: 'a', name: 'n', type: 'multiselect' })).check(['Stryker was here'], 'n').ok, false);
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'multiselect', options: ['a'] })] };
  assert.ok(checkRow(t, { n: Array(100).fill('a') }).ok);
  assert.deepEqual(checkRow(t, { n: Array(101).fill('a') }), { ok: false, problems: [{ path: 'n', code: 'max', message: 'n can have at most 100' }] });
  const u = (type: 'url' | 'uuid', v: string) => checkRow({ name: 't', fields: [f({ id: 'a', name: 'n', type })] }, { n: v }).ok;
  assert.equal(u('url', 'xhttps://a.example'), false);
  assert.equal(u('url', 'https://a.example'), true);
  assert.equal(u('uuid', 'x00000000-0000-4000-8000-000000000000'), false);
  assert.equal(u('uuid', '00000000-0000-4000-8000-000000000000x'), false);
});

test('a table problem list is joined with "; " in the SchemaError', () => {
  assert.throws(() => createTable({ name: 'drop', fields: [] }), { message: 'table name "drop" is not allowed (lower case letters, digits and _, starting with a letter, not a SQL word); a table needs at least one field' });
});

test('findDuplicates ignores blank values, however many there are', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'code', type: 'text', unique: true })] };
  assert.deepEqual(findDuplicates(t, [{ code: '' }, { code: '' }, { code: null }, { code: null }, {}, {}]), []);
});

test('convertValue only converts the pairs it was written for', () => {
  const t = (type: Field['type'], extra: Partial<Field> = {}) => f({ id: 'a', name: 'v', type, ...extra });
  assert.equal(convertValue(t('text'), t('integer'), 3.5).ok, false);
  assert.deepEqual(convertValue(t('decimal'), t('integer'), 3.5), { ok: true, value: 3 });
  assert.deepEqual(convertValue(t('decimal'), t('text'), 3.7), { ok: true, value: '3.7' });
  assert.equal(convertValue(t('decimal'), t('integer'), '3.5').ok, false);
  assert.deepEqual(convertValue(t('text'), t('datetime'), '2026-02-28T10:00:00Z'), { ok: true, value: '2026-02-28T10:00:00Z' });
  assert.deepEqual(convertValue(t('date'), t('text'), '2026-02-28'), { ok: true, value: '2026-02-28' });
  assert.equal(convertValue(t('text'), t('date'), '2026-02-28T10:00:00Z').ok, false);
  assert.deepEqual(convertValue(t('datetime'), t('text'), '2026-02-28T10:00:00Z'), { ok: true, value: '2026-02-28T10:00:00Z' });
  assert.deepEqual(convertValue(t('text'), t('select', { options: ['a'] }), 'a'), { ok: true, value: 'a' });
  assert.deepEqual(convertValue(t('select', { options: ['a'] }), t('select', { options: ['a'] }), 'a'), { ok: true, value: 'a' });
  assert.deepEqual(convertValue(t('multiselect', { options: ['a'] }), t('multiselect', { options: ['a'] }), ['a']), { ok: true, value: ['a'] });
  assert.deepEqual(convertValue(t('boolean'), t('boolean'), true), { ok: true, value: true });
  assert.deepEqual(convertValue(t('json'), t('json'), { a: 1 }), { ok: true, value: { a: 1 } });
  assert.deepEqual(convertValue(t('integer'), t('integer'), 5), { ok: true, value: 5 });
});

test('diff details: a lone max change, scale narrowing, table rename message, add-with-default, swap temp names, migration verify', async () => {
  const one = (extra: Partial<Field>) => ({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'integer', ...extra })] });
  assert.deepEqual(diff(one({ min: 1, max: 5 }), one({ min: 1, max: 6 }), 'pg').map((s) => s.kind), ['set-checks']);
  assert.deepEqual(diff(one({ min: 1, max: 5 }), one({ min: 1, max: 5 }), 'pg'), []);
  const dec = (scale: number): Table => ({ name: 't', fields: [f({ id: 'a', name: 'n', type: 'decimal', scale })] });
  const narrow = diff(dec(4), dec(2), 'pg');
  assert.deepEqual(narrow.map((s) => [s.kind, s.destructive, s.sql]), [['change-type', true, ['ALTER TABLE "t" ALTER COLUMN "n" TYPE numeric(20,2)']]]);
  assert.deepEqual(diff(dec(2), dec(4), 'pg').map((s) => [s.kind, s.destructive, s.note]), [['change-type', false, 'the new size is larger']]);
  assert.deepEqual(diff(dec(2), dec(4), 'sqlite'), []);
  assert.throws(() => diff({ name: 'a', fields: contacts.fields }, { name: 'b', fields: contacts.fields }), { message: 'renaming a table is not part of a diff; create the new one and move the data' });
  const base: Table = { name: 't', fields: [f({ id: 'a', name: 'n', type: 'text' })] };
  const add = (extra: Partial<Field>) => diff(base, { name: 't', fields: [...base.fields, f({ id: 'b', name: 'm', type: 'text', ...extra })] }, 'pg')[0]!.note;
  assert.equal(add({ required: true }), 'add m (text); existing rows have no value, so the database will refuse unless the table is empty');
  assert.equal(add({ required: true, default: 'x' }), 'add m (text)');
  assert.equal(add({}), 'add m (text)');
  const a = f({ id: 'X-1', name: 'first', type: 'text' });
  const b = f({ id: 'Y.2'.replace('.', '_'), name: 'second', type: 'text' });
  const swap = diff({ name: 't', fields: [a, b] }, { name: 't', fields: [{ ...a, name: 'second' }, { ...b, name: 'first' }] }, 'mysql');
  assert.deepEqual(swap, [
    { kind: 'rename-column', field: 'second', sql: ['ALTER TABLE `t` RENAME COLUMN `first` TO `x_1_tmp`'], destructive: false, note: 'rename first to second' },
    { kind: 'rename-column', field: 'first', sql: ['ALTER TABLE `t` RENAME COLUMN `second` TO `y_2_tmp`'], destructive: false, note: 'rename second to first' },
    { kind: 'rename-column', field: 'second', sql: ['ALTER TABLE `t` RENAME COLUMN `x_1_tmp` TO `second`'], destructive: false, note: 'finish renaming to second' },
    { kind: 'rename-column', field: 'first', sql: ['ALTER TABLE `t` RENAME COLUMN `y_2_tmp` TO `first`'], destructive: false, note: 'finish renaming to first' },
  ]);
  const verify = async () => true;
  assert.equal(toMigration('i', 'd', [], verify).verify, verify);
  assert.equal('verify' in toMigration('i', 'd', []), false);
});

test('datetime must be exactly a date and time: nothing before it, nothing after it', () => {
  const t: Table = { name: 't', fields: [f({ id: 'a', name: 'at', type: 'datetime' })] };
  for (const bad of ['x2026-01-01T00:00:00Z', '2026-01-01T00:00:00Zx', ' 2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z ', '2026-01-01T00:00:00Z\n']) assert.ok(!checkRow(t, { at: bad }).ok, JSON.stringify(bad));
});

test('a table or field name that is not text is refused, not read as its string form', () => {
  const ok = f({ id: 'a', name: 'x', type: 'text' });
  const nameless = { fields: [ok] } as unknown as Table;
  for (const name of [undefined, null, ['abc'], { toString: () => 'abc' }, 5]) {
    assert.match(checkTable({ ...nameless, name } as unknown as Table).join('\n'), /table name/, String(name));
    assert.match(checkTable({ name: 'ok', fields: [{ ...ok, name }] } as unknown as Table).join('\n'), /that name is not allowed/, String(name));
  }
  assert.throws(() => createTable(nameless), SchemaError);
});

test('a value of the wrong kind is not stringified into a text field by a conversion', () => {
  const t = (type: Field['type']) => f({ id: 'a', name: 'v', type });
  for (const to of ['text', 'longtext'] as const) {
    assert.equal(convertValue(t('text'), t(to), { a: 1 }).ok, false);
    assert.equal(convertValue(t('longtext'), t(to), ['a']).ok, false);
  }
  assert.deepEqual(convertValue(t('integer'), t('text'), 5), { ok: true, value: '5' });
  assert.deepEqual(convertValue(t('boolean'), t('longtext'), false), { ok: true, value: 'false' });
});
