import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, validate, infer, example, diff, isCompatible, jsonEqual, SchemaError, SchemaLimitError, type SchemaValue } from './index.ts';

const ok = (s: SchemaValue, i: unknown, o = {}) => validate(s, i, o).valid;
const msgs = (s: SchemaValue, i: unknown) => validate(s, i).problems.map((p) => `${p.path}|${p.code}`);

test('type keyword including integer and arrays of types', () => {
  assert.equal(ok({ type: 'string' }, 'a'), true);
  assert.equal(ok({ type: 'string' }, 1), false);
  assert.equal(ok({ type: 'integer' }, 3), true);
  assert.equal(ok({ type: 'integer' }, 3.0), true);
  assert.equal(ok({ type: 'integer' }, 3.5), false);
  assert.equal(ok({ type: 'number' }, 3), true);
  assert.equal(ok({ type: ['string', 'null'] }, null), true);
  assert.equal(ok({ type: 'object' }, []), false);
  assert.equal(ok({ type: 'array' }, {}), false);
  assert.equal(ok({ type: 'number' }, NaN), false);
});

test('enum and const use deep equality', () => {
  assert.equal(ok({ enum: [1, 'a', { x: [1, 2] }] }, { x: [1, 2] }), true);
  assert.equal(ok({ enum: [1, 'a'] }, 2), false);
  assert.equal(ok({ const: { a: 1, b: 2 } }, { b: 2, a: 1 }), true);
  assert.equal(ok({ const: 1 }, '1'), false);
  assert.equal(jsonEqual([1, { a: 2 }], [1, { a: 2 }]), true);
});

test('numeric keywords', () => {
  assert.equal(ok({ minimum: 5 }, 5), true);
  assert.equal(ok({ minimum: 5 }, 4.9), false);
  assert.equal(ok({ exclusiveMinimum: 5 }, 5), false);
  assert.equal(ok({ maximum: 5 }, 5), true);
  assert.equal(ok({ exclusiveMaximum: 5 }, 5), false);
  assert.equal(ok({ multipleOf: 0.1 }, 0.3), true);
  assert.equal(ok({ multipleOf: 0.01 }, 19.99), true);
  assert.equal(ok({ multipleOf: 3 }, 10), false);
  assert.equal(ok({ minimum: 5 }, 'a'), true);
});

test('string keywords count code points', () => {
  assert.equal(ok({ maxLength: 1 }, '😀'), true);
  assert.equal(ok({ minLength: 2 }, '😀'), false);
  assert.equal(ok({ pattern: '^[a-z]+$' }, 'abc'), true);
  assert.equal(ok({ pattern: '^[a-z]+$' }, 'ab1'), false);
  assert.equal(ok({ pattern: 'b' }, 'abc'), true);
});

test('formats are asserted by default and can be annotation-only', () => {
  assert.equal(ok({ format: 'date' }, '2024-02-29'), true);
  assert.equal(ok({ format: 'date' }, '2023-02-29'), false);
  assert.equal(ok({ format: 'date-time' }, '2024-01-15T12:00:00Z'), true);
  assert.equal(ok({ format: 'date-time' }, '2024-01-15 12:00:00'), false);
  assert.equal(ok({ format: 'email' }, 'a@b.co'), true);
  assert.equal(ok({ format: 'email' }, 'a@b'), false);
  assert.equal(ok({ format: 'uuid' }, '123e4567-e89b-42d3-a456-426614174000'), true);
  assert.equal(ok({ format: 'ipv4' }, '256.1.1.1'), false);
  assert.equal(ok({ format: 'ipv4' }, '192.168.0.1'), true);
  assert.equal(ok({ format: 'ipv6' }, '2001:db8::1'), true);
  assert.equal(ok({ format: 'ipv6' }, '2001:db8::1::2'), false);
  assert.equal(ok({ format: 'hostname' }, '-bad.example'), false);
  assert.equal(ok({ format: 'date' }, 'nope', { formats: 'annotate' }), true);
  assert.equal(ok({ format: 'unknown-thing' }, 'x'), true);
});

test('array keywords', () => {
  assert.equal(ok({ minItems: 2 }, [1]), false);
  assert.equal(ok({ maxItems: 1 }, [1, 2]), false);
  assert.equal(ok({ uniqueItems: true }, [1, 2, 1]), false);
  assert.equal(ok({ uniqueItems: true }, [{ a: 1, b: 2 }, { b: 2, a: 1 }]), false);
  assert.equal(ok({ uniqueItems: true }, [1, '1']), true);
  assert.equal(ok({ items: { type: 'integer' } }, [1, 2, 'x']), false);
  assert.equal(ok({ prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false }, ['a', 1]), true);
  assert.equal(ok({ prefixItems: [{ type: 'string' }], items: false }, ['a', 1]), false);
  assert.equal(ok({ contains: { const: 2 } }, [1, 2]), true);
  assert.equal(ok({ contains: { const: 2 } }, [1, 3]), false);
  assert.equal(ok({ contains: { const: 2 }, minContains: 2 }, [2, 1, 2]), true);
  assert.equal(ok({ contains: { const: 2 }, maxContains: 1 }, [2, 2]), false);
  assert.equal(ok({ contains: { const: 2 }, minContains: 0 }, [1]), true);
});

test('object keywords', () => {
  const s = { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'], additionalProperties: false };
  assert.equal(ok(s, { a: 1 }), true);
  assert.deepEqual(msgs(s, {}), ['a|required']);
  assert.deepEqual(msgs(s, { a: 1, b: 2 }), ['b|false']);
  assert.equal(ok({ minProperties: 1 }, {}), false);
  assert.equal(ok({ maxProperties: 1 }, { a: 1, b: 2 }), false);
  assert.equal(ok({ patternProperties: { '^x-': { type: 'string' } } }, { 'x-a': 'v' }), true);
  assert.equal(ok({ patternProperties: { '^x-': { type: 'string' } } }, { 'x-a': 1 }), false);
  assert.equal(ok({ propertyNames: { maxLength: 2 } }, { abc: 1 }), false);
  assert.equal(ok({ dependentRequired: { a: ['b'] } }, { a: 1 }), false);
  assert.equal(ok({ dependentRequired: { a: ['b'] } }, { b: 1 }), true);
  assert.equal(ok({ dependentSchemas: { a: { required: ['b'] } } }, { a: 1 }), false);
});

test('error paths use the validate block style and pointers', () => {
  const s = { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { qty: { type: 'integer', minimum: 1 } } } } } };
  const r = validate(s, { items: [{ qty: 1 }, { qty: 0 }] });
  assert.equal(r.valid, false);
  const p = r.problems[0]!;
  assert.equal(p.path, 'items[1].qty');
  assert.equal(p.pointer, '/items/1/qty');
  assert.equal(p.code, 'minimum');
  assert.equal(p.schemaPath, '/properties/items/items/properties/qty/minimum');
  assert.equal(p.message, 'must be at least 1');
  assert.equal(validate({ type: 'string' }, 1).problems[0]!.path, '(input)');
});

test('all problems are reported together', () => {
  const s = { properties: { a: { type: 'string' }, b: { type: 'integer' } }, required: ['c'] };
  assert.deepEqual(msgs(s, { a: 1, b: 'x' }).sort(), ['a|type', 'b|type', 'c|required']);
});

test('allOf, anyOf, oneOf, not', () => {
  assert.equal(ok({ allOf: [{ type: 'integer' }, { minimum: 2 }] }, 1), false);
  assert.equal(ok({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, 1), true);
  assert.equal(ok({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, null), false);
  assert.equal(ok({ oneOf: [{ minimum: 1 }, { maximum: 5 }] }, 3), false);
  assert.match(validate({ oneOf: [{ minimum: 1 }, { maximum: 5 }] }, 3).problems[0]!.message, /matches 2/);
  assert.equal(ok({ oneOf: [{ minimum: 1 }, { maximum: 5 }] }, 10), true);
  assert.equal(ok({ not: { type: 'string' } }, 1), true);
  assert.equal(ok({ not: { type: 'string' } }, 'a'), false);
});

test('if/then/else', () => {
  const s = { if: { properties: { country: { const: 'US' } }, required: ['country'] }, then: { required: ['zip'] }, else: { required: ['postcode'] } };
  assert.equal(ok(s, { country: 'US', zip: '1' }), true);
  assert.equal(ok(s, { country: 'US' }), false);
  assert.equal(ok(s, { country: 'UK', postcode: 'x' }), true);
  assert.equal(ok(s, { country: 'UK' }), false);
});

test('boolean schemas', () => {
  assert.equal(ok(true, 1), true);
  assert.equal(ok(false, 1), false);
  assert.equal(ok({ properties: { a: false } }, { a: 1 }), false);
  assert.equal(ok({ properties: { a: false } }, {}), true);
});

test('$ref with $defs, recursion and pointer escapes', () => {
  const s = { $defs: { node: { type: 'object', properties: { next: { $ref: '#/$defs/node' }, v: { type: 'integer' } } }, 'a/b': { type: 'string' } }, $ref: '#/$defs/node' };
  assert.equal(ok(s, { v: 1, next: { v: 2, next: {} } }), true);
  assert.equal(ok(s, { v: 1, next: { v: 'x' } }), false);
  assert.equal(ok({ $defs: { 'a/b': { type: 'string' } }, $ref: '#/$defs/a~1b' }, 1), false);
});

test('$anchor, $id and external documents supplied by the caller', () => {
  const s = { $id: 'https://example.com/root', $defs: { x: { $anchor: 'thing', type: 'integer' } }, properties: { a: { $ref: '#thing' }, b: { $ref: 'https://example.com/other' } } };
  const other = { $id: 'https://example.com/other', type: 'string' };
  const v = compile(s, { schemas: [other] });
  assert.equal(v.validate({ a: 1, b: 'x' }).valid, true);
  assert.equal(v.validate({ a: 'x' }).valid, false);
  assert.equal(v.validate({ b: 1 }).valid, false);
  assert.throws(() => compile(s), SchemaError);
});

test('refs to unknown places fail at compile time and never fetch', () => {
  assert.throws(() => compile({ $ref: '#/$defs/missing' }), SchemaError);
  assert.throws(() => compile({ $ref: 'http://169.254.169.254/latest' }), /never fetched/);
  assert.throws(() => compile({ $ref: '#nope' }), SchemaError);
});

test('a $ref cycle without progress stops with a limit error', () => {
  const s = { $defs: { a: { $ref: '#/$defs/a' } }, $ref: '#/$defs/a' };
  assert.throws(() => validate(s, 1), SchemaLimitError);
});

test('unevaluatedProperties sees through allOf, $ref and if', () => {
  const s = { allOf: [{ properties: { a: true } }], properties: { b: true }, unevaluatedProperties: false };
  assert.equal(ok(s, { a: 1, b: 2 }), true);
  assert.equal(ok(s, { a: 1, c: 2 }), false);
  const viaRef = { $defs: { base: { properties: { id: true } } }, $ref: '#/$defs/base', unevaluatedProperties: false };
  assert.equal(ok(viaRef, { id: 1 }), true);
  assert.equal(ok(viaRef, { id: 1, x: 1 }), false);
  const failed = { anyOf: [{ properties: { a: true }, required: ['z'] }, { properties: { b: true } }], unevaluatedProperties: false };
  assert.equal(ok(failed, { a: 1 }), false);
  assert.equal(ok(failed, { b: 1 }), true);
});

test('unevaluatedItems', () => {
  assert.equal(ok({ prefixItems: [true], unevaluatedItems: false }, [1]), true);
  assert.equal(ok({ prefixItems: [true], unevaluatedItems: false }, [1, 2]), false);
  assert.equal(ok({ contains: { const: 1 }, unevaluatedItems: false }, [1, 1]), true);
  assert.equal(ok({ contains: { const: 1 }, unevaluatedItems: false }, [1, 2]), false);
});

test('hostile: invalid patterns rejected at compile, long inputs not run through patterns', () => {
  assert.throws(() => compile({ pattern: '(' }), SchemaError);
  assert.throws(() => compile({ pattern: 'a'.repeat(1001) }), SchemaError);
  const r = validate({ pattern: '^(a+)+$' }, 'a'.repeat(50_000));
  assert.equal(r.valid, false);
  assert.match(r.problems[0]!.message, /too long/);
});

test('hostile: deep instance is cut off, problems are capped', () => {
  let deep: unknown = 1;
  for (let i = 0; i < 200; i++) deep = [deep];
  assert.throws(() => validate({ $defs: { n: { items: { $ref: '#/$defs/n' } } }, $ref: '#/$defs/n' }, deep), SchemaLimitError);
  const r = validate({ items: { type: 'string' } }, Array.from({ length: 1000 }, () => 1), { maxProblems: 5 });
  assert.equal(r.problems.length, 5);
});

test('hostile: __proto__ in instances is plain data', () => {
  const inst = JSON.parse('{"__proto__": {"x": 1}}');
  assert.equal(ok({ additionalProperties: false }, inst), false);
  assert.equal(ok({ properties: { x: { type: 'string' } } }, inst), true);
  assert.equal(ok({ required: ['toString'] }, {}), false);
});

test('compile rejects non-schemas and conflicting ids', () => {
  assert.throws(() => compile(5 as unknown as SchemaValue), SchemaError);
  assert.throws(() => compile({ $defs: { a: { $id: 'urn:x:a', type: 'string' }, b: { $id: 'urn:x:a', type: 'integer' } } }), SchemaError);
  assert.throws(() => compile({ $defs: { a: { $anchor: 'z' }, b: { $anchor: 'z' } } }), SchemaError);
});

test('infer builds a schema accepting every sample', () => {
  const samples = [{ id: 1, name: 'a', tags: ['x'], when: '2024-01-15' }, { id: 2, name: 'b', tags: [], note: null }];
  const s = infer(samples) as Record<string, unknown>;
  assert.deepEqual(s.required, ['id', 'name', 'tags']);
  const v = compile(s as SchemaValue);
  for (const x of samples) assert.equal(v.validate(x).valid, true);
  assert.equal(v.validate({ id: 'x', name: 'a', tags: [] }).valid, false);
  const props = s.properties as Record<string, Record<string, unknown>>;
  assert.equal(props.id!.type, 'integer');
  assert.deepEqual(props.note!.type, 'null');
  assert.equal(props.when!.format, 'date');
  assert.equal((infer([1, 2.5]) as Record<string, unknown>).type, 'number');
  assert.deepEqual((infer([1, 'a']) as Record<string, unknown>).type, ['integer', 'string']);
});

test('example generates valid instances', () => {
  const s: SchemaValue = { type: 'object', required: ['id', 'email', 'tags', 'kind'], properties: { id: { type: 'integer', minimum: 10, maximum: 20 }, email: { type: 'string', format: 'email' }, tags: { type: 'array', minItems: 2, items: { type: 'string', minLength: 3 }, uniqueItems: true }, kind: { enum: ['a', 'b'] }, opt: { type: 'string' } } };
  const e = example(s) as Record<string, unknown>;
  assert.equal(e.id, 10);
  assert.equal(e.email, 'user@example.com');
  assert.equal((e.tags as unknown[]).length, 2);
  assert.equal(e.kind, 'a');
  assert.equal('opt' in e, false);
  assert.equal(compile(s).validate(e).valid, true);
  assert.equal(example({ type: 'integer', exclusiveMinimum: 5, multipleOf: 4 }), 8);
  assert.equal(example({ $defs: { d: { type: 'string', minLength: 3 } }, $ref: '#/$defs/d' }), 'aaa');
  assert.equal(example({ oneOf: [{ type: 'string', pattern: '^x$', examples: ['x'] }, { type: 'integer' }] }), 'x');
  assert.deepEqual(example({ allOf: [{ properties: { a: { const: 1 } }, required: ['a'] }, { properties: { b: { const: 2 } }, required: ['b'] }] }), { a: 1, b: 2 });
});

test('example refuses what it cannot do and picks via injected rng', () => {
  assert.throws(() => example(false), SchemaError);
  assert.throws(() => example({ type: 'string', pattern: '^[a-z]{3}$' }), SchemaError);
  assert.throws(() => example({ $defs: { n: { type: 'object', required: ['n'], properties: { n: { $ref: '#/$defs/n' } } } }, $ref: '#/$defs/n' }), SchemaError);
  assert.equal(example({ enum: ['a', 'b', 'c'] }, { rng: () => 0.99 }), 'c');
});

const base: SchemaValue = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 }, name: { type: 'string', maxLength: 10 }, kind: { enum: ['a', 'b'] } } };

test('diff: compatible changes for an input contract', () => {
  const next: SchemaValue = { type: 'object', required: [], properties: { id: { type: 'integer', minimum: 0 }, name: { type: 'string', maxLength: 20 }, kind: { enum: ['a', 'b', 'c'] }, extra: true } };
  const d = diff(base, next);
  assert.equal(d.every((c) => c.kind === 'compatible'), true);
  assert.deepEqual(d.map((c) => c.code).sort(), ['enum', 'maxLength', 'minimum', 'property-added', 'required']);
  assert.equal(isCompatible(base, next), true);
});

test('diff: breaking changes for an input contract carry pointers', () => {
  const next: SchemaValue = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer', minimum: 5 }, name: { type: 'string', maxLength: 5 }, kind: { enum: ['a'] } } };
  const d = diff(base, next);
  assert.equal(d.every((c) => c.kind === 'breaking'), true);
  assert.deepEqual(d.map((c) => c.at).sort(), ['/properties/id/minimum', '/properties/kind/enum', '/properties/name/maxLength', '/required']);
  assert.equal(d.find((c) => c.code === 'required')!.message, 'name is now required');
});

test('diff: output direction flips the classification', () => {
  const narrowed: SchemaValue = { ...(base as object), required: ['id', 'name'] };
  assert.equal(isCompatible(base, narrowed, { direction: 'input' }), false);
  assert.equal(isCompatible(base, narrowed, { direction: 'output' }), true);
});

test('diff: type changes, closing objects and unchanged schemas', () => {
  assert.deepEqual(diff(base, base), []);
  const t = diff({ type: 'string' }, { type: ['string', 'null'] });
  assert.deepEqual(t.map((c) => [c.kind, c.code]), [['compatible', 'type']]);
  const t2 = diff({ type: ['string', 'null'] }, { type: 'string' });
  assert.equal(t2[0]!.kind, 'breaking');
  assert.equal(diff({ type: 'number' }, { type: 'integer' })[0]!.kind, 'breaking');
  assert.equal(diff({ type: 'integer' }, { type: 'number' })[0]!.kind, 'compatible');
  const closed = diff({ type: 'object' }, { type: 'object', additionalProperties: false });
  assert.equal(closed[0]!.kind, 'breaking');
  assert.equal(diff({ $ref: '#/a' }, { $ref: '#/b' })[0]!.kind, 'breaking');
});

// ---------------------------------------------------------------- defects found by the survivors

test('a property may be named like a keyword (type, enum, default, const, required, examples): its schema still counts', () => {
  const s = { properties: { type: { $ref: '#/$defs/S' }, enum: { $ref: '#/$defs/S' }, default: { $ref: '#/$defs/S' }, const: { $ref: '#/$defs/S' }, required: { $ref: '#/$defs/S' }, examples: { $ref: '#/$defs/S' } }, $defs: { S: { type: 'string' } } };
  for (const k of ['type', 'enum', 'default', 'const', 'required', 'examples']) {
    assert.equal(ok(s, { [k]: 5 }), false, k);
    assert.equal(ok(s, { [k]: 'x' }), true, k);
  }
  // nested one level down, and in $defs and patternProperties and dependentSchemas
  const deep = { $ref: '#/$defs/n', $defs: { n: { type: 'object', properties: { default: { $ref: '#/$defs/i' } } }, i: { type: 'integer' }, type: { $ref: '#/$defs/i' } }, properties: { z: { $ref: '#/$defs/type' } } };
  assert.equal(ok(deep, { default: 'x' }), false);
  assert.equal(ok(deep, { default: 1 }), true);
  assert.equal(ok(deep, { z: 'x' }), false);
  assert.equal(ok({ patternProperties: { '^enum$': { $ref: '#/$defs/i' } }, $defs: { i: { type: 'integer' } } }, { enum: 'x' }), false);
  assert.equal(ok({ dependentSchemas: { default: { $ref: '#/$defs/o' } }, $defs: { o: { type: 'object' } } }, { default: 'x' }), true);
  assert.equal(ok({ dependentSchemas: { default: { $ref: '#/$defs/i' } }, $defs: { i: { type: 'integer' } } }, { default: 'x' }), false);
  assert.equal(ok({ dependentSchemas: { a: { properties: { type: { $ref: '#/$defs/i' } } } }, $defs: { i: { type: 'integer' } } }, { a: 1, type: 'x' }), false);
  // an $anchor and an $id inside a property called "const" are registered too
  assert.equal(ok({ properties: { const: { $anchor: 'k', type: 'string' } }, $ref: '#k' }, 5), false);
  assert.equal(ok({ $defs: { const: { $anchor: 'k', type: 'string' } }, $ref: '#k' }, 5), false);
  assert.equal(ok({ properties: { enum: { $id: 'https://x.example/e', type: 'string' } }, $ref: 'https://x.example/e' }, 5), false);
});

test('a bad pattern under a property named like a keyword is rejected at compile time, not at the first validate', () => {
  for (const k of ['default', 'enum', 'type', 'examples']) assert.throws(() => compile({ properties: { [k]: { pattern: '(' } } }), SchemaError, k);
  assert.throws(() => compile({ $defs: { const: { patternProperties: { '(': {} } } } }), SchemaError);
  // data under default/enum/const/examples is never read as a schema
  assert.doesNotThrow(() => compile({ default: { pattern: '(' }, enum: [{ pattern: '(' }], const: { $ref: 'nowhere' }, examples: [{ $ref: 'nowhere', $id: 'x' }] }));
});

test('a malformed percent escape in a $ref fragment is a SchemaError', () => {
  assert.throws(() => compile({ $ref: '#/$defs/%E0%A4%A', $defs: {} }), SchemaError);
  assert.equal(ok({ $ref: '#/$defs/a%20b', $defs: { 'a b': { type: 'string' } } }, 1), false);
  assert.equal(ok({ $ref: '#/$defs/a~1b', $defs: { 'a/b': { type: 'string' } } }, 1), false);
  assert.equal(ok({ $ref: '#/$defs/a~0b', $defs: { 'a~b': { type: 'string' } } }, 1), false);
});

test('format duration follows RFC 3339: a week count stands alone, T needs a time unit', () => {
  const dur = (s: string) => ok({ format: 'duration' }, s);
  for (const s of ['P1D', 'P1W', 'P10W', 'PT1H', 'PT0.5S', 'P1Y2M3DT4H5M6S', 'P1Y', 'P2M', 'PT5M', 'P1DT1S']) assert.equal(dur(s), true, s);
  for (const s of ['P', 'PT', 'P1Y2W', 'P1W1D', 'P1WT1H', 'P1DT', '1D', 'p1d', 'P1S', 'PT1D', 'P1H', 'P-1D', 'P1.5D', 'P1M1Y', 'PT1S1M']) assert.equal(dur(s), false, s);
});

test('diff: positional rules and additionalProperties rules that appear or disappear are reported', () => {
  const added = diff({ type: 'array' }, { type: 'array', prefixItems: [{ type: 'string' }] });
  assert.deepEqual(added.map((c) => [c.at, c.kind, c.code]), [['/prefixItems/0', 'breaking', 'prefixItems']]);
  const grown = diff({ prefixItems: [{}] }, { prefixItems: [{}, { type: 'string' }] });
  assert.deepEqual(grown.map((c) => [c.at, c.kind]), [['/prefixItems/1', 'breaking']]);
  const shrunk = diff({ prefixItems: [{}, { type: 'string' }] }, { prefixItems: [{}] });
  assert.deepEqual(shrunk.map((c) => [c.at, c.kind]), [['/prefixItems/1', 'compatible']]);
  const inner = diff({ prefixItems: [{ type: 'string' }] }, { prefixItems: [{ type: 'integer' }] });
  assert.deepEqual(inner.map((c) => c.at), ['/prefixItems/0/type', '/prefixItems/0/type']);
  assert.equal(diff({ prefixItems: [] }, {}).length, 0);

  const ruled = diff({ type: 'object' }, { type: 'object', additionalProperties: { type: 'string' } });
  assert.deepEqual(ruled.map((c) => [c.at, c.kind, c.code]), [['/additionalProperties', 'breaking', 'additionalProperties']]);
  const freed = diff({ type: 'object', additionalProperties: { type: 'string' } }, { type: 'object' });
  assert.deepEqual(freed.map((c) => [c.at, c.kind]), [['/additionalProperties', 'compatible']]);
  const toTrue = diff({ additionalProperties: { type: 'string' } }, { additionalProperties: true });
  assert.deepEqual(toTrue.map((c) => c.kind), ['compatible']);
  assert.deepEqual(diff({ additionalProperties: true }, {}), []);
  assert.deepEqual(diff({ additionalProperties: { type: 'string' } }, { additionalProperties: { type: 'string' } }), []);
  assert.deepEqual(diff({ additionalProperties: { type: 'string' } }, { additionalProperties: { type: 'integer' } }).map((c) => c.at), ['/additionalProperties/type', '/additionalProperties/type']);
  assert.equal(isCompatible({ type: 'array' }, { type: 'array', prefixItems: [{ type: 'string' }] }), false);
});

test('diff: multipleOf that every old multiple still satisfies is compatible; uniqueItems false is no change from absent', () => {
  assert.deepEqual(diff({ multipleOf: 10 }, { multipleOf: 5 }).map((c) => c.kind), ['compatible']);
  assert.deepEqual(diff({ multipleOf: 5 }, { multipleOf: 10 }).map((c) => c.kind), ['breaking']);
  assert.deepEqual(diff({ multipleOf: 5 }, { multipleOf: 7 }).map((c) => c.kind), ['breaking']);
  assert.deepEqual(diff({ multipleOf: 0.5 }, { multipleOf: 0.25 }).map((c) => c.kind), ['compatible']);
  assert.deepEqual(diff({}, { multipleOf: 2 }).map((c) => c.kind), ['breaking']);
  assert.deepEqual(diff({ multipleOf: 2 }, {}).map((c) => c.kind), ['compatible']);
  assert.deepEqual(diff({}, { uniqueItems: false }), []);
  assert.deepEqual(diff({ uniqueItems: false }, {}), []);
  assert.deepEqual(diff({}, { uniqueItems: true }).map((c) => c.kind), ['breaking']);
  assert.deepEqual(diff({ uniqueItems: true }, { uniqueItems: false }).map((c) => c.kind), ['compatible']);
  assert.deepEqual(diff({ uniqueItems: true }, {}).map((c) => c.kind), ['compatible']);
});

// ---------------------------------------------------------------- every keyword reports code, message, path, pointer and schema path

const one = (s: SchemaValue, i: unknown) => {
  const r = validate(s, i);
  assert.equal(r.valid, false);
  return r.problems.map((p) => ({ path: p.path, code: p.code, message: p.message, pointer: p.pointer, schemaPath: p.schemaPath }));
};

test('problem objects: type, enum, const, numbers', () => {
  assert.deepEqual(one({ type: 'string' }, 5), [{ path: '(input)', code: 'type', message: 'expected string, got integer', pointer: '', schemaPath: '/type' }]);
  assert.deepEqual(one({ type: ['string', 'null'] }, 1.5), [{ path: '(input)', code: 'type', message: 'expected string or null, got number', pointer: '', schemaPath: '/type' }]);
  assert.equal(one({ type: 'array' }, null)[0]!.message, 'expected array, got null');
  assert.equal(one({ type: 'object' }, [])[0]!.message, 'expected object, got array');
  assert.equal(one({ type: 'boolean' }, 'x')[0]!.message, 'expected boolean, got string');
  assert.equal(one({ enum: [1, 'a', null] }, 2)[0]!.message, 'must be one of 1, "a", null');
  assert.deepEqual(one({ const: { a: 1 } }, 2), [{ path: '(input)', code: 'const', message: 'must equal {"a":1}', pointer: '', schemaPath: '/const' }]);
  assert.equal(ok({ const: null }, null), true);
  assert.equal(ok({ const: undefined }, 1), false);
  assert.deepEqual(one({ multipleOf: 3 }, 4), [{ path: '(input)', code: 'multipleOf', message: 'must be a multiple of 3', pointer: '', schemaPath: '/multipleOf' }]);
  assert.equal(one({ minimum: 5 }, 4)[0]!.message, 'must be at least 5');
  assert.equal(one({ maximum: 5 }, 6)[0]!.message, 'must be at most 5');
  assert.equal(one({ exclusiveMinimum: 5 }, 5)[0]!.message, 'must be more than 5');
  assert.equal(one({ exclusiveMaximum: 5 }, 5)[0]!.message, 'must be less than 5');
  assert.equal(one({ minimum: 5 }, 4)[0]!.schemaPath, '/minimum');
  for (const [kw, good, bad] of [['minimum', 5, 4], ['maximum', 5, 6], ['exclusiveMinimum', 5.1, 5], ['exclusiveMaximum', 4.9, 5]] as const) {
    assert.equal(ok({ [kw]: 5 }, good), true, kw);
    assert.equal(ok({ [kw]: 5 }, bad), false, kw);
    assert.equal(ok({ [kw]: 5 }, 'text'), true, `${kw} ignores non-numbers`);
    assert.equal(ok({ [kw]: '5' }, 3), true, `${kw} ignores a non-numeric limit`);
  }
});

test('multipleOf: integers, decimals, tiny steps, bad divisors', () => {
  for (const [x, m, want] of [[10, 5, true], [10, 3, false], [0, 7, true], [0.3, 0.1, true], [0.7, 0.1, true], [4.35, 0.01, true], [4.355, 0.01, false], [1.5, 0.5, true], [1.25, 0.5, false], [0.0075, 0.0025, true], [1e-7, 1e-8, true], [3e-7, 1e-7, true], [1.5e-7, 1e-7, false], [12.5, 2.5, true], [-9, 3, true], [-0.3, 0.1, true], [5, 0, false], [5, -1, false], [7, 0.5, true], [100, 0.1, true], [19.99, 0.01, true]] as const) {
    assert.equal(ok({ multipleOf: m }, x), want, `${x} multipleOf ${m}`);
  }
});

test('problem objects: strings and formats', () => {
  assert.deepEqual(one({ minLength: 3 }, 'ab'), [{ path: '(input)', code: 'minLength', message: 'must have at least 3 characters', pointer: '', schemaPath: '/minLength' }]);
  assert.equal(one({ maxLength: 1 }, 'ab')[0]!.message, 'must have at most 1 characters');
  assert.equal(ok({ minLength: 2 }, '😀😀'), true);
  assert.equal(ok({ maxLength: 2 }, '😀😀'), true);
  assert.equal(ok({ maxLength: 1 }, '😀😀'), false);
  assert.equal(ok({ minLength: 3 }, 5), true);
  assert.equal(ok({ maxLength: 1 }, 55), true);
  assert.deepEqual(one({ pattern: '^a+$' }, 'b'), [{ path: '(input)', code: 'pattern', message: 'does not match the pattern ^a+$', pointer: '', schemaPath: '/pattern' }]);
  assert.equal(ok({ pattern: 'a' }, 'cat'), true);
  assert.equal(ok({ pattern: '^\\p{L}+$' }, 'été'), true);
  assert.equal(ok({ pattern: 'a' }, 5), true);
  assert.deepEqual(one({ format: 'email' }, 'nope'), [{ path: '(input)', code: 'format', message: 'is not a valid email', pointer: '', schemaPath: '/format' }]);
  assert.equal(ok({ format: 'unknown-format' }, 'x'), true);
  assert.equal(ok({ format: 'constructor' }, 'x'), true);
  assert.equal(ok({ format: 'toString' }, 'x'), true);
  assert.equal(ok({ format: 'email' }, 5), true);
  assert.equal(ok({ format: 'email' }, 'nope', { formats: 'annotate' }), true);
  assert.equal(ok({ format: 'email' }, 'nope', { formats: 'assert' }), false);
});

test('format validators accept and reject the right strings', () => {
  const table: Record<string, [string[], string[]]> = {
    'date': [['2024-02-29', '2023-12-31', '2000-02-29', '0001-01-01', '2024-04-30', '2024-01-31'], ['2023-02-29', '1900-02-29', '2024-13-01', '2024-00-10', '2024-01-00', '2024-04-31', '2024-1-01', '2024-01-011', ' 2024-01-01', '24-01-01', '2024-01-32', '2024-06-31', '2024-11-31']],
    'time': [['12:00:00Z', '23:59:59+05:30', '00:00:00.123-08:00', '23:59:60Z', '12:00:00z'], ['24:00:00Z', '12:60:00Z', '12:00:61Z', '12:00:00', '12:00Z', '12:00:00+24:00', '12:00:00+05:60', '1:00:00Z', '12:00:00.Z', '12:00:00+0530']],
    'date-time': [['2024-01-15T12:00:00Z', '2024-01-15t12:00:00z', '2024-02-29T23:59:59+01:00'], ['2024-01-15', '2024-01-15 12:00:00Z', 'T12:00:00Z', '2024-02-30T12:00:00Z', '2024-01-15T25:00:00Z', '2024-01-15T12:00:00']],
    'email': [['a@b.co', 'first.last+tag@sub.example.org', "o'brien@example.com"], ['', 'a', 'a@b', '@b.co', 'a@.co', 'a b@c.co', 'a@b c.co', 'a@@b.co', 'a..b@c.co', 'a@b..co', '<a>@b.co', 'a(b)@c.co', 'a,b@c.co', 'a;b@c.co', 'a:b@c.co', 'a"b@c.co', 'a\\b@c.co', 'a[b@c.co', 'a]b@c.co', `${'a'.repeat(250)}@b.co`]],
    'uuid': [['123e4567-e89b-42d3-a456-426614174000', 'ABCDEF01-2345-6789-ABCD-EF0123456789'], ['123e4567e89b42d3a456426614174000', '123e4567-e89b-42d3-a456-42661417400', '123e4567-e89b-42d3-a456-4266141740000', '123e4567-e89b-42d3-a456-42661417400g', 'x123e4567-e89b-42d3-a456-426614174000', '123e4567-e89b-42d3-a456-426614174000x']],
    'uri': [['https://example.com/a?b=c#d', 'mailto:a@b.co', 'urn:isbn:123', 'a+b.c-d:x'], ['example.com', '//example.com', '/a/b', 'http://a b', 'http://a<b', 'http://a"b', 'http://a\\b', 'http://a^b', 'http://a`b', 'http://a{b', 'http://a|b', 'http://a}b', 'http://a>b', '1http://x', ':x']],
    'uri-reference': [['/a/b', 'a/b?c#d', '#frag', '', 'https://x.example'], ['a b', 'a<b', 'a>b', 'a"b', 'a\\b', 'a^b', 'a`b', 'a{b', 'a|b', 'a}b', 'a\tb']],
    'ipv4': [['0.0.0.0', '192.168.1.1', '255.255.255.255', '1.2.3.4'], ['256.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.04', '1.2.3.', '.1.2.3', 'a.b.c.d', '1.2.3.1000', '1.2.3.-1', '1.2.3.4 ', '']],
    'ipv6': [['::', '::1', '2001:db8::1', '1:2:3:4:5:6:7:8', '::ffff:1.2.3.4', '1:2:3:4:5:6:1.2.3.4', 'ABCD:EF01::1', '1::', '1:2:3:4:5:6:7::', 'fe80::1:2'], ['', ':', ':::', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1::2::3', '12345::1', 'g::1', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:', '::1.2.3', '::1.2.3.256', '1.2.3.4', '1:2:3:4:5:6:7::8', 'fe80::1%eth0', '1:2:3:4:5:6:7:8::', '::1:2:3:4:5:6:7:8']],
    'hostname': [['example.com', 'a', 'a-b.c-d.example', 'EXAMPLE.COM', '1.example', 'x'.repeat(63), `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`], ['', '-a.com', 'a-.com', 'a..com', 'a b.com', 'a_b.com', 'x'.repeat(64), `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}`, '.', '.a.com', 'a.com..', 'é.com']],
    'json-pointer': [['', '/', '/a/b', '/a~0b/c~1d', '/0', '//'], ['a', 'a/b', '/a~', '/a~2', '/~', '~0', '/a~b']],
    'regex': [['^a+$', '[a-z]*', '(?:x)'], ['(', '[a-', '*a', '(?<n', '\\']],
  };
  for (const [fmt, [good, bad]] of Object.entries(table)) {
    for (const s of good) assert.equal(ok({ format: fmt }, s), true, `${fmt} accepts ${JSON.stringify(s.slice(0, 40))}`);
    for (const s of bad) assert.equal(ok({ format: fmt }, s), false, `${fmt} rejects ${JSON.stringify(s.slice(0, 40))}`);
  }
});

test('problem objects: arrays', () => {
  assert.deepEqual(one({ minItems: 2 }, [1]), [{ path: '(input)', code: 'minItems', message: 'must have at least 2 items', pointer: '', schemaPath: '/minItems' }]);
  assert.equal(one({ maxItems: 1 }, [1, 2])[0]!.message, 'must have at most 1 items');
  assert.deepEqual(one({ uniqueItems: true }, [1, 2, 1, 2]), [{ path: '(input)', code: 'uniqueItems', message: 'items must be unique (item 2 repeats an earlier one)', pointer: '', schemaPath: '/uniqueItems' }]);
  assert.equal(ok({ uniqueItems: true }, [{ a: 1, b: 2 }, { b: 2, a: 1 }]), false);
  assert.equal(ok({ uniqueItems: true }, [1, '1', true, null, [1], { a: 1 }]), true);
  assert.equal(ok({ uniqueItems: false }, [1, 1]), true);
  assert.equal(ok({ uniqueItems: 'yes' }, [1, 1]), true);
  assert.equal(ok({ minItems: 2 }, 'a'), true);
  assert.equal(ok({ maxItems: 0 }, {}), true);
  const pi = { prefixItems: [{ type: 'string' }, { type: 'integer' }], items: { type: 'boolean' } };
  assert.deepEqual(one(pi, [1, 'x', 5]), [
    { path: '[0]', code: 'type', message: 'expected string, got integer', pointer: '/0', schemaPath: '/prefixItems/0/type' },
    { path: '[1]', code: 'type', message: 'expected integer, got string', pointer: '/1', schemaPath: '/prefixItems/1/type' },
    { path: '[2]', code: 'type', message: 'expected boolean, got integer', pointer: '/2', schemaPath: '/items/type' },
  ]);
  assert.equal(ok(pi, ['a']), true);
  assert.equal(ok(pi, ['a', 1, true, false]), true);
  assert.equal(ok({ items: false }, []), true);
  assert.equal(ok({ items: false }, [1]), false);
  assert.equal(ok({ prefixItems: [true, false] }, [1]), true);
  assert.equal(ok({ prefixItems: [true, false] }, [1, 2]), false);
  assert.equal(ok({ items: 'junk' }, [1]), true);
  assert.equal(ok({ items: { type: 'string' } }, 'abc'), true);
  assert.deepEqual(one({ contains: { type: 'string' } }, [1]), [{ path: '(input)', code: 'contains', message: 'must contain at least one matching item', pointer: '', schemaPath: '/contains' }]);
  assert.equal(one({ contains: { type: 'string' }, minContains: 2 }, ['a', 1])[0]!.message, 'must contain at least 2 matching items, found 1');
  assert.deepEqual(one({ contains: { type: 'string' }, maxContains: 1 }, ['a', 'b']), [{ path: '(input)', code: 'maxContains', message: 'must contain at most 1 matching items, found 2', pointer: '', schemaPath: '/maxContains' }]);
  assert.equal(ok({ contains: { type: 'string' }, minContains: 0 }, [1]), true);
  assert.equal(ok({ contains: { type: 'string' }, minContains: 0, maxContains: 0 }, ['a']), false);
  assert.equal(ok({ contains: { type: 'string' }, minContains: 2, maxContains: 2 }, ['a', 'b']), true);
  assert.equal(ok({ contains: { type: 'string' }, minContains: 2 }, ['a', 'b', 'c']), true);
  assert.equal(ok({ minContains: 3, maxContains: 0 }, [1]), true);
  assert.equal(ok({ contains: true }, []), false);
  assert.equal(ok({ contains: true }, [0]), true);
  assert.equal(ok({ contains: { type: 'string' } }, 'a'), true);
});

test('problem objects: objects', () => {
  assert.deepEqual(one({ minProperties: 2 }, { a: 1 }), [{ path: '(input)', code: 'minProperties', message: 'must have at least 2 properties', pointer: '', schemaPath: '/minProperties' }]);
  assert.equal(one({ maxProperties: 1 }, { a: 1, b: 2 })[0]!.message, 'must have at most 1 properties');
  assert.deepEqual(one({ required: ['a', 'b/c'] }, {}), [
    { path: 'a', code: 'required', message: 'a is required', pointer: '/a', schemaPath: '/required' },
    { path: 'b/c', code: 'required', message: 'b/c is required', pointer: '/b~1c', schemaPath: '/required' },
  ]);
  assert.equal(ok({ required: ['a'] }, { a: undefined }), true);
  assert.equal(ok({ required: ['toString'] }, {}), false);
  assert.equal(ok({ required: ['a'] }, []), true);
  assert.equal(ok({ required: 'a' }, {}), true);
  assert.deepEqual(one({ dependentRequired: { a: ['b', 'c'] } }, { a: 1, c: 1 }), [{ path: '(input)', code: 'dependentRequired', message: 'b is required when a is present', pointer: '', schemaPath: '/dependentRequired' }]);
  assert.equal(ok({ dependentRequired: { a: ['b'] } }, { c: 1 }), true);
  assert.equal(ok({ dependentRequired: { a: ['b'] } }, { a: 1, b: 2 }), true);
  assert.equal(ok({ dependentRequired: { a: 'b' } }, { a: 1 }), true);
  assert.deepEqual(one({ dependentSchemas: { a: { required: ['b'] } } }, { a: 1 }), [{ path: 'b', code: 'required', message: 'b is required', pointer: '/b', schemaPath: '/dependentSchemas/a/required' }]);
  assert.equal(ok({ dependentSchemas: { a: { required: ['b'] } } }, { c: 1 }), true);
  const s = { properties: { x: { type: 'integer' } }, patternProperties: { '^p_': { type: 'string' } }, additionalProperties: false };
  assert.deepEqual(one(s, { x: 'a', p_1: 2, other: 3 }), [
    { path: 'x', code: 'type', message: 'expected integer, got string', pointer: '/x', schemaPath: '/properties/x/type' },
    { path: 'p_1', code: 'type', message: 'expected string, got integer', pointer: '/p_1', schemaPath: '/patternProperties/^p_/type' },
    { path: 'other', code: 'false', message: 'nothing is allowed here', pointer: '/other', schemaPath: '/additionalProperties' },
  ]);
  assert.equal(ok(s, { x: 1, p_a: 'z' }), true);
  assert.equal(ok({ additionalProperties: { type: 'integer' } }, { a: 1, b: 2 }), true);
  assert.equal(ok({ additionalProperties: { type: 'integer' } }, { a: 1, b: 'x' }), false);
  assert.equal(ok({ properties: { a: true }, additionalProperties: false }, { a: 1 }), true);
  assert.equal(ok({ properties: { a: { type: 'string' } } }, { a: 'x', b: 1 }), true);
  assert.equal(ok({ properties: { toString: { type: 'string' } } }, { }), true);
  assert.equal(ok({ properties: { a: false } }, { }), true);
  assert.equal(ok({ properties: { a: false } }, { a: 1 }), false);
  assert.equal(ok({ properties: 'junk' }, { a: 1 }), true);
  assert.equal(ok({ patternProperties: { 'a': { type: 'integer' }, 'b': { type: 'string' } } }, { ab: 1 }), false);
  assert.equal(ok({ properties: { a: { type: 'integer' } } }, 'a'), true);
  assert.deepEqual(one({ propertyNames: { maxLength: 2 } }, { abc: 1 }), [{ path: '(input)', code: 'propertyNames', message: 'the name "abc" is not allowed: must have at most 2 characters', pointer: '', schemaPath: '/propertyNames' }]);
  assert.equal(ok({ propertyNames: { pattern: '^a' } }, { ab: 1, ac: 2 }), true);
  assert.equal(ok({ propertyNames: false }, {}), true);
  assert.equal(ok({ propertyNames: false }, { a: 1 }), false);
});

test('problem objects: combinators and conditionals', () => {
  assert.deepEqual(one({ anyOf: [{ type: 'string' }, { type: 'null' }] }, 1), [{ path: '(input)', code: 'anyOf', message: 'does not match any of the allowed shapes', pointer: '', schemaPath: '/anyOf' }]);
  assert.deepEqual(one({ oneOf: [{ type: 'string' }, { type: 'null' }] }, 1), [{ path: '(input)', code: 'oneOf', message: 'does not match any of the allowed shapes', pointer: '', schemaPath: '/oneOf' }]);
  assert.equal(one({ oneOf: [{ type: 'integer' }, { minimum: 0 }] }, 1)[0]!.message, 'matches 2 of the allowed shapes but must match exactly one');
  assert.equal(ok({ oneOf: [{ type: 'integer' }, { minimum: 0 }] }, -1), true);
  assert.equal(ok({ oneOf: [{ type: 'integer' }, { minimum: 0 }] }, 1.5), true);
  assert.equal(ok({ oneOf: [true, true, false] }, 1), false);
  assert.deepEqual(one({ not: { type: 'string' } }, 'a'), [{ path: '(input)', code: 'not', message: 'must not match the forbidden shape', pointer: '', schemaPath: '/not' }]);
  assert.equal(ok({ not: { type: 'string' } }, 1), true);
  assert.deepEqual(one({ allOf: [{ type: 'integer' }, { minimum: 5 }] }, 1.5).map((p) => p.schemaPath), ['/allOf/0/type', '/allOf/1/minimum']);
  assert.deepEqual(one({ allOf: [{ type: 'string' }, { minLength: 5 }] }, 'ab').map((p) => p.schemaPath), ['/allOf/1/minLength']);
  assert.equal(ok({ allOf: [] }, 1), true);
  assert.equal(ok({ anyOf: 'x' }, 1), true);
  assert.equal(ok({ anyOf: [false, { type: 'integer' }] }, 1), true);
  assert.deepEqual(one({ if: { type: 'string' }, then: { minLength: 3 }, else: { minimum: 5 } }, 'ab').map((p) => p.schemaPath), ['/then/minLength']);
  assert.deepEqual(one({ if: { type: 'string' }, then: { minLength: 3 }, else: { minimum: 5 } }, 2).map((p) => p.schemaPath), ['/else/minimum']);
  assert.equal(ok({ if: { type: 'string' }, then: { minLength: 3 } }, 5), true);
  assert.equal(ok({ if: { type: 'string' }, else: { minimum: 3 } }, 'x'), true);
  assert.equal(ok({ then: false, else: false }, 5), true);
  assert.equal(ok({ if: false, then: false }, 5), true);
  assert.equal(ok({ if: true, then: false }, 5), false);
  assert.equal(ok({ if: true, else: false }, 5), true);
});

test('boolean schemas, nesting and paths', () => {
  assert.deepEqual(one(false, 1), [{ path: '(input)', code: 'false', message: 'nothing is allowed here', pointer: '', schemaPath: '' }]);
  assert.equal(ok(true, { any: 'thing' }), true);
  assert.deepEqual(one({ properties: { a: { items: { properties: { 'b.c': { type: 'string' } } } } } }, { a: [{ 'b.c': 1 }] }), [{ path: 'a[0].b.c', code: 'type', message: 'expected string, got integer', pointer: '/a/0/b.c', schemaPath: '/properties/a/items/properties/b.c/type' }]);
  assert.equal(one({ properties: { 'a/b': { type: 'string' }, 'c~d': { type: 'string' } } }, { 'a/b': 1, 'c~d': 1 }).map((p) => p.pointer).join(' '), '/a~1b /c~0d');
  assert.equal(one({ properties: { 'a/b': { type: 'string' } } }, { 'a/b': 1 })[0]!.schemaPath, '/properties/a~1b/type');
  assert.equal(one({ properties: { a: { type: 'string' } } }, { a: 1 })[0]!.path, 'a');
  assert.equal(one({ items: { items: { type: 'string' } } }, [[1]])[0]!.path, '[0][0]');
  assert.equal(one({ items: { type: 'string' } }, ['a', 1, 'b', 2]).map((p) => p.path).join(), '[1],[3]');
});

// ---------------------------------------------------------------- example, infer, diff in detail

test('example: numbers respect bounds, steps and exclusivity', () => {
  const n = (s: SchemaValue) => example(s);
  assert.equal(n({ type: 'integer' }), 0);
  assert.equal(n({ type: 'number' }), 0);
  assert.equal(n({ type: 'integer', minimum: 3 }), 3);
  assert.equal(n({ type: 'integer', minimum: -5, maximum: -2 }), -5);
  assert.equal(n({ type: 'integer', maximum: -3 }), -3);
  assert.equal(n({ type: 'integer', maximum: 7 }), 0);
  assert.equal(n({ type: 'integer', exclusiveMinimum: 5 }), 6);
  assert.equal(n({ type: 'number', exclusiveMinimum: 5 }), 5.5);
  assert.equal(n({ type: 'integer', exclusiveMaximum: 0 }), -1);
  assert.equal(n({ type: 'number', exclusiveMaximum: -1 }), -1.5);
  assert.equal(n({ type: 'number', minimum: 1, exclusiveMinimum: 0 }), 1);
  assert.equal(n({ type: 'integer', minimum: 1, multipleOf: 5 }), 5);
  assert.equal(n({ type: 'integer', minimum: 6, maximum: 14, multipleOf: 5 }), 10);
  assert.equal(n({ type: 'integer', minimum: -12, maximum: -1, multipleOf: 5 }), -10);
  assert.equal(n({ type: 'number', multipleOf: 0.25, minimum: 0.3 }), 0.5);
  assert.equal(n({ type: 'number', minimum: 0.1 }), 0.1);
  assert.equal(n({ type: ['null', 'integer'], minimum: 4 }), 4);
  assert.equal(n({ type: ['integer', 'null'] }), 0);
  assert.equal(n({ type: ['null'] }), null);
  assert.equal(n({ minimum: 2 }), 2);
  assert.equal(n({ maximum: 2 }), 0);
  assert.equal(n({ type: 'boolean' }), true);
  assert.equal(n({ type: 'null' }), null);
  assert.equal(n(true), null);
  assert.equal(n({}), null);
});

test('example: strings, formats, defaults, consts and examples', () => {
  assert.equal(example({ type: 'string' }), 'a');
  assert.equal(example({ type: 'string', minLength: 4 }), 'aaaa');
  assert.equal(example({ type: 'string', maxLength: 0 }), '');
  assert.equal(example({ type: 'string', minLength: 3, maxLength: 5 }), 'aaa');
  assert.equal(example({ minLength: 2 }), 'aa');
  assert.equal(example({ format: 'date' }), '2024-01-15');
  for (const f of ['date', 'time', 'date-time', 'email', 'uuid', 'uri', 'uri-reference', 'ipv4', 'ipv6', 'hostname', 'json-pointer', 'regex', 'duration']) assert.equal(ok({ format: f }, example({ type: 'string', format: f })), true, f);
  assert.equal(example({ type: 'string', format: 'unknown' }), 'a');
  assert.equal(example({ type: 'string', format: 'toString' }), 'a');
  assert.equal(example({ const: 'k', type: 'string' }), 'k');
  assert.equal(example({ type: 'string', format: 'constructor' }), 'a');
  assert.equal(example({ type: 'string', format: '__proto__' }), 'a');
  assert.equal(example({ default: 'd', type: 'string', minLength: 1 }), 'd');
  assert.equal(example({ examples: ['e1', 'e2'], type: 'string' }), 'e1');
  assert.equal(example({ enum: ['x', 'y'] }), 'x');
  assert.equal(example({ examples: [], type: 'string' }), 'a');
  assert.equal(example({ type: 'string', pattern: '^x$', default: 'x' }), 'x');
  assert.throws(() => example({ type: 'string', pattern: '^x$' }), /pattern/);
  assert.equal(example({ type: 'string', pattern: 'a', format: 'email' }), 'user@example.com');
  assert.throws(() => example({ type: 'weird' }), /cannot generate a weird/);
  assert.throws(() => example(false), /false schema/);
});

test('example: arrays and objects', () => {
  assert.deepEqual(example({ type: 'array' }), []);
  assert.deepEqual(example({ type: 'array', minItems: 2 }), [null, null]);
  assert.deepEqual(example({ type: 'array', minItems: 2, items: true }), [null, null]);
  assert.deepEqual(example({ type: 'array', minItems: 3, items: { type: 'integer' } }), [0, 0, 0]);
  assert.deepEqual(example({ type: 'array', minItems: 3, items: { type: 'integer' }, uniqueItems: true }), [0, 1, 2]);
  assert.deepEqual(example({ type: 'array', minItems: 3, items: { type: 'string' }, uniqueItems: true }), ['a0', 'a1', 'a2']);
  assert.deepEqual(example({ type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], minItems: 1 }), ['a']);
  assert.deepEqual(example({ type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], minItems: 3, items: { type: 'boolean' } }), ['a', 0, true]);
  assert.deepEqual(example({ prefixItems: [{ type: 'string' }, { type: 'integer' }], minItems: 2 }), ['a', 0]);
  assert.deepEqual(example({ items: { type: 'integer' }, minItems: 1 }), [0]);
  assert.deepEqual(example({ type: 'array', contains: { const: 7 } }), [7]);
  assert.deepEqual(example({ type: 'array', contains: { const: 7 }, minContains: 2 }), [7, 7]);
  assert.deepEqual(example({ type: 'array', contains: { const: 7 }, minContains: 0 }), []);
  assert.deepEqual(example({ type: 'object' }), {});
  assert.deepEqual(example({ type: 'object', required: ['a', 'b'], properties: { a: { type: 'integer' } } }), { a: 0, b: null });
  assert.deepEqual(example({ required: ['a'], properties: { a: { type: 'string' } } }), { a: 'a' });
  assert.deepEqual(example({ properties: { a: { type: 'string' } } }), {});
  assert.deepEqual(example({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } } }, { rng: () => 0.1 }), { a: 'a', b: 0 });
  assert.deepEqual(example({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } } }, { rng: () => 0.9 }), {});
  assert.deepEqual(example({ type: 'object', minProperties: 2 }), { extra0: null, extra1: null });
  assert.deepEqual(example({ type: 'object', minProperties: 1, additionalProperties: { type: 'integer' } }), { extra0: 0 });
  assert.deepEqual(example({ type: 'object', minProperties: 2, required: ['a'] }), { a: null, extra0: null });
  const proto = example({ type: 'object', required: ['__proto__'] }) as object;
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.deepEqual(Object.keys(proto), ['__proto__']);
});

test('example: allOf, oneOf, anyOf and $ref combine', () => {
  assert.deepEqual(example({ allOf: [{ type: 'object', required: ['a'], properties: { a: { const: 1 } } }, { type: 'object', required: ['b'], properties: { b: { const: 2 } } }], required: ['c'], properties: { c: { const: 3 } } }), { a: 1, b: 2, c: 3 });
  assert.equal(example({ allOf: [{ type: 'string', minLength: 2 }] }), 'aa');
  assert.equal(example({ allOf: [{ type: 'integer', minimum: 3 }, { type: 'integer', maximum: 9 }] }), 3);
  assert.equal(example({ oneOf: [{ const: 1 }, { const: 2 }] }), 1);
  assert.equal(example({ oneOf: [{ const: 1 }, { const: 2 }] }, { rng: () => 0.9 }), 2);
  assert.equal(example({ anyOf: [{ type: 'integer', minimum: 5 }, { type: 'string' }] }), 5);
  assert.equal(example({ anyOf: [{ type: 'string', pattern: 'x' }, { type: 'integer' }] }), 0);
  assert.equal(example({ type: 'integer', anyOf: [{ minimum: 3 }, { minimum: 9 }] }), 3);
  assert.deepEqual(example({ type: 'object', required: ['a'], properties: { a: { const: 1 } }, oneOf: [{ required: ['b'], properties: { b: { const: 2 } } }] }), { a: 1, b: 2 });
  // below the root the first buildable alternative stands (or the rng's pick), not the last one
  assert.deepEqual(example({ properties: { k: { oneOf: [{ const: 1 }, { const: 2 }] } }, required: ['k'] }), { k: 1 });
  assert.deepEqual(example({ properties: { k: { anyOf: [{ const: 1 }, { const: 2 }] } }, required: ['k'] }, { rng: () => 0.9 }), { k: 2 });
  assert.deepEqual(example({ properties: { k: { type: 'object', required: ['a'], properties: { a: { const: 1 } }, anyOf: [{ required: ['b'], properties: { b: { const: 2 } } }] } }, required: ['k'] }), { k: { a: 1, b: 2 } });
  assert.deepEqual(example({ $defs: { p: { type: 'object', required: ['x'], properties: { x: { const: 1 } } } }, $ref: '#/$defs/p', required: ['y'], properties: { y: { const: 2 } } }), { x: 1, y: 2 });
  assert.deepEqual(example({ $defs: { p: { type: 'object', required: ['x'], properties: { x: { const: 1 } } } }, $ref: '#/$defs/p', description: 'd', title: 't', $comment: 'c' }), { x: 1 });
  assert.equal((example({ $defs: { s: { type: 'string', minLength: 2 } }, properties: { k: { $ref: '#/$defs/s' } }, required: ['k'] }) as object).constructor, Object);
  assert.throws(() => example({ $defs: { n: { type: 'object', required: ['n'], properties: { n: { $ref: '#/$defs/n' } } } }, $ref: '#/$defs/n' }), /recurses too deeply/);
  assert.throws(() => example({ $defs: { n: { type: 'object', required: ['n'], properties: { n: { $ref: '#/$defs/n' } } } }, $ref: '#/$defs/n' }, { maxDepth: 30 }), /recurses too deeply/);
  assert.deepEqual(example({ $defs: { n: { type: 'object', properties: { n: { $ref: '#/$defs/n' } } } }, $ref: '#/$defs/n' }), {});
  assert.throws(() => example({ type: 'integer', not: { type: 'integer' } }), /could not generate a valid example: \(input\)/);
  assert.throws(() => example({ type: 'integer', minimum: 5, maximum: 1 }), /could not generate a valid example/);
});

test('infer: types, formats, arrays, nested objects, options', () => {
  assert.equal(infer([]), true);
  assert.deepEqual(infer([1, 2]), { type: 'integer' });
  assert.deepEqual(infer([1, 2.5]), { type: 'number' });
  assert.deepEqual(infer([null, 'x']), { type: ['null', 'string'] });
  assert.deepEqual(infer([true]), { type: 'boolean' });
  assert.deepEqual(infer(['2024-01-15']), { type: 'string', format: 'date' });
  assert.deepEqual(infer(['2024-01-15T10:00:00Z']), { type: 'string', format: 'date-time' });
  assert.deepEqual(infer(['a@b.co', 'c@d.co']), { type: 'string', format: 'email' });
  assert.deepEqual(infer(['123e4567-e89b-42d3-a456-426614174000']), { type: 'string', format: 'uuid' });
  assert.deepEqual(infer(['1.2.3.4']), { type: 'string', format: 'ipv4' });
  assert.deepEqual(infer(['2024-01-15', 'nope']), { type: 'string' });
  assert.deepEqual(infer(['2024-01-15', 1]), { type: ['integer', 'string'] });
  assert.deepEqual(infer(['2024-01-15'], { formats: false }), { type: 'string' });
  assert.deepEqual(infer([[1, 2], [3]]), { type: 'array', items: { type: 'integer' } });
  assert.deepEqual(infer([[], []]), { type: 'array' });
  assert.deepEqual(infer([[1], 'x']), { type: ['array', 'string'], items: { type: 'integer' } });
  assert.deepEqual(infer([{ a: 1, b: 'x' }, { a: 2 }]), { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'string' } }, required: ['a'] });
  assert.deepEqual(infer([{ a: 1 }], { required: false }), { type: 'object', properties: { a: { type: 'integer' } } });
  assert.deepEqual(infer([{ a: 1 }], { closed: true }), { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'], additionalProperties: false });
  assert.deepEqual(infer([{ a: 1 }], { closed: false }), { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'] });
  assert.deepEqual(infer([{}]), { type: 'object', properties: {} });
  assert.deepEqual(infer([{ z: 1, a: 2 }]), { type: 'object', properties: { a: { type: 'integer' }, z: { type: 'integer' } }, required: ['a', 'z'] });
  assert.deepEqual(infer([{ a: { b: [{ c: 1 }] } }]), { type: 'object', properties: { a: { type: 'object', properties: { b: { type: 'array', items: { type: 'object', properties: { c: { type: 'integer' } }, required: ['c'] } } }, required: ['b'] } }, required: ['a'] });
  const evil = infer([JSON.parse('{"__proto__": {"polluted": 1}, "ok": 1}')]) as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(evil.properties), ['ok']);
  let deep: unknown = 1;
  for (let i = 0; i < 40; i++) deep = [deep];
  assert.throws(() => infer([deep]), SchemaLimitError);
  let ok32: unknown = 1;
  for (let i = 0; i < 31; i++) ok32 = [ok32];
  assert.doesNotThrow(() => infer([ok32]));
});

test('diff: every keyword family reports its pointer, code and wording', () => {
  const d = (a: SchemaValue, b: SchemaValue, o = {}) => diff(a, b, o).map((c) => `${c.kind}|${c.at}|${c.code}|${c.message}`);
  assert.deepEqual(d(true, { type: 'string' }), ['breaking||restricted|anything was allowed; now it is restricted']);
  assert.deepEqual(d({ type: 'string' }, true), ['compatible||relaxed|it is now unrestricted']);
  assert.deepEqual(d(false, { type: 'string' }), ['compatible||relaxed|nothing was allowed; now something is']);
  assert.deepEqual(d({ type: 'string' }, false), ['breaking||restricted|nothing is allowed now']);
  assert.deepEqual(d(true, false), ['breaking||restricted|anything was allowed; now it is restricted']);
  assert.deepEqual(d(false, true), ['compatible||relaxed|it is now unrestricted']);
  assert.deepEqual(d({ type: 'string' }, { type: 'string' }), []);
  assert.deepEqual(d({}, { $ref: '#/a' }), ['breaking|/$ref|ref|the reference changed from undefined to #/a']);
  assert.deepEqual(d({}, { type: 'string' }), ['breaking|/type|type|the type is now restricted to string']);
  assert.deepEqual(d({ type: ['string', 'null'] }, {}), ['compatible|/type|type|the type is no longer restricted']);
  assert.deepEqual(d({ type: ['string', 'integer'] }, { type: ['number', 'null'] }), ['breaking|/type|type|no longer allows string', 'compatible|/type|type|now also allows number, null']);
  assert.deepEqual(d({}, { enum: [1] }), ['breaking|/enum|enum|values are now limited to a fixed list']);
  assert.deepEqual(d({ enum: [1] }, {}), ['compatible|/enum|enum|values are no longer limited to a fixed list']);
  assert.deepEqual(d({ enum: [1, { a: 1 }] }, { enum: [{ a: 1 }, 2] }), ['breaking|/enum|enum|removed 1', 'compatible|/enum|enum|added 2']);
  assert.deepEqual(d({ enum: [1] }, { enum: [1] }), []);
  assert.deepEqual(d({}, { const: 1 }), ['breaking|/const|const|the value is now fixed']);
  assert.deepEqual(d({ const: 1 }, {}), ['compatible|/const|const|the value is no longer fixed']);
  assert.deepEqual(d({ const: 1 }, { const: 2 }), ['breaking|/const|const|the fixed value changed']);
  assert.deepEqual(d({ const: null }, { const: null }), []);
  assert.deepEqual(d({}, { minimum: 1 }), ['breaking|/minimum|minimum|minimum 1 was added']);
  assert.deepEqual(d({ minimum: 1 }, {}), ['compatible|/minimum|minimum|minimum was removed']);
  assert.deepEqual(d({ minimum: 1 }, { minimum: 2 }), ['breaking|/minimum|minimum|minimum changed from 1 to 2']);
  assert.deepEqual(d({ minimum: 2 }, { minimum: 1 }), ['compatible|/minimum|minimum|minimum changed from 2 to 1']);
  assert.deepEqual(d({ maximum: 2 }, { maximum: 3 }), ['compatible|/maximum|maximum|maximum changed from 2 to 3']);
  assert.deepEqual(d({ maximum: 3 }, { maximum: 2 }), ['breaking|/maximum|maximum|maximum changed from 3 to 2']);
  for (const kw of ['exclusiveMinimum', 'minLength', 'minItems', 'minProperties', 'minContains']) { assert.equal(diff({ [kw]: 1 }, { [kw]: 2 })[0]!.kind, 'breaking', kw); assert.equal(diff({ [kw]: 2 }, { [kw]: 1 })[0]!.kind, 'compatible', kw); assert.equal(diff({ [kw]: 2 }, { [kw]: 2 }).length, 0, kw); }
  for (const kw of ['exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties', 'maxContains']) { assert.equal(diff({ [kw]: 1 }, { [kw]: 2 })[0]!.kind, 'compatible', kw); assert.equal(diff({ [kw]: 2 }, { [kw]: 1 })[0]!.kind, 'breaking', kw); assert.equal(diff({ [kw]: 2 }, { [kw]: 2 }).length, 0, kw); assert.equal(diff({}, { [kw]: 2 })[0]!.at, `/${kw}`); }
  assert.deepEqual(d({ multipleOf: 2 }, {}), ['compatible|/multipleOf|multipleOf|multipleOf was removed']);
  assert.deepEqual(d({}, { multipleOf: 2 }), ['breaking|/multipleOf|multipleOf|multipleOf is now 2']);
  assert.deepEqual(d({}, { pattern: '^a' }), ['breaking|/pattern|pattern|a pattern was added']);
  assert.deepEqual(d({ pattern: '^a' }, {}), ['compatible|/pattern|pattern|the pattern was removed']);
  assert.deepEqual(d({ pattern: '^a' }, { pattern: '^b' }), ['breaking|/pattern|pattern|the pattern changed']);
  assert.deepEqual(d({}, { format: 'date' }), ['breaking|/format|format|format date was added']);
  assert.deepEqual(d({ format: 'date' }, {}), ['compatible|/format|format|the format was removed']);
  assert.deepEqual(d({ format: 'date' }, { format: 'email' }), ['breaking|/format|format|the format changed from date to email']);
  assert.deepEqual(d({}, { uniqueItems: true }), ['breaking|/uniqueItems|uniqueItems|items must now be unique']);
  assert.deepEqual(d({ uniqueItems: true }, {}), ['compatible|/uniqueItems|uniqueItems|items need no longer be unique']);
  assert.deepEqual(d({ required: ['a'] }, { required: ['b'] }), ['breaking|/required|required|b is now required', 'compatible|/required|required|a is no longer required']);
  assert.deepEqual(d({ properties: { a: {} } }, { properties: {} }), ['compatible|/properties/a|property-removed|a is no longer described']);
  assert.deepEqual(d({ properties: { a: {} } }, { properties: {}, additionalProperties: false }), ['breaking|/properties/a|property-removed|a is no longer accepted', 'breaking|/additionalProperties|additionalProperties|extra properties are now rejected']);
  assert.deepEqual(d({ properties: {}, additionalProperties: false }, { properties: { a: { type: 'string' } }, additionalProperties: false }), ['compatible|/properties/a|property-added|a is now accepted']);
  assert.deepEqual(d({}, { properties: { a: true } }), ['compatible|/properties/a|property-added|a was added']);
  assert.deepEqual(d({}, { properties: { a: { type: 'string' } } }), ['breaking|/properties/a|property-added|a was added with its own rules']);
  assert.deepEqual(d({ additionalProperties: false }, {}), ['compatible|/additionalProperties|additionalProperties|extra properties are now allowed']);
  assert.deepEqual(d({ properties: { 'a/b': { minimum: 1 } } }, { properties: { 'a/b': { minimum: 2 } } }).map((x) => x.split('|')[1]), ['/properties/a~1b/minimum']);
  assert.deepEqual(d({ items: { type: 'string' } }, { items: { type: 'integer' } }).map((x) => x.split('|')[1]), ['/items/type', '/items/type']);
  assert.deepEqual(d({}, { items: { type: 'string' } }), ['breaking|/items|items|items now have rules']);
  assert.deepEqual(d({ items: { type: 'string' } }, {}), ['compatible|/items|items|items no longer have rules']);
  assert.deepEqual(d({ allOf: [{}] }, {}), ['compatible|/allOf|allOf|allOf was removed']);
  assert.deepEqual(d({}, { not: {} }), ['breaking|/not|not|not was added']);
  assert.deepEqual(d({ if: {} }, { if: { type: 'string' } }), ['breaking|/if|if|if changed']);
  assert.deepEqual(d({ anyOf: [{ type: 'string' }] }, { anyOf: [{ type: 'string' }, { type: 'null' }] }), ['compatible|/anyOf|anyOf|alternatives were added']);
  assert.deepEqual(d({ anyOf: [{ type: 'string' }, { type: 'null' }] }, { anyOf: [{ type: 'string' }] }), ['breaking|/anyOf|anyOf|alternatives were removed']);
  assert.deepEqual(d({ anyOf: [{ type: 'string' }] }, { anyOf: [{ type: 'null' }] }), ['breaking|/anyOf|anyOf|the alternatives changed']);
  assert.deepEqual(d({ oneOf: [{ type: 'string' }] }, { oneOf: [{ type: 'string' }, { type: 'null' }] }), ['breaking|/oneOf|oneOf|oneOf changed']);
  for (const kw of ['$defs', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames', 'patternProperties', 'dependentRequired', 'dependentSchemas', 'contains']) {
    assert.deepEqual(d({ [kw]: { a: true } } as SchemaValue, { [kw]: { a: false } } as SchemaValue), [`breaking|/${kw}|${kw}|${kw} changed`], kw);
    assert.deepEqual(d({ [kw]: { a: true } } as SchemaValue, { [kw]: { a: true } } as SchemaValue), [], kw);
  }
  assert.deepEqual(d({ required: ['a'] }, { required: ['b'] }, { direction: 'output' }), ['compatible|/required|required|b is now required', 'breaking|/required|required|a is no longer required']);
  assert.deepEqual(d({ minimum: 1 }, { minimum: 2 }, { direction: 'output' }), ['compatible|/minimum|minimum|minimum changed from 1 to 2']);
  assert.deepEqual(d({ pattern: 'a' }, { pattern: 'b' }, { direction: 'output' }), ['breaking|/pattern|pattern|the pattern changed']);
  assert.deepEqual(d({ type: 'string' }, { type: 'string' }, { direction: 'input' }), []);
  // deep nesting stops quietly at 50 levels
  let a: SchemaValue = { minimum: 1 }, b: SchemaValue = { minimum: 2 };
  for (let i = 0; i < 52; i++) { a = { items: a }; b = { items: b }; }
  assert.deepEqual(diff(a, b), []);
  let a2: SchemaValue = { minimum: 1 }, b2: SchemaValue = { minimum: 2 };
  for (let i = 0; i < 49; i++) { a2 = { items: a2 }; b2 = { items: b2 }; }
  assert.equal(diff(a2, b2).length, 1);
  assert.equal(isCompatible({ minimum: 2 }, { minimum: 1 }), true);
  assert.equal(isCompatible({ minimum: 1 }, { minimum: 2 }), false);
});

// ---------------------------------------------------------------- annotations, references, limits

test('unevaluatedProperties and unevaluatedItems: every source of evaluation, and the ones that do not count', () => {
  const up = (s: object, i: unknown) => ok({ ...s, unevaluatedProperties: false }, i);
  assert.equal(up({ properties: { a: true } }, { a: 1 }), true);
  assert.equal(up({ properties: { a: true } }, { a: 1, b: 1 }), false);
  assert.equal(up({ patternProperties: { '^x': true } }, { xa: 1 }), true);
  assert.equal(up({ patternProperties: { '^x': true } }, { ya: 1 }), false);
  assert.equal(up({ additionalProperties: true }, { zz: 1 }), true);
  assert.equal(up({ allOf: [{ properties: { a: true } }, { properties: { b: true } }] }, { a: 1, b: 1 }), true);
  assert.equal(up({ anyOf: [{ properties: { a: true } }, { properties: { b: true } }] }, { a: 1, b: 1 }), true);
  assert.equal(up({ anyOf: [{ properties: { a: true } }, { properties: { b: true } }] }, { c: 1 }), false);
  assert.equal(up({ oneOf: [{ properties: { a: true }, required: ['a'] }, { properties: { b: true }, required: ['b'] }] }, { a: 1 }), true);
  assert.equal(up({ oneOf: [{ properties: { a: true }, required: ['a'] }, { properties: { b: true }, required: ['b'] }] }, { a: 1, b: 1 }), false);
  assert.equal(up({ if: { properties: { a: { const: 1 } }, required: ['a'] }, then: { properties: { b: true } }, else: { properties: { c: true } } }, { a: 1, b: 1 }), true);
  assert.equal(up({ if: { properties: { a: { const: 1 } }, required: ['a'] }, then: { properties: { b: true } }, else: { properties: { c: true } } }, { a: 1, c: 1 }), false);
  assert.equal(up({ if: { properties: { a: { const: 1 } }, required: ['a'] }, then: { properties: { b: true } }, else: { properties: { c: true } } }, { a: 2, c: 1 }), false);
  assert.equal(up({ if: { required: ['q'] }, else: { properties: { c: true } } }, { c: 1 }), true);
  assert.equal(up({ dependentSchemas: { a: { properties: { b: true } } } }, { a: 1, b: 1 }), false);
  assert.equal(up({ properties: { a: true }, dependentSchemas: { a: { properties: { b: true } } } }, { a: 1, b: 1 }), true);
  assert.equal(up({ not: { properties: { a: true }, required: ['a'] } }, { b: 1 }), false);
  assert.equal(up({ allOf: [{ properties: { a: { type: 'string' } } }] }, { a: 1 }), false);
  assert.deepEqual(one({ properties: { a: true }, unevaluatedProperties: false }, { a: 1, extra: 2 }), [{ path: 'extra', code: 'false', message: 'nothing is allowed here', pointer: '/extra', schemaPath: '/unevaluatedProperties' }]);
  assert.equal(ok({ unevaluatedProperties: { type: 'integer' } }, { a: 1, b: 2 }), true);
  assert.equal(ok({ unevaluatedProperties: { type: 'integer' } }, { a: 1, b: 'x' }), false);
  assert.equal(ok({ unevaluatedProperties: false }, []), true);
  // nested: the inner schema's unevaluated check does not leak out as evaluation of the outer
  assert.equal(ok({ allOf: [{ properties: { a: true }, unevaluatedProperties: false }] }, { a: 1, b: 2 }), false);

  const ui = (s: object, i: unknown) => ok({ ...s, unevaluatedItems: false }, i);
  assert.equal(ui({ items: true }, [1, 2, 3]), true);
  assert.equal(ui({ prefixItems: [true, true] }, [1, 2]), true);
  assert.equal(ui({ prefixItems: [true, true] }, [1, 2, 3]), false);
  assert.equal(ui({ allOf: [{ prefixItems: [true] }] }, [1]), true);
  assert.equal(ui({ allOf: [{ prefixItems: [true] }] }, [1, 2]), false);
  assert.equal(ui({ anyOf: [{ prefixItems: [true] }, { prefixItems: [true, true] }] }, [1, 2]), true);
  assert.equal(ui({ if: { prefixItems: [{ const: 1 }] }, then: { prefixItems: [true, true] } }, [1, 2]), true);
  assert.equal(ui({ contains: { type: 'string' } }, ['a', 'b']), true);
  assert.equal(ui({ contains: { type: 'string' } }, ['a', 1]), false);
  assert.equal(ui({ contains: { type: 'string' }, minContains: 0 }, [1]), false);
  assert.deepEqual(one({ prefixItems: [true], unevaluatedItems: false }, [1, 2]), [{ path: '[1]', code: 'false', message: 'nothing is allowed here', pointer: '/1', schemaPath: '/unevaluatedItems' }]);
  assert.equal(ok({ unevaluatedItems: { type: 'integer' } }, [1, 2]), true);
  assert.equal(ok({ unevaluatedItems: { type: 'integer' } }, [1, 'x']), false);
  assert.equal(ok({ unevaluatedItems: false }, {}), true);
  assert.equal(ok({ prefixItems: [{ type: 'string' }], unevaluatedItems: false }, [1]), false);
});

test('$ref: siblings still apply, $dynamicRef acts as a plain reference, targets may be booleans, pointers through arrays', () => {
  assert.equal(ok({ $ref: '#/$defs/s', maxLength: 2, $defs: { s: { type: 'string' } } }, 'abc'), false);
  assert.equal(ok({ $ref: '#/$defs/s', maxLength: 2, $defs: { s: { type: 'string' } } }, 'ab'), true);
  assert.equal(ok({ $ref: '#/$defs/s', maxLength: 2, $defs: { s: { type: 'string' } } }, 1), false);
  assert.equal(ok({ $dynamicRef: '#/$defs/s', $defs: { s: { type: 'string' } } }, 1), false);
  assert.equal(ok({ $dynamicRef: '#node', $defs: { n: { $dynamicAnchor: 'node', $anchor: 'node', type: 'string' } } }, 'x'), true);
  assert.deepEqual(one({ $ref: '#/$defs/s', $defs: { s: { type: 'string' } } }, 1), [{ path: '(input)', code: 'type', message: 'expected string, got integer', pointer: '', schemaPath: '/$ref/type' }]);
  assert.equal(ok({ $ref: '#/$defs/no', $defs: { no: false } }, 1), false);
  assert.equal(ok({ $ref: '#/$defs/yes', $defs: { yes: true } }, 1), true);
  assert.equal(ok({ properties: { a: { $ref: '#/anyOf/1' } }, anyOf: [true, { minLength: 3 }] }, { a: 'ab' }), false);
  assert.equal(ok({ properties: { a: { $ref: '#/anyOf/1' } }, anyOf: [true, { minLength: 3 }] }, { a: 'abc' }), true);
  assert.throws(() => compile({ $ref: '#/allOf/5', allOf: [{}] }), /does not point at a schema/);
  assert.throws(() => compile({ $ref: '#/allOf/x', allOf: [{}] }), /does not point at anything/);
  assert.throws(() => compile({ $ref: '#/$defs/n', $defs: { n: 5 } }), /does not point at a schema/);
  assert.throws(() => compile({ $ref: '#/$defs/n', $defs: { n: null } }), /does not point at a schema/);
  assert.throws(() => compile({ $ref: '#/$defs/n', $defs: { n: [] } }), /does not point at a schema/);
  assert.throws(() => compile({ $ref: '#/toString' }), /does not point at anything/);
  assert.throws(() => compile({ $ref: '#/$defs/missing/deeper', $defs: {} }), /does not point at anything/);
  assert.throws(() => compile({ $ref: '#nope' }), /names an anchor that does not exist/);
  assert.throws(() => compile({ $ref: 'https://other.example/x' }), /points at https:\/\/other.example\/x, which was not provided/);
  assert.throws(() => compile({ $ref: 'http://[bad' }), SchemaError);
  assert.equal(ok({ type: 'object', properties: { n: { $ref: '#' } } }, { n: { n: {} } }), true);
  assert.equal(ok({ type: 'object', properties: { n: { $ref: '#' } } }, { n: { n: 1 } }), false);
});

test('$id and $anchor: scoping, resolution against bases, and the errors', () => {
  const root = { $id: 'https://example.com/schemas/root.json', properties: { a: { $ref: 'item.json' }, b: { $ref: '/other/thing.json' }, c: { $ref: 'item.json#/properties/v' }, d: { $ref: 'item.json#frag' } } };
  const item = { $id: 'https://example.com/schemas/item.json', type: 'object', properties: { v: { type: 'integer' } }, $defs: { f: { $anchor: 'frag', type: 'string' } } };
  const thing = { $id: 'https://example.com/other/thing.json', type: 'boolean' };
  const v = compile(root, { schemas: [item, thing] });
  assert.equal(v.validate({ a: { v: 1 } }).valid, true);
  assert.equal(v.validate({ a: { v: 'x' } }).valid, false);
  assert.equal(v.validate({ b: true }).valid, true);
  assert.equal(v.validate({ b: 1 }).valid, false);
  assert.equal(v.validate({ c: 1 }).valid, true);
  assert.equal(v.validate({ c: 'x' }).valid, false);
  assert.equal(v.validate({ d: 'x' }).valid, true);
  assert.equal(v.validate({ d: 1 }).valid, false);
  // a subschema with its own $id is a separate base
  const nested = { $id: 'https://example.com/a/root', $defs: { inner: { $id: 'inner', $defs: { z: { $anchor: 'z', type: 'integer' } }, properties: { k: { $ref: '#z' } } } }, properties: { m: { $ref: 'inner' } } };
  assert.equal(ok(nested, { m: { k: 'x' } }), false);
  assert.equal(ok(nested, { m: { k: 1 } }), true);
  assert.throws(() => compile({ $id: 'https://e.example/x#frag', type: 'string' }), /must not have a fragment/);
  assert.throws(() => compile({ $defs: { a: { $id: 'https://e.example/x#frag' } } }), /must not have a fragment/);
  assert.doesNotThrow(() => compile({ $id: 'https://e.example/x#', type: 'string' }));
  assert.throws(() => compile({ $anchor: '1bad' }), /is not valid/);
  assert.throws(() => compile({ $anchor: 'bad name' }), /is not valid/);
  assert.throws(() => compile({ $anchor: 'bad$' }), /is not valid/);
  assert.doesNotThrow(() => compile({ $anchor: '_ok.name-1' }));
  assert.throws(() => compile({ $defs: { a: { $anchor: 'z' }, b: { $anchor: 'z' } } }), /defined twice/);
  assert.doesNotThrow(() => compile({ $id: 'https://e.example/a', $defs: { a: { $anchor: 'z' }, b: { $id: 'https://e.example/b', $anchor: 'z' } } }));
  assert.throws(() => compile({ $id: 'https://e.example/a' }, { schemas: [{ $id: 'https://e.example/a', type: 'string' }] }), /two different schemas have the id/);
  const same = { $id: 'https://e.example/same', type: 'string' };
  assert.doesNotThrow(() => compile(same, { schemas: [same] }));
  assert.doesNotThrow(() => compile({ $ref: 'https://e.example/same' }, { schemas: [same, same] }));
  assert.throws(() => compile({ $defs: { a: { $id: 'urn:x:a' }, b: { $id: 'urn:x:a' } } }), /two different schemas have the id urn:x:a/);
  assert.throws(() => compile({ $id: 'not a url', type: 'string' }), /cannot resolve/);
  // schemas given without ids sit at their own bases and cannot be reached by accident
  let deep: SchemaValue = { type: 'string' };
  for (let i = 0; i < 199; i++) deep = { not: deep };
  assert.doesNotThrow(() => compile(deep));
  let deeper: SchemaValue = { type: 'string' };
  for (let i = 0; i < 202; i++) deeper = { not: deeper };
  assert.throws(() => compile(deeper), /nested too deeply/);
});

test('limits: maxDepth boundary, maxProblems boundary, pattern length and input boundaries', () => {
  const nest = (n: number): unknown => { let x: unknown = 1; for (let i = 0; i < n; i++) x = [x]; return x; };
  const s = { $defs: { n: { anyOf: [{ type: 'integer' }, { type: 'array', items: { $ref: '#/$defs/n' } }] } }, $ref: '#/$defs/n' };
  assert.equal(ok(s, nest(5)), true);
  assert.throws(() => validate(s, nest(100)), (e: Error) => e instanceof SchemaLimitError && /deeper than 64 levels/.test(e.message));
  assert.equal(ok({ items: { items: { items: { type: 'integer' } } } }, nest(3), { maxDepth: 4 }), true);
  assert.throws(() => validate({ items: { items: { items: { type: 'integer' } } } }, nest(3), { maxDepth: 3 }), SchemaLimitError);
  assert.throws(() => validate({ items: { items: { items: { type: 'integer' } } } }, nest(3), { maxDepth: 2 }), (e: Error) => /deeper than 2 levels/.test(e.message));
  assert.equal(ok({ properties: { a: true } }, { a: nest(1000) }), true);
  assert.equal(validate({ items: { type: 'string' } }, [1, 1, 1], { maxProblems: 3 }).problems.length, 3);
  assert.equal(validate({ items: { type: 'string' } }, [1, 1, 1], { maxProblems: 2 }).problems.length, 2);
  assert.equal(validate({ items: { type: 'string' } }, [1, 1, 1, 1], { maxProblems: 3 }).problems.length, 3);
  assert.equal(validate({ items: { type: 'string' } }, Array(150).fill(1)).problems.length, 100);
  assert.equal(validate({ items: { type: 'string' } }, Array(100).fill(1)).problems.length, 100);
  assert.equal(validate({ items: { type: 'string' } }, Array(99).fill(1)).problems.length, 99);
  assert.doesNotThrow(() => compile({ pattern: 'a'.repeat(1000) }));
  assert.throws(() => compile({ pattern: 'a'.repeat(1001) }), /at most 1000 characters/);
  assert.throws(() => compile({ patternProperties: { ['a'.repeat(1001)]: true } }), /at most 1000 characters/);
  assert.throws(() => compile({ properties: { x: { pattern: '(' } } }), /"\(" is not a valid pattern/);
  assert.throws(() => compile({ patternProperties: { '[': true } }), /is not a valid pattern/);
  assert.throws(() => compile({ items: { allOf: [{ pattern: '(' }] } }), SchemaError);
  assert.throws(() => compile({ pattern: '\\p{Nope}' }), SchemaError);
  assert.equal(ok({ pattern: '^a+$' }, 'a'.repeat(10_000)), true);
  const long = validate({ pattern: '^a+$' }, 'a'.repeat(10_001));
  assert.equal(long.valid, false);
  assert.equal(long.problems[0]!.message, 'is too long to check against the pattern (over 10000 characters)');
  assert.equal(ok({ pattern: '^a+$' }, 'aaaaaa', { maxPatternInput: 6 }), true);
  assert.equal(ok({ pattern: '^a+$' }, 'aaaaaaa', { maxPatternInput: 6 }), false);
  assert.equal(ok({ patternProperties: { '^a': { type: 'string' } } }, { [`a${'b'.repeat(20)}`]: 1 }, { maxPatternInput: 5 }), true);
  assert.equal(ok({ pattern: 'x' }, 'x'), true);
  assert.equal(ok({ pattern: '^.$' }, '😀'), true);
  assert.equal(ok({ pattern: '^\\u{1F600}$' }, '😀'), true);
});

test('compile: shapes, options, validators are reusable, and the result type', () => {
  for (const bad of [null, 5, 'x', undefined, [] as unknown]) assert.throws(() => compile(bad as SchemaValue), /a schema must be an object or a boolean/);
  const v = compile({ type: 'integer' });
  assert.deepEqual(v.validate(1), { valid: true, problems: [] });
  assert.equal(v.validate('x').valid, false);
  assert.equal(v.validate(2).valid, true);
  assert.deepEqual(v.schema, { type: 'integer' });
  assert.equal(compile(true).validate(1).valid, true);
  assert.equal(compile(false).validate(1).valid, false);
  assert.equal(v.resolve({}), undefined);
  const withRef = { $ref: '#/$defs/a', $defs: { a: { type: 'string' } } };
  assert.deepEqual(compile(withRef).resolve(withRef), withRef.$defs.a);
  assert.equal(compile({ format: 'email' }, { formats: 'annotate' }).validate('x').valid, true);
  assert.equal(compile({ format: 'email' }, {}).validate('x').valid, false);
  assert.equal(validate({ type: 'string' }, 'x').valid, true);
  assert.equal(validate({ type: 'string' }, 1).valid, false);
  assert.equal(ok({ required: ['a'], properties: { a: true } }, JSON.parse('{"a": 1}')), true);
  assert.equal(ok({ type: 'object' }, new Date(0)), true);
  assert.equal(ok({ type: 'string' }, undefined), false);
  assert.equal(ok({ type: 'null' }, undefined), false);
  assert.equal(jsonEqual(undefined, undefined), true);
  assert.equal(jsonEqual([1, 2], [2, 1]), false);
  assert.equal(jsonEqual({ a: [{ b: 1 }] }, { a: [{ b: 1 }] }), true);
  assert.equal(jsonEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(jsonEqual(1, 1.0), true);
  assert.equal(jsonEqual('1', 1), false);
  assert.equal(jsonEqual(null, undefined), false);
  assert.equal(jsonEqual({}, []), false);
  assert.equal(jsonEqual({ 'a,b': 1 }, { a: 1, b: 1 }), false);
});
