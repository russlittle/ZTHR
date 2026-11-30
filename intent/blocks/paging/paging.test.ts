import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadQuery, ListPrefs, page, type ListSpec, type Op } from './index.ts';

type Bill = { id: string; name: string; due: string; amount: number };
const spec: ListSpec<Bill> = { sortable: ['due', 'amount', 'name'], filterable: { amount: ['gte', 'lt'], name: ['contains'] }, idField: 'id', maxPage: 2 };
const rows: Bill[] = [
  { id: 'a', name: 'Rent', due: '2026-12-01', amount: 900 },
  { id: 'b', name: 'Power', due: '2026-12-01', amount: 80 },
  { id: 'c', name: 'Phone', due: '2026-11-20', amount: 45 },
  { id: 'd', name: 'Water', due: '2026-12-10', amount: 30 },
  { id: 'e', name: 'Car', due: '2026-12-01', amount: 300 },
];

test('pages walk every row once, in a stable order, ties broken by id', () => {
  const seen: string[] = [];
  let after: string | null = null;
  do {
    const p: { rows: Bill[]; next: string | null } = page(spec, rows, { sort: { field: 'due', dir: 'asc' }, ...(after ? { after } : {}) });
    seen.push(...p.rows.map((r) => r.id));
    after = p.next;
  } while (after);
  assert.deepEqual(seen, ['c', 'a', 'b', 'e', 'd']);
});

test('a row added before the cursor does not shift the next page', () => {
  const first = page(spec, rows, { sort: { field: 'amount', dir: 'desc' } });
  assert.deepEqual(first.rows.map((r) => r.id), ['a', 'e']);
  const more = [...rows, { id: 'f', name: 'Tuition', due: '2027-01-01', amount: 2000 }];
  assert.deepEqual(page(spec, more, { sort: { field: 'amount', dir: 'desc' }, after: first.next! }).rows.map((r) => r.id), ['b', 'c']);
});

test('filters apply, and only what the list declares is allowed', () => {
  assert.deepEqual(page(spec, rows, { filters: [{ field: 'amount', op: 'gte', value: 80 }, { field: 'name', op: 'contains', value: 'r' }] }).rows.map((r) => r.id), ['a', 'b'], 'Rent and Power: Car is on the next page');
  assert.throws(() => page(spec, rows, { sort: { field: 'id', dir: 'asc' } }), BadQuery);
  assert.throws(() => page(spec, rows, { filters: [{ field: 'due', op: 'eq', value: 'x' }] }), /cannot filter due by eq/);
  assert.throws(() => page(spec, rows, { after: 'not-a-cursor!' }), BadQuery);
  const p = page(spec, rows, { sort: { field: 'due', dir: 'asc' } });
  assert.throws(() => page(spec, rows, { sort: { field: 'amount', dir: 'asc' }, after: p.next! }), /another sort/);
  assert.equal(page(spec, rows, { limit: 50 }).rows.length, 2, 'never more than the largest page');
  assert.throws(() => page(spec, rows, { limit: 0 }), BadQuery);
});

test('each person gets their last sort and filters back; a view the list no longer allows is dropped', () => {
  const prefs = new ListPrefs();
  prefs.remember('ana', 'bills', { sort: { field: 'amount', dir: 'desc' }, filters: [{ field: 'amount', op: 'gte', value: 50 }], after: 'x' });
  assert.deepEqual(prefs.recall('ana', 'bills', spec), { sort: { field: 'amount', dir: 'desc' }, filters: [{ field: 'amount', op: 'gte', value: 50 }] }, 'the cursor is not kept');
  assert.equal(prefs.recall('ben', 'bills', spec), undefined);
  const narrower: ListSpec<Bill> = { ...spec, sortable: ['due'] };
  assert.equal(prefs.recall('ana', 'bills', narrower), undefined);
  assert.equal(prefs.recall('ana', 'bills', spec), undefined, 'and it is forgotten');
});

test('a field name inherited from Object.prototype is refused as a bad query, not a crash', () => {
  for (const field of ['constructor', 'toString', '__proto__']) assert.throws(() => page(spec, rows, { filters: [{ field, op: 'eq', value: 1 }] }), BadQuery, field);
});

test('rows with a missing and a null sort value page once each, in a stable order', () => {
  type R = { id: string; due: string | null | undefined; name: string; amount: number };
  const s: ListSpec<R> = { sortable: ['due'], filterable: {}, idField: 'id', maxPage: 1 };
  const list: R[] = [{ id: 'a', due: null, name: '', amount: 0 }, { id: 'b', due: undefined, name: '', amount: 0 }, { id: 'c', due: '2026-01-01', name: '', amount: 0 }, { id: 'd', due: null, name: '', amount: 0 }, { id: 'e', due: undefined, name: '', amount: 0 }];
  for (const dir of ['asc', 'desc'] as const) {
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const p: { rows: R[]; next: string | null } = page(s, list, { sort: { field: 'due', dir }, ...(after ? { after } : {}) });
      seen.push(...p.rows.map((r) => r.id));
      after = p.next;
    } while (after && seen.length < 10);
    assert.deepEqual([...seen].sort(), ['a', 'b', 'c', 'd', 'e'], `${dir}: ${seen.join()}`);
  }
});

test('every filter operator keeps exactly the rows it names, at its boundary', () => {
  const all: ListSpec<Bill> = { sortable: ['amount'], filterable: { amount: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'in'], name: ['contains', 'eq'] }, idField: 'id', maxPage: 10 };
  const ids = (op: Op, value: unknown) => page(all, rows, { filters: [{ field: 'amount', op, value }] }).rows.map((r) => r.id);
  assert.deepEqual(ids('eq', 80), ['b']);
  assert.deepEqual(ids('ne', 80), ['a', 'c', 'd', 'e']);
  assert.deepEqual(ids('lt', 80), ['c', 'd'], 'lt leaves the boundary out');
  assert.deepEqual(ids('lte', 80), ['b', 'c', 'd'], 'lte keeps it');
  assert.deepEqual(ids('gt', 80), ['a', 'e'], 'gt leaves the boundary out');
  assert.deepEqual(ids('gte', 80), ['a', 'b', 'e'], 'gte keeps it');
  assert.deepEqual(ids('in', [30, 900]), ['a', 'd']);
  assert.deepEqual(ids('in', 30), [], 'in takes a list, never a single value');
  assert.deepEqual(page(all, rows, { filters: [{ field: 'name', op: 'contains', value: 'PH' }] }).rows.map((r) => r.id), ['c'], 'contains ignores case');
  assert.deepEqual(page(all, rows, { filters: [{ field: 'name', op: 'contains', value: 5 }] }).rows, [], 'contains matches text with text only');
  assert.deepEqual(page(all, rows, { filters: [{ field: 'amount', op: 'gte', value: 80 }, { field: 'name', op: 'eq', value: 'Car' }] }).rows.map((r) => r.id), ['e'], 'filters are all applied');
});

test('a missing value sorts first and compares below any value in a filter', () => {
  type R = { id: string; n: number | null };
  const s: ListSpec<R> = { sortable: ['n'], filterable: { n: ['lt', 'gt'] }, idField: 'id', maxPage: 10 };
  const list: R[] = [{ id: 'a', n: 2 }, { id: 'b', n: null }, { id: 'c', n: 1 }];
  assert.deepEqual(page(s, list, { sort: { field: 'n', dir: 'asc' } }).rows.map((r) => r.id), ['b', 'c', 'a']);
  assert.deepEqual(page(s, list, { filters: [{ field: 'n', op: 'lt', value: 1 }] }).rows.map((r) => r.id), ['b']);
  assert.deepEqual(page(s, list, { filters: [{ field: 'n', op: 'gt', value: null }] }).rows.map((r) => r.id), ['a', 'c'], 'two missing values are equal, not greater');
});

test('a page that ends the list has no next cursor; a limit of one is a page of one', () => {
  const s: ListSpec<Bill> = { ...spec, maxPage: 5 };
  assert.equal(page(s, rows, {}).next, null, 'all five fit');
  const one = page(s, rows, { limit: 1 });
  assert.deepEqual(one.rows.map((r) => r.id), ['a']);
  assert.notEqual(one.next, null);
  assert.throws(() => page(spec, rows, { sort: { field: 'nope', dir: 'asc' } }), /cannot sort by nope/);
  assert.throws(() => page(spec, rows, { limit: 1.5 }), /limit must be a whole number from 1/);
  assert.throws(() => page(spec, rows, { after: '%%%' }), /the cursor is not one this list gave out/);
});

test('a person can forget a list view, and only that view', () => {
  const prefs = new ListPrefs();
  prefs.remember('ana', 'bills', { sort: { field: 'due', dir: 'asc' } });
  prefs.remember('ana', 'loans', { sort: { field: 'due', dir: 'asc' } });
  prefs.forget('ana', 'bills');
  assert.equal(prefs.recall('ana', 'bills', spec), undefined);
  assert.deepEqual(prefs.recall('ana', 'loans', spec), { sort: { field: 'due', dir: 'asc' } });
});
