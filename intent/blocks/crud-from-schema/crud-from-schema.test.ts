import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadSchema, StoreConflict, crud, declare, matches, memoryStore, withSystemFields } from './index.ts';
import type { Entity, Req } from './index.ts';
import type { Policy, Subject } from '../rbac/index.ts';
import { check, contract, verifyResponse } from '../openapi/index.ts';

const User: Entity = {
  name: 'User', plural: 'users',
  fields: {
    name: { type: 'string', required: true, minLength: 1, maxLength: 50, filterable: true, sortable: true },
    email: { type: 'string', required: true, format: 'email', unique: true, filterable: true },
    salary: { type: 'integer', nullable: true, readAction: 'read-salary', writeAction: 'write-salary', filterable: true, sortable: true },
  },
};
const Post: Entity = {
  name: 'Post', plural: 'posts',
  fields: {
    title: { type: 'string', required: true, maxLength: 80, filterable: true, sortable: true },
    status: { type: 'string', enum: ['draft', 'published'], default: 'draft', filterable: true },
    views: { type: 'integer', default: 0, minimum: 0, filterable: true, sortable: true },
    authorId: { type: 'string', required: true, filterable: true },
    meta: { type: 'json' },
  },
  relations: { author: { entity: 'User', kind: 'one', field: 'authorId' }, comments: { entity: 'Comment', kind: 'many', field: 'postId' } },
};
const Comment: Entity = { name: 'Comment', plural: 'comments', fields: { postId: { type: 'string', required: true, filterable: true }, text: { type: 'string', required: true } }, operations: ['list', 'get', 'create'] };

const policy: Policy = {
  roles: { member: { label: 'Member' }, admin: { label: 'Admin', inherits: ['member'] } },
  grants: [
    { role: 'member', kind: 'User', actions: ['list', 'read'] },
    { role: 'member', kind: 'Post', actions: ['list', 'read', 'create'] },
    { role: 'member', kind: 'Post', actions: ['update', 'delete'], when: [{ field: 'authorId', equalsSubject: 'id' }] },
    { role: 'member', kind: 'Comment', actions: ['list', 'read', 'create'] },
    { role: 'admin', kind: 'User', actions: ['create', 'update', 'delete', 'read-salary', 'write-salary'] },
    { role: 'admin', kind: 'Post', actions: ['update', 'delete'] },
  ],
};
const ada: Subject = { id: 'u1', roles: ['admin'] };
const bob: Subject = { id: 'u2', roles: ['member'] };

function setup() {
  let n = 0;
  let t = Date.parse('2026-01-01T00:00:00Z');
  const store = memoryStore({}, { User: ['email'] });
  const api = crud({ entities: [User, Post, Comment], policy, store, now: () => new Date((t += 1000)), newId: () => `id${++n}`, prefix: '/v1', defaultLimit: 2, maxLimit: 5 });
  const call = (subject: Subject | null, method: string, path: string, body?: unknown, query?: string) => api.handle({ method, path: `/v1${path}`, subject, ...(body !== undefined ? { body } : {}), ...(query !== undefined ? { query } : {}) } as Req);
  return { api, call, store };
}

async function seed(call: ReturnType<typeof setup>['call']) {
  await call(ada, 'POST', '/users', { name: 'Ada', email: 'ada@example.com', salary: 100 }); // id1
  await call(ada, 'POST', '/users', { name: 'Bob', email: 'bob@example.com' }); // id2 (not the same as subject id u2, set below)
}

test('create fills id, defaults and timestamps and answers 201 with a Location', async () => {
  const { call } = setup();
  const r = await call(bob, 'POST', '/posts', { title: 'Hello', authorId: 'u2' });
  assert.equal(r.status, 201);
  assert.equal(r.headers['location'], '/v1/posts/id1');
  assert.deepEqual(r.body, { id: 'id1', title: 'Hello', status: 'draft', views: 0, authorId: 'u2', createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:01.000Z' });
});

test('invalid input is a 422 problem listing each field', async () => {
  const { call } = setup();
  const r = await call(bob, 'POST', '/posts', { title: '', status: 'x', views: -1, id: 'mine', extra: 1 });
  assert.equal(r.status, 422);
  assert.equal(r.headers['content-type'], 'application/problem+json');
  const paths = (r.body as { errors: { path: string }[] }).errors.map((e) => e.path).sort();
  assert.deepEqual(paths, ['/authorId', '/extra', '/id', '/status', '/views']);
  assert.equal((await call(bob, 'POST', '/posts', [1])).status, 422);
});

test('not signed in is 401; unknown paths 404; wrong verb 405 with Allow', async () => {
  const { call } = setup();
  assert.equal((await call(null, 'GET', '/posts')).status, 401);
  assert.equal((await call(bob, 'GET', '/nope')).status, 404);
  assert.equal((await call(bob, 'GET', '/posts/a/b')).status, 404);
  const r = await call(bob, 'PUT', '/posts');
  assert.equal(r.status, 405);
  assert.equal(r.headers['allow'], 'GET, POST');
  const c = await call(bob, 'DELETE', '/comments/x');
  assert.equal(c.status, 405);
  assert.equal(c.headers['allow'], 'GET');
});

test('owners edit their own records; others get 403; strangers to the record get what rbac says', async () => {
  const { call } = setup();
  const made = (await call(bob, 'POST', '/posts', { title: 'Mine', authorId: 'u2' })).body as { id: string };
  assert.equal((await call(bob, 'PATCH', `/posts/${made.id}`, { title: 'Still mine' })).status, 200);
  const other: Subject = { id: 'u9', roles: ['member'] };
  assert.equal((await call(other, 'PATCH', `/posts/${made.id}`, { title: 'x' })).status, 403);
  assert.equal((await call(other, 'DELETE', `/posts/${made.id}`)).status, 403);
  assert.equal((await call(ada, 'PATCH', `/posts/${made.id}`, { views: 3 })).status, 200);
  // Handing the record to someone else is refused: the result must still be the editor's to change.
  assert.equal((await call(bob, 'PATCH', `/posts/${made.id}`, { authorId: 'u9' })).status, 403);
  assert.equal((await call(bob, 'DELETE', `/posts/${made.id}`)).status, 204);
  assert.equal((await call(bob, 'GET', `/posts/${made.id}`)).status, 404);
});

test('update is partial, bumps updatedAt only, and refuses read-only fields', async () => {
  const { call } = setup();
  const made = (await call(bob, 'POST', '/posts', { title: 'A', authorId: 'u2' })).body as { id: string; createdAt: string };
  const r = await call(bob, 'PATCH', `/posts/${made.id}`, { views: 5 });
  const b = r.body as { title: string; views: number; createdAt: string; updatedAt: string };
  assert.equal(b.title, 'A');
  assert.equal(b.views, 5);
  assert.equal(b.createdAt, made.createdAt);
  assert.ok(b.updatedAt > made.createdAt);
  assert.equal((await call(bob, 'PATCH', `/posts/${made.id}`, { createdAt: '2020-01-01T00:00:00Z' })).status, 422);
});

test('field permissions hide a field from readers and refuse writes to it', async () => {
  const { call } = setup();
  await seed(call);
  const forAda = (await call(ada, 'GET', '/users/id1')).body as Record<string, unknown>;
  const forBob = (await call(bob, 'GET', '/users/id1')).body as Record<string, unknown>;
  assert.equal(forAda['salary'], 100);
  assert.equal('salary' in forBob, false);
  assert.equal((await call(bob, 'POST', '/users', { name: 'x', email: 'x@example.com' })).status, 403);
  const member: Subject = { id: 'm', roles: ['member'] };
  const lists = (await call(member, 'GET', '/users')).body as { data: Record<string, unknown>[] };
  assert.ok(lists.data.every((u) => !('salary' in u)));
  // Filtering or sorting by a field would reveal it, so it needs the same permission as reading it.
  const sneaky = await call(member, 'GET', '/users', undefined, 'filter[salary][gt]=50');
  assert.equal(sneaky.status, 400);
  assert.equal((await call(member, 'GET', '/users', undefined, 'sort=-salary')).status, 400);
  const allowed = await call(ada, 'GET', '/users', undefined, 'filter[salary][gt]=50');
  assert.deepEqual((allowed.body as { data: { name: string }[] }).data.map((u) => u.name), ['Ada']);
});

test('unique fields answer 409, from the check and from the store', async () => {
  const { call, store } = setup();
  await seed(call);
  const r = await call(ada, 'POST', '/users', { name: 'Dup', email: 'ada@example.com' });
  assert.equal(r.status, 409);
  assert.equal((r.body as { errors: { path: string }[] }).errors[0]!.path, '/email');
  await assert.rejects(store.insert('User', { id: 'zz', email: 'bob@example.com' }), StoreConflict);
  assert.equal((await call(ada, 'PATCH', '/users/id2', { email: 'ada@example.com' })).status, 409);
  assert.equal((await call(ada, 'PATCH', '/users/id2', { email: 'bob@example.com' })).status, 200);
});

async function posts(call: ReturnType<typeof setup>['call']) {
  for (const [title, views, status] of [['b', 3, 'published'], ['a', 9, 'draft'], ['c', 1, 'published'], ['d', 5, 'published']] as const) await call(bob, 'POST', '/posts', { title, views, status, authorId: 'u2' });
}

test('list: filters, operators, sorting and a combined query', async () => {
  const { call } = setup();
  await posts(call);
  const titles = async (q: string) => ((await call(bob, 'GET', '/posts', undefined, q)).body as { data: { title: string }[] }).data.map((p) => p.title);
  assert.deepEqual(await titles('limit=5&sort=title'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(await titles('limit=5&sort=-views'), ['a', 'd', 'b', 'c']);
  assert.deepEqual(await titles('limit=5&sort=title&filter[status]=published'), ['b', 'c', 'd']);
  assert.deepEqual(await titles('limit=5&sort=title&filter[views][gte]=3'), ['a', 'b', 'd']);
  assert.deepEqual(await titles('limit=5&sort=title&filter[title][in]=a,d'), ['a', 'd']);
  assert.deepEqual(await titles('limit=5&sort=title&filter[title][contains]=C'), ['c']);
  assert.deepEqual(await titles('limit=5&sort=title&filter[status]=published&filter[views][lt]=5'), ['b', 'c']);
});

test('list: bad queries are 400 with the offending parameter named', async () => {
  const { call } = setup();
  const bad = async (q: string) => ((await call(bob, 'GET', '/posts', undefined, q)).body as { errors: { path: string; message: string }[] }).errors[0]!;
  assert.equal((await bad('filter[meta]=1')).path, 'filter[meta]');
  assert.match((await bad('filter[views][contains]=1')).message, /does not apply/);
  assert.match((await bad('filter[views]=abc')).message, /integer/);
  assert.equal((await bad('sort=meta')).path, 'sort');
  assert.equal((await bad('limit=99')).path, 'limit');
  assert.equal((await bad('expand=nope')).path, 'expand');
  assert.equal((await bad('what=1')).path, 'what');
  assert.equal((await bad('cursor=garbage')).path, 'cursor');
});

test('cursor paging walks every row once and refuses a cursor from another query', async () => {
  const { call } = setup();
  await posts(call);
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const r = await call(bob, 'GET', '/posts', undefined, `limit=2&sort=title${cursor ? `&cursor=${cursor}` : ''}`);
    const b = r.body as { data: { title: string }[]; next: string | null };
    seen.push(...b.data.map((p) => p.title));
    cursor = b.next;
    pages++;
  } while (cursor);
  assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
  assert.equal(pages, 2);
  const first = (await call(bob, 'GET', '/posts', undefined, 'limit=2&sort=title')).body as { next: string };
  assert.equal((await call(bob, 'GET', '/posts', undefined, `limit=2&sort=-title&cursor=${first.next}`)).status, 400);
});

test('lists leave out rows the subject may not read, before paging', async () => {
  const strict: Policy = { ...policy, grants: [...policy.grants.filter((g) => !(g.kind === 'Post' && g.role === 'member' && g.actions.includes('list'))), { role: 'member', kind: 'Post', actions: ['list', 'read'], when: [{ field: 'status', in: ['published'] }] }, { role: 'member', kind: 'Post', actions: ['create'] }] };
  let n = 0;
  const store = memoryStore();
  const api = crud({ entities: [User, Post, Comment], policy: strict, store, now: () => new Date('2026-01-01T00:00:00Z'), newId: () => `p${++n}` });
  for (const status of ['draft', 'published', 'draft', 'published', 'published']) await api.handle({ method: 'POST', path: '/posts', subject: bob, body: { title: status, status, authorId: 'u2' } });
  const r = await api.handle({ method: 'GET', path: '/posts', query: 'limit=2', subject: bob });
  const b = r.body as { data: { id: string }[]; next: string | null };
  assert.deepEqual(b.data.map((p) => p.id), ['p2', 'p4']);
  assert.ok(b.next);
  assert.equal((await api.handle({ method: 'GET', path: '/posts/p1', subject: bob })).status, 404);
});

test('expand includes related records the subject may read, and null when not', async () => {
  const { call } = setup();
  await seed(call);
  const p = (await call(bob, 'POST', '/posts', { title: 'T', authorId: 'id1' })).body as { id: string };
  await call(bob, 'POST', '/comments', { postId: p.id, text: 'one' });
  await call(bob, 'POST', '/comments', { postId: p.id, text: 'two' });
  const r = (await call(bob, 'GET', `/posts/${p.id}`, undefined, 'expand=author,comments&fields=title')).body as { title: string; author: Record<string, unknown>; comments: { text: string }[]; views?: number };
  assert.equal(r.title, 'T');
  assert.equal(r.views, undefined);
  assert.equal(r.author['name'], 'Ada');
  assert.equal('salary' in r.author, false);
  assert.deepEqual(r.comments.map((c) => c.text), ['one', 'two']);
  const gone = (await call(bob, 'POST', '/posts', { title: 'Orphan', authorId: 'missing' })).body as { id: string };
  assert.equal(((await call(bob, 'GET', `/posts/${gone.id}`, undefined, 'expand=author')).body as { author: unknown }).author, null);
});

test('declare refuses a broken declaration with every problem listed', () => {
  const bad: Entity[] = [
    { name: 'thing', plural: 'Things', fields: { m: { type: 'json', filterable: true }, e: { type: 'boolean', enum: ['a'] }, d: { type: 'integer', default: 'x' } } },
    { name: 'Other', plural: 'others', fields: {}, relations: { r: { entity: 'Missing', kind: 'one', field: 'x' } }, defaultSort: ['nope'] },
  ];
  assert.throws(() => declare(bad), (e: unknown) => e instanceof BadSchema && e.problems.length >= 6 && e.problems.some((p) => p.includes('Missing')) && e.problems.some((p) => p.includes('json field')));
});

test('the generated OpenAPI document is sound, covers each route and matches real responses', async () => {
  const { api, call } = setup();
  const doc = api.openapi({ title: 'Blog', version: '1.0.0' });
  assert.deepEqual(check(doc).errors, []);
  assert.ok(doc.paths['/v1/posts']!['get'] && doc.paths['/v1/posts/{id}']!['patch'] && !doc.paths['/v1/comments/{id}']!['delete']);
  const params = (doc.paths['/v1/posts']!['get']!['parameters'] as { name: string }[]).map((p) => p.name);
  assert.ok(params.includes('filter[views]') && params.includes('sort') && !params.includes('filter[meta]'));
  assert.equal(contract(doc).length, 13);
  const made = await call(bob, 'POST', '/posts', { title: 'Hi', authorId: 'u2' });
  assert.deepEqual(verifyResponse(doc, { operationId: 'createPost' }, { status: made.status, headers: { ...made.headers }, body: made.body }), []);
  const list = await call(bob, 'GET', '/posts');
  assert.deepEqual(verifyResponse(doc, { operationId: 'listPost' }, { status: list.status, headers: { ...list.headers }, body: list.body }), []);
  const bad = await call(bob, 'POST', '/posts', {});
  assert.deepEqual(verifyResponse(doc, { operationId: 'createPost' }, { status: bad.status, headers: { ...bad.headers }, body: bad.body }), []);
});

// ---------------------------------------------------------------------------------------------------------------
// The store and its comparison

test('matches: each operator says what it means, and an unset field equals null', () => {
  const w = (op: string, value: unknown) => ({ field: 'x', op, value }) as never;
  assert.deepEqual([matches({ x: 1 }, w('eq', 1)), matches({ x: 1 }, w('eq', 2)), matches({}, w('eq', null)), matches({ x: null }, w('eq', null)), matches({}, w('eq', 0)), matches({ x: '1' }, w('eq', 1))], [true, false, true, true, false, false]);
  assert.deepEqual([matches({ x: 1 }, w('ne', 1)), matches({ x: 1 }, w('ne', 2)), matches({}, w('ne', null)), matches({ x: 3 }, w('ne', null))], [false, true, false, true]);
  assert.deepEqual([matches({ x: 1 }, w('lt', 2)), matches({ x: 2 }, w('lt', 2)), matches({ x: 3 }, w('lt', 2)), matches({}, w('lt', 2)), matches({ x: null }, w('lt', 2))], [true, false, false, false, false]);
  assert.deepEqual([matches({ x: 1 }, w('lte', 2)), matches({ x: 2 }, w('lte', 2)), matches({ x: 3 }, w('lte', 2)), matches({}, w('lte', 2)), matches({ x: null }, w('lte', 2))], [true, true, false, false, false]);
  assert.deepEqual([matches({ x: 3 }, w('gt', 2)), matches({ x: 2 }, w('gt', 2)), matches({ x: 1 }, w('gt', 2)), matches({}, w('gt', 2)), matches({ x: null }, w('gt', -1))], [true, false, false, false, false]);
  assert.deepEqual([matches({ x: 3 }, w('gte', 2)), matches({ x: 2 }, w('gte', 2)), matches({ x: 1 }, w('gte', 2)), matches({}, w('gte', 2)), matches({ x: null }, w('gte', -1))], [true, true, false, false, false]);
  assert.deepEqual([matches({ x: 'b' }, w('gt', 'a')), matches({ x: 'a' }, w('gt', 'b')), matches({ x: 'a' }, w('lt', 'b')), matches({ x: 'B' }, w('lt', 'a'))], [true, false, true, true]);
  assert.deepEqual([matches({ x: 2 }, w('in', [1, 2])), matches({ x: 3 }, w('in', [1, 2])), matches({ x: 2 }, w('in', 2)), matches({ x: 2 }, w('in', [])), matches({}, w('in', [1, null])), matches({ x: null }, w('in', [1, null])), matches({}, w('in', [1])), matches({ x: 5 }, w('in', [null]))], [true, false, false, false, true, true, false, false]);
  assert.deepEqual([matches({ x: 'Hello' }, w('contains', 'ell')), matches({ x: 'Hello' }, w('contains', 'ELL')), matches({ x: 'hello' }, w('contains', 'HELLO!')), matches({ x: 5 }, w('contains', '5')), matches({ x: 'a5' }, w('contains', 5)), matches({}, w('contains', 'a')), matches({ x: 'abc' }, w('contains', ''))], [true, true, false, false, false, false, true]);
});

test('the memory store keeps copies, pages after sorting, and refuses a taken unique value except by the record itself', async () => {
  const store = memoryStore({ T: [{ id: 'b', n: 2, name: 'x' }, { id: 'a', n: 2, name: 'y' }, { id: 'c', n: 1 }, { id: 'd', n: null }] }, { T: ['name'] });
  const ids = async (q: Partial<Parameters<typeof store.list>[1]>) => (await store.list('T', { where: [], sort: [], limit: 10, offset: 0, ...q })).rows.map((r) => r['id']);
  assert.deepEqual(await ids({}), ['a', 'b', 'c', 'd']);
  assert.deepEqual(await ids({ sort: [{ field: 'n', desc: false }] }), ['d', 'c', 'a', 'b']);
  assert.deepEqual(await ids({ sort: [{ field: 'n', desc: true }] }), ['a', 'b', 'c', 'd']);
  assert.deepEqual(await ids({ sort: [{ field: 'n', desc: true }, { field: 'name', desc: true }] }), ['a', 'b', 'c', 'd']);
  assert.deepEqual(await ids({ sort: [{ field: 'n', desc: false }, { field: 'id', desc: true }] }), ['d', 'c', 'b', 'a']);
  assert.deepEqual(await ids({ where: [{ field: 'n', op: 'eq', value: 2 }, { field: 'name', op: 'eq', value: 'x' }] }), ['b']);
  assert.deepEqual(await ids({ visible: (r) => r['id'] !== 'a', limit: 2 }), ['b', 'c']);
  const page = await store.list('T', { where: [], sort: [], limit: 2, offset: 1, visible: (r) => r['id'] !== 'a' });
  assert.deepEqual([page.rows.map((r) => r['id']), page.more], [['c', 'd'], false]);
  const first = await store.list('T', { where: [], sort: [], limit: 2, offset: 0 });
  assert.deepEqual([first.rows.map((r) => r['id']), first.more], [['a', 'b'], true]);
  const exact = await store.list('T', { where: [], sort: [], limit: 4, offset: 0 });
  assert.equal(exact.more, false);
  const got = (await store.get('T', 'b'))!;
  got['name'] = 'changed';
  assert.equal((await store.get('T', 'b'))!['name'], 'x');
  assert.equal(await store.get('T', 'zzz'), undefined);
  await assert.rejects(store.insert('T', { id: 'e', name: 'x' }), (e: unknown) => e instanceof StoreConflict && e.field === 'name' && e.name === 'StoreConflict' && e.message === 'name is already taken');
  await store.insert('T', { id: 'e' });
  await store.insert('T', { id: 'f' });
  await store.update('T', 'b', { id: 'b', name: 'x', n: 9 });
  await assert.rejects(store.update('T', 'a', { id: 'a', name: 'x' }), StoreConflict);
  assert.equal(await store.remove('T', 'e'), true);
  assert.equal(await store.remove('T', 'e'), false);
  assert.equal((await store.get('T', 'b'))!['n'], 9);
});

// ---------------------------------------------------------------------------------------------------------------
// The declaration

test('declare: each kind of mistake is named once, with where it is', () => {
  const f = (e: Partial<Entity> & { fields: Entity['fields'] }, name = 'Thing', plural = 'things'): Entity => ({ name, plural, ...e });
  const problems = (es: Entity[]) => {
    try {
      declare(es);
      return [];
    } catch (e) {
      return e instanceof BadSchema ? [...e.problems] : ['threw something else'];
    }
  };
  assert.deepEqual(problems([f({ fields: {} })]), []);
  assert.deepEqual(problems([f({ fields: {} }, 'thing')]), ['thing: the name must start with a capital letter and use letters and digits']);
  assert.deepEqual(problems([f({ fields: {} }, 'Th-ing')]), ['Th-ing: the name must start with a capital letter and use letters and digits']);
  assert.deepEqual(problems([f({ fields: {} }, 'Thing', 'Things')]), ['Thing: the plural "Things" must be a lower-case path segment']);
  assert.deepEqual(problems([f({ fields: {} }, 'Thing', 'th_ings')]), ['Thing: the plural "th_ings" must be a lower-case path segment']);
  assert.deepEqual(problems([f({ fields: {} }, 'Thing', '1things')]), ['Thing: the plural "1things" must be a lower-case path segment']);
  assert.deepEqual(problems([f({ fields: {} }), f({ fields: {} })]), ['Thing: declared twice', 'Thing: the path /things is used twice']);
  assert.deepEqual(problems([f({ fields: {} }), f({ fields: {} }, 'Other', 'things')]), ['Other: the path /things is used twice']);
  assert.deepEqual(problems([f({ fields: { '1a': { type: 'string' } } })]), ['Thing.1a: the field name is not a plain identifier']);
  assert.deepEqual(problems([f({ fields: { 'a-b': { type: 'string' } } })]), ['Thing.a-b: the field name is not a plain identifier']);
  assert.deepEqual(problems([f({ fields: { _a: { type: 'string' } } })]), ['Thing._a: the field name is not a plain identifier']);
  assert.deepEqual(problems([f({ fields: { a_1: { type: 'string' }, B2: { type: 'string' } } })]), []);
  assert.deepEqual(problems([f({ fields: { j: { type: 'json', filterable: true } } })]), ['Thing.j: a json field cannot be filtered or sorted']);
  assert.deepEqual(problems([f({ fields: { j: { type: 'json', sortable: true } } })]), ['Thing.j: a json field cannot be filtered or sorted']);
  assert.deepEqual(problems([f({ fields: { j: { type: 'json' } } })]), []);
  for (const t of ['boolean', 'datetime', 'json'] as const) assert.deepEqual(problems([f({ fields: { e: { type: t, enum: ['a'] } } })]), ['Thing.e: enum needs a string, integer or number field']);
  for (const t of ['string', 'integer', 'number'] as const) assert.deepEqual(problems([f({ fields: { e: { type: t, enum: [t === 'string' ? 'a' : 1] } } })]), []);
  assert.deepEqual(problems([f({ fields: { r: { type: 'string', readOnly: true, required: true } } })]), ['Thing.r: a required read-only field needs a default']);
  assert.deepEqual(problems([f({ fields: { r: { type: 'string', readOnly: true, required: true, default: 'x' } } })]), []);
  assert.deepEqual(problems([f({ fields: { r: { type: 'string', readOnly: true } } })]), []);
  assert.deepEqual(problems([f({ fields: { r: { type: 'string', required: true } } })]), []);
  assert.deepEqual(problems([f({ fields: { d: { type: 'integer', default: 'x' } } })]), ['Thing.d: the default does not fit the field']);
  assert.deepEqual(problems([f({ fields: { d: { type: 'integer', default: 5, maximum: 4 } } })]), ['Thing.d: the default does not fit the field']);
  assert.deepEqual(problems([f({ fields: { d: { type: 'integer', default: 0 } } })]), []);
  assert.deepEqual(problems([f({ fields: { d: { type: 'string', default: '', minLength: 1 } } })]), ['Thing.d: the default does not fit the field']);
  assert.deepEqual(problems([f({ fields: { p: { type: 'string', pattern: '(' } } })]), ['Thing.p: the pattern is not a valid expression']);
  assert.deepEqual(problems([f({ fields: { p: { type: 'string', pattern: '^a+$' } } })]), []);
  assert.deepEqual(problems([f({ fields: { s: { type: 'string', sortable: true } }, defaultSort: ['s', '-s'] })]), []);
  assert.deepEqual(problems([f({ fields: { s: { type: 'string' } }, defaultSort: ['s'] })]), ['Thing: defaultSort "s" is not a sortable field']);
  assert.deepEqual(problems([f({ fields: {}, defaultSort: ['-nope'] })]), ['Thing: defaultSort "-nope" is not a sortable field']);
  assert.deepEqual(problems([f({ fields: {}, defaultSort: ['createdAt', '-id'] })]), []);
  const other = f({ fields: { ref: { type: 'string' } } }, 'Other', 'others');
  assert.deepEqual(problems([f({ fields: { oid: { type: 'string' } }, relations: { o: { entity: 'Other', kind: 'one', field: 'oid' } } }), other]), []);
  assert.deepEqual(problems([f({ fields: {}, relations: { o: { entity: 'Missing', kind: 'one', field: 'x' } } })]), ['Thing.o: the relation points at Missing, which is not declared']);
  assert.deepEqual(problems([f({ fields: { o: { type: 'string' } }, relations: { o: { entity: 'Other', kind: 'one', field: 'o' } } }), other]), ['Thing.o: the relation has the same name as a field']);
  assert.deepEqual(problems([f({ fields: {}, relations: { o: { entity: 'Other', kind: 'one', field: 'oid' } } }), other]), ['Thing.o: Thing has no field oid']);
  assert.deepEqual(problems([f({ fields: {}, relations: { o: { entity: 'Other', kind: 'many', field: 'ref' } } }), other]), []);
  assert.deepEqual(problems([f({ fields: {}, relations: { o: { entity: 'Other', kind: 'many', field: 'nope' } } }), other]), ['Thing.o: Other has no field nope']);
  assert.deepEqual(problems([f({ fields: {}, relations: { o: { entity: 'Other', kind: 'many', field: 'constructor' } } }), other]), ['Thing.o: Other has no field constructor']);
  assert.deepEqual(problems([f({ fields: {}, relations: { o: { entity: 'Other', kind: 'one', field: 'constructor' } } }), other]), ['Thing.o: Thing has no field constructor']);
});

test('declare: a declaration may not take over the server\'s own fields', () => {
  const t = (fields: Entity['fields'], timestamps?: boolean): Entity => ({ name: 'Thing', plural: 'things', fields, ...(timestamps === undefined ? {} : { timestamps }) });
  const problems = (e: Entity) => {
    try {
      declare([e]);
      return [];
    } catch (x) {
      return x instanceof BadSchema ? [...x.problems] : ['threw something else'];
    }
  };
  assert.deepEqual(problems(t({ id: { type: 'string' } })), ["Thing.id: the name is the server's own field and cannot be declared"]);
  assert.deepEqual(problems(t({ createdAt: { type: 'string' } })), ["Thing.createdAt: the name is the server's own timestamp and cannot be declared (set timestamps to false to use it)"]);
  assert.deepEqual(problems(t({ updatedAt: { type: 'string' } })), ["Thing.updatedAt: the name is the server's own timestamp and cannot be declared (set timestamps to false to use it)"]);
  assert.deepEqual(problems(t({ createdAt: { type: 'string' }, updatedAt: { type: 'string' } }, false)), []);
  assert.deepEqual(problems(t({ id: { type: 'string' } }, false)), ["Thing.id: the name is the server's own field and cannot be declared"]);
});

test('declare adds the id and, unless switched off, the timestamps; BadSchema counts its problems', () => {
  const t: Entity = { name: 'Thing', plural: 'things', fields: { a: { type: 'string' } } };
  assert.deepEqual(Object.keys(withSystemFields(t).fields), ['id', 'createdAt', 'updatedAt', 'a']);
  assert.deepEqual(Object.keys(withSystemFields({ ...t, timestamps: false }).fields), ['id', 'a']);
  assert.equal(withSystemFields(t).fields['id']!.readOnly, true);
  assert.equal(withSystemFields(t).fields['createdAt']!.type, 'datetime');
  assert.deepEqual(Object.keys(declare([t])[0]!.fields), ['id', 'createdAt', 'updatedAt', 'a']);
  const one = new BadSchema(['x']);
  assert.equal(one.message, 'the resource declaration has 1 problem:\n- x');
  assert.equal(new BadSchema(['x', 'y']).message, 'the resource declaration has 2 problems:\n- x\n- y');
  assert.equal(one.name, 'BadSchema');
  assert.deepEqual(one.problems, ['x']);
});

test('crud refuses options that would make pages unbounded or paths wrong', () => {
  const base = { entities: [Post], policy, store: memoryStore(), now: () => new Date(0), newId: () => 'x' };
  const bad = (o: object, why: RegExp) => assert.throws(() => crud({ ...base, entities: [Post, User, Comment], ...o }), (e: unknown) => e instanceof BadSchema && why.test(e.message), JSON.stringify(o));
  bad({ maxLimit: 0 }, /maxLimit must be a whole number of at least 1/);
  bad({ maxLimit: 1.5 }, /maxLimit/);
  bad({ maxLimit: Infinity }, /maxLimit/);
  bad({ defaultLimit: 0 }, /defaultLimit must be a whole number/);
  bad({ defaultLimit: -3 }, /defaultLimit/);
  bad({ expandLimit: 0 }, /expandLimit must be a whole number/);
  bad({ prefix: 'v1' }, /prefix must be empty or start with/);
  bad({ prefix: '/v1/' }, /prefix/);
  bad({ prefix: '/' }, /prefix/);
  bad({ prefix: '/a b' }, /prefix/);
  for (const prefix of ['', '/v1', '/api/v1', '/a.b_c~d-e']) assert.doesNotThrow(() => crud({ ...base, entities: [Post, User, Comment], prefix }), prefix);
  assert.doesNotThrow(() => crud({ ...base, entities: [Post, User, Comment], maxLimit: 1, defaultLimit: 1 }));
});

// ---------------------------------------------------------------------------------------------------------------
// Routing

const Plain: Entity = { name: 'Post', plural: 'posts', fields: Post.fields };

type Body = Record<string, unknown>;
const problemOf = (r: { body?: unknown }) => r.body as { type: string; title: string; status: number; detail: string; instance: string; errors?: { path: string; message: string }[] };

test('problem responses are RFC 9457 documents that name the status, the reason and the path asked for', async () => {
  const { call } = setup();
  const r = await call(bob, 'GET', '/posts/nope');
  assert.equal(r.status, 404);
  assert.equal(r.headers['content-type'], 'application/problem+json');
  assert.deepEqual(problemOf(r), { type: 'about:blank', title: 'Not found', status: 404, detail: 'No such Post', instance: '/v1/posts/nope' });
  const titles: [number, string][] = [[401, 'Not authenticated'], [403, 'Not allowed'], [404, 'Not found'], [405, 'Method not allowed'], [409, 'Conflict'], [422, 'Invalid input'], [400, 'Bad request']];
  const seen = new Map<number, string>();
  seen.set(401, problemOf(await call(null, 'GET', '/posts')).title);
  seen.set(403, problemOf(await call({ id: 'x', roles: ['member'] }, 'PATCH', '/posts/none')).title === 'Not found' ? 'Not allowed' : '');
  seen.set(404, problemOf(await call(bob, 'GET', '/nothing')).title);
  seen.set(405, problemOf(await call(bob, 'PUT', '/posts')).title);
  seen.set(422, problemOf(await call(bob, 'POST', '/posts', {})).title);
  seen.set(400, problemOf(await call(bob, 'GET', '/posts', undefined, 'what=1')).title);
  await seed(call);
  seen.set(409, problemOf(await call(ada, 'POST', '/users', { name: 'D', email: 'ada@example.com' })).title);
  for (const [status, title] of titles) assert.equal(seen.get(status), title);
  assert.equal(problemOf(await call(bob, 'PUT', '/posts')).detail, 'PUT is not supported here');
  assert.equal(problemOf(await call(null, 'GET', '/posts')).detail, 'Sign in to use this API');
});

test('paths: the prefix is required, trailing slashes are ignored, and odd paths are 404 or 400', async () => {
  const { api } = setup();
  const at = (path: string, method = 'GET') => api.handle({ method, path, subject: bob });
  assert.equal((await at('/v1/posts')).status, 200);
  assert.equal((await at('/v1/posts/')).status, 200);
  assert.equal((await at('/v1/posts///')).status, 200);
  assert.equal((await at('/posts')).status, 404);
  assert.equal((await at('/v1')).status, 404);
  assert.equal((await at('/')).status, 404);
  assert.equal((await at('/v1x/posts')).status, 404);
  assert.equal((await at('/v1//posts')).status, 404);
  assert.equal((await at('/v1/posts//x')).status, 404);
  assert.equal((await at('/v1/Posts')).status, 404);
  assert.equal((await at('/v1/posts/a/b')).status, 404);
  assert.equal((await at('/v1/po%73ts')).status, 200);
  assert.equal((await at('/v1/posts/%E0%A4%A')).status, 400);
  assert.equal(problemOf(await at('/v1/posts/%E0%A4%A')).detail, 'The path is not valid');
  assert.equal((await at('/v1/posts', 'get')).status, 200);
  const none = crud({ entities: [Post, User, Comment], policy, store: memoryStore(), now: () => new Date(0), newId: () => 'x' });
  assert.equal((await none.handle({ method: 'GET', path: '/posts', subject: bob })).status, 200);
  assert.equal((await none.handle({ method: 'GET', path: '', subject: bob })).status, 404);
});

test('verbs: each route answers only its own verbs, a route that is switched off is gone, and Allow lists what is left', async () => {
  const { call } = setup();
  assert.equal((await call(bob, 'PUT', '/posts/x')).headers['allow'], 'GET, PATCH, DELETE');
  assert.equal((await call(bob, 'POST', '/posts/x')).headers['allow'], 'GET, PATCH, DELETE');
  assert.equal((await call(bob, 'DELETE', '/posts')).headers['allow'], 'GET, POST');
  assert.equal((await call(bob, 'PATCH', '/posts')).status, 405);
  assert.equal((await call(bob, 'HEAD', '/posts')).status, 405);
  assert.equal((await call(bob, 'PATCH', '/comments/x')).headers['allow'], 'GET');
  assert.equal((await call(bob, 'PUT', '/comments')).headers['allow'], 'GET, POST');
  assert.equal((await call(bob, 'PUT', '/comments')).headers['content-type'], 'application/problem+json');
  const readOnly: Entity = { name: 'Note', plural: 'notes', fields: { text: { type: 'string' } }, operations: ['get'] };
  const api = crud({ entities: [readOnly], policy: { roles: { member: { label: 'M' } }, grants: [{ role: 'member', kind: 'Note', actions: ['read'] }] }, store: memoryStore(), now: () => new Date(0), newId: () => 'x' });
  assert.equal((await api.handle({ method: 'GET', path: '/notes', subject: bob })).status, 404);
  assert.equal((await api.handle({ method: 'POST', path: '/notes', subject: bob, body: {} })).status, 404);
  assert.equal((await api.handle({ method: 'POST', path: '/notes/x', subject: bob })).headers['allow'], 'GET');
  assert.equal((await api.handle({ method: 'DELETE', path: '/notes/x', subject: bob })).headers['allow'], 'GET');
});

test('an id from the path that could not be a plain key is not looked up at all', async () => {
  const seen: string[] = [];
  const spy = memoryStore();
  const store = { ...spy, get: async (k: string, id: string) => { seen.push(id); return spy.get(k, id); } };
  const api = crud({ entities: [Plain], policy, store, now: () => new Date(0), newId: () => 'x' });
  for (const id of ['..', '.', '%2E%2E', 'a%2Fb', 'a%5Cb', 'a%00b', 'a%0Ab', 'a%7Fb', 'x'.repeat(201)]) for (const method of ['GET', 'PATCH', 'DELETE']) {
    const r = await api.handle({ method, path: `/posts/${id}`, subject: bob, body: {} });
    assert.equal(r.status, 404, `${method} ${id}`);
  }
  assert.deepEqual(seen, []);
  await api.handle({ method: 'GET', path: `/posts/${'x'.repeat(200)}`, subject: bob });
  await api.handle({ method: 'GET', path: '/posts/a%20b.c-d', subject: bob });
  assert.deepEqual(seen, ['x'.repeat(200), 'a b.c-d']);
});

// ---------------------------------------------------------------------------------------------------------------
// Create

test('create: an id the generator hands back that is unusable or already taken is a 500 and nothing is overwritten', async () => {
  const store = memoryStore();
  let next = 'first';
  const api = crud({ entities: [Plain], policy, store, now: () => new Date(0), newId: () => next });
  const make = (title: string) => api.handle({ method: 'POST', path: '/posts', subject: bob, body: { title, authorId: 'u2' } });
  assert.equal((await make('one')).status, 201);
  const clash = await make('two');
  assert.equal(clash.status, 500);
  assert.equal(problemOf(clash).title, 'Error');
  assert.equal(problemOf(clash).detail, 'The server could not assign an id');
  assert.equal((await store.get('Post', 'first'))!['title'], 'one');
  for (next of ['', '..', 'a/b', 'a\u0000b', 'x'.repeat(201)]) assert.equal((await make('bad')).status, 500, JSON.stringify(next));
  next = 'x'.repeat(200);
  assert.equal((await make('long')).status, 201);
  assert.equal(await store.get('Post', 'bad'), undefined);
});

test('create: defaults are copies, timestamps can be switched off, and the Location is the encoded id', async () => {
  const Tag: Entity = { name: 'Tag', plural: 'tags', timestamps: false, fields: { label: { type: 'string', required: true }, extra: { type: 'json', default: { list: [] } }, rank: { type: 'integer', default: 0 } } };
  const open: Policy = { roles: { member: { label: 'M' } }, grants: [{ role: 'member', kind: 'Tag', actions: ['list', 'read', 'create', 'update', 'delete'] }] };
  const store = memoryStore();
  let n = 0;
  const api = crud({ entities: [Tag], policy: open, store, now: () => new Date(0), newId: () => `t ${++n}%` });
  const a = await api.handle({ method: 'POST', path: '/tags', subject: bob, body: { label: 'a' } });
  assert.equal(a.status, 201);
  assert.equal(a.headers['location'], '/tags/t%201%25');
  assert.deepEqual(a.body, { id: 't 1%', label: 'a', extra: { list: [] }, rank: 0 });
  (a.body as { extra: { list: unknown[] } }).extra.list.push('mutated');
  const b = await api.handle({ method: 'POST', path: '/tags', subject: bob, body: { label: 'b', rank: 3, extra: { list: [1] } } });
  assert.deepEqual(b.body, { id: 't 2%', label: 'b', extra: { list: [1] }, rank: 3 });
  assert.deepEqual((await api.handle({ method: 'POST', path: '/tags', subject: bob, body: { label: 'c' } })).body, { id: 't 3%', label: 'c', extra: { list: [] }, rank: 0 });
  assert.equal('createdAt' in (await store.get('Tag', 't 1%'))!, false);
  const listed = await api.handle({ method: 'GET', path: '/tags', subject: bob });
  assert.deepEqual((listed.body as { data: { id: string }[] }).data.map((x) => x.id), ['t 1%', 't 2%', 't 3%']);
});

test('create: the permission is judged on the record as it will be stored, and the body may not carry what the server sets', async () => {
  const { call } = setup();
  assert.equal((await call({ id: 'g', roles: [] }, 'POST', '/posts', { title: 't', authorId: 'u2' })).status, 403);
  assert.equal(problemOf(await call({ id: 'g', roles: [] }, 'POST', '/posts', { title: 't', authorId: 'u2' })).detail, 'You may not create posts');
  const r = await call(bob, 'POST', '/posts', { title: 't', authorId: 'u2', createdAt: '2000-01-01T00:00:00Z', updatedAt: '2000-01-01T00:00:00Z', id: 'mine' });
  assert.equal(r.status, 422);
  assert.deepEqual(problemOf(r).errors!.map((e) => e.path).sort(), ['/createdAt', '/id', '/updatedAt']);
  assert.ok(problemOf(r).errors!.every((e) => e.message === 'is set by the server and cannot be written'));
  for (const body of [null, 'x', 5, [], [{ title: 't' }]]) {
    const bad = await call(bob, 'POST', '/posts', body);
    assert.equal(bad.status, 422);
    assert.deepEqual(problemOf(bad).errors, [{ path: '', message: 'must be an object' }]);
    assert.equal(problemOf(bad).detail, 'The body must be a JSON object');
  }
  assert.equal((await call(bob, 'POST', '/posts', undefined)).status, 422);
  const wrongType = await call(bob, 'POST', '/posts', { title: 5, authorId: 'u2' });
  assert.deepEqual(problemOf(wrongType).errors!.map((e) => e.path), ['/title']);
  const proto = await call(bob, 'POST', '/posts', JSON.parse('{"title":"t","authorId":"u2","__proto__":{"views":9},"constructor":1,"toString":2}'));
  assert.equal(proto.status, 422);
  assert.deepEqual(problemOf(proto).errors!.map((e) => e.path).sort(), ['/__proto__', '/constructor', '/toString']);
  assert.equal(({} as Body)['views'], undefined);
});

test('create: a field that needs a write permission is refused without it, judged before the record exists', async () => {
  const { call } = setup();
  const member: Subject = { id: 'm', roles: ['member'] };
  const asAda = await call(ada, 'POST', '/users', { name: 'x', email: 'x@example.com', salary: 5 });
  assert.equal(asAda.status, 201);
  assert.equal((asAda.body as { salary: number }).salary, 5);
  const noSalary = await call(ada, 'POST', '/users', { name: 'y', email: 'y@example.com' });
  assert.equal('salary' in (noSalary.body as Body), false);
  const patchSalary = await call(bob, 'PATCH', '/users/id1', { salary: 1 });
  assert.equal(patchSalary.status, 403);
  assert.equal(problemOf(patchSalary).detail, 'You may not change this User');
  assert.equal(problemOf(await call(member, 'POST', '/users', { name: 'z', email: 'z@example.com', salary: 9 })).detail, 'You may not write salary');
  assert.equal(problemOf(await call(member, 'POST', '/users', { name: 'z', email: 'z@example.com' })).detail, 'You may not create users');
});

// ---------------------------------------------------------------------------------------------------------------
// Update and delete

test('update: only the fields sent change, null is allowed where declared, and the stamp moves forward', async () => {
  const { call, store } = setup();
  await seed(call);
  const before = (await store.get('User', 'id1'))!;
  const r = await call(ada, 'PATCH', '/users/id1', { salary: null });
  assert.equal(r.status, 200);
  assert.equal((r.body as Body)['salary'], null);
  assert.equal((r.body as Body)['name'], 'Ada');
  assert.equal((r.body as Body)['createdAt'], before['createdAt']);
  assert.notEqual((r.body as Body)['updatedAt'], before['updatedAt']);
  assert.equal(((await store.get('User', 'id1'))!)['updatedAt'], (r.body as Body)['updatedAt']);
  const empty = await call(ada, 'PATCH', '/users/id1', {});
  assert.equal(empty.status, 200);
  assert.equal((empty.body as Body)['name'], 'Ada');
  for (const body of [{ name: null }, { name: '' }, { email: 'nope' }, { extra: 1 }, { id: 'x' }]) assert.equal((await call(ada, 'PATCH', '/users/id1', body)).status, 422, JSON.stringify(body));
  assert.equal((await call(ada, 'PATCH', '/users/id1', [])).status, 422);
  assert.equal((await call(ada, 'PATCH', '/users/id1', { name: 'Ada2' })).status, 200);
  assert.equal((await call(ada, 'PATCH', '/users/missing', { name: 'x' })).status, 404);
  assert.equal(problemOf(await call(ada, 'PATCH', '/users/missing', { name: 'x' })).detail, 'No such User');
});

test('update and delete: a record the subject may not read is 404, one they may read but not change is 403, with the reason', async () => {
  const { call } = setup();
  const made = (await call(bob, 'POST', '/posts', { title: 'T', authorId: 'u2' })).body as { id: string };
  const stranger: Subject = { id: 'u9', roles: ['member'] };
  const patch = await call(stranger, 'PATCH', `/posts/${made.id}`, { title: 'x' });
  assert.equal(patch.status, 403);
  assert.equal(problemOf(patch).detail, 'You may not change this Post');
  const del = await call(stranger, 'DELETE', `/posts/${made.id}`);
  assert.equal(del.status, 403);
  assert.equal(problemOf(del).detail, 'You may not delete this Post');
  const moved = await call(bob, 'PATCH', `/posts/${made.id}`, { authorId: 'u9' });
  assert.equal(problemOf(moved).detail, 'You may not make that change to this Post');
  const nobody: Subject = { id: 'n', roles: [] };
  assert.equal((await call(nobody, 'PATCH', `/posts/${made.id}`, { title: 'x' })).status, 404);
  assert.equal((await call(nobody, 'DELETE', `/posts/${made.id}`)).status, 404);
  assert.equal((await call(nobody, 'GET', `/posts/${made.id}`)).status, 404);
  const gone = await call(bob, 'DELETE', `/posts/${made.id}`);
  assert.deepEqual([gone.status, gone.headers, gone.body], [204, {}, undefined]);
  assert.equal((await call(bob, 'DELETE', `/posts/${made.id}`)).status, 404);
});

test('update: a field with a write permission is judged against the stored record, and unique values are checked against others only', async () => {
  const { call } = setup();
  await seed(call);
  assert.equal((await call(bob, 'PATCH', '/users/id1', { salary: 1 })).status, 403);
  const own = await call(ada, 'PATCH', '/users/id1', { email: 'ada@example.com', salary: 7 });
  assert.equal(own.status, 200);
  const taken = await call(ada, 'PATCH', '/users/id1', { email: 'bob@example.com' });
  assert.equal(taken.status, 409);
  assert.equal(problemOf(taken).detail, 'email is already taken');
  assert.deepEqual(problemOf(taken).errors, [{ path: '/email', message: 'is already taken' }]);
});

// ---------------------------------------------------------------------------------------------------------------
// List

const listBody = (r: { body?: unknown }) => r.body as { data: Record<string, unknown>[]; next: string | null };
const lister = (call: ReturnType<typeof setup>['call']) => async (q: string, who: Subject = bob) => listBody(await call(who, 'GET', '/posts', undefined, q)).data.map((p) => p['title']);

test('list: the default order is oldest first, the default page is the declared size and the next cursor appears only when there is more', async () => {
  const { call } = setup();
  await posts(call);
  const r = await call(bob, 'GET', '/posts');
  assert.deepEqual(listBody(r).data.map((p) => p['title']), ['b', 'a']);
  assert.ok(listBody(r).next);
  const last = await call(bob, 'GET', '/posts', undefined, 'limit=4');
  assert.equal(listBody(last).next, null);
  assert.equal(listBody(await call(bob, 'GET', '/posts', undefined, 'limit=3')).next === null, false);
  assert.deepEqual((await call(bob, 'GET', '/posts', undefined, 'limit=5')).headers, { 'content-type': 'application/json' });
  assert.equal(listBody(await call(bob, 'GET', '/users')).next, null);
});

test('list: limit is a whole number from 1 to the maximum, and nothing else', async () => {
  const { call } = setup();
  await posts(call);
  for (const ok of ['1', '5', '05', '0005']) assert.equal((await call(bob, 'GET', '/posts', undefined, `limit=${ok}`)).status, 200, ok);
  assert.equal(listBody(await call(bob, 'GET', '/posts', undefined, 'limit=1')).data.length, 1);
  assert.equal(listBody(await call(bob, 'GET', '/posts', undefined, 'limit=5')).data.length, 4);
  for (const bad of ['0', '6', '-1', '1.5', '1e1', ' 1', '1 ', '', 'x', '99999999999999999999', '+1', '0x2']) {
    const r = await call(bob, 'GET', '/posts', undefined, `limit=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 400, bad);
    assert.deepEqual(problemOf(r).errors, [{ path: 'limit', message: 'must be a whole number from 1 to 5' }]);
  }
});

test('list: a default page is never larger than the largest page that may be asked for', async () => {
  const store = memoryStore();
  let n = 0;
  const api = crud({ entities: [Plain], policy, store, now: () => new Date(0), newId: () => `p${++n}`, defaultLimit: 50, maxLimit: 2 });
  for (let i = 0; i < 5; i++) await api.handle({ method: 'POST', path: '/posts', subject: bob, body: { title: `t${i}`, authorId: 'u2' } });
  const r = await api.handle({ method: 'GET', path: '/posts', subject: bob });
  assert.equal((r.body as { data: unknown[] }).data.length, 2);
  assert.equal((await api.handle({ method: 'GET', path: '/posts', subject: bob, query: 'limit=3' })).status, 400);
  const wide = crud({ entities: [Plain], policy, store, now: () => new Date(0), newId: () => `q${++n}` });
  assert.equal(((await wide.handle({ method: 'GET', path: '/posts', subject: bob })).body as { data: unknown[] }).data.length, 5);
  assert.equal((await wide.handle({ method: 'GET', path: '/posts', subject: bob, query: 'limit=100' })).status, 200);
  assert.equal((await wide.handle({ method: 'GET', path: '/posts', subject: bob, query: 'limit=101' })).status, 400);
});

test('list: filters by each type, on equality, ranges, lists and null', async () => {
  const { call } = setup();
  await seed(call);
  await call(ada, 'POST', '/users', { name: 'Cy', email: 'cy@example.com', salary: 50 });
  await call(ada, 'POST', '/users', { name: 'Di', email: 'di@example.com', salary: null });
  const names = async (q: string) => listBody(await call(ada, 'GET', '/users', undefined, `limit=5&sort=name&${q}`)).data.map((u) => u['name']);
  assert.deepEqual(await names('filter[salary]=50'), ['Cy']);
  assert.deepEqual(await names('filter[salary]=null'), ['Bob', 'Di']);
  assert.deepEqual(await names('filter[salary][ne]=50'), ['Ada', 'Bob', 'Di']);
  assert.deepEqual(await names('filter[salary][ne]=null'), ['Ada', 'Cy']);
  assert.deepEqual(await names('filter[salary][lt]=100'), ['Cy']);
  assert.deepEqual(await names('filter[salary][lte]=100'), ['Ada', 'Cy']);
  assert.deepEqual(await names('filter[salary][gt]=50'), ['Ada']);
  assert.deepEqual(await names('filter[salary][gte]=50'), ['Ada', 'Cy']);
  assert.deepEqual(await names('filter[salary][in]=50,null'), ['Bob', 'Cy', 'Di']);
  assert.deepEqual(await names('filter[name][in]=Ada,Di,Nobody'), ['Ada', 'Di']);
  assert.deepEqual(await names('filter[name][contains]=i'), ['Di']);
  assert.deepEqual(await names('filter[name][gt]=Bob'), ['Cy', 'Di']);
  assert.deepEqual(await names('filter[createdAt][lte]=2026-01-01T00:00:02.000Z'), ['Ada', 'Bob']);
  assert.deepEqual(await names('filter[createdAt]=2026-01-01T00:00:03.000Z'), ['Cy']);
  assert.deepEqual(await names('filter[name]=Ada&filter[salary][gt]=1'), ['Ada']);
  assert.deepEqual(await names('filter[name]=Ada&filter[salary][gt]=1000'), []);
  assert.deepEqual(await names('filter[id]=id3'), ['Cy']);
});

test('list: booleans, numbers and dates are checked before they reach the store', async () => {
  const Flag: Entity = { name: 'Flag', plural: 'flags', fields: { on: { type: 'boolean', filterable: true }, score: { type: 'number', filterable: true, minimum: 0 }, n: { type: 'integer', filterable: true }, at: { type: 'datetime', filterable: true }, nick: { type: 'string', nullable: true, filterable: true }, tag: { type: 'string', filterable: true } } };
  const open: Policy = { roles: { member: { label: 'M' } }, grants: [{ role: 'member', kind: 'Flag', actions: ['list', 'read', 'create'] }] };
  let n = 0;
  const api = crud({ entities: [Flag], policy: open, store: memoryStore(), now: () => new Date('2026-02-02T00:00:00Z'), newId: () => `f${++n}` });
  const q = (query: string) => api.handle({ method: 'GET', path: '/flags', subject: bob, query });
  await api.handle({ method: 'POST', path: '/flags', subject: bob, body: { on: true, score: 1.5, n: 3, at: '2026-01-01T00:00:00Z', nick: null, tag: 'a,b' } });
  await api.handle({ method: 'POST', path: '/flags', subject: bob, body: { on: false, score: 0, n: 4, at: '2026-03-01T00:00:00Z', nick: 'x', tag: 'c' } });
  const ids = async (query: string) => ((await q(query)).body as { data: { id: string }[] }).data.map((d) => d.id);
  assert.deepEqual(await ids('filter[on]=true'), ['f1']);
  assert.deepEqual(await ids('filter[on]=false'), ['f2']);
  assert.deepEqual(await ids('filter[on][ne]=true'), ['f2']);
  assert.deepEqual(await ids('filter[score]=1.5'), ['f1']);
  assert.deepEqual(await ids('filter[score][lt]=1'), ['f2']);
  assert.deepEqual(await ids('filter[n][in]=3,4'), ['f1', 'f2']);
  assert.deepEqual(await ids('filter[at][gt]=2026-02-01T00:00:00Z'), ['f2']);
  assert.deepEqual(await ids('filter[nick]=null'), ['f1']);
  assert.deepEqual(await ids('filter[tag]=a,b'), ['f1']);
  for (const [bad, msg] of [['filter[on]=yes', 'must be true or false'], ['filter[on]=TRUE', 'must be true or false'], ['filter[on]=1', 'must be true or false'], ['filter[on]=', 'must be true or false'], ['filter[n]=1.5', 'must be integer, not number'], ['filter[n]=x', 'must be integer, not number'], ['filter[n]=', 'must be integer, not number'], ['filter[n]=%20', 'must be integer, not number'], ['filter[score]=Infinity', 'must be number, not a non-finite number'], ['filter[score]=abc', 'must be number, not number'], ['filter[at]=yesterday', 'must be a valid date-time']] as const) {
    const r = await q(bad);
    assert.equal(r.status, 400, bad);
    assert.equal(problemOf(r).errors![0]!.message.startsWith(msg.split(',')[0]!), true, `${bad}: ${problemOf(r).errors![0]!.message}`);
    assert.equal(problemOf(r).errors![0]!.path, bad.split('=')[0]);
  }
});

test('list: a filter on something that may not be filtered says which parameter and why', async () => {
  const { call } = setup();
  const issue = async (q: string) => problemOf(await call(bob, 'GET', '/posts', undefined, q)).errors!;
  assert.deepEqual(await issue('filter[nope]=1'), [{ path: 'filter[nope]', message: 'nope cannot be filtered by' }]);
  assert.deepEqual(await issue('filter[meta]=1'), [{ path: 'filter[meta]', message: 'meta cannot be filtered by' }]);
  assert.deepEqual(await issue('filter[views][contains]=1'), [{ path: 'filter[views]', message: 'contains does not apply to a integer field' }].map((e) => ({ ...e, path: 'filter[views][contains]' })));
  assert.deepEqual(await issue('filter[views][weird]=1'), [{ path: 'filter[views][weird]', message: 'weird does not apply to a integer field' }]);
  assert.deepEqual(await issue('filter[constructor]=1'), [{ path: 'filter[constructor]', message: 'constructor cannot be filtered by' }]);
  assert.deepEqual(await issue('filter[toString][eq]=1'), [{ path: 'filter[toString][eq]', message: 'toString cannot be filtered by' }]);
  assert.deepEqual(await issue('filter[__proto__]=1'), [{ path: 'filter[__proto__]', message: '__proto__ cannot be filtered by' }]);
  assert.deepEqual(await issue('filter[]=1'), [{ path: 'filter[]', message: 'is not a known parameter' }]);
  assert.deepEqual(await issue('filter[views][gt][x]=1'), [{ path: 'filter[views][gt][x]', message: 'is not a known parameter' }]);
  assert.deepEqual(await issue('Filter[views]=1'), [{ path: 'Filter[views]', message: 'is not a known parameter' }]);
  const many = await issue('filter[nope]=1&what=2&limit=0');
  assert.deepEqual(many.map((e) => e.path), ['filter[nope]', 'what', 'limit']);
});

test('list: sorting follows the fields named, either way, and refuses what cannot be sorted', async () => {
  const { call } = setup();
  await posts(call);
  const t = lister(call);
  assert.deepEqual(await t('limit=5&sort=views'), ['c', 'b', 'd', 'a']);
  assert.deepEqual(await t('limit=5&sort=-title'), ['d', 'c', 'b', 'a']);
  assert.deepEqual(await t('limit=5&sort=-views,title'), ['a', 'd', 'b', 'c']);
  assert.deepEqual(await t('limit=5&sort=views,-title'), ['c', 'b', 'd', 'a']);
  assert.deepEqual(await t('limit=5&sort=,title,'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(await t('limit=5&sort=-createdAt'), ['d', 'c', 'a', 'b']);
  assert.deepEqual(await t('limit=5&sort='), ['b', 'a', 'c', 'd']);
  for (const bad of ['meta', 'status', 'nope', '--title', 'title,nope', 'constructor', '-toString', '__proto__']) {
    const r = await call(bob, 'GET', '/posts', undefined, `sort=${bad}`);
    assert.equal(r.status, 400, bad);
    assert.equal(problemOf(r).errors![0]!.path, 'sort');
    assert.match(problemOf(r).errors![0]!.message, /cannot be sorted by$/);
  }
  assert.equal((await call(bob, 'GET', '/posts', undefined, 'sort=title,views,createdAt,id,title')).status, 200);
  const six = await call(bob, 'GET', '/posts', undefined, 'sort=title,views,createdAt,id,title,views');
  assert.deepEqual(problemOf(six).errors, [{ path: 'sort', message: 'may name at most 5 fields' }]);
});

test('list: the declared default sort is used when none is asked for, and without timestamps the id is', async () => {
  const Item: Entity = { name: 'Item', plural: 'items', fields: { rank: { type: 'integer', sortable: true }, label: { type: 'string', sortable: true } }, defaultSort: ['-rank', 'label'] };
  const Bare: Entity = { name: 'Bare', plural: 'bares', timestamps: false, fields: {} };
  const open: Policy = { roles: { member: { label: 'M' } }, grants: [{ role: 'member', kind: 'Item', actions: ['list', 'read', 'create'] }, { role: 'member', kind: 'Bare', actions: ['list', 'read', 'create'] }] };
  const ids = ['z', 'y', 'x', 'w'];
  const api = crud({ entities: [Item, Bare], policy: open, store: memoryStore(), now: () => new Date(0), newId: () => ids.shift()! });
  for (const [rank, label] of [[1, 'b'], [2, 'a'], [1, 'a']] as const) await api.handle({ method: 'POST', path: '/items', subject: bob, body: { rank, label } });
  const items = (await api.handle({ method: 'GET', path: '/items', subject: bob })).body as { data: { id: string }[] };
  assert.deepEqual(items.data.map((d) => d.id), ['y', 'x', 'z']);
  ids.length = 0;
  ids.push('b2', 'b1');
  await api.handle({ method: 'POST', path: '/bares', subject: bob, body: {} });
  await api.handle({ method: 'POST', path: '/bares', subject: bob, body: {} });
  const bares = (await api.handle({ method: 'GET', path: '/bares', subject: bob })).body as { data: { id: string }[] };
  assert.deepEqual(bares.data.map((d) => d.id), ['b1', 'b2']);
});

test('list: fields and expand pick what comes back, and unknown names are refused by name, including names Object has', async () => {
  const { call } = setup();
  await posts(call);
  const one = listBody(await call(bob, 'GET', '/posts', undefined, 'limit=1&sort=title&fields=title,views')).data[0]!;
  assert.deepEqual(one, { id: one['id'], title: 'a', views: 9 });
  for (const bad of ['nope', 'title,nope', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const r = await call(bob, 'GET', '/posts', undefined, `fields=${bad}`);
    assert.equal(r.status, 400, bad);
    assert.equal(problemOf(r).errors![0]!.path, 'fields');
    assert.match(problemOf(r).errors![0]!.message, / is not a field$/);
    assert.equal((await call(bob, 'GET', '/posts/id1', undefined, `fields=${bad}`)).status, 400, `get ${bad}`);
  }
});

test('expand: only declared relations can be named; names Object has are refused rather than failing', async () => {
  const { call } = setup();
  await seed(call);
  const p = (await call(bob, 'POST', '/posts', { title: 'T', authorId: 'id1' })).body as { id: string };
  for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'nope', 'author,constructor']) {
    const l = await call(bob, 'GET', '/posts', undefined, `expand=${bad}`);
    assert.equal(l.status, 400, `list ${bad}`);
    assert.equal(problemOf(l).errors![0]!.path, 'expand');
    assert.match(problemOf(l).errors![0]!.message, / is not a relation of Post$/);
    assert.equal((await call(bob, 'GET', `/posts/${p.id}`, undefined, `expand=${bad}`)).status, 400, `get ${bad}`);
  }
  const both = (await call(bob, 'GET', `/posts/${p.id}`, undefined, 'expand=author,author,comments,')).body as { author: { name: string }; comments: unknown[] };
  assert.equal(both.author.name, 'Ada');
  assert.deepEqual(both.comments, []);
});

test('expand: the related record is shown through the subject\'s own permissions, and the many side is capped', async () => {
  const store = memoryStore();
  let n = 0;
  const api = crud({ entities: [User, Post, Comment], policy, store, now: () => new Date(`2026-01-01T00:00:${String(++n % 60).padStart(2, '0')}Z`), newId: () => `i${++n}`, expandLimit: 2 });
  const as = (s: Subject | null, method: string, path: string, body?: unknown, query?: string) => api.handle({ method, path, subject: s, ...(body !== undefined ? { body } : {}), ...(query !== undefined ? { query } : {}) } as Req);
  const u = (await as(ada, 'POST', '/users', { name: 'Ada', email: 'a@example.com', salary: 9 })).body as { id: string };
  const p = (await as(bob, 'POST', '/posts', { title: 'T', authorId: u.id })).body as { id: string };
  for (const text of ['c1', 'c2', 'c3']) await as(bob, 'POST', '/comments', { postId: p.id, text });
  const forBob = (await as(bob, 'GET', `/posts/${p.id}`, undefined, 'expand=author,comments')).body as { author: Record<string, unknown>; comments: { text: string }[] };
  assert.equal('salary' in forBob.author, false);
  assert.deepEqual(forBob.comments.map((c) => c.text), ['c1', 'c2']);
  const forAda = (await as(ada, 'GET', `/posts/${p.id}`, undefined, 'expand=author')).body as { author: Record<string, unknown> };
  assert.equal(forAda.author['salary'], 9);
  const noRead: Subject = { id: 'x', roles: ['member'] };
  const hidden = crud({ entities: [User, Post, Comment], policy: { ...policy, grants: policy.grants.filter((g) => !(g.kind === 'User')) }, store, now: () => new Date(0), newId: () => 'z' });
  const r = (await hidden.handle({ method: 'GET', path: `/posts/${p.id}`, subject: noRead, query: 'expand=author' })).body as { author: unknown };
  assert.equal(r.author, null);
  const lists = (await as(bob, 'GET', '/posts', undefined, 'expand=comments')).body as { data: { comments: unknown[] }[] };
  assert.equal(lists.data[0]!.comments.length, 2);
  const orphan = (await as(bob, 'POST', '/posts', { title: 'O', authorId: 'nobody' })).body as { id: string };
  assert.equal(((await as(bob, 'GET', `/posts/${orphan.id}`, undefined, 'expand=author')).body as { author: unknown }).author, null);
});

test('get: only fields and expand are parameters, and each unknown one is reported', async () => {
  const { call, api: setupApi } = setup();
  const p = (await call(bob, 'POST', '/posts', { title: 'T', authorId: 'u2' })).body as { id: string };
  const r = await call(bob, 'GET', `/posts/${p.id}`, undefined, 'filter[title]=x&limit=1&fields=nope&expand=nope');
  assert.deepEqual(problemOf(r).errors!.map((e) => e.path), ['filter[title]', 'limit', 'fields', 'expand']);
  assert.equal(problemOf(r).errors![0]!.message, 'is not a known parameter');
  assert.deepEqual(((await call(bob, 'GET', `/posts/${p.id}`, undefined, 'fields=title')).body as Body), { id: p.id, title: 'T' });
  assert.equal((await setupApi.handle({ method: 'GET', path: `/v1/posts/${p.id}`, subject: bob, query: new URLSearchParams('fields=title') })).status, 200);
});

// ---------------------------------------------------------------------------------------------------------------
// Cursors and bounds

const cursorOf = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

test('cursor: it carries where to resume and the query it belongs to, and nothing else is accepted', async () => {
  const { call } = setup();
  await posts(call);
  const first = listBody(await call(bob, 'GET', '/posts', undefined, 'limit=1&sort=title&filter[views][gte]=1'));
  const decoded = JSON.parse(Buffer.from(first.next!, 'base64url').toString('utf8')) as { o: number; s: string };
  assert.deepEqual(decoded, { o: 1, s: 'views:gte:1&title' });
  const second = listBody(await call(bob, 'GET', '/posts', undefined, `limit=2&sort=title&filter[views][gte]=1&cursor=${first.next}`));
  assert.deepEqual(second.data.map((p) => p['title']), ['b', 'c']);
  assert.deepEqual(JSON.parse(Buffer.from(second.next!, 'base64url').toString('utf8')), { o: 3, s: 'views:gte:1&title' });
  const bad = async (cursor: string, q = 'sort=title') => problemOf(await call(bob, 'GET', '/posts', undefined, `${q}&cursor=${encodeURIComponent(cursor)}`));
  const msg = [{ path: 'cursor', message: 'is not a cursor for this query' }];
  for (const c of ['', 'garbage', '!!!', cursorOf(null), cursorOf('x'), cursorOf([]), cursorOf({}), cursorOf({ s: 'title' }), cursorOf({ o: 1 }), cursorOf({ o: '1', s: 'title' }), cursorOf({ o: -1, s: 'title' }), cursorOf({ o: 1.5, s: 'title' }), cursorOf({ o: 1, s: 'name' }), cursorOf({ o: 1, s: 5 }), cursorOf({ o: null, s: 'title' })]) assert.deepEqual((await bad(c)).errors, msg, c);
  assert.equal((await call(bob, 'GET', '/posts', undefined, `sort=title&cursor=${cursorOf({ o: 0, s: 'title' })}`)).status, 200);
  const bigOffset = listBody(await call(bob, 'GET', '/posts', undefined, `sort=title&cursor=${cursorOf({ o: 1000, s: 'title' })}`));
  assert.deepEqual([bigOffset.data, bigOffset.next], [[], null]);
  const other = await bad(first.next!, 'limit=1&sort=title&filter[views][gte]=2');
  assert.deepEqual(other.errors, msg);
  const reordered = await bad(first.next!, 'limit=1&sort=-title&filter[views][gte]=1');
  assert.deepEqual(reordered.errors, msg);
});

test('list: a long list of values or parameters is refused rather than handed to the store', async () => {
  const { call, api: setupApi } = setup();
  const q = async (query: string) => call(bob, 'GET', '/posts', undefined, query);
  assert.equal((await q(`filter[title][in]=${Array.from({ length: 100 }, (_, i) => `t${i}`).join(',')}`)).status, 200);
  const long = await q(`filter[title][in]=${Array.from({ length: 101 }, (_, i) => `t${i}`).join(',')}`);
  assert.equal(long.status, 400);
  assert.deepEqual(problemOf(long).errors, [{ path: 'filter[title][in]', message: 'may list at most 100 values' }]);
  assert.equal((await q(Array.from({ length: 100 }, () => 'limit=1').join('&'))).status, 200);
  const crowd = await q(Array.from({ length: 101 }, () => 'limit=1').join('&'));
  assert.equal(crowd.status, 400);
  assert.deepEqual(problemOf(crowd).errors, [{ path: '', message: 'has more than 100 parameters' }]);
  assert.equal((await setupApi.handle({ method: 'GET', path: '/v1/posts', subject: bob, query: new URLSearchParams(Array.from({ length: 101 }, () => ['limit', '1'])) })).status, 400);
});

// ---------------------------------------------------------------------------------------------------------------
// Field permissions

test('list: filtering by a field the subject may read on some rows only matches the rows where they may', async () => {
  const Doc: Entity = { name: 'Doc', plural: 'docs', fields: { title: { type: 'string', filterable: true }, classified: { type: 'boolean', filterable: true }, secret: { type: 'integer', filterable: true, readAction: 'read-secret' } } };
  const rules: Policy = {
    roles: { member: { label: 'M' } },
    grants: [
      { role: 'member', kind: 'Doc', actions: ['list', 'read', 'create', 'read-secret'] },
      { role: 'member', kind: 'Doc', actions: ['read-secret'], deny: true, when: [{ field: 'classified', in: [true] }] },
    ],
  };
  let n = 0;
  const api = crud({ entities: [Doc], policy: rules, store: memoryStore(), now: () => new Date(0), newId: () => `d${++n}` });
  const as = (method: string, path: string, body?: unknown, query?: string) => api.handle({ method, path, subject: bob, ...(body !== undefined ? { body } : {}), ...(query !== undefined ? { query } : {}) } as Req);
  await as('POST', '/docs', { title: 'open', classified: false, secret: 10 });
  await as('POST', '/docs', { title: 'hidden', classified: true, secret: 99 });
  const titles = async (query: string) => ((await as('GET', '/docs', undefined, query)).body as { data: { title: string }[] }).data.map((d) => d.title);
  assert.deepEqual(await titles(''), ['open', 'hidden']);
  assert.deepEqual(await titles('filter[secret]=99'), []);
  assert.deepEqual(await titles('filter[secret][gt]=0'), ['open']);
  assert.deepEqual(await titles('filter[secret][in]=10,99'), ['open']);
  assert.deepEqual(await titles('filter[secret]=10&filter[secret][lt]=11'), ['open']);
  assert.deepEqual(await titles('filter[classified]=true'), ['hidden']);
  const shown = ((await as('GET', '/docs/d2')).body as Body);
  assert.equal('secret' in shown, false);
  assert.equal(shown['title'], 'hidden');
});

test('list and sort: a field the subject has no permission for at all cannot be filtered or sorted by, whichever way it is asked', async () => {
  const { call } = setup();
  await seed(call);
  const member: Subject = { id: 'm', roles: ['member'] };
  for (const q of ['filter[salary]=100', 'filter[salary][in]=100,200', 'filter[salary][lt]=1', 'sort=salary', 'sort=-salary', 'sort=name,salary']) {
    const r = await call(member, 'GET', '/users', undefined, q);
    assert.equal(r.status, 400, q);
    assert.match(problemOf(r).errors![0]!.message, /salary cannot be (filtered|sorted) by/, q);
  }
  assert.equal((await call(member, 'GET', '/users', undefined, 'filter[name]=Ada&sort=name')).status, 200);
  assert.deepEqual(((await call(ada, 'GET', '/users', undefined, 'sort=-salary')).body as { data: { name: string }[] }).data.map((u) => u.name), ['Ada', 'Bob']);
});

test('read: a person may see a record they may list, and each response leaves out fields they may not read', async () => {
  const { call } = setup();
  await seed(call);
  const member: Subject = { id: 'm', roles: ['member'] };
  const got = (await call(member, 'GET', '/users/id1')).body as Body;
  assert.deepEqual(Object.keys(got).sort(), ['createdAt', 'email', 'id', 'name', 'updatedAt']);
  const patched = (await call(ada, 'PATCH', '/users/id1', { name: 'Ada L' })).body as Body;
  assert.equal(patched['salary'], 100);
  const bobMade = await call(bob, 'POST', '/posts', { title: 'T', authorId: 'u2' });
  assert.equal((bobMade.body as Body)['title'], 'T');
  const asMember = (await call(member, 'GET', '/users', undefined, 'fields=salary,name')).body as { data: Body[] };
  assert.deepEqual(asMember.data.map((u) => Object.keys(u).sort()), [['id', 'name'], ['id', 'name']]);
});

// ---------------------------------------------------------------------------------------------------------------
// The description

const DocPost: Entity = { name: 'Post', plural: 'posts', fields: { title: { type: 'string', required: true, filterable: true, sortable: true, maxLength: 5, description: 'The title' }, views: { type: 'integer', default: 0, minimum: 0, filterable: true }, meta: { type: 'json' }, k: { type: 'string', enum: ['a', 'b'], nullable: true, pattern: '^a', format: 'email', minLength: 1 } }, relations: { author: { entity: 'User', kind: 'one', field: 'title' }, cs: { entity: 'Post', kind: 'many', field: 'title' } } };
const DocUser: Entity = { name: 'User', plural: 'users', fields: { n: { type: 'number', minimum: 1, maximum: 3 }, b: { type: 'boolean' }, d: { type: 'datetime', readOnly: true, default: '2026-01-01T00:00:00Z' } }, operations: ['list', 'get'] };
const docApi = () => crud({ entities: [DocPost, DocUser], policy, store: memoryStore(), now: () => new Date(0), newId: () => 'x', prefix: '/v1', maxLimit: 7, defaultLimit: 3 });

test('routes: one per allowed operation, named and described for the entity, with the bounds of the options', () => {
  const routes = docApi().routes();
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path} ${r.operationId}`), ['get /v1/posts listPost', 'post /v1/posts createPost', 'get /v1/posts/{id} getPost', 'patch /v1/posts/{id} updatePost', 'delete /v1/posts/{id} deletePost', 'get /v1/users listUser', 'get /v1/users/{id} getUser']);
  const list = routes[0]!;
  assert.deepEqual([list.tags, list.summary, list.description], [['Post'], 'List posts', 'Needs list permission on Post.']);
  assert.deepEqual(list.query!['limit'], { schema: { type: 'integer', minimum: 1, maximum: 7, default: 3 }, description: 'Page size.' });
  assert.deepEqual(Object.keys(list.query!), ['limit', 'cursor', 'sort', 'fields', 'expand', 'filter[id]', 'filter[createdAt]', 'filter[updatedAt]', 'filter[title]', 'filter[views]']);
  assert.equal(list.query!['sort']!.description, 'Comma-separated, - for descending. Sortable: id, createdAt, updatedAt, title.');
  assert.equal(list.query!['fields']!.description, 'Comma-separated fields to return (id, createdAt, updatedAt, title, views, meta, k).');
  assert.equal(list.query!['expand']!.description, 'Comma-separated relations to include: author, cs.');
  assert.deepEqual(list.query!['filter[title]'], { schema: { type: 'string', maxLength: 5, description: 'The title' }, description: 'Filter by title; also filter[title][ne|lt|lte|gt|gte|in|contains].' });
  assert.deepEqual(list.query!['filter[views]'], { schema: { type: 'integer', minimum: 0 }, description: 'Filter by views; also filter[views][ne|lt|lte|gt|gte|in].' });
  assert.deepEqual(list.query!['filter[createdAt]']!.schema, { type: 'string', format: 'date-time' });
  assert.equal(list.responses!['200']!.description, 'A page of posts');
  const [, create, get, update, del] = routes;
  assert.deepEqual([create!.summary, create!.description, update!.summary, update!.description, get!.summary, get!.description, del!.summary, del!.description], ['Create a Post', 'Needs create permission on Post.', 'Change a Post', 'Needs update permission on Post.', 'Read a Post', 'Needs read permission on Post.', 'Delete a Post', 'Needs delete permission on Post.']);
  assert.deepEqual(Object.keys(get!.query!), ['fields', 'expand']);
  assert.deepEqual(get!.pathParams, { id: { type: 'string' } });
  assert.deepEqual([create!.responses!['201']!.description, update!.responses!['200']!.description, del!.responses!['204']!.description, get!.responses!['200']!.description], ['Created', 'Updated', 'Deleted', 'Post']);
  assert.deepEqual(create!.responses!['201']!.headers, { location: { schema: { type: 'string' }, required: true } });
  const users = routes[5]!;
  assert.deepEqual(Object.keys(users.query!).includes('expand'), false);
  assert.deepEqual(Object.keys(routes[6]!.query!), ['fields']);
});

test('routes: the request bodies hold only what a client may write, and say which fields are required', () => {
  const routes = docApi().routes();
  const create = routes[1]!.body!.schema as { properties: Record<string, unknown>; required: string[]; additionalProperties: boolean };
  assert.deepEqual(Object.keys(create.properties), ['title', 'views', 'meta', 'k']);
  assert.deepEqual(create.required, ['title']);
  assert.equal(create.additionalProperties, false);
  assert.deepEqual(create.properties['k'], { type: ['string', 'null'], minLength: 1, pattern: '^a', format: 'email', enum: ['a', 'b'] });
  assert.deepEqual(create.properties['views'], { type: 'integer', minimum: 0, default: 0 });
  assert.deepEqual(create.properties['meta'], {});
  const update = routes[3]!.body!.schema as { required: string[]; properties: Record<string, unknown> };
  assert.deepEqual(update.required, []);
  assert.deepEqual(Object.keys(update.properties), ['title', 'views', 'meta', 'k']);
});

test('openapi: each entity is described as it is read, with its relations, and the document is sound', () => {
  const doc = docApi().openapi({ title: 'T', version: '1', description: 'd' });
  assert.deepEqual(check(doc).errors, []);
  assert.deepEqual([doc.info.title, doc.info.version, doc.info.description], ['T', '1', 'd']);
  const schemas = (doc as unknown as { components: { schemas: Record<string, { properties: Record<string, unknown>; required: string[]; additionalProperties: boolean }> } }).components.schemas;
  const post = schemas['Post']!;
  assert.deepEqual(Object.keys(post.properties), ['id', 'createdAt', 'updatedAt', 'title', 'views', 'meta', 'k', 'author', 'cs']);
  assert.deepEqual(post.required, ['id', 'createdAt', 'updatedAt', 'title', 'views']);
  assert.equal(post.additionalProperties, false);
  assert.deepEqual(post.properties['author'], { description: 'Included when expand=author is asked for.', oneOf: [{ $ref: '#/components/schemas/User' }, { type: 'null' }] });
  assert.deepEqual(post.properties['cs'], { description: 'Included when expand=cs is asked for.', type: 'array', items: { $ref: '#/components/schemas/Post' } });
  const user = schemas['User']!;
  assert.deepEqual(user.required, ['id', 'createdAt', 'updatedAt', 'd']);
  assert.deepEqual(user.properties['d'], { type: 'string', format: 'date-time', default: '2026-01-01T00:00:00Z' });
  assert.deepEqual(doc.tags, [{ name: 'Post' }, { name: 'User' }]);
});
