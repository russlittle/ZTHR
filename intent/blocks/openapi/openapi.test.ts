import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Versions } from '../apiver/index.ts';
import { InvalidApi, arr, bool, build, check, contract, diff, enumOf, exampleFor, int, isBackwardCompatible, nullable, num, obj, oneOf, ref, str, validateValue, verifyResponse } from './index.ts';
import type { OpenApiDocument, RouteDecl } from './index.ts';

const User = obj({ id: int({ minimum: 1 }), name: str({ minLength: 1 }), role: enumOf(['admin', 'member']), email: nullable(str({ format: 'email' })) }, { required: ['id', 'name', 'role'] });

const routes = (): RouteDecl[] => [
  { method: 'get', path: '/users/{id}', operationId: 'getUser', pathParams: { id: int({ minimum: 1 }) }, responses: { '200': { description: 'The user', schema: ref('User'), example: { id: 1, name: 'Ada', role: 'admin', email: null } }, '404': { description: 'Missing' } } },
  { method: 'post', path: '/users', operationId: 'createUser', body: { schema: obj({ name: str({ minLength: 1 }), role: enumOf(['admin', 'member']) }, { required: ['name'] }) }, responses: { '201': { description: 'Created', schema: ref('User'), headers: { Location: { schema: str(), required: true } } } }, security: 'none' },
  { method: 'get', path: '/users', operationId: 'listUsers', query: { limit: { schema: int({ minimum: 1, maximum: 100 }) }, q: { schema: str(), required: true } }, responses: { '200': { description: 'Users', schema: arr(ref('User')) } } },
];

const make = (r = routes(), extra: Partial<Parameters<typeof build>[0]> = {}): OpenApiDocument =>
  build({ info: { title: 'Users', version: '1.0.0' }, routes: r, schemas: { User }, securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }, security: ['bearer'], ...extra });
const clone = <T>(x: T): T => structuredClone(x);

test('build makes a 3.1 document that passes its own check', () => {
  const d = make();
  assert.equal(d.openapi, '3.1.0');
  assert.deepEqual(Object.keys(d.paths).sort(), ['/users', '/users/{id}']);
  assert.deepEqual(check(d).errors, []);
  assert.deepEqual(d.paths['/users']!['post']!['security'], []);
  assert.deepEqual(d.paths['/users/{id}']!['get']!['parameters'], [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }]);
});

test('build lists every problem in one InvalidApi', () => {
  const bad = routes();
  bad.push({ method: 'get', path: '/x/{a}', operationId: 'getUser', responses: { '200': { description: 'ok', schema: ref('Nope') } } });
  assert.throws(() => make(bad), (e: unknown) => {
    assert.ok(e instanceof InvalidApi);
    assert.ok(e.problems.some((p) => p.includes('already used')));
    assert.ok(e.problems.some((p) => p.includes('{a}')));
    assert.ok(e.problems.some((p) => p.includes('#/components/schemas/Nope')));
    return true;
  });
});

test('an example that does not fit its schema is refused', () => {
  const bad = routes();
  bad[0] = { ...bad[0]!, responses: { '200': { description: 'u', schema: ref('User'), example: { id: 0, name: '', role: 'root' } } } };
  assert.throws(() => make(bad), (e: unknown) => e instanceof InvalidApi && e.problems.some((p) => p.includes('example') && p.includes('at least 1')) && e.problems.some((p) => p.includes('one of')));
});

test('problem responses and apiver versions are added to every operation', () => {
  const v = new Versions('2025-01-01', [{ version: '2026-01-01', description: 'x', down: (b) => b }], { notes: 'https://docs.example.org' });
  const d = make(routes(), { problems: [400, 404], versions: v });
  assert.ok(d.components!.schemas!['Problem']);
  const get = d.paths['/users']!['get']!;
  assert.ok((get['responses'] as Record<string, unknown>)['400']);
  assert.ok((d.paths['/users/{id}']!['get']!['responses'] as Record<string, { description: string }>)['404']!.description === 'Missing');
  assert.ok((get['parameters'] as unknown[]).some((p) => (p as { $ref?: string }).$ref === '#/components/parameters/ApiVersion'));
  assert.equal(d.info.version, '1.0.0');
  assert.deepEqual(check(d).errors, []);
});

test('check rejects 3.0 leftovers, external refs, missing security schemes and bad statuses', () => {
  const d = clone(make());
  d.openapi = '3.0.3';
  (d.components!.schemas!['User'] as { properties: Record<string, unknown> }).properties['x'] = { type: 'string', nullable: true };
  (d.paths['/users']!['get']!['responses'] as Record<string, unknown>)['200'] = { description: 'x', content: { 'application/json': { schema: { $ref: 'https://example.com/a.json' } } } };
  (d.paths['/users']!['get'] as Record<string, unknown>)['security'] = [{ missing: [] }];
  (d.paths['/users']!['get']!['responses'] as Record<string, unknown>)['9xx'] = { description: 'bad' };
  const msgs = check(d).errors.map((e) => e.message).join('\n');
  assert.match(msgs, /3\.1/);
  assert.match(msgs, /nullable/);
  assert.match(msgs, /not inside this document/);
  assert.match(msgs, /"missing"/);
  assert.match(msgs, /"9xx"/);
});

test('check warns about unused schemas and missing operationIds', () => {
  const d = clone(make());
  d.components!.schemas!['Orphan'] = str();
  delete d.paths['/users']!['get']!['operationId'];
  const w = check(d).warnings.map((x) => x.message).join('\n');
  assert.match(w, /never referenced/);
  assert.match(w, /operationId/);
});

test('validateValue covers types, limits, formats, unions and refs with paths', () => {
  const r = (n: string) => (n === '#/components/schemas/User' ? User : undefined);
  assert.deepEqual(validateValue(ref('User'), { id: 1, name: 'a', role: 'admin', email: 'a@b.co' }, r), []);
  const p = validateValue(ref('User'), { id: 1.5, role: 'x', extra: 1, email: 'nope' }, r);
  const text = p.map((x) => `${x.path} ${x.message}`).join('|');
  assert.match(text, /\/id must be integer/);
  assert.match(text, /\/name is required/);
  assert.match(text, /\/role must be one of/);
  assert.match(text, /\/extra is not allowed/);
  assert.match(text, /\/email must be a valid email/);
  assert.equal(validateValue({ oneOf: [str(), int()] }, true).length, 1);
  assert.equal(validateValue({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 3).length, 1);
  assert.equal(validateValue(arr(int(), { uniqueItems: true }), [1, 2, 1]).length, 1);
  assert.equal(validateValue(str({ maxLength: 2 }), '😀😀😀').length, 1);
  assert.equal(validateValue({ type: 'number', multipleOf: 0.1 }, 0.3).length, 0);
  assert.equal(validateValue(str({ format: 'date' }), '2026-02-30').length, 1);
});

test('exampleFor builds a valid value from the schema', () => {
  const s = obj({ a: str({ format: 'uuid' }), b: arr(int({ minimum: 5 }), { minItems: 2 }), c: enumOf(['x', 'y']), d: nullable(bool()), e: str({ minLength: 8 }) }, { required: ['a'] });
  const v = exampleFor(s) as Record<string, unknown>;
  assert.deepEqual(validateValue(s, v), []);
  assert.deepEqual(v['b'], [5, 5]);
  assert.equal(exampleFor(int({ example: 42 })), 42);
});

test('diff: removed operations and paths are breaking', () => {
  const a = make();
  const b = clone(a);
  delete b.paths['/users']!['post'];
  delete b.paths['/users/{id}'];
  const c = diff(a, b);
  assert.deepEqual(c.map((x) => x.rule).sort(), ['operation-removed', 'path-removed']);
  assert.equal(isBackwardCompatible(c), false);
});

test('diff: requests that got stricter break, ones that got looser do not', () => {
  const a = make();
  const b = clone(a);
  const lim = b.paths['/users']!['get']!['parameters'] as { name: string; schema: { maximum?: number } }[];
  lim.find((p) => p.name === 'limit')!.schema.maximum = 50;
  b.paths['/users']!['get']!['parameters'] = [...lim, { name: 'sort', in: 'query', required: true, schema: { type: 'string' } }];
  const body = (b.paths['/users']!['post']!['requestBody'] as { content: Record<string, { schema: { required: string[]; properties: Record<string, unknown> } }> }).content['application/json']!.schema;
  body.required.push('role');
  const rules = diff(a, b).filter((x) => x.severity === 'breaking').map((x) => x.rule).sort();
  assert.deepEqual(rules, ['maximum-tightened', 'property-now-required', 'required-parameter-added']);
  // The reverse direction: everything loosened is safe.
  assert.deepEqual(diff(b, a).filter((x) => x.severity === 'breaking'), []);
});

test('diff: response changes break in the opposite direction', () => {
  const a = make();
  const b = clone(a);
  const user = b.components!.schemas!['User'] as { properties: Record<string, unknown>; required: string[] };
  user.properties['role'] = { type: 'string', enum: ['admin', 'member', 'guest'] };
  delete user.properties['email'];
  user.properties['age'] = { type: 'integer' };
  user.required = ['id'];
  const c = diff(a, b);
  const by = (r: string) => c.filter((x) => x.rule === r);
  assert.equal(by('enum-value-added')[0]!.severity, 'breaking');
  assert.equal(by('property-removed')[0]!.severity, 'breaking');
  assert.equal(by('property-added')[0]!.severity, 'non-breaking');
  assert.equal(by('property-now-optional').length > 0, true);
  assert.ok(c.some((x) => x.where.startsWith('GET /users/{id} 200')));
});

test('diff: type changes, security added and deprecation are classified', () => {
  const a = make();
  const b = clone(a);
  (b.components!.schemas!['User'] as { properties: Record<string, { type: unknown }> }).properties['id']!.type = 'string';
  (b.paths['/users']!['post'] as Record<string, unknown>)['security'] = [{ bearer: [] }];
  (b.paths['/users']!['get'] as Record<string, unknown>)['deprecated'] = true;
  const c = diff(a, b);
  assert.ok(c.some((x) => x.rule === 'type-changed' && x.severity === 'breaking'));
  assert.ok(c.some((x) => x.rule === 'security-added' && x.severity === 'breaking'));
  assert.ok(c.some((x) => x.rule === 'deprecated' && x.severity === 'info'));
  assert.equal(c[0]!.severity, 'breaking');
});

test('diff of a document with itself is empty and a new operation is not breaking', () => {
  const a = make();
  assert.deepEqual(diff(a, clone(a)), []);
  const extra = [...routes(), { method: 'delete', path: '/users/{id}', operationId: 'deleteUser', pathParams: { id: int() }, responses: { '204': { description: 'Gone' } } } as RouteDecl];
  const c = diff(a, make(extra));
  assert.deepEqual(c.map((x) => x.rule), ['operation-added']);
  assert.equal(isBackwardCompatible(c), true);
});

test('contract makes a request per operation from examples and schemas', () => {
  const cases = contract(make());
  assert.equal(cases.length, 3);
  const get = cases.find((c) => c.operationId === 'getUser')!;
  assert.equal(get.request.url, '/users/1');
  const list = cases.find((c) => c.operationId === 'listUsers')!;
  assert.deepEqual(list.request.query, { q: 'string' });
  const create = cases.find((c) => c.operationId === 'createUser')!;
  assert.equal(create.request.contentType, 'application/json');
  assert.deepEqual(validateValue(obj({ name: str({ minLength: 1 }), role: enumOf(['admin', 'member']) }, { required: ['name'] }), create.request.body), []);
  assert.deepEqual(get.statuses, ['200', '404']);
});

test('verifyResponse accepts a conforming response and explains each deviation', () => {
  const d = make();
  const ok = { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: { id: 1, name: 'Ada', role: 'admin', email: null } };
  assert.deepEqual(verifyResponse(d, { operationId: 'getUser' }, ok), []);
  const wrongBody = verifyResponse(d, { operationId: 'getUser' }, { ...ok, body: { id: 'x', name: 'Ada', role: 'admin' } });
  assert.match(wrongBody[0]!.path, /^\/body\/id/);
  assert.match(verifyResponse(d, { operationId: 'getUser' }, { status: 500 })[0]!.message, /not declared/);
  assert.match(verifyResponse(d, { operationId: 'getUser' }, { ...ok, headers: { 'content-type': 'text/html' } })[0]!.message, /text\/html/);
  assert.match(verifyResponse(d, { operationId: 'createUser' }, { status: 201, headers: { 'content-type': 'application/json' }, body: ok.body })[0]!.message, /required/);
  assert.match(verifyResponse(d, { method: 'GET', path: '/nope' }, ok)[0]!.message, /no such operation/);
  assert.match(verifyResponse(d, { operationId: 'getUser' }, { status: 404, body: { oops: true } })[0]!.message, /no body/);
});

// ---- Defects found by auditing the block against OpenAPI 3.1 and JSON Schema 2020-12.

const OK200 = { '200': { description: 'ok' } };
const doc = (paths: Record<string, unknown>, extra: Record<string, unknown> = {}): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: paths as never, ...extra });
const errs = (d: unknown) => check(d as OpenApiDocument).errors.map((e) => `${e.path} ${e.message}`);
const msgs = (schema: unknown, value: unknown, r?: (s: string) => unknown) => validateValue(schema as never, value, r as never).map((p) => `${p.path} ${p.message}`);

test('multipleOf is exact up to floating point, not up to a fixed tolerance', () => {
  assert.deepEqual(msgs({ type: 'number', multipleOf: 1 }, 1e-10), [' must be a multiple of 1']);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.01 }, 0.0000001), [' must be a multiple of 0.01']);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.1 }, 0.3), []);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.01 }, 19.99), []);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.5 }, 1e9 + 0.25), [' must be a multiple of 0.5']);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.1 }, 123456789012.3), []);
  assert.deepEqual(msgs({ type: 'integer', multipleOf: 3 }, 9), []);
  assert.deepEqual(msgs({ type: 'integer', multipleOf: 3 }, 10), [' must be a multiple of 3']);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 3 }, 0), []);
});

test('a $ref does not hide the keywords beside it (2020-12 evaluates both)', () => {
  const r = (n: string) => (n === '#/s' ? { type: 'string' } : undefined);
  assert.deepEqual(msgs({ $ref: '#/s', minLength: 5 }, 'ab', r), [' must be at least 5 characters']);
  assert.deepEqual(msgs({ $ref: '#/s', minLength: 5 }, 12, r), [' must be string, not number']);
  assert.deepEqual(msgs({ $ref: '#/s', minLength: 5 }, 'abcdef', r), []);
  assert.deepEqual(msgs({ $ref: '#/missing', minLength: 5 }, 'ab', r), [' the reference #/missing does not exist', ' must be at least 5 characters']);
});

test('date-time and date are checked against the calendar and the clock', () => {
  const dt = (s: string) => msgs({ type: 'string', format: 'date-time' }, s);
  for (const bad of ['2026-01-01T24:00:00Z', '2026-02-30T10:00:00Z', '2026-02-29T10:00:00Z', '2026-13-01T10:00:00Z', '2026-01-00T10:00:00Z', '2026-01-01T10:60:00Z', '2026-01-01T10:00:61Z', '2026-01-01T10:00:60Z', '2026-01-01T10:00:00+24:00', '2026-01-01T10:00:00+05:60', '2026-01-01T10:00:00', '2026-01-01 10:00:00Z']) {
    assert.deepEqual(dt(bad), [' must be a valid date-time'], bad);
  }
  for (const good of ['2024-02-29T10:00:00Z', '2026-12-31T23:59:59.5Z', '2026-01-01t10:00:00z', '2026-01-01T10:00:00+05:30', '2016-12-31T23:59:60Z', '2016-12-31T18:59:60-05:00', '2017-01-01T08:29:60+08:30']) {
    assert.deepEqual(dt(good), [], good);
  }
});

test('a date that matches the shape but not the calendar is refused without throwing', () => {
  for (const bad of ['2026-13-45', '2026-02-30', '2026-00-10', '2026-01-32', '2025-02-29']) assert.deepEqual(msgs({ type: 'string', format: 'date' }, bad), [' must be a valid date'], bad);
  for (const good of ['2024-02-29', '2000-02-29', '0001-01-01', '2026-12-31']) assert.deepEqual(msgs({ type: 'string', format: 'date' }, good), [], good);
  assert.deepEqual(msgs({ type: 'string', format: 'date' }, '1900-02-29'), [' must be a valid date']);
});

test('a pattern too long to run is reported, not skipped', () => {
  const long = '^' + 'a?'.repeat(300) + '$';
  assert.deepEqual(msgs({ type: 'string', pattern: long }, 'zzz'), [' the pattern is too long to check']);
  assert.deepEqual(msgs({ type: 'string', pattern: '^a$' }, 'b'), [' must match ^a$']);
  assert.deepEqual(msgs({ type: 'string', pattern: '(' }, 'b'), [' the pattern ( is not a valid expression']);
});

test('object count limits, dependentRequired, propertyNames and patternProperties are applied', () => {
  assert.deepEqual(msgs({ type: 'object', minProperties: 2 }, { a: 1 }), [' must have at least 2 properties']);
  assert.deepEqual(msgs({ type: 'object', maxProperties: 1 }, { a: 1, b: 2 }), [' must have at most 1 property']);
  assert.deepEqual(msgs({ type: 'object', minProperties: 1, maxProperties: 2 }, { a: 1 }), []);
  assert.deepEqual(msgs({ dependentRequired: { a: ['b', 'c'] } }, { a: 1, c: 1 }), ['/b is required when a is present']);
  assert.deepEqual(msgs({ dependentRequired: { a: ['b'] } }, { c: 1 }), []);
  assert.deepEqual(msgs({ propertyNames: { maxLength: 1 } }, { ab: 1, c: 2 }), ['/ab the property name must be at most 1 characters']);
  assert.deepEqual(msgs({ patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false }, { 'x-a': 1, 'x-b': 'ok', y: 1 }), ['/x-a must be string, not number', '/y is not allowed here']);
});

test('prefixItems, items after them, and contains are applied; the draft-04 tuple form of items is refused', () => {
  const tuple = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: { type: 'boolean' } };
  assert.deepEqual(msgs(tuple, ['a', 1, true]), []);
  assert.deepEqual(msgs(tuple, [1, 'a', 'x']), ['/0 must be string, not number', '/1 must be integer, not string', '/2 must be boolean, not string']);
  assert.deepEqual(msgs({ type: 'array', prefixItems: [{ type: 'string' }] }, ['a', 5, null]), []);
  assert.deepEqual(msgs({ type: 'array', contains: { type: 'string' } }, [1, 2]), [' must contain at least one item that fits']);
  assert.deepEqual(msgs({ type: 'array', contains: { type: 'string' } }, [1, 'a']), []);
  assert.deepEqual(msgs({ type: 'array', items: [{ type: 'string' }] }, ['a']), [' items must be a schema, not a list']);
});

test('if, then and else are applied', () => {
  const s = { if: { type: 'string' }, then: { minLength: 3 }, else: { type: 'integer' } };
  assert.deepEqual(msgs(s, 'ab'), [' must be at least 3 characters']);
  assert.deepEqual(msgs(s, 'abc'), []);
  assert.deepEqual(msgs(s, 1.5), [' must be integer, not number']);
  assert.deepEqual(msgs(s, 2), []);
  assert.deepEqual(msgs({ if: { type: 'string' }, then: { minLength: 3 } }, 5), []);
  assert.deepEqual(msgs({ if: { type: 'string' }, else: { type: 'integer' } }, 'x'), []);
});

test('assertion keywords the validator cannot apply are refused rather than ignored', () => {
  for (const k of ['unevaluatedProperties', 'unevaluatedItems', 'dependentSchemas', 'minContains', 'maxContains', '$dynamicRef']) {
    assert.deepEqual(msgs({ [k]: k === 'minContains' || k === 'maxContains' ? 1 : {} }, 1), [` the keyword ${k} is not supported`], k);
  }
});

test('an unknown or malformed type is refused in the schema, not only when a value is checked', () => {
  assert.deepEqual(msgs({ type: 'strng' }, 'a'), [' the type "strng" is not a JSON Schema type']);
  assert.deepEqual(msgs({ type: [] }, 'a'), [' type must be a type name or a non-empty list of them']);
});

test('check refuses malformed documents without throwing', () => {
  assert.deepEqual(errs(null), [' must be an object']);
  assert.deepEqual(errs([]), [' must be an object']);
  assert.ok(errs(doc({ '/a': null })).includes('/paths/~1a must be an object'));
  assert.ok(errs(doc({ '/a': { get: null } })).includes('/paths/~1a/get must be an object'));
  assert.ok(errs(doc({ '/a': { get: { responses: { '200': null } } } })).includes('/paths/~1a/get/responses/200 must be an object'));
  assert.ok(errs(doc({ '/a': { get: { parameters: [null], responses: OK200 } } })).includes('/paths/~1a/get/parameters/0 must be an object'));
  assert.ok(errs(doc({ '/a': { get: { parameters: 'x', responses: OK200 } } })).includes('/paths/~1a/get/parameters must be a list'));
});

test('info.title and info.version must be non-empty text', () => {
  assert.deepEqual(errs({ openapi: '3.1.0', info: { title: 5, version: 1 }, paths: {} }), ['/info/title is required', '/info/version is required']);
  assert.deepEqual(errs({ openapi: '3.1.0', info: { title: '', version: '1' }, paths: {} }), ['/info/title is required']);
  assert.deepEqual(errs({ openapi: '3.1.0', info: null, paths: {} }), ['/info/title is required', '/info/version is required']);
});

test('two paths that differ only in their template names are the same path', () => {
  const op = (n: string, id: string) => ({ get: { operationId: id, parameters: [{ name: n, in: 'path', required: true, schema: { type: 'string' } }], responses: OK200 } });
  assert.deepEqual(errs(doc({ '/a/{x}': op('x', 'a'), '/a/{y}': op('y', 'b') })), ['/paths/~1a~1{y} is the same path as /a/{x}; templated paths that differ only in parameter names are ambiguous']);
  assert.deepEqual(errs(doc({ '/a/{x}': op('x', 'a'), '/a/b': { get: { operationId: 'b', responses: OK200 } } })), []);
});

test('a path parameter declared on the path item counts for its operations, and an operation may override it', () => {
  const d = doc({ '/a/{x}': { parameters: [{ name: 'x', in: 'path', required: true, schema: { type: 'string' } }], get: { operationId: 'a', responses: OK200 }, post: { operationId: 'b', parameters: [{ name: 'x', in: 'path', required: true, schema: { type: 'integer' } }], responses: OK200 } } });
  assert.deepEqual(errs(d), []);
  const bad = doc({ '/a/{x}': { parameters: [{ name: 'x', in: 'path', schema: { type: 'string' } }], get: { operationId: 'a', responses: OK200 } } });
  assert.deepEqual(errs(bad), ['/paths/~1a~1{x}/parameters/0/required a path parameter is always required']);
});

test('a request body needs content, a parameter needs a name and a schema or content', () => {
  assert.deepEqual(errs(doc({ '/a': { post: { operationId: 'a', requestBody: {}, responses: OK200 } } })), ['/paths/~1a/post/requestBody/content is required']);
  assert.deepEqual(errs(doc({ '/a': { post: { operationId: 'a', requestBody: { content: {} }, responses: OK200 } } })), ['/paths/~1a/post/requestBody/content needs at least one media type']);
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ in: 'query', schema: {} }], responses: OK200 } } })), ['/paths/~1a/get/parameters/0/name is required']);
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query' }], responses: OK200 } } })), ['/paths/~1a/get/parameters/0 needs a schema or content']);
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', schema: {}, content: { 'a/b': {} } }], responses: OK200 } } })), ['/paths/~1a/get/parameters/0 has both schema and content; it may have only one']);
});

test('references inside header, parameter content and component schemas are checked; examples maps are validated', () => {
  const nope = { $ref: '#/components/schemas/Nope' };
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', responses: { '200': { description: 'd', headers: { X: { schema: nope } } } } } } })), ['/paths/~1a/get/responses/200/headers/X/schema the reference #/components/schemas/Nope does not exist']);
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', content: { 'application/json': { schema: nope } } }], responses: OK200 } } })), ['/paths/~1a/get/parameters/0/content/application~1json/schema the reference #/components/schemas/Nope does not exist']);
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', responses: { '200': { description: 'd', content: { 'application/json': { schema: { type: 'string' }, examples: { e: { value: 5 }, f: { value: 'ok' } } } } } } } } })), ['/paths/~1a/get/responses/200/content/application~1json/examples/e/value the example must be string, not number']);
});

test('security scheme types, server urls and schema names are checked', () => {
  assert.deepEqual(errs(doc({}, { components: { securitySchemes: { a: { type: 'wat' }, b: { type: 'http', scheme: 'bearer' }, c: { type: 'apiKey', name: 'k', in: 'header' } } } })), ['/components/securitySchemes/a/type must be apiKey, http, mutualTLS, oauth2 or openIdConnect']);
  assert.deepEqual(errs(doc({}, { servers: [{}, { url: 'https://x.example' }] })), ['/servers/0/url is required']);
  assert.deepEqual(errs(doc({}, { components: { schemas: { 'A b': { type: 'string' }, 'Ok.name-1_x': { type: 'string' } } } })), ['/components/schemas/A b the name may only have letters, digits, . - and _']);
});

test('boolean exclusiveMinimum or exclusiveMaximum (OpenAPI 3.0) and a type that is not a JSON Schema type are refused in documents', () => {
  const s = (schema: unknown) => doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', schema }], responses: OK200 } } });
  assert.deepEqual(errs(s({ type: 'number', minimum: 1, exclusiveMinimum: true })), ['/paths/~1a/get/parameters/0/schema "exclusiveMinimum" must be a number in 3.1 (a true/false flag is OpenAPI 3.0)']);
  assert.deepEqual(errs(s({ type: 'number', maximum: 1, exclusiveMaximum: false })), ['/paths/~1a/get/parameters/0/schema "exclusiveMaximum" must be a number in 3.1 (a true/false flag is OpenAPI 3.0)']);
  assert.deepEqual(errs(s({ type: 'strng' })), ['/paths/~1a/get/parameters/0/schema the type "strng" is not a JSON Schema type']);
  assert.deepEqual(errs(s({ type: ['string', 'null'], exclusiveMinimum: 0 })), []);
});

test('verifyResponse: a header that is not a number or not true/false is refused, an empty one is not zero', () => {
  const d = doc({ '/a': { get: { operationId: 'a', responses: { '200': { description: 'd', headers: { 'X-N': { schema: { type: 'integer' } }, 'X-B': { schema: { type: 'boolean' } } } } } } } });
  const v = (headers: Record<string, string>) => verifyResponse(d, { operationId: 'a' }, { status: 200, headers }).map((p) => `${p.path} ${p.message}`);
  assert.deepEqual(v({ 'x-n': '', 'x-b': 'banana' }), ['/header/X-N must be integer, not string', '/header/X-B must be boolean, not string']);
  assert.deepEqual(v({ 'x-n': ' 12 ', 'x-b': 'false' }), ['/header/X-N must be integer, not string']);
  assert.deepEqual(v({ 'x-n': '12', 'x-b': 'true' }), []);
  assert.deepEqual(v({ 'x-n': '1.5' }), ['/header/X-N must be integer, not number']);
  assert.deepEqual(v({ 'x-n': '-3' }), []);
});

test('exampleFor fits exclusive upper bounds, integer bounds that are fractions, and unique items', () => {
  const ok = (s: unknown) => {
    const v = exampleFor(s as never);
    assert.deepEqual(validateValue(s as never, v), [], JSON.stringify(v));
    return v;
  };
  assert.equal(ok({ type: 'integer', exclusiveMaximum: 0 }), -1);
  assert.equal(ok({ type: 'integer', minimum: 1.5 }), 2);
  assert.equal(ok({ type: 'integer', maximum: -1.5 }), -2);
  assert.equal(ok({ type: 'number', exclusiveMaximum: 0 }), -1);
  assert.equal(ok({ type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 2 }), 1);
  assert.deepEqual(ok({ type: 'array', items: { type: 'integer' }, minItems: 3, uniqueItems: true }), [0, 1, 2]);
  assert.deepEqual(ok({ type: 'array', items: { type: 'string' }, minItems: 2, uniqueItems: true }), ['string', 'string1']);
});

// ---- JSON Schema keywords, one by one, at and either side of each boundary, with the exact words a person reads.

test('type: names, lists, integer versus number, null, non-finite numbers', () => {
  assert.deepEqual(msgs({ type: 'string' }, 5), [' must be string, not number']);
  assert.deepEqual(msgs({ type: 'string' }, null), [' must be string, not null']);
  assert.deepEqual(msgs({ type: 'string' }, []), [' must be string, not array']);
  assert.deepEqual(msgs({ type: 'object' }, []), [' must be object, not array']);
  assert.deepEqual(msgs({ type: 'array' }, {}), [' must be array, not object']);
  assert.deepEqual(msgs({ type: 'boolean' }, 'true'), [' must be boolean, not string']);
  assert.deepEqual(msgs({ type: 'null' }, 0), [' must be null, not number']);
  assert.deepEqual(msgs({ type: 'null' }, null), []);
  assert.deepEqual(msgs({ type: ['string', 'null'] }, null), []);
  assert.deepEqual(msgs({ type: ['string', 'null'] }, 3), [' must be string or null, not number']);
  assert.deepEqual(msgs({ type: 'integer' }, 3), []);
  assert.deepEqual(msgs({ type: 'integer' }, 3.0), []);
  assert.deepEqual(msgs({ type: 'integer' }, 3.5), [' must be integer, not number']);
  assert.deepEqual(msgs({ type: 'number' }, 3.5), []);
  assert.deepEqual(msgs({ type: 'number' }, Infinity), [' must be number, not a non-finite number']);
  assert.deepEqual(msgs({ type: 'integer' }, NaN), [' must be integer, not a non-finite number']);
  assert.deepEqual(msgs({ type: ['integer', 'string'] }, Infinity), [' must be integer or string, not a non-finite number']);
  assert.deepEqual(msgs({}, Infinity), []);
  assert.deepEqual(msgs(true, 'x'), []);
  assert.deepEqual(msgs(false, 'x'), [' no value is allowed here']);
  assert.deepEqual(validateValue(false, 1, undefined, '/a/b'), [{ path: '/a/b', message: 'no value is allowed here' }]);
});

test('a type mismatch stops the other keywords from piling on', () => {
  assert.deepEqual(msgs({ type: 'string', minLength: 5, pattern: '^z' }, 12), [' must be string, not number']);
});

test('enum and const compare by JSON equality', () => {
  assert.deepEqual(msgs({ enum: ['a', 1, null, { x: [1, 2] }] }, 'b'), [' must be one of "a", 1, null, {"x":[1,2]}']);
  for (const ok of ['a', 1, null, { x: [1, 2] }]) assert.deepEqual(msgs({ enum: ['a', 1, null, { x: [1, 2] }] }, ok), []);
  assert.deepEqual(msgs({ enum: [{ x: [1, 2] }] }, { x: [2, 1] }), [' must be one of {"x":[1,2]}']);
  assert.deepEqual(msgs({ enum: [[1, 2]] }, [1, 2, 3]), [' must be one of [1,2]']);
  assert.deepEqual(msgs({ enum: [[1, 2]] }, { 0: 1, 1: 2 }), [' must be one of [1,2]']);
  assert.deepEqual(msgs({ enum: [{ a: 1, b: 2 }] }, { b: 2, a: 1 }), []);
  assert.deepEqual(msgs({ enum: [{ a: 1 }] }, { a: 1, b: 2 }), [' must be one of {"a":1}']);
  assert.deepEqual(msgs({ enum: [{ a: 1 }] }, { b: 1 }), [' must be one of {"a":1}']);
  assert.deepEqual(msgs({ enum: [1] }, true), [' must be one of 1']);
  assert.deepEqual(msgs({ enum: [null] }, {}), [' must be one of null']);
  assert.deepEqual(msgs({ enum: [{}] }, null), [' must be one of {}']);
  assert.deepEqual(msgs({ const: 'x' }, 'y'), [' must be "x"']);
  assert.deepEqual(msgs({ const: 'x' }, 'x'), []);
  assert.deepEqual(msgs({ const: null }, null), []);
  assert.deepEqual(msgs({ const: null }, 0), [' must be null']);
  assert.deepEqual(msgs({ const: 0 }, false), [' must be 0']);
});

test('string limits count characters, not UTF-16 units, and bound at the limit', () => {
  assert.deepEqual(msgs({ minLength: 2 }, 'a'), [' must be at least 2 characters']);
  assert.deepEqual(msgs({ minLength: 2 }, 'ab'), []);
  assert.deepEqual(msgs({ minLength: 2 }, '😀'), [' must be at least 2 characters']);
  assert.deepEqual(msgs({ minLength: 2 }, '😀😀'), []);
  assert.deepEqual(msgs({ maxLength: 2 }, 'abc'), [' must be at most 2 characters']);
  assert.deepEqual(msgs({ maxLength: 2 }, 'ab'), []);
  assert.deepEqual(msgs({ maxLength: 2 }, '😀😀'), []);
  assert.deepEqual(msgs({ maxLength: 0 }, ''), []);
  assert.deepEqual(msgs({ minLength: 1, maxLength: 1 }, ''), [' must be at least 1 characters']);
  assert.deepEqual(msgs({ minLength: 3 }, 12345), []);
});

test('pattern is unanchored, unicode aware, and bounded in length', () => {
  assert.deepEqual(msgs({ pattern: 'b' }, 'abc'), []);
  assert.deepEqual(msgs({ pattern: '^b' }, 'abc'), [' must match ^b']);
  assert.deepEqual(msgs({ pattern: 'c$' }, 'abc'), []);
  assert.deepEqual(msgs({ pattern: '^\\p{L}+$' }, 'é'), []);
  assert.deepEqual(msgs({ pattern: '^\\p{L}+$' }, '1'), [' must match ^\\p{L}+$']);
  assert.deepEqual(msgs({ pattern: 'a'.repeat(500) }, 'a'.repeat(500)), []);
  assert.deepEqual(msgs({ pattern: 'a'.repeat(500) }, 'b'), [' must match ' + 'a'.repeat(500)]);
  assert.deepEqual(msgs({ pattern: 'a'.repeat(501) }, 'a'.repeat(501)), [' the pattern is too long to check']);
  assert.deepEqual(msgs({ pattern: '[' }, 'a'), [' the pattern [ is not a valid expression']);
  assert.deepEqual(msgs({ pattern: '\\' }, 'a'), [' the pattern \\ is not a valid expression']);
  assert.deepEqual(msgs({ pattern: 5 }, 'a'), []);
});

test('formats: each accepts its good values and refuses its bad ones; an unknown format asserts nothing', () => {
  const fm = (format: string, v: unknown) => msgs({ type: 'string', format }, v);
  for (const [format, good, bad] of [
    ['email', ['a@b.co', 'x.y+z@sub.example.org'], ['a@b', '@b.co', 'a@.co', 'a b@c.de', 'a@b c.de', 'a@@b.co', '', 'a@b.' + 'c'.repeat(260)]],
    ['uuid', ['00000000-0000-4000-8000-000000000000', 'ABCDEF01-2345-6789-ABCD-EF0123456789'], ['0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-00000000000g', '00000000-0000-4000-8000-0000000000000', 'x00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000x']],
    ['uri', ['https://example.com/a?b=c', 'mailto:a@b.co', 'urn:isbn:123', 'a+b-c.d://x'], ['example.com', '/relative', '://x', '1http://x', 'http://a b', 'http://', '']],
    ['ipv4', ['0.0.0.0', '255.255.255.255', '192.168.1.1', '10.0.0.9', '1.2.3.4'], ['256.1.1.1', '1.2.3', '1.2.3.4.5', '1.2.3.-4', 'a.b.c.d', '1.2.3.256', ' 1.2.3.4', '1.2.3.4 ', '300.1.1.1', '1.2.3.999']],
  ] as const) {
    for (const g of good) assert.deepEqual(fm(format, g), [], `${format} ${g}`);
    for (const b of bad) assert.deepEqual(fm(format, b), [` must be a valid ${format}`], `${format} ${b}`);
  }
  assert.deepEqual(fm('email', 'a@' + 'b'.repeat(240) + '.co'), []);
  assert.deepEqual(fm('email', 'a@' + 'b'.repeat(252) + '.co'), [' must be a valid email']);
  assert.deepEqual(fm('made-up', 'whatever'), []);
  assert.deepEqual(fm('constructor', 'whatever'), []);
  assert.deepEqual(fm('toString', 'whatever'), []);
  assert.deepEqual(msgs({ format: 'email' }, 5), []);
  assert.deepEqual(msgs({ type: 'string', format: 5 }, 'x'), []);
});

test('date-time needs a T, a zone and a real moment; fractional seconds are allowed', () => {
  const dt = (s: string) => msgs({ type: 'string', format: 'date-time' }, s);
  assert.deepEqual(dt('2026-01-01T10:00:00.123456789Z'), []);
  assert.deepEqual(dt('2026-01-01T10:00:00-23:59'), []);
  assert.deepEqual(dt('2026-01-01T10:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-01T10:00:00.Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-01T10:00:00+0530'), [' must be a valid date-time']);
  assert.deepEqual(dt('x2026-01-01T10:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-01T10:00:00Zx'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-1-01T10:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-31T00:00:00Z'), []);
  assert.deepEqual(dt('2026-01-32T00:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-12-31T23:59:59Z'), []);
  assert.deepEqual(dt('2026-06-30T12:00:00Z'), []);
  assert.deepEqual(dt('2026-06-31T12:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-09-31T12:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-11-31T12:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-04-30T12:00:00Z'), []);
  assert.deepEqual(dt('1900-02-29T12:00:00Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2000-02-29T12:00:00Z'), []);
  assert.deepEqual(dt('2026-01-01T00:00:00+00:00'), []);
  assert.deepEqual(dt('2026-01-01T23:59:59+23:59'), []);
  assert.deepEqual(dt('2026-12-01T00:00:00Z'), []);
  assert.deepEqual(dt('2026-01-01T23:00:60Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-01T22:59:60Z'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-01T23:59:60+00:00'), []);
  assert.deepEqual(dt('2026-01-01T23:59:60+01:00'), [' must be a valid date-time']);
  assert.deepEqual(dt('2026-01-01T01:59:60+02:00'), []);
  assert.deepEqual(dt('2026-01-01T23:59:60-01:00'), [' must be a valid date-time']);
});

test('number limits: inclusive and exclusive bounds, at the bound and either side', () => {
  assert.deepEqual(msgs({ minimum: 5 }, 4.9), [' must be at least 5']);
  assert.deepEqual(msgs({ minimum: 5 }, 5), []);
  assert.deepEqual(msgs({ maximum: 5 }, 5.1), [' must be at most 5']);
  assert.deepEqual(msgs({ maximum: 5 }, 5), []);
  assert.deepEqual(msgs({ exclusiveMinimum: 5 }, 5), [' must be more than 5']);
  assert.deepEqual(msgs({ exclusiveMinimum: 5 }, 5.1), []);
  assert.deepEqual(msgs({ exclusiveMaximum: 5 }, 5), [' must be less than 5']);
  assert.deepEqual(msgs({ exclusiveMaximum: 5 }, 4.9), []);
  assert.deepEqual(msgs({ minimum: 0, maximum: 0 }, 0), []);
  assert.deepEqual(msgs({ minimum: 0 }, '-5'), []);
  assert.deepEqual(msgs({ minimum: '5' }, 1), []);
  assert.deepEqual(msgs({ multipleOf: 0 }, 7), []);
  assert.deepEqual(msgs({ multipleOf: -2 }, 7), []);
  assert.deepEqual(msgs({ multipleOf: 2 }, 'x'), []);
  assert.deepEqual(msgs({ multipleOf: 2 }, -4), []);
  assert.deepEqual(msgs({ multipleOf: 2 }, -3), [' must be a multiple of 2']);
  assert.deepEqual(msgs({ multipleOf: 0.0001 }, 0.0003), []);
});

test('array limits, uniqueItems and items carry the index in the path', () => {
  assert.deepEqual(msgs({ minItems: 2 }, [1]), [' must have at least 2 items']);
  assert.deepEqual(msgs({ minItems: 2 }, [1, 2]), []);
  assert.deepEqual(msgs({ maxItems: 2 }, [1, 2, 3]), [' must have at most 2 items']);
  assert.deepEqual(msgs({ maxItems: 2 }, [1, 2]), []);
  assert.deepEqual(msgs({ uniqueItems: true }, [1, 2, 1]), [' items must be unique']);
  assert.deepEqual(msgs({ uniqueItems: true }, [1, 2, 3]), []);
  assert.deepEqual(msgs({ uniqueItems: true }, [{ a: 1 }, { a: 1 }]), [' items must be unique']);
  assert.deepEqual(msgs({ uniqueItems: true }, [[1], [1]]), [' items must be unique']);
  assert.deepEqual(msgs({ uniqueItems: true }, [[1], [2]]), []);
  assert.deepEqual(msgs({ uniqueItems: true }, [{ a: 1 }, { a: 2 }]), []);
  assert.deepEqual(msgs({ uniqueItems: true }, ['1', 1]), []);
  assert.deepEqual(msgs({ uniqueItems: true }, [null, 0]), []);
  assert.deepEqual(msgs({ uniqueItems: true }, [1, true]), []);
  assert.deepEqual(msgs({ uniqueItems: false }, [1, 1]), []);
  assert.deepEqual(msgs({ items: { type: 'integer' } }, [1, 'a', 2, 'b']), ['/1 must be integer, not string', '/3 must be integer, not string']);
  assert.deepEqual(validateValue({ items: { type: 'integer' } }, ['a'], undefined, '/x'), [{ path: '/x/0', message: 'must be integer, not string' }]);
  assert.deepEqual(msgs({ items: { items: { type: 'integer' } } }, [[1], ['a']]), ['/1/0 must be integer, not string']);
  assert.deepEqual(msgs({ minItems: 1 }, 'x'), []);
  assert.deepEqual(msgs({ items: { type: 'integer' } }, 'x'), []);
});

test('objects: required, properties, additionalProperties, with paths', () => {
  const s = { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'string' } }, required: ['a'] };
  assert.deepEqual(msgs(s, { a: 1 }), []);
  assert.deepEqual(msgs(s, { b: 'x' }), ['/a is required']);
  assert.deepEqual(msgs(s, { a: 'x', b: 2 }), ['/a must be integer, not string', '/b must be string, not number']);
  assert.deepEqual(msgs(s, { a: 1, z: 1 }), []);
  assert.deepEqual(msgs({ ...s, additionalProperties: false }, { a: 1, z: 1 }), ['/z is not allowed here']);
  assert.deepEqual(msgs({ ...s, additionalProperties: true }, { a: 1, z: 1 }), []);
  assert.deepEqual(msgs({ ...s, additionalProperties: { type: 'string' } }, { a: 1, z: 1, y: 'ok' }), ['/z must be string, not number']);
  assert.deepEqual(msgs({ ...s, additionalProperties: { type: 'string' } }, { a: 1, b: 'x' }), []);
  assert.deepEqual(msgs({ required: ['__proto__', 'toString'] }, {}), ['/__proto__ is required', '/toString is required']);
  assert.deepEqual(msgs({ required: ['toString'] }, { toString: 1 }), []);
  assert.deepEqual(msgs({ properties: { toString: { type: 'string' } } }, { toString: 1 }), ['/toString must be string, not number']);
  assert.deepEqual(msgs({ properties: { a: { type: 'string' } } }, { constructor: 1 }), []);
  assert.deepEqual(msgs({ additionalProperties: false }, { constructor: 1 }), ['/constructor is not allowed here']);
  assert.deepEqual(msgs({ required: ['a'] }, 'x'), []);
  assert.deepEqual(msgs({ required: 'a' }, {}), []);
  assert.deepEqual(msgs({ properties: 'a', additionalProperties: false }, { a: 1 }), ['/a is not allowed here']);
  assert.deepEqual(msgs({ type: 'object', properties: { a: { type: 'object', required: ['b'] } } }, { a: {} }), ['/a/b is required']);
  assert.deepEqual(validateValue({ required: ['a'] }, {}, undefined, '/p'), [{ path: '/p/a', message: 'is required' }]);
});

test('allOf, anyOf, oneOf and not combine as the spec says', () => {
  assert.deepEqual(msgs({ allOf: [{ type: 'string' }, { minLength: 3 }] }, 'ab'), [' must be at least 3 characters']);
  assert.deepEqual(msgs({ allOf: [{ type: 'string' }, { minLength: 3 }] }, 5), [' must be string, not number']);
  assert.deepEqual(msgs({ allOf: [{ minLength: 3 }, { maxLength: 5 }] }, 'abcdefg'), [' must be at most 5 characters']);
  assert.deepEqual(msgs({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, true), [' must match at least one of the allowed shapes']);
  assert.deepEqual(msgs({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, 3), []);
  assert.deepEqual(msgs({ anyOf: [{ type: 'string' }, { type: 'string' }] }, 'x'), []);
  assert.deepEqual(msgs({ oneOf: [{ type: 'string' }, { type: 'integer' }] }, true), [' must match one of the allowed shapes']);
  assert.deepEqual(msgs({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 3), [' matches 2 of the allowed shapes; it must match exactly one']);
  assert.deepEqual(msgs({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 3.5), []);
  assert.deepEqual(msgs({ oneOf: [{ type: 'string' }, { type: 'integer' }] }, 'x'), []);
  assert.deepEqual(msgs({ not: { type: 'string' } }, 'x'), [' must not match the excluded shape']);
  assert.deepEqual(msgs({ not: { type: 'string' } }, 1), []);
  assert.deepEqual(msgs({ not: false }, 1), []);
  assert.deepEqual(msgs({ anyOf: [false, true] }, 1), []);
  assert.deepEqual(msgs({ type: 'object', properties: { a: { oneOf: [{ type: 'string' }, { type: 'integer' }] } } }, { a: null }), ['/a must match one of the allowed shapes']);
});

test('references: resolved, missing, and chased no further than 40 levels', () => {
  const r = (n: string) => (n === '#/a' ? { type: 'integer' } : n === '#/loop' ? { $ref: '#/loop' } : n === '#/deep' ? { $ref: '#/a' } : undefined);
  assert.deepEqual(msgs({ $ref: '#/a' }, 'x', r), [' must be integer, not string']);
  assert.deepEqual(msgs({ $ref: '#/deep' }, 'x', r), [' must be integer, not string']);
  assert.deepEqual(msgs({ $ref: '#/nope' }, 'x', r), [' the reference #/nope does not exist']);
  assert.deepEqual(msgs({ $ref: '#/loop' }, 'x', r), [' the schema nests too deeply to check']);
  assert.deepEqual(msgs({ type: 'object', properties: { a: { $ref: '#/a' } } }, { a: 'x' }, r), ['/a must be integer, not string']);
  assert.deepEqual(msgs({ $ref: 5 }, 'x', r), []);
  assert.deepEqual(msgs({ $ref: '#/a' }, 1), [' the reference #/a does not exist']);
  let deep: unknown = { type: 'string' };
  for (let i = 0; i < 40; i++) deep = { allOf: [deep] };
  assert.deepEqual(msgs(deep, 'x'), []);
  assert.deepEqual(msgs({ allOf: [deep] }, 'x'), [' the schema nests too deeply to check']);
});

// ---- exampleFor: the simplest valid value, by the order the keywords are tried.

test('exampleFor prefers example, then examples, default, const, enum, in that order', () => {
  assert.equal(exampleFor({ type: 'string', example: 'e', examples: ['x'], default: 'd', const: 'c', enum: ['n'] }), 'e');
  assert.equal(exampleFor({ type: 'string', examples: ['x', 'y'], default: 'd', const: 'c', enum: ['n'] }), 'x');
  assert.equal(exampleFor({ type: 'string', examples: [], default: 'd', const: 'c' }), 'd');
  assert.equal(exampleFor({ type: 'string', default: 'd', const: 'c', enum: ['n'] }), 'd');
  assert.equal(exampleFor({ type: 'string', const: 'c', enum: ['n'] }), 'c');
  assert.equal(exampleFor({ type: 'string', enum: ['n', 'm'] }), 'n');
  assert.equal(exampleFor({ type: 'string', enum: [] }), 'string');
  assert.equal(exampleFor({ example: null }), null);
  assert.equal(exampleFor({ default: 0 }), 0);
  assert.equal(exampleFor({ const: null }), null);
  assert.equal(exampleFor(true), null);
  assert.equal(exampleFor(false), null);
});

test('exampleFor follows refs, allOf, oneOf and anyOf', () => {
  const r = (n: string) => (n === '#/a' ? { type: 'integer', minimum: 7 } : n === '#/o' ? { type: 'object', properties: { x: { type: 'integer' } } } : undefined);
  assert.equal(exampleFor({ $ref: '#/a' }, r), 7);
  assert.equal(exampleFor({ $ref: '#/nope' }, r), null);
  assert.deepEqual(exampleFor({ allOf: [{ $ref: '#/o' }, { type: 'object', properties: { y: { type: 'string' } } }] }, r), { x: 0, y: 'string' });
  assert.equal(exampleFor({ allOf: [{ type: 'string' }, { minLength: 3 }] }), 'string');
  assert.equal(exampleFor({ oneOf: [{ type: 'integer', minimum: 3 }, { type: 'string' }] }), 3);
  assert.equal(exampleFor({ anyOf: [{ type: 'boolean' }, { type: 'string' }] }), true);
  assert.equal(exampleFor({ oneOf: [] }), null);
  assert.equal(exampleFor({ anyOf: [], type: 'boolean' }), true);
  assert.equal(exampleFor({ oneOf: [{ type: 'string' }], anyOf: [{ type: 'boolean' }] }), 'string');
  assert.equal(exampleFor({ $ref: '#/a', example: 99 }, r), 99);
});

test('exampleFor by type: strings, formats, lengths', () => {
  assert.equal(exampleFor({ type: 'string' }), 'string');
  assert.equal(exampleFor({ type: 'string', format: 'date-time' }), '2026-01-01T00:00:00Z');
  assert.equal(exampleFor({ type: 'string', format: 'date' }), '2026-01-01');
  assert.equal(exampleFor({ type: 'string', format: 'email' }), 'user@example.com');
  assert.equal(exampleFor({ type: 'string', format: 'uuid' }), '00000000-0000-4000-8000-000000000000');
  assert.equal(exampleFor({ type: 'string', format: 'uri' }), 'https://example.com/');
  assert.equal(exampleFor({ type: 'string', format: 'ipv4' }), '192.0.2.1');
  assert.equal(exampleFor({ type: 'string', format: 'unknown' }), 'string');
  assert.equal(exampleFor({ type: 'string', format: 5 }), 'string');
  assert.equal(exampleFor({ type: 'string', minLength: 8 }), 'stringaa');
  assert.equal(exampleFor({ type: 'string', minLength: 6 }), 'string');
  assert.equal(exampleFor({ type: 'string', minLength: 3, maxLength: 3 }), 'str');
  assert.equal(exampleFor({ type: 'string', maxLength: 2 }), 'st');
  assert.equal(exampleFor({ type: 'string', maxLength: 0 }), '');
  assert.equal(exampleFor({ type: 'string', maxLength: 100 }), 'string');
  assert.equal(exampleFor({ type: ['null', 'string'] }), 'string');
  assert.equal(exampleFor({ type: ['null'] }), null);
  assert.equal(exampleFor({ type: ['null', 'integer', 'string'] }), 0);
});

test('exampleFor by type: numbers', () => {
  assert.equal(exampleFor({ type: 'integer' }), 0);
  assert.equal(exampleFor({ type: 'number' }), 0);
  assert.equal(exampleFor({ type: 'integer', minimum: 5 }), 5);
  assert.equal(exampleFor({ type: 'integer', minimum: -5 }), -5);
  assert.equal(exampleFor({ type: 'integer', maximum: -2 }), -2);
  assert.equal(exampleFor({ type: 'integer', maximum: 9 }), 0);
  assert.equal(exampleFor({ type: 'integer', exclusiveMinimum: 5 }), 6);
  assert.equal(exampleFor({ type: 'number', exclusiveMinimum: 0.5 }), 1.5);
  assert.equal(exampleFor({ type: 'integer', minimum: 5, exclusiveMinimum: 50 }), 5);
  assert.equal(exampleFor({ type: 'integer', minimum: 5, maximum: 3 }), 3);
  assert.equal(exampleFor({ type: 'integer', multipleOf: 5, minimum: 3 }), 5);
  assert.equal(exampleFor({ type: 'number', multipleOf: 0.25, minimum: 0.3 }), 0.5);
  assert.equal(exampleFor({ type: 'integer', multipleOf: 0 }), 0);
  assert.equal(exampleFor({ type: 'integer', multipleOf: -3, minimum: 2 }), 2);
  assert.equal(exampleFor({ type: 'number', minimum: 1.5 }), 1.5);
  assert.equal(exampleFor({ type: 'number', exclusiveMaximum: 10 }), 0);
  assert.equal(exampleFor({ type: 'number', exclusiveMaximum: 0.5 }), 0);
  assert.equal(exampleFor({ type: 'number', exclusiveMaximum: 0 }), -1);
  assert.equal(exampleFor({ type: 'integer', exclusiveMaximum: 0.5 }), 0);
  assert.equal(exampleFor({ type: 'integer', exclusiveMaximum: 0.5, exclusiveMinimum: -3 }), -2);
});

test('exampleFor by type: booleans, null, arrays and objects', () => {
  assert.equal(exampleFor({ type: 'boolean' }), true);
  assert.equal(exampleFor({ type: 'null' }), null);
  assert.equal(exampleFor({ type: 'wat' }), null);
  assert.equal(exampleFor({}), null);
  assert.deepEqual(exampleFor({ type: 'array' }), []);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'integer' } }), [0]);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'integer' }, minItems: 3 }), [0, 0, 0]);
  assert.deepEqual(exampleFor({ type: 'array', minItems: 2 }), [null, null]);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'integer' }, minItems: 0 }), [0]);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'string' }, uniqueItems: true, minItems: 2 }), ['string', 'string1']);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'integer' }, uniqueItems: true, minItems: 3 }), [0, 1, 2]);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'boolean' }, uniqueItems: true, minItems: 2 }), [true, true]);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'string' }, minItems: 2 }), ['string', 'string']);
  assert.deepEqual(exampleFor({ type: 'array', items: { type: 'string' }, uniqueItems: false, minItems: 2 }), ['string', 'string']);
  assert.deepEqual(exampleFor({ type: 'object' }), {});
  assert.deepEqual(exampleFor({ properties: { a: { type: 'string' } } }), { a: 'string' });
  assert.deepEqual(exampleFor({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'object', properties: { c: { type: 'boolean' } } } } }), { a: 'string', b: { c: true } });
  assert.deepEqual(exampleFor({ type: 'object', properties: 'x' }), {});
  assert.deepEqual(exampleFor({ properties: 'x' }), null);
});

test('exampleFor gives up on schemas nested deeper than six levels', () => {
  let s: unknown = { type: 'string' };
  for (let i = 0; i < 6; i++) s = { type: 'array', items: s };
  assert.deepEqual(exampleFor(s as never), [[[[[['string']]]]]]);
  assert.deepEqual(exampleFor({ type: 'array', items: s } as never), [[[[[[[null]]]]]]]);
  const r = (n: string) => (n === '#/self' ? { $ref: '#/self' } : undefined);
  assert.equal(exampleFor({ $ref: '#/self' }, r), null);
});

test('a path parameter supplied by a reference to components.parameters counts', () => {
  const d = doc({ '/a/{id}': { get: { operationId: 'a', parameters: [{ $ref: '#/components/parameters/Id' }], responses: OK200 } }, '/b/{other}': { get: { operationId: 'b', parameters: [{ $ref: '#/components/parameters/Id' }], responses: OK200 } } }, { components: { parameters: { Id: { name: 'id', in: 'path', required: true, schema: { type: 'string' } } } } });
  assert.deepEqual(errs(d), ['/paths/~1b~1{other}/get/parameters the path has {other} but no path parameter "other" is declared', '/paths/~1b~1{other}/get/parameters the path parameter "id" is not in the path']);
  const bad = doc({ '/a': { get: { operationId: 'a', parameters: [{ $ref: '#/components/parameters/Nope' }, { $ref: '#/components/schemas/X' }, { $ref: 'http://x/y' }], responses: OK200 } } });
  assert.deepEqual(errs(bad), ['/paths/~1a/get/parameters/0 the reference #/components/parameters/Nope does not exist', '/paths/~1a/get/parameters/1 the reference #/components/schemas/X is not a parameter reference', '/paths/~1a/get/parameters/2 the reference http://x/y is not inside this document']);
});

// ---- build(): the whole document for a route that uses every declaration, so each one is carried over exactly.

const everything = () =>
  build({
    info: { title: 'T', version: '2.0.0', description: 'D' },
    servers: [{ url: 'https://a.example', description: 'prod' }],
    tags: [{ name: 'users', description: 'U' }],
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, oauth: { type: 'oauth2', flows: {} } },
    security: ['bearer'],
    schemas: { Thing: obj({ a: str() }, { required: ['a'] }) },
    problems: [404, 418],
    routes: [
      { method: 'put', path: '/things/{id}', operationId: 'putThing', summary: 'S', description: 'Dd', tags: ['users'], pathParams: { id: str() },
        query: { q: { schema: str(), required: true, description: 'Q', deprecated: true, example: 'z' }, r: { schema: int() } },
        headers: { 'X-H': { schema: str(), required: true, description: 'H', example: 'h' }, 'X-I': { schema: str() } },
        body: { schema: ref('Thing'), required: false, contentType: 'application/xml', example: { a: 'x' } },
        responses: { '200': { description: 'ok', schema: ref('Thing'), contentType: 'application/vnd.x+json', example: { a: 'y' }, headers: { ETag: { schema: str(), description: 'E', required: true }, Z: { schema: str() } } }, '204': { description: 'none' } },
        security: [{ name: 'oauth', scopes: ['r', 'w'] }, 'bearer'], deprecated: true, extensions: { 'x-a': 1, 'y-b': 2 } },
      { method: 'get', path: '/open', operationId: 'open', security: 'none', responses: { '200': { description: 'ok' } } },
    ],
  });

test('build carries every declaration into the document, and nothing that was not declared', () => {
  assert.deepEqual(everything(), {"openapi":"3.1.0","info":{"title":"T","version":"2.0.0","description":"D"},"servers":[{"url":"https://a.example","description":"prod"}],"paths":{"/things/{id}":{"put":{"operationId":"putThing","summary":"S","description":"Dd","tags":["users"],"parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"string"}},{"name":"q","in":"query","required":true,"description":"Q","deprecated":true,"schema":{"type":"string"},"example":"z"},{"name":"r","in":"query","schema":{"type":"integer"}},{"name":"X-H","in":"header","required":true,"description":"H","schema":{"type":"string"},"example":"h"},{"name":"X-I","in":"header","schema":{"type":"string"}}],"requestBody":{"required":false,"content":{"application/xml":{"schema":{"$ref":"#/components/schemas/Thing"},"example":{"a":"x"}}}},"responses":{"200":{"description":"ok","headers":{"ETag":{"description":"E","required":true,"schema":{"type":"string"}},"Z":{"schema":{"type":"string"}}},"content":{"application/vnd.x+json":{"schema":{"$ref":"#/components/schemas/Thing"},"example":{"a":"y"}}}},"204":{"description":"none"},"404":{"description":"Not found","content":{"application/problem+json":{"schema":{"$ref":"#/components/schemas/Problem"}}}},"418":{"description":"Error 418","content":{"application/problem+json":{"schema":{"$ref":"#/components/schemas/Problem"}}}}},"security":[{"oauth":["r","w"]},{"bearer":[]}],"deprecated":true,"x-a":1}},"/open":{"get":{"operationId":"open","responses":{"200":{"description":"ok"},"404":{"description":"Not found","content":{"application/problem+json":{"schema":{"$ref":"#/components/schemas/Problem"}}}},"418":{"description":"Error 418","content":{"application/problem+json":{"schema":{"$ref":"#/components/schemas/Problem"}}}}},"security":[]}}},"components":{"schemas":{"Thing":{"type":"object","properties":{"a":{"type":"string"}},"required":["a"],"additionalProperties":false},"Problem":{"type":"object","properties":{"type":{"type":"string","format":"uri-reference","description":"A URI naming the kind of problem."},"title":{"type":"string"},"status":{"type":"integer","minimum":100,"maximum":599},"detail":{"type":"string"},"instance":{"type":"string"}},"required":["title","status"],"additionalProperties":true}},"securitySchemes":{"bearer":{"type":"http","scheme":"bearer"},"oauth":{"type":"oauth2","flows":{}}}},"security":[{"bearer":[]}],"tags":[{"name":"users","description":"U"}]});
});

test('build: info.version falls back to the latest apiver version, and an apiver document lists its versions', () => {
  const v = new Versions('2025-01-01', [{ version: '2026-01-01', description: 'x', down: (b) => b }], { notes: 'https://n' });
  const d = build({ info: { title: 'T' }, routes: [{ method: 'get', path: '/a', operationId: 'a', responses: { '200': { description: 'ok' } } }], versions: v });
  assert.deepEqual(d, {"openapi":"3.1.0","info":{"title":"T","version":"2026-01-01","x-api-versions":["2025-01-01","2026-01-01"],"x-api-notes":"https://n"},"paths":{"/a":{"get":{"operationId":"a","parameters":[{"$ref":"#/components/parameters/ApiVersion"}],"responses":{"200":{"description":"ok"}}}}},"components":{"schemas":{},"parameters":{"ApiVersion":{"name":"API-Version","in":"header","required":false,"description":"The API version to answer at; the latest, 2026-01-01, if left out.","schema":{"type":"string","enum":["2025-01-01","2026-01-01"]}}}}});
  assert.deepEqual(build({ info: { title: 'T', version: '1' }, routes: [] }), { openapi: '3.1.0', info: { title: 'T', version: '1' }, paths: {}, components: { schemas: {} } });
});

test('build lists every problem it finds, once each, in the order found', () => {
  assert.throws(
    () => build({ info: { title: 'T' }, routes: [
      { method: 'fetch' as never, path: 'x', operationId: 'a', responses: { '200': { description: 'ok' } } },
      { method: 'get', path: '/dup', operationId: 'b', responses: { '200': { description: 'ok' } } },
      { method: 'get', path: '/dup', operationId: 'c', responses: { '200': { description: 'ok' } } },
      { method: 'get', path: '/t/{a}/{b}', operationId: 'd', pathParams: { a: str(), z: str() }, responses: { '200': { description: 'ok' } } },
    ] }),
    (e: unknown) => {
      assert.ok(e instanceof InvalidApi);
      assert.equal(e.name, 'InvalidApi');
      assert.deepEqual(e.problems, ["info.version is required: give a version or pass apiver versions","FETCH x: \"fetch\" is not an HTTP method OpenAPI knows","FETCH x: the path must start with /","GET /dup: declared twice","GET /t/{a}/{b}: the path has {b} but no pathParams entry for it","GET /t/{a}/{b}: pathParams \"z\" is not in the path","/info/version: is required","/paths/x: a path must start with /","/paths/x/fetch: \"fetch\" is not an HTTP method","/paths/~1t~1{a}~1{b}/get/parameters: the path has {b} but no path parameter \"b\" is declared"]);
      assert.equal(e.message, 'the API declaration has 10 problems:\n- ' + e.problems.join('\n- '));
      return true;
    },
  );
  assert.equal(new InvalidApi(['one']).message, 'the API declaration has 1 problem:\n- one');
  assert.throws(() => build({ info: { title: 'T', version: '1' }, routes: [{ method: 'get', path: '/a', operationId: 'a', responses: { '200': { description: 'ok' } } }, { method: 'get', path: '/b', operationId: 'a', responses: { '200': { description: 'ok' } } }] }), (e: unknown) => e instanceof InvalidApi && e.problems.length === 2 && e.problems[0] === 'GET /b: the operationId "a" is already used by GET /a' && e.problems[1] === '/paths/~1b/get/operationId: "a" is also used by /paths/~1a/get');
});

// ---- check(): one document that breaks every rule, and the exact findings.

const broken = (): OpenApiDocument => ({openapi:'3.0.1',info:{title:'',version:''},servers:[{url:'u'},{}],
 security:[{ghost:[]}],
 components:{securitySchemes:{ok:{type:'http',scheme:'basic'}},parameters:{P:{name:'p',in:'query',schema:{type:'string'}}},schemas:{
  A:{type:'object',properties:{n:{nullable:true,type:'string'},r:{$ref:'#/components/schemas/Missing'},e:{$ref:'http://x/y'},w:{$ref:'#/definitions/z'},pp:{$ref:'#/components/parameters/Nope'},q:{$ref:'#/components/parameters/P'}},patternProperties:{'^a':{type:'strng'}},allOf:[{$ref:'#/components/schemas/B'}],anyOf:[{exclusiveMinimum:true}],oneOf:[{items:[]}],prefixItems:[{type:[]}],not:{type:5},if:{nullable:1},then:{nullable:1},else:{nullable:1},contains:{nullable:1},propertyNames:{nullable:1},additionalProperties:{nullable:1},items:{nullable:1}},
  B:{type:'string'},Orphan:{type:'string'},'bad name':{type:'string'}}},
 paths:{'nopath':{get:{responses:{'200':{description:'d'}}}},
  '/x/{id}':{parameters:[{name:'a',in:'query',schema:{}},{name:'a',in:'query',schema:{}}],summary:'s',description:'d',servers:[],'x-foo':1,
   get:{operationId:'dupe',requestBody:{content:{'a/b':{schema:{type:'string'},example:3}}},parameters:[{name:'id',in:'cookie',required:false,schema:{type:'string'}},{name:'h',in:'nowhere',schema:{}},{name:'ghost',in:'path',required:true,schema:{}},{$ref:'#/components/parameters/P'}],
    responses:{'200':{description:'d',content:{'application/json':{schema:{type:'integer'},example:'s'}}},'204':{description:'d',content:{}},'299':{},'6xx':{description:'d'},'2XX':{description:'d'}},security:[{nope:[]}]},
   post:{operationId:'dupe',responses:{'404':{description:'d'}}},
   fetch:{}, delete:{requestBody:{content:{'a/b':{}}},responses:{'200':{description:'d'}}}, head:{responses:{}}}}}) as never;

test('check reports every rule that a broken document breaks, with JSON pointers, in a stable order', () => {
  const r = check(broken());
  assert.deepEqual(r.errors.map((e) => `${e.path} :: ${e.message}`), ["/openapi :: must be 3.1.x, not \"3.0.1\"","/info/title :: is required","/info/version :: is required","/components/schemas/A/properties/n :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/properties/r :: the reference #/components/schemas/Missing does not exist","/components/schemas/A/properties/e :: the reference http://x/y is not inside this document","/components/schemas/A/properties/w :: the reference #/definitions/z is not a schema reference","/components/schemas/A/properties/pp :: the reference #/components/parameters/Nope is not a schema reference","/components/schemas/A/properties/q :: the reference #/components/parameters/P is not a schema reference","/components/schemas/A/patternProperties/^a :: the type \"strng\" is not a JSON Schema type","/components/schemas/A/anyOf/0 :: \"exclusiveMinimum\" must be a number in 3.1 (a true/false flag is OpenAPI 3.0)","/components/schemas/A/oneOf/0 :: items must be a schema, not a list","/components/schemas/A/prefixItems/0 :: type must be a type name or a non-empty list of them","/components/schemas/A/not :: type must be a type name or a non-empty list of them","/components/schemas/A/if :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/then :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/else :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/contains :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/propertyNames :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/additionalProperties :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/A/items :: \"nullable\" is OpenAPI 3.0; in 3.1 use a type list such as [\"string\",\"null\"]","/components/schemas/bad name :: the name may only have letters, digits, . - and _","/servers/1/url :: is required","/security :: the security scheme \"ghost\" is not declared in components.securitySchemes","/paths/nopath :: a path must start with /","/paths/~1x~1{id}/parameters/1 :: the query parameter \"a\" is declared twice","/paths/~1x~1{id}/get/parameters/1/in :: must be path, query, header or cookie","/paths/~1x~1{id}/get/parameters :: the path has {id} but no path parameter \"id\" is declared","/paths/~1x~1{id}/get/parameters :: the path parameter \"ghost\" is not in the path","/paths/~1x~1{id}/get/requestBody/content/a~1b/example :: the example must be string, not number","/paths/~1x~1{id}/get/responses/200/content/application~1json/example :: the example must be integer, not string","/paths/~1x~1{id}/get/responses/204/content :: a 204 response has no body","/paths/~1x~1{id}/get/responses/299/description :: is required","/paths/~1x~1{id}/get/responses/6xx :: \"6xx\" is not a status code, a range like 2XX, or default","/paths/~1x~1{id}/get/security :: the security scheme \"nope\" is not declared in components.securitySchemes","/paths/~1x~1{id}/post/operationId :: \"dupe\" is also used by /paths/~1x~1{id}/get","/paths/~1x~1{id}/post/parameters :: the path has {id} but no path parameter \"id\" is declared","/paths/~1x~1{id}/fetch :: \"fetch\" is not an HTTP method","/paths/~1x~1{id}/delete/parameters :: the path has {id} but no path parameter \"id\" is declared","/paths/~1x~1{id}/head/parameters :: the path has {id} but no path parameter \"id\" is declared","/paths/~1x~1{id}/head/responses :: an operation needs at least one response"]);
  assert.deepEqual(r.warnings.map((e) => `${e.path} :: ${e.message}`), ["/paths/nopath/get/operationId :: an operationId lets generated clients name this operation","/paths/~1x~1{id}/get/requestBody :: a request body on GET has no defined meaning","/paths/~1x~1{id}/post/responses :: no success response is declared","/paths/~1x~1{id}/delete/operationId :: an operationId lets generated clients name this operation","/paths/~1x~1{id}/delete/requestBody :: a request body on DELETE has no defined meaning","/paths/~1x~1{id}/head/operationId :: an operationId lets generated clients name this operation","/components/schemas/A :: is never referenced","/components/schemas/Orphan :: is never referenced","/components/schemas/bad name :: is never referenced"]);
});

// ---- diff(): every schema rule, in both directions, with severity, rule, place and words.

const schemaDoc = (schema: unknown, dir: 'request' | 'response'): OpenApiDocument => ({
  openapi: '3.1.0',
  info: { title: 't', version: '1' },
  components: { schemas: {} },
  paths: { '/a': { post: { operationId: 'a', ...(dir === 'request' ? { requestBody: { content: { 'application/json': { schema } } } } : {}), responses: { '200': { description: 'd', ...(dir === 'response' ? { content: { 'application/json': { schema } } } : {}) } } } } },
} as never);
const changes = (a: unknown, b: unknown, dir: 'request' | 'response') => diff(schemaDoc(a, dir), schemaDoc(b, dir)).map((c) => `${c.severity}|${c.rule}|${c.where}|${c.message}`);

test('diff of one schema, rule by rule: what breaks a client that sends it and what breaks one that reads it', () => {
  const table: [string, unknown, unknown, string[], string[]][] = [
    ["type widen",{"type":"string"},{"type":["string","null"]},["non-breaking|type-widened|POST /a body/application/json|null is now allowed (was string)"],["breaking|type-widened|POST /a 200/application/json|null is now allowed (was string)"]],
    ["type widen int->number",{"type":"integer"},{"type":"number"},["non-breaking|type-widened|POST /a body/application/json|number is now allowed (was integer)"],["breaking|type-widened|POST /a 200/application/json|number is now allowed (was integer)"]],
    ["type narrow",{"type":["string","null"]},{"type":"string"},["breaking|type-narrowed|POST /a body/application/json|null is no longer allowed (was null or string)"],["non-breaking|type-narrowed|POST /a 200/application/json|null is no longer allowed (was null or string)"]],
    ["type changed",{"type":"string"},{"type":"integer"},["breaking|type-changed|POST /a body/application/json|the type changed from string to integer"],["breaking|type-changed|POST /a 200/application/json|the type changed from string to integer"]],
    ["type changed2",{"type":"string"},{"type":["integer","null"]},["breaking|type-changed|POST /a body/application/json|the type changed from string to integer or null"],["breaking|type-changed|POST /a 200/application/json|the type changed from string to integer or null"]],
    ["type constrained",{},{"type":"string"},["breaking|type-constrained|POST /a body/application/json|the type is now string"],["non-breaking|type-constrained|POST /a 200/application/json|the type is now string"]],
    ["type unconstrained",{"type":"string"},{},["non-breaking|type-unconstrained|POST /a body/application/json|the type is no longer constrained (was string)"],["breaking|type-unconstrained|POST /a 200/application/json|the type is no longer constrained (was string)"]],
    ["type same order",{"type":["null","string"]},{"type":["string","null"]},[],[]],
    ["enum removed value",{"enum":["a","b"]},{"enum":["a"]},["breaking|enum-value-removed|POST /a body/application/json|\"b\" no longer allowed"],["non-breaking|enum-value-removed|POST /a 200/application/json|\"b\" no longer allowed"]],
    ["enum added value",{"enum":["a"]},{"enum":["a","b"]},["non-breaking|enum-value-added|POST /a body/application/json|\"b\" now accepted"],["breaking|enum-value-added|POST /a 200/application/json|\"b\" now possible; clients must handle new values"]],
    ["enum both",{"enum":["a","b"]},{"enum":["b","c"]},["breaking|enum-value-removed|POST /a body/application/json|\"a\" no longer allowed","non-breaking|enum-value-added|POST /a body/application/json|\"c\" now accepted"],["breaking|enum-value-added|POST /a 200/application/json|\"c\" now possible; clients must handle new values","non-breaking|enum-value-removed|POST /a 200/application/json|\"a\" no longer allowed"]],
    ["enum object same",{"enum":[{"x":1}]},{"enum":[{"x":1}]},[],[]],
    ["enum added",{},{"enum":["a"]},["breaking|enum-added|POST /a body/application/json|the values are now limited to a list"],["non-breaking|enum-added|POST /a 200/application/json|the values are now limited to a list"]],
    ["enum removed",{"enum":["a"]},{},["non-breaking|enum-removed|POST /a body/application/json|the values are no longer limited to a list"],["breaking|enum-removed|POST /a 200/application/json|the values are no longer limited to a list"]],
    ["max tighter",{"maximum":10},{"maximum":5},["breaking|maximum-tightened|POST /a body/application/json|maximum 10 -> 5"],["non-breaking|maximum-tightened|POST /a 200/application/json|maximum 10 -> 5"]],
    ["max looser",{"maximum":5},{"maximum":10},["non-breaking|maximum-loosened|POST /a body/application/json|maximum 5 -> 10"],["breaking|maximum-loosened|POST /a 200/application/json|maximum 5 -> 10"]],
    ["max added",{},{"maximum":5},["breaking|maximum-tightened|POST /a body/application/json|maximum unset -> 5"],["non-breaking|maximum-tightened|POST /a 200/application/json|maximum unset -> 5"]],
    ["max removed",{"maximum":5},{},["non-breaking|maximum-loosened|POST /a body/application/json|maximum 5 -> unset"],["breaking|maximum-loosened|POST /a 200/application/json|maximum 5 -> unset"]],
    ["min tighter",{"minimum":1},{"minimum":5},["breaking|minimum-tightened|POST /a body/application/json|minimum 1 -> 5"],["non-breaking|minimum-tightened|POST /a 200/application/json|minimum 1 -> 5"]],
    ["min looser",{"minimum":5},{"minimum":1},["non-breaking|minimum-loosened|POST /a body/application/json|minimum 5 -> 1"],["breaking|minimum-loosened|POST /a 200/application/json|minimum 5 -> 1"]],
    ["min equal",{"minimum":5},{"minimum":5},[],[]],
    ["exMax",{"exclusiveMaximum":10},{"exclusiveMaximum":5},["breaking|exclusiveMaximum-tightened|POST /a body/application/json|exclusiveMaximum 10 -> 5"],["non-breaking|exclusiveMaximum-tightened|POST /a 200/application/json|exclusiveMaximum 10 -> 5"]],
    ["exMin",{"exclusiveMinimum":1},{"exclusiveMinimum":5},["breaking|exclusiveMinimum-tightened|POST /a body/application/json|exclusiveMinimum 1 -> 5"],["non-breaking|exclusiveMinimum-tightened|POST /a 200/application/json|exclusiveMinimum 1 -> 5"]],
    ["maxLength",{"maxLength":10},{"maxLength":5},["breaking|maxLength-tightened|POST /a body/application/json|maxLength 10 -> 5"],["non-breaking|maxLength-tightened|POST /a 200/application/json|maxLength 10 -> 5"]],
    ["minLength",{"minLength":1},{"minLength":5},["breaking|minLength-tightened|POST /a body/application/json|minLength 1 -> 5"],["non-breaking|minLength-tightened|POST /a 200/application/json|minLength 1 -> 5"]],
    ["maxItems",{"maxItems":10},{"maxItems":5},["breaking|maxItems-tightened|POST /a body/application/json|maxItems 10 -> 5"],["non-breaking|maxItems-tightened|POST /a 200/application/json|maxItems 10 -> 5"]],
    ["minItems",{"minItems":1},{"minItems":5},["breaking|minItems-tightened|POST /a body/application/json|minItems 1 -> 5"],["non-breaking|minItems-tightened|POST /a 200/application/json|minItems 1 -> 5"]],
    ["pattern added",{},{"pattern":"^a"},["breaking|pattern-added|POST /a body/application/json|pattern \"^a\" added"],["non-breaking|pattern-added|POST /a 200/application/json|pattern \"^a\" added"]],
    ["pattern removed",{"pattern":"^a"},{},["non-breaking|pattern-removed|POST /a body/application/json|pattern \"^a\" removed"],["breaking|pattern-removed|POST /a 200/application/json|pattern \"^a\" removed"]],
    ["pattern changed",{"pattern":"^a"},{"pattern":"^b"},["breaking|pattern-changed|POST /a body/application/json|pattern changed from \"^a\" to \"^b\""],["breaking|pattern-changed|POST /a 200/application/json|pattern changed from \"^a\" to \"^b\""]],
    ["format added",{},{"format":"email"},["breaking|format-added|POST /a body/application/json|format \"email\" added"],["non-breaking|format-added|POST /a 200/application/json|format \"email\" added"]],
    ["format removed",{"format":"email"},{},["non-breaking|format-removed|POST /a body/application/json|format \"email\" removed"],["breaking|format-removed|POST /a 200/application/json|format \"email\" removed"]],
    ["format changed",{"format":"email"},{"format":"uri"},["breaking|format-changed|POST /a body/application/json|format changed from \"email\" to \"uri\""],["breaking|format-changed|POST /a 200/application/json|format changed from \"email\" to \"uri\""]],
    ["prop removed",{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}},{"type":"object","properties":{"a":{"type":"string"}}},["warning|property-removed|POST /a body/application/json|\"b\" is no longer accepted"],["breaking|property-removed|POST /a 200/application/json|\"b\" is no longer returned"]],
    ["prop removed closed",{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}},{"type":"object","additionalProperties":false,"properties":{"a":{"type":"string"}}},["breaking|property-removed|POST /a body/application/json|\"b\" is no longer accepted","breaking|additional-properties-closed|POST /a body/application/json|unknown properties are no longer allowed"],["breaking|property-removed|POST /a 200/application/json|\"b\" is no longer returned","non-breaking|additional-properties-closed|POST /a 200/application/json|unknown properties are no longer allowed"]],
    ["prop added",{"type":"object","properties":{"a":{"type":"string"}}},{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}}},["non-breaking|property-added|POST /a body/application/json|\"b\" is accepted"],["non-breaking|property-added|POST /a 200/application/json|\"b\" is now returned"]],
    ["prop added required",{"type":"object","properties":{"a":{"type":"string"}}},{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}},"required":["b"]},["breaking|required-property-added|POST /a body/application/json|\"b\" is now required"],["non-breaking|property-added|POST /a 200/application/json|\"b\" is now returned"]],
    ["now required",{"type":"object","properties":{"a":{"type":"string"}}},{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]},["breaking|property-now-required|POST /a body/application/json|\"a\" is now required"],["non-breaking|property-now-required|POST /a 200/application/json|\"a\" is now required"]],
    ["now optional",{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]},{"type":"object","properties":{"a":{"type":"string"}}},["non-breaking|property-now-optional|POST /a body/application/json|\"a\" is no longer always present"],["breaking|property-now-optional|POST /a 200/application/json|\"a\" is no longer always present"]],
    ["nested type",{"type":"object","properties":{"a":{"type":"object","properties":{"b":{"type":"string"}}}}},{"type":"object","properties":{"a":{"type":"object","properties":{"b":{"type":"integer"}}}}},["breaking|type-changed|POST /a body/application/json/a/b|the type changed from string to integer"],["breaking|type-changed|POST /a 200/application/json/a/b|the type changed from string to integer"]],
    ["addl closed",{"type":"object"},{"type":"object","additionalProperties":false},["breaking|additional-properties-closed|POST /a body/application/json|unknown properties are no longer allowed"],["non-breaking|additional-properties-closed|POST /a 200/application/json|unknown properties are no longer allowed"]],
    ["addl opened",{"type":"object","additionalProperties":false},{"type":"object"},["non-breaking|additional-properties-opened|POST /a body/application/json|unknown properties are now allowed"],["warning|additional-properties-opened|POST /a 200/application/json|unknown properties are now allowed"]],
    ["addl schema vs true",{"type":"object","additionalProperties":{"type":"string"}},{"type":"object","additionalProperties":true},["non-breaking|additional-properties-unconstrained|POST /a body/application/json|unknown properties no longer have to fit a schema"],["warning|additional-properties-unconstrained|POST /a 200/application/json|unknown properties no longer have to fit a schema"]],
    ["items",{"type":"array","items":{"type":"string"}},{"type":"array","items":{"type":"integer"}},["breaking|type-changed|POST /a body/application/json[]|the type changed from string to integer"],["breaking|type-changed|POST /a 200/application/json[]|the type changed from string to integer"]],
    ["oneOf removed",{"oneOf":[{"type":"string"},{"type":"integer"}]},{"oneOf":[{"type":"string"}]},["breaking|oneOf-option-removed|POST /a body/application/json|1 alternative removed"],["non-breaking|oneOf-option-removed|POST /a 200/application/json|1 alternative removed"]],
    ["oneOf added",{"oneOf":[{"type":"string"}]},{"oneOf":[{"type":"string"},{"type":"integer"},{"type":"boolean"}]},["non-breaking|oneOf-option-added|POST /a body/application/json|2 alternatives added"],["breaking|oneOf-option-added|POST /a 200/application/json|2 alternatives added"]],
    ["anyOf removed 2",{"anyOf":[{"type":"string"},{"type":"integer"},{"type":"boolean"}]},{"anyOf":[{"type":"string"}]},["breaking|anyOf-option-removed|POST /a body/application/json|2 alternatives removed"],["non-breaking|anyOf-option-removed|POST /a 200/application/json|2 alternatives removed"]],
    ["allOf merge",{"allOf":[{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]},{"properties":{"b":{"type":"string"}}}]},{"type":"object","properties":{"a":{"type":"string"},"b":{"type":"string"}},"required":["a"]},[],[]],
    ["allOf merge2",{"allOf":[{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]},{"properties":{"b":{"type":"string"}},"required":["b"]}]},{"type":"object","properties":{"a":{"type":"string"}},"required":["a"]},["warning|property-removed|POST /a body/application/json|\"b\" is no longer accepted"],["breaking|property-removed|POST /a 200/application/json|\"b\" is no longer returned"]],
    ["multipleOf added",{},{"multipleOf":5},["breaking|multipleOf-added|POST /a body/application/json|multipleOf 5 added"],["non-breaking|multipleOf-added|POST /a 200/application/json|multipleOf 5 added"]],
    ["multipleOf removed",{"multipleOf":5},{},["non-breaking|multipleOf-removed|POST /a body/application/json|multipleOf 5 removed"],["breaking|multipleOf-removed|POST /a 200/application/json|multipleOf 5 removed"]],
    ["multipleOf changed",{"multipleOf":5},{"multipleOf":10},["breaking|multipleOf-changed|POST /a body/application/json|multipleOf changed from 5 to 10"],["breaking|multipleOf-changed|POST /a 200/application/json|multipleOf changed from 5 to 10"]],
    ["const added",{},{"const":"a"},["breaking|const-added|POST /a body/application/json|const \"a\" added"],["non-breaking|const-added|POST /a 200/application/json|const \"a\" added"]],
    ["const removed",{"const":{"a":[1]}},{},["non-breaking|const-removed|POST /a body/application/json|const {\"a\":[1]} removed"],["breaking|const-removed|POST /a 200/application/json|const {\"a\":[1]} removed"]],
    ["const changed",{"const":"a"},{"const":"b"},["breaking|const-changed|POST /a body/application/json|const changed from \"a\" to \"b\""],["breaking|const-changed|POST /a 200/application/json|const changed from \"a\" to \"b\""]],
    ["const same obj",{"const":{"a":[1]}},{"const":{"a":[1]}},[],[]],
    ["uniqueItems added",{"type":"array"},{"type":"array","uniqueItems":true},["breaking|uniqueItems-added|POST /a body/application/json|items must now be unique"],["non-breaking|uniqueItems-added|POST /a 200/application/json|items must now be unique"]],
    ["uniqueItems removed",{"type":"array","uniqueItems":true},{"type":"array"},["non-breaking|uniqueItems-removed|POST /a body/application/json|items no longer have to be unique"],["breaking|uniqueItems-removed|POST /a 200/application/json|items no longer have to be unique"]],
    ["uniqueItems false->absent",{"type":"array","uniqueItems":false},{"type":"array"},[],[]],
    ["maxProperties",{"maxProperties":10},{"maxProperties":5},["breaking|maxProperties-tightened|POST /a body/application/json|maxProperties 10 -> 5"],["non-breaking|maxProperties-tightened|POST /a 200/application/json|maxProperties 10 -> 5"]],
    ["minProperties",{"minProperties":1},{"minProperties":5},["breaking|minProperties-tightened|POST /a body/application/json|minProperties 1 -> 5"],["non-breaking|minProperties-tightened|POST /a 200/application/json|minProperties 1 -> 5"]],
    ["addl open->schema",{"type":"object"},{"type":"object","additionalProperties":{"type":"string"}},["breaking|additional-properties-constrained|POST /a body/application/json|unknown properties must now fit a schema"],["non-breaking|additional-properties-constrained|POST /a 200/application/json|unknown properties must now fit a schema"]],
    ["addl true->schema",{"type":"object","additionalProperties":true},{"type":"object","additionalProperties":{"type":"string"}},["breaking|additional-properties-constrained|POST /a body/application/json|unknown properties must now fit a schema"],["non-breaking|additional-properties-constrained|POST /a 200/application/json|unknown properties must now fit a schema"]],
    ["addl schema->open",{"type":"object","additionalProperties":{"type":"string"}},{"type":"object"},["non-breaking|additional-properties-unconstrained|POST /a body/application/json|unknown properties no longer have to fit a schema"],["warning|additional-properties-unconstrained|POST /a 200/application/json|unknown properties no longer have to fit a schema"]],
    ["addl schema->schema",{"type":"object","additionalProperties":{"type":"string"}},{"type":"object","additionalProperties":{"type":"integer"}},["breaking|type-changed|POST /a body/application/json/*|the type changed from string to integer"],["breaking|type-changed|POST /a 200/application/json/*|the type changed from string to integer"]],
    ["addl false->schema",{"type":"object","additionalProperties":false},{"type":"object","additionalProperties":{"type":"string"}},["non-breaking|additional-properties-opened|POST /a body/application/json|unknown properties are now allowed"],["warning|additional-properties-opened|POST /a 200/application/json|unknown properties are now allowed"]],
    ["addl schema->false",{"type":"object","additionalProperties":{"type":"string"}},{"type":"object","additionalProperties":false},["breaking|additional-properties-closed|POST /a body/application/json|unknown properties are no longer allowed"],["non-breaking|additional-properties-closed|POST /a 200/application/json|unknown properties are no longer allowed"]],
    ["bool schemas",true,false,[],[]],
    ["bool schema false->true",false,true,[],[]],
  ];
  for (const [name, a, b, request, response] of table) {
    assert.deepEqual(changes(a, b, 'request'), request, `request: ${name}`);
    assert.deepEqual(changes(a, b, 'response'), response, `response: ${name}`);
  }
  assert.equal(table.length, 69);
});

test('a request body is optional unless it says required: true, as the spec defines it', () => {
  const withBody = (body: unknown): OpenApiDocument => doc({ '/a': { post: { operationId: 'a', ...(body ? { requestBody: body } : {}), responses: OK200 } } });
  const c = (a: unknown, b: unknown) => diff(withBody(a), withBody(b)).map((x) => `${x.severity}|${x.rule}`);
  const content = { 'a/b': { schema: { type: 'string' } } };
  assert.deepEqual(c(undefined, { content }), ['non-breaking|body-added']);
  assert.deepEqual(c(undefined, { required: false, content }), ['non-breaking|body-added']);
  assert.deepEqual(c(undefined, { required: true, content }), ['breaking|required-body-added']);
  assert.deepEqual(c({ content }, { required: true, content }), ['breaking|body-now-required']);
  assert.deepEqual(c({ required: false, content }, { required: true, content }), ['breaking|body-now-required']);
  assert.deepEqual(c({ required: true, content }, { content }), ['non-breaking|body-now-optional']);
  assert.deepEqual(c({ required: true, content }, { required: false, content }), ['non-breaking|body-now-optional']);
  assert.deepEqual(c({ required: true, content }, { required: true, content }), []);
  assert.deepEqual(c({ content }, { required: false, content }), []);
  assert.deepEqual(c({ content }, undefined), ['breaking|body-removed']);
});

// ---- diff(): a pair of documents that change every part of an operation.

const resp = (extra: Record<string, unknown> = {}) => ({ description: 'd', ...extra });
const S = (t: string) => ({ type: t });
const diffBefore = (): OpenApiDocument =>
  ({"openapi":"3.1.0","info":{"title":"t","version":"1"},"security":[{"k":[]}],"components":{"schemas":{"U":{"type":"object","properties":{"id":{"type":"integer"},"n":{"type":"string"}},"required":["id"]}},"parameters":{"Lim":{"name":"limit","in":"query","schema":{"type":"integer"}}}},"paths":{"/gone":{"get":{"operationId":"gone","responses":{"200":{"description":"d"}}}},"/ops":{"get":{"operationId":"getOps","responses":{"200":{"description":"d"}}},"delete":{"operationId":"delOps","responses":{"200":{"description":"d"}}},"summary":"x","x-y":1},"/p/{id}":{"parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"string"}}],"get":{"operationId":"p","parameters":[{"name":"a","in":"query","required":true,"schema":{"type":"string"}},{"name":"b","in":"query","schema":{"type":"string"}},{"name":"c","in":"query","schema":{"type":"string"}},{"name":"d","in":"query","required":true,"schema":{"type":"string"}},{"$ref":"#/components/parameters/Lim"},{"name":"h","in":"header","schema":{"type":"integer","maximum":10}}],"requestBody":{"required":false,"content":{"application/json":{"schema":{"$ref":"#/components/schemas/U"}},"text/plain":{"schema":{"type":"string"}},"application/xml":{}}},"responses":{"200":{"description":"d","content":{"application/json":{"schema":{"$ref":"#/components/schemas/U"}},"text/csv":{"schema":{"type":"string"}}},"headers":{"ETag":{"schema":{"type":"string"}},"Gone":{"schema":{"type":"string"}},"NoSchema":{}}},"404":{"description":"d"},"500":{"description":"d"},"2XX":{"description":"d"}},"security":[]}},"/body":{"post":{"operationId":"b1","requestBody":{"content":{"a/b":{"schema":{"type":"string"}}}},"responses":{"200":{"description":"d"}}},"put":{"operationId":"b2","responses":{"200":{"description":"d"}}},"patch":{"operationId":"b3","requestBody":{"content":{"a/b":{"schema":{"type":"string"}}}},"responses":{"200":{"description":"d"}}},"head":{"operationId":"b4","requestBody":{"required":false,"content":{"a/b":{}}},"responses":{"200":{"description":"d"}}},"options":{"operationId":"b5","responses":{"200":{"description":"d"}}}},"/sec":{"get":{"operationId":"s1","security":[{"k":[]}],"responses":{"200":{"description":"d"}}},"put":{"operationId":"s2","security":[{"k":[]}],"responses":{"200":{"description":"d"}}},"post":{"operationId":"s3","security":[{"k":[]}],"responses":{"200":{"description":"d"}}},"patch":{"operationId":"s4","responses":{"200":{"description":"d"}}}}}}) as never;
const diffAfter = (): OpenApiDocument => {
  const after = clone(diffBefore()) as OpenApiDocument & { paths: Record<string, Record<string, any>>; components: any };
  delete after.paths['/gone'];
  delete after.paths['/ops']!['delete'];
  after.paths['/ops']!['get'].operationId = 'getOps2';
  after.paths['/ops']!['get'].deprecated = true;
  after.paths['/ops']!['trace'] = { operationId: 'tr', responses: { '200': resp() } };
  const p = after.paths['/p/{id}']!['get'];
  p.parameters = [{ name: 'a', in: 'query', schema: S('string') }, { name: 'b', in: 'query', required: true, schema: S('string') }, { name: 'd', in: 'query', required: true, schema: S('integer') }, { name: 'e', in: 'query', required: true, schema: S('string') }, { name: 'f', in: 'cookie', schema: S('string') }, { $ref: '#/components/parameters/Lim' }, { name: 'h', in: 'header', schema: { type: 'integer', maximum: 5 } }];
  p.requestBody = { required: true, content: { 'application/json': { schema: { type: 'object', properties: { id: S('integer'), n: S('string'), z: S('string') }, required: ['id', 'z'] } }, 'text/xml': { schema: S('string') }, 'application/xml': {} } };
  p.responses = { '200': resp({ content: { 'application/json': { schema: { $ref: '#/components/schemas/U' } } }, headers: { ETag: { schema: S('integer') }, NoSchema: { schema: S('string') } } }), '201': resp(), '500': resp() };
  p.security = [{ k: [] }];
  after.components.schemas!['U'] = { type: 'object', properties: { id: S('integer'), n: S('integer') }, required: ['id'] };
  const b = after.paths['/body']!;
  b['post'].requestBody.required = false;
  b['put'] = { operationId: 'b2', requestBody: { required: true, content: { 'a/b': {} } }, responses: { '200': resp() } };
  delete b['patch'].requestBody;
  b['head'].requestBody.required = true;
  b['options'] = { operationId: 'b5', requestBody: { required: false, content: { 'a/b': {} } }, responses: { '200': resp() } };
  const s = after.paths['/sec']!;
  delete s['get'].security;
  s['put'].security = [];
  s['post'].security = [{ z: [] }];
  s['patch'].security = [{ k: [] }];
  return after;
};

test('diff of two documents: every operation-level rule, severity, place and message, most serious first', () => {
  const rows = diff(diffBefore(), diffAfter()).map((c) => [c.severity, c.rule, c.where, c.message]);
  assert.deepEqual(rows, [["breaking","path-removed","GET /gone","the path no longer exists"],["breaking","operation-removed","DELETE /ops","the operation no longer exists"],["breaking","parameter-now-required","GET /p/{id} query:b","\"b\" is now required"],["breaking","parameter-removed","GET /p/{id} query:c","the query parameter \"c\" is no longer accepted"],["breaking","type-changed","GET /p/{id} query:d","the type changed from string to integer"],["breaking","maximum-tightened","GET /p/{id} header:h","maximum 10 -> 5"],["breaking","required-parameter-added","GET /p/{id} query:e","the query parameter \"e\" is required"],["breaking","body-now-required","GET /p/{id} body","the request body is now required"],["breaking","required-property-added","GET /p/{id} body/application/json","\"z\" is now required"],["breaking","request-media-type-removed","GET /p/{id} body/text/plain","text/plain is no longer accepted"],["breaking","type-changed","GET /p/{id} 200/application/json/n","the type changed from string to integer"],["breaking","response-media-type-removed","GET /p/{id} 200/text/csv","text/csv is no longer returned"],["breaking","type-changed","GET /p/{id} 200/header/ETag","the type changed from string to integer"],["breaking","response-header-removed","GET /p/{id} 200/header/Gone","the Gone header is no longer returned"],["breaking","response-removed","GET /p/{id} 2XX","the 2XX response is no longer declared"],["breaking","security-added","GET /p/{id} security","the operation now needs authentication"],["breaking","required-body-added","PUT /body body","a request body is now required"],["breaking","body-removed","PATCH /body body","the request body is no longer accepted"],["breaking","body-now-required","HEAD /body body","the request body is now required"],["warning","operation-id-changed","GET /ops","operationId \"getOps\" -> \"getOps2\"; generated clients rename the method"],["warning","response-removed","GET /p/{id} 404","the 404 response is no longer declared"],["warning","security-changed","POST /sec security","the security requirements changed"],["non-breaking","parameter-now-optional","GET /p/{id} query:a","\"a\" is now optional"],["non-breaking","parameter-added","GET /p/{id} cookie:f","the cookie parameter \"f\" is accepted"],["non-breaking","request-media-type-added","GET /p/{id} body/text/xml","text/xml is now accepted"],["non-breaking","response-added","GET /p/{id} 201","the 201 response is now declared"],["non-breaking","body-added","OPTIONS /body body","a request body is now accepted"],["non-breaking","security-removed","PUT /sec security","the operation no longer needs authentication"],["non-breaking","operation-added","TRACE /ops","a new operation"],["info","deprecated","GET /ops","the operation is now deprecated"]]);
  assert.deepEqual(diff(diffBefore(), diffBefore()), []);
  assert.equal(isBackwardCompatible([{ severity: 'warning', rule: 'x', where: '', message: '' }, { severity: 'info', rule: 'x', where: '', message: '' }]), true);
  assert.equal(isBackwardCompatible([{ severity: 'non-breaking', rule: 'x', where: '', message: '' }, { severity: 'breaking', rule: 'x', where: '', message: '' }]), false);
  assert.equal(isBackwardCompatible([]), true);
});

// ---- contract() and verifyResponse(): exact cases.

const contractDoc = (): OpenApiDocument => ({"openapi":"3.1.0","info":{"title":"t","version":"1"},"components":{"schemas":{"U":{"type":"object","properties":{"id":{"type":"integer","minimum":3}}}},"parameters":{"Lim":{"name":"limit","in":"query","required":true,"schema":{"type":"integer","minimum":10}}}},"paths":{"/u/{id}/x/{name}":{"parameters":[{"name":"name","in":"path","required":true,"schema":{"type":"string"},"example":"a b/c"}],"post":{"operationId":"create","parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"integer","minimum":7}},{"name":"q","in":"query","required":true,"schema":{"type":"string"}},{"name":"opt","in":"query","schema":{"type":"string"}},{"name":"X-Req","in":"header","required":true,"schema":{"type":"boolean"}},{"name":"X-Opt","in":"header","schema":{"type":"string"}},{"name":"ck","in":"cookie","required":true,"schema":{"type":"string"}},{"name":"noschema","in":"query","required":true},{"$ref":"#/components/parameters/Lim"}],"requestBody":{"content":{"application/json":{"schema":{"$ref":"#/components/schemas/U"}},"text/plain":{"schema":{"type":"string"}}}},"responses":{"201":{"description":"d"},"default":{"description":"d"}}}},"/ex":{"get":{"responses":{"200":{"description":"d"}}},"put":{"operationId":"ex1","requestBody":{"content":{"a/b":{"example":{"k":1},"schema":{"type":"string"}}}},"responses":{}},"patch":{"operationId":"ex2","requestBody":{"content":{"a/b":{"examples":{"one":{"value":"v"},"two":{"value":"w"}},"schema":{"type":"string"}}}},"responses":{"200":{"description":"d"}}},"delete":{"operationId":"ex3","requestBody":{"content":{"a/b":{"examples":{"one":{"summary":"no value"}},"schema":{"type":"integer","minimum":4}}}},"responses":{"200":{"description":"d"}}},"head":{"operationId":"ex4","requestBody":{"content":{"a/b":{}}},"responses":{"200":{"description":"d"}}},"options":{"operationId":"ex5","requestBody":{"content":{"a/b":{"examples":{},"schema":{"type":"boolean"}}}},"responses":{"200":{"description":"d"}}}}}}) as never;
const verifyDoc = (): OpenApiDocument => ({"openapi":"3.1.0","info":{"title":"t","version":"1"},"components":{"schemas":{"U":{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"]}}},"paths":{"/u":{"get":{"operationId":"get","responses":{"200":{"description":"d","headers":{"X-Count":{"required":true,"schema":{"type":"integer","minimum":1}},"X-Flag":{"schema":{"type":"boolean"}},"X-Plain":{"schema":{"type":"string","maxLength":3}},"X-NoSchema":{"required":true}},"content":{"application/json":{"schema":{"$ref":"#/components/schemas/U"}},"text/*":{"schema":{"type":"string"}},"application/vnd.Special+json":{"schema":{"type":"integer"}}}},"404":{"description":"d"},"2XX":{"description":"d","content":{"*/*":{"schema":{"type":"string"}}}},"4XX":{"description":"d","content":{"application/problem+json":{"schema":{"type":"object","required":["title"]}}}},"default":{"description":"d","content":{"text/html":{}}}}}},"/nobody":{"post":{"operationId":"nb","responses":{"200":{"description":"d","content":{"a/b":{"schema":{"type":"string"}}}},"204":{"description":"d"}}}}}}) as never;

test('contract: path, query, header and body values come from examples and schemas; optional ones are left out', () => {
  assert.deepEqual(contract(contractDoc()), [{"operationId":"create","method":"POST","path":"/u/{id}/x/{name}","request":{"url":"/u/7/x/a%20b%2Fc","query":{"q":"string","noschema":"x","limit":10},"headers":{"X-Req":true},"body":{"id":3},"contentType":"application/json"},"statuses":["201","default"]},{"operationId":"get /ex","method":"GET","path":"/ex","request":{"url":"/ex","query":{},"headers":{}},"statuses":["200"]},{"operationId":"ex1","method":"PUT","path":"/ex","request":{"url":"/ex","query":{},"headers":{},"body":{"k":1},"contentType":"a/b"},"statuses":[]},{"operationId":"ex2","method":"PATCH","path":"/ex","request":{"url":"/ex","query":{},"headers":{},"body":"v","contentType":"a/b"},"statuses":["200"]},{"operationId":"ex3","method":"DELETE","path":"/ex","request":{"url":"/ex","query":{},"headers":{},"body":4,"contentType":"a/b"},"statuses":["200"]},{"operationId":"ex4","method":"HEAD","path":"/ex","request":{"url":"/ex","query":{},"headers":{},"contentType":"a/b"},"statuses":["200"]},{"operationId":"ex5","method":"OPTIONS","path":"/ex","request":{"url":"/ex","query":{},"headers":{},"body":true,"contentType":"a/b"},"statuses":["200"]}]);
});

test('verifyResponse: the status, the headers, the media type and the body, each with its own message', () => {
  const rows: [string, object, object, { path: string; message: string }[]][] = [
    ["conforming",{"operationId":"get"},{"status":200,"headers":{"content-type":"application/json","x-count":"2","x-noschema":"z"},"body":{"id":1}},[]],
    ["by method and path",{"method":"get","path":"/u"},{"status":200,"headers":{"content-type":"application/json","x-count":"2","x-noschema":"z"},"body":{"id":1}},[]],
    ["method in capitals",{"method":"GET","path":"/u"},{"status":200,"headers":{"content-type":"application/json","x-count":"2","x-noschema":"z"},"body":{"id":1}},[]],
    ["wrong path",{"method":"get","path":"/nope"},{"status":200},[{"path":"","message":"the document has no such operation"}]],
    ["wrong method",{"method":"put","path":"/u"},{"status":200},[{"path":"","message":"the document has no such operation"}]],
    ["unknown operationId",{"operationId":"zzz"},{"status":200},[{"path":"","message":"the document has no such operation"}]],
    ["201 falls to 2XX",{"operationId":"get"},{"status":201,"headers":{"content-type":"text/plain"},"body":"x"},[]],
    ["201 bad body",{"operationId":"get"},{"status":201,"headers":{"content-type":"text/plain"},"body":5},[{"path":"/body","message":"must be string, not number"}]],
    ["404 no body",{"operationId":"get"},{"status":404},[]],
    ["404 with a body",{"operationId":"get"},{"status":404,"body":{"a":1}},[{"path":"/body","message":"status 404 declares no body but one was sent"}]],
    ["404 null body",{"operationId":"get"},{"status":404,"body":null},[]],
    ["404 empty text body",{"operationId":"get"},{"status":404,"body":""},[]],
    ["404 zero body",{"operationId":"get"},{"status":404,"body":0},[{"path":"/body","message":"status 404 declares no body but one was sent"}]],
    ["404 false body",{"operationId":"get"},{"status":404,"body":false},[{"path":"/body","message":"status 404 declares no body but one was sent"}]],
    ["418 falls to 4XX",{"operationId":"get"},{"status":418,"headers":{"content-type":"application/problem+json"},"body":{}},[{"path":"/body/title","message":"is required"}]],
    ["500 falls to default",{"operationId":"get"},{"status":500,"headers":{"content-type":"text/html"},"body":"<p>"},[]],
    ["500 default wrong type",{"operationId":"get"},{"status":500,"headers":{"content-type":"text/plain"},"body":"x"},[{"path":"/header/content-type","message":"text/plain is not one of text/html"}]],
    ["required headers missing",{"operationId":"get"},{"status":200,"headers":{"content-type":"application/json"},"body":{"id":1}},[{"path":"/header/X-Count","message":"is required and was not sent"},{"path":"/header/X-NoSchema","message":"is required and was not sent"}]],
    ["headers that do not fit",{"operationId":"get"},{"status":200,"headers":{"content-type":"application/json","x-count":"0","x-noschema":"z","x-flag":"maybe","x-plain":"toolong"},"body":{"id":1}},[{"path":"/header/X-Count","message":"must be at least 1"},{"path":"/header/X-Flag","message":"must be boolean, not string"},{"path":"/header/X-Plain","message":"must be at most 3 characters"}]],
    ["header names in any case",{"operationId":"get"},{"status":200,"headers":{"Content-Type":"application/json","X-COUNT":"2","X-noschema":"1","X-Flag":"true"},"body":{"id":1}},[]],
    ["wildcard subtype",{"operationId":"get"},{"status":200,"headers":{"content-type":"text/csv","x-count":"2","x-noschema":"z"},"body":"a"},[]],
    ["wildcard subtype bad body",{"operationId":"get"},{"status":200,"headers":{"content-type":"text/csv","x-count":"2","x-noschema":"z"},"body":5},[{"path":"/body","message":"must be string, not number"}]],
    ["media type case and parameters",{"operationId":"get"},{"status":200,"headers":{"content-type":"Application/VND.special+JSON; v=1","x-count":"2","x-noschema":"z"},"body":5},[]],
    ["media type case bad body",{"operationId":"get"},{"status":200,"headers":{"content-type":"Application/VND.special+JSON","x-count":"2","x-noschema":"z"},"body":"x"},[{"path":"/body","message":"must be integer, not string"}]],
    ["no content-type",{"operationId":"get"},{"status":200,"headers":{"x-count":"2","x-noschema":"z"},"body":{"id":1}},[{"path":"/header/content-type","message":"(none) is not one of application/json, text/*, application/vnd.Special+json"}]],
    ["other content-type",{"operationId":"get"},{"status":200,"headers":{"content-type":"image/png","x-count":"2","x-noschema":"z"},"body":"x"},[{"path":"/header/content-type","message":"image/png is not one of application/json, text/*, application/vnd.Special+json"}]],
    ["204 with body",{"operationId":"nb"},{"status":204,"body":"x"},[{"path":"/body","message":"status 204 declares no body but one was sent"}]],
    ["204 without",{"operationId":"nb"},{"status":204},[]],
    ["200 declared body",{"operationId":"nb"},{"status":200,"headers":{"content-type":"a/b"},"body":"s"},[]],
    ["body missing a field",{"operationId":"get"},{"status":200,"headers":{"content-type":"application/json","x-count":"2","x-noschema":"z"},"body":{}},[{"path":"/body/id","message":"is required"}]],
    ["body absent",{"operationId":"get"},{"status":200,"headers":{"content-type":"application/json","x-count":"2","x-noschema":"z"}},[{"path":"/body","message":"must be object, not undefined"}]],
    ["body null",{"operationId":"get"},{"status":200,"headers":{"content-type":"application/json","x-count":"2","x-noschema":"z"},"body":null},[{"path":"/body","message":"must be object, not null"}]],
  ];
  for (const [name, target, res, expected] of rows) assert.deepEqual(verifyResponse(verifyDoc(), target as never, res as never), expected, name);
});

// ---- the schema builders

test('the schema builders write plain JSON Schema', () => {
  assert.deepEqual(str(), { type: 'string' });
  assert.deepEqual(str({ format: 'email', minLength: 1, maxLength: 9, pattern: '^a', description: 'd', example: 'e', default: 'x' }), { type: 'string', format: 'email', minLength: 1, maxLength: 9, pattern: '^a', description: 'd', example: 'e', default: 'x' });
  assert.deepEqual(int(), { type: 'integer' });
  assert.deepEqual(int({ minimum: 1, maximum: 2, format: 'int64', description: 'd', example: 1, default: 1 }), { type: 'integer', minimum: 1, maximum: 2, format: 'int64', description: 'd', example: 1, default: 1 });
  assert.deepEqual(num({ exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.5 }), { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.5 });
  assert.deepEqual(num(), { type: 'number' });
  assert.deepEqual(bool(), { type: 'boolean' });
  assert.deepEqual(bool({ default: false }), { type: 'boolean', default: false });
  assert.deepEqual(enumOf(['a', 'b']), { type: 'string', enum: ['a', 'b'] });
  assert.deepEqual(enumOf([1, 2], { description: 'd' }), { type: 'number', enum: [1, 2], description: 'd' });
  assert.deepEqual(arr(str()), { type: 'array', items: { type: 'string' } });
  assert.deepEqual(arr(str(), { minItems: 1, maxItems: 2, uniqueItems: true }), { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2, uniqueItems: true });
  assert.deepEqual(obj({ a: str() }), { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false });
  assert.deepEqual(obj({ a: str() }, { required: ['a'], additionalProperties: true, description: 'd' }), { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: true, description: 'd' });
  assert.deepEqual(obj({}, { additionalProperties: str() }), { type: 'object', properties: {}, additionalProperties: { type: 'string' } });
  assert.deepEqual(ref('X'), { $ref: '#/components/schemas/X' });
  assert.deepEqual(oneOf(str(), int()), { oneOf: [{ type: 'string' }, { type: 'integer' }] });
});

test('nullable adds "null" to the type list, once, and wraps a schema that has no type', () => {
  assert.deepEqual(nullable(str()), { type: ['string', 'null'] });
  assert.deepEqual(nullable(str({ format: 'email' })), { type: ['string', 'null'], format: 'email' });
  assert.deepEqual(nullable({ type: ['string', 'integer'] }), { type: ['string', 'integer', 'null'] });
  assert.deepEqual(nullable({ type: ['string', 'null'] }), { type: ['string', 'null'] });
  assert.deepEqual(nullable(ref('X')), { oneOf: [{ $ref: '#/components/schemas/X' }, { type: 'null' }] });
  assert.equal(nullable(true), true);
  assert.equal(nullable(false), false);
  assert.deepEqual(nullable({ enum: [1] }), { oneOf: [{ enum: [1] }, { type: 'null' }] });
});

// ---- Survivors of the first gauge: the limits that are not numbers, depth, and the parts of check, diff and verify that had no case.

test('a limit that is not a number is ignored, not coerced', () => {
  assert.deepEqual(msgs({ minLength: '5', maxLength: '1', pattern: undefined }, 'abc'), []);
  assert.deepEqual(msgs({ minimum: '5', maximum: '1', exclusiveMinimum: '5', exclusiveMaximum: '1', multipleOf: '7' }, 3), []);
  assert.deepEqual(msgs({ minItems: '5', maxItems: '1' }, [1, 2]), []);
  assert.deepEqual(msgs({ minProperties: '5', maxProperties: '0' }, { a: 1 }), []);
  assert.deepEqual(msgs({ maxProperties: 1 }, { a: 1 }), []);
  assert.deepEqual(msgs({ type: ['string', 5] }, 'a'), [' type must be a type name or a non-empty list of them']);
  assert.deepEqual(msgs({ type: 'number' }, 'x'), [' must be number, not string']);
  assert.deepEqual(msgs({ type: 'integer' }, '1'), [' must be integer, not string']);
  assert.deepEqual(msgs({ type: 'number' }, true), [' must be number, not boolean']);
});

test('multipleOf lets float error through at large quotients', () => {
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.01 }, 1234567.89), []);
  assert.deepEqual(msgs({ type: 'number', multipleOf: 0.01 }, 1234567.895), [' must be a multiple of 0.01']);
});

test('sameJson tells arrays from objects, and compares every element and every key', () => {
  assert.deepEqual(msgs({ enum: [[]] }, {}), [' must be one of []']);
  assert.deepEqual(msgs({ enum: [{}] }, []), [' must be one of {}']);
  assert.deepEqual(msgs({ enum: [[1, 2]] }, [1, 3]), [' must be one of [1,2]']);
  assert.deepEqual(msgs({ enum: [{ a: 1, b: 2 }] }, { a: 1, b: 3 }), [' must be one of {"a":1,"b":2}']);
});

test('formats: anchors, the 254 limit, leading space, the last octet, the leap second at 23:59', () => {
  const fm = (format: string, v: string) => msgs({ type: 'string', format }, v);
  assert.deepEqual(fm('date', 'x2026-01-01'), [' must be a valid date']);
  assert.deepEqual(fm('date', '2026-01-01x'), [' must be a valid date']);
  assert.deepEqual(fm('email', 'a@b.co x'), [' must be a valid email']);
  assert.deepEqual(fm('email', 'a'.repeat(250) + '@b.co'.slice(0, 0) + '@b.c'), []);
  assert.deepEqual(fm('email', 'a'.repeat(249) + '@b.co').length, 0);
  assert.deepEqual(fm('email', 'a'.repeat(250) + '@b.co'), [' must be a valid email']);
  assert.deepEqual(fm('uri', ' http://x.y'), [' must be a valid uri']);
  assert.deepEqual(fm('ipv4', '20a.1.1.1'), [' must be a valid ipv4']);
  assert.deepEqual(fm('ipv4', '1.1.1.20a'), [' must be a valid ipv4']);
  assert.deepEqual(fm('date-time', '2026-01-01T23:59:61Z'), [' must be a valid date-time']);
  assert.deepEqual(msgs({ $recursiveRef: '#' }, 1), [' the keyword $recursiveRef is not supported']);
});

test('patternProperties: unicode patterns work and a bad pattern is reported', () => {
  assert.deepEqual(msgs({ patternProperties: { '^\\p{L}+$': { type: 'integer' } } }, { é: 'x' }), ['/é must be integer, not string']);
  assert.deepEqual(msgs({ patternProperties: { '[': { type: 'integer' } } }, {}), [' the pattern [ is not a valid expression']);
});

test('nesting beyond 40 levels is refused through every keyword that nests', () => {
  const tooDeep = (wrap: (s: unknown) => unknown, value: (v: unknown) => unknown = (v) => v) => {
    let schema: unknown = {};
    let v: unknown = 1;
    for (let i = 0; i < 45; i++) {
      schema = wrap(schema);
      v = value(v);
    }
    return msgs(schema, v).length > 0; // every leaf is {} and every value fits, so any problem is the depth limit
  };
  assert.equal(tooDeep((s) => ({ properties: { a: s } }), (v) => ({ a: v })), true);
  assert.equal(tooDeep((s) => ({ items: s }), (v) => [v]), true);
  assert.equal(tooDeep((s) => ({ additionalProperties: s }), (v) => ({ a: v })), true);
  assert.equal(tooDeep((s) => ({ patternProperties: { a: s } }), (v) => ({ a: v })), true);
  assert.equal(tooDeep((s) => ({ prefixItems: [s] }), (v) => [v]), true);
  assert.equal(tooDeep((s) => ({ allOf: [s] })), true);
  assert.equal(tooDeep((s) => ({ anyOf: [s] })), true);
  assert.equal(tooDeep((s) => ({ oneOf: [s] })), true);
  assert.equal(tooDeep((s) => ({ not: s })), true);
  assert.equal(tooDeep((s) => ({ if: {}, then: s })), true);
  assert.equal(tooDeep((s) => ({ contains: s }), (v) => [v]), true);
  assert.equal(tooDeep((s) => ({ propertyNames: s }), (v) => ({ a: v })), false);
  // Too deep to judge is an error, not a pass: a deep `not` or `if` cannot be taken as "did not match".
  assert.deepEqual(msgs((() => { let s: unknown = { type: 'string' }; for (let i = 0; i < 45; i++) s = { if: {}, then: s }; return s; })(), 1), [' the schema nests too deeply to check']);
  // The same schemas at 10 levels are fine.
  let ok: unknown = {};
  for (let i = 0; i < 10; i++) ok = { allOf: [{ anyOf: [{ oneOf: [{ not: false }, ok] }] }] };
  assert.deepEqual(msgs(ok, 1).some((m) => m.includes('nests too deeply')), false);
});

test('build: problem titles, an existing default response, security without scopes, body required by default, no example key without an example', () => {
  const route = (extra: Partial<RouteDecl> = {}): RouteDecl => ({ method: 'post', path: '/a', operationId: 'a', responses: { '200': { description: 'ok', schema: str() } }, ...extra });
  const codes = [400, 401, 403, 404, 409, 412, 415, 422, 429, 500, 503, 418];
  const d = build({ info: { title: 'T', version: '1' }, routes: [route()], problems: codes });
  const rs = d.paths['/a']!['post']!['responses'] as Record<string, { description: string }>;
  assert.deepEqual(codes.map((c) => rs[String(c)]!.description), ['Bad request', 'Not authenticated', 'Not allowed', 'Not found', 'Conflict', 'Precondition failed', 'Unsupported media type', 'Invalid input', 'Too many requests', 'Server error', 'Unavailable', 'Error 418']);
  const withDefault = build({ info: { title: 'T', version: '1' }, routes: [route({ responses: { '200': { description: 'ok' }, default: { description: 'any' } } })], problems: [404] });
  assert.deepEqual(Object.keys(withDefault.paths['/a']!['post']!['responses'] as object), ['200', 'default']);
  const sec = build({ info: { title: 'T', version: '1' }, securitySchemes: { k: { type: 'apiKey', name: 'k', in: 'header' } }, routes: [route({ security: [{ name: 'k' }, 'k'] })] });
  assert.deepEqual(sec.paths['/a']!['post']!['security'], [{ k: [] }, { k: [] }]);
  const body = (b: object) => (build({ info: { title: 'T', version: '1' }, routes: [route({ body: { schema: str(), ...b } })] }).paths['/a']!['post']!['requestBody'] as { required: boolean }).required;
  assert.equal(body({}), true);
  assert.equal(body({ required: false }), false);
  assert.equal(body({ required: true }), true);
  const plain = build({ info: { title: 'T', version: '1' }, routes: [route()] }).paths['/a']!['post']!['responses'] as Record<string, { content: Record<string, object> }>;
  assert.deepEqual(plain['200']!.content['application/json'], { schema: { type: 'string' } });
});

test('check: version shapes, missing paths, pointers with ~, schema reference shapes, scheme types', () => {
  const base = (openapi: unknown) => errs({ openapi, info: { title: 't', version: '1' }, paths: {} });
  assert.deepEqual(base('3.1.0'), []);
  assert.deepEqual(base('3.1.10'), []);
  for (const bad of ['v3.1.0', '3.1.0-rc', '3.1.0.1', '3.1', '3.0.3', '3.2.0', 3.1, undefined]) assert.equal(base(bad).length, 1, String(bad));
  assert.deepEqual(check({ openapi: '3.1.0', info: { title: 't', version: '1' } } as never), { errors: [{ path: '/paths', message: 'is required' }], warnings: [] });
  assert.deepEqual(errs(doc({ '/a~b': { get: { responses: { '200': {} } } } })), ['/paths/~1a~0b/get/responses/200/description is required']);
  const refs = (r: string) => errs(doc({}, { components: { schemas: { A: { $ref: r } } } }));
  assert.deepEqual(refs('#/components/schemas/A/b'), ['/components/schemas/A the reference #/components/schemas/A/b does not exist']);
  assert.deepEqual(refs('#/components/schemas/Nope'), ['/components/schemas/A the reference #/components/schemas/Nope does not exist']);
  assert.deepEqual(refs('#/x/#/components/schemas/A'), ['/components/schemas/A the reference #/x/#/components/schemas/A is not a schema reference']);
  const complete: Record<string, object> = { apiKey: { type: 'apiKey', name: 'k', in: 'header' }, http: { type: 'http', scheme: 'basic' }, mutualTLS: { type: 'mutualTLS' }, oauth2: { type: 'oauth2', flows: {} }, openIdConnect: { type: 'openIdConnect', openIdConnectUrl: 'https://example.com/.well-known/openid-configuration' } };
  for (const type of Object.keys(complete)) assert.deepEqual(errs(doc({}, { components: { securitySchemes: { s: complete[type] } } })), [], type);
  assert.deepEqual(errs(doc({}, { components: { securitySchemes: { s: null } } })), ['/components/securitySchemes/s/type must be apiKey, http, mutualTLS, oauth2 or openIdConnect']);
  assert.deepEqual(errs(doc({}, { servers: [null, { url: 5 }, { url: '' }, { url: 'ok' }] })), ['/servers/0/url is required', '/servers/1/url is required', '/servers/2/url is required']);
  assert.deepEqual(errs(doc({}, { security: [null, { ghost: [] }] })), ['/security a security requirement must be an object', '/security the security scheme "ghost" is not declared in components.securitySchemes']);
});

test('check: what a schema may hold that looks like a schema but is data', () => {
  const s = (schema: unknown) => errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', schema }], responses: OK200 } } }));
  assert.deepEqual(s({ type: 'string', example: { nullable: true, $ref: 'http://x' }, default: { $ref: 'nope' }, const: { $ref: 'nope' }, enum: [{ $ref: 'nope' }], description: 'x' }), []);
  assert.deepEqual(s({ $defs: { a: { nullable: true } } }), ['/paths/~1a/get/parameters/0/schema/$defs/a "nullable" is OpenAPI 3.0; in 3.1 use a type list such as ["string","null"]']);
  assert.deepEqual(s({ properties: { 'a/b': { nullable: true } } }), ['/paths/~1a/get/parameters/0/schema/properties/a~1b "nullable" is OpenAPI 3.0; in 3.1 use a type list such as ["string","null"]']);
  assert.deepEqual(s({ type: ['string', 5] }), ['/paths/~1a/get/parameters/0/schema type must be a type name or a non-empty list of them']);
  let deep: unknown = { nullable: true };
  for (let i = 0; i < 41; i++) deep = { not: deep };
  assert.deepEqual(s(deep), []);
  let shallow: unknown = { nullable: true };
  for (let i = 0; i < 39; i++) shallow = { not: shallow };
  assert.equal(s(shallow).length, 1);
});

test('check: parameters, examples, paths and responses, one rule at a time', () => {
  const op = (o: object, path = '/a') => doc({ [path]: { get: { operationId: 'a', responses: OK200, ...o } } });
  assert.deepEqual(errs(op({ parameters: [{ name: 'a', in: 'query', schema: {} }, { name: 'a', in: 'header', schema: {} }] })), []);
  assert.deepEqual(errs(op({ parameters: [{ name: 5, in: 'query', schema: {} }, { name: '', in: 'query', schema: {} }] })), ['/paths/~1a/get/parameters/0/name is required', '/paths/~1a/get/parameters/1/name is required']);
  assert.deepEqual(errs(op({ parameters: [{ name: 'q', in: 'query', schema: { type: 'string' }, example: 5 }] })), ['/paths/~1a/get/parameters/0/example the example must be string, not number']);
  assert.deepEqual(errs(op({ parameters: [{ name: 'q', in: 'query', content: { 'a/b': {} }, example: 5 }] })), []);
  assert.deepEqual(errs(op({ responses: { '200': { description: 'd', content: { 'a/b': { schema: { type: 'string' }, examples: { n: null, e: { externalValue: 'u' }, v: { value: 1 } } } } } } })), ['/paths/~1a/get/responses/200/content/a~1b/examples/v/value the example must be string, not number']);
  assert.deepEqual(errs(doc({ '/a/{xx}': { get: { operationId: 'a', parameters: [{ name: 'xx', in: 'path', required: true, schema: {} }], responses: OK200 } }, '/a/{yy}': { get: { operationId: 'b', parameters: [{ name: 'yy', in: 'path', required: true, schema: {} }], responses: OK200 } } })), ['/paths/~1a~1{yy} is the same path as /a/{xx}; templated paths that differ only in parameter names are ambiguous']);
  assert.deepEqual(errs(doc({ '/a': { $ref: 'x', get: { operationId: 'a', responses: OK200 } } })), []);
  const warns = (d: unknown) => check(d as OpenApiDocument).warnings.map((w) => `${w.path} ${w.message}`);
  assert.deepEqual(warns(op({ requestBody: { content: { 'a/b': {} } } })), ['/paths/~1a/get/requestBody a request body on GET has no defined meaning']);
  assert.deepEqual(warns(doc({ '/a': { head: { operationId: 'a', requestBody: { content: { 'a/b': {} } }, responses: OK200 }, delete: { operationId: 'b', requestBody: { content: { 'a/b': {} } }, responses: OK200 }, post: { operationId: 'c', requestBody: { content: { 'a/b': {} } }, responses: OK200 } } })), ['/paths/~1a/head/requestBody a request body on HEAD has no defined meaning', '/paths/~1a/delete/requestBody a request body on DELETE has no defined meaning']);
  const codes = (r: object) => warns(op({ responses: r }));
  assert.deepEqual(codes({ '302': { description: 'd' } }), ['/paths/~1a/get/responses no success response is declared']);
  assert.deepEqual(codes({ '2XX': { description: 'd' } }), []);
  assert.deepEqual(codes({ default: { description: 'd' } }), []);
  for (const bad of ['2000', 'x200', '200x', '2XXX', '600', '2xx', '0']) assert.equal(errs(op({ responses: { [bad]: { description: 'd' } } })).length, 1, bad);
  for (const good of ['100', '599', '1XX', '5XX', 'default']) assert.deepEqual(errs(op({ responses: { [good]: { description: 'd' } } })), [], good);
  assert.deepEqual(errs(op({ responses: { '304': { description: 'd', content: { 'a/b': {} } }, '204': { description: 'd', content: {} } } })), ['/paths/~1a/get/responses/204/content a 204 response has no body', '/paths/~1a/get/responses/304/content a 304 response has no body']);
  assert.deepEqual(errs(op({ responses: { '200': { description: 'd', headers: { X: null } } } })), []);
  assert.deepEqual(check(doc({}, { components: { schemas: { Problem: { type: 'string' }, Other: { type: 'string' } } } })).warnings, [{ path: '/components/schemas/Other', message: 'is never referenced' }]);
});

test('check: the parameter list keeps in and name apart, and a property that is a $ref is not followed beyond schemas', () => {
  const p = (...ps: object[]) => errs(doc({ '/a': { get: { operationId: 'a', parameters: ps, responses: OK200 } } }));
  assert.deepEqual(p({ name: 'a', in: 'query', schema: {} }, { name: 'b', in: 'query', schema: {} }, { name: 'a', in: 'cookie', schema: {} }), []);
  assert.deepEqual(p({ name: 'a', in: 'query', schema: {} }, { name: 'a', in: 'query', schema: {} }), ['/paths/~1a/get/parameters/1 the query parameter "a" is declared twice']);
  assert.deepEqual(p({ name: 'a', in: 'nope', schema: {} }), ['/paths/~1a/get/parameters/0/in must be path, query, header or cookie']);
});

test('diff: refs, missing refs, missing schemas, allOf siblings and merges, singular alternatives, deprecation, severities of removals', () => {
  const mk = (schema: unknown, comps: Record<string, unknown> = {}): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, components: { schemas: comps as never }, paths: { '/a': { post: { operationId: 'a', requestBody: { content: { 'a/b': { schema } } }, responses: OK200 } } } }) as never;
  const cs = (a: OpenApiDocument, b: OpenApiDocument) => diff(a, b).map((c) => `${c.severity}|${c.rule}|${c.where}|${c.message}`);
  const self = { A: { $ref: '#/components/schemas/A' } };
  assert.deepEqual(cs(mk({ $ref: '#/components/schemas/A' }, self), mk({ $ref: '#/components/schemas/A' }, self)), []);
  assert.deepEqual(cs(mk({ $ref: '#/components/schemas/Gone' }), mk({ $ref: '#/components/schemas/Gone' })), []);
  assert.deepEqual(cs(mk({ $ref: '#/components/schemas/Gone' }), mk({ type: 'string' })), ['breaking|type-constrained|POST /a body/a/b|the type is now string']);
  assert.deepEqual(cs(mk({ $ref: '#/components/schemas/T' }, { T: true }), mk({ type: 'string' })), ['breaking|type-constrained|POST /a body/a/b|the type is now string']);
  assert.deepEqual(cs(mk({ type: 'object', allOf: [{ properties: { a: { type: 'string' } } }] }), mk({ type: 'array', allOf: [{ properties: { a: { type: 'string' } } }] })), ['breaking|type-changed|POST /a body/a/b|the type changed from object to array']);
  assert.deepEqual(cs(mk({ type: 'string', allOf: [{ type: 'integer' }] }), mk({ type: 'integer' })), ['breaking|type-changed|POST /a body/a/b|the type changed from string to integer']);
  assert.deepEqual(cs(mk({ type: 'object', required: ['a'], allOf: [{ required: ['b'], properties: { a: { type: 'string' }, b: { type: 'string' } } }] }), mk({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] })), ['non-breaking|property-now-optional|POST /a body/a/b|"b" is no longer always present']);
  assert.deepEqual(cs(mk({ type: 'object', properties: { a: { type: 'string' } } }), mk({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }), ), ['breaking|property-now-required|POST /a body/a/b|"a" is now required']);
  assert.deepEqual(cs(mk({ type: 'array', items: { type: 'string' } }), mk({ type: 'array' })), []);
  assert.deepEqual(cs(mk({ type: 'array' }), mk({ type: 'array', items: { type: 'string' } })), []);
  assert.deepEqual(cs(mk({ oneOf: [{ type: 'string' }] }), mk({ type: 'string' })), ['breaking|type-constrained|POST /a body/a/b|the type is now string']);
  assert.deepEqual(cs(mk({ oneOf: [{ type: 'string' }] }), mk({ oneOf: [{ type: 'string' }, { type: 'integer' }] })), ['non-breaking|oneOf-option-added|POST /a body/a/b|1 alternative added']);
  assert.deepEqual(cs(mk({ type: ['integer', 'string'] }), mk({ type: ['number', 'string'] })), ['non-breaking|type-widened|POST /a body/a/b|number is now allowed (was integer or string)']);
  assert.deepEqual(cs(mk({ type: ['integer', 'string'] }), mk({ type: ['string', 'boolean'] })), ['breaking|type-changed|POST /a body/a/b|the type changed from integer or string to boolean or string']);
  assert.deepEqual(cs(mk({ type: ['integer', 'string', 'null'] }), mk({ type: ['string'] })), ['breaking|type-narrowed|POST /a body/a/b|integer, null is no longer allowed (was integer or null or string)']);
  assert.deepEqual(cs(mk({ type: 'string' }), mk({ type: ['string', 'boolean', 'null'] })), ['non-breaking|type-widened|POST /a body/a/b|boolean, null is now allowed (was string)']);
  assert.deepEqual(cs(mk({ enum: ['a', 'b', 'c'] }), mk({ enum: ['d', 'e'] })), ['breaking|enum-value-removed|POST /a body/a/b|"a", "b", "c" no longer allowed', 'non-breaking|enum-value-added|POST /a body/a/b|"d", "e" now accepted']);
  assert.deepEqual(cs(mk({}), mk({ minimum: 1 })), ['breaking|minimum-tightened|POST /a body/a/b|minimum unset -> 1']);
  assert.deepEqual(cs(mk({ minimum: 1 }), mk({})), ['non-breaking|minimum-loosened|POST /a body/a/b|minimum 1 -> unset']);
  assert.deepEqual(cs(mk({ maximum: 1 }), mk({ maximum: 1 })), []);
});

test('diff: parameters through references, schema-less parameters and media, and the shape of each severity', () => {
  const mk = (extra: Record<string, unknown>, params: unknown[] = [], comps: Record<string, unknown> = {}): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, components: { parameters: comps as never }, paths: { '/a': { post: { operationId: 'a', parameters: params, responses: OK200, ...extra } } } }) as never;
  const cs = (a: OpenApiDocument, b: OpenApiDocument) => diff(a, b).map((c) => `${c.severity}|${c.rule}|${c.where}|${c.message}`);
  const ref = [{ $ref: '#/components/parameters/L' }];
  assert.deepEqual(cs(mk({}, ref, { L: { name: 'l', in: 'query', schema: { type: 'integer' } } }), mk({}, ref, { L: { name: 'l', in: 'query', required: true, schema: { type: 'integer' } } })), ['breaking|parameter-now-required|POST /a query:l|"l" is now required']);
  assert.deepEqual(cs(mk({}, [{ $ref: '#/components/parameters/Gone' }]), mk({}, [{ $ref: 'http://x' }])), []);
  assert.deepEqual(cs(mk({}, [{ name: 'l', in: 'query' }]), mk({}, [{ name: 'l', in: 'query', schema: { type: 'integer' } }])), []);
  assert.deepEqual(cs(mk({}, [{ name: 'l', in: 'query', schema: { type: 'integer' } }]), mk({}, [{ name: 'l', in: 'query' }])), []);
  assert.deepEqual(cs(mk({}, [{ name: 'l', in: 'query', required: true, schema: {} }]), mk({})), ['non-breaking|parameter-removed|POST /a query:l|the query parameter "l" is no longer accepted']);
  assert.deepEqual(cs(mk({}, [{ name: 'l', in: 'query', schema: {} }]), mk({})), ['breaking|parameter-removed|POST /a query:l|the query parameter "l" is no longer accepted']);
  assert.deepEqual(cs(mk({ deprecated: true }), mk({ deprecated: true })), []);
  assert.deepEqual(cs(mk({ deprecated: false }), mk({ deprecated: true })), ['info|deprecated|POST /a|the operation is now deprecated']);
  const body = (media: unknown) => mk({ requestBody: { content: { 'a/b': media } } });
  assert.deepEqual(cs(body({}), body({ schema: { type: 'string' } })), []);
  assert.deepEqual(cs(body({ schema: { type: 'string' } }), body({})), []);
  const resp = (r: unknown) => mk({ responses: { '200': r, '302': { description: 'd' } } });
  const hd = (h: unknown) => resp({ description: 'd', headers: { X: h } });
  assert.deepEqual(cs(hd({ schema: { type: 'string' } }), hd({})), []);
  assert.deepEqual(cs(hd({}), hd({ schema: { type: 'string' } })), []);
  assert.deepEqual(cs(hd({ schema: { type: 'string' } }), hd({ schema: { type: 'integer' } })), ['breaking|type-changed|POST /a 200/header/X|the type changed from string to integer']);
  const media = (m: unknown) => mk({ responses: { '200': { description: 'd', content: { 'a/b': m } } } });
  assert.deepEqual(cs(media({ schema: { type: 'string' } }), media({})), []);
  assert.deepEqual(cs(media({}), media({ schema: { type: 'string' } })), []);
  assert.deepEqual(cs(media({ schema: { type: 'string' } }), media({ schema: { type: ['string', 'null'] } })), ['breaking|type-widened|POST /a 200/a/b|null is now allowed (was string)']);
  assert.deepEqual(cs(resp({ description: 'd' }), mk({ responses: { '200': { description: 'd' } } })), ['warning|response-removed|POST /a 302|the 302 response is no longer declared']);
  assert.deepEqual(cs(mk({ responses: { '200': { description: 'd' }, '2XX': { description: 'd' } } }), mk({ responses: { '200': { description: 'd' } } })), ['breaking|response-removed|POST /a 2XX|the 2XX response is no longer declared']);
  assert.deepEqual(cs(mk({ responses: { '200': { description: 'd' }, '302': { description: 'd' } } }), mk({ responses: { '200': { description: 'd' }, '302': { description: 'd' } } })), []);
  assert.deepEqual(cs(mk({ requestBody: { required: true, content: { 'a/b': {} } } }), mk({ requestBody: { content: { 'a/b': {} } } })), ['non-breaking|body-now-optional|POST /a body|the request body is now optional']);
  assert.deepEqual(cs(mk({ responses: { '200': { description: 'd' }, '302': { description: 'd' } } }), mk({ responses: { '200': { description: 'd' }, '4XX': { description: 'd' } } })).map((x) => x.split('|').slice(0, 3).join('|')), ['warning|response-removed|POST /a 302', 'non-breaking|response-added|POST /a 4XX']);
  assert.deepEqual(cs(mk({ requestBody: { content: { 'a/b': {} } } }), mk({})), ['breaking|body-removed|POST /a body|the request body is no longer accepted']);
});

test('diff: severity of a media type or security change at the document level', () => {
  const mk = (security: unknown, opSecurity?: unknown): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, ...(security !== undefined ? { security } : {}), paths: { '/a': { get: { operationId: 'a', ...(opSecurity !== undefined ? { security: opSecurity } : {}), responses: OK200 } } } }) as never;
  const r = (a: OpenApiDocument, b: OpenApiDocument) => diff(a, b).map((c) => `${c.severity}|${c.rule}`);
  assert.deepEqual(r(mk([{ k: [] }]), mk([{ k: [] }], [{ k: [] }])), []);
  assert.deepEqual(r(mk([{ k: [] }]), mk([{ k: ['s'] }])), ['warning|security-changed']);
  assert.deepEqual(r(mk([{ k: [] }]), mk(undefined, [])), ['non-breaking|security-removed']);
  assert.deepEqual(r(mk(undefined), mk([{ k: [] }])), ['breaking|security-added']);
  assert.deepEqual(r(mk([{ k: [] }]), mk(undefined, [{ z: [] }])), ['warning|security-changed']);
});

test('verifyResponse: an undeclared status names the ones that are declared, header numbers and booleans, media type spacing', () => {
  const d = doc({ '/a': { get: { operationId: 'a', responses: { '200': { description: 'd', headers: { 'X-N': { schema: { type: 'number' } }, 'X-S': { schema: { type: 'string' } }, 'X-B': { schema: { type: 'boolean' } } }, content: { 'application/json': { schema: { type: 'string' } } } }, '404': { description: 'd' } } } } });
  const v = (res: object) => verifyResponse(d, { operationId: 'a' }, res as never).map((p) => `${p.path} ${p.message}`);
  assert.deepEqual(v({ status: 500 }), ['/500 status 500 is not declared; the document declares 200, 404']);
  const ok = { 'content-type': 'application/json', 'x-s': 'x' };
  for (const good of ['1', '-1', '1.5', '1e3', '1E3', '1e+3', '1.5e-3', '0']) assert.deepEqual(v({ status: 200, headers: { ...ok, 'x-n': good }, body: 'b' }), [], good);
  for (const bad of ['', '1.', '.5', '1e', '1e+', 'abc', '--1', '1 ', '0x10', '1e3e3', '+1']) assert.equal(v({ status: 200, headers: { ...ok, 'x-n': bad }, body: 'b' }).length, 1, JSON.stringify(bad));
  assert.deepEqual(v({ status: 200, headers: { ...ok, 'x-s': '12' }, body: 'b' }), []);
  assert.deepEqual(v({ status: 200, headers: { ...ok, 'x-b': 'TRUE' }, body: 'b' }), ['/header/X-B must be boolean, not string']);
  assert.deepEqual(v({ status: 200, headers: { ...ok, 'x-b': 'false' }, body: 'b' }), []);
  assert.deepEqual(v({ status: 200, headers: { 'content-type': ' application/json ; charset=utf-8' }, body: 'b' }), []);
});

test('contract: a security scheme or a route with only the keys it has produces the exact shape', () => {
  const d = build({ info: { title: 'T', version: '1' }, securitySchemes: { k: { type: 'apiKey', name: 'k', in: 'header' } }, routes: [{ method: 'get', path: '/a', operationId: 'a', responses: { '200': { description: 'ok' } }, security: [{ name: 'k' }] }] });
  assert.deepEqual(contract(d), [{ operationId: 'a', method: 'GET', path: '/a', request: { url: '/a', query: {}, headers: {} }, statuses: ['200'] }]);
  assert.equal('body' in contract(d)[0]!.request, false);
});

// ---------------------------------------------------------------- nesting limits, one exact boundary each

const nest = (n: number, wrap: (c: unknown) => unknown, inner: unknown): unknown => {
  let c = inner;
  for (let i = 0; i < n; i++) c = wrap(c);
  return c;
};
/** The smallest depth at which the answer differs from the answer at depth 0. */
const flipsAt = (answer: (n: number) => unknown): number => {
  const first = JSON.stringify(answer(0));
  for (let n = 1; n < 90; n++) if (JSON.stringify(answer(n)) !== first) return n;
  return -1;
};
const respDoc = (schema: unknown, components: Record<string, unknown> = {}): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, components: { schemas: components as never }, paths: { '/a': { get: { operationId: 'a', responses: { '200': { description: 'ok', content: { 'application/json': { schema } } } } } } } });
const nullableFlagged = (schema: unknown) => errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', schema }], responses: OK200 } } })).some((e) => e.includes('nullable'));

test('validateValue: the depth limit is 40 for conditions, excluded shapes and property-name schemas', () => {
  assert.equal(flipsAt((n) => msgs({ propertyNames: nest(n, (c) => ({ allOf: [c] }), {}) }, { a: 1 }).length), 40);
  assert.equal(flipsAt((n) => msgs({ if: nest(n, (c) => ({ allOf: [c] }), {}), then: false }, 1)), 40);
  assert.equal(flipsAt((n) => msgs({ not: nest(n, (c) => ({ allOf: [c] }), {}) }, 1)), 40);
});

test('check: a nullable keyword is found down to 40 levels of properties, not, allOf, prefixItems or items, and no deeper', () => {
  const N = { nullable: true };
  for (const wrap of [(c: unknown) => ({ properties: { a: c } }), (c: unknown) => ({ not: c }), (c: unknown) => ({ allOf: [c] }), (c: unknown) => ({ prefixItems: [c] }), (c: unknown) => ({ items: c })]) assert.equal(flipsAt((n) => nullableFlagged(nest(n, wrap, N))), 41);
  assert.equal(errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', schema: { allOf: [{ nullable: true }, { type: 'nope' }] } }], responses: OK200 } } })).length, 2);
});

test('exampleFor: it follows allOf, oneOf, anyOf, properties and items six levels down and then gives up with null', () => {
  for (const wrap of [(c: unknown) => ({ allOf: [c] }), (c: unknown) => ({ oneOf: [c] }), (c: unknown) => ({ anyOf: [c] }), (c: unknown) => ({ type: 'object', properties: { a: c } }), (c: unknown) => ({ type: 'array', items: c })]) {
    assert.equal(flipsAt((n) => JSON.stringify(exampleFor(nest(n, wrap, { const: 'x' }) as never)).includes('x')), 7);
  }
});

test('diff: schemas are compared 20 levels down through items, properties and additionalProperties, 10 through allOf and 19 through $ref', () => {
  const changed = (wrap: (c: unknown) => unknown) => flipsAt((n) => diff(respDoc(nest(n, wrap, { type: 'string' })), respDoc(nest(n, wrap, { type: 'integer' }))).length > 0);
  assert.equal(changed((c) => ({ items: c })), 21);
  assert.equal(changed((c) => ({ properties: { a: c } })), 21);
  assert.equal(changed((c) => ({ additionalProperties: c })), 21);
  assert.equal(changed((c) => ({ allOf: [c] })), 11);
  const chain = (n: number, leaf: string) => {
    const sc: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) sc[`R${i}`] = { $ref: `#/components/schemas/R${i + 1}` };
    sc[`R${n}`] = { type: leaf };
    return sc;
  };
  const entry = { $ref: '#/components/schemas/R0' };
  assert.equal(flipsAt((n) => diff(respDoc(entry, chain(n, 'string')), respDoc(entry, chain(n, 'integer'))).length > 0), 20);
});

// ---------------------------------------------------------------- examples

test('exampleFor: allOf merges objects only, a number or integer example stays inside every bound, a bad schema gives null', () => {
  assert.equal(exampleFor({ allOf: [{ type: 'string' }, { type: 'object', properties: { a: { type: 'integer' } } }] }), 'string');
  assert.deepEqual(exampleFor({ allOf: [{ type: 'object', properties: { a: { type: 'integer' } } }, { type: 'object', properties: { b: { type: 'string' } } }] }), { a: 0, b: 'string' });
  assert.equal(exampleFor({ type: 'number', exclusiveMinimum: 4, maximum: 4.5 }), 4.5);
  assert.equal(exampleFor({ type: 'integer', minimum: 4.2, exclusiveMaximum: 4.5 }), 4);
  assert.equal(exampleFor({ type: 'integer', minimum: 4.5, exclusiveMaximum: 5 }), 4);
  for (const bad of [null, 5, 'x', []]) assert.equal(exampleFor(bad as never), null);
  assert.equal(contract({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: { '/a': { post: { operationId: 'a', requestBody: { content: { 'a/b': null } }, responses: OK200 } } } } as never)[0]!.request.body, undefined);
});

// ---------------------------------------------------------------- diff details

test('diff: a type that changes is widened only for integer to number, and its message names every type', () => {
  const kinds = (a: unknown, b: unknown, which: 'request' | 'response' = 'response') => {
    const mk = (schema: unknown): OpenApiDocument => which === 'response' ? respDoc(schema) : ({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: { '/a': { post: { operationId: 'a', requestBody: { content: { 'application/json': { schema } } }, responses: OK200 } } } } as never);
    return diff(mk(a), mk(b)).map((c) => `${c.severity} ${c.rule} ${c.message}`);
  };
  assert.deepEqual(kinds({ type: 'integer' }, { type: 'number' }), ['breaking type-widened number is now allowed (was integer)']);
  assert.deepEqual(kinds({ type: 'string' }, { type: 'number' }), ['breaking type-changed the type changed from string to number']);
  assert.deepEqual(kinds({ type: ['integer', 'string'] }, { type: 'number' }), ['breaking type-changed the type changed from integer or string to number']);
  assert.deepEqual(kinds({ type: 'integer' }, { type: ['number', 'string'] }), ['breaking type-widened number, string is now allowed (was integer)']);
  assert.deepEqual(kinds({}, { type: ['null', 'string'] }, 'request'), ['breaking type-constrained the type is now null or string']);
  assert.deepEqual(kinds({ type: ['null', 'string'] }, {}), ['breaking type-unconstrained the type is no longer constrained (was null or string)']);
});

test('diff: boolean schemas and allOf compare as what they mean, and a $ref to a boolean schema is the same as writing it', () => {
  const one = (before: unknown[], after: unknown[], schemas: Record<string, unknown> = {}) => diff(respDoc({ oneOf: before }, schemas), respDoc({ oneOf: after }, schemas)).map((c) => `${c.rule} ${c.message}`);
  assert.deepEqual(one([true, { type: 'string' }], [{}, { type: 'string' }]), []);
  assert.deepEqual(one([false], [{ not: {} }]), []);
  assert.deepEqual(one([{ $ref: '#/components/schemas/T' }], [{}], { T: true }), []);
  assert.deepEqual(one([{ allOf: [{ type: 'string' }] }], [{ type: 'string' }]), []);
  const items = (a: unknown, b: unknown) => diff(respDoc({ allOf: a }), respDoc({ allOf: b })).map((c) => `${c.rule} ${c.where}`);
  assert.deepEqual(items([{ items: { type: 'string' } }], [{ items: { type: 'integer' } }]), ['type-changed GET /a 200/application/json[]']);
  assert.deepEqual(items([{ enum: ['a'] }], [{ enum: ['a', 'b'] }]), ['enum-value-added GET /a 200/application/json']);
  assert.deepEqual(items([{ properties: { a: { type: 'string' } }, required: ['a'] }, { required: ['b'], properties: { b: {} } }], [{ properties: { a: { type: 'string' } } }, { properties: { b: {} } }]), ['property-now-optional GET /a 200/application/json', 'property-now-optional GET /a 200/application/json']);
});

test('diff: a parameter $ref counts only when it points into components.parameters and exists', () => {
  const op = (parameters: unknown[]) => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: { '/a': { get: { operationId: 'a', parameters, responses: OK200 } } } }) as OpenApiDocument;
  const withP = (parameters: unknown[]): OpenApiDocument => ({ ...op(parameters), components: { parameters: { P: { name: 'p', in: 'query', required: true, schema: { type: 'string' } } } } });
  assert.deepEqual(diff(op([{ $ref: '#/other/thing' }, { $ref: '#/components/parameters/Missing' }]), op([])), []);
  assert.deepEqual(diff(withP([{ $ref: 'x#/components/parameters/P' }]), withP([])), []);
  assert.deepEqual(diff(withP([{ $ref: '#/components/parameters/P' }]), withP([])).map((c) => c.rule), ['parameter-removed']);
  assert.deepEqual(diff(withP([{ $ref: '#/components/parameters/P' }]), withP([{ $ref: '#/components/parameters/P' }])), []);
});

test('diff: a response header whose type widens is a break for a client, since a header is a response', () => {
  const withHeader = (schema: unknown): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: { '/a': { get: { operationId: 'a', responses: { '200': { description: 'ok', headers: { 'X-N': { schema } } } } } } } });
  assert.deepEqual(diff(withHeader({ type: 'string' }), withHeader({ type: ['string', 'null'] })).map((c) => `${c.severity} ${c.rule} ${c.where}`), ['breaking type-widened GET /a 200/header/X-N']);
});

// ---------------------------------------------------------------- documents and responses

test('check: openapi must be the text 3.1.x, a path template that merely lacks a parameter is not a clash, a reference must sit at the start of the pointer', () => {
  for (const openapi of [['3.1.0'], { toString: () => '3.1.0' }, 31, undefined]) assert.match(errs({ ...doc({}), openapi }).join('\n'), /\/openapi must be 3\.1\.x/, String(openapi));
  assert.deepEqual(errs(doc({ '/a/{id}': { get: { operationId: 'a', parameters: [{ name: 'id', in: 'path', required: true, schema: {} }], responses: OK200 } }, '/a/': { get: { operationId: 'b', responses: OK200 } } })), []);
  assert.deepEqual(errs(doc({ '/a/{id}': { get: { operationId: 'a', parameters: [{ name: 'id', in: 'path', required: true, schema: {} }], responses: OK200 } }, '/a/{name}': { get: { operationId: 'b', parameters: [{ name: 'name', in: 'path', required: true, schema: {} }], responses: OK200 } } })), ['/paths/~1a~1{name} is the same path as /a/{id}; templated paths that differ only in parameter names are ambiguous']);
  const d = respDoc({ $ref: 'x#/components/schemas/A' }, { A: { type: 'string' } });
  assert.deepEqual(verifyResponse(d, { operationId: 'a' }, { status: 200, headers: { 'content-type': 'application/json' }, body: 'x' }).map((p) => p.message), ['the reference x#/components/schemas/A does not exist']);
});

test('verifyResponse: number headers may have a fraction or an exponent, a string header stays text, a boolean header is true or false', () => {
  const d = (schema: unknown): OpenApiDocument => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: { '/a': { get: { operationId: 'a', responses: { '200': { description: 'd', headers: { 'X-H': { schema } } } } } } } });
  const v = (schema: unknown, value: string) => verifyResponse(d(schema), { operationId: 'a' }, { status: 200, headers: { 'X-H': value } }).map((p) => p.message);
  for (const ok of ['1.25', '1e10', '2.5E-12', '-3', '4E+2']) assert.deepEqual(v({ type: 'number' }, ok), [], ok);
  for (const bad of ['1.', '.5', '1e', '1e+', '--1', '1.2.3']) assert.deepEqual(v({ type: 'number' }, bad), ['must be number, not string'], bad);
  assert.deepEqual(v({ type: 'string' }, 'true'), []);
  assert.deepEqual(v({ type: 'string', const: 'false' }, 'false'), []);
  assert.deepEqual(v({ type: 'boolean', const: true }, 'true'), []);
  assert.deepEqual(v({ type: 'boolean', const: false }, 'false'), []);
  assert.deepEqual(v({ type: 'boolean', const: true }, 'false'), ['must be true']);
  assert.deepEqual(v({ type: 'boolean', const: false }, 'true'), ['must be false']);
});

// ---------------------------------------------------------------- malformed documents are refused

test('check: a schema must be an object or a boolean, and each keyword has the value type JSON Schema gives it', () => {
  const s = (schema: unknown) => errs(doc({ '/a': { get: { operationId: 'a', parameters: [{ name: 'q', in: 'query', schema }], responses: OK200 } } })).map((e) => e.replace('/paths/~1a/get/parameters/0/schema', ''));
  for (const bad of [5, 'x', null, [], [{}]]) assert.deepEqual(s(bad), [' a schema must be an object, or true or false'], JSON.stringify(bad));
  assert.deepEqual(s(true), []);
  assert.deepEqual(s(false), []);
  assert.deepEqual(s({ required: 'id' }), [' required must be a list of different property names']);
  assert.deepEqual(s({ required: ['a', 'a'] }), [' required must be a list of different property names']);
  assert.deepEqual(s({ required: [1] }), [' required must be a list of different property names']);
  assert.deepEqual(s({ minimum: '5', maximum: NaN, exclusiveMinimum: null, exclusiveMaximum: 'x' }), [' minimum must be a number', ' maximum must be a number', ' exclusiveMinimum must be a number', ' exclusiveMaximum must be a number']);
  assert.deepEqual(s({ multipleOf: 0 }), [' multipleOf must be a number above 0']);
  assert.deepEqual(s({ multipleOf: -2 }), [' multipleOf must be a number above 0']);
  assert.deepEqual(s({ multipleOf: '2' }), [' multipleOf must be a number above 0']);
  assert.deepEqual(s({ multipleOf: 0.5 }), []);
  for (const k of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties']) {
    for (const bad of ['5', -1, 1.5]) assert.deepEqual(s({ [k]: bad }), [` ${k} must be a whole number, 0 or more`], `${k} ${bad}`);
    assert.deepEqual(s({ [k]: 0 }), [], k);
  }
  assert.deepEqual(s({ enum: 'a' }), [' enum must be a list']);
  assert.deepEqual(s({ uniqueItems: 'yes' }), [' uniqueItems must be true or false']);
  assert.deepEqual(s({ format: 5 }), [' format must be text']);
  assert.deepEqual(s({ pattern: 5 }), [' pattern must be text']);
  assert.deepEqual(s({ pattern: '(' }), [' the pattern ( is not a valid expression']);
  assert.deepEqual(s({ pattern: '^a+$' }), []);
  assert.deepEqual(s({ patternProperties: { '(': {} } }), [' the pattern ( is not a valid expression']);
  for (const k of ['allOf', 'anyOf', 'oneOf']) {
    assert.deepEqual(s({ [k]: {} }), [` ${k} must be a non-empty list of schemas`], k);
    assert.deepEqual(s({ [k]: [] }), [` ${k} must be a non-empty list of schemas`], k);
    assert.deepEqual(s({ [k]: [5] }), [`/${k}/0 a schema must be an object, or true or false`], k);
  }
  assert.deepEqual(s({ prefixItems: {} }), [' prefixItems must be a list of schemas']);
  for (const k of ['properties', 'patternProperties', '$defs', 'dependentSchemas']) assert.deepEqual(s({ [k]: [] }), [` ${k} must be an object of schemas`], k);
  assert.deepEqual(s({ properties: { a: 5 } }), ['/properties/a a schema must be an object, or true or false']);
  assert.deepEqual(s({ dependentRequired: { a: 'b' } }), [' dependentRequired must map a property name to a list of names']);
  assert.deepEqual(s({ dependentRequired: [] }), [' dependentRequired must map a property name to a list of names']);
  assert.deepEqual(s({ dependentRequired: { a: ['b'] } }), []);
  assert.deepEqual(s({ $ref: 5 }), [' $ref must be text']);
  assert.deepEqual(s({ items: [{}] }), [' items must be a schema, not a list']);
  assert.deepEqual(s({ additionalProperties: 5 }), ['/additionalProperties a schema must be an object, or true or false']);
});

test('check: info, tags, servers, jsonSchemaDialect and the component maps must be shaped as OpenAPI says', () => {
  const e = (extra: Record<string, unknown>) => errs({ ...doc({}), ...extra });
  assert.deepEqual(e({ info: { title: 't', version: '1', license: {} } }), ['/info/license/name is required']);
  assert.deepEqual(e({ info: { title: 't', version: '1', license: 'MIT' } }), ['/info/license/name is required']);
  assert.deepEqual(e({ info: { title: 't', version: '1', license: { name: 'MIT' } } }), []);
  assert.deepEqual(e({ info: { title: 't', version: '1', contact: 'me' } }), ['/info/contact must be an object']);
  for (const k of ['description', 'summary', 'termsOfService']) assert.deepEqual(e({ info: { title: 't', version: '1', [k]: 5 } }), [`/info/${k} must be text`], k);
  assert.deepEqual(e({ jsonSchemaDialect: 5 }), ['/jsonSchemaDialect must be a URI']);
  assert.deepEqual(e({ jsonSchemaDialect: 'not a uri' }), ['/jsonSchemaDialect must be a URI']);
  assert.deepEqual(e({ jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema' }), []);
  assert.deepEqual(e({ tags: 'x' }), ['/tags must be a list']);
  assert.deepEqual(e({ tags: [{}, null, { name: '' }] }), ['/tags/0/name is required', '/tags/1/name is required', '/tags/2/name is required']);
  assert.deepEqual(e({ tags: [{ name: 'a' }, { name: 'b' }, { name: 'a' }] }), ['/tags/2/name the tag "a" is declared twice']);
  assert.deepEqual(e({ servers: 'x' }), ['/servers must be a list']);
  assert.deepEqual(e({ servers: {} }), ['/servers must be a list']);
  assert.deepEqual(e({ components: 5 }), ['/components must be an object']);
  assert.deepEqual(e({ components: [] }), ['/components must be an object']);
  assert.deepEqual(e({ components: { schemas: [] } }), ['/components/schemas must be an object']);
  assert.deepEqual(e({ components: { parameters: 5 } }), ['/components/parameters must be an object']);
  assert.deepEqual(e({ components: { responses: { 'bad key!': {} } } }), ['/components/responses/bad key! the name may only have letters, digits, . - and _']);
  assert.deepEqual(e({ components: { responses: { 'good.key-1_': {} } } }), []);
});

test('check: each security scheme type has the fields OpenAPI requires, and a security requirement lists scopes as text', () => {
  const scheme = (sc: unknown) => errs({ ...doc({}), components: { securitySchemes: { s: sc } } });
  assert.deepEqual(scheme({ type: 'apiKey' }), ['/components/securitySchemes/s/name is required', '/components/securitySchemes/s/in must be query, header or cookie']);
  assert.deepEqual(scheme({ type: 'apiKey', name: 'k', in: 'body' }), ['/components/securitySchemes/s/in must be query, header or cookie']);
  for (const where of ['query', 'header', 'cookie']) assert.deepEqual(scheme({ type: 'apiKey', name: 'k', in: where }), []);
  assert.deepEqual(scheme({ type: 'http' }), ['/components/securitySchemes/s/scheme is required']);
  assert.deepEqual(scheme({ type: 'http', scheme: '' }), ['/components/securitySchemes/s/scheme is required']);
  assert.deepEqual(scheme({ type: 'oauth2' }), ['/components/securitySchemes/s/flows is required']);
  assert.deepEqual(scheme({ type: 'oauth2', flows: [] }), ['/components/securitySchemes/s/flows is required']);
  assert.deepEqual(scheme({ type: 'openIdConnect' }), ['/components/securitySchemes/s/openIdConnectUrl must be a URL']);
  assert.deepEqual(scheme({ type: 'openIdConnect', openIdConnectUrl: 'nope' }), ['/components/securitySchemes/s/openIdConnectUrl must be a URL']);
  assert.deepEqual(scheme({ type: 'mutualTLS' }), []);
  const sec = (security: unknown) => errs({ ...doc({}), components: { securitySchemes: { s: { type: 'http', scheme: 'basic' } } }, security });
  assert.deepEqual(sec({}), ['/security must be a list of security requirements']);
  assert.deepEqual(sec([{ s: 'read' }]), ['/security the scopes of "s" must be a list of text']);
  assert.deepEqual(sec([{ s: [1] }]), ['/security the scopes of "s" must be a list of text']);
  assert.deepEqual(sec([{ s: ['read'] }, {}]), []);
  assert.deepEqual(errs(doc({ '/a': { get: { operationId: 'a', security: 'x', responses: OK200 } } })), ['/paths/~1a/get/security must be a list of security requirements']);
});

test('check: paths, operations, bodies, responses and parameters have the types OpenAPI gives each field', () => {
  const op = (o: Record<string, unknown>, path = '/a') => errs(doc({ [path]: { get: { operationId: 'a', responses: OK200, ...o } } }));
  assert.deepEqual(op({}, '/a?x=1'), ['/paths/~1a?x=1 a path has no query string or fragment']);
  assert.deepEqual(op({}, '/a#top'), ['/paths/~1a#top a path has no query string or fragment']);
  for (const path of ['/a/{id', '/a/id}', '/a/{}', '/a/{{id}}']) assert.ok(op({}, path).includes(`/paths/${path.replace(/\//g, '~1')} the braces of a path template are unbalanced or empty`), path);
  assert.ok(errs(doc({ '/a/{id}/{id}': { get: { operationId: 'a', parameters: [{ name: 'id', in: 'path', required: true, schema: {} }], responses: OK200 } } })).includes('/paths/~1a~1{id}~1{id} a path parameter name is used twice in the path'));
  assert.deepEqual(errs(doc({ 'x-note': 'anything', '/a': { get: { operationId: 'a', responses: OK200 } } })), []);
  assert.deepEqual(op({ operationId: 5 }), ['/paths/~1a/get/operationId must be text']);
  assert.deepEqual(op({ deprecated: 'yes' }), ['/paths/~1a/get/deprecated must be true or false']);
  assert.deepEqual(op({ tags: 'x' }), ['/paths/~1a/get/tags must be a list of text']);
  assert.deepEqual(op({ tags: ['a', 5] }), ['/paths/~1a/get/tags must be a list of text']);
  assert.deepEqual(op({ tags: ['a'], deprecated: true, summary: 's', description: 'd' }), []);
  for (const k of ['summary', 'description']) assert.deepEqual(op({ [k]: 5 }), [`/paths/~1a/get/${k} must be text`], k);
  assert.deepEqual(errs(doc({ '/a': { get: { responses: OK200 } } })), []);
  assert.deepEqual(op({ responses: { '200': { description: 5 } } }), ['/paths/~1a/get/responses/200/description is required']);
  assert.deepEqual(op({ responses: { '200': { description: 'd', headers: 5 } } }), ['/paths/~1a/get/responses/200/headers must be an object']);
  assert.deepEqual(errs(doc({ '/a': { post: { operationId: 'a', requestBody: 5, responses: OK200 } } })), ['/paths/~1a/post/requestBody must be an object']);
  assert.deepEqual(errs(doc({ '/a': { post: { operationId: 'a', requestBody: { required: 'yes', content: { 'a/b': {} } }, responses: OK200 } } })), ['/paths/~1a/post/requestBody/required must be true or false']);
  assert.deepEqual(op({ parameters: [{ name: 'q', in: 'query', required: 'yes', schema: {} }] }), ['/paths/~1a/get/parameters/0/required must be true or false']);
  assert.deepEqual(op({ parameters: [{ name: 'q', in: 'query', example: 1, examples: { a: { value: 1 } }, schema: {} }] }), ['/paths/~1a/get/parameters/0 has both example and examples; it may have only one']);
  assert.deepEqual(op({ responses: { '200': { description: 'd', content: 5 } } }), ['/paths/~1a/get/responses/200/content must be an object']);
  assert.deepEqual(op({ responses: { '200': { description: 'd', content: { 'a/b': 5 } } } }), ['/paths/~1a/get/responses/200/content/a~1b must be an object']);
  for (const key of ['json', 'application/', '/json', 'application json', '']) assert.deepEqual(op({ responses: { '200': { description: 'd', content: { [key]: {} } } } }), [`/paths/~1a/get/responses/200/content/${key.replace(/\//g, '~1')} "${key}" is not a media type like application/json`], key);
  for (const key of ['application/json', 'application/vnd.api+json', 'text/plain; charset=utf-8', '*/*', 'image/*']) assert.deepEqual(op({ responses: { '200': { description: 'd', content: { [key]: {} } } } }), [], key);
  assert.deepEqual(op({ responses: { '200': { description: 'd', content: { 'a/b': { example: 1, examples: {} } } } } }), ['/paths/~1a/get/responses/200/content/a~1b has both example and examples; it may have only one']);
});

test('formats: a uri has no spaces, non-ASCII or stray percent signs, an email has no empty parts, an ipv4 no leading zeros', () => {
  const fm = (format: string, value: string) => msgs({ type: 'string', format }, value);
  for (const bad of ['http://x.com/a b', 'http://x.com/é', 'http://x.com/%zz', 'http://x.com/%4', 'http://x.com/<a>', 'http://x.com/"q"', 'http://x.com/\u0000', 'http://x.com/a\\b', 'http://x.com/{a}']) assert.deepEqual(fm('uri', bad), [' must be a valid uri'], JSON.stringify(bad));
  for (const good of ['http://x.com/a%20b', 'https://user@x.com:8080/p/a?b=c&d=e#frag', 'mailto:a@b.co', 'urn:isbn:0451450523', 'http://[::1]/x', "http://x.com/!$&'()*+,;=:@"]) assert.deepEqual(fm('uri', good), [], good);
  for (const bad of ['a..b@x.co', '.a@x.co', 'a.@x.co', 'a@x..co', 'a@.x.co', 'a@x.co.', 'a@x', 'a b@x.co']) assert.deepEqual(fm('email', bad), [' must be a valid email'], bad);
  for (const good of ['a.b@x.co', 'a+b@sub.x.co', 'a@b.co']) assert.deepEqual(fm('email', good), [], good);
  for (const bad of ['01.2.3.4', '1.02.3.4', '1.2.03.4', '1.2.3.04', '00.1.1.1', '1.1.1.000', '001.1.1.1', '1.1.1.1.1']) assert.deepEqual(fm('ipv4', bad), [' must be a valid ipv4'], bad);
  for (const good of ['0.0.0.0', '9.9.9.9', '10.20.30.40', '100.199.200.249', '250.251.255.255']) assert.deepEqual(fm('ipv4', good), [], good);
});
