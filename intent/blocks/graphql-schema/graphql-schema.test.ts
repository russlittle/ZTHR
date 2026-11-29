import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphQLError, GraphQLSyntaxError, analyze, buildSchema, execute, parse, plan, typeName, validate } from './index.ts';
import type { Schema } from './index.ts';

const SDL = `
  """The root."""
  type Query {
    hello(name: String = "world"): String!
    user(id: ID!): User
    users(first: Int, after: String): [User!]!
    search(text: String!): [SearchResult!]!
    node(id: ID!): Node
    flaky: String
    must: String!
    items: [Int!]
    nested: Outer
  }
  type Mutation { bump(by: Int = 1): Int! rename(id: ID!, input: RenameInput!): User }
  directive @auth(role: String!) on FIELD_DEFINITION
  interface Node { id: ID! }
  type User implements Node {
    id: ID!
    name: String
    email: String @deprecated(reason: "use contact")
    role: Role!
    friends(first: Int): [User!]
    posts(limit: Int = 20): [Post!]! @cost(value: 2, multipliers: ["limit"])
  }
  type Post implements Node { id: ID! title: String! author: User }
  union SearchResult = User | Post
  enum Role { ADMIN MEMBER GUEST }
  input RenameInput { name: String! tags: [String!] }
  type Outer { inner: Outer value: Int }
  scalar Date
  extend type Query { today: Date }
`;

let schema: Schema;
const S = () => (schema ??= buildSchema(SDL));

const db = {
  users: [
    { id: '1', name: 'Ana', role: 'ADMIN', __typename: 'User' },
    { id: '2', name: 'Bo', role: 'MEMBER', __typename: 'User' },
    { id: '3', name: 'Cy', role: 'GUEST', __typename: 'User' },
  ],
};

const resolvers = {
  Query: {
    hello: (_: unknown, a: { name: string }) => `Hello, ${a.name}!`,
    user: (_: unknown, a: { id: string }) => db.users.find((u) => u.id === a.id) ?? null,
    users: (_: unknown, a: { first?: number }) => db.users.slice(0, a.first ?? 10),
    search: () => [db.users[0], { id: 'p1', title: 'Post', __typename: 'Post' }],
    node: (_: unknown, a: { id: string }) => (a.id === 'p1' ? { id: 'p1', title: 'T', __typename: 'Post' } : db.users.find((u) => u.id === a.id)),
    flaky: () => {
      throw new Error('boom');
    },
    must: () => null,
    items: () => [1, 2, null],
    nested: () => ({ inner: { inner: { value: 3 } } }),
    today: () => new Date(Date.UTC(2026, 0, 2)),
  },
};

const codes = (errs: readonly GraphQLError[]) => errs.map((e) => e.message);

test('parser: operations, variables, aliases, fragments, directives and string forms', () => {
  const d = parse(`query Q($id: ID! = "7", $tags: [String!]) @dir { a: user(id: $id) @skip(if: false) { ...F ... on User { name } } }
    fragment F on User { id }
    # a comment, and commas are whitespace,,
    mutation { bump(by: 2) }`);
  assert.equal(d.definitions.length, 3);
  const q = d.definitions[0]!;
  assert.equal(q.kind, 'operation');
  if (q.kind === 'operation') {
    assert.equal(q.name, 'Q');
    assert.deepEqual(q.variables.map((v) => v.name), ['id', 'tags']);
    assert.deepEqual(q.variables[0]!.type, { kind: 'nonNull', of: { kind: 'named', name: 'ID' } });
    assert.equal(q.variables[0]!.defaultValue?.kind, 'string');
    const f = q.selections[0]!;
    assert.equal(f.kind === 'field' && f.alias, 'a');
  }
  const s = parse('{ f(a: "tab\\there \\u00e9 \\u{1F600}", b: """\n    block\n      indented\n    end\n  """) }');
  const f = (s.definitions[0] as { selections: { args: { value: { value: string } }[] }[] }).selections[0]!;
  assert.equal(f.args[0]!.value.value, 'tab\there é 😀');
  assert.equal(f.args[1]!.value.value, 'block\n  indented\nend');
});

test('parser: syntax errors carry a line and column and a plain reason', () => {
  const bad = (src: string, re: RegExp) => assert.throws(() => parse(src), (e: GraphQLSyntaxError) => e instanceof GraphQLSyntaxError && re.test(e.message) && e.locations![0]!.line >= 1);
  bad('{ a ', /Expected Name|Unexpected <EOF>/);
  bad('{ a(b: ) }', /Unexpected "\)"/);
  bad('query { a } }', /Unexpected "}"/);
  bad('{ a(b: "unterminated) }', /unterminated string/);
  bad('{ a(b: 12x) }', /invalid number/);
  bad('{ a(b: "\\q") }', /invalid escape/);
  bad('', /Unexpected <EOF>/);
  bad('{ a(b: $v) } fragment on on User { id }', /not a valid fragment name|Expected/);
  try {
    parse('{\n  a\n  b(\n}');
    assert.fail('should throw');
  } catch (e) {
    assert.deepEqual((e as GraphQLSyntaxError).locations, [{ line: 4, column: 1 }]);
  }
});

test('parser limits: size, token count and nesting depth refuse hostile documents', () => {
  assert.throws(() => parse('{ a }'.padEnd(200, ' '), { maxSize: 100 }), /longer than 100 characters/);
  assert.throws(() => parse(`{ ${'a '.repeat(50)} }`, { maxTokens: 20 }), /more than 20 tokens/);
  assert.throws(() => parse(`${'{ a '.repeat(300)}${'}'.repeat(300)}`), /nested too deeply/);
  assert.throws(() => parse(`{ f(a: ${'['.repeat(300)}1${']'.repeat(300)}) }`), /nested too deeply/);
});

test('schema: SDL features build, extensions merge, built-in scalars and directives exist', () => {
  const s = S();
  assert.equal(s.query, 'Query');
  assert.equal(s.mutation, 'Mutation');
  assert.equal(s.types.get('Query')!.description, 'The root.');
  assert.ok(s.types.get('Query')!.fields.has('today'), 'extend type merged');
  assert.deepEqual([...s.types.get('Role')!.values.keys()], ['ADMIN', 'MEMBER', 'GUEST']);
  assert.equal(s.types.get('User')!.fields.get('email')!.deprecated, 'use contact');
  assert.deepEqual(s.types.get('User')!.fields.get('posts')!.cost, { value: 2, multipliers: ['limit'] });
  assert.deepEqual([...s.possibleTypes('SearchResult')], ['User', 'Post']);
  assert.deepEqual([...s.possibleTypes('Node')].sort(), ['Post', 'User']);
  for (const d of ['skip', 'include', 'deprecated', 'specifiedBy', 'auth']) assert.ok(s.directives.has(d), d);
});

test('schema: an incoherent schema is refused with every problem listed', () => {
  const problems = (sdl: string): string[] => {
    try {
      buildSchema(sdl);
    } catch (e) {
      return ((e as GraphQLError).extensions?.['problems'] as string[] | undefined) ?? [(e as Error).message];
    }
    return [];
  };
  assert.match(problems('type Query { a: Missing }').join('|'), /Unknown type "Missing"/);
  assert.match(problems('interface I { a: Int! } type Query implements I { b: Int }').join('|'), /Interface field I.a expected but Query does not provide it/);
  assert.match(problems('interface I { a: Int! } type Query implements I { a: Int }').join('|'), /expects type Int! but Query.a is type Int/);
  assert.match(problems('interface I { a: Int } type Query implements I { a: Int! }').join('|'), /^$/, 'a stricter implementation is allowed');
  assert.match(problems('type A { a: Int } union U = Int type Query { u: U }').join('|'), /can only include Object types/);
  assert.match(problems('type Query { a: Int } type Query { b: Int }').join('|'), /only one type named "Query"/);
  assert.match(problems('input I { a: Query } type Query { a(i: I): Int }').join('|'), /must be an input type/);
  assert.match(problems('type Query { a(x: Query): Int }').join('|'), /must be an input type/);
  assert.match(problems('type Query { a: Int a: Int }').join('|'), /can only be defined once/);
  assert.match(problems('type A { a: Int }').join('|'), /Query root type must be provided/);
  assert.match(problems('enum E { A } type Query { __x: Int }').join('|'), /must not begin with "__"/);
  assert.match(problems('extend type Nope { a: Int } type Query { a: Int }').join('|'), /Cannot extend type "Nope"/);
  assert.match(problems('enum E { true } type Query { a: Int }').join('|') || 'syntax', /syntax|reserved/);
});

test('validation: a good query passes; each broken rule is reported with its reason', () => {
  const s = S();
  const ok = (q: string) => assert.deepEqual(codes(validate(s, parse(q))), [], q);
  ok('{ hello user(id: "1") { id name role friends(first: 2) { id } } }');
  ok('query Q($id: ID!, $n: Int = 5) { user(id: $id) { friends(first: $n) { name } } }');
  ok('{ search(text: "x") { ... on User { name } ... on Post { title } __typename } }');
  ok('{ node(id: "1") { id ... on User { name } } }');
  const bad = (q: string, re: RegExp) => {
    const m = codes(validate(s, parse(q))).join(' | ');
    assert.match(m, re, q);
  };
  bad('{ nope }', /Cannot query field "nope" on type "Query"/);
  bad('{ user(id: "1") }', /must have a selection of subfields/);
  bad('{ hello { x } }', /must not have a selection/);
  bad('{ user { id } }', /argument "id" of type "ID!" is required/);
  bad('{ user(id: "1", zip: 3) { id } }', /Unknown argument "zip"/);
  bad('{ user(id: 5.5) { id } }', /ID cannot represent value: 5.5/);
  bad('{ users(first: "x") { id } }', /Int cannot represent value: "x"/);
  bad('{ users(first: 99999999999) { id } }', /32-bit/);
  bad('{ user(id: "1") { role email nope } }', /Cannot query field "nope" on type "User"/);
  bad('mutation { rename(id: "1", input: { tags: ["a"] }) { id } }', /Field "RenameInput.name" of required type "String!" was not provided/);
  bad('mutation { rename(id: "1", input: { name: "a", extra: 1 }) { id } }', /Field "extra" is not defined by type "RenameInput"/);
  bad('{ user(id: "1") { role(x: 1) } }', /Unknown argument "x"/);
  bad('{ hello @nope }', /Unknown directive "@nope"/);
  bad('{ hello @skip }', /argument "if" of type "Boolean!" is required/);
  bad('{ hello @skip(if: true) @skip(if: false) }', /can only be used once/);
  bad('{ hello @auth(role: "x") }', /may not be used on FIELD/);
  bad('query A { hello } query A { hello }', /only one operation named "A"/);
  bad('{ hello } query B { hello }', /anonymous operation must be the only/);
  bad('{ __typename ...Missing }', /Unknown fragment "Missing"/);
  bad('subscription { a }', /Schema is not configured for subscriptions/);
  bad('type X { a: Int }', /not executable/);
  bad('fragment U on Int { x } { hello }', /cannot condition on non composite type "Int"/);
  bad('{ hello ... on Nope { x } }', /Unknown type "Nope"/);
  bad('{ user(id: "1") { ... on Post { title } } }', /can never be of type "Post"/);
  bad('query ($a: Query) { hello }', /cannot be non-input type/);
});

test('validation: variables must be defined, used, and of a compatible type for where they sit', () => {
  const s = S();
  const m = (q: string) => codes(validate(s, parse(q))).join(' | ');
  assert.match(m('{ user(id: $x) { id } }'), /Variable "\$x" is not defined/);
  assert.match(m('query Q($x: ID!) { hello }'), /Variable "\$x" is never used in operation "Q"/);
  assert.match(m('query Q($id: Int!) { user(id: $id) { id } }'), /Variable "\$id" of type "Int!" used in position expecting type "ID!"/);
  assert.match(m('query Q($id: ID) { user(id: $id) { id } }'), /of type "ID" used in position expecting type "ID!"/);
  assert.equal(m('query Q($id: ID = "1") { user(id: $id) { id } }'), '', 'a default makes a nullable variable fit a non-null spot');
  assert.equal(m('query Q($n: Int!) { users(first: $n) { id } }'), '', 'non-null fits nullable');
  assert.match(m('query Q($a: String, $a: String) { hello(name: $a) }'), /only one variable named "\$a"/);
  assert.match(m('query Q($n: Int = "x") { users(first: $n) { id } }'), /invalid default value/);
  assert.match(m('query Q($id: ID!) { user(id: $id) { ...F } } fragment F on User { friends(first: $id) { id } }'), /Variable "\$id" of type "ID!" used in position expecting type "Int"/, 'positions inside fragments count');
  assert.equal(m('query Q($n: Int) { user(id: "1") { ...F } } fragment F on User { friends(first: $n) { id } }'), '', 'a variable used only in a fragment is used');
  assert.match(m('mutation Q($i: RenameInput!) { rename(id: "1", input: $i) { id } }'), /^$/);
  assert.match(m('mutation Q($n: [String!]) { rename(id: "1", input: { name: "x", tags: $n }) { id } }'), /^$/);
  assert.match(m('mutation Q($n: String) { rename(id: "1", input: { name: $n }) { id } }'), /used in position expecting type "String!"/);
});

test('validation: fragments must exist, be used, be possible, and not loop', () => {
  const s = S();
  const m = (q: string) => codes(validate(s, parse(q))).join(' | ');
  assert.match(m('{ user(id: "1") { ...A } } fragment A on User { ...B } fragment B on User { ...A }'), /Cannot spread fragment ".*" within itself/);
  assert.match(m('{ hello } fragment A on User { id }'), /Fragment "A" is never used/);
  assert.match(m('fragment A on User { id } fragment A on User { name } { user(id:"1"){ ...A } }'), /only one fragment named "A"/);
  assert.equal(m('{ node(id: "1") { ...U } } fragment U on User { name }'), '', 'an interface may be spread as one of its implementations');
  assert.match(m('{ node(id: "1") { ...Q } } fragment Q on Query { hello }'), /can never be of type "Query"/);
});

test('validation: fields that share a response name must be the same field with the same arguments', () => {
  const s = S();
  const m = (q: string) => codes(validate(s, parse(q))).join(' | ');
  assert.match(m('{ a: hello b: hello a: users { id } }'), /conflict because "hello" and "users" are different fields/);
  assert.match(m('{ hello(name: "a") hello(name: "b") }'), /differing arguments/);
  assert.equal(m('{ hello hello user(id: "1") { id } user(id: "1") { name } }'), '', 'identical fields merge');
  assert.match(m('{ node(id: "1") { ... on User { x: name } ... on Post { x: title } } }'), /^$/, 'different concrete types may differ');
  assert.match(m('{ user(id:"1") { a: id a: name } }'), /conflict/);
});

test('limits: depth, aliases, and cost with list multipliers, variables, fragments and @cost', () => {
  const s = S();
  const doc = parse('query Q($n: Int) { users(first: $n) { id friends(first: 3) { name } } }');
  assert.deepEqual(analyze(s, doc, { variables: { n: 5 } }), { depth: 3, aliases: 0, cost: 1 + 5 * (1 + 1 + 3 * 1), fields: 4 });
  assert.equal(analyze(s, doc).cost, 1 + 10 * (1 + 1 + 3), 'a list with no limit counts as 10');
  assert.equal(analyze(s, parse('{ user(id:"1") { posts(limit: 4) { id } } }')).cost, 1 + (2 + 4 * 1), '@cost value plus multiplier from its named argument');
  assert.equal(analyze(s, parse('{ users(first: 100000) { id } }')).cost, 1 + 1000 * 1, 'capped at maxListSize');
  assert.equal(analyze(s, parse('{ a: hello b: hello c: hello }')).aliases, 3);
  assert.equal(analyze(s, parse('{ users(first: 2) { ...F } } fragment F on User { id name }')).cost, 1 + 2 * 2);
  assert.equal(analyze(s, parse('{ users(first: 2) { id @skip(if: true) name } }')).cost, 1 + 2 * 1, '@skip(if: true) costs nothing');
  const q = '{ nested { inner { inner { inner { value } } } } }';
  assert.match(codes(validate(s, parse(q), { maxDepth: 4 })).join(), /depth 5 exceeds the maximum of 4/);
  assert.deepEqual(codes(validate(s, parse(q), { maxDepth: 5 })), []);
  assert.match(codes(validate(s, parse('{ a: hello b: hello c: hello }'), { maxAliases: 2 })).join(), /3 aliases/);
  assert.match(codes(validate(s, parse('{ users(first: 50) { friends(first: 50) { friends(first: 50) { id } } } }'), { maxCost: 1000 })).join(), /cost \d+ exceeds the maximum of 1000/);
  const e = validate(s, parse('{ users(first: 50) { friends(first: 50) { id } } }'), { maxCost: 10 })[0]!;
  assert.equal(e.extensions!['code'], 'COST_LIMIT_EXCEEDED');
});

test('introspection can be switched off; __typename always works', () => {
  const s = S();
  assert.match(codes(validate(s, parse('{ __schema { queryType { name } } }'), { disableIntrospection: true })).join(), /introspection is not allowed/);
  assert.match(codes(validate(s, parse('{ __type(name: "User") { name } }'), { disableIntrospection: true })).join(), /introspection is not allowed/);
  assert.deepEqual(codes(validate(s, parse('{ __typename user(id: "1") { __typename } }'), { disableIntrospection: true })), []);
  assert.deepEqual(codes(validate(s, parse('{ __schema { queryType { name } } }'))), []);
  assert.deepEqual(codes(validate(s, parse('{ __schema { types { name } } }'), { maxDepth: 5 })), []);
});

test('execute: arguments, defaults, aliases, enums, nested lists, @skip and @include', async () => {
  const r = await execute(S(), 'query($s: Boolean!) { a: hello b: hello(name: "Ana") users(first: 2) { name role @skip(if: $s) } user(id: "9") { id } }', { resolvers, variables: { s: true } });
  assert.deepEqual(r, { data: { a: 'Hello, world!', b: 'Hello, Ana!', users: [{ name: 'Ana' }, { name: 'Bo' }], user: null } });
  const r2 = await execute(S(), '{ users(first: 1) { role ... @include(if: false) { name } } }', { resolvers });
  assert.deepEqual(r2.data, { users: [{ role: 'ADMIN' }] });
});

test('execute: variable coercion refuses bad input before running anything', async () => {
  const run = (variables: Record<string, unknown>) => execute(S(), 'query($id: ID!, $n: Int) { user(id: $id) { id } users(first: $n) { id } }', { resolvers, variables });
  assert.match((await run({})).errors![0]!.message, /Variable "\$id" of required type "ID!" was not provided/);
  assert.match((await run({ id: '1', n: 'x' })).errors![0]!.message, /Variable "\$n".*got invalid value.*Int cannot represent/);
  assert.match((await run({ id: '1', n: 1.5 })).errors![0]!.message, /Int cannot represent non 32-bit signed integer/);
  assert.match((await run({ id: null })).errors![0]!.message, /not to be null/);
  const bad = await execute(S(), 'mutation($i: RenameInput!) { rename(id: "1", input: $i) { id } }', { resolvers, variables: { i: { name: 'x', zz: 1 } } });
  assert.match(bad.errors![0]!.message, /Field "zz" is not defined by type "RenameInput"/);
  assert.equal(bad.data, undefined);
  const list = await execute(S(), 'mutation($i: RenameInput!) { rename(id: "1", input: $i) { id } }', { resolvers: { Mutation: { rename: (_: unknown, a: { input: { tags: string[] } }) => ({ id: a.input.tags.join('+') }) } }, variables: { i: { name: 'x', tags: 'single' } } });
  assert.deepEqual(list.data, { rename: { id: 'single' } }, 'a single value is accepted where a list is expected');
  assert.deepEqual((await run({ id: 7 })).data, { user: null, users: [{ id: '1' }, { id: '2' }, { id: '3' }] }, 'an integer is a valid ID');
});

test('execute: errors carry their path, and null propagates to the nearest nullable parent', async () => {
  const r = await execute(S(), '{ flaky hello must }', { resolvers });
  assert.equal(r.data, null, 'a non-null field at the root nulls the whole result');
  assert.equal(r.errors!.length, 2);
  assert.deepEqual(r.errors![0]!.path, ['flaky']);
  assert.equal(r.errors![0]!.message, 'boom');
  assert.match(r.errors![1]!.message, /Cannot return null for non-nullable field/);
  const r2 = await execute(S(), '{ hello flaky items }', { resolvers });
  assert.deepEqual(r2.data, { hello: 'Hello, world!', flaky: null, items: null });
  assert.deepEqual(r2.errors!.map((e) => e.path), [['flaky'], ['items', 2]], 'a null in a list of non-null items nulls the list');
  const r3 = await execute(S(), '{ users { id name } }', { resolvers: { ...resolvers, Query: { ...resolvers.Query, users: () => [db.users[0], new Error('row 2 failed'), db.users[2]] } } });
  assert.equal(r3.data, null, 'non-null items in a non-null list: the error reaches the root');
  assert.deepEqual(r3.errors![0]!.path, ['users', 1]);
  const r4 = await execute(S(), '{ users { id name } }', { resolvers: { Query: { users: () => [db.users[0]!] }, User: { name: () => { throw new Error('no name'); } } } });
  assert.deepEqual(r4.data, { users: [{ id: '1', name: null }] }, 'a nullable field fails alone');
  assert.deepEqual(r4.errors![0]!.path, ['users', 0, 'name']);
  assert.equal(r4.errors![0]!.locations![0]!.line, 1);
});

test('execute: mutations run one after another, queries may run together', async () => {
  const order: string[] = [];
  let n = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const r = await execute(S(), 'mutation { a: bump(by: 1) b: bump(by: 10) c: bump }', {
    resolvers: {
      Mutation: {
        bump: async (_: unknown, a: { by: number }) => {
          order.push(`start ${a.by}`);
          await wait(a.by === 1 ? 20 : 1);
          n += a.by;
          order.push(`end ${a.by}`);
          return n;
        },
      },
    },
  });
  assert.deepEqual(r.data, { a: 1, b: 11, c: 12 });
  assert.deepEqual(order, ['start 1', 'end 1', 'start 10', 'end 10', 'start 1', 'end 1']);
  const q: string[] = [];
  await execute(S(), '{ a: hello b: hello }', { resolvers: { Query: { hello: async (_: unknown, __: unknown, ___: unknown, i: { path: readonly (string | number)[] }) => { q.push(`s ${i.path[0]}`); await wait(i.path[0] === 'a' ? 10 : 1); q.push(`e ${i.path[0]}`); return 'x'; } } } });
  assert.deepEqual(q, ['s a', 's b', 'e b', 'e a'], 'sibling query fields overlap');
});

test('execute: interfaces and unions resolve by __typename or resolveType, and bad answers are errors', async () => {
  const r = await execute(S(), '{ search(text: "q") { __typename ... on User { name } ... on Post { title } } node(id: "p1") { id ... on Post { title } } }', { resolvers });
  assert.deepEqual(r.data, { search: [{ __typename: 'User', name: 'Ana' }, { __typename: 'Post', title: 'Post' }], node: { id: 'p1', title: 'T' } });
  const noType = await execute(S(), '{ node(id: "1") { id } }', { resolvers: { Query: { node: () => ({ id: '1' }) } } });
  assert.match(noType.errors![0]!.message, /must resolve to an Object type at runtime/);
  const viaFn = await execute(S(), '{ node(id: "1") { id ... on User { name } } }', { resolvers: { Query: { node: () => ({ id: '1', name: 'Zed' }) } }, resolveType: { Node: () => 'User' } });
  assert.deepEqual(viaFn.data, { node: { id: '1', name: 'Zed' } });
  const wrong = await execute(S(), '{ search(text: "x") { __typename } }', { resolvers: { Query: { search: () => [{ __typename: 'Role' }] } } });
  assert.match(wrong.errors![0]!.message, /does not exist inside the schema|not a possible type/);
  const notMember = await execute(S(), '{ search(text: "x") { __typename } }', { resolvers: { Query: { search: () => [{ __typename: 'Outer' }] } } });
  assert.match(notMember.errors![0]!.message, /not a possible type for "SearchResult"/);
});

test('execute: result coercion and custom scalars', async () => {
  const bad = await execute(S(), '{ user(id: "1") { role } }', { resolvers: { Query: { user: () => ({ role: 'SUPERUSER' }) } } });
  assert.match(bad.errors![0]!.message, /Enum "Role" cannot represent value: "SUPERUSER"/);
  const badInt = await execute(S(), '{ items }', { resolvers: { Query: { items: () => [1.5] } } });
  assert.match(badInt.errors![0]!.message, /Int cannot represent non-integer value: 1.5/);
  const date = await execute(S(), '{ today }', { resolvers, scalars: { Date: { serialize: (v) => (v as Date).toISOString().slice(0, 10), parse: (v) => new Date(String(v)) } } });
  assert.deepEqual(date.data, { today: '2026-01-02' });
  const s = buildSchema('scalar Date type Query { when(d: Date): Date }');
  const echo = await execute(s, 'query($d: Date) { when(d: $d) }', { variables: { d: '2025-05-05' }, resolvers: { Query: { when: (_: unknown, a: { d: Date }) => a.d } }, scalars: { Date: { serialize: (v) => (v as Date).toISOString().slice(0, 10), parse: (v) => new Date(String(v)) } } });
  assert.deepEqual(echo.data, { when: '2025-05-05' });
});

test('execute: a query that fails validation or parsing never reaches a resolver', async () => {
  let called = 0;
  const res = { Query: { hello: () => (called++, 'x') } };
  assert.match((await execute(S(), '{ hello nope }', { resolvers: res })).errors![0]!.message, /Cannot query field "nope"/);
  assert.match((await execute(S(), '{ hello ', { resolvers: res })).errors![0]!.message, /Syntax Error/);
  assert.match((await execute(S(), '{ hello }', { resolvers: res, maxCost: 0 })).errors![0]!.message, /cost 1 exceeds/);
  assert.match((await execute(S(), 'query A { hello } query B { hello }', { resolvers: res })).errors![0]!.message, /Must provide operation name/);
  assert.match((await execute(S(), 'query A { hello }', { resolvers: res, operationName: 'Z' })).errors![0]!.message, /Unknown operation named "Z"/);
  assert.equal(called, 0);
  assert.deepEqual((await execute(S(), 'query A { hello } query B { hello(name: "b") }', { resolvers: { Query: { hello: (_: unknown, a: { name: string }) => a.name } }, operationName: 'B' })).data, { hello: 'b' });
});

test('introspection answers from the schema: types, fields, wrappers, enums, directives, deprecation', async () => {
  const r = await execute(
    S(),
    `{ __schema { queryType { name } mutationType { name } subscriptionType { name } directives { name locations args { name } } }
       user: __type(name: "User") { kind name interfaces { name } fields { name isDeprecated type { kind name ofType { kind name ofType { name } } } } all: fields(includeDeprecated: true) { name isDeprecated deprecationReason } }
       role: __type(name: "Role") { kind enumValues { name } }
       node: __type(name: "Node") { kind possibleTypes { name } }
       input: __type(name: "RenameInput") { kind inputFields { name type { kind } } }
       none: __type(name: "Nope") { name } }`,
  );
  assert.equal(r.errors, undefined);
  const d = r.data as any;
  assert.deepEqual(d.__schema.queryType, { name: 'Query' });
  assert.deepEqual(d.__schema.mutationType, { name: 'Mutation' });
  assert.equal(d.__schema.subscriptionType, null);
  assert.deepEqual(d.__schema.directives.find((x: { name: string }) => x.name === 'skip'), { name: 'skip', locations: ['FIELD', 'FRAGMENT_SPREAD', 'INLINE_FRAGMENT'], args: [{ name: 'if' }] });
  assert.equal(d.user.kind, 'OBJECT');
  assert.deepEqual(d.user.interfaces, [{ name: 'Node' }]);
  assert.equal(d.user.fields.some((f: { name: string }) => f.name === 'email'), false, 'deprecated fields are hidden by default');
  assert.deepEqual(d.user.all.find((f: { name: string }) => f.name === 'email'), { name: 'email', isDeprecated: true, deprecationReason: 'use contact' });
  assert.deepEqual(d.user.fields.find((f: { name: string }) => f.name === 'friends').type, { kind: 'LIST', name: null, ofType: { kind: 'NON_NULL', name: null, ofType: { name: 'User' } } });
  assert.deepEqual(d.role, { kind: 'ENUM', enumValues: [{ name: 'ADMIN' }, { name: 'MEMBER' }, { name: 'GUEST' }] });
  assert.deepEqual(d.node.possibleTypes.map((t: { name: string }) => t.name).sort(), ['Post', 'User']);
  assert.deepEqual(d.input.inputFields, [{ name: 'name', type: { kind: 'NON_NULL' } }, { name: 'tags', type: { kind: 'LIST' } }]);
  assert.equal(d.none, null);
  const off = await execute(S(), '{ __schema { queryType { name } } }', { disableIntrospection: true });
  assert.match(off.errors![0]!.message, /introspection is not allowed/);
});

test('plan: lists the resolver calls with arguments resolved, and every possible type under an abstract field', () => {
  const p = plan(S(), parse('query($n: Int) { users(first: $n) { id posts { title } } search(text: "t") { ... on User { name } ... on Post { title } } hello }'), { variables: { n: 3 } });
  assert.deepEqual(p.map((x) => x.responseKey), ['users', 'search', 'hello']);
  assert.deepEqual(p[0]!.args, { first: 3 });
  assert.deepEqual(p[0]!.children.map((c) => `${c.parentType}.${c.field}`), ['User.id', 'User.posts']);
  assert.deepEqual(p[0]!.children[1]!.args, { limit: 20 }, 'defaults are applied');
  assert.deepEqual(p[0]!.children[1]!.path, ['users', 'posts']);
  assert.deepEqual(p[1]!.children.map((c) => `${c.typeCondition}:${c.parentType}.${c.field}`), ['User:User.name', 'Post:Post.title']);
  assert.equal(p[2]!.returnType, 'String!');
  assert.throws(() => plan(S(), parse('query($n: Int!) { users(first: $n) { id } }')), /required type "Int!" was not provided/);
});

const bomb = (n: number, type = 'User') => {
  let defs = '';
  for (let i = 0; i < n; i++) defs += `fragment F${i} on ${type} { id ...F${i + 1} ...F${i + 1} } `;
  return `${defs}fragment F${n} on ${type} { id }`;
};

test('limits: a fragment that spreads the next one twice, many times over, is measured in one pass and refused by cost', () => {
  const s = S();
  const started = Date.now();
  const errs = validate(s, parse(`{ user(id: "1") { ...F0 } } ${bomb(40)}`), { maxCost: 1000 });
  assert.ok(Date.now() - started < 1000, 'analysis time does not double with each fragment');
  assert.equal(errs[0]!.extensions!['code'], 'COST_LIMIT_EXCEEDED');
  // Small enough to count by hand: F2 { id } costs 1; F1 = 1 + 2 * 1; F0 = 1 + 2 * 3; the user field adds 1.
  assert.deepEqual(analyze(s, parse(`{ user(id: "1") { ...F0 } } ${bomb(2)}`)), { depth: 2, aliases: 0, cost: 8, fields: 8 });
  // Aliases and depth are counted at every spread, as if the fragment's text stood there.
  const a = analyze(s, parse('{ user(id: "1") { ...A ...A } u: user(id: "2") { friends { ...A } } } fragment A on User { n: name }'));
  assert.deepEqual([a.aliases, a.depth], [4, 3]);
  assert.equal(analyze(s, parse('{ user(id: "1") { ...A } } fragment A on User { friends { friends { id } } }')).depth, 4, 'depth carries through the fragment');
  assert.equal(analyze(s, parse('{ user(id: "1") { ...A } } fragment A on User { ...B } fragment B on User { ...A name }')).cost, 2, 'a loop is skipped, not followed');
});

test('limits: a list of length 0 costs nothing, and an estimate too large for a number still exceeds the limit', () => {
  const s = S();
  // list lengths of 1e200 (the assumed length and the largest, both raised) two lists deep, through two fragments,
  // are 1e400: past the largest number (1.8e308), which is what a fragment bomb that spreads the next fragment twice
  // reaches after about a thousand fragments
  const huge = { defaultListSize: 1e200, maxListSize: 1e200 };
  const q = '{ users(first: 0) { ...F0 } user(id: "1") { ...F0 } } fragment F0 on User { friends { ...F1 } } fragment F1 on User { friends { id } }';
  assert.equal(analyze(s, parse(q), huge).cost, Infinity);
  assert.equal(validate(s, parse(q), { maxCost: 1e12, ...huge })[0]!.extensions!['code'], 'COST_LIMIT_EXCEEDED');
  assert.equal(analyze(s, parse('{ users(first: 0) { id } }')).cost, 1, 'the list field itself, and nothing under it');
});

test('limits: a list length hidden in a variable default is counted when the request leaves the variable out', () => {
  const s = S();
  const q = 'query($n: Int = 500) { users(first: $n) { id } }';
  assert.equal(analyze(s, parse(q)).cost, 1 + 500 * 1);
  assert.equal(analyze(s, parse(q), { variables: { n: 3 } }).cost, 1 + 3 * 1, 'a given value wins over the default');
  assert.equal(analyze(s, parse('query($n: Int) { users(first: $n) { id } }')).cost, 1 + 10 * 1, 'no default: the assumed length');
  assert.match(codes(validate(s, parse(q), { maxCost: 100 })).join(), /cost 501 exceeds the maximum of 100/);
  assert.deepEqual(codes(validate(s, parse(q), { maxCost: 100, variables: { n: 3 } })), []);
});

test('validation: a field must merge with every other field of its name under the same parent type, not only the first', () => {
  const s = S();
  const m = (q: string) => codes(validate(s, parse(q))).join(' | ');
  assert.match(m('{ node(id: "1") { ... on Post { x: id } ... on User { x: name } ... on User { x: email } } }'), /Fields "x" conflict because "name" and "email" are different fields/);
  assert.match(m('{ node(id: "1") { ... on Post { x: title } ... on User { x: friends(first: 1) { id } } ... on User { x: friends(first: 2) { id } } } }'), /differing arguments/);
  assert.equal(m('{ node(id: "1") { ... on Post { x: id } ... on User { x: name } ... on User { x: name } } }'), '', 'the same field twice is fine');
  assert.match(m('{ node(id: "1") { id ... on User { id: name } ... on Post { id } } }'), /conflict/, 'an abstract parent is compared with each concrete one');
});

test('introspection switched off: no route reaches __schema or __type, not an alias, fragment or nested query root', () => {
  const s = buildSchema('type Query { q: Query hello: String }');
  const off = { disableIntrospection: true };
  for (const q of ['{ __schema { types { name } } }', '{ x: __schema { types { name } } }', '{ ...F } fragment F on Query { __schema { types { name } } }', '{ ... on Query { __type(name: "Query") { name } } }', '{ q { q { __schema { types { name } } } } }', '{ q { ...G } } fragment G on Query { y: __type(name: "Query") { name } }', '{ __schema @skip(if: true) { types { name } } }']) {
    assert.match(codes(validate(s, parse(q), off)).join(), /introspection is not allowed/, q);
  }
  assert.deepEqual(codes(validate(s, parse('{ q { __typename } }'), off)), []);
});

test('execute: names like toString or constructor are never read from the prototype of a map or an object', async () => {
  const s = buildSchema('type Query { toString: String constructor: String hello(name: String = "world"): String valueOf(in: In): String } input In { constructor: String }');
  const r = await execute(s, '{ toString constructor }', { resolvers: { Query: { hello: () => 'x' } } });
  assert.deepEqual(r, { data: { toString: null, constructor: null } }, 'no resolver was named toString, and the root object has no such field of its own');
  const own = await execute(s, '{ toString }', { rootValue: { toString: 'mine' } });
  assert.deepEqual(own.data, { toString: 'mine' }, 'an own property is still read');
  const h = await execute(s, 'query($constructor: String) { hello(name: $constructor) }', { resolvers: { Query: { hello: (_: unknown, a: { name: string }) => `Hello, ${a.name}!` } } });
  assert.deepEqual(h.data, { hello: 'Hello, world!' }, 'a variable left out falls back to the field default, whatever its name');
  const i = await execute(s, 'query($in: In) { valueOf(in: $in) }', { variables: { in: {} }, resolvers: { Query: { valueOf: (_: unknown, a: { in: Record<string, unknown> }) => JSON.stringify(a.in) } } });
  assert.deepEqual(i, { data: { valueOf: '{}' } }, 'an input field left out is not read from Object.prototype');
});

test('plan: fields reached through fragments, inline fragments and aliases are listed under their real names', () => {
  const s = S();
  const p = plan(s, parse('{ me: user(id: "1") { ...Private ... on User { mail: email } } also: user(id: "2") { ... { mail: email } } } fragment Private on User { email }'));
  assert.deepEqual(p.map((x) => [x.responseKey, x.field]), [['me', 'user'], ['also', 'user']]);
  assert.deepEqual(p[0]!.children.map((c) => [c.responseKey, c.field, c.parentType]), [['email', 'email', 'User'], ['mail', 'email', 'User']]);
  assert.deepEqual(p[1]!.children.map((c) => [c.responseKey, c.field]), [['mail', 'email']]);
  assert.deepEqual(plan(s, parse('{ user(id: "1") { id ...F } } fragment F on Post { title }'))[0]!.children.map((c) => c.field), ['id'], 'a fragment for another type adds nothing');
});

const buildProblems = (sdl: string): string[] => {
  try {
    buildSchema(sdl);
  } catch (e) {
    return (e as GraphQLError).extensions?.['problems'] as string[];
  }
  return [];
};

test('schema: every coherence rule names exactly what is wrong', () => {
  const cases: [string, string[]][] = [
    ['type Query { a: Int } type Query { b: Int }', ['There can be only one type named "Query".']],
    ['directive @d on FIELD directive @d on FIELD type Query { a: Int }', ['There can be only one directive named "@d".']],
    ['schema { query: Query } schema { query: Query } type Query { a: Int }', ['Must provide only one schema definition.']],
    ['type A { a: Int }', ['Query root type must be provided.']],
    ['schema { query: Nope } type Query { a: Int }', ['Root type "Nope" is not defined.']],
    ['schema { query: Q } scalar Q', ['Root type "Q" must be an object type.']],
    ['extend type Nope { a: Int } type Query { a: Int }', ['Cannot extend type "Nope" because it is not defined.']],
    ['extend enum Query { A } type Query { a: Int }', ['Cannot extend object "Query" with a enum extension.']],
    ['type Query { a: Int a: Int }', ['Field "Query.a" can only be defined once.']],
    ['type Query { a(x: Int, x: Int): Int }', ['Argument "Query.a(x:)" can only be defined once.']],
    ['input I { a: Int a: Int } type Query { a(i: I): Int }', ['Field "I.a" can only be defined once.']],
    ['enum E { A A } type Query { a: E }', ['Enum value "E.A" can only be defined once.']],
    ['type Query { a: Missing }', ['Unknown type "Missing" (Query.a).']],
    ['type Query { a(x: Missing): Int }', ['Unknown type "Missing" (Query.a(x:)).']],
    ['type Query { a: Int } type A { b: Int }  type B { __x: Int }', ['Name "B.__x" must not begin with "__".']],
    ['type Query { a: Int } type __Mine { b: Int }', ['Name "__Mine" must not begin with "__".']],
    ['type Query { a: I } input I { x: Int }', ['The type of Query.a must be an output type.']],
    ['type Query { a(x: Query): Int }', ['The type of Query.a(x:) must be an input type.']],
    ['input I { a: Query } type Query { a(i: I): Int }', ['The type of I.a must be an input type.']],
    ['directive @d(x: Query) on FIELD type Query { a: Int }', ['The type of @d(x:) must be an input type.']],
    ['type Query implements Nope { a: Int }', ['Type Query implements unknown type Nope.']],
    ['type A { a: Int } type Query implements A { a: Int }', ['Type Query must only implement interface types, it cannot implement A.']],
    ['interface I { a: Int } interface J implements I { a: Int } type Query implements J { a: Int }', ['Type Query must implement I because it is implemented by J.']],
    ['interface I { a: Int } type Query implements I { b: Int }', ['Interface field I.a expected but Query does not provide it.']],
    ['interface I { a: Int! } type Query implements I { a: Int }', ['Interface field I.a expects type Int! but Query.a is type Int.']],
    ['interface I { a(x: Int): Int } type Query implements I { a: Int }', ['Interface field argument I.a(x:) expected but Query.a does not provide it.']],
    ['interface I { a(x: Int): Int } type Query implements I { a(x: String): Int }', ['Interface field argument I.a(x:) expects type Int but Query.a(x:) is type String.']],
    ['interface I { a: Int } type Query implements I { a(y: Int!): Int }', ['Object field Query.a includes required argument y that is missing from the Interface field I.a.']],
    ['type Query { a: U } union U', ['Union type U must define one or more member types.']],
    ['type Query { a: U } type A { x: Int } union U = A | Int', ['Union type U can only include Object types, it cannot include Int.']],
    ['type Query { a: E } enum E', ['Enum type E must define one or more values.']],
    ['type Query { a(i: I): Int } input I', ['Input Object type I must define one or more fields.']],
    ['type Query', ['Type Query must define one or more fields.']],
  ];
  for (const [sdl, want] of cases) {
    const got = buildProblems(sdl);
    for (const w of want) assert.ok(got.includes(w), `${sdl}\n  wanted: ${w}\n  got: ${JSON.stringify(got)}`);
  }
  assert.deepEqual(buildProblems('interface I { a: Int } type Query implements I { a: Int! b(x: Int = 1, y: Int): Int }'), [], 'a stricter field and optional extra arguments are fine');
  assert.deepEqual(buildProblems('interface I { a: Int } interface J implements I { a: Int } type Query implements J & I { a: Int }'), []);
  assert.deepEqual(buildProblems('interface I { a: [Int!] } type Query implements I { a: [Int!]! }'), [], 'a list that is non-null is a subtype');
  assert.deepEqual(buildProblems('interface I { a: Node } interface Node { id: ID } type N implements Node { id: ID } type Query implements I { a: N }'), [], 'an object implementing the interface is a subtype');
  assert.deepEqual(buildProblems('interface I { a: U } union U = A type A { x: Int } type Query implements I { a: A }'), [], 'a member of the union is a subtype');
  const e = (() => { try { buildSchema('type Query { a: X } type Query { b: Int }'); } catch (x) { return x as GraphQLError; } })()!;
  assert.match(e.message, /^Invalid schema:\n- /);
  assert.equal(e.message.split('\n').length, 3, 'one line per problem');
});

test('validation: literal values are checked against input types, with the reason', () => {
  const s = buildSchema('scalar Odd enum E { A B } input I { n: Int! tag: String } type Query { f(i: Int, x: Float, s: String, b: Boolean, id: ID, e: E, in: I, l: [Int!], odd: Odd): Int }');
  const bad = (args: string) => codes(validate(s, parse(`{ f(${args}) }`))).join(' | ');
  assert.equal(bad('i: 1 x: 1 s: "a" b: true id: "a" e: A in: { n: 1 } l: [1] odd: "anything"'), '');
  assert.equal(bad('x: 1.5 id: 7 l: 1 in: { n: 1, tag: null } i: null'), '', 'ints for floats and ids, one item for a list, and null where it is allowed');
  assert.match(bad('i: 1.5'), /Int cannot represent value: 1\.5|Int cannot represent/);
  assert.match(bad('i: 3000000000'), /Int cannot represent non 32-bit signed integer value: 3000000000/);
  assert.equal(bad('i: 2147483647'), '');
  assert.match(bad('i: 2147483648'), /non 32-bit/);
  assert.equal(bad('i: -2147483648'), '');
  assert.match(bad('i: -2147483649'), /non 32-bit/);
  assert.match(bad('x: "1"'), /Float cannot represent value: "1"/);
  assert.match(bad('s: 1'), /String cannot represent value: 1/);
  assert.match(bad('b: 1'), /Boolean cannot represent value: 1/);
  assert.match(bad('id: true'), /ID cannot represent value: true/);
  assert.match(bad('id: 1.5'), /ID cannot represent value: 1\.5/);
  assert.match(bad('e: C'), /Value "C" does not exist in "E" enum/);
  assert.match(bad('e: "A"'), /Enum "E" cannot represent non-enum value: "A"/);
  assert.match(bad('in: 5'), /Expected value of type "I", found 5/);
  assert.match(bad('in: { tag: "x" }'), /Field "I.n" of required type "Int!" was not provided/);
  assert.match(bad('in: { n: 1, z: 1 }'), /Field "z" is not defined by type "I"/);
  assert.match(bad('in: { n: 1, n: 2 }'), /There can be only one input field named "n"/);
  assert.match(bad('in: { n: null }'), /Expected value of type "Int!", found null/);
  assert.match(bad('l: [1, null]'), /Expected value of type "Int!", found null/);
  assert.match(bad('l: ["a"]'), /Int cannot represent value: "a"/);
  assert.match(bad('s: A'), /String cannot represent value: A/);
  assert.match(bad('s: [1]'), /String cannot represent value: list/);
  assert.match(bad('s: {a: 1}'), /String cannot represent value: object/);
  assert.match(bad('i: null i: null'), /There can be only one argument named "i"/);
  assert.match(bad('zz: 1'), /Unknown argument "zz" on field "Query.f"/);
  assert.match(codes(validate(buildSchema('type Query { f(a: Int!): Int }'), parse('{ f }'))).join(), /Field "f" argument "a" of type "Int!" is required, but it was not provided/);
  assert.deepEqual(codes(validate(buildSchema('type Query { f(a: Int! = 3): Int }'), parse('{ f }'))), [], 'a default makes a required argument optional');
  assert.deepEqual(codes(validate(buildSchema('input J { a: Int! = 1 } type Query { f(j: J): Int }'), parse('{ f(j: {}) }'))), [], 'and so does it for an input field');
  assert.match(codes(validate(s, parse('query($v: Int) { f(i: $v, l: $v) }'))).join(), /Variable "\$v" of type "Int" used in position expecting type "\[Int!\]"/);
});

test('validation: the structure of a document, rule by rule', () => {
  const s = S();
  const m = (q: string) => codes(validate(s, parse(q)));
  assert.deepEqual(m('type X { a: Int } { hello }'), ['The "X" type definition is not executable.']);
  assert.deepEqual(m('directive @d on FIELD { hello }'), ['The "d" directive definition is not executable.']);
  assert.deepEqual(m('schema { query: Query } { hello }'), ['The schema definition is not executable.']);
  assert.deepEqual(m('query A { hello } query A { hello }'), ['There can be only one operation named "A".']);
  assert.deepEqual(m('{ hello } query A { hello }'), ['This anonymous operation must be the only defined operation.']);
  assert.deepEqual(m('{ hello } { hello }'), ['This anonymous operation must be the only defined operation.', 'This anonymous operation must be the only defined operation.']);
  assert.deepEqual(m('subscription { hello }'), ['Schema is not configured for subscriptions.']);
  assert.deepEqual(m('{ hello } fragment A on User { id }'), ['Fragment "A" is never used.']);
  assert.deepEqual(m('{ hello @nope }'), ['Unknown directive "@nope".']);
  assert.deepEqual(m('query @skip(if: true) { hello }'), ['Directive "@skip" may not be used on QUERY.']);
  assert.deepEqual(m('mutation @include(if: true) { bump }'), ['Directive "@include" may not be used on MUTATION.']);
  assert.deepEqual(m('{ hello @skip(if: true) @skip(if: false) }'), ['The directive "@skip" can only be used once at this location.']);
  assert.deepEqual(m('{ hello @skip }'), ['Directive "@skip" argument "if" of type "Boolean!" is required, but it was not provided.']);
  assert.deepEqual(m('{ hello @skip(if: true, if: true) }'), ['There can be only one argument named "if".']);
  assert.deepEqual(m('{ hello @skip(when: true, if: true) }'), ['Unknown argument "when" on directive "@skip".']);
  assert.deepEqual(m('{ hello @skip(if: 1) }'), ['Argument "if" of directive "@skip": Boolean cannot represent value: 1']);
  assert.deepEqual(m('{ user(id: "1") { ... @nope { id } } }'), ['Unknown directive "@nope".']);
  assert.deepEqual(m('{ user(id: "1") { ... @skip(if: true) { id } } }'), []);
  assert.deepEqual(m('{ user(id: "1") { ...A @nope } } fragment A on User { id }'), ['Unknown directive "@nope".']);
  assert.deepEqual(m('{ user(id: "1") { ...A } } fragment A on User @skip(if: true) { id }'), ['Directive "@skip" may not be used on FRAGMENT_DEFINITION.']);
  assert.equal(m('query($a: Int @skip(if: true)) { hello }')[0], 'Directive "@skip" may not be used on VARIABLE_DEFINITION.');
  assert.deepEqual(m('query($a: Int, $a: Int) { f: users(first: $a) { id } }'), ['There can be only one variable named "$a".']);
  assert.deepEqual(m('query($a: Nope) { hello }').slice(0, 1), ['Unknown type "Nope".']);
  assert.deepEqual(m('query($a: User) { hello }').slice(0, 1), ['Variable "$a" cannot be non-input type "User".']);
  assert.deepEqual(m('query($a: Int = "x") { users(first: $a) { id } }'), ['Variable "$a" of type "Int" has an invalid default value: Int cannot represent value: "x"']);
  assert.deepEqual(m('query Q { hello(name: $x) }'), ['Variable "$x" is not defined by operation "Q".']);
  assert.deepEqual(m('{ hello(name: $x) }'), ['Variable "$x" is not defined.']);
  assert.deepEqual(m('query Q($x: String) { hello }'), ['Variable "$x" is never used in operation "Q".']);
  assert.deepEqual(m('query($x: String) { hello }'), ['Variable "$x" is never used.']);
  assert.deepEqual(m('query($x: String) { hello(name: $x) }'), []);
  assert.deepEqual(m('query($x: String) { user(id: "1") { ...A } } fragment A on User { friends(first: 1) { id } name @skip(if: $x) }').length, 1);
  assert.deepEqual(m('query($x: Boolean!) { user(id: "1") { ...A } } fragment A on User { name @skip(if: $x) }'), [], 'a variable used only inside a fragment, in a directive, counts');
  assert.deepEqual(m('query($x: Int) { users(first: $x) { id } user(id: "1") { ...A } } fragment A on User { friends(first: $x) { id } }'), []);
  assert.deepEqual(m('query A($x: String) { hello(name: $x) } query B { hello }'), [], 'each operation has its own variables');
  assert.deepEqual(m('query($x: String) { user(id: "1") { ...A } } fragment A on User { friends(first: $x) { id } }'), ['Variable "$x" of type "String" used in position expecting type "Int".']);
  assert.deepEqual(m('query($x: Int) { rename: user(id: "1") { id } }'), ['Variable "$x" is never used.']);
  assert.deepEqual(m('{ hello { id } }'), ['Field "hello" must not have a selection since type "String!" has no subfields.']);
  assert.deepEqual(m('{ user(id: "1") }'), ['Field "user" of type "User" must have a selection of subfields.']);
  assert.deepEqual(m('{ role }'), ['Cannot query field "role" on type "Query".']);
  assert.deepEqual(m('{ user(id: "1") { role { x } } }'), ['Field "role" must not have a selection since type "Role!" has no subfields.']);
  assert.deepEqual(m('{ __typename { x } }'), ['Field "__typename" must not have a selection since type "String!" has no subfields.']);
  assert.deepEqual(m('{ user(id: "1") { ... on Nope { id } } }'), ['Unknown type "Nope".']);
  assert.deepEqual(m('{ user(id: "1") { ... on Role { id } } }'), ['Fragment cannot condition on non composite type "Role".']);
  assert.deepEqual(m('{ user(id: "1") { ... on Post { id } } }'), ['Fragment cannot be spread here as objects of type "User" can never be of type "Post".']);
  assert.deepEqual(m('{ user(id: "1") { ...A } } fragment A on Post { id }'), ['Fragment "A" cannot be spread here as objects of type "User" can never be of type "Post".']);
  assert.deepEqual(m('{ user(id: "1") { ...Nope } }'), ['Unknown fragment "Nope".']);
  assert.deepEqual(m('{ user(id: "1") { ...A } } fragment A on Nope { id }'), ['Unknown type "Nope".']);
  assert.ok(m('{ user(id: "1") { ...A } } fragment A on Role { id }').includes('Fragment "A" cannot condition on non composite type "Role".'));
});

test('parser: numbers, strings and values read exactly, and a bad one is refused with its position', () => {
  const val = (v: string) => (parse(`{ f(a: ${v}) }`).definitions[0] as { selections: { args: { value: unknown }[] }[] }).selections[0]!.args[0]!.value;
  assert.deepEqual(val('0'), { kind: 'int', value: '0' });
  assert.deepEqual(val('-12'), { kind: 'int', value: '-12' });
  assert.deepEqual(val('1.5'), { kind: 'float', value: '1.5' });
  assert.deepEqual(val('1e3'), { kind: 'float', value: '1e3' });
  assert.deepEqual(val('-2.5E-3'), { kind: 'float', value: '-2.5E-3' });
  assert.deepEqual(val('true'), { kind: 'boolean', value: true });
  assert.deepEqual(val('false'), { kind: 'boolean', value: false });
  assert.deepEqual(val('null'), { kind: 'null' });
  assert.deepEqual(val('RED'), { kind: 'enum', value: 'RED' });
  assert.deepEqual(val('$v'), { kind: 'variable', name: 'v' });
  assert.deepEqual(val('[1, [2]]'), { kind: 'list', values: [{ kind: 'int', value: '1' }, { kind: 'list', values: [{ kind: 'int', value: '2' }] }] });
  assert.deepEqual(val('{a: 1, b: {c: true}}'), { kind: 'object', fields: [{ name: 'a', value: { kind: 'int', value: '1' } }, { name: 'b', value: { kind: 'object', fields: [{ name: 'c', value: { kind: 'boolean', value: true } }] } }] });
  assert.deepEqual(val('"a\\"b\\\\c\\/d\\b\\f\\n\\r\\t"'), { kind: 'string', value: 'a"b\\c/d\b\f\n\r\t' });
  assert.deepEqual(val('"\\u00E9\\u{1f600}"'), { kind: 'string', value: 'é😀' });
  assert.deepEqual(val('"""a \\""" b"""'), { kind: 'string', value: 'a """ b' });
  assert.deepEqual(val('"""\n  one\n   two\n"""'), { kind: 'string', value: 'one\n two' });
  const bad = (src: string, re: RegExp, line = 1, column?: number) => assert.throws(() => parse(src), (e: GraphQLSyntaxError) => re.test(e.message) && e.locations![0]!.line === line && (column === undefined || e.locations![0]!.column === column), src);
  for (const n of ['01', '1.', '1.x', '-', '1e', '0x1', '1_0', '1a', '.5']) assert.throws(() => parse(`{ f(a: ${n}) }`), GraphQLSyntaxError, n);
  bad('{ f(a: "\\u{110000}") }', /invalid unicode escape/);
  bad('{ f(a: "\\u{D800}") }', /invalid unicode escape/);
  bad('{ f(a: "\\u12") }', /invalid unicode escape/);
  bad('{ f(a: "x\ny") }', /unterminated string/, 1, 8);
  bad('{ f(a: """x) }', /unterminated block string/, 1, 8);
  bad('{\n  f(a: ?) }', /unexpected character "\?"/, 2, 8);
  bad('{ f(a: 1) ..x }', /unexpected "\."/);
  bad('{ f(a: 1) .. }', /unexpected "\."/);
  bad('{ a }\r\n{ b(', /Unexpected <EOF>|Expected/, 2);
  bad('{ a }\r{ b(', /Unexpected <EOF>|Expected/, 2);
  bad('{ a }\n\n\n{ ?', /unexpected character/, 4, 3);
  bad('{ a }\n\n"""x\ny\n"""\n?', /unexpected character/, 6, 1);
  bad('foo { a }', /Unexpected "foo"/);
  bad('query { a } fragment F on { x }', /Expected Name/);
  bad('{ a(b: $v) }'.replace('$v', '$'), /Expected Name/);
  assert.equal(parse('﻿{ a }').definitions.length, 1, 'a byte order mark is ignored');
  assert.equal(parse('{ a, b,,c }').definitions.length, 1);
  assert.equal(parse('{ a # comment { b\n }').definitions.length, 1);
  assert.equal((parse('{ a b }').definitions[0] as { selections: unknown[] }).selections.length, 2);
  assert.deepEqual((parse('{ a }').definitions[0] as { selections: { loc?: unknown }[] }).selections[0]!.loc, { line: 1, column: 3 });
  assert.throws(() => parse('{ a }'.repeat(30000), { maxSize: 1e7, maxTokens: 20000 }), /more than 20000 tokens/);
  assert.throws(() => parse(`{ f(a: ${'"x" '.repeat(30)}) }`, { maxTokens: 20 }), /more than 20 tokens/);
  assert.throws(() => parse(`{ f(a: ${'"""x""" '.repeat(30)}) }`, { maxTokens: 20 }), /more than 20 tokens/);
  assert.doesNotThrow(() => parse('{ a }', { maxTokens: 3 }));
  assert.throws(() => parse('{ a }', { maxTokens: 2 }), /more than 2 tokens/);
  assert.doesNotThrow(() => parse('{ a }'.padEnd(100, ' '), { maxSize: 100 }));
  assert.throws(() => parse('{ a }'.padEnd(101, ' '), { maxSize: 100 }), /longer than 100 characters/);
  assert.doesNotThrow(() => parse(`${'{ a '.repeat(190)}${'}'.repeat(190)}`));
});

test('execute: what each failure says and where, for arguments, null propagation, lists, abstract types and scalars', async () => {
  const s = buildSchema(`
    type Query { need(a: Int!): Int nn: Int! list: [Int!] items: [Int] str: String num: Int fl: Float flag: Boolean ident: ID color: Color node: Node many: [Node] nested: Query }
    enum Color { RED }
    interface Node { id: ID }
    type A implements Node { id: ID }
    type B { id: ID }
  `);
  const run = (q: string, root: Record<string, unknown>, extra: Record<string, unknown> = {}) => execute(s, q, { rootValue: root, ...extra });
  const msg = async (q: string, root: Record<string, unknown>, extra: Record<string, unknown> = {}) => (await run(q, root, extra)).errors!.map((e) => `${e.message} @ ${(e.path ?? []).join('.')}`);
  assert.deepEqual(await msg('{ nn }', { nn: null }), ['Cannot return null for non-nullable field nn. @ nn']);
  assert.deepEqual(await msg('{ list }', { list: 5 }), ['Expected Iterable, but did not find one for field. @ list']);
  assert.deepEqual(await msg('{ list }', { list: 'abc' }), ['Expected Iterable, but did not find one for field. @ list'], 'a string is not a list');
  assert.deepEqual(await msg('{ list }', { list: [1, null, 3] }), ['Cannot return null for non-nullable field list. @ list.1']);
  assert.deepEqual((await run('{ list }', { list: [1, null, 3] })).data, { list: null }, 'a null in a list of non-null nulls the list');
  assert.deepEqual((await run('{ items }', { items: [1, null, 3] })).data, { items: [1, null, 3] });
  assert.deepEqual((await run('{ items }', { items: new Set([1, 2]) })).data, { items: [1, 2] }, 'any iterable');
  assert.deepEqual(await msg('{ items }', { items: [1, 'x'] }), ['Int cannot represent non-integer value: "x" @ items.1']);
  assert.deepEqual((await run('{ items }', { items: [1, 'x'] })).data, { items: [1, null] });
  assert.deepEqual(await msg('{ num }', { num: 1.5 }), ['Int cannot represent non-integer value: 1.5 @ num']);
  assert.deepEqual(await msg('{ num }', { num: 2147483648 }), ['Int cannot represent non-integer value: 2147483648 @ num']);
  assert.deepEqual((await run('{ a: num b: num }', { num: true })).data, { a: 1, b: 1 }, 'a boolean is 1 or 0');
  assert.deepEqual((await run('{ num }', { num: false })).data, { num: 0 });
  assert.deepEqual((await run('{ num }', { num: -2147483648 })).data, { num: -2147483648 });
  assert.deepEqual(await msg('{ fl }', { fl: Infinity }), ['Float cannot represent non numeric value: null @ fl']);
  assert.deepEqual(await msg('{ fl }', { fl: '1' }), ['Float cannot represent non numeric value: "1" @ fl']);
  assert.deepEqual((await run('{ fl }', { fl: 1.5 })).data, { fl: 1.5 });
  assert.deepEqual(await msg('{ str }', { str: {} }), ['String cannot represent value: {} @ str']);
  assert.deepEqual((await run('{ str }', { str: 12 })).data, { str: '12' });
  assert.deepEqual((await run('{ str }', { str: false })).data, { str: 'false' });
  assert.deepEqual(await msg('{ flag }', { flag: 1 }), ['Boolean cannot represent a non boolean value: 1 @ flag']);
  assert.deepEqual((await run('{ flag }', { flag: true })).data, { flag: true });
  assert.deepEqual(await msg('{ ident }', { ident: 1.5 }), ['ID cannot represent value: 1.5 @ ident']);
  assert.deepEqual(await msg('{ ident }', { ident: true }), ['ID cannot represent value: true @ ident']);
  assert.deepEqual((await run('{ ident }', { ident: 7 })).data, { ident: '7' });
  assert.deepEqual((await run('{ ident }', { ident: 'x' })).data, { ident: 'x' });
  assert.deepEqual(await msg('{ color }', { color: 'BLUE' }), ['Enum "Color" cannot represent value: "BLUE" @ color']);
  assert.deepEqual(await msg('{ color }', { color: 1 }), ['Enum "Color" cannot represent value: 1 @ color']);
  assert.deepEqual((await run('{ color }', { color: 'RED' })).data, { color: 'RED' });
  assert.deepEqual(await msg('{ node { id } }', { node: { id: 1 } }), ['Abstract type "Node" must resolve to an Object type at runtime for field. Either the value needs a "__typename" or the type needs a resolveType. @ node']);
  assert.deepEqual(await msg('{ node { id } }', { node: { __typename: 'Nope' } }), ['Abstract type "Node" was resolved to a type "Nope" that does not exist inside the schema. @ node']);
  assert.deepEqual(await msg('{ node { id } }', { node: { __typename: 'Color' } }), ['Abstract type "Node" was resolved to a type "Color" that does not exist inside the schema. @ node']);
  assert.deepEqual(await msg('{ node { id } }', { node: { __typename: 'B' } }), ['Runtime Object type "B" is not a possible type for "Node". @ node']);
  assert.deepEqual((await run('{ node { __typename id } }', { node: { id: 1, __typename: 'A' } })).data, { node: { __typename: 'A', id: '1' } });
  assert.deepEqual((await run('{ node { __typename } many { __typename } }', { node: { x: 1 }, many: [{ x: 1 }] }, { resolveType: { Node: () => 'A' } })).data, { node: { __typename: 'A' }, many: [{ __typename: 'A' }] });
  assert.deepEqual((await run('{ node { __typename } }', { node: { __typename: 'B' } }, { resolveType: { Node: () => 'A' } })).data, { node: { __typename: 'A' } }, 'resolveType is asked first');
  assert.deepEqual((await run('{ node { __typename } }', { node: { __typename: 'A' } }, { resolveType: { Node: () => undefined } })).data, { node: { __typename: 'A' } }, 'and may decline');
  assert.deepEqual((await run('{ node { id } }', { node: null })).data, { node: null });
  assert.deepEqual((await run('{ nested { str } }', { nested: { str: 'in' } })).data, { nested: { str: 'in' } });
  assert.deepEqual((await run('{ str }', { str: () => 'from a method' })).data, { str: 'from a method' }, 'a function on the source is called');
  assert.deepEqual((await run('{ need(a: 3) }', { need: (_s: unknown, a: { a: number }) => a.a * 2 })).data, { need: 6 }, 'with the arguments');
  const thrown = await run('{ str num }', { str: () => { throw new Error('bad str'); }, num: () => Promise.reject(new Error('bad num')) });
  assert.deepEqual(thrown.errors!.map((e) => [e.message, e.path, e.locations]), [['bad str', ['str'], [{ line: 1, column: 3 }]], ['bad num', ['num'], [{ line: 1, column: 7 }]]]);
  assert.deepEqual(thrown.data, { str: null, num: null });
  const rejected = await run('{ nn }', { nn: () => { throw new Error('x'); } });
  assert.deepEqual([rejected.data, rejected.errors!.length], [null, 1], 'a non-null root field failing nulls the whole result');
  const notError = await run('{ str }', { str: () => { throw 'plain'; } });
  assert.equal(notError.errors![0]!.message, 'plain');
  assert.deepEqual((await run('{ str }', { str: new Error('returned') })).errors!.map((e) => e.message), ['returned'], 'an Error as a value is an error');
  const withExt = await run('{ str }', { str: () => { throw new GraphQLError('coded', { extensions: { code: 'X' } }); } });
  assert.deepEqual(withExt.errors![0]!.extensions, { code: 'X' });
  assert.deepEqual(withExt.errors![0]!.path, ['str'], 'a path is added where there was none');
  assert.deepEqual(await msg('{ need }', {}, { validate: false }), ['Argument "a" of required type "Int!" was not provided. @ need']);
  assert.deepEqual((await run('{ need(a: null) }', {}, { validate: false })).errors!.map((e) => e.message), ['Argument "a" of non-null type "Int!" must not be null.']);
  assert.deepEqual((await execute(s, '{ str }', { rootValue: { str: 'x' }, validate: false })).data, { str: 'x' });
  assert.deepEqual((await execute(s, 'subscription { str }', { validate: false })).errors!.map((e) => e.message), ['Subscriptions are not executed here.']);
  assert.deepEqual((await execute(buildSchema('type Query { a: Int }'), 'mutation { a }', { validate: false })).errors!.map((e) => e.message), ['Schema is not configured for mutations.']);
  assert.deepEqual(JSON.parse(JSON.stringify(thrown.errors![0])), { message: 'bad str', locations: [{ line: 1, column: 3 }], path: ['str'] }, 'an error serialises to the spec shape');
  assert.deepEqual(JSON.parse(JSON.stringify(withExt.errors![0])), { message: 'coded', path: ['str'], locations: [{ line: 1, column: 3 }], extensions: { code: 'X' } });
  assert.deepEqual(JSON.parse(JSON.stringify(new GraphQLError('plain'))), { message: 'plain' }, 'empty parts are left out');
});

test('introspection: descriptions, defaults, deprecations, scalars, unions and the hidden meta types are reported as written', async () => {
  const s = buildSchema(`
    "The root" type Query {
      "Find one" find("The key" id: ID! = "7", opts: Opts = { n: 1, tags: ["a", "b"], on: true, mode: FAST, none: null, f: 1.5 }, old: Int @deprecated(reason: "no")): Found @deprecated
      gone: Int @deprecated(reason: "bye")
    }
    union Found = A | B
    type A { x: Int } type B { y: Int }
    "An option set" input Opts { n: Int = 3, tags: [String!], on: Boolean, mode: Mode, none: String, f: Float, old: Int @deprecated(reason: "unused") }
    enum Mode { FAST "slow one" SLOW @deprecated(reason: "too slow") }
    scalar Stamp @specifiedBy(url: "https://example.com/stamp")
    directive @tag(name: String!) repeatable on FIELD_DEFINITION | OBJECT
  `);
  const r = await execute(s, `{
    q: __type(name: "Query") { kind name description specifiedByURL interfaces { name } possibleTypes { name } enumValues { name } inputFields { name }
      fields(includeDeprecated: true) { name description isDeprecated deprecationReason type { name } args(includeDeprecated: true) { name description defaultValue isDeprecated deprecationReason } }
      visible: fields { name } }
    u: __type(name: "Found") { kind fields { name } interfaces { name } possibleTypes { name } enumValues { name } inputFields { name } }
    e: __type(name: "Mode") { kind description enumValues(includeDeprecated: true) { name description isDeprecated deprecationReason } shown: enumValues { name } fields { name } possibleTypes { name } }
    i: __type(name: "Opts") { kind description inputFields(includeDeprecated: true) { name defaultValue isDeprecated deprecationReason } shown: inputFields { name } enumValues { name } }
    sc: __type(name: "Stamp") { kind specifiedByURL fields { name } }
    pre: __type(name: "Int") { kind name description }
    meta: __type(name: "__Schema") { name }
    __schema { types { name } directives { name description isRepeatable locations args { name defaultValue type { kind name ofType { name } } } } description }
  }`);
  assert.equal(r.errors, undefined);
  const d = r.data as any;
  assert.equal(d.q.kind, 'OBJECT');
  assert.equal(d.q.description, 'The root');
  assert.equal(d.q.specifiedByURL, null);
  assert.deepEqual([d.q.interfaces, d.q.possibleTypes, d.q.enumValues, d.q.inputFields], [[], null, null, null]);
  assert.deepEqual(d.q.visible, [], 'every field of Query is deprecated, so none is listed unasked');
  const find = d.q.fields.find((f: { name: string }) => f.name === 'find');
  assert.deepEqual([find.description, find.isDeprecated, find.deprecationReason, find.type], ['Find one', true, 'No longer supported', { name: 'Found' }]);
  assert.deepEqual(find.args, [
    { name: 'id', description: 'The key', defaultValue: '"7"', isDeprecated: false, deprecationReason: null },
    { name: 'opts', description: null, defaultValue: '{n: 1, tags: ["a", "b"], on: true, mode: FAST, none: null, f: 1.5}', isDeprecated: false, deprecationReason: null },
    { name: 'old', description: null, defaultValue: null, isDeprecated: true, deprecationReason: 'no' },
  ]);
  assert.deepEqual(d.q.fields.find((f: { name: string }) => f.name === 'gone'), { name: 'gone', description: null, isDeprecated: true, deprecationReason: 'bye', type: { name: 'Int' }, args: [] });
  assert.deepEqual(d.u, { kind: 'UNION', fields: null, interfaces: null, possibleTypes: [{ name: 'A' }, { name: 'B' }], enumValues: null, inputFields: null });
  assert.deepEqual(d.e.enumValues, [{ name: 'FAST', description: null, isDeprecated: false, deprecationReason: null }, { name: 'SLOW', description: 'slow one', isDeprecated: true, deprecationReason: 'too slow' }]);
  assert.deepEqual([d.e.kind, d.e.shown, d.e.fields, d.e.possibleTypes], ['ENUM', [{ name: 'FAST' }], null, null]);
  assert.deepEqual(d.i.inputFields.map((f: { name: string; defaultValue: unknown; isDeprecated: boolean }) => [f.name, f.defaultValue, f.isDeprecated]), [['n', '3', false], ['tags', null, false], ['on', null, false], ['mode', null, false], ['none', null, false], ['f', null, false], ['old', null, true]]);
  assert.equal(d.i.shown.length, 6);
  assert.deepEqual([d.i.kind, d.i.description, d.i.enumValues], ['INPUT_OBJECT', 'An option set', null]);
  assert.deepEqual(d.sc, { kind: 'SCALAR', specifiedByURL: 'https://example.com/stamp', fields: null });
  assert.deepEqual(d.pre, { kind: 'SCALAR', name: 'Int', description: null });
  assert.equal(d.meta.name, '__Schema', 'a meta type can be asked for by name');
  const names = d.__schema.types.map((t: { name: string }) => t.name);
  assert.ok(!names.some((n: string) => n.startsWith('__')), 'but is not listed');
  assert.ok(['Query', 'Found', 'A', 'B', 'Opts', 'Mode', 'Stamp', 'Int', 'String', 'Boolean', 'ID', 'Float'].every((n) => names.includes(n)));
  const tag = d.__schema.directives.find((x: { name: string }) => x.name === 'tag');
  assert.deepEqual(tag, { name: 'tag', description: null, isRepeatable: true, locations: ['FIELD_DEFINITION', 'OBJECT'], args: [{ name: 'name', defaultValue: null, type: { kind: 'NON_NULL', name: null, ofType: { name: 'String' } } }] });
  assert.deepEqual(d.__schema.directives.filter((x: { name: string }) => ['skip', 'include', 'deprecated', 'specifiedBy'].includes(x.name)).map((x: { name: string; isRepeatable: boolean }) => [x.name, x.isRepeatable]).sort(), [['deprecated', false], ['include', false], ['skip', false], ['specifiedBy', false]]);
  assert.equal(d.__schema.description, null);
});

test('schema: roots, extensions, descriptions, deprecations, @cost and possible types are read into the schema object as written', () => {
  const s = buildSchema(`
    schema { query: Q mutation: M subscription: Sub }
    "The query" type Q implements Node & Named { id: ID! name: String "doc" a(x: Int = 3 "arg doc" y: [String!] = ["q"] z: Obj = {k: 1} w: E = ONE): Int @cost(value: 4, multipliers: ["x", "y"]) b: Int @deprecated c: Int @deprecated(reason: "why") d: Int @cost }
    type M { m: Int } type Sub { s: Int }
    interface Node { id: ID! } interface Named implements Node { id: ID! name: String }
    type Other implements Node { id: ID! }
    union Both = Q | Other
    "Sizes" enum E { ONE TWO @deprecated(reason: "no") }
    input Obj { k: Int }
    scalar Stamp @specifiedBy(url: "https://x.test/s")
    extend type Q { extra: Int } extend type Q { more: Int }
    extend union Both = M
    extend enum E { THREE }
    extend input Obj { j: Int }
    interface Solo { s: Int } extend interface Solo { t: Int }
  `);
  assert.deepEqual([s.query, s.mutation, s.subscription], ['Q', 'M', 'Sub']);
  const q = s.types.get('Q')!;
  assert.deepEqual([q.kind, q.description, q.interfaces], ['object', 'The query', ['Node', 'Named']]);
  assert.deepEqual([...q.fields.keys()], ['id', 'name', 'a', 'b', 'c', 'd', 'extra', 'more'], 'extensions add to the end');
  const a = q.fields.get('a')!;
  assert.deepEqual(a.cost, { value: 4, multipliers: ['x', 'y'] });
  assert.equal(q.fields.get('d')!.cost!.value, 1, '@cost with no value costs 1');
  assert.deepEqual(q.fields.get('d')!.cost!.multipliers, []);
  assert.equal(q.fields.get('id')!.cost, undefined);
  assert.deepEqual([...a.args.keys()], ['x', 'y', 'z', 'w']);
  assert.deepEqual(a.args.get('x')!.defaultValue, { kind: 'int', value: '3' });
  assert.deepEqual([a.args.get('x')!.description, a.args.get('y')!.description], [undefined, 'arg doc']);
  assert.deepEqual(q.fields.get('b')!.deprecated, 'No longer supported');
  assert.deepEqual(q.fields.get('c')!.deprecated, 'why');
  assert.equal(q.fields.get('a')!.deprecated, undefined);
  assert.equal(q.fields.get('name')!.description, undefined);
  const e = s.types.get('E')!;
  assert.deepEqual([...e.values.keys()], ['ONE', 'TWO', 'THREE']);
  assert.deepEqual(e.values.get('TWO'), { description: undefined, deprecated: 'no' });
  assert.equal(e.description, 'Sizes');
  assert.deepEqual([...s.types.get('Obj')!.inputFields.keys()], ['k', 'j']);
  assert.deepEqual([...s.types.get('Solo')!.fields.keys()], ['s', 't']);
  assert.deepEqual(s.types.get('Both')!.members, ['Q', 'Other', 'M']);
  assert.equal(s.types.get('Stamp')!.specifiedBy, 'https://x.test/s');
  assert.equal(s.types.get('Q')!.specifiedBy, undefined);
  assert.deepEqual(s.possibleTypes('Node'), ['Q', 'Other']);
  assert.deepEqual(s.possibleTypes('Named'), ['Q']);
  assert.deepEqual(s.possibleTypes('Both'), ['Q', 'Other', 'M']);
  assert.deepEqual(s.possibleTypes('Q'), [], 'an object type has no possible types of its own');
  assert.deepEqual([...s.directives.keys()].sort(), ['cost', 'deprecated', 'include', 'skip', 'specifiedBy']);
  const sk = s.directives.get('skip')!;
  assert.deepEqual([sk.repeatable, sk.locations, [...sk.args.keys()], typeName(sk.args.get('if')!.type)], [false, ['FIELD', 'FRAGMENT_SPREAD', 'INLINE_FRAGMENT'], ['if'], 'Boolean!']);
  assert.equal(s.directives.get('deprecated')!.args.get('reason')!.defaultValue!.kind, 'string');
  for (const n of ['Int', 'Float', 'String', 'Boolean', 'ID']) assert.equal(s.types.get(n)!.kind, 'scalar', n);
  const d = buildSchema('"Shout" directive @shout(times: Int = 2) repeatable on FIELD | OBJECT type Query { a: Int }').directives.get('shout')!;
  assert.deepEqual([d.description, d.repeatable, d.locations, [...d.args.keys()]], ['Shout', true, ['FIELD', 'OBJECT'], ['times']]);
  const def = buildSchema('type Query { a: Int } type Mutation { m: Int } type Subscription { s: Int }');
  assert.deepEqual([def.query, def.mutation, def.subscription], ['Query', 'Mutation', 'Subscription'], 'roots by their usual names');
  assert.deepEqual([buildSchema('type Query { a: Int }').mutation, buildSchema('type Query { a: Int }').subscription], [undefined, undefined]);
});

test('values reach resolvers as the type asks: one item for a list, input defaults, enums, custom scalars, and big ints refused', async () => {
  const s = buildSchema('scalar Blob scalar Odd enum E { A } input In { n: Int = 7 tag: String m: Int } type Query { f(l: [Int], in: In, e: E, b: Blob, i: Int, il: [In]): String }');
  const seen: Record<string, unknown>[] = [];
  const resolvers = { Query: { f: (_: unknown, a: Record<string, unknown>) => (seen.push(a), 'ok') } };
  const run = (q: string, variables: Record<string, unknown> = {}, validate = true) => execute(s, q, { resolvers, variables, validate });
  await run('{ f(l: 1) }');
  await run('{ f(l: [1, 2]) }');
  await run('{ f(in: {}) }');
  await run('{ f(in: {tag: "t", m: null}) }');
  await run('{ f(e: A, b: "raw") }');
  await run('{ f(il: [{}, {n: 1}]) }');
  assert.deepEqual(seen, [{ l: [1] }, { l: [1, 2] }, { in: { n: 7 } }, { in: { n: 7, tag: 't', m: null } }, { e: 'A', b: 'raw' }, { il: [{ n: 7 }, { n: 1 }] }]);
  seen.length = 0;
  await run('query($b: Blob, $in: In, $l: [Int]) { f(b: $b, in: $in, l: $l) }', { b: { any: ['thing'] }, in: { tag: 'x' }, l: 5 });
  assert.deepEqual(seen, [{ b: { any: ['thing'] }, in: { n: 7, tag: 'x' }, l: [5] }], 'a custom scalar with no parser passes through, an input gets its defaults, a lone value becomes a list');
  const big = await run('query($i: Int) { f(i: $i) }', { i: 2147483648 });
  assert.match(big.errors![0]!.message, /got invalid value: 2147483648|Int cannot represent non 32-bit signed integer value: 2147483648/);
  assert.equal((await run('query($i: Int) { f(i: $i) }', { i: 2147483647 })).errors, undefined);
  assert.match((await run('query($i: Int) { f(i: $i) }', { i: -2147483649 })).errors![0]!.message, /non 32-bit/);
  assert.match((await run('query($i: Int) { f(i: $i) }', { i: 1.5 })).errors![0]!.message, /non 32-bit/);
  assert.match((await run('query($in: In) { f(in: $in) }', { in: 'x' })).errors![0]!.message, /Expected type "In" to be an object/);
  assert.match((await run('query($in: In) { f(in: $in) }', { in: [] })).errors![0]!.message, /Expected type "In" to be an object/);
  assert.match((await run('query($in: In) { f(in: $in) }', { in: { zz: 1 } })).errors![0]!.message, /Field "zz" is not defined by type "In"/);
  assert.match((await run('query($e: E) { f(e: $e) }', { e: 'B' })).errors![0]!.message, /Value "B" does not exist in "E" enum/);
  assert.match((await run('query($e: E) { f(e: $e) }', { e: 1 })).errors![0]!.message, /Value 1 does not exist in "E" enum/);
  assert.match((await run('query($l: [Int!]) { f(l: $l) }', { l: [1, null] })).errors![0]!.message, /Variable "\$l\[1\]" got invalid value|\[1\]/);
  assert.match((await run('query($b: Boolean) { f(i: 1) }', { b: 'x' }, false)).errors![0]!.message, /Boolean cannot represent a non boolean value/);
  assert.match((await run('query($fl: Float) { f(i: 1) }', { fl: 'x' }, false)).errors![0]!.message, /Float cannot represent non numeric value/);
  assert.match((await run('query($id: ID) { f(i: 1) }', { id: 1.5 }, false)).errors![0]!.message, /ID cannot represent value: 1\.5/);
  assert.match((await run('query($s: String) { f(i: 1) }', { s: 1 }, false)).errors![0]!.message, /String cannot represent a non string value: 1/);
});

test('limits and analysis: the root of a mutation, @include, @cost argument order, variables inside lists and defaults on directive arguments', () => {
  const s = S();
  assert.equal(analyze(s, parse('mutation { rename(id: "1", input: { name: "x" }) { friends(first: 5) { id } } }')).cost, 1 + (1 + 5 * 1), 'a mutation is measured against Mutation');
  assert.equal(analyze(s, parse('{ users(first: 2) { id @include(if: true) name @include(if: false) } }')).cost, 1 + 2 * 1);
  assert.equal(analyze(s, parse('query($i: Boolean!) { users(first: 2) { id @include(if: $i) name } }'), { variables: { i: false } }).cost, 1 + 2 * 1);
  assert.equal(analyze(s, parse('query($i: Boolean!) { users(first: 2) { id @include(if: $i) name } }'), { variables: { i: true } }).cost, 1 + 2 * 2);
  const c = buildSchema('type Query { a(n: Int, m: Int): [Int] @cost(multipliers: ["m"], value: 3) b: [Int] @cost(value: 2, multipliers: ["m"]) }');
  assert.equal(analyze(c, parse('{ a(m: 4, n: 9) }')).cost, 3 + 0, 'a leaf list costs its own price');
  const d = buildSchema('type Query { a(m: Int): [N] @cost(multipliers: ["m"], value: 3) } type N { x: Int }');
  assert.equal(analyze(d, parse('{ a(m: 4) { x } }')).cost, 3 + 4 * 1, 'value and multipliers in either order');
  assert.deepEqual(codes(validate(s, parse('query($a: Int) { users(first: 1) { friends(first: $a) { id } } }'))), []);
  assert.deepEqual(codes(validate(buildSchema('input I { l: [Int] } type Query { f(i: I, l: [Int]): Int }'), parse('query($a: Int) { f(l: [$a]) }'))), [], 'a variable inside a list literal is used');
  assert.deepEqual(codes(validate(buildSchema('input I { l: [Int] } type Query { f(i: I, l: [Int]): Int }'), parse('query($a: Int) { f(i: { l: [$a] }) }'))), [], 'and inside an object inside a list');
  assert.match(codes(validate(buildSchema('type Query { f(l: [Int]): Int }'), parse('{ f(l: [$a]) }'))).join(), /Variable "\$a" is not defined/);
  const dir = buildSchema('directive @d(x: Int! = 3) on FIELD type Query { f: Int }');
  assert.deepEqual(codes(validate(dir, parse('query($v: Int) { f @d(x: $v) }'))), [], 'a nullable variable may fill a required argument that has a default');
  assert.match(codes(validate(buildSchema('directive @d(x: Int!) on FIELD type Query { f: Int }'), parse('query($v: Int) { f @d(x: $v) }'))).join(), /Variable "\$v" of type "Int" used in position expecting type "Int!"/);
  const sub = buildSchema('type Query { a: Int } type Subscription { x: Int y: Int }');
  assert.deepEqual(codes(validate(sub, parse('subscription { x y }'))), ['Anonymous Subscription must select only one top level field.']);
  assert.deepEqual(codes(validate(sub, parse('subscription S { x y }'))), ['Subscription "S" must select only one top level field.']);
  assert.deepEqual(codes(validate(sub, parse('subscription { x }'))), []);
  assert.deepEqual(codes(validate(sub, parse('subscription { a: x a: x }'))), [], 'the same response key twice is one field');
  assert.deepEqual(codes(validate(sub, parse('subscription { x ... on Subscription { x } }'))), [], 'one field reached two ways is one field');
  assert.deepEqual(codes(validate(sub, parse('subscription { a: x b: x }'))), ['Anonymous Subscription must select only one top level field.']);
  assert.deepEqual(codes(validate(sub, parse('subscription { ...F } fragment F on Subscription { x }'))), [], 'a fragment that holds the one field');
  assert.deepEqual(codes(validate(sub, parse('subscription { ...F } fragment F on Subscription { x y }'))), ['Anonymous Subscription must select only one top level field.']);
  assert.deepEqual(codes(validate(sub, parse('subscription { ... { x } y }'))), ['Anonymous Subscription must select only one top level field.']);
  assert.deepEqual(codes(validate(buildSchema('type Query { a: Int }'), parse('{ a }'), { maxCost: 100 })), []);
  assert.deepEqual(codes(validate(s, parse('{ users(first: 100) { friends(first: 100) { id } } }'), { maxDepth: 10 })), [], 'depth is only checked when a maximum is given');
  assert.deepEqual(codes(validate(s, parse('{ a: hello b: hello }'), { maxCost: 10 })), [], 'and aliases only then');
});

test('SDL: a union may start with a bar, a leading ampersand and bar are optional, and limits count a string as a token', () => {
  const s = buildSchema('type A { a: Int } type B { b: Int } union U = | A | B type Query { u: U }');
  assert.deepEqual(s.types.get('U')!.members, ['A', 'B']);
  assert.deepEqual(buildSchema('interface I { a: Int } interface J { a: Int } type Query implements & I & J { a: Int }').types.get('Query')!.interfaces, ['I', 'J']);
  const notTheLimit = (e: Error) => e instanceof GraphQLSyntaxError && !/more than/.test(e.message);
  assert.throws(() => parse('"""x"""', { maxTokens: 1 }), notTheLimit, 'a string that is exactly the last token allowed is within the limit');
  assert.throws(() => parse('"x"', { maxTokens: 1 }), notTheLimit);
  assert.throws(() => parse('"x" "y"', { maxTokens: 1 }), /more than 1 tokens/);
  assert.throws(() => parse('"""x""" "y"', { maxTokens: 1 }), /more than 1 tokens/);
  assert.throws(() => parse('{ a(x: $) }'), /Expected Name/);
  for (const bad of ['{ a(x: 1) } query on', '{ a } fragment F on User { id } fragment', 'type Query { a: Int } extend']) assert.throws(() => parse(bad), GraphQLSyntaxError, bad);
});

test('execute: errors carry the line and column of the field that failed', async () => {
  const s = buildSchema('type Query { need(a: Int!): Int list: [Int] str: Int }');
  const r = await execute(s, '{\n  list\n  str\n  need\n}', { rootValue: { list: 5, str: 'x' }, validate: false });
  assert.deepEqual([...r.errors!].sort((a, b) => a.locations![0]!.line - b.locations![0]!.line).map((e) => [e.message.split(' ')[0], e.locations]), [['Expected', [{ line: 2, column: 3 }]], ['Int', [{ line: 3, column: 3 }]], ['Argument', [{ line: 4, column: 3 }]]]);
});
