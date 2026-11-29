import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCHEMA_BULK_REQUEST, SCHEMA_ENTERPRISE, SCHEMA_PATCH, ScimError, ScimServer, applyPatch, matches, parseFilter } from './index.ts';
import type { Resource, ScimResponse } from './index.ts';

function setup() {
  let n = 0;
  const t = { v: Date.UTC(2026, 10, 1) };
  const passwords: [string, string][] = [];
  const changes: string[] = [];
  const s = new ScimServer({ baseUrl: 'https://app.example.org/scim/v2', now: () => t.v, newId: () => `id${++n}`, onPassword: (i, p) => passwords.push([i, p]), onChange: (e) => changes.push(`${e.action}:${e.kind}:${e.id}`) });
  const call = (method: string, path: string, body?: unknown, extra: { query?: Record<string, string>; headers?: Record<string, string> } = {}) => s.handle({ method, path, ...(body === undefined ? {} : { body }), ...extra });
  return { s, t, call, passwords, changes };
}
const USER = (name: string, extra: object = {}) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: name, ...extra });
const patch = (...ops: object[]) => ({ schemas: [SCHEMA_PATCH], Operations: ops });
const body = (r: ScimResponse) => r.body as Resource;
const err = (r: ScimResponse) => r.body as { status: string; scimType?: string; detail: string };
const people = [
  { id: '1', userName: 'Ana', name: { givenName: 'Ana', familyName: 'Ruiz' }, active: true, emails: [{ value: 'ana@work.example', type: 'work', primary: true }, { value: 'ana@home.example', type: 'home' }], meta: { lastModified: '2026-01-02T00:00:00Z' } },
  { id: '2', userName: 'bo', name: { givenName: 'Bo' }, active: false, emails: [{ value: 'bo@work.example', type: 'work' }], title: 'Chief' },
  { id: '3', userName: 'Cy', externalId: 'ExT-9', active: true },
];
const pick = (f: string) => people.filter((p) => matches(parseFilter(f), p)).map((p) => p.id).join(',');

test('filters: comparison operators, case-insensitive attribute names and strings, case-exact ids', () => {
  assert.equal(pick('userName eq "ana"'), '1');
  assert.equal(pick('USERNAME EQ "BO"'), '2');
  assert.equal(pick('userName sw "A"'), '1');
  assert.equal(pick('userName ew "y"'), '3');
  assert.equal(pick('userName co "n"'), '1');
  assert.equal(pick('userName gt "b"'), '2,3');
  assert.equal(pick('userName le "bo"'), '1,2');
  assert.equal(pick('active eq true'), '1,3');
  assert.equal(pick('name.givenName eq "Bo"'), '2');
  assert.equal(pick('externalId eq "ExT-9"'), '3');
  assert.equal(pick('externalId eq "ext-9"'), '', 'externalId is case-exact');
  assert.equal(pick('id eq "2"'), '2');
  assert.equal(pick('meta.lastModified gt "2026-01-01T00:00:00Z"'), '1');
});

test('filters: presence, not, and/or precedence, parentheses, and ne over missing attributes', () => {
  assert.equal(pick('title pr'), '2');
  assert.equal(pick('not (title pr)'), '1,3');
  assert.equal(pick('active eq true and name.familyName pr'), '1');
  assert.equal(pick('title pr or externalId pr'), '2,3');
  assert.equal(pick('title pr or active eq true and userName eq "cy"'), '2,3', 'and binds tighter than or');
  assert.equal(pick('(title pr or active eq true) and userName eq "cy"'), '3');
  assert.equal(pick('title ne "Chief"'), '1,3');
  assert.equal(pick('title eq null'), '1,3');
  assert.equal(pick('emails pr'), '1,2');
});

test('value filters match within one element of a multi-valued attribute, not across elements', () => {
  assert.equal(pick('emails[type eq "work" and value co "ana"]'), '1');
  assert.equal(pick('emails[type eq "home" and value co "bo"]'), '', 'a home address and a bo address are different elements');
  assert.equal(pick('emails.value co "home"'), '1', 'the dotted form matches any element');
  assert.equal(pick('emails[primary eq true]'), '1');
  assert.equal(pick('emails[type eq "work"] and active eq false'), '2');
  assert.equal(pick('not (emails[type eq "home"])'), '2,3');
});

test('malformed filters are refused with invalidFilter', () => {
  for (const f of ['', 'userName', 'userName eq', 'userName foo "x"', 'userName eq "x', '(userName eq "x"', 'userName eq "x")', 'a eq 1 and', 'not userName eq "x"', 'userName co 5', 'emails[type eq "work"', 'a[b[c eq 1] eq 2]', 'userName eq "x" userName eq "y"', '@bad eq 1', `a eq "${'x'.repeat(2100)}"`, `${'('.repeat(30)}a pr${')'.repeat(30)}`]) {
    assert.throws(() => parseFilter(f), (e: Error) => e instanceof ScimError && e.status === 400 && e.scimType === 'invalidFilter', f.slice(0, 40));
  }
  assert.deepEqual(parseFilter('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department eq "R&D"'), { t: 'cmp', path: ['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', 'department'], op: 'eq', value: 'R&D' });
});

test('creating a user: 201 with id, meta, location, ETag; passwords go to the callback and are never returned or stored', () => {
  const { call, passwords, changes } = setup();
  const r = call('POST', '/Users', USER('ana@example.org', { password: 'hunter2', name: { givenName: 'Ana' }, emails: [{ value: 'ana@example.org', primary: true }], active: 'True' }));
  assert.equal(r.status, 201);
  const u = body(r);
  assert.deepEqual([u.id, u.active, u.password], ['id1', true, undefined]);
  assert.equal(r.headers.location, 'https://app.example.org/scim/v2/Users/id1');
  assert.match(r.headers.etag!, /^W\/"[0-9a-f]{20}"$/);
  assert.deepEqual(u.meta, { resourceType: 'User', created: '2026-11-01T00:00:00.000Z', lastModified: '2026-11-01T00:00:00.000Z', location: 'https://app.example.org/scim/v2/Users/id1', version: r.headers.etag });
  assert.deepEqual(passwords, [['id1', 'hunter2']]);
  assert.equal(JSON.stringify(call('GET', '/Users/id1').body).includes('hunter2'), false);
  assert.deepEqual(changes, ['create:User:id1']);
  assert.equal(r.headers['content-type'], 'application/scim+json');
});

test('create refuses duplicates (409 uniqueness, any case), unknown and badly typed attributes, a missing userName, two primaries', () => {
  const { call } = setup();
  call('POST', '/Users', USER('Ana@Example.org', { externalId: 'x1' }));
  const dup = call('POST', '/Users', USER('ana@example.org'));
  assert.deepEqual([dup.status, err(dup).scimType, err(dup).status], [409, 'uniqueness', '409']);
  assert.equal(call('POST', '/Users', USER('other', { externalId: 'x1' })).status, 409);
  const cases: [unknown, string][] = [
    [USER('a', { nonsense: 1 }), 'invalidValue'], [USER('a', { active: 'maybe' }), 'invalidValue'], [{ schemas: [] }, 'invalidValue'], [USER('  '), 'invalidValue'],
    [USER('a', { emails: 'x' }), 'invalidValue'], [USER('a', { emails: [{ value: 'a', bogus: 1 }] }), 'invalidValue'],
    [USER('a', { emails: [{ value: 'a', primary: true }, { value: 'b', primary: true }] }), 'invalidValue'], [[1], 'invalidSyntax'],
  ];
  for (const [b, type] of cases) assert.equal(err(call('POST', '/Users', b)).scimType, type, JSON.stringify(b).slice(0, 60));
  const ro = body(call('POST', '/Users', USER('ro', { id: 'chosen', meta: { version: 'x' }, groups: [{ value: 'g' }] })));
  assert.equal(ro.id, 'id2', 'read-only attributes in the body are ignored');
});

test('get, list, and 404 with the SCIM error body', () => {
  const { call } = setup();
  for (const n of ['ana', 'bo', 'cy']) call('POST', '/Users', USER(n));
  assert.equal(body(call('GET', '/Users/id2')).userName, 'bo');
  const miss = call('GET', '/Users/nope');
  assert.deepEqual([miss.status, body(miss).schemas, err(miss).status], [404, ['urn:ietf:params:scim:api:messages:2.0:Error'], '404']);
  const l = body(call('GET', '/Users')) as { totalResults: number; startIndex: number; itemsPerPage: number; Resources: Resource[] };
  assert.deepEqual([l.totalResults, l.startIndex, l.itemsPerPage, l.Resources.length], [3, 1, 3, 3]);
  assert.equal(call('GET', '/Nothing').status, 404);
  assert.equal(call('GET', '/Users/a/b/c').status, 404);
  assert.equal(call('DELETE', '/Users').status, 405);
});

test('list: filter, sort, paging, count=0, attributes and excludedAttributes, and bad parameters', () => {
  const { call } = setup();
  for (const [n, a] of [['ana', true], ['bo', false], ['cy', true], ['di', true]] as const) call('POST', '/Users', USER(n, { active: a, title: n.toUpperCase() }));
  const q = (query: Record<string, string>) => body(call('GET', '/Users', undefined, { query })) as { totalResults: number; itemsPerPage: number; startIndex: number; Resources: Resource[] };
  assert.deepEqual(q({ filter: 'active eq true' }).Resources.map((r) => r.userName), ['ana', 'cy', 'di']);
  assert.deepEqual(q({ sortBy: 'userName', sortOrder: 'descending' }).Resources.map((r) => r.userName), ['di', 'cy', 'bo', 'ana']);
  const page = q({ sortBy: 'userName', startIndex: '2', count: '2' });
  assert.deepEqual([page.totalResults, page.startIndex, page.itemsPerPage, page.Resources.map((r) => r.userName)], [4, 2, 2, ['bo', 'cy']]);
  assert.deepEqual([q({ count: '0' }).totalResults, q({ count: '0' }).Resources.length], [4, 0]);
  assert.deepEqual(q({ startIndex: '0', count: '1' }).startIndex, 1, 'startIndex below 1 is 1');
  assert.deepEqual(q({ startIndex: '9' }).Resources, []);
  assert.deepEqual(Object.keys(q({ attributes: 'userName', count: '1' }).Resources[0]!).sort(), ['id', 'schemas', 'userName']);
  assert.equal('title' in q({ excludedAttributes: 'title,meta', count: '1' }).Resources[0]!, false);
  for (const bad of [{ filter: 'x eq' }, { count: '-1' }, { count: 'many' }, { startIndex: '1.5' }, { sortOrder: 'sideways', sortBy: 'userName' }]) assert.equal(call('GET', '/Users', undefined, { query: bad }).status, 400, JSON.stringify(bad));
});

test('PUT replaces everything but keeps id and created; DELETE removes and returns 204', () => {
  const { call, t } = setup();
  const c = call('POST', '/Users', USER('ana', { title: 'Old', active: true }));
  t.v += 60_000;
  const put = call('PUT', '/Users/id1', USER('ana', { displayName: 'Ana R' }));
  const u = body(put);
  assert.deepEqual([put.status, u.id, u.title, u.displayName, (u.meta as { created: string }).created], [200, 'id1', undefined, 'Ana R', (body(c).meta as { created: string }).created]);
  assert.notEqual(put.headers.etag, c.headers.etag);
  assert.equal(call('PUT', '/Users/ghost', USER('x')).status, 404);
  assert.equal(call('PUT', '/Users/id1', USER('bo')).status, 200);
  call('POST', '/Users', USER('cy'));
  assert.equal(call('PUT', '/Users/id2', USER('bo')).status, 409, 'cannot take another user\'s name');
  assert.equal(call('DELETE', '/Users/id1').status, 204);
  assert.equal(call('GET', '/Users/id1').status, 404);
  assert.equal(call('DELETE', '/Users/id1').status, 404);
});

test('ETags: If-Match guards writes with 412, If-None-Match gives 304, and the version tracks content', () => {
  const { call } = setup();
  const c = call('POST', '/Users', USER('ana'));
  const v1 = c.headers.etag!;
  assert.equal(call('GET', '/Users/id1', undefined, { headers: { 'If-None-Match': v1 } }).status, 304);
  const p = call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'title', value: 'Boss' }), { headers: { 'if-match': v1 } });
  assert.equal(p.status, 200);
  const v2 = p.headers.etag!;
  assert.notEqual(v1, v2);
  const stale = call('PUT', '/Users/id1', USER('ana'), { headers: { 'If-Match': v1 } });
  assert.deepEqual([stale.status, err(stale).scimType], [412, 'invalidVers']);
  assert.equal(call('DELETE', '/Users/id1', undefined, { headers: { 'If-Match': v1 } }).status, 412);
  assert.equal(call('GET', '/Users/id1', undefined, { headers: { 'if-none-match': v1 } }).status, 200);
  const same = call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'title', value: 'Boss' }));
  assert.equal(same.headers.etag, v2, 'same content, same version');
  assert.equal(call('DELETE', '/Users/id1', undefined, { headers: { 'If-Match': '*' } }).status, 204);
});

const mkUser = (extra: object = {}): Resource => ({ schemas: ['u'], id: 'u1', userName: 'ana', emails: [{ value: 'a@work.example', type: 'work', primary: true }, { value: 'a@home.example', type: 'home' }], meta: { created: 'c', version: 'v' }, ...extra }) as Resource;

test('PatchOp replace and add: simple, complex, sub-attribute paths and no-path objects; operation names in any case', () => {
  const r = applyPatch('User', mkUser(), patch(
    { op: 'Replace', path: 'displayName', value: 'Ana R' },
    { op: 'add', path: 'name.givenName', value: 'Ana' },
    { op: 'ADD', path: 'name', value: { familyName: 'Ruiz' } },
    { op: 'replace', value: { title: 'Dr', active: 'False' } },
    { op: 'add', path: `${SCHEMA_ENTERPRISE}:department`, value: 'R&D' },
    { op: 'add', value: { [SCHEMA_ENTERPRISE]: { costCenter: '42' } } },
  ));
  assert.deepEqual([r.displayName, r.name, r.title, r.active], ['Ana R', { givenName: 'Ana', familyName: 'Ruiz' }, 'Dr', false]);
  assert.deepEqual(r[SCHEMA_ENTERPRISE], { department: 'R&D', costCenter: '42' });
});

test('PatchOp on multi-valued attributes: append without duplicating, replace the list, filter to change one element, one primary', () => {
  const add = applyPatch('User', mkUser(), patch(
    { op: 'add', path: 'emails', value: [{ value: 'a@home.example', type: 'home', display: 'Home' }, { value: 'a@new.example', type: 'other', primary: true }] },
  ));
  assert.deepEqual((add.emails as { value: string; primary?: boolean; display?: string }[]).map((e) => [e.value, e.primary ?? false, e.display]), [['a@work.example', false, undefined], ['a@home.example', false, 'Home'], ['a@new.example', true, undefined]]);
  const one = applyPatch('User', mkUser(), patch(
    { op: 'replace', path: 'emails[type eq "work"].value', value: 'new@work.example' },
    { op: 'replace', path: 'emails[type eq "home"].primary', value: true },
  ));
  assert.deepEqual((one.emails as { value: string; primary: boolean }[]).map((e) => [e.value, e.primary]), [['new@work.example', false], ['a@home.example', true]]);
  const swapped = applyPatch('User', mkUser(), patch({ op: 'replace', path: 'emails[type eq "home"]', value: { value: 'z@home.example', type: 'home' } }));
  assert.deepEqual((swapped.emails as { value: string }[]).map((e) => e.value), ['a@work.example', 'z@home.example']);
  const all = applyPatch('User', mkUser(), patch({ op: 'replace', path: 'emails', value: [{ value: 'only@example.org' }] }));
  assert.deepEqual(all.emails, [{ value: 'only@example.org' }]);
});

test('PatchOp remove: attributes, sub-attributes, filtered elements, and the last element removing the attribute', () => {
  const r = applyPatch('User', mkUser({ title: 'T', name: { givenName: 'A', familyName: 'B' } }), patch(
    { op: 'remove', path: 'title' },
    { op: 'remove', path: 'name.familyName' },
    { op: 'remove', path: 'emails[type eq "home"]' },
  ));
  assert.deepEqual([r.title, r.name, (r.emails as unknown[]).length], [undefined, { givenName: 'A' }, 1]);
  const none = applyPatch('User', r, patch({ op: 'remove', path: 'emails[type eq "work"]' }));
  assert.equal('emails' in none, false);
  assert.doesNotThrow(() => applyPatch('User', mkUser(), patch({ op: 'remove', path: 'nickName' })), 'removing what is not there succeeds');
  const sub = applyPatch('User', mkUser(), patch({ op: 'remove', path: 'emails[type eq "work"].primary' }));
  assert.equal((sub.emails as { primary?: boolean }[])[0]!.primary, undefined);
});

test('PatchOp errors: read-only, required, unknown paths, no target, bad values; and nothing applies when one operation fails', () => {
  const orig = mkUser();
  const fails = (ops: object[], status: number, type: string) => assert.throws(() => applyPatch('User', orig, patch(...ops)), (e: Error) => e instanceof ScimError && e.status === status && e.scimType === type, JSON.stringify(ops).slice(0, 70));
  fails([{ op: 'replace', path: 'id', value: 'x' }], 400, 'mutability');
  fails([{ op: 'replace', path: 'meta.version', value: 'x' }], 400, 'mutability');
  fails([{ op: 'add', path: 'groups', value: [{ value: 'g' }] }], 400, 'mutability');
  fails([{ op: 'remove', path: 'userName' }], 400, 'mutability');
  fails([{ op: 'remove' }], 400, 'noTarget');
  fails([{ op: 'replace', path: 'nonsense', value: 1 }], 400, 'invalidPath');
  fails([{ op: 'replace', path: 'name.nonsense', value: 1 }], 400, 'invalidPath');
  fails([{ op: 'replace', path: 'emails[type eq "work"', value: 1 }], 400, 'invalidPath');
  fails([{ op: 'replace', path: 'emails[type eq "work"]x', value: 1 }], 400, 'invalidPath');
  fails([{ op: 'replace', path: 'emails[type eq "fax"].value', value: 'x' }], 400, 'noTarget');
  fails([{ op: 'replace', path: 'active', value: 'perhaps' }], 400, 'invalidValue');
  fails([{ op: 'add', path: 'title' }], 400, 'invalidValue');
  fails([{ op: 'add', value: 'not an object' }], 400, 'invalidValue');
  fails([{ op: 'move', path: 'title', value: 1 }], 400, 'invalidSyntax');
  fails([{ op: 'replace', path: 'title', value: 'ok' }, { op: 'replace', path: 'active', value: 'bad' }], 400, 'invalidValue');
  fails([{ op: 'add', path: 'urn:other:schema:x', value: 1 }], 400, 'invalidPath');
  assert.throws(() => applyPatch('User', orig, { schemas: ['wrong'], Operations: [] }), /schema/);
  assert.throws(() => applyPatch('User', orig, { schemas: [SCHEMA_PATCH], Operations: [] }), /non-empty/);
  assert.equal(orig.title, undefined, 'the original is never changed');
});

test('PATCH over HTTP is atomic: a failing operation leaves the stored user as it was', () => {
  const { call } = setup();
  call('POST', '/Users', USER('ana', { title: 'Before' }));
  const bad = call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'title', value: 'After' }, { op: 'replace', path: 'id', value: 'z' }));
  assert.equal(bad.status, 400);
  assert.equal(body(call('GET', '/Users/id1')).title, 'Before');
  const rename = call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'userName', value: 'ANA2' }));
  assert.equal(body(rename).userName, 'ANA2');
  call('POST', '/Users', USER('bo'));
  assert.equal(call('PATCH', '/Users/id2', patch({ op: 'replace', path: 'userName', value: 'ana2' })).status, 409);
});

test('groups: members must exist, user.groups is derived, patching members, and deleting a user removes them from groups', () => {
  const { call } = setup();
  call('POST', '/Users', USER('ana'));
  call('POST', '/Users', USER('bo'));
  const g = call('POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'Admins', members: [{ value: 'id1' }] });
  assert.equal(g.status, 201);
  assert.equal(call('POST', '/Groups', { displayName: 'Bad', members: [{ value: 'ghost' }] }).status, 400);
  assert.equal(call('POST', '/Groups', { displayName: 'Dup', members: [{ value: 'id1' }, { value: 'id1' }] }).status, 400);
  assert.equal(call('POST', '/Groups', { displayName: 'admins' }).status, 409);
  assert.deepEqual(body(call('GET', '/Users/id1')).groups, [{ value: 'id3', $ref: 'https://app.example.org/scim/v2/Groups/id3', display: 'Admins', type: 'direct' }]);
  const add = call('PATCH', '/Groups/id3', patch({ op: 'add', path: 'members', value: [{ value: 'id2' }, { value: 'id1' }] }));
  assert.deepEqual((body(add).members as { value: string }[]).map((m) => m.value), ['id1', 'id2']);
  assert.equal(call('PATCH', '/Groups/id3', patch({ op: 'add', path: 'members', value: [{ value: 'ghost' }] })).status, 400);
  const rm = call('PATCH', '/Groups/id3', patch({ op: 'remove', path: 'members[value eq "id1"]' }));
  assert.deepEqual((body(rm).members as { value: string }[]).map((m) => m.value), ['id2']);
  assert.equal(call('PATCH', '/Users/id2', patch({ op: 'add', path: 'groups', value: [{ value: 'x' }] })).status, 400, 'groups on a user are read-only');
  call('DELETE', '/Users/id2');
  assert.equal('members' in body(call('GET', '/Groups/id3')), false);
  assert.equal(body(call('GET', '/Users', undefined, { query: { filter: 'groups.display eq "Admins"' } })).totalResults, 0);
});

test('bulk: ordered operations, bulkId references in data and paths, failOnErrors, and limits', () => {
  const { call } = setup();
  const r = call('POST', '/Bulk', {
    schemas: [SCHEMA_BULK_REQUEST],
    Operations: [
      { method: 'POST', path: '/Users', bulkId: 'u', data: USER('ana') },
      { method: 'POST', path: '/Groups', bulkId: 'g', data: { displayName: 'Team', members: [{ value: 'bulkId:u' }] } },
      { method: 'PATCH', path: '/Users/bulkId:u', data: patch({ op: 'replace', path: 'title', value: 'T' }) },
      { method: 'POST', path: '/Users', bulkId: 'dup', data: USER('ANA') },
      { method: 'DELETE', path: '/Groups/bulkId:g' },
      { method: 'POST', path: '/Users', bulkId: 'late', data: USER('cy') },
    ],
  });
  const ops = (body(r).Operations as { method: string; status: string; bulkId?: string; location?: string; response?: { scimType: string } }[]);
  assert.deepEqual(ops.map((o) => o.status), ['201', '201', '200', '409', '204', '201']);
  assert.equal(ops[0]!.location, 'https://app.example.org/scim/v2/Users/id1');
  assert.equal(ops[3]!.response!.scimType, 'uniqueness');
  assert.equal(body(call('GET', '/Users/id1')).title, 'T');
  const stop = call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], failOnErrors: 1, Operations: [{ method: 'DELETE', path: '/Users/ghost' }, { method: 'POST', path: '/Users', bulkId: 'x', data: USER('after') }] });
  assert.deepEqual((body(stop).Operations as { status: string }[]).map((o) => o.status), ['404'], 'stops after the first error');
  const unknownRef = call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: [{ method: 'PATCH', path: '/Users/bulkId:nope', data: patch({ op: 'remove', path: 'title' }) }] });
  assert.equal((body(unknownRef).Operations as { status: string }[])[0]!.status, '400');
  const noId = call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: [{ method: 'POST', path: '/Users', data: USER('q') }] });
  assert.equal((body(noId).Operations as { status: string }[])[0]!.status, '400');
  const small = new ScimServer({ baseUrl: 'https://x.example/scim', newId: () => 'i', maxBulkOperations: 2 });
  assert.equal(small.handle({ method: 'POST', path: '/Bulk', body: { schemas: [SCHEMA_BULK_REQUEST], Operations: [{}, {}, {}] } }).status, 413);
  assert.equal(call('POST', '/Bulk', { schemas: ['wrong'] }).status, 400);
});

test('discovery documents say what is supported', () => {
  const { call } = setup();
  const spc = body(call('GET', '/ServiceProviderConfig'));
  assert.deepEqual([(spc.patch as { supported: boolean }).supported, (spc.bulk as { maxOperations: number }).maxOperations, (spc.filter as { maxResults: number }).maxResults, (spc.etag as { supported: boolean }).supported, (spc.changePassword as { supported: boolean }).supported], [true, 100, 200, true, false]);
  const rt = body(call('GET', '/ResourceTypes')) as { Resources: { id: string; endpoint: string }[] };
  assert.deepEqual(rt.Resources.map((r) => [r.id, r.endpoint]), [['User', '/Users'], ['Group', '/Groups']]);
  assert.equal((body(call('GET', '/Schemas')) as { totalResults: number }).totalResults, 3);
});

test('hostile input: prototype keys, huge lists, deep filters and odd paths never corrupt or crash the server', () => {
  const { call } = setup();
  const proto = call('POST', '/Users', JSON.parse('{"userName":"p","__proto__":{"admin":true}}'));
  assert.equal(proto.status, 400);
  assert.equal(({} as Record<string, unknown>).admin, undefined);
  assert.equal(call('POST', '/Users', USER('big', { emails: Array.from({ length: 1001 }, (_, i) => ({ value: `e${i}` })) })).status, 400);
  assert.equal(call('GET', '/Users', undefined, { query: { filter: 'a pr and '.repeat(300) + 'b pr' } }).status, 400);
  assert.equal(call('GET', '/Users/%E0%A4%A').status, 400);
  assert.equal(call('PATCH', '/Users/id1', 'text').status, 404);
  call('POST', '/Users', USER('ok'));
  assert.equal(call('PATCH', '/Users/id1', patch({ op: 'add', path: '__proto__.x', value: 1 })).status, 400);
  assert.equal(call('PATCH', '/Users/id1', patch({ op: 'add', value: JSON.parse('{"__proto__": {"admin": true}}') })).status >= 400, true);
  assert.equal(call('PATCH', '/Users/id1', patch({ op: 'add', path: 'name.givenName', value: 'x'.repeat(20_000) })).status, 400);
  assert.equal(body(call('GET', '/Users/id1')).userName, 'ok');
});

// ---------------------------------------------------------------- hardening: defects found by the surviving mutants

test('a second resource cannot take an externalId already in use, by PUT or PATCH as well as POST', () => {
  const { call } = setup();
  call('POST', '/Users', USER('ana', { externalId: 'E1' }));
  call('POST', '/Users', USER('bo', { externalId: 'E2' }));
  const put = call('PUT', '/Users/id2', USER('bo', { externalId: 'E1' }));
  assert.deepEqual([put.status, err(put).scimType, err(put).detail], [409, 'uniqueness', 'externalId "E1" is already in use']);
  const pat = call('PATCH', '/Users/id2', patch({ op: 'replace', path: 'externalId', value: 'E1' }));
  assert.deepEqual([pat.status, err(pat).scimType], [409, 'uniqueness']);
  assert.equal(body(call('GET', '/Users/id2')).externalId, 'E2', 'a refused change leaves the user as it was');
  assert.equal(call('PUT', '/Users/id2', USER('bo', { externalId: 'E2' })).status, 200, 'keeping your own externalId is fine');
  assert.equal(call('PUT', '/Users/id2', USER('bo', { externalId: 'e1' })).status, 200, 'externalId is case-exact');
  const g1 = call('POST', '/Groups', { displayName: 'G1', externalId: 'X' });
  assert.equal(g1.status, 201);
  assert.equal(call('POST', '/Groups', { displayName: 'G2', externalId: 'X' }).status, 409);
  assert.equal(call('POST', '/Users', USER('cy', { externalId: 'X' })).status, 201, 'users and groups do not share externalIds');
});

test('the same attribute given twice under different spellings is refused, never resolved by order', () => {
  const { call } = setup();
  const r = call('POST', '/Users', { userName: 'first', USERNAME: 'second' });
  assert.deepEqual([r.status, err(r).scimType, err(r).detail], [400, 'invalidValue', 'userName is given twice']);
  assert.equal(call('GET', '/Users').body && (body(call('GET', '/Users')).totalResults), 0);
  call('POST', '/Users', USER('ok'));
  assert.equal(call('PUT', '/Users/id1', { userName: 'ok', title: 'a', Title: 'b' }).status, 400);
});

test('bulk: a malformed operation is an error entry, a bulk inside a bulk is refused, and neither crashes the handler', () => {
  const { call } = setup();
  const r = call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: [null, 'text', 7, [], { method: 'POST', path: '/Users', bulkId: 'u', data: USER('ana') }] });
  assert.equal(r.status, 200);
  const ops = body(r).Operations as { status: string; method: string; response?: { detail: string; scimType: string } }[];
  assert.deepEqual(ops.map((o) => o.status), ['400', '400', '400', '400', '201']);
  assert.deepEqual([ops[0]!.method, ops[0]!.response!.scimType, ops[0]!.response!.detail], ['', 'invalidSyntax', 'a bulk operation must be an object']);
  const nested = call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: [
    { method: 'POST', path: '/Bulk', bulkId: 'n', data: { schemas: [SCHEMA_BULK_REQUEST], Operations: [{ method: 'POST', path: '/Users', bulkId: 'x', data: USER('inner') }] } },
    { method: 'POST', path: 'Bulk', bulkId: 'n2', data: { schemas: [SCHEMA_BULK_REQUEST], Operations: [] } },
    { method: 'POST', path: '//Bulk/', bulkId: 'n3', data: { schemas: [SCHEMA_BULK_REQUEST], Operations: [] } },
  ] });
  const inner = body(nested).Operations as { status: string; response?: { scimType: string; detail: string } }[];
  assert.deepEqual(inner.map((o) => o.status), ['400', '400', '400']);
  assert.deepEqual([inner[0]!.response!.scimType, inner[0]!.response!.detail], ['invalidPath', 'a bulk request cannot contain a bulk request']);
  assert.equal(body(call('GET', '/Users')).totalResults, 1, 'nothing was created inside the refused bulk');
});

test('two servers share nothing: ids, users and groups of one are invisible to the other', () => {
  const a = setup();
  const b = setup();
  a.call('POST', '/Users', USER('ana'));
  assert.equal(b.call('GET', '/Users/id1').status, 404);
  assert.equal(body(b.call('GET', '/Users')).totalResults, 0);
  assert.equal(b.call('POST', '/Users', USER('ana')).status, 201, 'the same userName is free in another tenant');
  assert.equal(b.call('POST', '/Groups', { displayName: 'g', members: [{ value: 'id1' }] }).status, 201, 'id1 is b\'s own user');
  assert.equal(a.call('DELETE', '/Users/id1').status, 204);
  assert.equal(b.call('GET', '/Users/id1').status, 200);
});

test('ne null is the exact complement of eq null, also for a missing attribute', () => {
  const none = parseFilter('title eq null');
  const some = parseFilter('title ne null');
  for (const r of [{ title: 'x' }, {}, { title: null }, { title: '' }]) assert.equal(matches(some, r), !matches(none, r), JSON.stringify(r));
  assert.equal(matches(some, {}), false);
  assert.equal(matches(some, { title: 'x' }), true);
  assert.equal(matches(parseFilter('title ne "x"'), {}), true, 'a missing attribute is not equal to a value');
});

// ---------------------------------------------------------------- hardening: filters

const reason = (f: string): string => {
  try {
    parseFilter(f);
  } catch (e) {
    assert.ok(e instanceof ScimError);
    assert.deepEqual([e.status, e.scimType], [400, 'invalidFilter']);
    return e.message;
  }
  return 'NO ERROR';
};
const hit = (f: string, node: unknown) => matches(parseFilter(f), node);

test('filter errors say what is wrong, exactly', () => {
  const table: [string, string][] = [
    ['userName eq "x', 'an unterminated string in the filter'],
    ['userName eq "x\\', 'an unterminated string in the filter'],
    ['userName eq "\\q"', 'a bad escape in a filter string'],
    ['userName eq @', 'cannot read "@" in the filter'],
    ['userName eq -', 'cannot read "-"'],
    ['a eq 1 and', 'the filter ends too soon'],
    ['', 'the filter ends too soon'],
    ['(a pr', 'a missing )'],
    ['not (a pr', 'a missing )'],
    ['a pr)', 'unexpected ")"'],
    ['not a pr', '"not" must be followed by ('],
    ['not', '"not" must be followed by ('],
    ['a[b pr', 'a missing ]'],
    ['a[b[c pr]]', 'value filters cannot be nested'],
    ['5 eq 1', 'expected an attribute, found "5"'],
    ['"x" eq 1', 'expected an attribute, found "x"'],
    ['a', '"a" needs an operator'],
    ['a (', '"a" needs an operator'],
    ['a foo 1', '"foo" is not an operator'],
    ['a eq', '"a eq" needs a value'],
    ['a eq (', '"(" is not a value'],
    ['a eq TRUE', '"TRUE" is not a value'],
    ['a eq abc', '"abc" is not a value'],
    ['a co 5', 'co needs a string'],
    ['a sw true', 'sw needs a string'],
    ['a ew null', 'ew needs a string'],
    ['a pr b', 'unexpected "b"'],
    ['a eq 1e', 'unexpected "e"'],
  ];
  for (const [f, why] of table) assert.equal(reason(f), why, f);
  assert.match(reason('x'.repeat(2001)), /^a filter may be at most 2000 characters$/);
  assert.equal(reason('a eq @@@@@@@@@@@@@@@'), 'cannot read "@@@@@@@@@@" in the filter', 'the message quotes at most ten characters');
  assert.equal(reason('a eq -@@@@@@@@@@@@@@@@@'), 'cannot read "-@@@@@@@@@"', 'and so for a lone sign');
});

test('filter limits: 2000 characters and 20 levels of nesting are allowed, one more is not', () => {
  assert.doesNotThrow(() => parseFilter('a pr'.padEnd(2000)));
  assert.equal(reason('a pr'.padEnd(2001)), 'a filter may be at most 2000 characters');
  const nest = (n: number, open: string, close: string) => open.repeat(n) + 'a pr' + close.repeat(n);
  assert.doesNotThrow(() => parseFilter(nest(20, '(', ')')));
  assert.equal(reason(nest(21, '(', ')')), 'the filter is nested too deeply');
  assert.doesNotThrow(() => parseFilter(nest(20, 'not (', ')')));
  assert.equal(reason(nest(21, 'not (', ')')), 'the filter is nested too deeply', 'not( is a level too');
  assert.doesNotThrow(() => parseFilter(nest(19, '(', ')').replace('a pr', 'b[a pr]')), 'a value filter is a level of its own');
  assert.equal(reason(nest(20, '(', ')').replace('a pr', 'b[a pr]')), 'the filter is nested too deeply');
});

test('filter syntax: tokens, values, operator case, precedence, and the parsed tree', () => {
  const cmp = (path: string[], op: string, value: unknown) => ({ t: 'cmp', path, op, value });
  assert.deepEqual(parseFilter('a eq -5'), cmp(['a'], 'eq', -5));
  assert.deepEqual(parseFilter('a gt 1.5'), cmp(['a'], 'gt', 1.5));
  assert.deepEqual(parseFilter('a lt 2e3'), cmp(['a'], 'lt', 2000));
  assert.deepEqual(parseFilter('a le -2.5E-2'), cmp(['a'], 'le', -0.025));
  assert.deepEqual(parseFilter('a ge 1E+2'), cmp(['a'], 'ge', 100));
  assert.deepEqual(parseFilter('a eq 12'), cmp(['a'], 'eq', 12));
  assert.deepEqual(parseFilter('a eq 1.5'), cmp(['a'], 'eq', 1.5));
  assert.deepEqual(parseFilter('a ne true'), cmp(['a'], 'ne', true));
  assert.deepEqual(parseFilter('a eq false'), cmp(['a'], 'eq', false));
  assert.deepEqual(parseFilter('a eq null'), cmp(['a'], 'eq', null));
  assert.deepEqual(parseFilter('a eq "q\\"uo\\\\te\\n\\u0041"'), cmp(['a'], 'eq', 'q"uo\\te\nA'));
  assert.deepEqual(parseFilter('a eq "x\\\\"'), cmp(['a'], 'eq', 'x\\'), 'a string may end in an escaped backslash');
  assert.deepEqual(parseFilter('a co "(and) [x]"'), cmp(['a'], 'co', '(and) [x]'), 'brackets inside strings are text');
  assert.deepEqual(parseFilter('$ref eq "x"'), cmp(['$ref'], 'eq', 'x'));
  assert.deepEqual(parseFilter('a_b-c.d:e eq 1'), cmp(['a_b-c', 'd:e'], 'eq', 1));
  assert.deepEqual(parseFilter('  a   PR '), { t: 'pr', path: ['a'] });
  assert.deepEqual(parseFilter('a\tEq\n1'), cmp(['a'], 'eq', 1));
  for (const op of ['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le']) assert.deepEqual(parseFilter(`a ${op.toUpperCase()} "x"`), cmp(['a'], op, 'x'), op);
  assert.deepEqual(parseFilter('a pr or b pr and c pr'), { t: 'or', l: { t: 'pr', path: ['a'] }, r: { t: 'and', l: { t: 'pr', path: ['b'] }, r: { t: 'pr', path: ['c'] } } });
  assert.deepEqual(parseFilter('a pr AND b pr OR c pr'), { t: 'or', l: { t: 'and', l: { t: 'pr', path: ['a'] }, r: { t: 'pr', path: ['b'] } }, r: { t: 'pr', path: ['c'] } });
  assert.deepEqual(parseFilter('a pr and b pr and c pr'), { t: 'and', l: { t: 'and', l: { t: 'pr', path: ['a'] }, r: { t: 'pr', path: ['b'] } }, r: { t: 'pr', path: ['c'] } });
  assert.deepEqual(parseFilter('(a pr or b pr) and c pr'), { t: 'and', l: { t: 'or', l: { t: 'pr', path: ['a'] }, r: { t: 'pr', path: ['b'] } }, r: { t: 'pr', path: ['c'] } });
  assert.deepEqual(parseFilter('NOT (a pr)'), { t: 'not', f: { t: 'pr', path: ['a'] } });
  assert.deepEqual(parseFilter('not(a pr)'), { t: 'not', f: { t: 'pr', path: ['a'] } });
  assert.deepEqual(parseFilter('emails[type eq "work" or primary eq true]'), {
    t: 'val', path: ['emails'], f: { t: 'or', l: cmp(['type'], 'eq', 'work'), r: cmp(['primary'], 'eq', true) },
  });
  assert.deepEqual(parseFilter('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:manager.value pr'), { t: 'pr', path: ['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', 'manager', 'value'] });
  assert.deepEqual(parseFilter('name.givenName pr'), { t: 'pr', path: ['name', 'givenName'] });
  assert.deepEqual(parseFilter('urn:x:y:z pr'), { t: 'pr', path: ['urn:x:y', 'z'] }, 'the last colon ends the urn');
});

test('filter matching: numbers and strings, each operator at its boundary', () => {
  const n = { n: 5 };
  const table: [string, boolean][] = [
    ['n eq 5', true], ['n eq 6', false], ['n ne 5', false], ['n ne 6', true], ['n gt 4', true], ['n gt 5', false], ['n gt 6', false],
    ['n ge 4', true], ['n ge 5', true], ['n ge 6', false], ['n lt 6', true], ['n lt 5', false], ['n lt 4', false], ['n le 6', true], ['n le 5', true], ['n le 4', false],
    ['n eq "5"', false], ['n ne "5"', false], ['n co "5"', false], ['n eq true', false], ['n ne true', false], ['n eq null', false], ['n ne null', true],
  ];
  for (const [f, want] of table) assert.equal(hit(f, n), want, f);
  const s = { s: 'Abc' };
  const st: [string, boolean][] = [
    ['s eq "abc"', true], ['s eq "ABC"', true], ['s eq "abd"', false], ['s ne "abc"', false], ['s ne "abd"', true],
    ['s co "b"', true], ['s co "B"', true], ['s co "x"', false], ['s co ""', true], ['s sw "A"', true], ['s sw "ab"', true], ['s sw "bc"', false], ['s ew "C"', true], ['s ew "bc"', true], ['s ew "ab"', false],
    ['s gt "abb"', true], ['s gt "abc"', false], ['s gt "abd"', false], ['s ge "abc"', true], ['s ge "abd"', false], ['s ge "abb"', true],
    ['s lt "abd"', true], ['s lt "abc"', false], ['s lt "abb"', false], ['s le "abc"', true], ['s le "abd"', true], ['s le "abb"', false],
    ['s eq 5', false], ['s ne 5', false], ['s eq true', false], ['s eq null', false], ['s ne null', true], ['s gt 1', false],
  ];
  for (const [f, want] of st) assert.equal(hit(f, s), want, f);
  const b = { b: true, f: false };
  const bt: [string, boolean][] = [
    ['b eq true', true], ['b eq false', false], ['b ne true', false], ['b ne false', true], ['f eq false', true], ['f ne false', false], ['f ne true', true],
    ['b gt true', false], ['b ge true', false], ['b lt true', false], ['b le true', false], ['b eq "true"', false], ['b ne "true"', false], ['b eq 1', false],
  ];
  for (const [f, want] of bt) assert.equal(hit(f, b), want, f);
  assert.equal(hit('z eq null', { z: null }), true);
  assert.equal(hit('z ne null', { z: null }), false);
  assert.equal(hit('z gt null', { z: null }), false);
  assert.equal(hit('z co "x"', {}), false);
  assert.equal(hit('z gt 1', {}), false);
  assert.equal(hit('z eq 1', {}), false);
});

test('filter matching: case-exact id and externalId in every string operator, case-insensitive elsewhere, also at depth', () => {
  const r = { id: 'AbC', externalId: 'XyZ', userName: 'AbC', members: [{ value: 'AbC' }] };
  for (const [f, want] of [
    ['id eq "AbC"', true], ['id eq "abc"', false], ['id ne "abc"', true], ['id co "b"', true], ['id co "B"', false], ['id sw "Ab"', true], ['id sw "ab"', false], ['id ew "bC"', true], ['id ew "bc"', false],
    ['id gt "AbB"', true], ['id gt "abb"', false], ['id lt "abd"', true],
    ['externalId eq "XyZ"', true], ['externalId eq "xyz"', false], ['EXTERNALID eq "XyZ"', true], ['EXTERNALID eq "xyz"', false],
    ['userName eq "abc"', true], ['USERNAME EQ "abc"', true], ['members.value eq "abc"', true], ['members[value eq "abc"]', true],
  ] as [string, boolean][]) assert.equal(hit(f, r), want, f);
});

test('filter matching: presence is any non-empty value', () => {
  const r = { s: 'x', e: '', n: null, l: [], l1: [1], o: {}, o1: { a: 1 }, z: 0, f: false, nested: { e: '' }, arr: [{ a: '' }, { a: 'x' }], arr0: [{ a: '' }, { a: null }] };
  for (const [k, want] of [['s', true], ['e', false], ['n', false], ['l', false], ['l1', true], ['o', false], ['o1', true], ['z', true], ['f', true], ['missing', false], ['nested.e', false], ['arr.a', true], ['arr0.a', false], ['s.x', false], ['S', true]] as [string, boolean][]) assert.equal(hit(`${k} pr`, r), want, k);
  assert.equal(hit('constructor pr', r), false);
  assert.equal(hit('toString pr', r), false);
});

test('filter matching: multi-valued paths, value filters, ne over several values, and boolean logic', () => {
  const p1 = { emails: [{ type: 'work', value: 'a' }, { type: 'home', value: 'b' }], name: { givenName: 'Ana' } };
  const p2 = { emails: [{ type: 'work', value: 'c' }] };
  const p3 = {};
  const ids = (f: string) => [p1, p2, p3].map((p, i) => (matches(parseFilter(f), p) ? i + 1 : 0)).filter(Boolean).join(',');
  assert.equal(ids('emails.type eq "home"'), '1');
  assert.equal(ids('emails.type ne "work"'), '3', 'ne holds for a missing attribute, and fails when any value is equal');
  assert.equal(ids('emails.type ne "fax"'), '1,2,3');
  assert.equal(ids('emails[type eq "work"]'), '1,2');
  assert.equal(ids('emails[type eq "work" and value eq "b"]'), '');
  assert.equal(ids('emails[type eq "home" and value eq "b"]'), '1');
  assert.equal(ids('emails[type eq "home" or value eq "c"]'), '1,2');
  assert.equal(ids('emails[type ne "home"]'), '1,2', 'one element is enough');
  assert.equal(ids('name[givenName eq "ana"]'), '1', 'a value filter also works on a single complex value');
  assert.equal(ids('not (emails[type eq "home"])'), '2,3');
  assert.equal(ids('not (emails pr) or name pr'), '1,3');
  assert.equal(ids('emails pr and not (name pr)'), '2');
  assert.equal(ids('emails.value eq "a" or emails.value eq "c"'), '1,2');
  assert.equal(ids('emails.value eq "a" and emails.type eq "home"'), '1', 'dotted paths are independent of each other');
  assert.equal(ids('emails.value eq "c" and emails.type eq "home"'), '');
  assert.equal(ids('emails.value eq "zz" or emails.value eq "zz"'), '');
  assert.equal(ids('name.givenName eq "ANA"'), '1');
  const manager = { 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { manager: { value: 'u9' }, department: 'R&D' } };
  assert.equal(hit('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:manager.value eq "u9"', manager), true);
  assert.equal(hit('urn:IETF:params:scim:schemas:extension:enterprise:2.0:USER:DEPARTMENT eq "r&d"', manager), true, 'urns match ignoring case');
  assert.equal(hit('urn:ietf:params:scim:schemas:extension:other:2.0:User:department eq "r&d"', manager), false, 'a different urn is a different attribute');
  assert.equal(hit('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department eq "r&d"', manager), true);
});

// ---------------------------------------------------------------- hardening: resource cleaning

const refused = (r: ScimResponse) => [r.status, err(r).scimType, err(r).detail] as const;

test('POST refuses bad bodies, each with its own reason', () => {
  const { call } = setup();
  const table: [unknown, string, string, number?][] = [
    [[1], 'invalidSyntax', 'the body must be a JSON object'],
    ['text', 'invalidSyntax', 'the body must be a JSON object'],
    [null, 'invalidSyntax', 'the body must be a JSON object'],
    [USER('a', { nope: 1 }), 'invalidValue', 'nope is not an attribute of User'],
    [{ schemas: [] }, 'invalidValue', 'userName is required'],
    [USER(' \t'), 'invalidValue', 'userName is required'],
    [USER(5 as unknown as string), 'invalidValue', 'userName must be text'],
    [USER('a'.repeat(10_001)), 'invalidValue', 'userName is too long'],
    [USER('a', { active: 'maybe' }), 'invalidValue', 'active must be true or false'],
    [USER('a', { active: 'true ' }), 'invalidValue', 'active must be true or false'],
    [USER('a', { active: 1 }), 'invalidValue', 'active must be true or false'],
    [USER('a', { emails: 'x' }), 'invalidValue', 'emails must be a list'],
    [USER('a', { emails: [1] }), 'invalidValue', 'emails[0] must be an object'],
    [USER('a', { emails: [{ value: 'a' }, ['x']] }), 'invalidValue', 'emails[1] must be an object'],
    [USER('a', { emails: [{ value: 'a', bogus: 1 }] }), 'invalidValue', 'emails[0].bogus is not an attribute'],
    [USER('a', { emails: [{ value: 5 }] }), 'invalidValue', 'emails[0].value must be text'],
    [USER('a', { name: 'Ana' }), 'invalidValue', 'name must be an object'],
    [USER('a', { name: { givenName: 5 } }), 'invalidValue', 'name.givenName must be text'],
    [USER('a', { emails: Array.from({ length: 1001 }, (_, i) => ({ value: `e${i}` })) }), 'invalidValue', 'emails has too many values'],
    [USER('a', { emails: [{ value: 'a', primary: true }, { value: 'b', primary: true }] }), 'invalidValue', 'emails has more than one primary value'],
    [USER('a', { [SCHEMA_ENTERPRISE]: 'x' }), 'invalidValue', 'enterprise must be an object'],
    [USER('a', { [SCHEMA_ENTERPRISE]: { nope: 1 } }), 'invalidValue', 'enterprise.nope is not an attribute'],
    [USER('a', { [SCHEMA_ENTERPRISE]: { manager: { value: 'u', bogus: 1 } } }), 'invalidValue', 'enterprise.manager.bogus is not an attribute'],
  ];
  for (const [b, type, why] of table) assert.deepEqual(refused(call('POST', '/Users', b)), [400, type, why], why);
  assert.deepEqual(refused(call('POST', '/Groups', { displayName: 'g', [SCHEMA_ENTERPRISE]: { department: 'x' } })), [400, 'invalidValue', 'the enterprise extension is for users']);
  assert.deepEqual(refused(call('POST', '/Groups', { members: [] })), [400, 'invalidValue', 'displayName is required']);
  assert.deepEqual(refused(call('POST', '/Groups', { displayName: 'g', userName: 'x' })), [400, 'invalidValue', 'userName is not an attribute of Group']);
  assert.equal(body(call('GET', '/Users')).totalResults, 0, 'nothing was stored');
  assert.equal(call('POST', '/Users', USER('a'.repeat(10_000), { emails: Array.from({ length: 1000 }, (_, i) => ({ value: `e${i}` })) })).status, 201, 'the limits themselves are allowed');
});

test('POST keeps what is allowed: attribute names are fixed to their canonical case, read-only parts are dropped, the password is not kept', () => {
  const { call, passwords } = setup();
  const r = call('POST', '/Users', {
    schemas: ['whatever'], USERNAME: 'Ana', Active: 'FALSE', NAME: { GivenName: 'A', familyname: 'R' }, Emails: [{ VALUE: 'a@x', Type: 'work', primary: 'x'.length ? true : false }],
    id: 'chosen', meta: { created: 'then' }, groups: [{ value: 'g1' }], password: 'pw', [SCHEMA_ENTERPRISE]: { Department: 'R&D', manager: { value: 'm1', displayName: 'Boss', $ref: '/Users/m1' } },
  });
  assert.equal(r.status, 201);
  const u = body(r);
  assert.deepEqual(u.schemas, ['urn:ietf:params:scim:schemas:core:2.0:User', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User']);
  assert.deepEqual([u.userName, u.active, u.name, u.emails, u.id, u.groups, u.password], ['Ana', false, { givenName: 'A', familyName: 'R' }, [{ value: 'a@x', type: 'work', primary: true }], 'id1', undefined, undefined]);
  assert.deepEqual(u[SCHEMA_ENTERPRISE], { department: 'R&D', manager: { value: 'm1', $ref: '/Users/m1' } }, 'displayName of a manager is read-only');
  assert.deepEqual(passwords, [['id1', 'pw']]);
  const plain = body(call('POST', '/Users', USER('bob')));
  assert.deepEqual(plain.schemas, ['urn:ietf:params:scim:schemas:core:2.0:User'], 'no enterprise extension unless it is used');
  const g = body(call('POST', '/Groups', { displayName: 'G' }));
  assert.deepEqual(g.schemas, ['urn:ietf:params:scim:schemas:core:2.0:Group']);
  assert.deepEqual(Object.keys(g), ['schemas', 'id', 'displayName', 'meta']);
  assert.deepEqual(Object.keys(u).slice(0, 3), ['schemas', 'id', 'userName'], 'schemas and id come first');
});

test('PUT: validation as for POST, passwords handed on, onChange called, groups are checked, groups of a user survive', () => {
  const { call, passwords, changes } = setup();
  call('POST', '/Users', USER('ana'));
  call('POST', '/Users', USER('bo'));
  call('POST', '/Groups', { displayName: 'G', members: [{ value: 'id1' }] });
  assert.deepEqual(refused(call('PUT', '/Users/id1', USER('ana', { bogus: 1 }))), [400, 'invalidValue', 'bogus is not an attribute of User']);
  assert.deepEqual(refused(call('PUT', '/Users/id1', USER('BO'))), [409, 'uniqueness', 'userName "BO" is already in use']);
  assert.equal(call('PUT', '/Users/id1', USER('ANA')).status, 200, 'your own name in another case is fine');
  const put = call('PUT', '/Users/id1', USER('ana', { password: 'new-pw' }));
  assert.equal(put.status, 200);
  assert.deepEqual(passwords, [['id1', 'new-pw']]);
  assert.deepEqual((body(put).groups as { display: string }[]).map((g) => g.display), ['G'], 'group membership is not lost by a PUT');
  assert.deepEqual(refused(call('PUT', '/Groups/id3', { displayName: 'G', members: [{ value: 'ghost' }] })), [400, 'invalidValue', 'member ghost does not exist']);
  assert.deepEqual(refused(call('PUT', '/Groups/id3', { displayName: 'G', members: [{ value: 'id1' }, { value: 'id1' }] })), [400, 'invalidValue', 'a member is listed twice']);
  assert.deepEqual(refused(call('PUT', '/Groups/id3', { displayName: 'G', members: [{ display: 'no value' }] })), [400, 'invalidValue', 'member undefined does not exist']);
  assert.equal(call('PUT', '/Groups/id3', { displayName: 'G', members: [{ value: 'id2' }, { value: 'id3' }] }).status, 200, 'members may be users or groups');
  assert.deepEqual(changes, ['create:User:id1', 'create:User:id2', 'create:Group:id3', 'update:User:id1', 'update:User:id1', 'update:Group:id3']);
  assert.deepEqual(refused(call('PUT', '/Users/ghost', USER('x'))), [404, undefined, 'User ghost not found']);
  assert.deepEqual(refused(call('GET', '/Groups/ghost')), [404, undefined, 'Group ghost not found']);
  assert.deepEqual(refused(call('DELETE', '/Groups/ghost')), [404, undefined, 'Group ghost not found']);
  assert.deepEqual(refused(call('PATCH', '/Groups/ghost', patch({ op: 'add', path: 'displayName', value: 'x' }))), [404, undefined, 'Group ghost not found']);
});

test('PATCH over HTTP: passwords go to the callback and stay out of the store; onChange; groups checked; renames keep uniqueness', () => {
  const { call, passwords, changes } = setup();
  call('POST', '/Users', USER('ana'));
  call('POST', '/Groups', { displayName: 'G' });
  const p = call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'password', value: 'pw2' }));
  assert.equal(p.status, 200);
  assert.deepEqual([passwords, body(p).password], [[['id1', 'pw2']], undefined]);
  assert.equal(JSON.stringify(call('GET', '/Users/id1').body).includes('pw2'), false);
  assert.deepEqual(changes, ['create:User:id1', 'create:Group:id2', 'update:User:id1']);
  assert.equal(call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'title', value: 'x' })).status, 200);
  assert.deepEqual(passwords.length, 1, 'no password, no callback');
  assert.deepEqual(refused(call('PATCH', '/Groups/id2', patch({ op: 'add', path: 'members', value: [{ value: 'ghost' }] }))), [400, 'invalidValue', 'member ghost does not exist']);
  assert.deepEqual(refused(call('PATCH', '/Groups/id2', patch({ op: 'add', path: 'members', value: [{ value: 'id1' }] }))).slice(0, 1), [200]);
  const created = (body(call('GET', '/Users/id1')).meta as { created: string }).created;
  assert.equal(created, '2026-11-01T00:00:00.000Z');
});

test('the response headers: ETag on reads and writes, Location only on create, 304 has the ETag and no body', () => {
  const { call, t } = setup();
  const c = call('POST', '/Users', USER('ana'));
  assert.deepEqual(Object.keys(c.headers).sort(), ['content-type', 'etag', 'location']);
  const g = call('GET', '/Users/id1');
  assert.deepEqual(Object.keys(g.headers).sort(), ['content-type', 'etag']);
  assert.equal(g.headers.etag, c.headers.etag);
  assert.deepEqual(Object.keys(call('PUT', '/Users/id1', USER('ana', { title: 'x' })).headers).sort(), ['content-type', 'etag']);
  assert.deepEqual(Object.keys(call('PATCH', '/Users/id1', patch({ op: 'add', path: 'title', value: 'y' })).headers).sort(), ['content-type', 'etag']);
  const del = call('DELETE', '/Users/id1');
  assert.deepEqual([del.status, del.headers, del.body], [204, {}, undefined]);
  call('POST', '/Users', USER('bo'));
  const etag = call('GET', '/Users/id2').headers.etag!;
  const nm = call('GET', '/Users/id2', undefined, { headers: { 'IF-NONE-MATCH': etag } });
  assert.deepEqual([nm.status, nm.headers, nm.body], [304, { etag }, undefined]);
  assert.equal(call('GET', '/Users/id2', undefined, { headers: { 'If-None-Match': `"other", ${etag}` } }).status, 304, 'one of several');
  assert.equal(call('GET', '/Users/id2', undefined, { headers: { 'If-None-Match': '*' } }).status, 304);
  assert.equal(call('GET', '/Users/id2', undefined, { headers: { 'If-None-Match': '"other"' } }).status, 200);
  assert.equal(call('PUT', '/Users/id2', USER('bo'), { headers: { 'If-Match': `"other", ${etag}` } }).status, 200, 'one of several');
  assert.equal(call('PUT', '/Users/id2', USER('bo'), { headers: { 'if-match': '"other"' } }).status, 412);
  assert.equal(call('PATCH', '/Users/id2', patch({ op: 'add', path: 'title', value: 'z' }), { headers: { 'IF-MATCH': '"other"' } }).status, 412);
  assert.equal(err(call('DELETE', '/Users/id2', undefined, { headers: { 'If-Match': 'nope' } })).detail, 'the resource has changed; read it again');
  assert.equal(call('GET', '/Users/id2').status, 200, 'the failed deletes left it alone');
  t.v += 1000;
  const later = call('PUT', '/Users/id2', USER('bo'));
  assert.equal(later.headers.etag, etag, 'the version follows the content, not the clock');
  assert.equal(call('PATCH', '/Users/id2', patch({ op: 'add', path: 'title', value: 'z' }), { headers: { 'if-match': '*' } }).status, 200);
});

test('routing: methods and paths, odd slashes, encoded ids, and the error for each wrong turn', () => {
  const { call } = setup();
  call('POST', '/Users', USER('ana'));
  assert.equal(call('get', '/Users/id1').status, 200, 'method names in any case');
  assert.equal(call('GET', '//Users/id1//').status, 200);
  assert.equal(call('GET', '/Users//id1').status, 404, 'an empty segment is a segment');
  assert.equal(call('GET', 'Users/id1').status, 200);
  assert.equal(body(call('GET', '/Users/', undefined)).totalResults, 1);
  assert.deepEqual(refused(call('GET', '/Nothing')), [404, undefined, 'no such endpoint']);
  assert.deepEqual(refused(call('GET', '/Users/a/b')), [404, undefined, 'no such endpoint']);
  assert.deepEqual(refused(call('GET', '')), [404, undefined, 'no such endpoint']);
  assert.deepEqual(refused(call('PUT', '/Users', USER('x'))), [405, undefined, 'PUT is not allowed here']);
  assert.deepEqual(refused(call('PATCH', '/Groups', {})), [405, undefined, 'PATCH is not allowed here']);
  assert.deepEqual(refused(call('OPTIONS', '/Users/id1')), [405, undefined, 'OPTIONS is not allowed here']);
  assert.deepEqual(refused(call('POST', '/Users/id1', USER('x'))), [405, undefined, 'POST is not allowed here']);
  assert.deepEqual(refused(call('GET', '/Users/%zz')), [400, 'invalidSyntax', 'bad path']);
  assert.equal(call('GET', '/Users/id%31').status, 200, 'percent-encoded ids are decoded');
  assert.equal(call('POST', '/ServiceProviderConfig', {}).status, 404);
  assert.equal(call('DELETE', '/Schemas').status, 404);
  assert.equal(call('PUT', '/ResourceTypes').status, 404);
  assert.equal(call('POST', '/Bulk/x', {}).status, 404);
  assert.equal(call('GET', '/Bulk').status, 404);
  assert.throws(() => new ScimServer({ baseUrl: 'x', newId: () => { throw new TypeError('boom'); } }).handle({ method: 'POST', path: '/Users', body: USER('a') }), /boom/, 'a bug is not hidden as a SCIM error');
});

test('the base URL, with or without a trailing slash, and ids that need encoding, give clean locations', () => {
  const mk = (baseUrl: string, id: string) => new ScimServer({ baseUrl, newId: () => id });
  const loc = (baseUrl: string, id: string) => (mk(baseUrl, id).handle({ method: 'POST', path: '/Users', body: USER('a') }).headers.location);
  assert.equal(loc('https://h.example/scim/v2/', 'abc'), 'https://h.example/scim/v2/Users/abc');
  assert.equal(loc('https://h.example/scim/v2', 'a b/c'), 'https://h.example/scim/v2/Users/a%20b%2Fc');
  const rt = body(mk('https://h.example/scim/v2/', 'x').handle({ method: 'GET', path: '/ResourceTypes' })) as { Resources: { meta: { location: string } }[] };
  assert.deepEqual(rt.Resources.map((r) => r.meta.location), ['https://h.example/scim/v2/ResourceTypes/User', 'https://h.example/scim/v2/ResourceTypes/Group']);
  const g = mk('https://h.example/scim/v2/', 'gid');
  g.handle({ method: 'POST', path: '/Users', body: USER('a') });
  g.handle({ method: 'POST', path: '/Groups', body: { displayName: 'G', members: [{ value: 'gid' }] } });
});

test('discovery documents carry their schemas and exact contents', () => {
  const { call } = setup();
  const spc = call('GET', '/ServiceProviderConfig');
  assert.deepEqual([spc.status, spc.headers['content-type']], [200, 'application/scim+json']);
  assert.deepEqual(body(spc), {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
    patch: { supported: true }, bulk: { supported: true, maxOperations: 100, maxPayloadSize: 1_048_576 }, filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false }, sort: { supported: true }, etag: { supported: true },
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'OAuth Bearer Token', description: 'Authentication by a bearer token' }],
  });
  const custom = new ScimServer({ baseUrl: 'x', newId: () => 'i', maxBulkOperations: 7, maxBulkBytes: 999, maxResults: 5 });
  const c = body(custom.handle({ method: 'GET', path: '/ServiceProviderConfig' }));
  assert.deepEqual([c.bulk, c.filter], [{ supported: true, maxOperations: 7, maxPayloadSize: 999 }, { supported: true, maxResults: 5 }]);
  const rt = body(call('GET', '/ResourceTypes'));
  assert.deepEqual(rt, {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: 2,
    Resources: [
      { id: 'User', name: 'User', endpoint: '/Users', schema: 'urn:ietf:params:scim:schemas:core:2.0:User', schemaExtensions: [{ schema: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', required: false }], meta: { resourceType: 'ResourceType', location: 'https://app.example.org/scim/v2/ResourceTypes/User' } },
      { id: 'Group', name: 'Group', endpoint: '/Groups', schema: 'urn:ietf:params:scim:schemas:core:2.0:Group', meta: { resourceType: 'ResourceType', location: 'https://app.example.org/scim/v2/ResourceTypes/Group' } },
    ],
  });
  assert.deepEqual(body(call('GET', '/Schemas')), {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: 3,
    Resources: [{ id: 'urn:ietf:params:scim:schemas:core:2.0:User', name: 'User' }, { id: 'urn:ietf:params:scim:schemas:core:2.0:Group', name: 'Group' }, { id: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', name: 'User' }],
  });
  const miss = call('GET', '/Users/ghost');
  assert.deepEqual(miss.body, { schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '404', detail: 'User ghost not found' });
  assert.deepEqual(miss.headers, { 'content-type': 'application/scim+json' });
  assert.deepEqual(call('POST', '/Users', USER('a', { x: 1 })).body, { schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '400', scimType: 'invalidValue', detail: 'x is not an attribute of User' });
  assert.equal(SCHEMA_ENTERPRISE, 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User');
  assert.equal(SCHEMA_PATCH, 'urn:ietf:params:scim:api:messages:2.0:PatchOp');
  assert.equal(SCHEMA_BULK_REQUEST, 'urn:ietf:params:scim:api:messages:2.0:BulkRequest');
  assert.equal(body(call('GET', '/Users')).schemas?.toString(), 'urn:ietf:params:scim:api:messages:2.0:ListResponse');
  assert.equal(body(call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: [] })).schemas?.toString(), 'urn:ietf:params:scim:api:messages:2.0:BulkResponse');
  assert.equal(body(call('GET', '/Groups')).schemas?.toString(), 'urn:ietf:params:scim:api:messages:2.0:ListResponse');
});

// ---------------------------------------------------------------- hardening: PatchOp

const why = (ops: object[], res: Resource = mkUser(), kind: 'User' | 'Group' = 'User'): readonly [number, string | undefined, string] => {
  try {
    applyPatch(kind, res, patch(...ops));
  } catch (e) {
    assert.ok(e instanceof ScimError);
    return [e.status, e.scimType, e.message];
  }
  return [0, undefined, 'NO ERROR'];
};
const ap = (ops: object[], res: Resource = mkUser()): Resource => applyPatch('User', res, patch(...ops));
const emailsOf = (r: Resource) => (r.emails as { value: string; type?: string; primary?: boolean; display?: string }[]);

test('PatchOp errors, each with its own reason and type', () => {
  const E = SCHEMA_ENTERPRISE;
  const table: [object[], number, string, string][] = [
    [[{ path: 'title', value: 1 }], 400, 'invalidSyntax', '"undefined" is not an operation'],
    [[{ op: 5, path: 'title', value: 1 }], 400, 'invalidSyntax', '"5" is not an operation'],
    [[{ op: 'move', path: 'title' }], 400, 'invalidSyntax', '"move" is not an operation'],
    [[{ op: 'add', path: 5, value: 1 }], 400, 'invalidPath', 'path must be a string'],
    [[{ op: 'remove' }], 400, 'noTarget', 'remove needs a path'],
    [[{ op: 'remove', path: '' }], 400, 'noTarget', 'remove needs a path'],
    [[{ op: 'add', value: 'x' }], 400, 'invalidValue', 'add without a path needs an object of attributes'],
    [[{ op: 'replace', path: '', value: [1] }], 400, 'invalidValue', 'replace without a path needs an object of attributes'],
    [[{ op: 'replace', value: null }], 400, 'invalidValue', 'replace without a path needs an object of attributes'],
    [[{ op: 'add', value: { [E]: 'x' } }], 400, 'invalidValue', `${E} must be an object`],
    [[{ op: 'add', value: { 'URN:other': 'x' } }], 400, 'invalidValue', 'URN:other must be an object'],
    [[{ op: 'add', value: { 'urn:other:x': { a: 1 } } }], 400, 'invalidPath', 'the schema urn:other:x is not known'],
    [[{ op: 'add', path: 'urn:other:x:a', value: 1 }], 400, 'invalidPath', 'the schema urn:other:x is not known'],
    [[{ op: 'add', path: `${E}:nope`, value: 1 }], 400, 'invalidPath', 'nope is not an attribute of User'],
    [[{ op: 'add', path: 'nope', value: 1 }], 400, 'invalidPath', 'nope is not an attribute of User'],
    [[{ op: 'add', path: 'id', value: 'x' }], 400, 'mutability', 'id is read-only'],
    [[{ op: 'remove', path: 'meta' }], 400, 'mutability', 'meta is read-only'],
    [[{ op: 'replace', path: 'meta.version', value: 'x' }], 400, 'mutability', 'meta is read-only'],
    [[{ op: 'replace', path: 'groups[value eq "x"].display', value: 'x' }], 400, 'mutability', 'groups is read-only'],
    [[{ op: 'replace', path: `${E}:manager.displayName`, value: 'x' }], 400, 'mutability', 'manager.displayName is read-only'],
    [[{ op: 'remove', path: `${E}:manager.displayName` }], 400, 'mutability', 'manager.displayName is read-only'],
    [[{ op: 'add', path: 'name.nope', value: 1 }], 400, 'invalidPath', 'nope is not a sub-attribute of name'],
    [[{ op: 'add', path: 'title.x', value: 1 }], 400, 'invalidPath', 'x is not a sub-attribute of title'],
    [[{ op: 'remove', path: 'userName' }], 400, 'mutability', 'userName is required and cannot be removed'],
    [[{ op: 'add', path: 'title' }], 400, 'invalidValue', 'add needs a value'],
    [[{ op: 'replace', path: 'emails[type eq "work"].value' }], 400, 'invalidValue', 'replace needs a value'],
    [[{ op: 'replace', path: 'title[x eq 1]', value: 'a' }], 400, 'noTarget', 'title has no values to match'],
    [[{ op: 'replace', path: 'phoneNumbers[type eq "work"]', value: { value: '1' } }], 400, 'noTarget', 'phoneNumbers has no values to match'],
    [[{ op: 'replace', path: 'emails[type eq "fax"]', value: { value: '1' } }], 400, 'noTarget', 'nothing in emails matches the filter'],
    [[{ op: 'replace', path: 'emails[type eq "work"].value', value: 5 }], 400, 'invalidValue', 'emails.value must be text'],
    [[{ op: 'replace', path: 'emails[type eq "work"]', value: 5 }], 400, 'invalidValue', 'emails must be an object'],
    [[{ op: 'replace', path: 'emails[type eq "work"].primary', value: 'perhaps' }], 400, 'invalidValue', 'emails.primary must be true or false'],
    [[{ op: 'add', path: 'name.givenName', value: 5 }], 400, 'invalidValue', 'name.givenName must be text'],
    [[{ op: 'add', path: 'emails.value', value: 'x' }], 400, 'invalidPath', 'use a filter to say which emails to change'],
    [[{ op: 'add', path: 'emails', value: 'x' }], 400, 'invalidValue', 'emails[0] must be an object'],
    [[{ op: 'add', path: 'active', value: 'perhaps' }], 400, 'invalidValue', 'active must be true or false'],
    [[{ op: 'add', path: 'emails[type eq "work"', value: 1 }], 400, 'invalidPath', 'a missing ] in the path'],
    [[{ op: 'add', path: 'emails[type eq "work"]x', value: 1 }], 400, 'invalidPath', 'only a sub-attribute may follow a value filter'],
    [[{ op: 'add', path: 'emails[type eq "work"].a.b', value: 1 }], 400, 'invalidPath', 'only a sub-attribute may follow a value filter'],
    [[{ op: 'add', path: 'a.b.c', value: 1 }], 400, 'invalidPath', '"a.b.c" is not a valid path'],
    [[{ op: 'add', path: '1x', value: 1 }], 400, 'invalidPath', '"1x" is not a valid path'],
    [[{ op: 'add', path: 'na me', value: 1 }], 400, 'invalidPath', '"na me" is not a valid path'],
    [[{ op: 'add', path: 'name.', value: 1 }], 400, 'invalidPath', '"name." is not a valid path'],
    [[{ op: 'add', path: 'emails[type eq "work"].value.x', value: 1 }], 400, 'invalidPath', 'only a sub-attribute may follow a value filter'],
    [[{ op: 'add', path: 'emails.value[type eq "work"].primary', value: true }], 400, 'invalidPath', '"emails.value[type eq "work"].primary" is not a valid path'],
    [[{ op: 'add', path: 'emails[bad', value: 1 }], 400, 'invalidPath', 'a missing ] in the path'],
    [[{ op: 'add', path: 'emails[type eq]', value: 1 }], 400, 'invalidFilter', '"type eq" needs a value'],
  ];
  for (const row of table) {
    if (!Array.isArray(row[0]) || typeof row[1] !== 'number') continue;
    const [ops, status, type, msg] = row;
    assert.deepEqual(why(ops), [status, type, msg], msg);
  }
  const noName = mkUser({ title: 'T' });
  assert.deepEqual(why([{ op: 'remove', path: 'title[x eq 1]' }], noName), [400, 'invalidPath', 'title is not multi-valued']);
  assert.deepEqual(why([{ op: 'add', path: 'emails', value: [{ value: 'a', primary: true }, { value: 'b', primary: true }] }]).slice(0, 1), [0], 'primaries are repaired in an add, not refused');
  assert.deepEqual(why([{ op: 'add', path: 'name.givenName', value: 'x' }, { op: 'add', path: 'emails.value', value: 'x' }]), [400, 'invalidPath', 'use a filter to say which emails to change']);
  assert.deepEqual(why([{ op: 'remove', path: 'userName' }], mkUser(), 'Group').slice(0, 2), [400, 'invalidPath'], 'userName is not a Group attribute');
  assert.deepEqual(why([{ op: 'remove', path: 'displayName' }], { id: 'g', displayName: 'G' } as Resource, 'Group'), [400, 'mutability', 'displayName is required and cannot be removed']);
  assert.deepEqual(why([{ op: 'add', path: `${E}:department`, value: 'x' }], { id: 'g' } as Resource, 'Group'), [400, 'invalidPath', `the schema ${E} is not known`], 'a group has no enterprise extension');
  assert.throws(() => applyPatch('User', mkUser(), { schemas: [SCHEMA_PATCH], Operations: 'x' }), (e: ScimError) => e.message === 'Operations must be a non-empty list' && e.scimType === 'invalidSyntax');
  assert.throws(() => applyPatch('User', mkUser(), { schemas: [SCHEMA_PATCH] }), /non-empty/);
  assert.throws(() => applyPatch('User', mkUser(), null), (e: ScimError) => e.message === `the body must have the schema ${SCHEMA_PATCH}` && e.status === 400 && e.scimType === 'invalidSyntax');
  assert.throws(() => applyPatch('User', mkUser(), { schemas: 'x', Operations: [{}] }), /must have the schema/);
  assert.throws(() => applyPatch('User', mkUser(), { Operations: [{}] }), /must have the schema/);
  assert.throws(() => applyPatch('User', mkUser(), patch(...Array.from({ length: 1001 }, () => ({ op: 'remove', path: 'nickName' })))), (e: ScimError) => e.status === 413 && e.scimType === 'tooMany' && e.message === 'too many operations');
  assert.doesNotThrow(() => applyPatch('User', mkUser(), patch(...Array.from({ length: 1000 }, () => ({ op: 'remove', path: 'nickName' })))));
  for (const bad of [null, 'x', 5, [1]]) assert.throws(() => applyPatch('User', mkUser(), patch(bad as never)), (e: ScimError) => e.message === 'an operation must be an object' && e.scimType === 'invalidSyntax', String(bad));
});

test('PatchOp add and replace: simple, nested, extension and no-path forms', () => {
  assert.equal(ap([{ op: 'add', path: 'title', value: 'A' }]).title, 'A');
  assert.equal(ap([{ op: 'replace', path: 'title', value: 'B' }]).title, 'B');
  assert.equal(ap([{ op: 'add', path: 'title', value: 'A' }, { op: 'add', path: 'title', value: 'C' }]).title, 'C', 'add replaces a single value');
  assert.equal(ap([{ op: 'REPLACE', path: 'TITLE', value: 'D' }]).title, 'D', 'canonical name, any case');
  assert.equal(ap([{ op: 'replace', path: 'active', value: 'TRUE' }]).active, true);
  assert.deepEqual(ap([{ op: 'add', path: 'name.givenName', value: 'A' }]).name, { givenName: 'A' }, 'a missing complex attribute is created');
  assert.deepEqual(ap([{ op: 'add', path: 'name.givenName', value: 'A' }, { op: 'add', path: 'NAME.familyname', value: 'B' }]).name, { givenName: 'A', familyName: 'B' });
  assert.deepEqual(ap([{ op: 'add', path: 'name', value: { givenName: 'A' } }, { op: 'add', path: 'name', value: { familyName: 'B' } }]).name, { givenName: 'A', familyName: 'B' }, 'add merges into a complex value');
  assert.deepEqual(ap([{ op: 'replace', path: 'name.givenName', value: 'Z' }], mkUser({ name: { givenName: 'A', familyName: 'B' } })).name, { givenName: 'Z', familyName: 'B' });
  const E = SCHEMA_ENTERPRISE;
  assert.deepEqual(ap([{ op: 'add', path: `${E}:manager.value`, value: 'm1' }])[E], { manager: { value: 'm1' } });
  assert.deepEqual(ap([{ op: 'add', path: `${E.toUpperCase().replace('URN:', 'urn:')}:Department`, value: 'D' }])[E], { department: 'D' }, 'urn and name in any case');
  assert.deepEqual(ap([{ op: 'add', path: `${E}:department`, value: 'D' }, { op: 'replace', path: `${E}:costCenter`, value: 'C' }])[E], { department: 'D', costCenter: 'C' });
  assert.deepEqual(ap([{ op: 'add', value: { title: 'T', name: { givenName: 'A' }, [E]: { department: 'D' } } }]).name, { givenName: 'A' });
  assert.deepEqual(ap([{ op: 'replace', path: '', value: { title: 'T' } }]).title, 'T', 'an empty path is no path');
  assert.deepEqual(ap([{ op: 'add', value: { 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { department: 'D', costCenter: 'C' } } }])[E], { department: 'D', costCenter: 'C' });
  assert.deepEqual(ap([{ op: 'add', value: { 'urn:IETF:PARAMS:SCIM:SCHEMAS:EXTENSION:ENTERPRISE:2.0:USER': { department: 'D' } } }])[E], { department: 'D' }, 'urn matched ignoring case');
  const r = ap([{ op: 'add', path: 'title', value: 'x' }]);
  assert.equal('userName' in r && r.userName, 'ana', 'everything else is untouched');
  assert.equal(r.id, 'u1');
  const grp = applyPatch('Group', { id: 'g', displayName: 'G' } as Resource, patch({ op: 'replace', path: 'displayName', value: 'H' }));
  assert.equal(grp.displayName, 'H');
});

test('PatchOp on multi-valued attributes: dedupe and merge on add, primary handling, filters with and without sub-attributes', () => {
  const six = (r: Resource) => emailsOf(r).map((e) => `${e.value}${e.primary ? '*' : ''}`).join(' ');
  assert.equal(six(mkUser()), 'a@work.example* a@home.example');
  assert.equal(six(ap([{ op: 'add', path: 'emails', value: { value: 'n@x', type: 'other' } }])), 'a@work.example* a@home.example n@x', 'a single object is a list of one');
  assert.equal(six(ap([{ op: 'add', path: 'emails', value: [{ value: 'n@x', primary: true }] }])), 'a@work.example a@home.example n@x*', 'a new primary takes over');
  assert.equal(six(ap([{ op: 'add', path: 'emails', value: [{ value: 'a@home.example', type: 'home', primary: true }] }])), 'a@work.example a@home.example*', 'a duplicate (same value and type) is merged and may become primary');
  assert.equal(six(ap([{ op: 'add', path: 'emails', value: [{ value: 'a@home.example', type: 'other' }] }])), 'a@work.example* a@home.example a@home.example', 'same value, other type: another entry');
  assert.deepEqual(emailsOf(ap([{ op: 'add', path: 'emails', value: [{ value: 'a@home.example', type: 'home', display: 'H' }] }]))[1], { value: 'a@home.example', type: 'home', display: 'H' }, 'merge keeps old keys and takes new ones');
  assert.equal(six(ap([{ op: 'add', path: 'emails', value: [{ value: 'one', primary: true }, { value: 'two', primary: true }] }])), 'a@work.example a@home.example one two*', 'the last primary wins');
  assert.equal(six(ap([{ op: 'replace', path: 'emails', value: [{ value: 'one', primary: true }, { value: 'two', primary: true }, { value: 'three' }] }])), 'one two* three', 'replace: the last primary wins');
  assert.equal(six(ap([{ op: 'replace', path: 'emails', value: [{ value: 'one' }, { value: 'two' }] }])), 'one two');
  assert.equal(six(ap([{ op: 'replace', path: 'emails', value: { value: 'solo' } }])), 'solo');
  assert.equal(six(ap([{ op: 'add', path: 'emails', value: [{ value: 'x' }] }], { id: 'u', userName: 'u' } as Resource)), 'x', 'the list is created when absent');
  assert.deepEqual(ap([{ op: 'add', path: 'emails', value: [{ value: 'x' }] }], mkUser({ emails: [] })).emails, [{ value: 'x' }]);
  const noVal = mkUser({ addresses: [{ country: 'NL' }, { country: 'DE' }] });
  assert.deepEqual(ap([{ op: 'add', path: 'addresses', value: [{ country: 'NL' }, { country: 'FR' }] }], noVal).addresses, [{ country: 'NL' }, { country: 'DE' }, { country: 'FR' }], 'entries without a value are equal when all of them is');
  // filters
  assert.equal(six(ap([{ op: 'replace', path: 'emails[type eq "home"].primary', value: true }])), 'a@work.example a@home.example*', 'making one primary clears the other');
  assert.equal(six(ap([{ op: 'replace', path: 'emails[type eq "home"].primary', value: false }])), 'a@work.example* a@home.example');
  assert.equal(six(ap([{ op: 'add', path: 'emails[type eq "home"].display', value: 'Home' }])), 'a@work.example* a@home.example');
  assert.equal(emailsOf(ap([{ op: 'add', path: 'emails[type eq "home"].display', value: 'Home' }]))[1]!.display, 'Home');
  assert.equal(six(ap([{ op: 'replace', path: 'emails[type eq "home"]', value: { value: 'z@h', primary: true } }])), 'a@work.example z@h*', 'replace swaps the element, and its primary is the only one');
  assert.deepEqual(emailsOf(ap([{ op: 'replace', path: 'emails[type eq "home"]', value: { value: 'z@h' } }]))[1], { value: 'z@h' }, 'replace drops the old keys');
  assert.deepEqual(emailsOf(ap([{ op: 'add', path: 'emails[type eq "home"]', value: { display: 'D' } }]))[1], { value: 'a@home.example', type: 'home', display: 'D' }, 'add merges into the element');
  assert.deepEqual(emailsOf(ap([{ op: 'replace', path: 'emails[value co "@"].type', value: 'any' }])).map((e) => e.type), ['any', 'any'], 'every match changes');
  assert.deepEqual(emailsOf(ap([{ op: 'replace', path: 'emails[value co "@"]', value: { value: 'same' } }])).map((e) => e.value), ['same', 'same']);
  assert.equal(six(ap([{ op: 'replace', path: 'emails[type eq "work" or type eq "home"].primary', value: true }])).split('*').length - 1, 1, 'at most one primary after a filtered change');
  assert.equal(six(ap([{ op: 'replace', path: 'emails[primary eq true].primary', value: false }])), 'a@work.example a@home.example');
  assert.deepEqual(ap([{ op: 'replace', path: 'emails[type eq "work"].value', value: 'w@x' }]).emails, [{ value: 'w@x', type: 'work', primary: true }, { value: 'a@home.example', type: 'home' }]);
  assert.deepEqual(ap([{ op: 'replace', path: 'emails[value eq "a@work.example"].value', value: 'w2' }, { op: 'replace', path: 'emails[value eq "w2"].type', value: 'x' }]).emails, [{ value: 'w2', type: 'x', primary: true }, { value: 'a@home.example', type: 'home' }]);
  assert.deepEqual(ap([{ op: 'replace', path: 'emails[value eq "a\\"b]c"].type', value: 'q' }], mkUser({ emails: [{ value: 'a"b]c', type: 't' }] })).emails, [{ value: 'a"b]c', type: 'q' }], 'quotes and brackets inside the filter string');
  assert.deepEqual(ap([{ op: 'replace', path: 'emails[value eq "a\\\\" or type eq "t"].type', value: 'q' }], mkUser({ emails: [{ value: 'a\\', type: 'u' }, { value: 'b', type: 't' }] })).emails, [{ value: 'a\\', type: 'q' }, { value: 'b', type: 'q' }], 'an escaped backslash before the closing quote');
  assert.deepEqual(ap([{ op: 'replace', path: 'emails[type eq "work" and (primary eq true or value pr)].display', value: 'D' }]).emails, [{ value: 'a@work.example', type: 'work', primary: true, display: 'D' }, { value: 'a@home.example', type: 'home' }], 'parentheses in the filter');
  assert.deepEqual(emailsOf(ap([{ op: 'replace', path: 'emails[type eq "work"].value', value: 'w@x' }, { op: 'add', path: 'emails', value: [{ value: 'w@x', type: 'work', display: 'D' }] }])).at(0), { value: 'w@x', type: 'work', primary: true, display: 'D' });
  // single-valued complex attributes also take a filter-less sub path; a multi-valued one does not
  assert.deepEqual(ap([{ op: 'add', path: 'name.givenName', value: 'A' }], mkUser({ name: 'bogus' as never })).name, { givenName: 'A' }, 'a damaged value is replaced');
});

test('PatchOp remove: every form, and what remove leaves behind', () => {
  const E = SCHEMA_ENTERPRISE;
  const full = () => mkUser({ title: 'T', name: { givenName: 'A', familyName: 'B' }, [E]: { department: 'D', manager: { value: 'm', $ref: '/Users/m' } }, phoneNumbers: [{ value: '1', type: 'work' }, { value: '2', type: 'home' }, { value: '3', type: 'work' }] });
  assert.equal('title' in ap([{ op: 'remove', path: 'title' }], full()), false);
  assert.deepEqual(ap([{ op: 'remove', path: 'name.givenName' }], full()).name, { familyName: 'B' });
  assert.deepEqual(ap([{ op: 'remove', path: 'name.givenName' }, { op: 'remove', path: 'name.familyName' }], full()).name, {}, 'an empty complex value is kept');
  assert.deepEqual(ap([{ op: 'remove', path: `${E}:department` }], full())[E], { manager: { value: 'm', $ref: '/Users/m' } });
  assert.deepEqual(ap([{ op: 'remove', path: `${E}:manager.$ref` }], full())[E], { department: 'D', manager: { value: 'm' } });
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers[type eq "work"]' }], full()).phoneNumbers, [{ value: '2', type: 'home' }], 'every match goes');
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers[type eq "work"].type' }], full()).phoneNumbers, [{ value: '1' }, { value: '2', type: 'home' }, { value: '3' }]);
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers.type' }], full()).phoneNumbers, [{ value: '1' }, { value: '2' }, { value: '3' }], 'a sub-attribute of every element');
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers[type eq "none"]' }], full()).phoneNumbers, full().phoneNumbers, 'no match, no change');
  assert.equal('phoneNumbers' in ap([{ op: 'remove', path: 'phoneNumbers[value pr]' }], full()), false, 'an emptied list is dropped');
  assert.equal('phoneNumbers' in ap([{ op: 'remove', path: 'phoneNumbers' }], full()), false);
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers', value: [{ value: '1' }, { value: '3' }] }], full()).phoneNumbers, [{ value: '2', type: 'home' }], 'remove with a value list removes those values');
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers', value: { value: '2' } }], full()).phoneNumbers, [{ value: '1', type: 'work' }, { value: '3', type: 'work' }], 'a single object too');
  assert.equal('phoneNumbers' in ap([{ op: 'remove', path: 'phoneNumbers', value: [{ value: '1' }, { value: '2' }, { value: '3' }] }], full()), false, 'all gone: the attribute goes');
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers', value: ['1', null, { value: '9' }] }], full()).phoneNumbers, full().phoneNumbers, 'non-object values match nothing');
  assert.deepEqual(ap([{ op: 'remove', path: 'phoneNumbers', value: [{ type: 'work' }] }], full()).phoneNumbers, full().phoneNumbers, 'only value is compared');
  const nothing = ap([{ op: 'remove', path: 'nickName' }, { op: 'remove', path: 'name.givenName' }, { op: 'remove', path: `${E}:division` }, { op: 'remove', path: 'emails[type eq "x"].value' }], mkUser());
  assert.equal('nickName' in nothing, false);
  assert.equal('name' in nothing, false, 'removing from what is not there creates nothing');
  assert.equal(E in nothing, true, 'the extension holder exists after a path into it');
  assert.deepEqual(ap([{ op: 'remove', path: 'name.givenName' }], mkUser({ name: 'text' as never })).name, 'text', 'a non-object is left alone');
  assert.deepEqual(emailsOf(ap([{ op: 'remove', path: 'emails[type eq "work"].value' }])), [{ type: 'work', primary: true }, { value: 'a@home.example', type: 'home' }]);
  assert.equal('emails' in ap([{ op: 'remove', path: 'emails[type eq "work"]' }, { op: 'remove', path: 'emails[type eq "home"]' }]), false);
  assert.equal(emailsOf(ap([{ op: 'remove', path: 'emails[type eq "work"].primary' }]))[0]!.primary, undefined);
});

test('PatchOp is atomic and leaves the input alone, also across no-path forms', () => {
  const orig = mkUser({ title: 'T' });
  const snapshot = JSON.stringify(orig);
  assert.throws(() => applyPatch('User', orig, patch({ op: 'replace', path: 'title', value: 'X' }, { op: 'replace', path: 'emails[type eq "work"].value', value: 'w' }, { op: 'replace', path: 'active', value: 'bad' })));
  assert.throws(() => applyPatch('User', orig, patch({ op: 'replace', value: { title: 'X', active: 'bad' } })));
  const ok = applyPatch('User', orig, patch({ op: 'replace', path: 'emails[type eq "work"].value', value: 'w' }));
  assert.equal(JSON.stringify(orig), snapshot);
  assert.equal(emailsOf(ok)[0]!.value, 'w');
  assert.throws(() => applyPatch('User', mkUser({ emails: [{ value: 'a', primary: true }, { value: 'b', primary: true }] }), patch({ op: 'add', path: 'title', value: 'x' })), /more than one primary/, 'a result with two primaries is refused');
});

test('PATCH over HTTP keeps the whole result valid: renames, uniqueness, extension, and a no-op patch', () => {
  const { call } = setup();
  call('POST', '/Users', USER('ana', { emails: [{ value: 'a', primary: true }] }));
  call('POST', '/Users', USER('bo'));
  const r = call('PATCH', '/Users/id1', patch({ op: 'add', path: `${SCHEMA_ENTERPRISE}:department`, value: 'D' }));
  assert.deepEqual(body(r).schemas, ['urn:ietf:params:scim:schemas:core:2.0:User', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User']);
  assert.deepEqual(body(r)[SCHEMA_ENTERPRISE], { department: 'D' });
  assert.deepEqual(refused(call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'userName', value: 'BO' }))), [409, 'uniqueness', 'userName "BO" is already in use']);
  assert.equal(call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'userName', value: 'ANA' })).status, 200);
  assert.deepEqual(refused(call('PATCH', '/Users/id1', patch({ op: 'remove', path: 'userName' }))), [400, 'mutability', 'userName is required and cannot be removed']);
  assert.deepEqual(refused(call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'userName', value: '  ' }))), [400, 'invalidValue', 'userName is required']);
  assert.deepEqual(refused(call('PATCH', '/Users/id1', { schemas: [SCHEMA_PATCH], Operations: [] })), [400, 'invalidSyntax', 'Operations must be a non-empty list']);
  const before = call('GET', '/Users/id1');
  const same = call('PATCH', '/Users/id1', patch({ op: 'replace', path: 'userName', value: 'ANA' }));
  assert.deepEqual([same.headers.etag, body(same).meta], [before.headers.etag, body(before).meta]);
  assert.deepEqual(body(call('GET', '/Users/id1')).emails, [{ value: 'a', primary: true }]);
});

// ---------------------------------------------------------------- hardening: lists, groups and bulk

test('list: paging arithmetic, clamping to maxResults, and each bad parameter with its reason', () => {
  const s = new ScimServer({ baseUrl: 'https://x.example', newId: ((n) => () => `i${++n}`)(0), maxResults: 3 });
  const call = (path: string, query: Record<string, string> = {}) => s.handle({ method: 'GET', path, query });
  for (const n of ['a', 'b', 'c', 'd', 'e']) s.handle({ method: 'POST', path: '/Users', body: USER(n) });
  const q = (query: Record<string, string>) => body(call('/Users', query)) as { totalResults: number; itemsPerPage: number; startIndex: number; Resources: { userName: string }[] };
  const names = (query: Record<string, string>) => q(query).Resources.map((r) => r.userName).join('');
  assert.equal(names({}), 'abc', 'the default page is maxResults');
  assert.equal(q({}).itemsPerPage, 3);
  assert.equal(q({}).totalResults, 5);
  assert.equal(names({ count: '100' }), 'abc', 'count is clamped');
  assert.equal(names({ count: '3' }), 'abc');
  assert.equal(names({ count: '2' }), 'ab');
  assert.equal(names({ count: '1', startIndex: '5' }), 'e');
  assert.equal(names({ startIndex: '4' }), 'de');
  assert.equal(names({ startIndex: '5', count: '3' }), 'e');
  assert.equal(names({ startIndex: '6' }), '');
  assert.equal(names({ startIndex: '2', count: '2' }), 'bc');
  assert.deepEqual([q({ startIndex: '2' }).startIndex, q({ startIndex: '2' }).itemsPerPage], [2, 3]);
  assert.deepEqual([q({ startIndex: '0' }).startIndex, q({ startIndex: '-3' }).startIndex, names({ startIndex: '-3', count: '2' })], [1, 1, 'ab'], 'startIndex below 1 means 1');
  assert.deepEqual([q({ count: '0' }).itemsPerPage, q({ count: '0' }).totalResults], [0, 5]);
  assert.deepEqual([q({ startIndex: '9' }).itemsPerPage, q({ startIndex: '9' }).startIndex], [0, 9]);
  const bad = (query: Record<string, string>) => refused(call('/Users', query));
  assert.deepEqual(bad({ startIndex: '1.5' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ startIndex: 'x' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: '-1' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: '1.5' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: '1e1' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: ' 1' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: '' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: '2x' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ count: 'x2' }), [400, 'invalidValue', 'startIndex and count must be whole numbers']);
  assert.deepEqual(bad({ sortBy: 'userName', sortOrder: 'up' }), [400, 'invalidValue', 'sortOrder must be ascending or descending']);
  assert.deepEqual(bad({ sortBy: 'userName', sortOrder: 'ascendingly' }), [400, 'invalidValue', 'sortOrder must be ascending or descending']);
  assert.deepEqual(bad({ sortBy: 'userName', sortOrder: 'xascending' }), [400, 'invalidValue', 'sortOrder must be ascending or descending']);
  assert.deepEqual(bad({ filter: 'userName eq' }), [400, 'invalidFilter', '"userName eq" needs a value']);
  assert.equal(call('/Users', { startIndex: '1', count: '0' }).status, 200);
  assert.equal(names({ filter: '' }), 'abc', 'an empty filter is no filter');
  assert.equal(names({ sortBy: 'userName', sortOrder: 'DESCENDING' }), 'edc');
  assert.equal(names({ sortBy: 'userName', sortOrder: 'Ascending' }), 'abc');
  assert.equal(names({ sortBy: 'userName' }), 'abc');
  assert.deepEqual(q({}).Resources.map((r) => Object.keys(r)[0]), ['schemas', 'schemas', 'schemas']);
  assert.equal(body(call('/Groups', {})).totalResults, 0);
});

test('list: sorting is case-insensitive, puts missing values last in both directions, and reaches into sub-attributes', () => {
  const { call } = setup();
  const make = (u: string, extra: object = {}) => call('POST', '/Users', USER(u, extra));
  make('c', { name: { givenName: 'Zed' }, title: 'beta' });
  make('A', { name: { givenName: 'amy' } });
  make('b', { title: 'Alpha', name: { givenName: 'Bob' } });
  make('D');
  const names = (query: Record<string, string>) => (body(call('GET', '/Users', undefined, { query })).Resources as Resource[]).map((r) => r.userName).join('');
  assert.equal(names({ sortBy: 'userName' }), 'AbcD', 'a < b < c < d ignoring case');
  assert.equal(names({ sortBy: 'userName', sortOrder: 'descending' }), 'DcbA');
  assert.equal(names({ sortBy: 'name.givenName' }), 'Abc' + 'D', 'amy, Bob, Zed, then the one without');
  assert.equal(names({ sortBy: 'name.givenName', sortOrder: 'descending' }), 'cbA' + 'D', 'missing stays last when descending');
  assert.equal(names({ sortBy: 'title' }), 'bcAD', 'Alpha, beta, then the two without in their original order');
  assert.equal(names({ sortBy: 'TITLE', sortOrder: 'descending' }), 'cbAD');
  assert.equal(names({ sortBy: 'nothing' }), 'cAbD', 'unknown attribute: order unchanged');
  assert.equal(names({ sortBy: 'meta.created' }), 'cAbD', 'equal values keep their order');
  assert.equal(names({ sortBy: 'userName', filter: 'userName sw "b" or userName sw "A"' }), 'Ab');
  const none = body(call('GET', '/Users', undefined, { query: { filter: 'userName eq "zzz"', sortBy: 'userName' } }));
  assert.deepEqual([none.totalResults, none.itemsPerPage, none.Resources], [0, 0, []]);
  assert.equal(names({ sortBy: 'active' }), 'cAbD');
});

test('list: attributes and excludedAttributes, case-insensitively, always keep id and schemas, and derived groups are filterable', () => {
  const { call } = setup();
  call('POST', '/Users', USER('ana', { title: 'T', emails: [{ value: 'a@x' }], name: { givenName: 'A' } }));
  call('POST', '/Groups', { displayName: 'Admins', members: [{ value: 'id1' }] });
  const one = (query: Record<string, string>, path = '/Users') => (body(call('GET', path, undefined, { query })).Resources as Resource[])[0]!;
  assert.deepEqual(Object.keys(one({ attributes: 'userName' })).sort(), ['id', 'schemas', 'userName']);
  assert.deepEqual(Object.keys(one({ attributes: ' USERNAME , Title ' })).sort(), ['id', 'schemas', 'title', 'userName']);
  assert.deepEqual(Object.keys(one({ attributes: 'name.givenName' })).sort(), ['id', 'name', 'schemas'], 'a sub-attribute selects its parent');
  assert.deepEqual(Object.keys(one({ attributes: 'nothing' })).sort(), ['id', 'schemas']);
  assert.equal('meta' in one({ excludedAttributes: 'META' }), false);
  assert.equal('title' in one({ excludedAttributes: 'meta, title' }), false);
  assert.equal('userName' in one({ excludedAttributes: 'meta, title' }), true);
  assert.deepEqual(Object.keys(one({ excludedAttributes: 'id,schemas,userName' })).includes('id'), true, 'id and schemas are never dropped');
  assert.deepEqual(Object.keys(one({ attributes: 'userName', excludedAttributes: 'userName' })).sort(), ['id', 'schemas', 'userName'], 'attributes wins');
  assert.deepEqual(Object.keys(one({ attributes: 'displayName' }, '/Groups')).sort(), ['displayName', 'id', 'schemas']);
  const g = call('GET', '/Users/id1', undefined, { query: { attributes: 'userName' } });
  assert.deepEqual(Object.keys(body(g)).sort(), ['id', 'schemas', 'userName'], 'GET one also projects');
  assert.equal('meta' in body(call('GET', '/Users/id1', undefined, { query: { excludedAttributes: 'meta' } })), false);
  assert.equal('title' in body(call('GET', '/Users/id1', undefined, { query: { attributes: '' } })), true, 'an empty attributes list is none');
  assert.equal(g.headers.etag, call('GET', '/Users/id1').headers.etag, 'the ETag is that of the whole resource');
  assert.equal(body(call('GET', '/Users', undefined, { query: { filter: 'groups.display eq "admins"' } })).totalResults, 1);
  assert.equal(body(call('GET', '/Users', undefined, { query: { filter: 'groups[value eq "id2" and type eq "direct"]' } })).totalResults, 1);
  assert.equal(body(call('GET', '/Groups', undefined, { query: { filter: 'members.value eq "id1"' } })).totalResults, 1);
  assert.equal(body(call('GET', '/Groups', undefined, { query: { filter: 'groups pr' } })).totalResults, 0, 'groups are derived for users only');
  assert.equal(body(call('GET', '/Users', undefined, { query: { filter: 'password pr' } })).totalResults, 0, 'the password is not searchable');
  assert.equal(body(call('GET', '/Users', undefined, { query: { filter: 'id eq "id1"' } })).totalResults, 1);
});

test('groups: members are listed, users list their groups, deleting a user restamps the group, and nothing leaks between kinds', () => {
  const { call, t } = setup();
  call('POST', '/Users', USER('ana'));
  call('POST', '/Users', USER('bo'));
  call('POST', '/Groups', { displayName: 'Team', members: [{ value: 'id1' }, { value: 'id2' }] });
  call('POST', '/Groups', { displayName: 'Other', members: [{ value: 'id2' }] });
  assert.deepEqual((body(call('GET', '/Users/id1')).groups as { display: string }[]).map((g) => g.display), ['Team']);
  assert.deepEqual((body(call('GET', '/Users/id2')).groups as { display: string }[]).map((g) => g.display), ['Team', 'Other']);
  assert.equal('groups' in body(call('GET', '/Groups/id3')), false, 'groups never show on a group');
  const before = call('GET', '/Groups/id3');
  t.v += 5000;
  assert.equal(call('DELETE', '/Users/id1').status, 204);
  const after = call('GET', '/Groups/id3');
  assert.deepEqual((body(after).members as { value: string }[]).map((m) => m.value), ['id2']);
  assert.equal((body(after).meta as { lastModified: string }).lastModified, '2026-11-01T00:00:05.000Z');
  assert.equal((body(after).meta as { created: string }).created, (body(before).meta as { created: string }).created);
  assert.notEqual(after.headers.etag, before.headers.etag);
  assert.equal(body(after).displayName, 'Team');
  assert.equal(body(after).id, 'id3');
  assert.equal(body(call('GET', '/Groups/id4')).members !== undefined, true, 'a group the user was not in is untouched');
  assert.equal(call('DELETE', '/Users/id2').status, 204);
  assert.equal('members' in body(call('GET', '/Groups/id3')), false, 'a group left without members has none');
  assert.equal('members' in body(call('GET', '/Groups/id4')), false);
  assert.equal(call('DELETE', '/Groups/id3').status, 204);
  assert.equal(call('GET', '/Groups/id3').status, 404);
  assert.equal(call('GET', '/Groups').status, 200);
  assert.equal(body(call('GET', '/Groups')).totalResults, 1);
  call('POST', '/Users', USER('cy'));
  assert.deepEqual(body(call('GET', '/Users/id5')).userName, 'cy');
  assert.equal(call('GET', '/Groups/id5').status, 404, 'a user id is no group id');
  assert.equal(call('GET', '/Users/id4').status, 404, 'and the other way round');
  const gv = body(call('GET', '/Groups/id4'));
  assert.equal(call('DELETE', '/Groups/id4', undefined, { headers: { 'if-match': 'W/"bad"' } }).status, 412);
  assert.equal(gv.id, 'id4');
});

test('bulk: statuses, messages, versions, failOnErrors counting, bulkId everywhere, and size limits', () => {
  const { call } = setup();
  const bulk = (ops: unknown[], extra: object = {}) => body(call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: ops, ...extra }));
  type Op = { method: string; bulkId?: string; status: string; location?: string; version?: string; response?: { detail: string; scimType?: string; status: string } };
  const ops = (r: Resource) => r.Operations as Op[];
  const r1 = bulk([
    { method: 'post', path: '/Users', bulkId: 'u1', data: USER('ana') },
    { method: 'POST', path: '/Users', bulkId: 'u2', data: USER('bo') },
    { method: 'POST', path: '/Groups', bulkId: 'g', data: { displayName: 'Team', members: [{ value: 'bulkId:u1' }, { value: 'bulkId:u2' }] } },
    { method: 'PUT', path: '/Users/bulkId:u2', data: USER('bo', { title: 'Boss' }) },
    { method: 'PATCH', path: '/Groups/bulkId:g', data: patch({ op: 'remove', path: 'members[value eq "bulkId:u1"]' }) },
    { method: 'GET', path: '/Users/bulkId:u1' },
    { method: 'DELETE', path: '/Users/bulkId:u2' },
  ]);
  assert.deepEqual(ops(r1).map((o) => o.status), ['201', '201', '201', '200', '200', '200', '204']);
  assert.deepEqual(ops(r1).map((o) => o.method), ['post', 'POST', 'POST', 'PUT', 'PATCH', 'GET', 'DELETE']);
  assert.deepEqual(ops(r1).map((o) => o.bulkId), ['u1', 'u2', 'g', undefined, undefined, undefined, undefined]);
  assert.deepEqual(ops(r1).map((o) => o.location), ['https://app.example.org/scim/v2/Users/id1', 'https://app.example.org/scim/v2/Users/id2', 'https://app.example.org/scim/v2/Groups/id3', 'https://app.example.org/scim/v2/Users/id2', 'https://app.example.org/scim/v2/Groups/id3', 'https://app.example.org/scim/v2/Users/id1', undefined]);
  assert.match(ops(r1)[0]!.version!, /^W\/"[0-9a-f]{20}"$/);
  assert.equal(ops(r1)[6]!.version, undefined, 'a delete has no version');
  assert.deepEqual(Object.keys(ops(r1)[0]!), ['method', 'bulkId', 'status', 'location', 'version']);
  assert.deepEqual(body(call('GET', '/Groups/id3')).members, [{ value: 'id1' }], 'u2 left with its delete; a bulkId inside a PATCH path is not a reference, so u1 stays');
  // version guard inside a bulk
  const etag = call('GET', '/Users/id1').headers.etag!;
  const r2 = bulk([
    { method: 'PATCH', path: '/Users/id1', version: 'W/"stale"', data: patch({ op: 'add', path: 'title', value: 'x' }) },
    { method: 'PATCH', path: '/Users/id1', version: etag, data: patch({ op: 'add', path: 'title', value: 'x' }) },
    { method: 'PATCH', path: '/Users/id1', version: 5, data: patch({ op: 'add', path: 'title', value: 'y' }) },
  ]);
  assert.deepEqual(ops(r2).map((o) => o.status), ['412', '200', '200']);
  assert.deepEqual([ops(r2)[0]!.response!.scimType, ops(r2)[0]!.response!.status, ops(r2)[0]!.response!.detail], ['invalidVers', '412', 'the resource has changed; read it again']);
  assert.equal(ops(r2)[0]!.version, undefined, 'a failed operation has no version');
  assert.equal(ops(r2)[0]!.location, undefined);
  // errors
  const r3 = bulk([
    { method: 'POST', path: '/Users', data: USER('nobulkid') },
    { method: 'POST', path: '/Users', bulkId: 'x', data: USER('ana') },
    { method: 'PATCH', path: '/Users/bulkId:ghost', data: patch({ op: 'add', path: 'title', value: 'x' }) },
    { method: 'POST', path: '/Users', bulkId: 'y', data: { userName: 'z', title: 'bulkId:ghost' } },
    { method: 'POST', path: '/Users', bulkId: 'w', data: { userName: 'w', emails: [{ value: 'bulkId:ghost' }] } },
    { method: 'FROB', path: '/Users', bulkId: 'f' },
    { method: 'GET', path: '/Nothing' },
    { path: '/Users/id1' },
  ]);
  assert.deepEqual(ops(r3).map((o) => o.status), ['400', '409', '400', '400', '400', '405', '404', '405']);
  assert.deepEqual([ops(r3)[0]!.response!.scimType, ops(r3)[0]!.response!.detail], ['invalidValue', 'a POST in a bulk request needs a bulkId']);
  assert.deepEqual([ops(r3)[2]!.response!.scimType, ops(r3)[2]!.response!.detail], ['invalidValue', 'the bulkId ghost has not been created earlier in this request']);
  assert.equal(ops(r3)[3]!.response!.detail, 'the bulkId ghost has not been created earlier in this request');
  assert.equal(ops(r3)[4]!.response!.detail, 'the bulkId ghost has not been created earlier in this request');
  assert.equal(ops(r3)[7]!.method, 'undefined'.slice(0, 0) + '', 'a missing method is an empty string');
  assert.deepEqual(ops(r3)[1]!.bulkId, 'x');
  assert.deepEqual(ops(r3)[5]!.response!.detail, 'FROB is not allowed here');
  // failOnErrors counts errors, 0 means stop before the first operation
  const three = [{ method: 'GET', path: '/Users/nope1' }, { method: 'GET', path: '/Users/id1' }, { method: 'GET', path: '/Users/nope2' }, { method: 'GET', path: '/Users/id1' }];
  assert.deepEqual(ops(bulk(three)).map((o) => o.status), ['404', '200', '404', '200'], 'no limit');
  assert.deepEqual(ops(bulk(three, { failOnErrors: 1 })).map((o) => o.status), ['404']);
  assert.deepEqual(ops(bulk(three, { failOnErrors: 2 })).map((o) => o.status), ['404', '200', '404']);
  assert.deepEqual(ops(bulk(three, { failOnErrors: 3 })).map((o) => o.status), ['404', '200', '404', '200']);
  assert.deepEqual(ops(bulk(three, { failOnErrors: '2' })).map((o) => o.status), ['404', '200', '404']);
  assert.deepEqual(ops(bulk(three, { failOnErrors: 0 })).map((o) => o.status), []);
  // limits and shape
  const small = new ScimServer({ baseUrl: 'https://x.example', newId: () => 'i', maxBulkOperations: 2, maxBulkBytes: 300 });
  const sb = (b: unknown) => small.handle({ method: 'POST', path: '/Bulk', body: b });
  assert.equal(sb({ schemas: [SCHEMA_BULK_REQUEST], Operations: [] }).status, 200);
  assert.deepEqual(refused(sb({ schemas: [SCHEMA_BULK_REQUEST], Operations: [{}, {}, {}] })), [413, 'tooMany', 'at most 2 operations in one request']);
  assert.equal(sb({ schemas: [SCHEMA_BULK_REQUEST], Operations: [{}, {}] }).status, 200, 'exactly the limit is fine');
  const big = { schemas: [SCHEMA_BULK_REQUEST], Operations: [{ method: 'POST', path: '/Users', bulkId: 'a', data: USER('x'.repeat(300)) }] };
  assert.deepEqual(refused(sb(big)), [413, 'tooMany', 'a bulk request may be at most 300 bytes']);
  const exact = { schemas: [SCHEMA_BULK_REQUEST], Operations: [] as unknown[], pad: '' };
  exact.pad = 'p'.repeat(300 - JSON.stringify(exact).length);
  assert.equal(JSON.stringify(exact).length, 300);
  assert.equal(sb(exact).status, 200, 'exactly the byte limit is fine');
  exact.pad += 'p';
  assert.equal(sb(exact).status, 413);
  for (const bad of [null, 'x', [], {}, { schemas: [SCHEMA_BULK_REQUEST] }, { schemas: ['x'], Operations: [] }, { Operations: [] }, { schemas: SCHEMA_BULK_REQUEST, Operations: [] }]) {
    assert.deepEqual(refused(call('POST', '/Bulk', bad)), [400, 'invalidSyntax', `the body must have the schema ${SCHEMA_BULK_REQUEST} and Operations`], JSON.stringify(bad));
  }
  assert.equal(call('POST', '/Bulk').status, 400, 'no body at all');
  assert.deepEqual(body(call('POST', '/Bulk', { schemas: [SCHEMA_BULK_REQUEST], Operations: [] })), { schemas: ['urn:ietf:params:scim:api:messages:2.0:BulkResponse'], Operations: [] });
  const dflt = new ScimServer({ baseUrl: 'x', newId: () => 'i' });
  assert.deepEqual(refused(dflt.handle({ method: 'POST', path: '/Bulk', body: { schemas: [SCHEMA_BULK_REQUEST], Operations: Array.from({ length: 101 }, () => ({})) } })), [413, 'tooMany', 'at most 100 operations in one request']);
  assert.equal(dflt.handle({ method: 'POST', path: '/Bulk', body: { schemas: [SCHEMA_BULK_REQUEST], Operations: Array.from({ length: 100 }, () => ({})) } }).status, 200);
  const huge = { schemas: [SCHEMA_BULK_REQUEST], Operations: [{ method: 'POST', path: '/Users', bulkId: 'a', data: USER('u'.repeat(1_048_576)) }] };
  assert.deepEqual(refused(dflt.handle({ method: 'POST', path: '/Bulk', body: huge })), [413, 'tooMany', 'a bulk request may be at most 1048576 bytes']);
  // bulkId references are replaced inside nested data, not inside other strings
  const nest = bulk([{ method: 'POST', path: '/Users', bulkId: 'k', data: USER('kay') }, { method: 'POST', path: '/Groups', bulkId: 'gg', data: { displayName: 'bulkIdentity', members: [{ value: 'bulkId:k', display: 'not bulkId:k' }] } }]);
  assert.deepEqual(ops(nest).map((o) => o.status), ['201', '201']);
  const grp = body(call('GET', `/Groups/${ops(nest)[1]!.location!.split('/').pop()}`));
  assert.equal(grp.displayName, 'bulkIdentity');
  assert.deepEqual(grp.members, [{ value: ops(nest)[0]!.location!.split('/').pop()!, display: 'not bulkId:k' }]);
});
